// A session that Claude Code moved to a new id.
//
// Seen once, 2026-11-18: a coordinator's transcript ended with a `continued-in` record naming a
// new session id, and every later record went to that id's file. The tailer kept reading the old
// file, so no prompt typed into the lane was ever seen and its announcements were never confirmed.
//
// The records are the shapes on disk: the old file's `continued-in`, and a new file that opens
// with a copy of the old history under the new id.
import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-continued-in-test-'))
process.env.HOME = SANDBOX
process.env.OPERATOR_DIR = join(SANDBOX, 'operator-home')
const { Transcript } = await import('./transcript')

const OLD = '121981ee-0000-4000-8000-000000000001'
const NEW = '356075d6-0000-4000-8000-000000000002'
const dir = join(SANDBOX, '.claude', 'projects', '-Users-dev-thing')
mkdirSync(dir, { recursive: true })
const fileOf = (id: string) => join(dir, `${id}.jsonl`)
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))

const rec = (sessionId: string, o: Record<string, unknown>) => JSON.stringify({ sessionId, ...o }) + '\n'
const prompt = (id: string, text: string, ts: string) => rec(id, { type: 'user', timestamp: ts, message: { role: 'user', content: text } })
const answer = (id: string, text: string, ts: string) => rec(id, {
  type: 'assistant', timestamp: ts,
  message: { id: `msg_${ts}`, role: 'assistant', model: 'claude-x', stop_reason: 'end_turn', content: [{ type: 'text', text }] },
})
const turnEnd = (id: string, ts: string) => rec(id, { type: 'system', subtype: 'turn_duration', timestamp: ts, durationMs: 1000 })
const history = (id: string) => prompt(id, 'first prompt', '2026-11-17T22:46:58.000Z') + answer(id, 'first answer', '2026-11-17T22:47:10.000Z') + turnEnd(id, '2026-11-17T22:47:10.500Z')
const moved = (from: string, to: string) => rec(from, { type: 'continued-in', timestamp: '2026-11-18T03:38:55.976Z', continuedInSessionId: to })

const opts = { isAlive: () => true, isActive: () => false }
const texts = (t: InstanceType<typeof Transcript>) => (t.sessions()[0].messages as Array<{ text: string }>).map((m) => m.text)

async function movedLane(terminalId: string) {
  writeFileSync(fileOf(OLD), history(OLD) + moved(OLD, NEW))
  writeFileSync(fileOf(NEW), history(NEW))
  const t = new Transcript()
  t.register(terminalId, { claudeSessionId: OLD, cwd: '/Users/dev/thing', projectId: 'p1' })
  await t.tick(opts) // reads the old file to its `continued-in`
  await t.tick(opts) // reads the new file from its start
  return t
}

describe('a session continued in another transcript', () => {
  it('reads the records written to the new file', async () => {
    const t = await movedLane('t0')
    const prompts: string[] = []
    t.on('prompt', (p) => prompts.push((p as { at: string }).at))

    appendFileSync(fileOf(NEW), prompt(NEW, 'typed after the move', '2026-11-20T04:30:00.000Z'))
    await t.tick(opts)

    expect(texts(t)).toContain('typed after the move')
    expect(prompts).toEqual(['2026-11-20T04:30:00.000Z'])
    expect(t.sessions()[0].phase).toBe('running')
  })

  it('holds the copied history once, not once per file', async () => {
    const t = await movedLane('t1')
    expect(texts(t).filter((x) => x === 'first prompt')).toHaveLength(1)
    expect(t.sessions()[0].phase).toBe('waiting')
  })

  it('keeps the id the lane was registered with', async () => {
    const t = await movedLane('t2')
    expect(t.sessions()[0].id).toBe(OLD)
    expect(t.identity('t2')).toEqual({ claudeSessionId: OLD, projectId: 'p1' })
  })

  it('stays on the old file while the new one does not exist yet, then picks it up', async () => {
    writeFileSync(fileOf(OLD), history(OLD) + moved(OLD, NEW))
    rmSync(fileOf(NEW), { force: true })
    const t = new Transcript()
    t.register('t3', { claudeSessionId: OLD, cwd: '/Users/dev/thing', projectId: 'p1' })
    await t.tick(opts)
    await t.tick(opts)

    writeFileSync(fileOf(NEW), history(NEW) + prompt(NEW, 'arrived late', '2026-11-20T04:31:00.000Z'))
    await t.tick(opts)
    expect(texts(t)).toContain('arrived late')
  })

  it('ignores a record that names another session, or a target that is not a session id', async () => {
    writeFileSync(fileOf(OLD), history(OLD)
      + rec('some-other-session', { type: 'continued-in', continuedInSessionId: NEW })
      + rec(OLD, { type: 'continued-in', continuedInSessionId: '../../etc/passwd' })
      + rec(OLD, { type: 'continued-in', continuedInSessionId: OLD }))
    writeFileSync(fileOf(NEW), history(NEW) + prompt(NEW, 'not this lane', '2026-11-20T04:32:00.000Z'))
    const t = new Transcript()
    t.register('t4', { claudeSessionId: OLD, cwd: '/Users/dev/thing', projectId: 'p1' })
    await t.tick(opts)
    await t.tick(opts)

    appendFileSync(fileOf(OLD), prompt(OLD, 'still the old file', '2026-11-20T04:33:00.000Z'))
    await t.tick(opts)
    expect(texts(t)).toContain('still the old file')
    expect(texts(t)).not.toContain('not this lane')
  })
})
