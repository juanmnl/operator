// NOTHING OPERATOR SENDS MAY REACH A LANE WITH A PERMISSION PROMPT OR A DIALOG OPEN.
//
// Before the `approval` phase existed a prompt read `running`, and a running lane is typed into:
// Claude Code queues the message. A prompt does not queue it. It takes the keys, and the paste's
// Return selects the highlighted option, which is "Yes". So every path by which Operator writes to
// a lane, or ends it, is listed here and asserted to hold for `approval` and for `dialogOpen`.
//
// THE PATHS. Every Operator-originated write goes through the submit queue (the last test below
// checks there is no other); the rest are the decisions that end or restart a lane.
//   submit-queue  submit            dispatch and reply delivery, queued-task send/launch/wake,
//                                   finishing-watch lines, feedback to a dispatcher, notes, the
//                                   chat composer, resubmission after a reload, Preview annotations
//                 submit + onlyIf   report announcements, stale summaries, lane alerts
//                 submitTyped       the toolbar's /model and /effort
//                 draft             keys held at a suspended lane, typed on wake
//                 clearComposer     a dispatch retry's clear
//                 attachImages      images pasted ahead of a submission
//                 (no rescue CR)    the bare Return sent when no turn showed; removed 2026-12-07
//   comms         canAnnounceTo / announceSkip   which coordinators an announce pass serves
//   idle-suspend  suspendDecision                 idle suspend (timed and memory pressure)
//   lane-lifecycle laneCloseDecision              auto-close
//   cli-update    restartable                     restart-on-update
//   dispatch      routeDispatch                   retiring a released lane
//   retire-watch  dueSignals                      the "is idle now" line to a dispatcher
//   task-lifecycle finishedTurn                   closing a task at the end of a turn
import { describe, it, expect } from 'vitest'
import type { AgentSession } from '../../shared/types'
import { createSubmitQueue, submitSequence, typedSequence, clearComposerSequence, DIALOG_POLL_MS, DIALOG_SETTLE_MS } from './submit-queue'
import { holdsTyping, isMidTurnForDelivery, canAnnounceTo, announceSkip } from './comms'
import { suspendDecision, type SuspendCandidate } from './idle-suspend'
import { laneCloseDecision, type LaneSnapshot, type LaneClosePolicy } from './lane-lifecycle'
import { restartable, type RestartCandidate } from './cli-update'
import { routeDispatch, type RoutableTab } from './dispatch'
import { dueSignals, type FinishingWatch } from './retire-watch'
import { finishedTurn } from './task-lifecycle'

type GateSession = Pick<AgentSession, 'status' | 'phase' | 'dialogOpen'>

/** The two states this file is about, and the phase a future change might add without a rule. */
const APPROVAL: GateSession = { status: 'active', phase: 'approval' }
const DIALOG: GateSession = { status: 'active', phase: 'waiting', dialogOpen: true }
const UNKNOWN = { status: 'active', phase: 'some-future-phase' } as unknown as GateSession
const ASKING: GateSession = { status: 'active', phase: 'asking' }
const HELD: Array<[string, GateSession]> = [['approval', APPROVAL], ['dialog open', DIALOG], ['asking', ASKING]]

/** Virtual time whose sleeps yield to the event loop, so a test can change state while the queue
 *  waits. */
function clock() {
  let t = 0
  return {
    now: () => t,
    sleep: (ms: number) => new Promise<void>((r) => setTimeout(() => { t += ms; r() }, 0)),
  }
}
const turns = (n = 20) => new Promise<void>(async (r) => { for (let i = 0; i < n; i++) await new Promise((x) => setTimeout(x, 0)); r() })

function harness() {
  const c = clock()
  const writes: string[] = []
  const q = createSubmitQueue({ write: (_id, data) => { writes.push(data) }, ...c })
  /** What DashboardView does on every session update. */
  const see = (s: GateSession) => { q.busy('t1', isMidTurnForDelivery(s)); q.blocked('t1', holdsTyping(s)) }
  return { q, writes, see, clock: c }
}

describe('the hold predicate', () => {
  it('holds for approval, a dialog, and a phase it does not know', () => {
    expect(holdsTyping(APPROVAL)).toBe(true)
    expect(holdsTyping(DIALOG)).toBe(true)
    expect(holdsTyping({ status: 'active', phase: 'running', dialogOpen: true })).toBe(true)
    expect(holdsTyping(UNKNOWN)).toBe(true)
  })

  it('does not hold the phases that took typed messages before', () => {
    for (const phase of ['idle', 'waiting', 'running', 'compacting'] as const) {
      expect(holdsTyping({ status: 'active', phase })).toBe(false)
    }
  })

  it('holds `asking`: a paste plus Return into a question dialog is taken as the answer (review M4)', () => {
    expect(holdsTyping({ status: 'active', phase: 'asking' })).toBe(true)
  })

  it('does not hold an ended lane: nothing is typed into it anyway', () => {
    expect(holdsTyping({ status: 'ended', phase: 'approval' })).toBe(false)
  })

  it('reads an unknown phase as mid-turn for the delivery verdict, never as idle', () => {
    expect(isMidTurnForDelivery(APPROVAL)).toBe(true)
    expect(isMidTurnForDelivery(UNKNOWN)).toBe(true)
    expect(isMidTurnForDelivery({ status: 'active', phase: 'waiting' })).toBe(false)
  })
})

describe.each(HELD)('submit queue — %s', (_name, held) => {
  it('submit: writes nothing while held, then delivers once the prompt closes', async () => {
    const { q, writes, see } = harness()
    see(held)
    const done = q.submit('t1', 'the task')
    await turns()
    expect(writes).toEqual([])
    expect(q.unwritten('t1')).toBe(1)
    expect(q.heldForDialog('t1')).toBe(1)
    see({ status: 'active', phase: 'running' })
    await done
    expect(writes[0]).toBe(submitSequence('the task'))
  })

  it('submit with onlyIf (announcements, alerts): held, then refused if the lane is not idle after', async () => {
    const { q, writes, see } = harness()
    see(held)
    let session: GateSession = held
    const done = q.submit('t1', '[Operator] report', { onlyIf: (wasHeld) => !wasHeld && canAnnounceTo(session) })
    await turns()
    expect(writes).toEqual([])
    session = { status: 'active', phase: 'running' }
    see(session)
    expect(await done).toBe(false)
    expect(writes).toEqual([])
  })

  it('submitTyped (/model, /effort): refused, nothing written', async () => {
    const { q, writes, see, clock: c } = harness()
    see(held)
    expect(await q.submitTyped('t1', '/effort high')).toBe(false)
    expect(writes).toEqual([])
    see({ status: 'active', phase: 'waiting' })
    // Refused until the lane has read typeable for the settle period (review H2).
    expect(await q.submitTyped('t1', '/effort high')).toBe(false)
    await c.sleep(DIALOG_SETTLE_MS)
    expect(await q.submitTyped('t1', '/effort high')).toBe(true)
    expect(writes).toEqual([typedSequence('/effort high')])
  })

  it('draft (held keys on wake): held, then pasted with no Return', async () => {
    const { q, writes, see } = harness()
    see(held)
    const done = q.draft('t1', 'half a sentence')
    await turns()
    expect(writes).toEqual([])
    see({ status: 'active', phase: 'waiting' })
    await done
    expect(writes).toEqual(['\x1b[200~half a sentence\x1b[201~'])
  })

  it('clearComposer (dispatch retry): held', async () => {
    const { q, writes, see } = harness()
    see(held)
    const done = q.clearComposer('t1', 2)
    await turns()
    expect(writes).toEqual([])
    see({ status: 'active', phase: 'waiting' })
    await done
    expect(writes).toEqual([clearComposerSequence(2)])
  })

  it('attachImages: held', async () => {
    const { q, writes, see } = harness()
    see(held)
    const done = q.attachImages('t1', ['/tmp/a.png'])
    await turns()
    expect(writes).toEqual([])
    see({ status: 'active', phase: 'waiting' })
    await done
    expect(writes).toEqual(['\x1b[200~/tmp/a.png\x1b[201~'])
  })

  it('a prompt that opens after the paste gets no bare Return', async () => {
    const { q, writes, see } = harness()
    q.observable('t1')
    see({ status: 'active', phase: 'running' })
    const done = q.submit('t1', 'the task')
    await turns(3)
    expect(writes).toEqual([submitSequence('the task')])
    // The prompt opens while the queue waits for the turn to show.
    see(held)
    // Well past the rescue deadline in virtual time.
    await turns(400)
    expect(writes).toEqual([submitSequence('the task')])
    // The transcript shows the message: it went in. No CR at all.
    q.confirm('t1')
    see({ status: 'active', phase: 'running' })
    await done
    expect(writes).toEqual([submitSequence('the task')])
  })

  it('keeps order: a message queued behind a held one waits behind it', async () => {
    const { q, writes, see } = harness()
    see(held)
    const a = q.submit('t1', 'A')
    const b = q.submit('t1', 'B')
    await turns()
    expect(writes).toEqual([])
    see({ status: 'active', phase: 'running' })
    await Promise.all([a, b])
    expect(writes.filter((w) => w !== '\r')).toEqual([submitSequence('A'), submitSequence('B')])
  })

  it('deliverNow does not force past it', async () => {
    const { q, writes, see } = harness()
    see(held)
    const done = q.submit('t1', 'A')
    await turns()
    q.deliverNow('t1')
    await turns()
    expect(writes).toEqual([])
    see({ status: 'active', phase: 'running' })
    await done
  })

  it('a diverted submission (to a waking lane) is not held: it does not go into this pty', async () => {
    const { q, writes, see } = harness()
    const away: string[] = []
    q.divert('t1', (text) => away.push(text))
    see(held)
    expect(await q.submit('t1', 'A')).toBe(true)
    expect(away).toEqual(['A'])
    expect(writes).toEqual([])
  })
})

describe('submit queue — a phase this app does not know is held too', () => {
  it('holds', async () => {
    const { q, writes, see } = harness()
    see(UNKNOWN)
    const done = q.submit('t1', 'A')
    await turns()
    expect(writes).toEqual([])
    see({ status: 'active', phase: 'waiting' })
    await done
    expect(writes[0]).toBe(submitSequence('A'))
  })

  it('polls at DIALOG_POLL_MS', () => {
    expect(DIALOG_POLL_MS).toBeGreaterThan(0)
  })
})

describe.each(HELD)('announcements — %s', (_name, held) => {
  it('canAnnounceTo refuses it', () => {
    expect(canAnnounceTo(held)).toBe(false)
  })

  it('the announce pass skips the coordinator and says why', () => {
    const skip = announceSkip({ id: 't1', roleId: 'operator' }, [{ terminalId: 't1', ...held }], new Set())
    expect(skip).not.toBeNull()
    expect(skip).toMatch(held.dialogOpen ? /dialog open/ : new RegExp(held.phase))
  })
})

describe.each([...HELD, ['unknown phase', UNKNOWN] as [string, GateSession]])('ending or restarting the lane — %s', (_name, held) => {
  it('idle suspend keeps it, on a timer and under memory pressure', () => {
    const c: SuspendCandidate = {
      terminalId: 't1', roleId: 'code', phase: held.phase, dialogOpen: held.dialogOpen,
      lastActivityAt: new Date(0).toISOString(), resumable: true, conversation: true, devServer: false,
    }
    expect(suspendDecision(c, Date.now(), 60_000).suspend).toBe(false)
    expect(suspendDecision(c, Date.now(), 'now').suspend).toBe(false)
  })

  it('auto-close keeps it, released or not', () => {
    const policy: LaneClosePolicy = { keepWarmMs: 60_000, quietMs: 120_000 }
    const old = new Date(0).toISOString()
    const lane: LaneSnapshot = { terminalId: 't1', roleId: 'code', projectId: 'p', phase: held.phase, dialogOpen: held.dialogOpen, lastActivityAt: old, reportedDoneAt: old, openWork: 0 }
    expect(laneCloseDecision(lane, Date.now(), policy).close).toBe(false)
    expect(laneCloseDecision({ ...lane, released: true }, Date.now(), policy).close).toBe(false)
  })

  it('restart-on-update leaves it', () => {
    const lane: RestartCandidate = { terminalId: 't1', claudeVersion: '2.1.300', session: held, pendingSubmission: false, resumable: true }
    expect(restartable(lane, '2.1.337')).toBe(false)
  })
})

describe('retiring a released lane', () => {
  const roster = [{ id: 'code', name: 'Code', model: 'opus' }]
  const released = (o: Partial<RoutableTab>): RoutableTab => ({ id: 't1', projectId: 'p1', roleId: 'code', released: true, ...o })

  it('an approval lane is finishing, not retired', () => {
    expect(routeDispatch('code', roster, [released({ phase: 'approval' })], 'p1').kind).toBe('finishing')
  })

  it('a dialog-open lane (DashboardView marks it settling) is finishing, not retired', () => {
    expect(routeDispatch('code', roster, [released({ phase: 'waiting', settling: true })], 'p1').kind).toBe('finishing')
  })

  it('the finishing watch does not call it idle', () => {
    const watch: FinishingWatch = { projectId: 'p1', roleId: 'code', roleName: 'Code', laneTerminalId: 't1', notify: ['t0'], since: Date.now(), refusals: 1 }
    const book = new Map([['k', watch]])
    expect(dueSignals(book, [{ id: 't1', released: true, phase: 'approval' }], Date.now())).toEqual([])
    expect(dueSignals(book, [{ id: 't1', released: true, phase: 'waiting', settling: true }], Date.now())).toEqual([])
  })
})

describe('closing a task at the end of a turn', () => {
  it('running → approval is not the end of a turn, nor approval → running', () => {
    expect(finishedTurn('running', 'approval')).toBe(false)
    expect(finishedTurn('approval', 'running')).toBe(false)
  })

  it('approval → waiting is (the prompt was denied and the turn ended)', () => {
    expect(finishedTurn('approval', 'waiting')).toBe(true)
  })
})

describe('no write path bypasses the submit queue', () => {
  // Every `terminalWrite` call in the renderer, by file. These are the PERSON'S input (their keys,
  // a paste or drop into the pane, their Stop) and the queue itself. A new entry here is a new way
  // for Operator to type into a lane without the hold: route it through `submitQueue` instead.
  const ALLOWED: Record<string, number> = {
    'components/terminal/TerminalPane.tsx': 3,
    'views/DashboardView.tsx': 1,
    'lib/interrupt.ts': 1,
  }
  // Every renderer source, as text (the pattern lib/chrome.test.ts uses). Keys are `../<path>`, or
  // `./<file>` for this directory.
  const SOURCES = import.meta.glob('../**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>

  it('finds terminalWrite only where the person writes', () => {
    const found: Record<string, number> = {}
    for (const [path, text] of Object.entries(SOURCES)) {
      if (/\.test\.tsx?$/.test(path)) continue
      const n = (text.match(/\bterminalWrite\(/g) ?? []).length
      if (n) found[path.startsWith('./') ? `lib/${path.slice(2)}` : path.replace(/^\.\.\//, '')] = n
    }
    // env.d.ts declares the method; it calls nothing.
    delete found['env.d.ts']
    expect(found).toEqual(ALLOWED)
  })

  it('no renderer file reaches either write method by alias (review L1)', () => {
    // Every mention of the name is a direct call: no `const w = window.operator.terminalWrite`, no
    // destructuring, no passing it along. Comments that name it in backticks are allowed.
    for (const [path, text] of Object.entries(SOURCES)) {
      if (/\.test\.tsx?$/.test(path) || path.endsWith('env.d.ts')) continue
      const code = text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
      for (const name of ['terminalWrite', 'terminalSubmitWrite']) {
        const all = (code.match(new RegExp(`\\b${name}\\b`, 'g')) ?? []).length
        const calls = (code.match(new RegExp(`\\b${name}\\(`, 'g')) ?? []).length
        expect({ path, name, other: all - calls }).toEqual({ path, name, other: 0 })
      }
    }
  })

  it('every write in the submit queue goes through `put`, and every `put` follows a hold check (review L1)', () => {
    const queue = SOURCES['./submit-queue.ts']
    const code = queue.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
    // One raw write, inside `put`.
    const raw = [...code.matchAll(/deps\.write\(/g)]
    expect(raw).toHaveLength(1)
    const putDef = code.indexOf('const put = async')
    expect(putDef).toBeGreaterThan(-1)
    expect(raw[0].index! - putDef).toBeLessThan(200)
    // Each call of `put` has a hold check between it and the previous write (or the start of its
    // method): `untilTypeable`, `holds(id)` or the submit's `dialogHolds()`.
    const calls = [...code.matchAll(/\bput\(id,/g)].map((m) => m.index!)
    // attachImages, clearComposer, draft, submitTyped, submit. A new one is a new write path.
    expect(calls.length).toBe(5)
    let from = putDef + 200
    for (const at of calls) {
      const before = code.slice(from, at)
      expect(/untilTypeable\(id\)|holds\(id\)|dialogHolds\(\)/.test(before)).toBe(true)
      from = at
    }
  })

  it('Operator\'s own writes take the gated method, and only the queue calls it', () => {
    const found: Record<string, number> = {}
    for (const [path, text] of Object.entries(SOURCES)) {
      if (/\.test\.tsx?$/.test(path)) continue
      const n = (text.match(/\bterminalSubmitWrite\(/g) ?? []).length
      if (n) found[path.startsWith('./') ? `lib/${path.slice(2)}` : path.replace(/^\.\.\//, '')] = n
    }
    delete found['env.d.ts']
    expect(found).toEqual({ 'lib/submit-queue.ts': 1 })
  })
})

describe('after a renderer reload, a lane already at a prompt (review H1)', () => {
  function reloaded() {
    const c = clock()
    const writes: string[] = []
    const q = createSubmitQueue({ write: (_id, data) => { writes.push(data) }, holdUntilKnown: true, ...c })
    return { q, writes }
  }

  it('holds every write to a lane whose state has not arrived yet', async () => {
    const { q, writes } = reloaded()
    let done = false
    void q.submit('t1', 'hello').then(() => { done = true })
    void q.draft('t1', 'keys')
    await turns()
    expect(writes).toEqual([])
    expect(done).toBe(false)
    // A slash command is refused rather than held (its own lane: t1's chain is waiting).
    expect(await q.submitTyped('t2', '/effort high')).toBe(false)
  })

  it('stays held when the first state says approval, as the startup snapshot does', async () => {
    const { q, writes } = reloaded()
    void q.submit('t1', 'hello')
    q.busy('t1', isMidTurnForDelivery(APPROVAL))
    q.blocked('t1', holdsTyping(APPROVAL))
    await turns(40)
    expect(writes).toEqual([])
  })

  it('writes once the lane is known to be typeable', async () => {
    const { q, writes } = reloaded()
    const p = q.submit('t1', 'hello')
    await turns()
    q.blocked('t1', false)
    q.cancelNudge('t1', 'interrupt')
    await turns(40)
    expect(writes[0]).toBe(submitSequence('hello'))
    void p
  })

  it('a diverted lane is not held for its state: the message goes to the wake', async () => {
    const { q, writes } = reloaded()
    const woke: string[] = []
    q.divert('t1', (t) => woke.push(t))
    expect(await q.submit('t1', 'hello')).toBe(true)
    expect(woke).toEqual(['hello'])
    expect(writes).toEqual([])
  })
})

describe('DashboardView wiring for the reload case (review H1)', () => {
  const view = (import.meta.glob('../views/DashboardView.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../views/DashboardView.tsx']
  const queueSrc = (import.meta.glob('./submit-queue.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['./submit-queue.ts']

  it('the startup snapshot tells the queue every lane it has not heard of by an update', () => {
    expect(view).toMatch(/getSessions\(\)\.then\(\(snapshot\) => \{[\s\S]{0,200}for \(const s of snapshot\) if \(s\.terminalId && !updated\.has\(s\.terminalId\)\) tellQueue\(\{ \.\.\.s, terminalId: s\.terminalId \}\)/)
    expect(view).toMatch(/const tellQueue = [\s\S]{0,1600}submitQueue\.blocked\(s\.terminalId, holdsTyping\(s\)\)/)
  })

  it('the app-wide queue holds lanes until their state is known', () => {
    expect(queueSrc).toMatch(/export const submitQueue = createSubmitQueue\(\{[\s\S]*holdUntilKnown: true/)
  })

  it('a lane that ends is released from the hold, so what waits is reported rather than stuck', () => {
    expect(view).toMatch(/onTerminalExit\([\s\S]{0,800}submitQueue\.blocked\(id, false\)/)
  })
})

describe('a hold lifts only after a settle period (review H2)', () => {
  it('waiting → busy → waiting within a tick writes nothing', async () => {
    const { q, writes, see } = harness()
    see(APPROVAL)
    void q.submit('t1', 'hello')
    await turns()
    // The tailer read the ~80 ms gap between two prompts as running…
    see({ status: 'active', phase: 'running' })
    await turns(3) // ~750 ms of virtual time
    // …and the second prompt on the next tick.
    see(APPROVAL)
    await turns(40)
    expect(writes).toEqual([])
  })

  it('writes once the lane has read typeable for DIALOG_SETTLE_MS', async () => {
    const c = clock()
    const writes: Array<{ data: string; at: number }> = []
    const q = createSubmitQueue({ write: (_id, data) => { writes.push({ data, at: c.now() }) }, ...c })
    q.blocked('t1', true)
    void q.submit('t1', 'hello')
    await turns()
    const liftedAt = c.now()
    q.blocked('t1', false)
    await turns(40)
    expect(writes[0].data).toBe(submitSequence('hello'))
    expect(writes[0].at - liftedAt).toBeGreaterThanOrEqual(DIALOG_SETTLE_MS)
  })

  it('a lane never held is not delayed', async () => {
    const c = clock()
    const writes: Array<{ data: string; at: number }> = []
    const q = createSubmitQueue({ write: (_id, data) => { writes.push({ data, at: c.now() }) }, ...c })
    q.blocked('t1', false)
    void q.submit('t1', 'hello')
    await turns()
    expect(writes[0].at).toBe(0)
  })

  it('a slash command is refused during the settle period', async () => {
    const { q, see } = harness()
    see(APPROVAL)
    see({ status: 'active', phase: 'waiting' })
    expect(await q.submitTyped('t1', '/effort high')).toBe(false)
  })
})
