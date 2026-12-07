// The `approval` phase and the dialog-open mark, from Claude Code's session descriptor.
//
// The transcript cannot say a permission prompt is open: the assistant `tool_use` is written and
// nothing else until the tool's result (dev/results/approval-hook-and-limit-check-2026-12-07.md,
// "Transcript"). The descriptor's `status: "waiting"` + `waitingFor` can. These drive the tailer
// with a fake descriptor map in place of `readBusSessions`.
import { describe, it, expect, vi, afterAll } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-approval-test-'))
process.env.HOME = SANDBOX
process.env.OPERATOR_DIR = join(SANDBOX, 'operator-home')
const { Transcript } = await import('./transcript')
const { isBusy } = await import('./quit')
const { aggregateState } = await import('./tray-anim')
type BusSession = import('./session-bus').BusSession

const SESSION = 'aaaaaaaa-bbbb-cccc-dddd-abababababab'
const NEXT = 'aaaaaaaa-bbbb-cccc-dddd-cdcdcdcdcdcd'
const dir = join(SANDBOX, '.claude', 'projects', '-Users-dev-thing')
const file = join(dir, `${SESSION}.jsonl`)
mkdirSync(dir, { recursive: true })
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))

const rec = (o: Record<string, unknown>) => JSON.stringify({ sessionId: SESSION, ...o }) + '\n'
const prompt = (text: string, ts: string) => rec({ type: 'user', timestamp: ts, message: { role: 'user', content: text } })
const toolUse = (id: string, name: string, ts: string) => rec({
  type: 'assistant', timestamp: ts,
  message: { id: `msg_${id}`, role: 'assistant', model: 'claude-x', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input: { command: 'rm -rf build' } }] },
})
const toolResult = (id: string, ts: string) => rec({
  type: 'user', timestamp: ts,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
})
const answer = (ts: string) => rec({
  type: 'assistant', timestamp: ts,
  message: { id: `msg_${ts}`, role: 'assistant', model: 'claude-x', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] },
})
const turnEnd = (ts: string) => rec({ type: 'system', subtype: 'turn_duration', timestamp: ts, durationMs: 1000 })

const OPEN_BASH = prompt('clean the build', '2026-12-07T10:00:00.000Z') + toolUse('toolu_1', 'Bash', '2026-12-07T10:00:05.000Z')
const ENDED_TURN = prompt('do the thing', '2026-12-07T10:00:00.000Z') + answer('2026-12-07T10:00:10.000Z') + turnEnd('2026-12-07T10:00:10.500Z')

const descriptor = (o: Partial<BusSession>): BusSession => ({
  pid: process.pid, sessionId: SESSION, socketPath: '/tmp/x.sock', status: 'busy', startedAt: Date.now(), ...o,
})

async function tailer(lines: string) {
  writeFileSync(file, lines)
  const t = new Transcript()
  t.register('t0', { claudeSessionId: SESSION, cwd: '/Users/dev/thing', projectId: 'p1' })
  let bus = new Map<string, BusSession>()
  let failing = false
  const emitted: unknown[][] = []
  t.on('sessions', (s: unknown[]) => emitted.push(s))
  const tick = (isActive = false) => t.tick({
    isAlive: () => true,
    isActive: () => isActive,
    busSessions: async () => { if (failing) throw new Error('EACCES'); return bus },
  })
  const setBus = (...ds: BusSession[]) => { bus = new Map(ds.map((d) => [d.sessionId, d])) }
  await tick()
  return { t, tick, setBus, fail: (on: boolean) => { failing = on }, emitted, session: () => t.sessions()[0] }
}

describe('approval — from the descriptor', () => {
  it('a permission prompt reads `approval`, not `running`, with the tool named', async () => {
    const { tick, setBus, session } = await tailer(OPEN_BASH)
    expect(session().phase).toBe('running')
    setBus(descriptor({ status: 'waiting', waitingFor: 'permission prompt' }))
    await tick()
    expect(session().phase).toBe('approval')
    expect(session().approvalTool).toBe('Bash')
  })

  it('wins over pty activity: the prompt redraws while it is open', async () => {
    const { tick, setBus, session } = await tailer(OPEN_BASH)
    setBus(descriptor({ status: 'waiting', waitingFor: 'permission prompt' }))
    await tick(true)
    expect(session().phase).toBe('approval')
  })

  it('sandbox and worker requests read `approval` too', async () => {
    for (const w of ['sandbox request', 'worker request']) {
      const { tick, setBus, session } = await tailer(OPEN_BASH)
      setBus(descriptor({ status: 'waiting', waitingFor: w }))
      await tick()
      expect(session().phase).toBe('approval')
    }
  })

  it('clears on the next tick once the descriptor leaves `waiting` (approved: `busy`)', async () => {
    const { tick, setBus, session } = await tailer(OPEN_BASH)
    setBus(descriptor({ status: 'waiting', waitingFor: 'permission prompt' }))
    await tick()
    setBus(descriptor({ status: 'busy' }))
    await tick(true)
    expect(session().phase).toBe('running')
    expect(session().approvalTool).toBeUndefined()
  })

  it('clears when the tool result lands and the turn ends, whatever the descriptor did', async () => {
    const { tick, setBus, session } = await tailer(OPEN_BASH)
    setBus(descriptor({ status: 'waiting', waitingFor: 'permission prompt' }))
    await tick()
    setBus(descriptor({ status: 'idle' }))
    appendFileSync(file, toolResult('toolu_1', '2026-12-07T10:00:09.000Z') + answer('2026-12-07T10:00:10.000Z') + turnEnd('2026-12-07T10:00:10.500Z'))
    await tick()
    expect(session().phase).toBe('waiting')
  })

  it('emits an update when the phase changes, so the renderer hears it', async () => {
    const { tick, setBus, emitted } = await tailer(OPEN_BASH)
    emitted.length = 0
    setBus(descriptor({ status: 'waiting', waitingFor: 'permission prompt' }))
    await tick()
    expect(emitted.length).toBe(1)
    expect((emitted[0][0] as { phase: string }).phase).toBe('approval')
    await tick()
    expect(emitted.length).toBe(1)
  })

  it('names no tool when two different tools are open', async () => {
    const { tick, setBus, session } = await tailer(OPEN_BASH + toolUse('toolu_2', 'Write', '2026-12-07T10:00:06.000Z'))
    setBus(descriptor({ status: 'waiting', waitingFor: 'permission prompt' }))
    await tick()
    expect(session().phase).toBe('approval')
    expect(session().approvalTool).toBeUndefined()
  })

  it('follows a moved session: matches on `continuedIn` first, the launch id when only it has a descriptor (review M2)', async () => {
    const { t, tick, setBus, session } = await tailer(OPEN_BASH)
    const track = (t as unknown as { tracks: Map<string, { continuedIn: string | null }> }).tracks.get('t0')!
    track.continuedIn = NEXT
    // Only the launch id is on the bus: still this lane's process, so its prompt is read.
    setBus(descriptor({ sessionId: SESSION, status: 'waiting', waitingFor: 'permission prompt' }))
    await tick()
    expect(session().phase).toBe('approval')
    // Both: the id the tailer follows wins.
    setBus(descriptor({ sessionId: SESSION, status: 'waiting', waitingFor: 'permission prompt' }), descriptor({ sessionId: NEXT, status: 'busy' }))
    await tick()
    expect(session().phase).not.toBe('approval')
    setBus(descriptor({ sessionId: NEXT, status: 'waiting', waitingFor: 'permission prompt' }))
    await tick()
    expect(session().phase).toBe('approval')
  })

  it('holds a `waiting` with no `waitingFor`, or one it does not know, as a dialog (review M2)', async () => {
    const { tick, setBus, session } = await tailer(ENDED_TURN)
    setBus(descriptor({ status: 'waiting', waitingFor: 'permission_prompt' }))
    await tick()
    expect(session().dialogOpen).toBe(true)
    setBus(descriptor({ status: 'waiting' }))
    await tick()
    expect(session().dialogOpen).toBe(true)
    setBus(descriptor({ status: 'idle' }))
    await tick()
    expect(session().dialogOpen).toBeFalsy()
  })

  it('logs once per lane: an unknown `waitingFor`, and a live lane with no descriptor past the grace period (review M2)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { t, tick, setBus } = await tailer(ENDED_TURN)
      setBus(descriptor({ status: 'waiting', waitingFor: 'something new' }))
      await tick(); await tick(); await tick()
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('"something new"'))).toHaveLength(1)
      // No descriptor: nothing during the grace period, then one line however many ticks follow.
      setBus()
      await tick()
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('has no session descriptor'))).toHaveLength(0)
      const track = (t as unknown as { tracks: Map<string, { spawnedAtMs: number }> }).tracks.get('t0')!
      ;(track as { spawnedAtMs: number }).spawnedAtMs = Date.now() - 60_000
      await tick(); await tick(); await tick()
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('has no session descriptor'))).toHaveLength(1)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('input needed — read as `asking`', () => {
  it('maps to `asking` even with no AskUserQuestion in the transcript', async () => {
    const { tick, setBus, session } = await tailer(OPEN_BASH)
    setBus(descriptor({ status: 'waiting', waitingFor: 'input needed' }))
    await tick(true)
    expect(session().phase).toBe('asking')
  })
})

describe('dialog open — the phase is kept, the lane is marked', () => {
  it('keeps `waiting` and sets `dialogOpen`', async () => {
    const { tick, setBus, session } = await tailer(ENDED_TURN)
    expect(session().phase).toBe('waiting')
    setBus(descriptor({ status: 'waiting', waitingFor: 'dialog open' }))
    await tick()
    expect(session().phase).toBe('waiting')
    expect(session().dialogOpen).toBe(true)
  })

  it('clears the mark when the dialog closes', async () => {
    const { tick, setBus, session } = await tailer(ENDED_TURN)
    setBus(descriptor({ status: 'waiting', waitingFor: 'dialog open' }))
    await tick()
    setBus(descriptor({ status: 'idle' }))
    await tick()
    expect(session().dialogOpen).toBeUndefined()
  })
})

describe('no usable descriptor — today’s behaviour', () => {
  it('no descriptor for this lane', async () => {
    const { tick, setBus, session } = await tailer(OPEN_BASH)
    setBus(descriptor({ sessionId: 'someone-else', status: 'waiting', waitingFor: 'permission prompt' }))
    await tick()
    expect(session().phase).toBe('running')
    expect(session().dialogOpen).toBeUndefined()
  })

  it('an unknown `waitingFor` value', async () => {
    const { tick, setBus, session } = await tailer(OPEN_BASH)
    setBus(descriptor({ status: 'waiting', waitingFor: 'telepathy' }))
    await tick()
    expect(session().phase).toBe('running')
  })

  it('a stale descriptor: an earlier process on the same session', async () => {
    const { tick, setBus, session } = await tailer(OPEN_BASH)
    setBus(descriptor({ status: 'waiting', waitingFor: 'permission prompt', startedAt: Date.now() - 10 * 60_000 }))
    await tick()
    expect(session().phase).toBe('running')
  })

  it('a failing read', async () => {
    const { tick, setBus, fail, session } = await tailer(OPEN_BASH)
    setBus(descriptor({ status: 'waiting', waitingFor: 'permission prompt' }))
    fail(true)
    await tick()
    expect(session().phase).toBe('running')
  })

  it('no reader at all (the option absent)', async () => {
    writeFileSync(file, OPEN_BASH)
    const t = new Transcript()
    t.register('t0', { claudeSessionId: SESSION, cwd: '/Users/dev/thing', projectId: 'p1' })
    await t.tick({ isAlive: () => true, isActive: () => false })
    expect(t.sessions()[0].phase).toBe('running')
  })

  it('an ended lane never reads `approval`', async () => {
    writeFileSync(file, OPEN_BASH)
    const t = new Transcript()
    t.register('t0', { claudeSessionId: SESSION, cwd: '/Users/dev/thing', projectId: 'p1' })
    const bus = new Map([[SESSION, descriptor({ status: 'waiting', waitingFor: 'permission prompt' })]])
    await t.tick({ isAlive: () => false, isActive: () => false, busSessions: async () => bus })
    expect(t.sessions()[0].phase).not.toBe('approval')
    expect(t.sessions()[0].dialogOpen).toBeUndefined()
  })
})

describe('main-process consumers', () => {
  it('the quit guard counts an approval lane as one needing the user', () => {
    expect(isBusy('approval')).toBe(true)
  })

  it('the tray flashes for it as it does for a question, over a working lane', () => {
    expect(aggregateState([{ phase: 'running' }, { phase: 'approval' }])).toBe('asking')
  })

  it('quit-guard lane list carries the phase', async () => {
    const { t, tick, setBus } = await tailer(OPEN_BASH)
    setBus(descriptor({ status: 'waiting', waitingFor: 'permission prompt' }))
    await tick()
    expect(t.liveLanes(() => true)[0].phase).toBe('approval')
  })
})
