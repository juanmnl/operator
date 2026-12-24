// One lane whose transcript cannot be read must not stop the others' updates.
//
// 2026-12-17: the enfant-terrible coordinator dispatched to its suspended Code lane at 06:12:25Z and
// Operator woke it. That lane's transcript was 588 MB, longer than the longest string V8 can hold,
// and the tailer read the unread part as one string, so its read threw on every tick. The throw left
// `tick` before the update was sent: the coordinator's turn end at 06:12:33 never reached the window,
// it read `running` for eight and a half hours, and seven reports waited unannounced. A file that
// size is too big for a test; the throw is injected for that one lane instead.
//
// The coordinator's records are its real 06:12 turn (`__fixtures__/coordinator-turn-end-2026-12-17.jsonl`,
// text replaced): the prompt, two dispatches to suspended lanes each followed by Operator's note
// (`queue-operation` enqueue and `remove` absorbed mid-turn, then a `queued_command` attachment), a
// Bash call, `end_turn` and `turn_duration`.
import { describe, it, expect, afterAll, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSession } from '../../../src/shared/types'

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-stuck-tick-test-'))
process.env.HOME = SANDBOX
process.env.OPERATOR_DIR = join(SANDBOX, 'operator-home')
const { Transcript, Track, READ_BUDGET_BYTES, TICK_STUCK_MS } = await import('./transcript')
const { READ_CHUNK_BYTES } = await import('./line-chunks')

const COORD = '75ff90e0-0000-4000-8000-000000000001'
const WOKEN = '90342050-0000-4000-8000-000000000002'
const dir = join(SANDBOX, '.claude', 'projects', '-Users-dev-thing')
mkdirSync(dir, { recursive: true })
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))
afterEach(() => { vi.restoreAllMocks() })

const FIXTURE = readFileSync(new URL('./__fixtures__/coordinator-turn-end-2026-12-17.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean)
// Up to and including the second dispatch's `queued_command`: the turn is still running.
const MID_TURN = FIXTURE.findIndex((l) => l.includes('"2026-12-17T06:12:25.735Z"')) + 1

const rec = (session: string, o: Record<string, unknown>) => JSON.stringify({ sessionId: session, ...o }) + '\n'

function setUp() {
  const t = new Transcript()
  const updates: AgentSession[][] = []
  t.on('sessions', (s: AgentSession[]) => updates.push(s))
  const tick = () => t.tick({ isAlive: () => true, isActive: () => false })
  const lastSent = (terminalId: string) => updates.flat().filter((s) => s.terminalId === terminalId).pop()
  return { t, tick, updates, lastSent }
}

/** The woken lane's read throws, as the 588 MB one's did. */
function wokenLaneThrows() {
  const poll = Track.prototype.poll
  vi.spyOn(Track.prototype, 'poll').mockImplementation(function (this: InstanceType<typeof Track>) {
    if (this.terminalId === 't2') return Promise.reject(new RangeError('Cannot create a string longer than 0x1fffffe8 characters'))
    return poll.call(this)
  })
}

describe('a lane whose transcript cannot be read (2026-12-17)', () => {
  it('the coordinator\'s turn end still reaches the window', async () => {
    writeFileSync(join(dir, `${COORD}.jsonl`), FIXTURE.slice(0, MID_TURN).join('\n') + '\n')
    const { t, tick, lastSent } = setUp()
    t.register('t101', { claudeSessionId: COORD, cwd: '/Users/dev/thing', projectId: 'p1' })
    await tick()
    expect(lastSent('t101')?.phase).toBe('running')

    // Operator wakes the suspended lane the coordinator dispatched to.
    writeFileSync(join(dir, `${WOKEN}.jsonl`), rec(WOKEN, { type: 'user', timestamp: '2026-12-17T06:12:25.000Z', message: { role: 'user', content: 'x' } }))
    wokenLaneThrows()
    t.register('t2', { claudeSessionId: WOKEN, cwd: '/Users/dev/thing', projectId: 'p1' })
    await tick()

    appendFileSync(join(dir, `${COORD}.jsonl`), FIXTURE.slice(MID_TURN).join('\n') + '\n')
    await tick()
    expect(lastSent('t101')?.phase).toBe('waiting')
  })

  it('lanes registered after the failing one are updated too', async () => {
    const { t, tick, lastSent } = setUp()
    writeFileSync(join(dir, `${WOKEN}.jsonl`), rec(WOKEN, { type: 'user', timestamp: '2026-12-17T06:12:25.000Z', message: { role: 'user', content: 'x' } }))
    wokenLaneThrows()
    t.register('t2', { claudeSessionId: WOKEN, cwd: '/Users/dev/thing', projectId: 'p1' })
    writeFileSync(join(dir, `${COORD}.jsonl`), FIXTURE.join('\n') + '\n')
    t.register('t101', { claudeSessionId: COORD, cwd: '/Users/dev/thing', projectId: 'p1' })
    await tick()
    expect(lastSent('t101')?.phase).toBe('waiting')
    expect(lastSent('t2')).toBeUndefined()
  })

  it('the failing lane is read again once it can be', async () => {
    const { t, tick, lastSent } = setUp()
    writeFileSync(join(dir, `${WOKEN}.jsonl`), rec(WOKEN, { type: 'user', timestamp: '2026-12-17T06:12:25.000Z', message: { role: 'user', content: 'x' } }))
    wokenLaneThrows()
    t.register('t2', { claudeSessionId: WOKEN, cwd: '/Users/dev/thing', projectId: 'p1' })
    await tick()
    vi.restoreAllMocks()
    await tick()
    expect(lastSent('t2')?.id).toBe(WOKEN)
  })
})

describe('reading a long transcript in pieces', () => {
  const S = 'cccccccc-0000-4000-8000-000000000003'
  const prompt = (ts: string) => rec(S, { type: 'user', timestamp: ts, message: { role: 'user', content: 'do it' } })
  const end = (ts: string) =>
    rec(S, { type: 'assistant', timestamp: ts, message: { id: `m${ts}`, role: 'assistant', model: 'claude-x', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } })
    + rec(S, { type: 'system', subtype: 'turn_duration', timestamp: ts, durationMs: 1 })
  // A tool result as big as a pasted log: one line longer than a read chunk.
  const bigResult = (ts: string, bytes: number) => rec(S, {
    type: 'user', timestamp: ts,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_x', content: [{ type: 'text', text: 'x'.repeat(bytes) }] }] },
  })

  it('a line longer than a chunk is read whole, and the records after it are too', async () => {
    writeFileSync(join(dir, `${S}.jsonl`), prompt('2026-12-17T10:00:00.000Z') + bigResult('2026-12-17T10:00:01.000Z', READ_CHUNK_BYTES + 1024) + end('2026-12-17T10:00:02.000Z'))
    const { t, tick, lastSent } = setUp()
    t.register('t3', { claudeSessionId: S, cwd: '/Users/dev/thing', projectId: 'p1' })
    await tick()
    expect(lastSent('t3')?.phase).toBe('waiting')
    expect(lastSent('t3')?.lastActivityAt).toBe('2026-12-17T10:00:02.000Z')
  })

  it('a history longer than one poll\'s budget is sent once it is read to the end, never half-read', async () => {
    const piece = 6 * 1024 * 1024
    const lines: string[] = [prompt('2026-12-17T09:00:00.000Z')]
    // An open question early in the history, answered later: half-read, it would read `asking`.
    lines.push(rec(S, { type: 'assistant', timestamp: '2026-12-17T09:00:01.000Z', message: { id: 'mq', role: 'assistant', model: 'claude-x', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_q', name: 'AskUserQuestion', input: { questions: [{ question: 'Which one?' }] } }] } }))
    for (let i = 0; i * piece < READ_BUDGET_BYTES + piece; i++) lines.push(bigResult(`2026-12-17T09:01:${String(i).padStart(2, '0')}.000Z`, piece))
    lines.push(rec(S, { type: 'user', timestamp: '2026-12-17T09:30:00.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_q', content: 'B' }] } }))
    lines.push(end('2026-12-17T09:30:01.000Z'))
    writeFileSync(join(dir, `${S}.jsonl`), lines.join(''))
    const { t, tick, updates, lastSent } = setUp()
    t.register('t4', { claudeSessionId: S, cwd: '/Users/dev/thing', projectId: 'p1' })
    await tick()
    expect(lastSent('t4')).toBeUndefined()
    for (let i = 0; i < 5 && !lastSent('t4'); i++) await tick()
    expect(updates.flat().filter((s) => s.terminalId === 't4').map((s) => s.phase)).toEqual(['waiting'])
  })
})

// REVIEW #4208 L1: the guard against overlapping ticks had no watchdog. A tick that never settled
// (a hung read on a stalled mount, say) would have skipped every later tick with nothing logged.
describe('a tick that hangs (review #4208 L1)', () => {
  /** The woken lane's read never settles until `release` is called. `hung` resolves once a tick is
   *  waiting on that read: the lanes before it are read from disk first, which takes as long as the
   *  machine needs, so a fixed delay found the tick still on `t101` under load (review #4814). */
  function wokenLaneHangs() {
    const poll = Track.prototype.poll
    let release = () => {}
    let onHung = () => {}
    const hung = new Promise<void>((r) => { onHung = r })
    const calls: string[] = []
    vi.spyOn(Track.prototype, 'poll').mockImplementation(function (this: InstanceType<typeof Track>) {
      calls.push(this.terminalId)
      if (this.terminalId === 't2') return new Promise<void>((r) => { release = r; onHung() })
      return poll.call(this)
    })
    return { release: () => release(), hung, calls }
  }

  it('is logged with its lane after 30 s, and the next tick serves the other lanes without it', async () => {
    writeFileSync(join(dir, `${COORD}.jsonl`), FIXTURE.join('\n') + '\n')
    writeFileSync(join(dir, `${WOKEN}.jsonl`), rec(WOKEN, { type: 'user', timestamp: '2026-12-17T06:12:25.000Z', message: { role: 'user', content: 'x' } }))
    const { t, updates, lastSent } = setUp()
    const logs: string[] = []
    const opts = { isAlive: () => true, isActive: () => false, logPhase: (l: string) => { logs.push(l) } }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    t.register('t101', { claudeSessionId: COORD, cwd: '/Users/dev/thing', projectId: 'p1' })
    t.register('t2', { claudeSessionId: WOKEN, cwd: '/Users/dev/thing', projectId: 'p1' })
    const hang = wokenLaneHangs()

    const start = 1_000_000
    const stuck = t.nextTick(opts, start)
    expect(stuck).toBeDefined()
    await hang.hung
    // The coordinator was read, but the tick is stuck on t2 and has sent nothing.
    expect(updates).toEqual([])
    // Under 30 s, the guard holds as before: no second tick, nothing logged.
    expect(t.nextTick(opts, start + 10_000)).toBeUndefined()
    expect(logs).toEqual([])

    const next = t.nextTick(opts, start + TICK_STUCK_MS)
    expect(next).toBeDefined()
    expect(logs).toEqual(['tick running=30s lane=t2: the next tick starts and skips that lane'])
    await next
    expect(lastSent('t101')?.phase).toBe('waiting')
    // The hung lane was not read a second time alongside the hung read.
    expect(hang.calls.filter((id) => id === 't2')).toEqual(['t2'])
    // That tick finished: the guard is back to one tick at a time.
    const after = t.nextTick(opts, start + TICK_STUCK_MS + 1_000)
    expect(after).toBeDefined()
    await after
    expect(logs).toHaveLength(1)

    // The old tick settles at last. It sends nothing (later ticks have sent since); its lane goes
    // out with the next tick.
    const sent = updates.length
    hang.release()
    await stuck
    expect(updates.length).toBe(sent)
    expect(lastSent('t2')).toBeUndefined()
    vi.mocked(Track.prototype.poll).mockRestore()
    await t.nextTick(opts, start + TICK_STUCK_MS + 2_000)
    expect(lastSent('t2')?.phase).toBeDefined()
  })

  // REVIEW #4211 nit: the age was measured with `Date.now()`, which counts a Mac sleep.
  it('the wall clock jumping, as across a sleep, does not read as a hung tick', async () => {
    writeFileSync(join(dir, `${WOKEN}.jsonl`), rec(WOKEN, { type: 'user', timestamp: '2026-12-17T06:12:25.000Z', message: { role: 'user', content: 'x' } }))
    const { t } = setUp()
    const logs: string[] = []
    const opts = { isAlive: () => true, isActive: () => false, logPhase: (l: string) => { logs.push(l) } }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    t.register('t2', { claudeSessionId: WOKEN, cwd: '/Users/dev/thing', projectId: 'p1' })
    const hang = wokenLaneHangs()
    const wall = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(wall)
    const stuck = t.nextTick(opts)
    expect(stuck).toBeDefined()
    await hang.hung
    // Two hours of sleep: the wall clock moved, the monotonic one did not.
    vi.spyOn(Date, 'now').mockReturnValue(wall + 7_200_000)
    expect(t.nextTick(opts)).toBeUndefined()
    expect(logs).toEqual([])
    hang.release()
    await stuck
  })

  // REVIEW #4211 L-b: the tick that was left behind ended the lane and was the only one to send it.
  it('a lane that ends inside the tick that was left behind is sent as ended once', async () => {
    writeFileSync(join(dir, `${WOKEN}.jsonl`), rec(WOKEN, { type: 'user', timestamp: '2026-12-17T06:12:25.000Z', message: { role: 'user', content: 'x' } }))
    const { t, updates, lastSent } = setUp()
    let alive = true
    const opts = { isAlive: () => alive, isActive: () => false, logPhase: () => {} }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    t.register('t2', { claudeSessionId: WOKEN, cwd: '/Users/dev/thing', projectId: 'p1' })
    const start = 2_000_000
    await t.nextTick(opts, start)
    expect(lastSent('t2')?.status).toBe('active')

    // The lane's process exits while a tick hangs on its read.
    alive = false
    const hang = wokenLaneHangs()
    const stuck = t.nextTick(opts, start + 1_000)
    expect(stuck).toBeDefined()
    await hang.hung
    await t.nextTick(opts, start + 1_000 + TICK_STUCK_MS)
    hang.release()
    await stuck
    vi.mocked(Track.prototype.poll).mockRestore()
    expect(t.sessions()[0].status).toBe('ended')

    await t.nextTick(opts, start + 2_000 + TICK_STUCK_MS)
    expect(lastSent('t2')?.status).toBe('ended')
    const sent = updates.flat().filter((s) => s.terminalId === 't2').length
    await t.nextTick(opts, start + 3_000 + TICK_STUCK_MS)
    expect(updates.flat().filter((s) => s.terminalId === 't2').length).toBe(sent)
  })

  // REVIEW #4215 N3: building that session ran outside the per-lane try, so a throw there lost every
  // other lane's update in the tick.
  it('a throw while sending that ended lane costs only that lane', async () => {
    writeFileSync(join(dir, `${COORD}.jsonl`), FIXTURE.join('\n') + '\n')
    const { t, tick, lastSent } = setUp()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    t.register('t2', { claudeSessionId: WOKEN, cwd: '/Users/dev/thing', projectId: 'p1' })
    await t.tick({ isAlive: () => false, isActive: () => false })
    t.register('t101', { claudeSessionId: COORD, cwd: '/Users/dev/thing', projectId: 'p1' })
    // Ended, and dirty again as a left-behind tick leaves it.
    const ended = (t as unknown as { tracks: Map<string, InstanceType<typeof Track>> }).tracks.get('t2')!
    ended.dirty = true
    const toSession = Track.prototype.toSession
    vi.spyOn(Track.prototype, 'toSession').mockImplementation(function (this: InstanceType<typeof Track>, phase: string) {
      if (this.terminalId === 't2') throw new Error('bad session')
      return toSession.call(this, phase)
    })
    await expect(tick()).resolves.toBeUndefined()
    expect(lastSent('t101')?.phase).toBe('waiting')
  })
})
