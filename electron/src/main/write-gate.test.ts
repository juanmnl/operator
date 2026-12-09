// THE CHECK IN MAIN AT WRITE TIME (review M1, 2026-12-07): Operator's writes are refused while the
// lane's session descriptor says `waiting`, or cannot be read; the person's keys are not checked.
import { describe, it, expect, afterAll, beforeEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readLaneDescriptorSync, gateVerdict, createSubmitWriter, descriptorExpected, type GateLane } from './write-gate'
import { Transcript } from './transcript'
import { LaneHolds } from './lane-holds'
import type { BusSession } from './session-bus'

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-gate-'))
const DIR = join(SANDBOX, 'sessions')
mkdirSync(DIR, { recursive: true })
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))
beforeEach(() => { for (const f of readdirSync(DIR)) unlinkSync(join(DIR, f)) })

const SID = '479123b8-bbb4-4813-968f-a88c30876d67'
const NEXT = '5e0c1d2a-0000-4000-8000-000000000001'
const SPAWNED = 1_800_000_000_000
const alive = (pid: number) => pid !== 4

/** Write a descriptor file the way Claude Code does: `<pid>.json`. */
function put(pid: number, o: Record<string, unknown> = {}) {
  writeFileSync(join(DIR, `${pid}.json`), JSON.stringify({
    pid, sessionId: SID, messagingSocketPath: `/tmp/cc-socks/${pid}.sock`, startedAt: SPAWNED + 2000, status: 'idle', ...o,
  }))
}
const lane = (o: Partial<GateLane> = {}): GateLane => ({ sessionIds: [SID], spawnedAtMs: SPAWNED, descriptorSeen: true, ...o })
const read = (l: GateLane) => readLaneDescriptorSync(l, DIR, alive)

describe('readLaneDescriptorSync', () => {
  it('finds the lane by session id, with or without the pid hint', () => {
    put(11, { status: 'waiting', waitingFor: 'permission prompt' })
    expect(read(lane()).bus?.status).toBe('waiting')
    expect(read(lane({ pidHint: 11 })).bus?.pid).toBe(11)
  })

  it('a stale pid hint falls back to the folder', () => {
    put(12)
    expect(read(lane({ pidHint: 99 })).bus?.pid).toBe(12)
  })

  it('ignores a dead process and one that started well before the pty', () => {
    put(4, { status: 'waiting' }) // `alive` says pid 4 is gone
    put(13, { status: 'waiting', startedAt: SPAWNED - 10 * 60_000 })
    expect(read(lane()).bus).toBeUndefined()
  })

  it('prefers the id the tailer follows (continuedIn) over the launch id', () => {
    put(14, { status: 'idle' })
    put(15, { sessionId: NEXT, status: 'waiting', waitingFor: 'permission prompt' })
    expect(read(lane({ sessionIds: [NEXT, SID] })).bus?.pid).toBe(15)
  })

  it('a missing folder is "no descriptor", an unreadable one an error', () => {
    expect(readLaneDescriptorSync(lane(), join(SANDBOX, 'nope'), alive)).toEqual({})
    const file = join(SANDBOX, 'a-file')
    writeFileSync(file, '')
    expect(readLaneDescriptorSync(lane(), file, alive).error).toBe(true)
  })
})

// IDENTITY BY PROCESS (review F1; dev/results/in-lane-clear-probe-2026-12-08.md). `/clear`, `/resume`,
// `/branch` and plan "clear context" give the same pid a new session id; `/fork` and `/background`
// start another process that may share the name, the cwd and a `forkedFrom` link.
describe('readLaneDescriptorSync: the lane is its process', () => {
  const PTY = 21
  const OTHER = '6f0c1d2a-0000-4000-8000-000000000002'

  it('takes the pty\'s own descriptor whatever session id it carries (after /clear)', () => {
    put(PTY, { sessionId: OTHER, kind: 'interactive', status: 'waiting', waitingFor: 'permission prompt' })
    const r = read(lane({ ptyPid: PTY }))
    expect(r.bus?.sessionId).toBe(OTHER)
    expect(r.pin).toBeUndefined()
  })

  it('not when it started before the pty', () => {
    put(PTY, { sessionId: OTHER, startedAt: SPAWNED - 5000 })
    expect(read(lane({ ptyPid: PTY })).bus).toBeUndefined()
  })

  // Review D2: a `kind` a later CLI adds must not lose every lane. Only `bg` is refused, and only in
  // the match by id: the pty's own process is the lane whatever it says.
  it('takes a kind it does not know, on the pty\'s own pid and in the match by id', () => {
    put(PTY, { sessionId: OTHER, kind: 'remote-something' })
    expect(read(lane({ ptyPid: PTY })).bus?.pid).toBe(PTY)
    unlinkSync(join(DIR, `${PTY}.json`))
    put(35, { kind: 'remote-something' })
    expect(read(lane()).bus?.pid).toBe(35)
    expect(read(lane({ ptyPid: PTY, pinned: { pid: 35, startedAt: SPAWNED + 2000 } })).bus?.pid).toBe(35)
  })

  it('never another process linked by forkedFrom, name, cwd or session_id', () => {
    put(31, { sessionId: OTHER, kind: 'interactive', forkedFrom: SID, name: 'operator-a20b--code', cwd: '/w', session_id: SID })
    expect(read(lane({ ptyPid: PTY })).bus).toBeUndefined()
    expect(read(lane()).bus).toBeUndefined()
  })

  it('never a background session on the lane\'s own id', () => {
    put(32, { kind: 'bg' })
    expect(read(lane({ ptyPid: PTY })).bus).toBeUndefined()
  })

  it('a match by id on another pid is pinned: that pid and start time only, from then on', () => {
    put(33, { startedAt: SPAWNED + 3000 })
    const first = read(lane({ ptyPid: PTY }))
    expect(first.bus?.pid).toBe(33)
    expect(first.pin).toEqual({ pid: 33, startedAt: SPAWNED + 3000 })
    // The pinned process runs /clear: a new id, same pid and start time.
    put(33, { sessionId: OTHER, startedAt: SPAWNED + 3000 })
    expect(read(lane({ ptyPid: PTY, pinned: first.pin })).bus?.sessionId).toBe(OTHER)
    // While the pinned process lives, another process on the lane's id is not the lane.
    put(34, {})
    expect(read(lane({ ptyPid: PTY, pinned: first.pin })).bus?.pid).toBe(33)
  })

  // Review D4: a pin is dropped once its process is gone, and the rules run again.
  it('a pinned process that died, or whose pid was reused, is unpinned and the lane found again', () => {
    const pinned = { pid: 4, startedAt: SPAWNED + 3000 } // `alive` says pid 4 is gone
    put(PTY, { sessionId: OTHER })
    expect(read(lane({ ptyPid: PTY, pinned }))).toMatchObject({ bus: { pid: PTY }, unpin: true })
    unlinkSync(join(DIR, `${PTY}.json`))
    put(36, { startedAt: SPAWNED + 9000 }) // pid 36 reused: another start time than the pin
    put(37, { startedAt: SPAWNED + 4000 })
    const r = read(lane({ ptyPid: PTY, pinned: { pid: 36, startedAt: SPAWNED + 3000 } }))
    expect(r.unpin).toBe(true)
    expect(r.bus?.pid).toBe(36)
    expect(r.pin).toEqual({ pid: 36, startedAt: SPAWNED + 9000 })
  })

  it('a pinned process that lives but has no descriptor right now stays pinned', () => {
    const r = read(lane({ ptyPid: PTY, pinned: { pid: 38, startedAt: SPAWNED + 3000 } }))
    expect(r).toEqual({})
  })

  it('the writer tells the tailer to drop the pin', () => {
    const tr = new Transcript()
    tr.register('t9', { claudeSessionId: SID, cwd: '/w', projectId: 'p' })
    tr.noteGateRead('t9', { pid: 40, sessionId: SID, socketPath: '/s', status: 'idle' }, { pid: 40, startedAt: 1 })
    expect(tr.gateLane('t9')?.pinned).toEqual({ pid: 40, startedAt: 1 })
    const w = createSubmitWriter({
      isAlive: () => true, write: () => {}, gateLane: (id) => tr.gateLane(id),
      noteGateRead: (id, b, pin, unpin) => tr.noteGateRead(id, b, pin, unpin),
      read: () => ({ unpin: true }), log: () => {},
    })
    w('t9', 'a\r')
    expect(tr.gateLane('t9')?.pinned).toBeUndefined()
  })

  it('no pin when the match by id is the pty\'s own process', () => {
    put(PTY, {})
    expect(read(lane({ ptyPid: PTY })).pin).toBeUndefined()
  })
})

describe('gateVerdict', () => {
  const bus = (status: string, waitingFor?: string): BusSession => ({ pid: 1, sessionId: SID, socketPath: '/s', status, waitingFor })

  it('refuses every kind of `waiting`, known value or not', () => {
    for (const w of ['permission prompt', 'input needed', 'dialog open', 'sandbox request', 'worker request', 'permission_prompt', undefined]) {
      expect(gateVerdict(lane(), { bus: bus('waiting', w) })).toMatchObject({ ok: false, reason: 'waiting' })
    }
  })

  it('lets idle, busy and shell through', () => {
    for (const s of ['idle', 'busy', 'shell']) expect(gateVerdict(lane(), { bus: bus(s) }).ok).toBe(true)
  })

  it('holds a status it does not know', () => {
    expect(gateVerdict(lane(), { bus: bus('reviewing') })).toMatchObject({ ok: false, reason: 'unknown-status' })
  })

  it('holds a lane whose descriptor it saw before and cannot find now', () => {
    expect(gateVerdict(lane({ descriptorSeen: true }), {})).toMatchObject({ ok: false, reason: 'no-descriptor' })
  })

  it('holds a lane that never had a descriptor: a startup dialog is drawn before one is written (review 2 N1)', () => {
    expect(gateVerdict(lane({ descriptorSeen: false }), {})).toMatchObject({ ok: false, reason: 'not-started' })
    expect(gateVerdict(lane({ descriptorSeen: false, descriptorExpected: true }), {})).toMatchObject({ ok: false, reason: 'not-started' })
    // No age limit: a dialog nobody has answered can stay open for hours.
    expect(gateVerdict(lane({ descriptorSeen: false, spawnedAtMs: SPAWNED }), {}, SPAWNED + 6 * 3600_000)).toMatchObject({ ok: false, reason: 'not-started' })
  })

  it('lets through a lane known not to write one (an older CLI), and an untracked terminal', () => {
    expect(gateVerdict(lane({ descriptorSeen: false, descriptorExpected: false }), {}).ok).toBe(true)
    expect(gateVerdict(null, {}).ok).toBe(true)
  })

  it('expects a descriptor from 2.1.337 on and from an unknown version; not from an older CLI or an unknown folder', () => {
    expect(descriptorExpected('2.1.337')).toBe(true)
    expect(descriptorExpected('2.1.340')).toBe(true)
    expect(descriptorExpected('2.2.0')).toBe(true)
    expect(descriptorExpected('3.0')).toBe(true)
    expect(descriptorExpected('2.1.336')).toBe(false)
    expect(descriptorExpected('2.0.99')).toBe(false)
    expect(descriptorExpected('2.1.336 (Claude Code)')).toBe(false)
    expect(descriptorExpected(null)).toBe(true)
    expect(descriptorExpected(undefined)).toBe(true)
    expect(descriptorExpected('nightly')).toBe(true)
    expect(descriptorExpected('2.1.340', null)).toBe(false)
    expect(descriptorExpected('2.1.340', '/x/sessions')).toBe(true)
  })

  it('reads the lane\'s own descriptor folder when its project sets CLAUDE_CONFIG_DIR', () => {
    const other = join(SANDBOX, 'other-config', 'sessions')
    mkdirSync(other, { recursive: true })
    writeFileSync(join(other, '7.json'), JSON.stringify({ pid: 7, sessionId: SID, messagingSocketPath: '/s', startedAt: SPAWNED + 2000, status: 'idle' }))
    expect(readLaneDescriptorSync(lane({ sessionsDir: other }), undefined, () => true).bus?.pid).toBe(7)
    expect(readLaneDescriptorSync(lane(), DIR, () => true).bus).toBeUndefined()
  })

  it('holds when the folder cannot be read', () => {
    expect(gateVerdict(lane(), { error: true })).toMatchObject({ ok: false, reason: 'read-failed' })
  })
})

describe('createSubmitWriter', () => {
  function writer(state: { bus?: BusSession; error?: true }, gl: GateLane | null = lane(), live = true) {
    const writes: string[] = []
    const logs: string[] = []
    const noted: Array<BusSession | undefined> = []
    const settled: string[] = []
    const order: string[] = []
    const w = createSubmitWriter({
      isAlive: () => live,
      write: (_id, data) => { writes.push(data); order.push(`write ${data}`) },
      gateLane: () => gl,
      noteGateRead: (_id, b) => { noted.push(b) },
      settle: (key) => { settled.push(key); order.push(`settle ${key}`) },
      read: () => state,
      log: (l) => logs.push(l),
    })
    return { w, writes, logs, noted, state, settled, order }
  }
  const bus = (status: string, waitingFor?: string): BusSession => ({ pid: 7, sessionId: SID, socketPath: '/s', status, waitingFor })

  it('writes when the lane is free, and remembers where the descriptor was', () => {
    const { w, writes, noted } = writer({ bus: bus('idle') })
    expect(w('t1', 'hello\r')).toBe('written')
    expect(writes).toEqual(['hello\r'])
    expect(noted[0]?.pid).toBe(7)
  })

  it('refuses at a permission prompt and writes nothing', () => {
    const { w, writes } = writer({ bus: bus('waiting', 'permission prompt') })
    expect(w('t1', 'hello\r')).toEqual({ held: 'waiting' })
    expect(w('t1', '\r')).toEqual({ held: 'waiting' })
    expect(writes).toEqual([])
  })

  it('a dead pty is `gone`, not held: nothing to wait for', () => {
    const { w, writes } = writer({ bus: bus('waiting', 'permission prompt') }, lane(), false)
    expect(w('t1', 'x')).toBe('gone')
    expect(writes).toEqual([])
  })

  it('settles the ledger entry the write carries, right after writing it (review 2 N4)', () => {
    const { w, settled, order } = writer({ bus: bus('idle') })
    expect(w('t1', 'hello\r', 'abc-t1-1')).toBe('written')
    expect(settled).toEqual(['abc-t1-1'])
    expect(order).toEqual(['write hello\r', 'settle abc-t1-1'])
    // A write with no entry (images, a draft, a clear) settles nothing.
    w('t1', 'x')
    expect(settled).toEqual(['abc-t1-1'])
  })

  it('says why it held, so the pane can say it (review F1)', () => {
    expect(writer({}).w('t1', 'a\r')).toEqual({ held: 'no-descriptor' })
    expect(writer({ error: true }).w('t1', 'a\r')).toEqual({ held: 'read-failed' })
    expect(writer({}, lane({ descriptorSeen: false })).w('t1', 'a\r')).toEqual({ held: 'not-started' })
    expect(writer({ bus: bus('compacting-ish') }).w('t1', 'a\r')).toEqual({ held: 'unknown-status' })
  })

  it('settles nothing when it writes nothing: held or gone', () => {
    const held = writer({ bus: bus('waiting', 'permission prompt') })
    expect(held.w('t1', 'hello\r', 'k1')).toEqual({ held: 'waiting' })
    expect(held.settled).toEqual([])
    const gone = writer({ bus: bus('idle') }, lane(), false)
    expect(gone.w('t1', 'hello\r', 'k2')).toBe('gone')
    expect(gone.settled).toEqual([])
  })

  it('a renderer that dies after the write leaves nothing owed for the next one to type again', () => {
    const holds = new LaneHolds()
    holds.apply({ kind: 'owe', entry: { key: 'k1', terminalId: 't1', text: 'the task', at: 1 } })
    holds.apply({ kind: 'owe', entry: { key: 'k2', terminalId: 't1', text: 'not typed yet', at: 2 } })
    const w = createSubmitWriter({
      isAlive: () => true,
      write: () => {},
      gateLane: () => lane(),
      noteGateRead: () => {},
      settle: (key) => holds.apply({ kind: 'settle', key }),
      read: () => ({ bus: bus('idle') }),
      log: () => {},
    })
    w('t1', 'the task\r', 'k1')
    // No renderer settle arrives. The next renderer takes only what was never written.
    expect(holds.take().owed.map((o) => o.key)).toEqual(['k2'])
  })

  it('logs a refusal once per lane and reason, again after a write went through', () => {
    const s: { bus?: BusSession } = { bus: bus('waiting', 'permission prompt') }
    const { w, logs } = writer(s)
    w('t1', 'a'); w('t1', 'a'); w('t1', 'a')
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('waiting')
    s.bus = bus('idle')
    w('t1', 'a')
    s.bus = bus('waiting', 'dialog open')
    w('t1', 'a')
    expect(logs).toHaveLength(2)
  })
})

describe('Transcript.gateLane', () => {
  it('is null for an untracked terminal and names the launch id for a tracked one', () => {
    const tr = new Transcript()
    expect(tr.gateLane('t9')).toBeNull()
    tr.register('t1', { claudeSessionId: SID, cwd: '/tmp/x', permissionMode: null, projectId: 'p' })
    const gl = tr.gateLane('t1')!
    expect(gl.sessionIds).toEqual([SID])
    expect(gl.descriptorSeen).toBe(false)
    tr.noteGateRead('t1', { pid: 31, sessionId: SID, socketPath: '/s', status: 'idle' })
    expect(tr.gateLane('t1')).toMatchObject({ pidHint: 31, descriptorSeen: true })
  })
})

describe('the IPC seam', () => {
  it('Operator\'s writes and the person\'s keys are separate methods, and only the gated one is checked', async () => {
    const { SPEC } = await import('../shared/operator-api')
    expect(SPEC.terminalSubmitWrite).toMatchObject({ delivery: 'invoke', impl: 'native' })
    expect(SPEC.terminalWrite).toMatchObject({ delivery: 'send', impl: 'native' })
    const { readFileSync } = await import('node:fs')
    const ipc = readFileSync(join(__dirname, 'ipc.ts'), 'utf8')
    expect(ipc).toMatch(/terminalSubmitWrite: async \(id, data, ledgerKey\) => submitWrite\(String\(id\), String\(data\), typeof ledgerKey === 'string' \? ledgerKey : undefined\)/)
    expect(ipc).toMatch(/createSubmitWriter\(\{[\s\S]{0,600}settle: \(key\) => laneHolds\.apply\(\{ kind: 'settle', key \}\)/)
    expect(ipc).toMatch(/terminalWrite: \(id, data\) => d\.terminals\.write\(id, data\)/)
  })
})

describe('two prompts in one turn: waiting → busy → waiting (review H2)', () => {
  const bus = (status: string, waitingFor?: string): BusSession => ({ pid: 7, sessionId: SID, socketPath: '/s', status, waitingFor })

  it('a busy read within the settle period after waiting is refused', () => {
    expect(gateVerdict(lane({ lastWaitingAt: 10_000 }), { bus: bus('busy') }, 10_080)).toMatchObject({ ok: false, reason: 'settling' })
    expect(gateVerdict(lane({ lastWaitingAt: 10_000 }), { bus: bus('busy') }, 10_000 + 1499)).toMatchObject({ ok: false })
    expect(gateVerdict(lane({ lastWaitingAt: 10_000 }), { bus: bus('busy') }, 10_000 + 1500).ok).toBe(true)
  })

  it('the writer remembers a `waiting` it read itself, through the tailer, and holds the gap after it', () => {
    const tr = new Transcript()
    tr.register('t1', { claudeSessionId: SID, cwd: '/tmp/x', permissionMode: null, projectId: 'p' })
    const state: { bus?: BusSession } = { bus: bus('waiting', 'permission prompt') }
    const writes: string[] = []
    let t = 50_000
    const realNow = Date.now
    Date.now = () => t
    try {
      const w = createSubmitWriter({
        isAlive: () => true,
        write: (_id, d) => { writes.push(d) },
        gateLane: (id) => tr.gateLane(id),
        noteGateRead: (id, b) => tr.noteGateRead(id, b),
        read: () => state,
        log: () => {},
        now: () => t,
      })
      expect(w('t1', 'a\r')).toEqual({ held: 'waiting' }) // prompt 1 open
      t += 3000
      state.bus = bus('busy') // prompt 1 approved; prompt 2 opens 80 ms later
      expect(w('t1', 'a\r')).toBe('written') // 3 s since the last `waiting` read: nothing says otherwise
      writes.length = 0
      state.bus = bus('waiting', 'permission prompt')
      t += 250
      expect(w('t1', 'a\r')).toEqual({ held: 'waiting' }) // prompt 2
      t += 80
      state.bus = bus('busy') // the gap between prompt 2 and prompt 3
      expect(w('t1', 'a\r')).toEqual({ held: 'settling' })
      t += 250
      state.bus = bus('waiting', 'permission prompt') // prompt 3
      expect(w('t1', 'a\r')).toEqual({ held: 'waiting' })
      expect(writes).toEqual([])
      t += 1600
      state.bus = bus('idle')
      expect(w('t1', 'a\r')).toBe('written')
    } finally {
      Date.now = realNow
    }
  })
})
