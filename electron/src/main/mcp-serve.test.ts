import { describe, it, expect, beforeEach, afterAll, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join } from 'node:path'

// THE SEAM, tested through the REAL `handle()` and a REAL store.
//
// This file exists because of QA report #653. `dispatch` returned the store's row shape
// (`address`) while its own description — and the coordinator's prompt — told the model to read
// `to`, so every real `send` outcome left the calling lane with no address to send to. Both ends
// were unit-tested and both passed: `resolveDispatch` produced a correct `to`, `dispatchVerdict`
// returned a correct `address`, and nothing looked at the join. The types did not catch it either,
// because the verdict was carried as `Record<string, unknown>`.
//
// So the assertions below are deliberately about the WIRE — the exact JSON text a lane receives —
// rather than about either side's internals. A test that asserted "the outcome is send" would
// have passed throughout the bug.

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-mcp-'))
process.env.OPERATOR_DIR = SANDBOX
process.env.OPERATOR_TERMINAL_ID = 't7'
process.env.OPERATOR_PROJECT_ID = 'p1'
process.env.OPERATOR_ROLE_ID = 'operator'

const { handle, formatReport, ARTIFACT_MAX_CHARS, ARTIFACTS_MAX_CHARS } = await import('./mcp-serve')
const { ArtifactStore } = await import('./chat-store')
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))

let store: InstanceType<typeof ArtifactStore>
beforeEach(() => {
  store = new ArtifactStore()
  for (const r of store.openDispatches()) store.answerDispatch(r.id, { outcome: 'refused' })
})

const call = (name: string, args: Record<string, unknown>) =>
  handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })

/** Answer the next open request the way the app does — FROM ANOTHER PROCESS.
 *
 *  It has to be another process. `awaitVerdict` blocks its own thread on `Atomics.wait`, so a
 *  `setTimeout` on this thread can never fire while the tool is waiting, and the call would hang
 *  until its 15s timeout. That is not a flaw in the test: it is the shape of the thing. In
 *  production the answerer IS a different process, and a test that could answer in-thread would be
 *  testing an arrangement that does not exist.
 *
 *  Spawned BEFORE the blocking call, so it is already polling when the row appears.
 */
function callAnswered(name: string, args: Record<string, unknown>, verdict: Record<string, unknown>) {
  const require_ = createRequire(import.meta.url)
  const better = require_.resolve('better-sqlite3')
  const child = spawn(process.execPath, [
    join(__dirname, '__fixtures__', 'dispatch-answerer.cjs'),
    better, join(SANDBOX, 'artifacts.db'), JSON.stringify(verdict),
  ], { stdio: 'ignore' })
  try {
    return call(name, args)
  } finally {
    child.kill()
  }
}

/** Pull the JSON a lane would actually receive out of the MCP envelope. */
function wireOf(res: unknown): Record<string, unknown> {
  const r = res as { result?: { content?: Array<{ text?: string }>; isError?: boolean } }
  expect(r.result?.isError).not.toBe(true)
  return JSON.parse(r.result!.content![0].text!)
}

describe('the tools are exposed under the names a prompt can call', () => {
  it('lists `dispatch` and `reply` BARE, so they namespace to mcp__operator__<tool>', () => {
    // Named `operator__dispatch` they would expose as `mcp__operator__operator__dispatch`, which
    // matches nothing any prompt tells a lane to call — the failure already recorded in this
    // module's own header for `report`.
    const res = handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) as
      { result: { tools: Array<{ name: string }> } }
    const names = res.result.tools.map((t) => t.name)
    expect(names).toContain('dispatch')
    expect(names).toContain('reply')
    // The announcement line and the coordinator's launch note name these two.
    expect(names).toContain('read_report')
    expect(names).toContain('list_reports')
    expect(names.some((n) => n.startsWith('operator__'))).toBe(false)
  })
})

describe('dispatch — the wire contract', () => {
  it('returns `to`, the field its own description tells the model to read', () => {
    // QA #653. The store column is `address`; stringifying the row shipped that name and the
    // lane had nothing to send to.
    const wire = wireOf(callAnswered('dispatch', { lane: 'code', task: 'do the thing' },
      { outcome: 'send', address: 'uds:/tmp/cc-socks/2001.sock', text: 'go' }))
    expect(wire.to).toBe('uds:/tmp/cc-socks/2001.sock')
    expect(wire.text).toBe('go')
    expect(wire.outcome).toBe('send')
    // …and the internal column name never reaches the wire.
    expect(wire).not.toHaveProperty('address')
  })

  it('the description and the payload agree on the field name', () => {
    // The check that would have caught this without a round trip at all: the tool's own text
    // promises a field, so the payload has to carry that field.
    const res = handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) as
      { result: { tools: Array<{ name: string; description: string }> } }
    const desc = res.result.tools.find((t) => t.name === 'dispatch')!.description
    expect(desc).toContain('`to`')
    expect(desc).not.toContain('`address`')
  })

  it('carries `launching` through with no address, because the lane sends nothing', () => {
    const wire = wireOf(callAnswered('dispatch', { lane: 'code', task: 'x' },
      { outcome: 'launching', reason: 'code is not running' }))
    expect(wire.outcome).toBe('launching')
    expect(wire.to).toBeUndefined()
    expect(wire.reason).toContain('not running')
  })

  it('carries `refused` with its reason', () => {
    const wire = wireOf(callAnswered('dispatch', { lane: 'code', task: 'x' },
      { outcome: 'refused', reason: 'delivery brake: hop limit' }))
    expect(wire.outcome).toBe('refused')
    expect(wire.reason).toMatch(/hop limit/)
  })
})

describe('reply — the same contract', () => {
  it('returns `to` and `text` for a send', () => {
    const wire = wireOf(callAnswered('reply', { lane: 'review', line: 'the tests pass' },
      { outcome: 'send', address: 'uds:/tmp/cc-socks/2002.sock', text: 'ack' }))
    expect(wire.to).toBe('uds:/tmp/cc-socks/2002.sock')
    expect(wire.text).toBe('ack')
  })
})

describe('dispatch — refusals that never reach the app', () => {
  it('refuses a call with no lane or no body, and opens no request', () => {
    const before = store.openDispatches().length
    for (const args of [{ lane: '', task: 'x' }, { lane: 'code', task: '   ' }, {}]) {
      const r = call('dispatch', args) as { result?: { isError?: boolean } }
      expect(r.result?.isError).toBe(true)
    }
    expect(store.openDispatches().length).toBe(before)
  })

  // Security audit 2026-10-01, H2: the body is typed into another lane's pty.
  it('refuses a body or lane with control characters, and opens no request', () => {
    const before = store.openDispatches().length
    for (const [name, args] of [
      ['dispatch', { lane: 'code', task: 'ok\x1b[201~\x15!echo pwned\r' }],
      ['reply', { lane: 'operator', line: 'done\x1b[Z' }],
      ['dispatch', { lane: 'co\x00de', task: 'x' }],
      ['dispatch', { lane: 'code', task: 'x\x9b201~' }],
    ] as const) {
      const r = call(name, args) as { result?: { isError?: boolean; content?: { text: string }[] } }
      expect(r.result?.isError, JSON.stringify(args)).toBe(true)
      expect(r.result?.content?.[0].text).toMatch(/control characters/)
    }
    expect(store.openDispatches().length).toBe(before)
  })

  // Security audit 2026-10-01, H3: a task can become the receiving lane's `claude` command line.
  it('refuses a task that starts with a dash, and opens no request', () => {
    const before = store.openDispatches().length
    for (const task of ['--dangerously-skip-permissions', '-p hi', '  --settings={}']) {
      const r = call('dispatch', { lane: 'code', task }) as { result?: { isError?: boolean; content?: { text: string }[] } }
      expect(r.result?.isError, task).toBe(true)
      expect(r.result?.content?.[0].text).toMatch(/may not start with "-"/)
    }
    expect(store.openDispatches().length).toBe(before)
  })
})

// X3 (dev/results/lane-instances-and-message-mixing-2026-09-25.md): `to_role` was never written, so a
// report had a project but no addressee.
describe('report — addressed to the project\'s coordinator', () => {
  it('a lane\'s report is written with to_role = operator; the coordinator\'s own names nobody', async () => {
    const saved = process.env.OPERATOR_ROLE_ID
    try {
      process.env.OPERATOR_ROLE_ID = 'design'
      await call('report', { summary: 'design finished' })
      expect(store.listReports(1)[0]).toMatchObject({ summary: 'design finished', toRole: 'operator', projectId: 'p1', roleId: 'design' })
      process.env.OPERATOR_ROLE_ID = 'operator'
      await call('report', { summary: 'coordinator note' })
      expect(store.listReports(1)[0].toRole).toBeUndefined()
    } finally {
      process.env.OPERATOR_ROLE_ID = saved
    }
  })
})

/** The text of a tool result, and whether it was an error. */
function textOf(res: unknown): { text: string; isError: boolean } {
  const r = res as { result: { content: Array<{ text: string }>; isError?: boolean } }
  return { text: r.result.content[0].text, isError: r.result.isError === true }
}

const fileReport = (projectId: string | null, summary: string, artifacts: unknown[] = [], roleId = 'code', taskId: string | null = null) =>
  store.insertReport('2026-12-07T10:00:00.000Z', 't3', projectId, roleId, taskId, summary, JSON.stringify(artifacts), 'operator')

describe('read_report — the coordinator reads a report in full, from its own project only', () => {
  it('returns the lane, time, task, the whole summary and every artifact', () => {
    const long = `Line one\n${'detail '.repeat(200)}\nlast line`
    const id = fileReport('p1', long, [{ name: 'dev/results/x.md', content: '# Result\nall good' }], 'code', 'task-9')
    const { text, isError } = textOf(call('read_report', { id }))
    expect(isError).toBe(false)
    expect(text).toContain(`Report #${id} from code (terminal t3), filed 2026-12-07T10:00:00.000Z, for task task-9.`)
    expect(text).toContain(long)
    expect(text).toContain('--- dev/results/x.md (17 characters) ---\n# Result\nall good\n--- end of dev/results/x.md ---')
    expect(text).not.toContain('TRUNCATED')
  })

  it('accepts the id as "#42" text as well as a number', () => {
    const id = fileReport('p1', 'as text')
    expect(textOf(call('read_report', { id: `#${id}` })).text).toContain('as text')
  })

  it('refuses a report from another project, says why, and does not mark it read', () => {
    const id = fileReport('p2', 'secret elsewhere')
    const { text, isError } = textOf(call('read_report', { id }))
    expect(isError).toBe(true)
    expect(text).toBe(`Report #${id} belongs to another project. You can read only reports from your own project.`)
    expect(text).not.toContain('secret elsewhere')
    expect(store.getReport(id)?.ackedAt).toBeUndefined()
  })

  it('refuses a report with no project on record', () => {
    const id = fileReport(null, 'orphan')
    const { text, isError } = textOf(call('read_report', { id }))
    expect(isError).toBe(true)
    expect(text).toContain('has no project on record')
  })

  it('says plainly when there is no such report, and refuses an id that is not a number', () => {
    expect(textOf(call('read_report', { id: 999_999 }))).toEqual({ text: 'There is no report #999999.', isError: true })
    expect(textOf(call('read_report', { id: 'abc' })).isError).toBe(true)
    expect(textOf(call('read_report', {})).isError).toBe(true)
  })

  it('sets acked_at on the first read and leaves it on the second', () => {
    const id = fileReport('p1', 'to be read')
    expect(store.getReport(id)?.ackedAt).toBeUndefined()
    expect(textOf(call('read_report', { id })).text).toContain('Marked as read now.')
    const first = store.getReport(id)?.ackedAt
    expect(first).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(textOf(call('read_report', { id })).text).toContain(`Already read at ${first}.`)
    expect(store.getReport(id)?.ackedAt).toBe(first)
  })
})

describe('read_report — artifact caps', () => {
  const rep = (artifacts: unknown[]) => ({
    id: 5, at: '2026-12-07T10:00:00.000Z', terminalId: 't3', roleId: 'code', projectId: 'p1',
    summary: 'S', artifacts: JSON.stringify(artifacts),
  })

  it('cuts one artifact past its cap with a marker naming the size and the path', () => {
    const big = 'a'.repeat(ARTIFACT_MAX_CHARS + 500)
    const text = formatReport(rep([{ name: 'dev/results/big.md', content: big }]))
    expect(text).toContain('a'.repeat(ARTIFACT_MAX_CHARS) + '\n[TRUNCATED by Operator: showed '
      + `${ARTIFACT_MAX_CHARS} of ${ARTIFACT_MAX_CHARS + 500} characters of "dev/results/big.md"`)
    expect(text).toContain('the whole file is at that path on the reporting lane\'s branch')
    expect(text).not.toContain('a'.repeat(ARTIFACT_MAX_CHARS + 1))
  })

  it('stops at the total cap: later artifacts are named with their size and marked, not dropped', () => {
    const n = Math.ceil(ARTIFACTS_MAX_CHARS / ARTIFACT_MAX_CHARS) + 1
    const arts = Array.from({ length: n }, (_, i) => ({ name: `f${i}.md`, content: 'b'.repeat(ARTIFACT_MAX_CHARS) }))
    const text = formatReport(rep(arts))
    const shownChars = (text.match(/b{100,}/g) ?? []).join('').length
    expect(shownChars).toBe(ARTIFACTS_MAX_CHARS)
    expect(text).toContain(`--- f${n - 1}.md (${ARTIFACT_MAX_CHARS} characters) ---\n[TRUNCATED by Operator: showed 0 of`)
  })

  it('survives a malformed artifacts blob', () => {
    expect(formatReport({ ...rep([]), artifacts: 'not json' })).toContain('Artifacts: none.')
  })
})

describe('list_reports — this project\'s latest reports', () => {
  it('lists only the caller\'s project, newest first, with read state', () => {
    const a = fileReport('p1', 'first report\nbody', [], 'research')
    const b = fileReport('p1', 'second report')
    fileReport('p2', 'other project report')
    call('read_report', { id: a })
    const { text, isError } = textOf(call('list_reports', { limit: 2 }))
    expect(isError).toBe(false)
    const rows = text.split('\n').slice(1)
    expect(rows).toEqual([
      `#${b}  2026-12-07T10:00:00.000Z  code  unread  second report`,
      `#${a}  2026-12-07T10:00:00.000Z  research  read  first report`,
    ])
    expect(text).not.toContain('other project report')
  })
})

// X4: the fallback identity used to be the FIRST sessions.json row with the terminal id.
describe('callerFromSessions — terminal id AND the lane\'s own session or directory', () => {
  // `t2` under three projects, as the live file had it: stale rows from earlier runs.
  const rows = [
    { terminalId: 't2', projectId: 'uwazi', roleId: 'design', cwd: '/w/uwazi_app', claudeSessionId: 'aaa' },
    { terminalId: 't2', projectId: 'el-encanto', roleId: 'code', cwd: '/w/el-encanto', claudeSessionId: 'bbb' },
    { terminalId: 't2', projectId: 'mantel', roleId: 'code', cwd: '/w/mantel', claudeSessionId: 'ccc' },
  ]
  const none = { projectId: null, roleId: null }

  it('picks the row this lane actually is, by its Claude session id, not the first with its terminal id', async () => {
    const { callerFromSessions } = await import('./mcp-serve')
    expect(callerFromSessions('t2', none, rows, { claudeSessionId: 'ccc', cwd: '/elsewhere' })).toEqual({ projectId: 'mantel', roleId: 'code' })
  })

  it('or by its directory', async () => {
    const { callerFromSessions } = await import('./mcp-serve')
    expect(callerFromSessions('t2', none, rows, { cwd: '/w/el-encanto/' })).toEqual({ projectId: 'el-encanto', roleId: 'code' })
  })

  it('stamps nothing when nothing corroborates the terminal id', async () => {
    const { callerFromSessions } = await import('./mcp-serve')
    expect(callerFromSessions('t2', none, rows, { cwd: '/w/somewhere-else' })).toEqual({ projectId: null, roleId: null })
  })

  it('refuses to stamp a field the corroborated rows disagree on', async () => {
    const { callerFromSessions } = await import('./mcp-serve')
    const shared = [
      { terminalId: 't5', projectId: 'mantel', roleId: 'design', cwd: '/w/shared' },
      { terminalId: 't5', projectId: 'uwazi', roleId: 'design', cwd: '/w/shared' },
    ]
    const r = callerFromSessions('t5', none, shared, { cwd: '/w/shared' })
    expect(r.projectId).toBeNull()
    expect(r.roleId).toBe('design') // they agree on this one
    expect(r.ambiguous).toMatch(/disagree on its project/)
  })

  it('keeps what the environment already said, and narrows by it', async () => {
    const { callerFromSessions } = await import('./mcp-serve')
    expect(callerFromSessions('t2', { projectId: 'uwazi', roleId: null }, rows, { cwd: '/w/uwazi_app' })).toEqual({ projectId: 'uwazi', roleId: 'design' })
  })
})

describe('the task of a report and of a status', () => {
  const OLDER = '3f9a2c1d-0000-4000-8000-000000000001'
  const NEWER = '77aa00ff-0000-4000-8000-000000000002'
  const OTHERS = 'c0ffee00-0000-4000-8000-000000000003'
  beforeEach(() => store.noteTasks([
    { id: 'p1', tasks: [{ id: OLDER, text: 'a' }, { id: NEWER, text: 'b' }] },
    { id: 'p2', tasks: [{ id: OTHERS, text: 'c' }] },
  ]))
  const report = (taskId?: string) => {
    const said = textOf(call('report', { summary: 'done', ...(taskId === undefined ? {} : { taskId }) }))
    const id = Number(/#(\d+)/.exec(said.text)![1])
    return { ...said, stored: store.getReport(id)!.taskId }
  }
  const status = (id: string) => {
    const said = textOf(call('task_status', { id, status: 'done' })).text
    return { said, stored: store.pendingStatus().at(-1)!.taskId }
  }

  it('is found by the ref and by the full id, also for the older of two open tasks', () => {
    for (const given of ['3f9a2c1d', 'task 3F9A2C1D', OLDER]) {
      const r = report(given)
      expect(r.stored, given).toBe(OLDER)
      expect(r.text).not.toContain('linked to no task')
      expect(status(given).stored, given).toBe(OLDER)
    }
    expect(report('77aa00ff').stored).toBe(NEWER)
  })

  it('a report without one is accepted', () => {
    expect(report()).toMatchObject({ isError: false, stored: undefined })
    expect(report().text).not.toContain('linked to no task')
  })

  it('a ref of another project or an unknown one files the report without a task, and says the same of both', () => {
    for (const given of ['c0ffee00', OTHERS, 'deadbeef']) {
      const r = report(given)
      expect(r, given).toMatchObject({ isError: false, stored: undefined })
      expect(r.text).toContain(`It is linked to no task: "${given}" is not a task of this project.`)
      const s = status(given)
      expect(s.stored).toBe(given)
      expect(s.said).toContain('no task was marked')
    }
  })

  it('a ref that two tasks share names neither, and a caller outside any project names none', () => {
    const TWIN = '3f9a2c1d-0000-4000-8000-00000000000f'
    store.noteTasks([{ id: 'p9', tasks: [{ id: OLDER }, { id: TWIN }] }])
    expect(store.resolveTask('p9', '3f9a2c1d')).toBeNull()
    expect(store.resolveTask('p9', TWIN)?.id).toBe(TWIN)
    expect(store.resolveTask(null, OLDER)).toBeNull()
  })

  // Review #6540 G1.
  describe('from a lane of one role', () => {
    const as = <T>(role: string | undefined, run: () => T): T => {
      const was = process.env.OPERATOR_ROLE_ID
      if (role === undefined) delete process.env.OPERATOR_ROLE_ID
      else process.env.OPERATOR_ROLE_ID = role
      try { return run() } finally { process.env.OPERATOR_ROLE_ID = was }
    }
    const save = (roleId: string | undefined, text = '\n  Fix the header\nand the footer') =>
      store.noteTasks([{ id: 'p1', tasks: [{ id: OLDER, text, roleId }] }])
    beforeEach(() => save('code'))

    it('is used for a task of its own role, and the answer has the first words of the task', () => {
      const r = as('code', () => report('3f9a2c1d'))
      expect(r.stored).toBe(OLDER)
      expect(r.text).toContain('It is linked to the task 3f9a2c1d ("Fix the header").')
      expect(as('code', () => status('3f9a2c1d')).said).toBe('Task 3f9a2c1d ("Fix the header") marked done.')
      expect(store.pendingStatus().at(-1)).toMatchObject({ taskId: OLDER, roleId: 'code' })
      save('code', 'word '.repeat(60))
      expect(as('code', () => status('3f9a2c1d')).said.length).toBeLessThan(120)
    })

    it('is refused for another role\'s task, by the ref and by the full id, and the lane is told whose it is', () => {
      for (const role of ['review', undefined]) {
        for (const given of ['3f9a2c1d', OLDER]) {
          const r = as(role, () => report(given))
          expect(r, given).toMatchObject({ isError: false, stored: undefined })
          expect(r.text).toContain('It is linked to no task: 3f9a2c1d ("Fix the header") belongs to the code lane.')
          const s = as(role, () => status(given))
          expect(s.said).toContain('Recorded that this lane says done, but no task was marked: 3f9a2c1d ("Fix the header") belongs to the code lane.')
        }
      }
      // The app still learns that this lane finished, and from which role.
      as('review', () => status('3f9a2c1d'))
      expect(store.pendingStatus().at(-1)).toMatchObject({ status: 'done', roleId: 'review' })
    })

    it('is used for every task from the coordinator, and for a task that has no role', () => {
      for (const role of ['operator', 'orchestrator']) expect(as(role, () => report('3f9a2c1d')).stored, role).toBe(OLDER)
      save(undefined)
      expect(as('review', () => report('3f9a2c1d')).stored).toBe(OLDER)
    })

    it('follows the task to another role', () => {
      save('review')
      expect(as('review', () => report('3f9a2c1d')).stored).toBe(OLDER)
      expect(as('code', () => report('3f9a2c1d')).stored).toBeUndefined()
    })

    it('says the same of another project\'s task as of an unknown one', () => {
      store.noteTasks([{ id: 'p2', tasks: [{ id: OTHERS, text: 'secret', roleId: 'code' }] }])
      expect(as('review', () => report('c0ffee00')).text).toContain('It is linked to no task: "c0ffee00" is not a task of this project.')
      expect(as('review', () => status('c0ffee00')).said).not.toContain('secret')
    })
  })

  it('still names a task that was removed from the project since', () => {
    store.noteTasks([{ id: 'p1', tasks: [] }])
    expect(report('3f9a2c1d').stored).toBe(OLDER)
  })

  it('reads a ref that an MCP server of an older build stored as it was passed', () => {
    const id = store.insertReport('2026-12-30T10:00:00.000Z', 't3', 'p1', 'code', '3f9a2c1d', 's', '[]', 'operator')
    const other = store.insertReport('2026-12-30T10:00:00.000Z', 't3', 'p1', 'code', 'c0ffee00', 's', '[]', 'operator')
    expect(store.getReport(id)!.taskId).toBe(OLDER)
    expect(store.getReport(other)!.taskId).toBe('c0ffee00')
  })
})

describe('the branch and commit of a report', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' }).trim()
  const stamped = (laneCwd: string | undefined) => {
    if (laneCwd === undefined) delete process.env.OPERATOR_LANE_CWD
    else process.env.OPERATOR_LANE_CWD = laneCwd
    try {
      // What the lane says about either is not read.
      const said = textOf(call('report', { summary: 'on branch liar at deadbeef', branch: 'liar', head: 'deadbeef' })).text
      const { branch, head } = store.getReport(Number(/#(\d+)/.exec(said)![1]))!
      return { branch, head }
    } finally {
      delete process.env.OPERATOR_LANE_CWD
    }
  }
  const none = { branch: undefined, head: undefined }
  let repo: string
  beforeEach(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), 'operator-head-')))
    git(repo, 'init', '-q', '-b', 'operator/x')
  })
  afterEach(() => rmSync(repo, { recursive: true, force: true }))

  it('are those of the lane\'s own folder', () => {
    expect(stamped(repo)).toEqual(none) // no commit yet
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'one')
    const head = git(repo, 'rev-parse', 'HEAD')
    expect(stamped(repo)).toEqual({ branch: 'operator/x', head })
    process.env.GIT_DIR = '/nowhere'
    try { expect(stamped(repo)).toEqual({ branch: 'operator/x', head }) } finally { delete process.env.GIT_DIR }
    git(repo, 'checkout', '-q', '--detach')
    expect(stamped(repo)).toEqual({ branch: undefined, head })
    expect(textOf(call('read_report', { id: store.listProjectReports('p1', 1)[0].id })).text).toContain(`on no branch at commit ${head}.`)
  })

  it('are absent without a repository, for a folder that is gone, and when the lane\'s folder is not known', () => {
    const plain = join(SANDBOX, 'plain')
    mkdirSync(plain, { recursive: true })
    writeFileSync(join(plain, 'a.txt'), 'x')
    expect(stamped(plain)).toEqual(none)
    expect(stamped(join(SANDBOX, 'gone'))).toEqual(none)
    // This process runs in a repository, and that is not the lane's folder.
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'one')
    const was = process.cwd()
    process.chdir(repo)
    try { expect(stamped(undefined)).toEqual(none) } finally { process.chdir(was) }
  })
})

describe('the verdict of a report', () => {
  it('is stored when it is one of the two, and anything else is left out and said', () => {
    const filed = (verdict?: unknown) => {
      const { text, isError } = textOf(call('report', { summary: 'reviewed', ...(verdict === undefined ? {} : { verdict }) }))
      const id = Number(/#(\d+)/.exec(text)![1])
      return { isError, stored: store.getReport(id)!.verdict, told: text.includes('No verdict was stored'), read: textOf(call('read_report', { id })).text }
    }
    expect(filed('pass')).toMatchObject({ isError: false, stored: 'pass', told: false, read: expect.stringContaining('Verdict: pass.') })
    expect(filed('changes')).toMatchObject({ stored: 'changes', told: false })
    expect(filed()).toMatchObject({ isError: false, stored: undefined, told: false, read: expect.not.stringContaining('Verdict') })
    for (const wrong of ['HOLD', '', 1]) expect(filed(wrong), String(wrong)).toMatchObject({ isError: false, stored: undefined, told: true })
  })
})
