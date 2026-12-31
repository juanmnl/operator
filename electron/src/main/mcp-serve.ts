// Operator's own MCP server — `operator --mcp-serve`, the artifact plane's write side.
//
// THE SAME BINARY IS THE APP AND THE SERVER. `terminalSpawn` hands each lane
// `{"command": process.execPath, "args": ["--mcp-serve"]}`, so a lane talks to the build it was
// launched from: nothing extra to sign, notarize or locate. Ported from `src-tauri/src/mcp.rs`,
// and proven to survive packaging + Developer ID signing in
// `dev/briefs/2026-08-20-electron-mcp-serve-probe-RESULT.md` (85ms, execPath correct under asar).
//
// THE CONDITION FROM THAT PROBE: a quarantined, UNNOTARIZED bundle spawned this way hangs
// silently — no output, no error, no exit code. Notarizing and stapling is therefore load-
// bearing for this file, not release polish.
import { createInterface } from 'node:readline'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { ArtifactStore, type ArtifactReport, type KnownTask } from './chat-store'
import { readOnly } from './worktree'
import { evaluateWorktreeDone } from './worktree-reap'
import { COORDINATOR_ROLE_IDS, mayMarkTask } from '../../../src/renderer/lib/dispatch'
import { taskRef } from '../../../src/shared/task-ref'
import { headline } from '../../../src/renderer/lib/comms'
import { hasControlChars } from '../../../src/shared/control-chars'

const PROTOCOL_VERSION = '2024-11-05'

/** The APP's version, for `serverInfo`. `npm_package_version` is only set when npm launched the
 *  process, which a lane's spawn never does — packaged, it reported "0.0.0". Read from the
 *  package.json beside the bundle, and fall back rather than throw: a server that refuses to
 *  start because it could not name itself is worse than one that says "unknown". */
const VERSION = (() => {
  try {
    const v = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')).version
    if (typeof v === 'string') return v
  } catch { /* fall through */ }
  return process.env.npm_package_version ?? 'unknown'
})()

interface Caller { terminalId: string; projectId: string | null; roleId: string | null }

/** WHO IS CALLING — and a call that cannot answer this is REFUSED.
 *
 *  `OPERATOR_TERMINAL_ID` is exported into every lane's environment at spawn, which is what
 *  makes it answerable. Refusing is the point: an unattributable report is worse than no
 *  report, because it lands in the store looking like data while Operator cannot tell whose it
 *  is or which task it closes. The failure has to be loud at the call site, where the lane can
 *  still say something about it, rather than silent in a table. */
function resolveCaller(): Caller {
  const terminalId = (process.env.OPERATOR_TERMINAL_ID ?? '').trim()
  if (!terminalId) {
    throw new Error(
      'unattributable call: OPERATOR_TERMINAL_ID is not set in this environment. This tool is ' +
      'only available to a lane Operator launched.',
    )
  }
  // THE ENVIRONMENT IS THE AUTHORITY, and sessions.json is only the fallback.
  //
  // `OPERATOR_TERMINAL_ID` IS NOT UNIQUE. Terminal ids are minted per app run and start again at
  // `t0` every launch, so `sessions.json` — which is durable across runs and across projects —
  // holds the same id many times over. A live snapshot had `t2` four times: uwazi-app/operator,
  // el-encanto/operator, operator/review, operator/research. `list.find` takes the FIRST, so
  // every report from `t2` was stamped with whichever project happened to sit earliest in the
  // file, and reports #313/#316/#318 landed in the store as `uwazi-app-d9bb8dcc` while their text
  // was a review of `operator`. No amount of filtering downstream can recover from a row that
  // names the wrong project; the fix has to be at the stamp.
  //
  // `terminals.ts` knows both facts at spawn and exports them, so a lane launched by this build
  // states who it is instead of being looked up. The snapshot lookup stays for a lane spawned by
  // an OLDER build (it has no such variables and is still running), and is now narrowed by
  // whichever of the two the environment did supply.
  let projectId: string | null = (process.env.OPERATOR_PROJECT_ID ?? '').trim() || null
  let roleId: string | null = (process.env.OPERATOR_ROLE_ID ?? '').trim() || null
  if (projectId && roleId) return { terminalId, projectId, roleId }
  try {
    const raw = JSON.parse(readFileSync(join(process.env.OPERATOR_DIR || join(homedir(), '.operator'), 'sessions.json'), 'utf8'))
    const list: unknown = Array.isArray(raw) ? raw : (raw as Record<string, unknown>)?.sessions
    if (Array.isArray(list)) {
      const found = callerFromSessions(terminalId, { projectId, roleId }, list, {
        // This process is a child of the lane's own `claude`, which exports its session id to it;
        // and it runs in the lane's directory, which a lane of this build also states at spawn.
        claudeSessionId: (process.env.CLAUDE_CODE_SESSION_ID ?? '').trim() || undefined,
        cwd: (process.env.OPERATOR_LANE_CWD ?? '').trim() || process.cwd(),
      })
      if (found.ambiguous) console.error(`[mcp] ${terminalId}: ${found.ambiguous} — not stamping it`)
      projectId = found.projectId
      roleId = found.roleId
    }
  } catch { /* no snapshot yet — terminal id alone is enough */ }
  return { terminalId, projectId, roleId }
}

/** THE FALLBACK IDENTITY, for a lane whose environment does not say its project and role (one
 *  launched by an older build, still running). Pure.
 *
 *  X4 in dev/results/lane-instances-and-message-mixing-2026-09-25.md: this used to take the FIRST
 *  `sessions.json` row with the caller's terminal id. Terminal ids restart at `t0` every run, so one
 *  id sits in rows of several projects (`t2` under three), and the first match stamped reports and
 *  dispatches with another project. A row now counts only when the terminal id matches AND the row
 *  is corroborated by the caller's Claude session id or its directory. If the corroborated rows
 *  disagree on a field, that field is left null (and `ambiguous` says so): an unstamped report is
 *  visible and unattributed; a mis-stamped one is announced to the wrong project. */
export function callerFromSessions(
  terminalId: string,
  known: { projectId: string | null; roleId: string | null },
  rows: readonly unknown[],
  identity: { claudeSessionId?: string; cwd?: string },
): { projectId: string | null; roleId: string | null; ambiguous?: string } {
  const norm = (p: string) => p.replace(/\/+$/, '')
  const matches = rows.filter((s) => {
    const row = s as Record<string, unknown>
    if (row?.terminalId !== terminalId) return false
    if (known.projectId && row.projectId !== known.projectId) return false
    if (known.roleId && row.roleId !== known.roleId) return false
    const bySession = !!identity.claudeSessionId && row.claudeSessionId === identity.claudeSessionId
    const byCwd = !!identity.cwd && typeof row.cwd === 'string' && norm(row.cwd) === norm(identity.cwd)
    return bySession || byCwd
  }) as Array<Record<string, unknown>>
  const one = (field: 'projectId' | 'roleId'): { value: string | null; clash: boolean } => {
    const values = new Set(matches.map((r) => (typeof r[field] === 'string' ? r[field] as string : null)).filter((v): v is string => !!v))
    return values.size === 1 ? { value: [...values][0], clash: false } : { value: null, clash: values.size > 1 }
  }
  const project = known.projectId ? { value: known.projectId, clash: false } : one('projectId')
  const role = known.roleId ? { value: known.roleId, clash: false } : one('roleId')
  const clashes = [project.clash && 'project', role.clash && 'role'].filter(Boolean)
  return {
    projectId: project.value,
    roleId: role.value,
    ...(clashes.length ? { ambiguous: `sessions.json rows matching this lane disagree on its ${clashes.join(' and ')}` } : {}),
  }
}

/** The branch and commit of the lane's own folder, for its report. Read by Operator from the folder it
 *  launched the lane in, and never taken from the lane or from where this process happens to run: without
 *  that folder there is no answer. `branch` is null when HEAD is detached; both are null outside a
 *  repository, before a first commit, and when git does not answer. A report never waits longer. */
export function laneHead(cwd: string | undefined): { branch: string | null; head: string | null } {
  const git = (...asked: string[]): string | null => {
    try {
      const { args, env } = readOnly(asked)
      return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 3_000, stdio: ['ignore', 'pipe', 'ignore'], env }).trim() || null
    } catch {
      return null
    }
  }
  const head = cwd && existsSync(cwd) ? git('rev-parse', '--verify', '--quiet', 'HEAD') : null
  return { head, branch: head ? git('symbolic-ref', '--quiet', '--short', 'HEAD') : null }
}

const textResult = (text: string) => ({ content: [{ type: 'text', text }] })
const errorResult = (text: string) => ({ content: [{ type: 'text', text }], isError: true })

/** How much artifact content `read_report` returns. Claude Code caps an MCP tool result at about
 *  25,000 tokens by default and cuts or spills anything past it, so the whole answer has to stay
 *  under that: 60,000 characters is roughly 15,000 tokens, which leaves room for the summary. One
 *  artifact may use a third of it, so a long first file does not hide the ones after it. */
export const ARTIFACT_MAX_CHARS = 20_000
export const ARTIFACTS_MAX_CHARS = 60_000

/** `list_reports`: default and largest page. */
const LIST_REPORTS_DEFAULT = 10
const LIST_REPORTS_MAX = 50

/** A report's artifacts blob, read defensively: it is JSON another process wrote. */
function parseReportArtifacts(raw: string): Array<{ name: string; content: string }> {
  let list: unknown
  try { list = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(list)) return []
  return list.map((a, i) => {
    const item = (a ?? {}) as Record<string, unknown>
    return {
      name: typeof item.name === 'string' && item.name.trim() ? item.name : `artifact ${i + 1}`,
      content: typeof item.content === 'string' ? item.content : JSON.stringify(item.content ?? ''),
    }
  })
}

/** The text `read_report` returns. Pure, so the caps are testable without a store.
 *
 *  The summary is returned whole. Artifacts are cut at the caps above, and every cut says how much
 *  was shown, how long the artifact is, and its name — which for a result file is the path on the
 *  reporting lane's branch, the one place the whole text can still be read. */
export function formatReport(report: ArtifactReport, previouslyReadAt?: string | null): string {
  const from = report.roleId || report.terminalId
  const lines = [
    `Report #${report.id} from ${from} (terminal ${report.terminalId}), filed ${report.at}`
      + (report.taskId ? `, for task ${report.taskId}` : ', for no task') + '.',
    ...(report.head ? [`The lane's folder was ${report.branch ? `on branch ${report.branch}` : 'on no branch'} at commit ${report.head}.`] : []),
    ...(report.verdict ? [`Verdict: ${report.verdict}.`] : []),
    previouslyReadAt ? `Already read at ${previouslyReadAt}.` : 'Marked as read now.',
    '',
    'Summary:',
    report.summary,
  ]
  const artifacts = parseReportArtifacts(report.artifacts)
  lines.push('', artifacts.length ? `Artifacts (${artifacts.length}):` : 'Artifacts: none.')
  let budget = ARTIFACTS_MAX_CHARS
  for (const a of artifacts) {
    const size = a.content.length
    const shown = Math.max(0, Math.min(size, ARTIFACT_MAX_CHARS, budget))
    budget -= shown
    lines.push('', `--- ${a.name} (${size} characters) ---`)
    if (shown > 0) lines.push(a.content.slice(0, shown))
    if (shown < size) {
      lines.push(
        `[TRUNCATED by Operator: showed ${shown} of ${size} characters of "${a.name}" `
        + `(caps: ${ARTIFACT_MAX_CHARS} per artifact, ${ARTIFACTS_MAX_CHARS} for all of them). `
        + `If "${a.name}" is a file path, the whole file is at that path on the reporting lane's branch; `
        + `the whole report is also in this project's Comms log in Operator.]`,
      )
    }
    lines.push(`--- end of ${a.name} ---`)
  }
  return lines.join('\n')
}

/** One `list_reports` row. */
function listLine(r: ArtifactReport): string {
  const from = r.roleId || r.terminalId
  return `#${r.id}  ${r.at}  ${from}  ${r.ackedAt ? 'read' : 'unread'}  ${headline(r.summary, 100)}`
}

/** How a lane finds the task it is working on. Said by both tools that take one. */
const WHERE_THE_REF_IS =
  'the short ref after `task` in the header of the message that gave it to you, e.g. `3f9a2c1d` in '
  + '`[Operator · message from Operator · task 3f9a2c1d]`. The full task id works too.'

const TOOLS = [
  {
    name: 'report',
    description:
      'Hand your result to Operator directly. Use this INSTEAD OF (or as well as) writing a ' +
      '*-RESULT.md file: a file written inside your worktree is invisible to Operator and to ' +
      'every other lane. Pass the content itself in `artifacts` — never a path into your own ' +
      'checkout, which is exactly what gets lost.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'What you did and what came of it, in prose.' },
        taskId: { type: 'string', description: `The task this answers: ${WHERE_THE_REF_IS} Leave it out if the message has none.` },
        verdict: {
          type: 'string', enum: ['pass', 'changes'],
          description: 'Only for a review or a check of other work: `pass` when it can go ahead as it is, `changes` when something has to change first. Leave it out of any other report.',
        },
        artifacts: {
          type: 'array',
          description: 'Named blobs of CONTENT (not paths).',
          items: { type: 'object', properties: { name: { type: 'string' }, content: { type: 'string' } }, required: ['name', 'content'] },
        },
      },
      required: ['summary'],
    },
  },
  {
    name: 'dispatch',
    description:
      'Hand a task to another lane in THIS project. Operator resolves the lane, applies the '
      + 'delivery brakes, records the task, and answers with where to send. '
      + 'TWO STEPS: if the answer says `send`, you must then call SendMessage with the `to` and '
      + '`text` it gives you — this tool does not deliver, it routes. If the answer says '
      + '`launching`, Operator is starting that lane with your task as its opening brief and you '
      + 'send nothing.',
    inputSchema: {
      type: 'object',
      properties: {
        lane: { type: 'string', description: "The lane's role id or name, e.g. `code`." },
        task: { type: 'string', description: 'The task, in one line.' },
      },
      required: ['lane', 'task'],
    },
  },
  {
    name: 'reply',
    description:
      'Send one line to another lane in THIS project. Same two-step as `dispatch`: Operator '
      + 'answers with where to send, and you then call SendMessage with what it returns. Use it '
      + 'when a lane needs to know something that changes what it does next — not to narrate.',
    inputSchema: {
      type: 'object',
      properties: {
        lane: { type: 'string', description: "The lane's role id or name." },
        line: { type: 'string', description: 'The message, one line.' },
      },
      required: ['lane', 'line'],
    },
  },
  {
    name: 'worktree_done',
    description:
      'Release YOUR OWN worktree once your task is done and your work is committed on your branch. '
      + 'Takes no arguments: Operator finds the directory this lane was launched in. It refuses, and '
      + 'lists the files, if anything is uncommitted, and it refuses on a detached HEAD and on commits '
      + 'in a submodule that are on no remote. Commits on your branch are fine: the branch is kept. The worktree is removed when this session ends '
      + '(never while you are still running in it). Call mcp__operator__report after.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'read_report',
    description:
      'Read one report from a lane in THIS project in full: who sent it, when, the task it names, its '
      + 'whole summary and its artifacts. Use it on the id an `[Operator] report #<id>` line gives you. '
      + `Each artifact is shown up to ${ARTIFACT_MAX_CHARS.toLocaleString('en-US')} characters and all `
      + `of them together up to ${ARTIFACTS_MAX_CHARS.toLocaleString('en-US')}; `
      + 'anything past that is cut with a marker that says so. Marks the report as read.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'number', description: 'The report id, e.g. 42 for report #42.' } },
      required: ['id'],
    },
  },
  {
    name: 'list_reports',
    description:
      'List the latest reports from lanes in THIS project, newest first: id, lane, time, first line '
      + 'and whether it has been read. Read one in full with `read_report`.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'How many, 1-50. Default 10.' } },
    },
  },
  {
    name: 'task_status',
    description: "Tell Operator a task's status changed. Call it when you START and when you FINISH.",
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: `The task: ${WHERE_THE_REF_IS}` },
        status: { type: 'string', enum: ['queued', 'running', 'done', 'blocked'] },
      },
      required: ['id', 'status'],
    },
  },
]

// THE TOOL NAMES ARE BARE ON PURPOSE — `report`, not `operator__report`.
//
// Claude Code namespaces every MCP tool as `mcp__<server>__<tool>`. With the server named
// `operator` and the tools named `operator__report`, the name a lane actually sees was
// `mcp__operator__operator__report` — doubled, and matching nothing any prompt tells a lane to
// call. Verified by running a real lane against the packaged binary:
//
//   $ echo "list every tool starting with operator__" | claude -p --mcp-config '{"mcpServers":…}'
//   mcp__operator__operator__report
//   mcp__operator__operator__task_status
//
// So even with the `--mcp-config` flag finally wired, a lane told "call `operator__report`" would
// have searched its tool list, found nothing under that name, and gone quiet — which is precisely
// the symptom the audit was written about, reproduced one layer further in. Bare names make the
// exposed pair `mcp__operator__report` / `mcp__operator__task_status`, and `roster.ts`'s prompts
// name them that way.

const VALID_STATUS = new Set(['queued', 'running', 'done', 'blocked'])

/** How long a lane waits for Operator's routing decision before giving up. */
const VERDICT_TIMEOUT_MS = 15_000
const VERDICT_POLL_MS = 100

/** Wait for the app's verdict, SYNCHRONOUSLY.
 *
 *  `callTool` is synchronous and so is `handle` above it, because this process serves one stdio
 *  request at a time and nothing here has ever needed to interleave. Threading async through both
 *  for one tool would change the shape of every other. `Atomics.wait` on a throwaway buffer is the
 *  standard way to sleep a Node thread without a busy loop; better-sqlite3 is synchronous too, so
 *  the poll below is a plain read.
 *
 *  Returns null on timeout, and the caller says plainly that nothing was sent — a dispatch that
 *  silently did nothing is the failure this whole path exists to end. */
type StoredVerdict = NonNullable<ReturnType<ArtifactStore['dispatchVerdict']>>

function awaitVerdict(store: ArtifactStore, id: number): StoredVerdict | null {
  const sleeper = new Int32Array(new SharedArrayBuffer(4))
  const deadline = Date.now() + VERDICT_TIMEOUT_MS
  for (;;) {
    const v = store.dispatchVerdict(id)
    if (v) return v
    if (Date.now() >= deadline) return null
    Atomics.wait(sleeper, 0, 0, VERDICT_POLL_MS)
  }
}

/** A task as an answer names it: its ref and first words, so a lane that passed a wrong ref can see it. */
const taskWords = (t: KnownTask): string => `${taskRef(t.id)}${t.title ? ` ("${t.title.length > 80 ? `${t.title.slice(0, 79).trimEnd()}…` : t.title}")` : ''}`
const othersTask = (t: KnownTask): string =>
  `${taskWords(t)} belongs to the ${t.roleId} lane. Only that lane and the coordinator can use it. If you meant your own task, call this again with the ref from the message that gave it to you.`

function callTool(name: string, args: Record<string, unknown>): unknown {
  let caller: Caller
  try { caller = resolveCaller() } catch (e) { return errorResult(String((e as Error).message)) }

  let store: ArtifactStore
  try { store = new ArtifactStore() } catch (e) { return errorResult(`artifact store unavailable: ${e}`) }

  const at = new Date().toISOString()
  try {
    if (name === 'report') {
      const summary = typeof args.summary === 'string' ? args.summary.trim() : ''
      if (!summary) {
        return errorResult('`summary` is required — a report with nothing in it is the silence this tool exists to remove.')
      }
      // ONLY A TASK OF THIS PROJECT IS STORED. Anything else a lane passes would be read later as a
      // link, so the report is filed without one and the lane is told.
      const given = typeof args.taskId === 'string' ? args.taskId.trim() : ''
      const task = given ? store.resolveTask(caller.projectId, given) : null
      const taskId = task && mayMarkTask(task.roleId, caller.roleId) ? task.id : null
      const verdict = args.verdict === 'pass' || args.verdict === 'changes' ? args.verdict : null
      const artifactsJson = Array.isArray(args.artifacts) ? JSON.stringify(args.artifacts) : '[]'
      // Addressed: a lane's report is for its project's coordinator. `to_role` was never written, so
      // a report had a project but no addressee (X3). The coordinator's own report names nobody.
      const toRole = caller.roleId && !COORDINATOR_ROLE_IDS.includes(caller.roleId) ? 'operator' : null
      const id = store.insertReport(at, caller.terminalId, caller.projectId, caller.roleId, taskId, summary, artifactsJson, toRole, laneHead((process.env.OPERATOR_LANE_CWD ?? '').trim() || undefined), verdict)
      // CLAIMS ONLY THE INSERT. The old wording — "you do not need to relay it" — asserted that
      // someone would read this, and for the whole life of the Electron shell nobody could: there
      // was no UI consumer at all, so a landed report was exactly as invisible as a lost one. A
      // tool that overstates its own delivery teaches the model to stop saying things twice, and
      // that is only safe once delivery is real. Say what happened; do not promise an audience.
      return textResult(
        `Saved as report #${id} in Operator's store. That is the write, not a read receipt — a line `
        + `announcing it is typed into the coordinator the next time it is between turns, and the report `
        + `is marked delivered once that line has gone in. The full text stays in the project Comms log.`
        + (taskId ? ` It is linked to the task ${taskWords(task!)}.` : '')
        + (task && !taskId ? ` It is linked to no task: ${othersTask(task)}` : '')
        + (given && !task ? ` It is linked to no task: "${given.slice(0, 80)}" is not a task of this project.` : '')
        + (args.verdict != null && !verdict ? ' No verdict was stored: it is either `pass` or `changes`.' : ''),
      )
    }

    if (name === 'read_report' || name === 'list_reports') {
      // SCOPED TO THE CALLER'S PROJECT. A report is written for its project's coordinator, and a
      // lane may address only lanes of its own project; reading follows the same boundary.
      if (!caller.projectId) {
        return errorResult('this lane has no project on record, so Operator cannot tell which reports it may read.')
      }
      if (name === 'list_reports') {
        const n = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.floor(args.limit) : LIST_REPORTS_DEFAULT
        const limit = Math.min(LIST_REPORTS_MAX, Math.max(1, n))
        const rows = store.listProjectReports(caller.projectId, limit)
        if (!rows.length) return textResult('No reports in this project yet.')
        return textResult(
          `The latest ${rows.length} reports in this project, newest first (id, filed, lane, read or unread, first line). `
          + `Read one in full with mcp__operator__read_report(<id>).\n${rows.map(listLine).join('\n')}`,
        )
      }
      const raw = typeof args.id === 'string' ? Number(args.id.trim().replace(/^#/, '')) : args.id
      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) {
        return errorResult('`id` must be a report number, e.g. 42 for report #42.')
      }
      const report = store.getReport(raw)
      if (!report) return errorResult(`There is no report #${raw}.`)
      if (report.projectId !== caller.projectId) {
        return errorResult(
          report.projectId
            ? `Report #${raw} belongs to another project. You can read only reports from your own project.`
            : `Report #${raw} has no project on record, so it cannot be shown to any project's lanes.`,
        )
      }
      // The first read is the one that counts, so a second read does not move the time.
      if (!report.ackedAt) store.markReportAcked(report.id, at)
      return textResult(formatReport(report, report.ackedAt))
    }

    if (name === 'task_status') {
      const id = typeof args.id === 'string' ? args.id.trim() : ''
      const status = typeof args.status === 'string' ? args.status.trim() : ''
      if (!id || !status) return errorResult('`id` and `status` are both required.')
      if (!VALID_STATUS.has(status)) return errorResult('`status` must be one of: queued, running, done, blocked.')
      const task = store.resolveTask(caller.projectId, id)
      // STORED EITHER WAY. The app reads a `done` as "this lane finished" whatever the id is. It looks an
      // id that is not resolved here up once more, among this project's tasks only, and it asks
      // `mayMarkTask` again before it changes a task.
      store.insertStatus(at, caller.terminalId, caller.projectId, task?.id ?? id, status, caller.roleId)
      if (task && !mayMarkTask(task.roleId, caller.roleId)) {
        return textResult(`Recorded that this lane says ${status}, but no task was marked: ${othersTask(task)}`)
      }
      return textResult(task
        ? `Task ${taskWords(task)} marked ${status}.`
        : `Recorded that this lane says ${status}, but "${id.slice(0, 80)}" is not a task Operator knows in this project, so no task was marked.`)
    }

    if (name === 'dispatch' || name === 'reply') {
      const lane = typeof args.lane === 'string' ? args.lane.trim() : ''
      const body = typeof (name === 'dispatch' ? args.task : args.line) === 'string'
        ? String(name === 'dispatch' ? args.task : args.line).trim()
        : ''
      if (!lane || !body) {
        return errorResult(`\`lane\` and \`${name === 'dispatch' ? 'task' : 'line'}\` are both required.`)
      }
      if (hasControlChars(lane) || hasControlChars(body)) {
        // REFUSED, not cleaned. The body is typed into another lane's pty, and an ESC or other
        // control byte there can end the bracketed paste and type keys (security audit
        // 2026-10-01, H2). No real task needs one, so a body that carries one is refused whole
        // and the lane is told why, rather than delivered in a form it did not write.
        return errorResult('the message contains control characters (ESC or another control character other than tab and newline). Nothing was sent; remove them and retry.')
      }
      if (name === 'dispatch' && body.startsWith('-')) {
        // A task can become the receiving lane's `claude` command line, and a leading dash is what an
        // option looks like there. `buildArgs` ends the options with `--` first, so this is the
        // second guard, not the only one (security audit 2026-10-01, H3).
        return errorResult('a task may not start with "-". Nothing was sent; start it with a word and retry.')
      }
      if (!caller.projectId) {
        // Scope is the whole point of routing through Operator: a lane may only address lanes in
        // its own project, and a caller whose project cannot be established has no scope to be in.
        return errorResult('this lane has no project on record, so Operator cannot scope the dispatch.')
      }
      const id = store.openDispatch({
        terminalId: caller.terminalId, projectId: caller.projectId, roleId: caller.roleId,
        kind: name, lane, body,
      })
      const verdict = awaitVerdict(store, id)
      if (!verdict) {
        return errorResult(
          // NOT "use the sentinel": the OPERATOR-DISPATCH sentinel skips the delivery brakes, so
          // pointing a lane at it on a timeout offered a way around them.
          'Operator did not answer in time. Nothing was sent and no task was created. Retry once; '
          + 'if it fails again, tell the user that Operator is not answering dispatches.',
        )
      }
      // THE ANSWER IS JSON ON PURPOSE. The caller has to act on it — `send` means "now call
      // SendMessage with exactly these two fields" — and a sentence would have the model
      // reconstructing an address by eye.
      //
      // BUILT EXPLICITLY, not stringified from the row. The store column is `address`; the wire
      // contract this tool's own description promises is `to`, and so does the coordinator's
      // prompt. Stringifying the internal shape shipped `address` and left every real `send`
      // outcome with no field the lane was told to read — caught by QA (#653) through a real
      // round trip, because both ends were unit-tested in isolation and neither could see the
      // seam. Naming the wire fields here is what stops a column rename becoming a protocol
      // change.
      return textResult(JSON.stringify({
        outcome: verdict.outcome,
        to: verdict.address,
        text: verdict.text,
        taskId: verdict.taskId,
        reason: verdict.reason,
      }))
    }

    return errorResult(`unknown tool: ${name}`)
  } catch (e) {
    return errorResult(`could not store the call: ${e}`)
  } finally {
    store.close()
  }
}

/** `worktree_done`: check the caller's own worktree, and record a release for main to act on when
 *  this lane's pty exits. The directory comes from `OPERATOR_LANE_CWD`, set at spawn. */
async function worktreeDone(): Promise<unknown> {
  let caller: Caller
  try { caller = resolveCaller() } catch (e) { return errorResult(String((e as Error).message)) }
  const laneCwd = (process.env.OPERATOR_LANE_CWD ?? '').trim() || undefined
  const verdict = await evaluateWorktreeDone(laneCwd)
  if (!verdict.ok) return errorResult(verdict.message)
  let store: ArtifactStore
  try { store = new ArtifactStore() } catch (e) { return errorResult(`artifact store unavailable: ${e}. Nothing was changed.`) }
  try {
    const at = new Date().toISOString()
    store.insertRelease({
      at, terminalId: caller.terminalId, projectId: caller.projectId,
      appPid: (process.env.OPERATOR_APP_PID ?? '').trim() || null,
      path: verdict.path, branch: verdict.branch, sourceRepo: verdict.sourceRepo,
    })
    // FINISHED, NOT ORPHANED. The same signal as task_status(…, 'done'): the lane lifecycle reads
    // it as "this lane said it is done", so an automatic close records `reported-done` rather than
    // the went-quiet backstop. No task id matches it, and the poller acks it after stamping.
    store.insertStatus(at, caller.terminalId, caller.projectId, 'worktree_done', 'done')
    return textResult(
      `Released. The worktree ${verdict.path} will be removed when this session ends, not while you are `
      + `running in it. Your branch ${verdict.branch} is kept. If anything unsaved appears before then, the `
      + `worktree is kept instead. Now call mcp__operator__report with your result.`,
    )
  } catch (e) {
    return errorResult(`could not record the release: ${e}. Nothing was changed.`)
  } finally {
    store.close()
  }
}

/** One request in, one response out — or `null` for a notification, which must NOT be answered.
 *  Answering `notifications/initialized` with a result is a protocol error and pushes every
 *  later response one frame out of step. */
export function handle(req: Record<string, unknown>): Record<string, unknown> | Promise<Record<string, unknown>> | null {
  const id = req?.id
  if (id === undefined || id === null) return null
  const method = typeof req.method === 'string' ? req.method : ''
  const params = (req.params ?? {}) as Record<string, unknown>
  // THE ONE ASYNC TOOL. Checking a worktree for unsaved work runs git, and every other tool here is
  // a synchronous store write; so this one answers with a promise and `serve` awaits it.
  if (method === 'tools/call' && params.name === 'worktree_done') {
    return worktreeDone().then((result) => ({ jsonrpc: '2.0', id, result }))
  }

  switch (method) {
    case 'initialize':
      return { jsonrpc: '2.0', id, result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'operator', version: VERSION } } }
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: TOOLS } }
    case 'tools/call':
      return { jsonrpc: '2.0', id, result: callTool(String(params.name ?? ''), (params.arguments ?? {}) as Record<string, unknown>) }
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} }
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } }
  }
}

/** The stdio loop. One JSON object per line in, one per line out.
 *
 *  STDOUT IS THE PROTOCOL, so it is taken away from everything else first: `console.log` is
 *  rebound to stderr and the writer keeps a private handle. Chromium's own logging already goes
 *  to stderr, but that is an assumption about someone else's code, and a stray line here is a
 *  silently mangled frame rather than a crash. */
export function serve(): void {
  const write = process.stdout.write.bind(process.stdout)
  console.log = (...a: unknown[]) => console.error(...a)
  console.info = console.log
  console.debug = console.log

  const send = (obj: unknown) => write(`${JSON.stringify(obj)}\n`)
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', (raw) => {
    const line = raw.trim()
    if (!line) return
    let req: Record<string, unknown>
    // Malformed input is not worth killing the server for — the client may recover.
    try { req = JSON.parse(line) } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })
      return
    }
    const resp = handle(req)
    if (resp instanceof Promise) void resp.then(send)
    else if (resp) send(resp)
  })
  // Exit with the client.
  rl.on('close', () => process.exit(0))
}
