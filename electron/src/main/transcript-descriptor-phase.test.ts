// The descriptor breaks a tie between the transcript and the pty (transcript.ts `descriptorPhase`).
//
// 2026-12-17: the rail showed lanes as working whose descriptor had said idle for 45 minutes and for
// 7.8 hours, and a lane as idle whose descriptor said busy for 13 minutes. The records here are the
// enfant-terrible coordinator's real 06:12 turn (`__fixtures__/coordinator-turn-end-2026-12-17.jsonl`,
// text replaced).
import { describe, it, expect, afterAll, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BusSession } from './session-bus'

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-descriptor-phase-test-'))
process.env.HOME = SANDBOX
process.env.OPERATOR_DIR = join(SANDBOX, 'operator-home')
const { Transcript, descriptorPhase, phaseDisagrees, DESCRIPTOR_BUSY_AFTER_MS, PHASE_DISAGREE_LOG_MS } = await import('./transcript')

const SESSION = '75ff90e0-0000-4000-8000-000000000001'
const dir = join(SANDBOX, '.claude', 'projects', '-Users-dev-thing')
const file = join(dir, `${SESSION}.jsonl`)
mkdirSync(dir, { recursive: true })
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))
afterEach(() => { vi.useRealTimers() })

const FIXTURE = readFileSync(new URL('./__fixtures__/coordinator-turn-end-2026-12-17.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean)
const ENDED = FIXTURE.join('\n') + '\n'
// The turn's Bash call with no result, then the turn end: the tool reads open, so the transcript says
// `running` after the turn ended, as an interrupted turn leaves it.
const BASH = FIXTURE.findIndex((l) => l.includes('"2026-12-17T06:12:28.149Z"'))
const TURN_END = FIXTURE.find((l) => l.includes('"turn_duration"') && l.includes('06:12:33'))!
const OPEN_TOOL_AFTER_END = [...FIXTURE.slice(0, BASH + 1), TURN_END].join('\n') + '\n'
// Only the earlier turn's end, then nothing the tailer reads as a prompt: the start of a lane.
const NOTHING_YET = ''

const PTY_PID = 4242
const descriptor = (status: string): BusSession => ({ pid: PTY_PID, sessionId: SESSION, socketPath: '/tmp/x.sock', status, startedAt: Date.now() })

async function tailer(lines: string) {
  writeFileSync(file, lines)
  const t = new Transcript()
  t.ptyPidOf = () => PTY_PID
  t.pidAlive = () => true
  t.register('t101', { claudeSessionId: SESSION, cwd: '/Users/dev/thing', projectId: 'p1' })
  let bus: BusSession[] = []
  const logged: string[] = []
  const tick = (isActive = false, submittedRecently = false) => t.tick({
    isAlive: () => true,
    isActive: () => isActive,
    submittedRecently: () => submittedRecently,
    busDescriptors: async () => bus,
    logPhase: (line) => logged.push(line),
  })
  await tick()
  return { tick, setStatus: (s: string | null) => { bus = s ? [descriptor(s)] : [] }, phase: () => t.sessions()[0].phase, logged }
}

describe('descriptorPhase', () => {
  const at = { turnEnded: true, submittedRecently: false, busySinceMs: undefined, nowMs: 100_000 }
  it('after a turn end, idle or shell reads `waiting` over `running`', () => {
    expect(descriptorPhase('running', 'idle', at)).toBe('waiting')
    expect(descriptorPhase('running', 'shell', at)).toBe('waiting')
  })
  it('not in the seconds after a Return', () => {
    expect(descriptorPhase('running', 'idle', { ...at, submittedRecently: true })).toBe('running')
  })
  it('not before a turn end', () => {
    expect(descriptorPhase('running', 'idle', { ...at, turnEnded: false })).toBe('running')
  })
  it('busy reads `running` over `waiting` after DESCRIPTOR_BUSY_AFTER_MS, and only with no turn end', () => {
    const busy = { ...at, turnEnded: false, busySinceMs: at.nowMs - DESCRIPTOR_BUSY_AFTER_MS }
    expect(descriptorPhase('waiting', 'busy', busy)).toBe('running')
    expect(descriptorPhase('waiting', 'busy', { ...busy, busySinceMs: at.nowMs - 1000 })).toBe('waiting')
    expect(descriptorPhase('waiting', 'busy', { ...busy, turnEnded: true })).toBe('waiting')
  })
  it('no descriptor, `waiting` and an unknown status change nothing', () => {
    for (const s of [undefined, 'waiting', 'something-new']) expect(descriptorPhase('running', s, at)).toBe('running')
    expect(descriptorPhase('compacting', 'idle', at)).toBe('compacting')
    expect(descriptorPhase('asking', 'busy', { ...at, turnEnded: false, busySinceMs: 0 })).toBe('asking')
  })
  it('phaseDisagrees', () => {
    expect(phaseDisagrees('running', 'idle')).toBe(true)
    expect(phaseDisagrees('running', 'shell')).toBe(true)
    expect(phaseDisagrees('waiting', 'busy')).toBe(true)
    expect(phaseDisagrees('waiting', 'idle')).toBe(false)
    expect(phaseDisagrees('running', 'busy')).toBe(false)
    expect(phaseDisagrees('running', undefined)).toBe(false)
  })
})

describe('a lane after its turn ended', () => {
  it('reads `waiting` with a background server printing and the descriptor at `shell`', async () => {
    const { tick, setStatus, phase } = await tailer(OPEN_TOOL_AFTER_END)
    expect(phase()).toBe('running')
    setStatus('shell')
    await tick(true)
    expect(phase()).toBe('waiting')
  })

  it('reads `waiting` with the descriptor at `idle`', async () => {
    const { tick, setStatus, phase } = await tailer(OPEN_TOOL_AFTER_END)
    setStatus('idle')
    await tick(true)
    expect(phase()).toBe('waiting')
  })

  it('reads what the transcript says with no descriptor', async () => {
    const { tick, phase } = await tailer(OPEN_TOOL_AFTER_END)
    await tick(true)
    expect(phase()).toBe('running')
  })

  it('stays `waiting` between turns with the descriptor at `busy`: an idle compaction writes nothing until it is done', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { tick, setStatus, phase } = await tailer(ENDED)
    setStatus('busy')
    await tick()
    vi.setSystemTime(Date.now() + 60_000)
    await tick()
    expect(phase()).toBe('waiting')
  })
})

describe('a lane whose transcript shows no turn', () => {
  it('reads `running` once the descriptor has said `busy` for a few seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { tick, setStatus, phase } = await tailer(NOTHING_YET)
    setStatus('busy')
    await tick()
    expect(phase()).toBe('waiting')
    vi.setSystemTime(Date.now() + DESCRIPTOR_BUSY_AFTER_MS)
    await tick()
    expect(phase()).toBe('running')
    setStatus('idle')
    await tick()
    expect(phase()).toBe('waiting')
  })
})

describe('the phase log', () => {
  it('logs once, with both values, when the two disagree for PHASE_DISAGREE_LOG_MS', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { tick, setStatus, logged } = await tailer(OPEN_TOOL_AFTER_END)
    setStatus('idle')
    await tick(true)
    expect(logged).toEqual([])
    vi.setSystemTime(Date.now() + PHASE_DISAGREE_LOG_MS)
    await tick(true)
    await tick(true)
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatch(/lane=t101 session=75ff90e0-0000-4000-8000-000000000001 transcript=running descriptor=idle shown=waiting turnEnded=true for=30s/)
  })

  it('does not log a disagreement that ends sooner', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { tick, setStatus, logged } = await tailer(OPEN_TOOL_AFTER_END)
    setStatus('idle')
    await tick(true)
    vi.setSystemTime(Date.now() + PHASE_DISAGREE_LOG_MS - 1000)
    setStatus('busy')
    await tick(true)
    vi.setSystemTime(Date.now() + 2000)
    setStatus('idle')
    await tick(true)
    expect(logged).toEqual([])
  })
})
