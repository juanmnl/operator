// THE TAILER — what makes Operator a live view rather than a terminal with a sidebar.
//
// Ported from `src-tauri/src/transcript.rs`. Claude Code writes a JSONL transcript per session
// at `~/.claude/projects/<slug>/<uuid>.jsonl`; this follows each registered session's file and
// turns appended lines into an `AgentSession` the renderer already knows how to draw. There is
// NO hook and no cooperation from Claude Code — the file is the whole interface, which is why
// the read has to be defensive at every step.
//
// The offset discipline is the load-bearing part. A partial trailing line is left unconsumed
// until its newline arrives (a JSON object split across two polls parses as garbage otherwise),
// and a file that SHRANK is treated as rotated and re-read from zero rather than seeked past
// its own end.
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, readdir, stat, mkdir, writeFile, type FileHandle } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { operatorDir } from './store'
import { SentPositions } from './sent-positions'
import { summarize, firstLine } from './tool-summary'
import { parseDispatches, parseReplies, directiveId } from './directives'
import { isApiRequestLine } from './usage'
import { waitingState, laneDescriptor, pidAlive, KNOWN_WAITING_FOR, type BusSession } from './session-bus'

/** How long after a lane's pty is spawned its missing descriptor is worth a log line. */
const DESCRIPTOR_GRACE_MS = 30_000
/** How long a lane may go without its first descriptor before it reads as waiting at a startup
 *  screen (review 2 N1). A normal start writes one within 0.14 to 0.68 s (probed on 2.1.340), so
 *  10 s leaves room for a loaded machine. */
export const STARTUP_SCREEN_MS = 10_000
import { descriptorExpected, type GateLane } from './write-gate'
// The RENDERER'S types, not a parallel set. The whole premise of this port is that the seam is
// derived rather than restated, and that has to include the payload shapes: a session this
// module builds must satisfy the same `AgentSession` the UI destructures.
import type { AgentSession, NarrationEntry, ActivityEntry, TodoItem } from '../../../src/shared/types'
import { isWorkPrompt } from '../../../src/shared/prompt-kind'

/** Narration entries retained per session in the LIVE payload. The durable history is the chat
 *  store's job; this is the tail the UI renders without a query. */
const NARRATION_CAP = 80
/** How much of a prompt is recorded before an ellipsis. Mirrored by TURN_TEXT_CAP in
 *  delivery-confirm.ts, which is what lets the frontend recognise its own truncated message. */
const PROMPT_TEXT_CAP = 4000
const QUEUED_CAP = 20
/** Capped here rather than at render time: a p90 tool_result is ~35KB and a few of those per
 *  session, held in every payload, is the difference between a snappy store and a heavy one. */
const TOOL_RESULT_CAP = 2000

export interface NewTrack {
  claudeSessionId: string; cwd: string; permissionMode?: string | null; projectId: string
  /** The Claude Code version spawned, when known (terminals `SpawnOptions.claudeVersion`). */
  claudeVersion?: string | null
  /** Where this lane's descriptors are: absent for the default folder, a path when its project sets
   *  `CLAUDE_CONFIG_DIR`, null when that value is not an absolute path and the folder cannot be told. */
  sessionsDir?: string | null
  /** Resumed into another conversation than `claudeSessionId` (AgentSession `resumeId`): its file
   *  is read from the start, as after an adoption, and the lane keeps `claudeSessionId` as its key. */
  resumeInto?: string
  /** Started with `--resume` (any resume: a wake, a restart, a relaunch). Its file already holds
   *  the conversation's earlier turns, which were announced when they were written. */
  resumed?: boolean
}


export interface DispatchEvent { id: string; sessionId: string; terminalId: string; role: string; task: string }
export interface ReplyEvent { id: string; sessionId: string; terminalId: string; projectId: string; to: string; text: string; ts: string }
/** A pending event and where its record was read: the conversation id being followed (`key`), its
 *  file and the record's offset (review #4215 L1). */
export interface Marked<T> { ev: T; key: string; file: string; at: number }
/** A directive or reply found past a resumed lane's last-sent position but written too long before
 *  its spawn to send (`UNSENT_MAX_AGE_MS`), or with no timestamp. Shown in the Comms log, never
 *  typed into a lane. `to` is the role or addressee as written; `ageMs` is absent with no timestamp. */
export interface SkippedEvent {
  id: string; kind: 'dispatch' | 'reply'; sessionId: string; terminalId: string; projectId: string
  to: string; text: string; writtenAt?: string; ageMs?: number; limitMs: number
}
/** The address a `SendMessage` call was aimed at, or null if this is not one.
 *
 *  Pulled out of the tracker so the attribution rule is testable on its own: it is what decides
 *  whether a delivery confirmation is emitted at all, and getting it wrong is silent — the task
 *  simply stays marked running forever with nobody able to tell that nothing was sent.
 *
 *  Only `SendMessage` counts. A lane makes plenty of other tool calls, and one of THOSE results
 *  attributed to a dispatch would be worse than no confirmation: it would confirm a delivery
 *  that never happened. */
export function sendMessageAddress(name: string, input: unknown): string | null {
  if (name !== 'SendMessage') return null
  const to = (input as Record<string, unknown> | null | undefined)?.to
  return typeof to === 'string' && to.trim() ? to : null
}

/** A lane's own `SendMessage` finished. The bus dispatch path routes the message but does not
 *  carry it, so this result is the ONLY confirmation that the thing Operator marked running was
 *  actually delivered — the pty path had no confirmation at all, and shipping the bus path
 *  without this made it the weaker of the two. Keyed by `to`, which is the address Operator
 *  handed the lane. */
export interface DeliveryEvent { sessionId: string; terminalId: string; to: string; result: string; ts: string }
/** The newest real prompt a lane has taken, by its transcript timestamp. Main uses it to cancel a
 *  `worktree_done` release that new work arrived after (see `cancelReleasesBefore`). */
export interface PromptEvent { terminalId: string; at: string }

const nowIso = () => new Date().toISOString()

/** Find a session's transcript. Claude Code slugifies the cwd into a directory name we do not
 *  reproduce — so rather than deriving the slug (a second implementation free to drift), scan
 *  the project dirs for the file named after the session uuid. */
async function findTranscript(sessionId: string): Promise<string | null> {
  const projects = join(homedir(), '.claude', 'projects')
  let entries
  try { entries = await readdir(projects, { withFileTypes: true }) } catch { return null }
  for (const e of entries) {
    if (!e.isDirectory()) continue
    const p = join(projects, e.name, `${sessionId}.jsonl`)
    try { if ((await stat(p)).isFile()) return p } catch { /* not this one */ }
  }
  return null
}

/** Does this transcript hold a turn `--resume` can open? Claude Code writes the file before the
 *  first prompt when it has records to keep (a lane with Remote Control on gets `custom-title`,
 *  `bridge-session`, `last-prompt` and the like), and `--resume` of such a file, or of an id with
 *  no file at all, prints "No conversation found" and exits. A `user` record that is not meta is
 *  the turn; a prompt and a typed slash command both write one. Stops at the first one. */
export async function hasUserTurn(path: string): Promise<boolean> {
  let stream
  try { stream = createReadStream(path, { encoding: 'utf8' }) } catch { return false }
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      if (!line.includes('"user"')) continue
      try {
        const v = JSON.parse(line) as Record<string, unknown>
        if (v.type === 'user' && v.isMeta !== true && v.isSidechain !== true) return true
      } catch { /* a partial or foreign line */ }
    }
    return false
  } catch {
    return false
  } finally {
    lines.close()
    stream.destroy()
  }
}

/** One session to look up: its id, and the `projects` directory its lane's Claude Code writes
 *  under (project-config.ts `laneProjectsDir`), or null when that directory is not known. */
export interface TurnLookup { id: string; projects: string | null }
/** `turn`: the transcript exists and holds a turn (`hasUserTurn`). `none`: it was looked for where
 *  the lane writes and has none, or is not there. An id in neither is unknown. */
export interface TurnAnswer { turn: string[]; none: string[] }

/** Which of these sessions `--resume` can open. For idle-lane suspension: a lane without a turn
 *  cannot be resumed, so it is never suspended, and a saved row without one is not offered for
 *  resume. A missing file means "none" only when it was looked for in the lane's own config dir.
 *  Where that dir is not known, or cannot be listed, the id is left unknown, so the caller keeps
 *  the lane up and restores it as before (review round 5, R5-1). */
export async function sessionsWithTurn(lookups: readonly TurnLookup[]): Promise<TurnAnswer> {
  const listed = new Map<string, Promise<string[] | null>>()
  const dirsOf = (projects: string) => {
    let dirs = listed.get(projects)
    if (!dirs) {
      dirs = readdir(projects, { withFileTypes: true })
        .then((es) => es.filter((e) => e.isDirectory()).map((e) => join(projects, e.name)))
        // No projects directory: nothing was ever written there. Any other failure is unknown.
        .catch((e: NodeJS.ErrnoException) => (e?.code === 'ENOENT' ? [] : null))
      listed.set(projects, dirs)
    }
    return dirs
  }
  const out: TurnAnswer = { turn: [], none: [] }
  const seen = new Set<string>()
  for (const { id, projects } of lookups) {
    // A session id is a uuid; anything else is not looked up as a path.
    if (seen.has(id) || !/^[0-9a-f-]{8,64}$/i.test(id)) continue
    seen.add(id)
    if (!projects) continue
    const dirs = await dirsOf(projects)
    if (!dirs) continue
    let found = false
    for (const dir of dirs) {
      const p = join(dir, `${id}.jsonl`)
      try { if (!(await stat(p)).isFile()) continue } catch { continue }
      found = true
      if (await hasUserTurn(p)) out.turn.push(id)
      else out.none.push(id)
      break
    }
    if (!found) out.none.push(id)
  }
  return out
}

/** The session phase, from the signals the tailer tracks. Pure so it can be tested without a
 *  Track. Called only while the pty is QUIET — that is what makes "waiting" mean "the turn ended
 *  and nobody is typing" rather than "nothing happened this instant".
 *
 *  Mirrors `derive_phase` in src-tauri/src/transcript.rs, argument for argument. */
/** How long a lane may claim to be compacting before the claim is dropped. See `phase`. */
export const COMPACTING_CEILING_MS = 5 * 60_000

export function derivePhase(
  runningTools: boolean,
  lastStopReason: string | null,
  lastWasUserPrompt: boolean,
  compacting: boolean,
  asking = false,
): string {
  // FIRST, ahead of the tool check, and deliberately. Inside the boundary→assistant window the
  // one thing known for certain is that the context was just rebuilt; an `openTools` entry
  // surviving from BEFORE the boundary is a tool whose result compaction has already dropped, so
  // reporting it as `running` is reporting a signal that has stopped being true. Same judgment as
  // `lastToolName` being cleared rather than left stale. The UI has rendered this phase since it
  // was defined; this is the first thing that ever emits it.
  if (compacting) return 'compacting'
  // AHEAD OF `runningTools`, because an open question IS an open tool: `AskUserQuestion` is a
  // tool_use whose result is the user's answer. Without this the lane reads `running` for as long
  // as the question sits there, which can be hours.
  if (asking) return 'asking'
  if (runningTools) return 'running'
  if (lastStopReason === 'tool_use') return 'running'
  if (lastWasUserPrompt) return 'running' // prompt sent, response not started yet
  return 'waiting'
}

/** The first line of an `AskUserQuestion` call's first question, capped at 160 characters, or ''.
 *  The input is `{ questions: [{ question, header, options, multiSelect }] }`; only the question
 *  text is kept, since it is what a notification may show. */
export function questionLine(input: unknown): string {
  const qs = input && typeof input === 'object' ? (input as { questions?: unknown }).questions : undefined
  const first = Array.isArray(qs) ? qs[0] : undefined
  const q = first && typeof first === 'object' ? (first as { question?: unknown }).question : undefined
  return typeof q === 'string' ? firstLine(q, 160) : ''
}

/** The `content` of the notice Claude Code writes after an idle compaction. See `applySystem`. */
const IDLE_COMPACT_NOTICE = 'Compacted while idle'

/** A local slash command's own records: the echo of what was typed and its output. Claude Code
 *  answers these itself, so no assistant record follows. */
export function isLocalCommandEcho(text: string): boolean {
  const t = text.trimStart()
  return ['<command-name>', '<command-message>', '<command-args>', '<local-command-'].some((p) => t.startsWith(p))
}

/** A `!` bash-mode command's records: `<bash-input>`, then one record with its output. NOT an
 *  echo by itself: bash mode queries the model afterwards, and 144 of the 145 commands on disk
 *  were followed by an assistant record. See `Track.bashUnqueried` for the exception. */
export function isBashModeRecord(text: string): boolean {
  const t = text.trimStart()
  return ['<bash-input>', '<bash-stdout>', '<bash-stderr>'].some((p) => t.startsWith(p))
}

/** Turns Claude Code injects that are not the user speaking. Recording them as prompts made
 *  the session summary read as the injected preamble instead of the actual task. */
export function isInjectedTurn(text: string): boolean {
  const t = text.trimStart()
  return ['<local-command-', '<command-name>', '<command-message>', '<command-args>',
    '<system-reminder>', '<task-notification>', '<synthetic>'].some((p) => t.startsWith(p))
}

/** A tool result is either a string or an array of blocks. FLATTEN THE ARRAY TO ITS TEXT —
 *  stringifying it kept about a third of real results as raw JSON, so the transcript showed
 *  `[{"type":"text","text":"…"}]` where the output should be. */
export function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b === 'object' ? (b as Record<string, unknown>).text : undefined))
      .filter((t): t is string => typeof t === 'string')
      .join('\n')
  }
  if (content == null) return ''
  return JSON.stringify(content)
}

/** A tool result that says the work went on in the background. Measured across this machine's
 *  transcripts (2.1.272–2.1.301): `Command running in background with ID: <id>. Output is being
 *  written to …` (Bash `run_in_background`), `… moved to the background (ID: <id>)` (a command that
 *  hit its timeout), `Async agent launched successfully.` (Agent) and `Workflow launched in
 *  background.` Each ends with a `<task-notification>` naming the same tool_use id. */
const BACKGROUND_RESULT = /^(?:Command running in background with ID:|Async agent launched|Workflow launched in background)|moved to the background \(ID: /

/** The tool_use ids a `<task-notification>` closes. One per notification; a record can carry
 *  several. The status (completed, failed, killed, stopped) does not matter: any of them ends it. */
/** The task id in a result that put work in the background: `… with ID: <id>`, `… (ID: <id>)` or
 *  `agentId: <id>`. A `<task-notification>` always names this id, and `TaskStop` takes it. */
export function backgroundTaskId(result: string): string | null {
  return /(?:\bID: |\bagentId: )([A-Za-z0-9_-]+)/.exec(result)?.[1] ?? null
}

/** The task ids a `<task-notification>` closes. Needed beside `notifiedToolUseIds` because an
 *  agent's notification can omit `<tool-use-id>`: measured 2026-12-04, two finished agents in one
 *  transcript stayed counted for two days and kept the lane from being suspended. */
export function notifiedTaskIds(text: string): string[] {
  if (!text.includes('<task-notification>')) return []
  return [...text.matchAll(/<task-id>([^<\s]+)<\/task-id>/g)].map((m) => m[1])
}

/** The task a `TaskStop` (or the older `KillShell`) result says it stopped. A stopped task gets no
 *  `<task-notification>`, so without this it stays counted for the life of the process: measured
 *  2026-12-04 on two lanes, one of them idle for eight days. */
export function stoppedTaskId(result: string): string | null {
  return /Successfully (?:stopped task|killed shell): ([A-Za-z0-9_-]+)/.exec(result)?.[1] ?? null
}

export function notifiedToolUseIds(text: string): string[] {
  if (!text.includes('<task-notification>')) return []
  return [...text.matchAll(/<tool-use-id>([^<\s]+)<\/tool-use-id>/g)].map((m) => m[1])
}

/** How far a background task's own timestamp may sit before the track's creation and still be this
 *  process's: the CLI writes its clock, main reads its own. */
const BACKGROUND_CLOCK_SLACK_MS = 5_000
/** Rounding between the time a descriptor was read and a transcript timestamp; both are this
 *  machine's clock. */
const REPLAY_CLOCK_SLACK_MS = 1_000
/** How long before a resumed lane's spawn a record past its last-sent position may have been written
 *  and still be sent. Older ones are not: they were written outside Operator (`claude -c`, another
 *  instance), or during an outage long enough that the work may have been done by hand since
 *  (review #4215 M1). Long enough for the last minutes before a quit or a crash. */
export const UNSENT_MAX_AGE_MS = 30 * 60_000
/** How many polls an adoption waits for the old file to stop growing (`poll`). Bounded: a file
 *  another process keeps writing must not stall the switch for good (review D1). */
const ADOPT_DRAIN_POLLS = 5
/** How much of a transcript one read takes in a piece (`read`). Doubled for a line longer than
 *  this, up to `LINE_MAX_BYTES`. */
export const READ_CHUNK_BYTES = 8 * 1024 * 1024
/** How much of a transcript one poll reads at most; the rest waits for the next tick. */
export const READ_BUDGET_BYTES = 64 * 1024 * 1024
/** A line longer than this is skipped. Under the longest string V8 can hold (536,870,888
 *  characters), so a line that is read can always be decoded. */
export const LINE_MAX_BYTES = 256 * 1024 * 1024

/** The offset of the first newline at or after `from`, or -1 when the file has none before `size`. */
async function nextLineEnd(fh: FileHandle, from: number, size: number): Promise<number> {
  const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, Math.max(1, size - from)))
  for (let pos = from; pos < size;) {
    const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, size - pos), pos)
    if (bytesRead === 0) return -1
    const nl = buf.subarray(0, bytesRead).indexOf(0x0a)
    if (nl >= 0) return pos + nl
    pos += bytesRead
  }
  return -1
}

/** The user's actual prompt text, or null. An array containing a tool_result is a RESULT turn,
 *  not a prompt — Claude Code uses the same `user` type for both. */
export function userPromptText(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  if (content.some((b) => b && typeof b === 'object' && (b as Record<string, unknown>).type === 'tool_result')) return null
  const out = content
    .filter((b) => b && typeof b === 'object' && (b as Record<string, unknown>).type === 'text')
    .map((b) => (b as Record<string, unknown>).text)
    .filter((t): t is string => typeof t === 'string')
    .join('')
  return out.trim() ? out : null
}

/** Claude Code's task statuses are an open string in the transcript and a closed union in the
 *  renderer. Anything unrecognised lands as `pending` rather than widening the union — an
 *  unknown status rendering as "not started yet" is the harmless direction. */
const asTodoStatus = (v: unknown): TodoItem['status'] =>
  v === 'in_progress' || v === 'completed' ? v : 'pending'

const cap = (s: string, n: number): string => ([...s].length > n ? `${[...s].slice(0, n).join('')}…` : s)

/** How long Claude Code's descriptor must say `busy` while the transcript says `waiting` before the
 *  lane reads `running` (`descriptorPhase`). A turn's first record reaches the file within a second
 *  or two of the descriptor going busy, so a few seconds of disagreement is ordinary. */
export const DESCRIPTOR_BUSY_AFTER_MS = 5_000
/** How long the transcript's phase and the descriptor may disagree before it is logged, once per lane
 *  and pair of values (`TickOptions.logPhase`). */
export const PHASE_DISAGREE_LOG_MS = 30_000
/** A tick still running after this long is logged, and the next one starts without waiting for it
 *  (`Transcript.nextTick`). A tick reads local files and takes milliseconds to a few seconds. */
export const TICK_STUCK_MS = 30_000

/** THE CLI'S OWN DESCRIPTOR BREAKS A TIE between the transcript and the pty (2026-12-17).
 *
 *  - The turn has ended (`turn_duration`, no turn since) and the descriptor says `idle` or `shell`
 *    (a background command): `waiting`, whatever the pty prints. A lane holding a dev server keeps
 *    printing, and pty output read as a turn kept such lanes `running` for hours on the rail.
 *    Not in the seconds after a Return (`submittedRecently`), when the next turn may have begun
 *    before its record is written.
 *  - The descriptor has said `busy` for `DESCRIPTOR_BUSY_AFTER_MS` while the transcript says
 *    `waiting` and shows no turn end: `running`. Not between turns: Claude Code compacts an idle lane
 *    without writing anything until the compaction is done (52 s in a sample), and that wait reads
 *    `waiting` (0.28.3), whatever the descriptor says during it.
 *
 *  No descriptor, or a status this does not know, changes nothing. */
export function descriptorPhase(phase: string, status: string | undefined, o: {
  turnEnded: boolean
  submittedRecently: boolean
  /** Since when the descriptor has said `busy` while the transcript said `waiting`. */
  busySinceMs: number | undefined
  nowMs: number
}): string {
  if (status === 'idle' || status === 'shell') {
    return phase === 'running' && o.turnEnded && !o.submittedRecently ? 'waiting' : phase
  }
  if (status === 'busy' && phase === 'waiting' && !o.turnEnded && o.busySinceMs !== undefined && o.nowMs - o.busySinceMs >= DESCRIPTOR_BUSY_AFTER_MS) return 'running'
  return phase
}

/** Do the transcript's phase and the descriptor's status say opposite things? */
export function phaseDisagrees(phase: string, status: string | undefined): boolean {
  if (status === 'idle' || status === 'shell') return phase === 'running' || phase === 'compacting'
  return status === 'busy' && phase === 'waiting'
}

/** One live session's derived state.
 *
 *  EXPORTED, and `apply` with it, so this tailer can be driven from a test the way the Rust one
 *  already can. The two are kept in lockstep by hand, and the asymmetry was doing real harm: the
 *  sidechain defect below existed in both, and only the Rust half had a seam to catch it through. */
export class Track {
  file: string | null = null
  offset = 0
  /** The session id whose transcript is read in place of the lane's own, once Claude Code has
   *  moved the session to a new file. See `applyContinuedIn`. */
  continuedIn: string | null = null
  /** A move read in the current chunk, applied once the chunk is consumed. */
  private moveTo: string | null = null
  /** When the move was written (the `continued-in` record's timestamp). */
  private moveAtMs = 0
  /** The session id the lane's own process now carries, when it is not the one being read
   *  (`follow`): applied by `poll` once the file being read has nothing left. */
  private adoptTo: string | null = null
  /** When the lane's process was last seen on the id being read: the switch came after it. */
  private onIdSinceMs = 0
  /** Which records of the file being read were there before the switch to it (`isReplay`).
   *  `byOffset`: judged by offset alone, from a stored last-sent position. `lookup`: the conversation
   *  whose stored position to look up on the file's first read. */
  private replay: { sinceMs: number; belowOffset: number; slackMs?: number; byOffset?: true; lookup?: string } | null = null
  /** The next adoption's boundary is exact (`follow` after a share): no clock slack. */
  private exactSince = false
  /** The record being applied is a replay (`isReplay`): it rebuilds derived state and emits nothing. */
  private replaying = false
  /** The record being applied was written before this lane's process started (`isStale`). */
  private stale = false
  /** The record being applied is past the last-sent position and too old to send (`isReplay`): its
   *  directives and replies are reported as skipped (`SkippedEvent`). */
  private skipping = false
  /** `continuedIn` is an id the lane's own process moved to (`follow`), not a `continued-in` move. */
  private adopted = false
  /** Polls the pending adoption has waited on the old file (`ADOPT_DRAIN_POLLS`). */
  private adoptWaits = 0
  /** The id the lane's own process is on when another live lane follows it (`share`), and that
   *  lane's terminal. Not adopted (review D1). */
  sharedId: string | null = null
  sharedWith: string | null = null
  ended = false
  dirty = false
  /** The last read reached the end of the file (`read`, `READ_BUDGET_BYTES`). */
  caughtUp = false
  /** The last error `tick` met on this lane, so it is logged once (`Transcript.tick`). */
  tickError: string | undefined = undefined
  /** A tick is on this lane now. Another tick skips it (`Transcript.nextTick`). */
  inTick = false
  /** Since when the descriptor has said `busy` while the transcript said `waiting` (`descriptorPhase`). */
  busyWhileWaitingSince: number | undefined = undefined
  /** The transcript's phase and the descriptor's status while they disagree, and since when. */
  disagreement: { key: string; sinceMs: number } | undefined = undefined
  /** Disagreements already logged for this lane, by pair of values (`PHASE_DISAGREE_LOG_MS`). */
  readonly disagreementsLogged = new Set<string>()
  lastPhase = ''
  summary: string | null = null
  startedAt: string | null = null
  lastActivityAt = ''
  model: string | null = null
  usage = { input: 0, output: 0, cacheRead: 0 }
  lastUsageMsgId: string | null = null
  lastStopReason: string | null = null
  lastWasUserPrompt = false
  /** Transcript timestamp of the newest WORK prompt, taken at the moment the lane TOOK IT UP: a
   *  main-thread user turn, or a queued prompt's `remove` (consumed mid-turn). Not the `enqueue`:
   *  a prompt queued before `worktree_done` and taken up after it is new work after the release
   *  (review round 2, R2-2). Injected turns, Operator's notices and replies are excluded
   *  (`isWorkPrompt`, R2-3). ISO, so it compares as a string. */
  lastPromptAt = ''
  /** The value last emitted as a `prompt` event, so each new prompt is announced once. */
  emittedPromptAt = ''
  /** Between a `compact_boundary` record and the next REAL record. See `applySystem`. */
  compacting = false
  /** When the boundary landed, for the ceiling below. */
  compactingSinceMs = 0
  /** A main-thread `turn_duration` has been written and no turn has started since. See
   *  `applySystem`. */
  turnEnded = false
  /** A `<local-command-caveat>` was the last main-thread text record, so the `!` bash command that
   *  follows will not query the model. The 2.1.300 binary writes the caveat ahead of the bash
   *  records only when it skips the query (the command was backgrounded, interrupted or aborted, or
   *  a setting turns the query off). Seen once on disk (2.1.272, a command moved to the background
   *  at its timeout). Cleared by the bash output record and by any other text record. */
  bashUnqueried = false
  /** Timestamp of a main-thread usage-limit record that nothing has followed yet: an assistant record
   *  with `isApiErrorMessage: true` and `error: "rate_limit"`. From 2.1.234 Claude Code waits at a
   *  claude.ai usage limit and continues by itself at the reset, and ending the process cancels the
   *  wait (lib/idle-suspend). Cleared by the next main-thread assistant record that is not such an
   *  error, and by the next prompt. ISO; empty when none. */
  usageLimitAt = ''
  /** Effort as the transcript reports it, latest wins — present on every assistant record. */
  effort: string | null = null
  /** Latest main-thread prompt size — see where it is assigned. Distinct from `usage`, which is
   *  cumulative and cannot answer "how full is the context right now". */
  contextTokens = 0
  /** `compact_boundary` records seen on THIS session. Distinct from `SessionUsage.compactions`,
   *  which is a windowed historical count from the usage module. */
  compactions = 0
  lastToolName: string | null = null
  openTools = new Set<string>()
  /** The tool name of each id in `openTools`, for the approval line (`approvalToolName`). */
  openToolNames = new Map<string, string>()
  /** From the lane's session descriptor on the last tick (session-bus `waitingState`): a dialog is
   *  open, so the lane must not be typed into. */
  dialogOpen = false
  /** While the last tick's phase was `approval`: the tool waiting, when known. */
  approvalTool: string | undefined = undefined
  /** The pid of the descriptor that matched this lane last, so the write gate reads one file. */
  busPid: number | undefined = undefined
  /** The process a match by id found when it was not the pty's own (session-bus `laneDescriptor`):
   *  only that pid with that start time is this lane from then on. */
  pinned: { pid: number; startedAt?: number } | undefined = undefined
  /** A descriptor has matched this lane at least once (main write-gate `GateLane.descriptorSeen`). */
  descriptorSeen = false
  /** No descriptor yet, `STARTUP_SCREEN_MS` after the spawn, on a CLI that writes one: Claude Code
   *  is most likely showing a startup dialog, which it draws before writing the descriptor. */
  startupScreen = false
  /** When the descriptor was last read as `waiting`, by a tick or by the write gate (write-gate
   *  `WAITING_SETTLE_MS`). */
  lastWaitingAt: number | undefined = undefined
  /** Open `AskUserQuestion` tool_use ids on the MAIN thread, each with the first line of its first
   *  question ('' when the input carried none). A subset of `openTools`, removed by the same
   *  tool_result (answered, declined or interrupted — any result closes the question). */
  openQuestions = new Map<string, string>()
  inSidechain = false
  activeSubagents = 0
  /** Background tasks started and not yet notified as finished: tool_use id → the result record's
   *  timestamp. See `BACKGROUND_RESULT`. */
  background = new Map<string, string>()
  /** The same tasks by task id → tool_use id, for a close that names only the task. */
  backgroundByTask = new Map<string, string>()
  narration: NarrationEntry[] = []
  activity: ActivityEntry[] = []
  queued: NarrationEntry[] = []
  tasks: Array<[string, TodoItem]> = []
  taskN = 0
  /** The DURABLE key half of (session_id, seq). Owned by the track, not by the flush: a tool
   *  row is written when the CALL is seen and rewritten when its RESULT arrives, and the two
   *  must land on the same seq or the store gets two rows instead of one. */
  narrationSeq = 0
  /** tool_use id → the seq its block was written at, so a result arriving later re-queues that
   *  same seq rather than appending a new row. */
  toolSeqs = new Map<string, number>()
  pending: Array<[number, NarrationEntry]> = []
  /** Each held with where its record was read (`Marked`), so one already sent is not sent again. */
  pendingDispatches: Marked<DispatchEvent>[] = []
  pendingReplies: Marked<ReplyEvent>[] = []
  pendingDeliveries: Marked<DeliveryEvent>[] = []
  pendingSkipped: Marked<SkippedEvent>[] = []
  /** Where the record that set `lastPromptAt` was read. */
  promptMark: Omit<Marked<unknown>, 'ev'> | null = null
  /** The offset of the record being applied. */
  private recordAt = 0
  /** How far each file was read since events were last sent, by the conversation id it was read
   *  under: what `Transcript` stores as sent once they go out. Kept per id because a read that
   *  crosses a `continued-in` move ends with no file to name (review #4215 L2). */
  readMarks = new Map<string, { file: string; offset: number }>()
  /** `SendMessage` tool_use id → the address it was sent to, held until its result arrives. Only
   *  `SendMessage` calls are tracked, so a lane's ordinary tool traffic costs nothing here. */
  openSends = new Map<string, string>()

  /** `spawnedAtMs`: when the pty this track follows was started. A resumed transcript still holds
   *  the background tasks of the process before it, which died with it and are never notified.
   *  `sent`: how far each conversation's events were sent, by this run or an earlier one
   *  (`SentPositions`). */
  constructor(readonly terminalId: string, readonly track: NewTrack, readonly spawnedAtMs = Date.now(), private readonly sent?: Pick<SentPositions, 'get' | 'drop'>) {
    if (track.resumeInto && track.resumeInto !== track.claudeSessionId) {
      this.continuedIn = track.resumeInto
      this.adopted = true
      // The resumed conversation's records were written by earlier processes. Those written while
      // this lane followed it were announced then; the rest never were this lane's events.
      this.replay = { sinceMs: spawnedAtMs, belowOffset: Number.MAX_SAFE_INTEGER }
    } else if (track.resumed) {
      // A RESUME ON THE LAUNCH ID IS A REPLAY TOO. Its file is read from the start, and without a
      // window every old directive, reply, delivery and the last prompt fired again, and only the
      // renderer's seen-list (the last 500 ids) kept them from being acted on (review #4208 L2).
      this.replay = { sinceMs: spawnedAtMs, belowOffset: Number.MAX_SAFE_INTEGER }
    }
    // WHERE THE LAST RUN STOPPED SENDING, when it is known. The spawn time drops what the previous
    // run wrote and never sent: a directive written in the last second before a quit, or one a hung
    // or broken read never reached (review #4211 L-a). Looked up on the file's first read, not here:
    // on a restart in place the old track's last tick stores a newer position after this one is
    // registered (review #4215 L1).
    if (this.replay && sent) this.replay = { ...this.replay, lookup: this.followedId() }
  }

  /** The conversation to `--resume` when it is not the launch id: one the lane's own process moved
   *  to (`follow`), not one a `continued-in` record named (that is a background session's). */
  resumeTarget(): string | undefined {
    return this.adopted && this.continuedIn && this.continuedIn !== this.sessionId ? this.continuedIn : undefined
  }

  get sessionId(): string { return this.track.claudeSessionId }

  /** A CEILING on the compacting phase, because the record that ends it may never arrive.
   *
   *  A compaction takes seconds to a couple of minutes (the longest measured in a real transcript
   *  was 134s of `durationMs`). Five minutes is comfortably past that, so a lane still claiming
   *  to compact after it is a lane whose closing record never came — and reporting `compacting`
   *  forever is worse than falling back to what the transcript otherwise says, because the rest
   *  of the app refuses to talk to a compacting lane. */
  phase(): string {
    const stuck = this.compacting && this.compactingSinceMs > 0
      && Date.now() - this.compactingSinceMs > COMPACTING_CEILING_MS
    return derivePhase(this.openTools.size > 0, this.lastStopReason, this.lastWasUserPrompt, this.compacting && !stuck, this.openQuestions.size > 0)
  }

  /** The tool a permission prompt is most likely for: the name every open tool call shares, or
   *  undefined when none is open or they differ. The descriptor does not name the tool, and the
   *  transcript does not say which open call the prompt belongs to, so two different names are
   *  "unknown" rather than a guess. */
  approvalToolName(): string | undefined {
    const names = new Set(this.openToolNames.values())
    return names.size === 1 ? [...names][0] : undefined
  }

  /** Drop everything DERIVED from the transcript, keeping the track's identity. Called when the
   *  file is re-read from the start, so the rebuilt state describes the file that exists now. */
  private resetForReread(): void {
    this.summary = null
    this.startedAt = null
    this.model = null
    this.usage = { input: 0, output: 0, cacheRead: 0 }
    this.lastUsageMsgId = null
    this.lastStopReason = null
    this.lastWasUserPrompt = false
    this.lastPromptAt = ''
    this.compacting = false
    this.compactingSinceMs = 0
    this.turnEnded = false
    this.bashUnqueried = false
    this.usageLimitAt = ''
    this.contextTokens = 0
    this.compactions = 0
    this.effort = null
    this.lastToolName = null
    this.openTools.clear()
    this.openToolNames.clear()
    this.openQuestions.clear()
    // A re-read replays every `SendMessage` in the file. Clearing here keeps the map from
    // holding ids the replay is about to re-add, and the renderer consumes each pending delivery
    // once, so a replayed result finds nothing to attribute and is ignored.
    this.openSends.clear()
    this.inSidechain = false
    this.activeSubagents = 0
    this.background.clear()
    this.backgroundByTask.clear()
    this.narration.length = 0
    this.narrationSeq = 0
    this.toolSeqs.clear()
    this.activity.length = 0
    this.queued.length = 0
    this.tasks.length = 0
    this.taskN = 0
    // `pending*` are outbound queues, not derived state — anything already parsed and not yet
    // emitted still needs to go out. What the re-read finds again is not queued (`isReplay`).
  }

  /** The single choke point for a narration entry: assign its durable seq, queue it for the
   *  chat store, append to the capped live tail, mark dirty. One place so seq assignment and
   *  persistence cannot be forgotten at a call site. Returns the seq. */
  private pushNarration(e: NarrationEntry): number {
    const seq = this.narrationSeq++
    // A SNAPSHOT into the queue, not the live object. `pending` crosses an event boundary to
    // main and is written asynchronously; the live entry keeps being mutated (a tool result
    // attaches to its call in place), so sharing the reference lets a later mutation rewrite a
    // row that was already handed over. The Rust clones here for the same reason.
    this.pending.push([seq, { ...e, tool: e.tool ? { ...e.tool } : undefined }])
    this.narration.push(e)
    if (this.narration.length > NARRATION_CAP) {
      // EVICT TOOL BLOCKS FIRST. Tool entries share this cap with prose, and a tool-heavy turn
      // produces dozens — enough to evict the answers the user is actually reading. Falls back
      // to prose only when there are no tool entries left. Order is preserved either way: this
      // drops, it never reorders.
      //
      // Safe because the cap bounds only the live tail shipped in `session:update` — every
      // entry is already queued for chat.db, and the reading surface merges the durable
      // history with this tail. Nothing is lost, only deferred to the store.
      let over = this.narration.length - NARRATION_CAP
      for (let i = 0; over > 0 && i < this.narration.length; ) {
        if (this.narration[i].kind === 'tool') { this.narration.splice(i, 1); over-- }
        else i++
      }
      if (over > 0) this.narration.splice(0, over)
    }
    this.dirty = true
    return seq
  }

  /** The lane's own process carries `sessionId` now (session-bus `laneDescriptor`): `/clear`,
   *  `/resume`, `/branch` and plan approval with "clear context" change it in place and write no
   *  `continued-in` (dev/results/in-lane-clear-probe-2026-12-08.md). Either direction: `/resume` can
   *  go back to the launch id. `nowMs` is when it was read. */
  follow(sessionId: string, nowMs: number): void {
    const wasShared = this.sharedId
    if (wasShared !== null) {
      this.sharedId = null
      this.sharedWith = null
      this.dirty = true
      // The other lane wrote that conversation while both were in it: nothing in it from before now
      // is this lane's to announce.
      // Exact, with no clock slack: those records are the other lane's, however recent.
      if (wasShared === sessionId) { this.onIdSinceMs = nowMs; this.exactSince = true }
    }
    const reading = this.continuedIn ?? this.sessionId
    if (sessionId === reading) {
      this.adoptTo = null
      this.onIdSinceMs = nowMs
      return
    }
    if (this.adoptTo === sessionId) return
    if (!/^[0-9a-f-]{8,64}$/i.test(sessionId)) return
    this.adoptTo = sessionId
    this.adoptWaits = 0
  }

  /** The lane's own process is on `sessionId`, which the live lane on `withTerminal` follows: `/resume`
   *  picked that lane's conversation (review D1). Not adopted: reading it would announce the other
   *  lane's directives as this lane's, and resuming it would put two CLIs on one conversation. The
   *  lane stays on the file it was reading, its resume target is unchanged, and main's gate holds
   *  Operator's writes (`shared-conversation`), since a message typed in would land in a conversation
   *  two lanes use. True when this is news. */
  share(sessionId: string, withTerminal: string): boolean {
    this.adoptTo = null
    if (this.sharedId === sessionId && this.sharedWith === withTerminal) return false
    this.sharedId = sessionId
    this.sharedWith = withTerminal
    this.dirty = true
    return true
  }

  /** Does this lane follow `sessionId`: its launch id, the id it reads, or one it is about to adopt? */
  follows(sessionId: string): boolean {
    return this.sessionId === sessionId || this.continuedIn === sessionId || this.adoptTo === sessionId
  }

  /** The id whose transcript is read now. */
  followedId(): string { return this.continuedIn ?? this.sessionId }

  async poll(): Promise<void> {
    const processed = await this.read()
    // Switch only once the old file has nothing left. What the last read found goes out with this
    // tick's update first: a prompt read there is the delivery proof for a message submitted just
    // before the switch, and the reset below would drop it from the session's messages. At most
    // `ADOPT_DRAIN_POLLS` polls: a file something else keeps writing does not stop the switch.
    if (this.adoptTo === null) return
    if (processed && this.adoptWaits++ < ADOPT_DRAIN_POLLS) return
    this.adoptWaits = 0
    const id = this.adoptTo
    this.adoptTo = null
    const file = await findTranscript(id)
    let size = 0
    if (file) { try { size = (await stat(file)).size } catch { /* gone again */ } }
    this.continuedIn = id === this.sessionId ? null : id
    this.adopted = true
    this.moveTo = null
    this.file = file
    this.offset = 0
    this.replay = { sinceMs: this.onIdSinceMs || this.spawnedAtMs, belowOffset: size, ...(this.exactSince ? { slackMs: 0 } : {}) }
    this.exactSince = false
    this.resetForReread()
    this.dirty = true
    await this.read()
  }

  /** WAS THIS RECORD ALREADY IN THE FILE WHEN THE LANE SWITCHED TO IT? A resumed file holds the
   *  conversation's old turns and a branched one opens with copies of them. Re-read, they rebuild
   *  the derived state; as events (a directive, a delivery result, a prompt, a usage limit) they
   *  happened before, so they must not fire again.
   *
   *  A copy carries `forkedFrom`. Otherwise its timestamp: the lane's process was still on the
   *  previous id at `sinceMs`, so a record from before then was not written by this switch. A record
   *  without one is judged by where it sits in the file. */
  private isReplay(v: Record<string, unknown>, offset: number): boolean {
    const r = this.replay
    if (!r) return false
    if (v.forkedFrom !== undefined && v.forkedFrom !== null) return true
    // A stored last-sent position is exact: what is past it was never sent. It is sent now only if it
    // was written at most `UNSENT_MAX_AGE_MS` before this spawn, or after it; a record with no
    // timestamp cannot show that, so it is not (review #4215 M1).
    if (r.byOffset) {
      if (offset < r.belowOffset) return true
      const t = typeof v.timestamp === 'string' ? Date.parse(v.timestamp) : NaN
      return Number.isNaN(t) || t < this.spawnedAtMs - UNSENT_MAX_AGE_MS
    }
    const t = typeof v.timestamp === 'string' ? Date.parse(v.timestamp) : NaN
    if (!Number.isNaN(t)) return t < r.sinceMs - (r.slackMs ?? REPLAY_CLOCK_SLACK_MS)
    return offset < r.belowOffset
  }

  /** WAS THIS RECORD WRITTEN BEFORE THIS LANE'S PROCESS STARTED? The same as `isReplay`, except
   *  under a stored last-sent position: a record the earlier run never sent still fires as an event,
   *  but a state it set is the old process's. A usage limit is one: ending the process cancelled
   *  that wait (idle-suspend), so it is not this process's. */
  private isStale(v: Record<string, unknown>): boolean {
    const r = this.replay
    if (!r?.byOffset) return this.replaying
    if (this.replaying) return true
    const t = typeof v.timestamp === 'string' ? Date.parse(v.timestamp) : NaN
    return !Number.isNaN(t) && t < this.spawnedAtMs - REPLAY_CLOCK_SLACK_MS
  }

  /** Where the record being applied was read. */
  private mark(): Omit<Marked<unknown>, 'ev'> {
    return { key: this.followedId(), file: this.file ?? '', at: this.recordAt }
  }

  /** Read what the file has past `offset`. True when a record was applied. */
  private async read(): Promise<boolean> {
    if (!this.file) this.file = await findTranscript(this.continuedIn ?? this.sessionId)
    if (!this.file) return false
    let fh
    try { fh = await open(this.file, 'r') } catch { return false }
    try {
      const { size } = await fh.stat()
      // A stored last-sent position is for one file at one length or more. None, another file, or a
      // shorter one, is not what was sent from: the window stays on time.
      // A FILE SHORTER THAN ITS STORED POSITION was truncated or rewritten: the offset names nothing
      // in it now, and every record below it would be dropped at emit as sent (review #4218 L2).
      const stored = this.sent?.get(this.followedId())
      if (stored && stored.file === this.file && size < stored.offset) this.sent?.drop(this.followedId(), this.file)
      const r = this.replay
      if (r?.lookup !== undefined) {
        const { lookup, ...rest } = r
        const p = this.sent?.get(lookup)
        this.replay = p && p.file === this.file && size >= p.offset
          ? { sinceMs: r.sinceMs, belowOffset: p.offset, byOffset: true }
          : rest
      }
      // A file that shrank was rotated or truncated: re-read from zero rather than seek past
      // its own end and then never see anything again.
      //
      // AND DISCARD WHAT WAS PARSED FROM THE OLD FILE. Resetting only the offset — which is
      // what the Rust does — re-applies every line of the new file ON TOP of the state derived
      // from the old one, so the session shows the truncated content twice and its token totals
      // are the sum of both. Latent there because transcripts do not normally shrink; caught
      // here by the rotation test, and cheaper to fix than to leave as a trap.
      if (size < this.offset) { this.offset = 0; this.resetForReread() }
      if (size === this.offset) { this.caughtUp = true; return false }

      // IN BOUNDED CHUNKS, each line decoded on its own. The whole unread part used to be read into
      // one buffer and decoded as one string, and a string cannot be longer than 536,870,888
      // characters. On 2026-12-17 a lane with a 588 MB transcript was woken (enfant-terrible Code,
      // 06:12:25Z): its first read threw on every tick, the throw left `tick` before it sent
      // anything, and no lane's phase reached the window for eight and a half hours
      // (dev/results/phase-and-announce-fixes-2026-12-17.md). At most `READ_BUDGET_BYTES` per
      // poll: the rest is read on the next ticks, so a long history does not hold main for seconds.
      let processed = false
      let chunk = READ_CHUNK_BYTES
      let budget = READ_BUDGET_BYTES
      while (this.offset < size && budget > 0) {
        const want = Math.min(size - this.offset, chunk)
        const buf = Buffer.allocUnsafe(want)
        const { bytesRead } = await fh.read(buf, 0, want, this.offset)
        if (bytesRead === 0) break
        // A partial trailing line is LEFT UNCONSUMED. Claude Code appends a whole JSON object
        // per line but the write is not atomic, so half a line is normal — parsing it would
        // drop the turn and advancing past it would lose it for good.
        const lastNl = buf.lastIndexOf(0x0a, bytesRead - 1)
        if (lastNl < 0) {
          // No line ends in this chunk. At the end of the file that is a line still being written.
          if (this.offset + bytesRead >= size) break
          // Otherwise the line is longer than the chunk: read more of it, up to `LINE_MAX_BYTES`.
          if (chunk < LINE_MAX_BYTES) { chunk = Math.min(chunk * 2, LINE_MAX_BYTES); continue }
          // Longer still: no record that size is one this tailer reads. Skip to the next line end.
          const end = await nextLineEnd(fh, this.offset + bytesRead, size)
          if (end < 0) break
          budget -= end + 1 - this.offset
          this.offset = end + 1
          chunk = READ_CHUNK_BYTES
          continue
        }
        let start = 0
        while (start <= lastNl) {
          const nl = buf.indexOf(0x0a, start)
          const at = this.offset + start
          const line = buf.toString('utf8', start, nl).trimEnd()
          start = nl + 1
          // Request records carry no turn, prompt or tool state, and one is appended per model call.
          if (!line || isApiRequestLine(line)) continue
          let v: Record<string, unknown>
          try { v = JSON.parse(line) } catch { continue /* not JSON — skip the line, keep the offset */ }
          if (!v || typeof v !== 'object') continue
          this.replaying = this.isReplay(v, at)
          this.recordAt = at
          const promptBefore = this.lastPromptAt
          this.skipping = this.replaying && !!this.replay?.byOffset && at >= this.replay.belowOffset && (v.forkedFrom === undefined || v.forkedFrom === null)
          this.stale = this.isStale(v)
          try { this.apply(v); processed = true } catch { /* a record this tailer cannot read */ }
          // A replayed prompt is not a new one (`isReplay`).
          if (this.replaying) this.emittedPromptAt = this.lastPromptAt
          else if (this.lastPromptAt !== promptBefore) this.promptMark = this.mark()
          this.replaying = false
          this.skipping = false
          this.stale = false
        }
        this.offset += start
        budget -= start
        chunk = READ_CHUNK_BYTES
      }
      this.caughtUp = this.offset >= size
      if (processed) this.dirty = true
      this.readMarks.set(this.followedId(), { file: this.file, offset: this.offset })
      // The session moved to another file: read that one from its start. It opens with a copy of
      // this one's history, so the derived state is rebuilt from it, as after a rotation. Once the old
      // file is read to its end, as when it was read in one piece.
      if (this.moveTo && this.caughtUp) {
        const movedTo = this.moveTo
        this.caughtUp = false
        this.continuedIn = this.moveTo
        this.moveTo = null
        this.adoptTo = null
        this.adopted = false
        this.file = null
        this.offset = 0
        // The copied history is not new either; what was written after the move is. Unless a run
        // already sent from the new file: then its stored position is the boundary there, looked up
        // on its first read (review #4215 L2).
        // On a resumed lane the move may be days old; what the new file holds from before this spawn
        // was written by an earlier process, so the window starts no earlier than the spawn, as the
        // constructor's does (review #4218 L1). On a live lane the move comes after the spawn.
        const movedAt = this.moveAtMs || Date.now()
        const sinceMs = this.track.resumed || this.track.resumeInto ? Math.max(movedAt, this.spawnedAtMs) : movedAt
        this.replay = { sinceMs, belowOffset: Number.MAX_SAFE_INTEGER, ...(this.sent ? { lookup: movedTo } : {}) }
        this.resetForReread()
        this.dirty = true
      }
      return processed
    } finally {
      await fh.close().catch(() => {})
    }
  }

  apply(v: Record<string, unknown>): void {
    const ts = typeof v.timestamp === 'string' ? v.timestamp : ''
    if (ts) {
      if (!this.startedAt) this.startedAt = ts
      this.lastActivityAt = ts
    }
    // Sidechain = a subagent's turns, interleaved into the same file. The transition in and
    // out is the only signal that one started or finished.
    const isSide = v.isSidechain === true
    if (isSide && !this.inSidechain) {
      this.activity.push({ toolName: 'Subagent started', timestamp: ts, status: 'auto', kind: 'subagent', detail: 'running' })
      this.activeSubagents += 1
      this.inSidechain = true
      this.dirty = true
    } else if (!isSide && this.inSidechain) {
      this.activity.push({ toolName: 'Subagent finished', timestamp: ts, status: 'auto', kind: 'subagent' })
      this.activeSubagents = Math.max(0, this.activeSubagents - 1)
      this.inSidechain = false
      this.dirty = true
    }

    if (v.type === 'user' || v.type === 'queue-operation' || v.type === 'attachment') this.closeBackground(v)

    switch (v.type) {
      case 'user': this.applyUser(v); break
      case 'assistant': this.applyAssistant(v, ts); break
      case 'queue-operation': this.applyQueueOp(v, ts); break
      case 'system': this.applySystem(v); break
      case 'continued-in': this.applyContinuedIn(v); break
      default: break
    }
  }

  /** Claude Code moved this session to a new id and writes its records to that id's file from
   *  here on. It leaves `{type:'continued-in', sessionId, continuedInSessionId}` in the old file.
   *
   *  Seen once, 2026-11-18 (2.1.3xx): a coordinator's session 121981ee… continued in 356075d6….
   *  The tailer kept reading the old file, so the lane's phase, prompts and directives were never
   *  seen again, no announcement to it was ever confirmed, and the announce pass typed the same
   *  line into it every 32 s for 14 hours.
   *
   *  The lane keeps the id it was registered with (`sessionId`): the renderer, the chat store and
   *  the saved session rows are keyed by it. Only the file that is read changes. */
  private applyContinuedIn(v: Record<string, unknown>): void {
    const reading = this.continuedIn ?? this.sessionId
    const next = v.continuedInSessionId
    if (v.sessionId !== reading || typeof next !== 'string' || next === reading) return
    // A session id is a uuid; anything else is not looked up as a path.
    if (!/^[0-9a-f-]{8,64}$/i.test(next)) return
    this.moveTo = next
    const at = typeof v.timestamp === 'string' ? Date.parse(v.timestamp) : NaN
    this.moveAtMs = Number.isNaN(at) ? 0 : at
  }

  /** A prompt typed into a mid-turn lane leaves ONLY this — never a `user` turn — which is why
   *  the delivery loop has to read it. Treating its absence as "undelivered" produced 52 false
   *  reports out of 62.
   *
   *  WHEN THE LANE TAKES IT UP, as measured in real transcripts (2026-09-25/27): an idle lane
   *  writes `enqueue`, then `dequeue` (no content), then the `user` record, which `applyUser`
   *  counts. A mid-turn lane writes `enqueue`, and later `remove` carrying the same content,
   *  at the point it pulls the prompt into the running turn (followed by a `queued_command`
   *  attachment). So the `remove` is the take-up time. */
  private applyQueueOp(v: Record<string, unknown>, ts: string): void {
    if (v.operation === 'remove') {
      const taken = v.content
      if (typeof taken === 'string' && taken.trim() && !isInjectedTurn(taken) && isWorkPrompt(taken)) this.notePrompt(ts)
      return
    }
    if (v.operation !== 'enqueue') return
    // A TURN IS ABOUT TO START. An idle lane can begin a turn with no `user` record at all: a
    // prompt typed during `/login` was enqueued and the assistant answered it 1 s later (2.1.296).
    // A compaction in that window is not between turns, so it must read `compacting`.
    this.turnEnded = false
    const text = v.content
    if (typeof text !== 'string' || !text.trim() || isInjectedTurn(text)) return
    this.queued.push({ kind: 'queued', text: cap(text, PROMPT_TEXT_CAP), timestamp: ts || nowIso(), images: [] })
    if (this.queued.length > QUEUED_CAP) this.queued.splice(0, this.queued.length - QUEUED_CAP)
    this.dirty = true
  }

  /** A `<task-notification>` closes the background task it names. It reaches the transcript as a
   *  queued prompt (`queue-operation` enqueue and remove), as a `queued_command` attachment, or as
   *  a `user` record when the lane was idle; any one of them is enough. */
  private closeBackground(v: Record<string, unknown>): void {
    if (!this.background.size) return
    const texts: unknown[] = [v.content, (v.attachment as Record<string, unknown> | undefined)?.prompt]
    const content = (v.message as Record<string, unknown> | undefined)?.content
    texts.push(typeof content === 'string' ? content : userPromptText(content))
    for (const t of texts) {
      if (typeof t !== 'string') continue
      for (const id of notifiedToolUseIds(t)) {
        if (this.background.delete(id)) this.dirty = true
      }
      for (const task of notifiedTaskIds(t)) this.closeBackgroundTask(task)
    }
  }

  private closeBackgroundTask(taskId: string): void {
    const id = this.backgroundByTask.get(taskId)
    if (id === undefined) return
    this.backgroundByTask.delete(taskId)
    if (this.background.delete(id)) this.dirty = true
  }

  /** Background tasks this process started that have not finished. */
  backgroundTasks(): number {
    let n = 0
    for (const at of this.background.values()) {
      const t = Date.parse(at)
      if (Number.isNaN(t) || t >= this.spawnedAtMs - BACKGROUND_CLOCK_SLACK_MS) n++
    }
    return n
  }

  private notePrompt(ts: string): void {
    const at = ts || nowIso()
    if (at > this.lastPromptAt) this.lastPromptAt = at
  }

  private applyUser(v: Record<string, unknown>): void {
    const message = v.message as Record<string, unknown> | undefined
    const content = message?.content

    if (Array.isArray(content)) {
      for (const b of content) {
        if (!b || typeof b !== 'object') continue
        const block = b as Record<string, unknown>
        if (block.type !== 'tool_result') continue
        const id = typeof block.tool_use_id === 'string' ? block.tool_use_id : null
        if (!id) continue
        const raw = toolResultText(block.content)
        const sentTo = this.openSends.get(id)
        if (sentTo !== undefined) {
          this.openSends.delete(id)
          // Emitted whatever the result says, including an empty one. The renderer decides what
          // counts as delivered (`readDeliveryResult`), and its rule is that anything
          // unrecognised is a FAILURE — so swallowing the empty case here would turn the one
          // outcome that must not be lost into silence.
          if (!this.replaying) {
            this.pendingDeliveries.push({ ...this.mark(), ev: {
              sessionId: this.sessionId, terminalId: this.terminalId,
              to: sentTo, result: raw ?? '', ts: nowIso(),
            } })
            this.dirty = true
          }
        }
        if (raw) {
          const chars = [...raw].length
          // Find the CALL this result belongs to and fill it in — the pair is what the chat
          // renders as one block.
          for (let i = this.narration.length - 1; i >= 0; i--) {
            const entry = this.narration[i]
            if (entry.tool?.id !== id) continue
            entry.tool.output = [...raw].slice(0, TOOL_RESULT_CAP).join('')
            entry.tool.outputChars = chars
            entry.tool.truncated = chars > TOOL_RESULT_CAP
            // Re-queue at the seq the CALL was written at, so the store UPSERTs that row rather
            // than appending a second one. Without this the chat history shows every tool call
            // twice: once empty, once with its output.
            const seq = this.toolSeqs.get(id)
            if (seq !== undefined) this.pending.push([seq, { ...entry, tool: { ...entry.tool } }])
            this.dirty = true
            break
          }
        }
        if (raw && BACKGROUND_RESULT.test(raw)) {
          this.background.set(id, typeof v.timestamp === 'string' ? v.timestamp : '')
          const task = backgroundTaskId(raw)
          if (task) this.backgroundByTask.set(task, id)
          this.dirty = true
        } else if (raw && this.background.size) {
          const stopped = stoppedTaskId(raw)
          if (stopped) this.closeBackgroundTask(stopped)
        }
        this.openTools.delete(id)
        this.openToolNames.delete(id)
        this.openQuestions.delete(id)
        if (this.openTools.size === 0) this.lastToolName = null
      }
    }

    if (v.isSidechain === true) return

    const text = userPromptText(content)
    if (text == null) return
    // NOT EVERY TEXT `user` RECORD IS A PROMPT TO THE MODEL. The compaction re-prime
    // (`isCompactSummary`) is Claude Code writing the summary back into the context, and a local
    // slash command (`/model`, `/compact`) writes its echo and stdout as `user` records with no
    // assistant after them. Counting either as "prompt sent, response not started" left an idle
    // lane reading `running` until its next turn: since 2.1.294 Claude Code compacts idle lanes
    // on its own, so every lane left alone long enough ended up there.
    const reprime = v.isCompactSummary === true
    const echo = this.isEcho(text)
    if (!reprime && !echo) {
      this.lastWasUserPrompt = true
      this.lastStopReason = null
      this.turnEnded = false
      // A prompt during the wait is sent in its place; if it hits the limit too, a new error record
      // sets the flag again.
      if (this.usageLimitAt) { this.usageLimitAt = ''; this.dirty = true }
    }
    // A REAL prompt ends the compaction. The re-prime does not — see `endCompaction`.
    if (v.isSidechain !== true) this.endCompaction(v)
    const injected = isInjectedTurn(text)
    // The summary is the FIRST real prompt. An injected turn must not claim it, or every
    // session is titled with Operator's own dev-server preamble.
    if (!this.summary && !injected) {
      const line = firstLine(text, 60)
      if (line) { this.summary = line; this.dirty = true }
    }
    if (injected) return
    if (!reprime && isWorkPrompt(text)) this.notePrompt(typeof v.timestamp === 'string' ? v.timestamp : '')
    this.pushNarration({
      kind: 'user',
      text: cap(text, PROMPT_TEXT_CAP),
      timestamp: typeof v.timestamp === 'string' ? v.timestamp : nowIso(),
      images: [],
      // Not a turn: kept for reading, marked so the renderer does not take it for a new prompt.
      ...(reprime ? { aside: 'compaction' as const } : echo ? { aside: 'echo' as const } : {}),
    })
  }

  /** A local command's own records, which no assistant record follows: a slash command's echo
   *  and output, and a `!` bash command Claude Code will not send to the model. */
  private isEcho(text: string): boolean {
    const t = text.trimStart()
    if (isBashModeRecord(t)) {
      const unqueried = this.bashUnqueried
      if (!t.startsWith('<bash-input>')) this.bashUnqueried = false
      return unqueried
    }
    this.bashUnqueried = t.startsWith('<local-command-caveat>')
    return isLocalCommandEcho(t)
  }

  /** Claude Code's own machinery records. The ones that change a session's PHASE are the
   *  compaction boundary, the idle-compaction notice and the turn end (`turn_duration`).
   *
   *  WHEN IT IS WRITTEN matters for reading this correctly: the record carries `durationMs`,
   *  `preTokens` and `postTokens`, so it is written once the compaction has already FINISHED — it
   *  closes the compaction rather than opening it. What follows it in a real transcript
   *  (measured, not assumed) is a `user` record re-priming the compacted context, then
   *  attachments, and only then the assistant. So the window this flag covers is the model coming
   *  back with a rebuilt context, which is the part the user actually sits through. */
  /** THE COMPACTION IS OVER once a real main-thread record follows the boundary.
   *
   *  It used to be cleared by exactly one thing — a non-sidechain assistant record — and nothing
   *  else: not a user prompt, not the end of the turn, not the pty going quiet, not the session
   *  ending. Type `/compact` at the end of a turn and walk away and Claude Code writes the
   *  boundary and waits, so no assistant record ever follows and the lane sits in `compacting`
   *  indefinitely. That is not cosmetic: `canAnnounceTo` refuses a compacting lane, so it
   *  silently stops receiving dispatches, and `BUSY` includes it, so closing it prompts.
   *
   *  The re-prime is EXCLUDED because it is part of the compaction, not the end of it: Claude
   *  Code writes `type:"user", isCompactSummary:true` immediately after the boundary (verified in
   *  a real transcript), followed by `attachment` records, and only then the assistant. Clearing
   *  on the re-prime would make the phase last one record and never be seen. */
  private endCompaction(v: Record<string, unknown>): void {
    if (!this.compacting) return
    if (v.isCompactSummary === true) return
    this.compacting = false
    this.compactingSinceMs = 0
    this.dirty = true
  }

  private applySystem(v: Record<string, unknown>): void {
    // THE TURN IS OVER. Claude Code writes `turn_duration` at every main-thread turn end, including
    // one that ended without an assistant record after the last user one: a `/goal` Stop hook
    // overridden after blocking the turn, or an Escape interrupt, both leave a `user` record last.
    // Without this, that record kept `lastWasUserPrompt` set, so the lane read `running` until its
    // next turn. Measured across 7,891 real turn ends: none was followed by more of the same turn.
    if (v.subtype === 'turn_duration' && v.isSidechain !== true) {
      this.lastWasUserPrompt = false
      this.turnEnded = true
      return
    }
    if (v.subtype === 'compact_boundary') {
      this.compactions += 1
      this.dirty = true
      // A BOUNDARY WRITTEN BETWEEN TURNS IS AN IDLE COMPACTION, and it is already over: the
      // boundary is written once the compaction finishes, and no turn follows it. This is the
      // text-free half of the rule below, in case the notice's wording changes. Measured: all 56
      // idle boundaries on disk came after a `turn_duration` with no turn started since, and none
      // of the 48 mid-turn ones did.
      if (this.turnEnded) return
      this.compacting = true
      this.compactingSinceMs = Date.now()
      return
    }
    // AN IDLE COMPACTION ENDS WITH THIS NOTICE AND NOTHING ELSE. Since 2.1.294 Claude Code
    // compacts a lane that has sat between turns, before its prompt cache expires: boundary,
    // re-prime, attachments, then this `informational` record — and no assistant, because no turn
    // runs. Without it the lane read `compacting` until the ceiling, and `canAnnounceTo` refused
    // it for those five minutes. Checked in 56 real idle compactions (2.1.294–2.1.299) and in the
    // 2.1.300 binary, which appends the same text from the same between-turns path.
    // No turn is in flight at this notice either (the 2.1.300 binary refuses to compact while one
    // is), so a prompt flag left over from before the compaction is stale. ONLY WHILE STILL
    // COMPACTING: the binary releases the turn guard before it appends the notice, so a queued
    // prompt can write its `user` record in between. That record ends the compaction, and its flag
    // is a turn really starting. Not seen on disk; all 56 notices follow their compaction directly.
    if (v.subtype === 'informational' && typeof v.content === 'string' && v.content.startsWith(IDLE_COMPACT_NOTICE)) {
      const stale = this.compacting
      this.endCompaction(v)
      if (stale) this.lastWasUserPrompt = false
    }
  }

  private applyAssistant(v: Record<string, unknown>, ts: string): void {
    this.lastWasUserPrompt = false
    // THE COMPACTION IS OVER once the model speaks again. Guarded on sidechain because a
    // subagent's message says nothing about the main thread's state — the same reason the model
    // below refuses to be relabelled by a subagent.
    if (v.isSidechain !== true) {
      this.endCompaction(v)
      this.turnEnded = false
      // A USAGE LIMIT. Claude Code writes it as a synthetic assistant record (model `<synthetic>`)
      // with `isApiErrorMessage: true` and `error: "rate_limit"` (2.1.337 binary, `Pi`/`Orr`). No
      // such record has been seen on this machine, so the shape comes from the binary alone. Any
      // other assistant record means the model answered, so the wait is over. A record without a
      // timestamp sets nothing.
      const limitAt = v.isApiErrorMessage === true && v.error === 'rate_limit' && !this.stale ? ts : ''
      if (this.usageLimitAt !== limitAt) { this.usageLimitAt = limitAt; this.dirty = true }
      // EFFORT AS THE TRANSCRIPT REPORTS IT — a top-level sibling of `timestamp`, not something
      // inside `message`. Measured across 300 real transcripts: present on 68,972 of 69,022
      // assistant records. The value actually running, so it catches a mid-session `/effort` the
      // launch pin never hears about. Sidechain-guarded for the same reason the model is: a
      // subagent's effort is not the lane's.
      if (typeof v.effort === 'string' && v.effort && this.effort !== v.effort) {
        this.effort = v.effort
        this.dirty = true
      }
    }
    const msg = v.message as Record<string, unknown> | undefined
    if (!msg) return
    this.lastStopReason = typeof msg.stop_reason === 'string' ? msg.stop_reason : null

    // A SUBAGENT'S model is not the lane's model. Reading it from a sidechain turn would show
    // the lane running whatever its last subagent used.
    if (v.isSidechain !== true && typeof msg.model === 'string' && msg.model && !msg.model.startsWith('<')) {
      this.model = msg.model
    }

    const usage = msg.usage as Record<string, unknown> | undefined
    if (usage) {
      const mid = typeof msg.id === 'string' ? msg.id : ''
      // Claude Code re-emits the same message id as a turn streams; counting each emission
      // would multiply the token totals.
      if (mid && this.lastUsageMsgId !== mid) {
        this.lastUsageMsgId = mid
        const g = (k: string) => (typeof usage[k] === 'number' ? (usage[k] as number) : 0)
        this.usage.input += g('input_tokens') + g('cache_creation_input_tokens')
        this.usage.output += g('output_tokens')
        this.usage.cacheRead += g('cache_read_input_tokens')
        // THE LIVE PROMPT SIZE, and an ASSIGNMENT rather than a `+=`. `usage` above is cumulative
        // over the session, so it can never answer "how full is the context right now" — and it
        // folds `cache_creation` into `input` on the way in, so the parts cannot be separated back
        // out afterwards. Captured here, where all three are still in hand.
        //
        // SIDECHAIN-GUARDED, unlike the cumulative totals above it. Those SHOULD count a
        // subagent's tokens — they were really spent. This one is a reading of the MAIN thread's
        // prompt, and a subagent starts with a near-empty context: an unguarded assignment let a
        // 15k sidechain turn overwrite a 780k main-thread reading, so the bar dropped to almost
        // empty at the exact moment a lane was closest to compacting.
        if (v.isSidechain !== true) {
          this.contextTokens = g('input_tokens') + g('cache_read_input_tokens') + g('cache_creation_input_tokens')
        }
        this.dirty = true
      }
    }

    const blocks = msg.content
    if (!Array.isArray(blocks)) return

    for (const b of blocks) {
      if (!b || typeof b !== 'object') continue
      const block = b as Record<string, unknown>
      const btype = typeof block.type === 'string' ? block.type : ''

      if (btype === 'text' || btype === 'thinking') {
        const s = block[btype === 'thinking' ? 'thinking' : 'text']
        if (typeof s !== 'string') continue
        // SENTINELS COME FROM `text` ONLY. A directive inside `thinking` is the model
        // considering one, not issuing it.
        if (btype === 'text' && !this.replaying) {
          for (const [role, task] of parseDispatches(s)) {
            this.pendingDispatches.push({ ...this.mark(), ev: { id: directiveId(this.sessionId, role, task), sessionId: this.sessionId, terminalId: this.terminalId, role, task } })
            this.dirty = true
          }
          for (const [to, text] of parseReplies(s)) {
            this.pendingReplies.push({ ...this.mark(), ev: { id: directiveId(this.sessionId, to, text), sessionId: this.sessionId, terminalId: this.terminalId, projectId: this.track.projectId, to, text, ts } })
            this.dirty = true
          }
        } else if (btype === 'text' && this.skipping) {
          const t = ts ? Date.parse(ts) : NaN
          const base = {
            sessionId: this.sessionId, terminalId: this.terminalId, projectId: this.track.projectId, limitMs: UNSENT_MAX_AGE_MS,
            ...(ts ? { writtenAt: ts } : {}), ...(Number.isNaN(t) ? {} : { ageMs: Math.max(0, this.spawnedAtMs - t) }),
          }
          for (const [role, task] of parseDispatches(s)) this.pendingSkipped.push({ ...this.mark(), ev: { ...base, id: directiveId(this.sessionId, role, task), kind: 'dispatch', to: role, text: task } })
          for (const [to, text] of parseReplies(s)) this.pendingSkipped.push({ ...this.mark(), ev: { ...base, id: directiveId(this.sessionId, to, text), kind: 'reply', to, text } })
        }
        if (s.trim()) this.pushNarration({ kind: btype as NarrationEntry['kind'], text: s, timestamp: ts, images: [] })
        continue
      }

      if (btype !== 'tool_use') continue
      const name = typeof block.name === 'string' ? block.name : 'Tool'
      const input = block.input ?? null
      const id = typeof block.id === 'string' ? block.id : undefined
      if (id) { this.openTools.add(id); this.openToolNames.set(id, name) }
      // A subagent cannot put a question to the user, and a sidechain record is not the lane's own
      // turn, so only the main thread's calls count.
      if (id && name === 'AskUserQuestion' && v.isSidechain !== true) this.openQuestions.set(id, questionLine(input))
      this.applyTaskTools(name, input)
      // `SendMessage` is the lane's half of a bus dispatch. Remember what address this call was
      // aimed at so its result can be attributed when it lands — the result block carries only
      // the tool_use id, and by then the input is gone.
      const sentTo = id ? sendMessageAddress(name, input) : null
      if (id && sentTo) this.openSends.set(id, sentTo)

      const s = summarize(name, input)
      this.lastToolName = name
      // Task/Agent are DELEGATIONS, and the timeline draws them differently — the preview (the
      // subagent's prompt) is what makes a delegate row worth reading, and it is noise on an
      // ordinary tool row.
      const isDelegate = name === 'Task' || name === 'Agent'
      this.activity.push({
        toolName: name, target: s.target, timestamp: ts, status: 'auto',
        kind: isDelegate ? 'delegate' : 'tool',
        detail: isDelegate ? s.preview : undefined,
      })
      const toolSeq = this.pushNarration({
        kind: 'tool',
        // A plain-text fallback: any surface that does not know `kind: 'tool'` still reads
        // sensibly, and a text search over the transcript finds the call.
        text: s.target ? `${name} ${s.target}` : name,
        timestamp: ts,
        images: [],
        tool: {
          name,
          target: s.target,
          caller: typeof block.caller === 'string' ? block.caller : undefined,
          output: '',
          outputChars: 0,
          truncated: false,
          id,
        },
      })
      if (id) this.toolSeqs.set(id, toolSeq)
    }
  }

  /** TodoWrite / TaskCreate / TaskUpdate are the lane's own task list, which the plan panel
   *  renders. Kept as an ordered pair list rather than a map so a re-render preserves order. */
  private applyTaskTools(name: string, input: unknown): void {
    const inp = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
    if (name === 'TodoWrite' && Array.isArray(inp.todos)) {
      this.tasks = inp.todos.flatMap((t, i) => {
        const todo = t as Record<string, unknown>
        return typeof todo?.content === 'string'
          ? [[String(i), { content: todo.content, status: asTodoStatus(todo.status) }] as [string, TodoItem]]
          : []
      })
      this.dirty = true
    } else if (name === 'TaskCreate' && typeof inp.subject === 'string') {
      this.taskN += 1
      this.tasks.push([String(this.taskN), { content: inp.subject, status: 'pending' }])
      this.dirty = true
    } else if (name === 'TaskUpdate' && typeof inp.taskId === 'string') {
      const status = typeof inp.status === 'string' ? inp.status : undefined
      if (status === 'deleted') {
        this.tasks = this.tasks.filter(([tid]) => tid !== inp.taskId)
      } else {
        const found = this.tasks.find(([tid]) => tid === inp.taskId)
        if (found) {
          if (status) found[1].status = asTodoStatus(status)
          if (typeof inp.subject === 'string') found[1].content = inp.subject
        }
      }
      this.dirty = true
    }
  }

  toSession(phase: string): AgentSession {
    return {
      id: this.sessionId,
      agentId: 'claude-code',
      projectName: basename(this.track.cwd) || this.track.cwd,
      workingDirectory: this.track.cwd,
      summary: this.summary ?? undefined,
      status: this.ended ? 'ended' : 'active',
      phase: phase as AgentSession['phase'],
      activity: this.activity.slice(-NARRATION_CAP),
      messages: this.narration,
      queued: this.queued,
      todos: this.tasks.map(([, t]) => t),
      activeSubagents: this.activeSubagents,
      backgroundTasks: this.backgroundTasks() || undefined,
      lastToolName: this.lastToolName,
      startedAt: this.startedAt ?? nowIso(),
      lastActivityAt: this.lastActivityAt || nowIso(),
      lastRecordAt: this.lastActivityAt || undefined,
      terminalId: this.terminalId,
      permissionMode: this.track.permissionMode ?? undefined,
      model: this.model ?? undefined,
      usage: this.usage,
      effort: this.effort ?? undefined,
      // ZERO IS ABSENT, not empty — the footer draws `—` with a bare track before the first
      // assistant turn rather than `0k` with a full-looking bar.
      contextTokens: this.contextTokens || undefined,
      compactions: this.compactions || undefined,
      // The newest open question's first line, for the macOS notification and the coordinator's
      // stall line (renderer lib/needs-you, lib/lane-alerts). Absent when none is open.
      question: [...this.openQuestions.values()].pop() || undefined,
      approvalTool: this.approvalTool,
      dialogOpen: this.dialogOpen || undefined,
      startupScreen: this.startupScreen || undefined,
      usageLimitAt: this.usageLimitAt || undefined,
      resumeId: this.resumeTarget(),
      sharedConversation: this.sharedWith !== null || undefined,
    }
  }
}

/** What the tailer asks the pty manager each tick. */
export interface TickOptions {
  isAlive: (id: string) => boolean
  /** The pty produced output a moment ago. */
  isActive: (id: string) => boolean
  /** A Return was written into the pty a moment ago: a prompt may have been submitted whose
   *  record is not in the transcript yet. Absent reads as no. See `tick`. */
  submittedRecently?: (id: string) => boolean
  /** Claude Code's session descriptors (session-bus `readBusSessions`), read once per tick. Absent,
   *  or failing, reads as no descriptors: today's phases. `dir` names another folder than the
   *  default, for a lane whose project sets `CLAUDE_CONFIG_DIR`. */
  busSessions?: (dir?: string) => Promise<Map<string, BusSession>>
  /** Every live descriptor, one per file (session-bus `readBusDescriptors`); used in place of
   *  `busSessions` when given, since a lane is found by its process (`laneDescriptor`). */
  busDescriptors?: (dir?: string) => Promise<BusSession[]>
  /** One line when a lane's transcript phase and its descriptor disagree for `PHASE_DISAGREE_LOG_MS`
   *  (main phase-log). */
  logPhase?: (line: string) => void
}

/** Registry + tailer. `terminalSpawn` registers; the loop reads.
 *
 *  Events are emitted rather than pushed straight at a window so the shell can decide where
 *  they go — and so this module stays testable without an Electron app. */
export class Transcript extends EventEmitter {
  private readonly tracks = new Map<string, Track>()
  private timer: NodeJS.Timeout | null = null

  /** `sent`: each conversation's last-sent position, kept across runs (`SentPositions`). */
  constructor(private readonly sent: SentPositions = new SentPositions(null)) { super() }
  /** The pid of a terminal's pty once it has started (Terminals `ptyPid`). A lane's CLI is that
   *  process on every live lane probed, so its descriptor is `<pid>.json` (session-bus `laneDescriptor`). */
  ptyPidOf: (terminalId: string) => number | undefined = () => undefined
  /** Is a process alive (session-bus `pidAlive`)? A pinned lane whose process is gone is unpinned. */
  pidAlive: (pid: number) => boolean = pidAlive

  register(terminalId: string, t: NewTrack): void {
    if (this.tracks.has(terminalId)) return
    this.tracks.set(terminalId, new Track(terminalId, t, Date.now(), this.sent))
  }

  /** The durable identity of a live pty — its Claude session id and project. Reported through
   *  `terminalList` so a re-attached tab can be re-linked by something that outlives a renderer
   *  respawn; `terminalId` is a per-run counter and the renderer's own map dies with it. */
  identity(terminalId: string): { claudeSessionId: string; projectId: string } | null {
    const t = this.tracks.get(terminalId)
    return t ? { claudeSessionId: t.track.claudeSessionId, projectId: t.track.projectId } : null
  }

  sessions(): AgentSession[] {
    return [...this.tracks.values()].map((t) => t.toSession(t.lastPhase || t.phase()))
  }

  /** Logged once per lane: a live lane with no descriptor, or a `waitingFor` this app does not know
   *  (review M2). Either means the typing hold reads less than it should; Operator holds an unknown
   *  `waiting`, but a missing descriptor shows nothing at all. */
  private readonly descriptorLogged = new Set<string>()
  private noteDescriptor(t: Track, desc: BusSession | undefined): void {
    const log = (key: string, line: string) => {
      if (this.descriptorLogged.has(key)) return
      this.descriptorLogged.add(key)
      console.warn(line)
    }
    if (!desc) {
      // Not before the CLI has had time to start and write one.
      if (Date.now() - t.spawnedAtMs >= DESCRIPTOR_GRACE_MS) {
        log(`none:${t.terminalId}`, `[bus] lane ${t.terminalId} (session ${t.continuedIn ?? t.sessionId}) has no session descriptor; Operator cannot see its prompts`)
      }
      return
    }
    if (desc.status === 'waiting' && (!desc.waitingFor || !KNOWN_WAITING_FOR.has(desc.waitingFor))) {
      log(`unknown:${t.terminalId}:${desc.waitingFor ?? ''}`, `[bus] lane ${t.terminalId} is waiting for ${desc.waitingFor ? `"${desc.waitingFor}"` : 'nothing named'}; held as a dialog`)
    }
  }

  /** What the write gate needs to read this lane's descriptor (write-gate `GateLane`), or null for a
   *  terminal the tailer does not track. */
  gateLane(terminalId: string): GateLane | null {
    const t = this.tracks.get(terminalId)
    if (!t) return null
    return {
      sessionIds: t.continuedIn && t.continuedIn !== t.sessionId ? [t.continuedIn, t.sessionId] : [t.sessionId],
      spawnedAtMs: t.spawnedAtMs,
      pidHint: t.busPid,
      ptyPid: this.ptyPidOf(terminalId),
      descriptorSeen: t.descriptorSeen,
      lastWaitingAt: t.lastWaitingAt,
      pinned: t.pinned,
      sharedConversation: t.sharedWith !== null || undefined,
      descriptorExpected: descriptorExpected(t.track.claudeVersion, t.track.sessionsDir),
      sessionsDir: t.track.sessionsDir ?? undefined,
    }
  }

  /** The conversation a restart or a resume after a crash should open, when it is not the launch id. */
  resumeTarget(terminalId: string): string | undefined {
    return this.tracks.get(terminalId)?.resumeTarget()
  }

  /** ADOPTION: the lane's own process on another id is the lane on that id (`Track.follow`), unless
   *  another live lane follows that id (`Track.share`, review D1). A match by id is never adopted
   *  from; it is only a sighting of the id being read. */
  private sawOwn(t: Track, desc: BusSession, ptyPid: number | undefined): void {
    if (desc.sessionId === t.followedId()) { t.follow(desc.sessionId, Date.now()); return }
    const own = (ptyPid !== undefined && desc.pid === ptyPid) || desc.pid === t.pinned?.pid
    if (!own) return
    const other = [...this.tracks.values()].find((o) => o !== t && !o.ended && o.follows(desc.sessionId))
    if (!other) { t.follow(desc.sessionId, Date.now()); return }
    if (t.share(desc.sessionId, other.terminalId)) {
      console.warn(`[transcript] ${t.terminalId}: its CLI is now in session ${desc.sessionId}, which lane ${other.terminalId} follows; not followed, and Operator's writes to it are held`)
    }
  }

  /** The write gate read this lane's descriptor: remember where it was, and the process it pinned. */
  noteGateRead(terminalId: string, bus: BusSession | undefined, pin?: { pid: number; startedAt?: number }, unpin?: true): void {
    const t = this.tracks.get(terminalId)
    if (t && unpin) t.pinned = undefined
    if (!t || !bus) return
    if (pin && !t.pinned) t.pinned = pin
    // The same check as the tick, at the moment of writing: a `/resume` into another lane's
    // conversation a moment ago holds this write too (review D1).
    if (!t.ended) this.sawOwn(t, bus, this.ptyPidOf(terminalId))
    t.busPid = bus.pid
    t.descriptorSeen = true
    if (bus.status === 'waiting') t.lastWaitingAt = Date.now()
  }

  /** `isAlive` and `isActive` are injected rather than imported: the pty manager owns those
   *  facts, and passing them in keeps this module free of a dependency it would otherwise only
   *  need for two booleans (and untestable without one). */
  start(opts: TickOptions & { intervalMs?: number }): void {
    if (this.timer) return
    this.timer = setInterval(() => { void this.nextTick(opts) }, opts.intervalMs ?? 1000)
  }

  /** What the timer runs each interval: the started tick, or undefined when none was started.
   *  `now` is `performance.now()`, which stops while the Mac sleeps: `Date.now()` does not, and a
   *  tick waiting on a read across a sleep read as hung for hours on wake (review #4211 nit). */
  nextTick(opts: TickOptions, now = performance.now()): Promise<void> | undefined {
    // NOT WHILE THE LAST TICK RUNS. Two ticks at once read the same track from the same offset and
    // apply its records twice; a slow read (a long history, a loaded disk) is when that happens.
    const run = this.running
    if (run) {
      if (now - run.startedAt < TICK_STUCK_MS) return undefined
      // UNLESS IT HANGS. A tick that never settles would skip every later one with nothing logged,
      // which is how the 2026-12-17 outage looked from outside (review #4208 L1). It is logged with
      // the lane it is on and left behind: the next tick skips that lane (`inTick`) and serves the
      // rest, and the old one stops at its next lane and sends nothing (`tickGen`).
      const lanes = [...this.tracks.values()].filter((t) => t.inTick).map((t) => t.terminalId)
      const line = `tick running=${Math.round((now - run.startedAt) / 1000)}s lane=${lanes.join(',') || 'none'}: the next tick starts and skips that lane`
      console.warn(`[transcript] ${line}`)
      opts.logPhase?.(line)
      this.tickGen++
      // What the old tick read before it hung was never sent: the next one sends every lane.
      for (const t of this.tracks.values()) if (!t.ended) t.dirty = true
    }
    const mine = { startedAt: now }
    this.running = mine
    return this.tick(opts).finally(() => { if (this.running === mine) this.running = null })
  }
  private running: { startedAt: number } | null = null
  /** Moves on when a hung tick is left behind (`nextTick`), so that tick knows it was. */
  private tickGen = 0

  stop(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null }
  }

  async tick(opts: TickOptions): Promise<void> {
    // ONLY WHAT CHANGED IS SENT. A track is kept after its lane ends, so sending every track on each
    // update grew the payload with every lane started since launch: 14 live lanes alone were 1.15 MB
    // (measured 2026-12-05), sent about once a second while any lane worked. The window folds the
    // changes into its list (renderer lib/session-merge); `sessions()` still returns all of them.
    const changed: AgentSession[] = []
    const gen = this.tickGen
    // ONCE PER TICK, for every lane: one directory read, not one per track.
    const readDir = async (dir?: string): Promise<BusSession[] | null> => {
      try {
        if (opts.busDescriptors) return await opts.busDescriptors(dir)
        const m = await opts.busSessions?.(dir)
        return m ? [...m.values()] : null
      } catch { return null }
    }
    const bus = await readDir()
    // Lanes under another `CLAUDE_CONFIG_DIR` write their descriptors there: each such folder is read
    // once per tick too, on first need.
    const others = new Map<string, BusSession[] | null>()
    const busFor = async (dir: string | null | undefined): Promise<BusSession[] | null> => {
      if (!dir) return dir === null ? null : bus
      if (!others.has(dir)) others.set(dir, await readDir(dir))
      return others.get(dir) ?? null
    }
    for (const t of this.tracks.values()) {
      if (gen !== this.tickGen) break
      if (t.inTick) continue
      // AN ENDED LANE IS NOT READ AGAIN, but one that ended inside a tick that was left behind was
      // never sent as ended (`nextTick`): that tick marked it dirty instead. Sent once, below
      // (review #4211 L-b).
      if (t.ended && !t.dirty) continue
      t.inTick = true
      // ONE LANE'S FAILURE IS ITS OWN. A throw here used to leave `tick` before the update was sent,
      // so every lane's phase stopped reaching the window, on every tick, for as long as the one
      // lane kept failing (2026-12-17, `read`). The lane is skipped this tick and logged once. The
      // ended lane's session is built in here too (review #4215 N3).
      try {
        if (t.ended) { t.dirty = false; changed.push(t.toSession(t.lastPhase || t.phase())) }
        else await this.tickTrack(t, opts, busFor, changed)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if (t.tickError !== msg) {
          t.tickError = msg
          console.warn(`[transcript] lane ${t.terminalId} (session ${t.continuedIn ?? t.sessionId}) could not be read: ${msg}`)
        }
      } finally {
        t.inTick = false
      }
    }
    if (gen !== this.tickGen) {
      // LEFT BEHIND (`nextTick`): later ticks have sent since, and this one's sessions may be older
      // than theirs. Its lanes go out with the next tick instead.
      for (const s of changed) { const t = s.terminalId ? this.tracks.get(s.terminalId) : undefined; if (t) t.dirty = true }
      return
    }
    if (changed.length) this.emit('sessions', changed)
  }

  private async tickTrack(t: Track, opts: TickOptions, busFor: (dir: string | null | undefined) => Promise<BusSession[] | null>, changed: AgentSession[]): Promise<void> {
    {
      const alive = opts.isAlive(t.terminalId)
      await t.poll()
      t.tickError = undefined
      // NOT HALF A HISTORY. A long transcript is read over several ticks (`READ_BUDGET_BYTES`), and the
      // state part of the way through it is a past one: a question asked and answered last week
      // would read as open, and notify. A lane's first session waits until its file is read.
      if (alive && !t.lastPhase && t.file && !t.caughtUp) return

      if (t.pending.length) { this.emit('chat', t.sessionId, t.pending.slice()); t.pending.length = 0 }
      // Where these events were read up to is stored first, so a later resume sends none of them
      // again and the ones after it once (`SentPositions`). Every file read since, under the id it
      // was read as: a move's last read stores the old file's position (`readMarks`).
      // AND NOTHING ALREADY SENT. Another track on the same conversation (a restart in place: the
      // old track's last tick and the new track's first) may have sent a record since this one read
      // it. Judged against the stored position before this track stores its own (review #4215 L1).
      const unsent = (m: Omit<Marked<unknown>, 'ev'>): boolean => {
        const p = this.sent.get(m.key)
        return !(p && p.file === m.file && m.at < p.offset)
      }
      const take = <T>(list: Marked<T>[]): T[] => list.splice(0).filter(unsent).map((m) => m.ev)
      const promptDue = !!t.lastPromptAt && t.lastPromptAt !== t.emittedPromptAt
      const promptSend = promptDue && (!t.promptMark || unsent(t.promptMark))
      const dispatches = take(t.pendingDispatches)
      const replies = take(t.pendingReplies)
      const deliveries = take(t.pendingDeliveries)
      const skipped = take(t.pendingSkipped)
      if (promptDue || dispatches.length || replies.length || deliveries.length || skipped.length) {
        for (const [id, m] of t.readMarks) this.sent.set(id, m.file, m.offset)
        t.readMarks.clear()
      }
      for (const d of dispatches) this.emit('dispatch', d)
      for (const r of replies) this.emit('reply', r)
      for (const d of deliveries) this.emit('delivery', d)
      for (const k of skipped) this.emit('skipped', k)
      if (promptDue) t.emittedPromptAt = t.lastPromptAt
      if (promptSend) this.emit('prompt', { terminalId: t.terminalId, at: t.lastPromptAt } satisfies PromptEvent)

      if (!alive) { t.ended = true; t.dirty = true }

      // PTY ACTIVITY OUTRANKS THE TRANSCRIPT. Bytes are moving now; the transcript is written
      // after the fact, so deriving "waiting" from it while output streams would flicker every
      // lane between running and waiting once a second.
      //
      // EXCEPT `compacting`, and without that exception the phase could still never be seen.
      // Coming back from a compaction is exactly when Claude Code is streaming hardest, so the
      // pty is hot for the whole window and this line would relabel every tick as the generic
      // `running`. The override exists to stop a busy lane reading as IDLE; `compacting` is not
      // an idle state, it is a more specific busy one, so replacing it buys no flicker
      // protection and throws away the only thing that explains why the wait is long.
      const ptyActive = !t.ended && opts.isActive(t.terminalId)
      const derived = t.phase()
      // AND NOT AFTER THE TURN HAS ENDED. Once `turn_duration` is read and no turn has started
      // since, the transcript says the lane is between turns, and pty output is the TUI drawing,
      // not a turn. Measured 2026-12-01 on a live coordinator: its turn had ended nine minutes
      // earlier and its pty still carried output every 200 ms, so it read `running` the whole
      // time; over the week before, 28 of 83 of its idle periods read `running` until the next
      // record. `canAnnounceTo` refuses a running lane, so its reports waited, 54 of them for more
      // than two hours. The one case where pty output after a turn end IS a turn is the second
      // between Enter and the prompt's record reaching the file, which `submittedRecently` covers.
      const submitted = opts.submittedRecently?.(t.terminalId) ?? false
      const betweenTurns = t.turnEnded && !submitted
      // AND `asking`. The question dialog is drawn in the pty and redraws as the user moves through
      // its options, so the pty is hot exactly while the user is reading the question. The
      // transcript is authoritative here: the tool_use is written and its result is not.
      let phase = ptyActive && !betweenTurns && derived !== 'compacting' && derived !== 'asking' ? 'running' : derived
      // CLAUDE CODE'S OWN WORD ON WHAT IT WAITS FOR, applied AFTER the pty override: a permission
      // prompt redraws, so the pty is hot while it is open, and the transcript writes nothing until
      // it is decided (dev/results/approval-hook-and-limit-check-2026-12-07.md). The descriptor
      // leaves `waiting` within about 80 ms of an answer, so this clears on the next tick.
      // Either id (review M2): the one the tailer follows, else the one the lane was launched with,
      // which is what the descriptor carries until the tailer has followed a `continued-in`.
      const laneBus = await busFor(t.track.sessionsDir)
      // The lane's own process (review F1): the pty's `<pid>.json` whatever session id it carries,
      // else the match by id, pinned to that process.
      const ptyPid = this.ptyPidOf(t.terminalId)
      const found = laneBus && !t.ended ? laneDescriptor(laneBus, {
        sessionIds: t.continuedIn && t.continuedIn !== t.sessionId ? [t.continuedIn, t.sessionId] : [t.sessionId],
        spawnedAtMs: t.spawnedAtMs,
        ptyPid,
        pinned: t.pinned,
      }, this.pidAlive) : {}
      if (found.unpin) t.pinned = undefined
      if (found.pin && !t.pinned) t.pinned = found.pin
      const desc = found.bus
      if (desc && !t.ended) this.sawOwn(t, desc, ptyPid)
      if (laneBus && !t.ended) this.noteDescriptor(t, desc)
      if (desc && !t.ended) {
        t.busPid = desc.pid
        t.descriptorSeen = true
        if (desc.status === 'waiting') t.lastWaitingAt = Date.now()
      }
      if (desc && !t.ended) {
        const now = Date.now()
        const tailer = phase
        t.busyWhileWaitingSince = desc.status === 'busy' && phase === 'waiting' && !t.turnEnded ? (t.busyWhileWaitingSince ?? now) : undefined
        phase = descriptorPhase(phase, desc.status, { turnEnded: t.turnEnded, submittedRecently: submitted, busySinceMs: t.busyWhileWaitingSince, nowMs: now })
        // Logged when the two disagree for `PHASE_DISAGREE_LOG_MS`, with both values and what was shown.
        const key = phaseDisagrees(tailer, desc.status) ? `${tailer}/${desc.status}` : undefined
        if (key !== t.disagreement?.key) t.disagreement = key ? { key, sinceMs: now } : undefined
        if (t.disagreement && now - t.disagreement.sinceMs >= PHASE_DISAGREE_LOG_MS && !t.disagreementsLogged.has(t.disagreement.key)) {
          t.disagreementsLogged.add(t.disagreement.key)
          opts.logPhase?.(`lane=${t.terminalId} session=${t.continuedIn ?? t.sessionId} transcript=${tailer} descriptor=${desc.status} shown=${phase} turnEnded=${t.turnEnded} for=${Math.round((now - t.disagreement.sinceMs) / 1000)}s`)
        }
      } else {
        t.busyWhileWaitingSince = undefined
        t.disagreement = undefined
      }
      const w = t.ended ? null : waitingState(desc, t.spawnedAtMs)
      if (w?.phase) phase = w.phase
      const dialogOpen = !!w?.dialogOpen
      const approvalTool = phase === 'approval' ? t.approvalToolName() : undefined
      // WAITING AT A STARTUP SCREEN (review 2 N1): no descriptor yet, well after the spawn, on a CLI
      // that writes one. Main's gate holds every write to it meanwhile; this tells the person. Only
      // from a folder that was read: a failed read says nothing either way, so the mark stays.
      const startupScreen = t.ended || t.descriptorSeen ? false
        : laneBus ? descriptorExpected(t.track.claudeVersion, t.track.sessionsDir) && Date.now() - t.spawnedAtMs >= STARTUP_SCREEN_MS
        : t.startupScreen
      if (t.dirty || t.lastPhase !== phase || t.dialogOpen !== dialogOpen || t.approvalTool !== approvalTool || t.startupScreen !== startupScreen) {
        t.lastPhase = phase
        t.dialogOpen = dialogOpen
        t.startupScreen = startupScreen
        t.approvalTool = approvalTool
        t.dirty = false
        changed.push(t.toSession(phase))
      }
    }
  }

  /** How many lanes are held, and how many of those have ended (resource-log.ts). */
  trackCounts(): { total: number; ended: number } {
    let ended = 0
    for (const t of this.tracks.values()) if (t.ended) ended += 1
    return { total: this.tracks.size, ended }
  }

  /** Live lanes, for the quit guard. Published from the SAME triple the sessions come from, and
   *  deliberately not read from a frontend store: the accident this guards left the webview
   *  navigated away with no React app at all, and a count from there is absent exactly when it
   *  is needed. */
  liveLanes(isAlive: (id: string) => boolean): Array<{ terminalId: string; project: string; projectId: string; phase: string; lastActivityAt: string }> {
    return [...this.tracks.values()].filter((t) => isAlive(t.terminalId)).map((t) => ({
      terminalId: t.terminalId,
      project: basename(t.track.cwd) || t.track.cwd,
      projectId: t.track.projectId,
      phase: t.lastPhase || t.phase(),
      lastActivityAt: t.lastActivityAt,
    }))
  }
}

/** Cache a pasted/dropped image under `~/.operator/img-cache/<hash>.<ext>`, deduplicated by
 *  content so the same screenshot pasted twice costs one file. */
export async function cacheImage(dataB64: string, ext: string): Promise<string> {
  const dir = join(operatorDir(), 'img-cache')
  await mkdir(dir, { recursive: true })
  const hash = createHash('sha256').update(dataB64).digest('hex').slice(0, 16)
  const path = join(dir, `${hash}.${ext.replace(/^\./, '')}`)
  try { await stat(path) } catch { await writeFile(path, Buffer.from(dataB64, 'base64')) }
  return path
}
