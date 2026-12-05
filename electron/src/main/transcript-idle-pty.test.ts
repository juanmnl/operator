// A lane between turns whose pty is still producing output.
//
// Measured 2026-12-01 on a live coordinator: its turn had ended and its pty carried output every
// 200 ms for minutes. Any pty byte used to read as `running`, so the announce pass refused the
// lane and its reports waited until something stopped the output.
//
// The records are the shapes Claude Code 2.1.333 writes: a prompt, an `end_turn` assistant
// message, and the `turn_duration` that closes the turn.
import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-idle-pty-test-'))
process.env.HOME = SANDBOX
process.env.OPERATOR_DIR = join(SANDBOX, 'operator-home')
const { Transcript } = await import('./transcript')
const { TerminalManager } = await import('./terminals')

const SESSION = 'aaaaaaaa-bbbb-cccc-dddd-ffffffffffff'
const dir = join(SANDBOX, '.claude', 'projects', '-Users-dev-thing')
const file = join(dir, `${SESSION}.jsonl`)
mkdirSync(dir, { recursive: true })
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))

const rec = (o: Record<string, unknown>) => JSON.stringify({ sessionId: SESSION, ...o }) + '\n'
const prompt = (text: string, ts: string) => rec({ type: 'user', timestamp: ts, message: { role: 'user', content: text } })
const answer = (ts: string, stop: string | null = 'end_turn') => rec({
  type: 'assistant', timestamp: ts,
  message: { id: `msg_${ts}`, role: 'assistant', model: 'claude-x', stop_reason: stop, content: [{ type: 'text', text: 'Done.' }] },
})
const turnEnd = (ts: string) => rec({ type: 'system', subtype: 'turn_duration', timestamp: ts, durationMs: 1000 })

const ENDED_TURN = prompt('do the thing', '2026-12-01T15:10:07.000Z') + answer('2026-12-01T15:10:40.000Z') + turnEnd('2026-12-01T15:10:40.500Z')

async function tailer(lines: string) {
  writeFileSync(file, lines)
  const t = new Transcript()
  t.register('t0', { claudeSessionId: SESSION, cwd: '/Users/dev/thing', projectId: 'p1' })
  const tick = (isActive = false, submittedRecently = false) =>
    t.tick({ isAlive: () => true, isActive: () => isActive, submittedRecently: () => submittedRecently })
  await tick()
  return { t, tick, phase: () => t.sessions()[0].phase }
}

describe('pty output after the turn has ended', () => {
  it('reads `waiting`: the turn is over, so the output is the TUI drawing', async () => {
    const { tick, phase } = await tailer(ENDED_TURN)
    await tick(true)
    expect(phase()).toBe('waiting')
  })

  it('reads `running` right after a Return, while the prompt may not be in the transcript yet', async () => {
    const { tick, phase } = await tailer(ENDED_TURN)
    await tick(true, true)
    expect(phase()).toBe('running')
  })

  it('reads `waiting` after a Return when the pty is quiet', async () => {
    const { tick, phase } = await tailer(ENDED_TURN)
    await tick(false, true)
    expect(phase()).toBe('waiting')
  })

  it('reads `running` again once the next prompt is in the transcript', async () => {
    const { tick, phase } = await tailer(ENDED_TURN)
    appendFileSync(file, prompt('and another', '2026-12-01T15:20:35.000Z'))
    await tick(true)
    expect(phase()).toBe('running')
  })

  it('still outranks the transcript mid-turn: a streamed assistant record with no stop reason reads `running` while the pty is busy', async () => {
    const { tick, phase } = await tailer(prompt('do the thing', '2026-12-01T15:10:07.000Z') + answer('2026-12-01T15:10:20.000Z', null))
    await tick(true)
    expect(phase()).toBe('running')
  })

  it('still reads `running` before any turn has ended, as a starting lane does', async () => {
    const { tick, phase } = await tailer('')
    await tick(true)
    expect(phase()).toBe('running')
  })

  it('a turn that starts from a queued prompt, with no Return typed, reads `running`', async () => {
    const { tick, phase } = await tailer(ENDED_TURN)
    appendFileSync(file, rec({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-12-01T15:21:00.000Z', content: 'a message from another session' }))
    await tick(true)
    expect(phase()).toBe('running')
  })
})

describe('TerminalManager.submittedWithin', () => {
  const manager = () => {
    const m = new TerminalManager(() => {}, () => {})
    const written: string[] = []
    // A lane with a stand-in pty: only `write` is reached here.
    ;(m as unknown as { terminals: Map<string, unknown> }).terminals.set('t0', { id: 't0', pty: { write: (d: string) => written.push(d) } })
    return { m, written }
  }

  it('a write with a Return counts, and still reaches the pty', () => {
    const { m, written } = manager()
    m.write('t0', '\x1b[200~report #1\x1b[201~\r')
    expect(m.submittedWithin('t0', 5000)).toBe(true)
    expect(written).toEqual(['\x1b[200~report #1\x1b[201~\r'])
  })

  it("xterm's focus reports and query replies do not count", () => {
    const { m, written } = manager()
    m.write('t0', '\x1b[O')
    m.write('t0', '\x1b[I')
    m.write('t0', '\x1b[?1;2c')
    expect(m.submittedWithin('t0', 5000)).toBe(false)
    expect(written).toHaveLength(3)
  })

  it('is false for a terminal that does not exist', () => {
    expect(manager().m.submittedWithin('nope', 5000)).toBe(false)
  })
})
