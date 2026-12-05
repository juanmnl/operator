// A session update carries only the sessions that changed.
//
// The tailer keeps a track after its lane ends, so sending all of them on each update grew the
// payload with every lane started since launch (measured 2026-12-05: 1.15 MB for 14 live lanes,
// about once a second while any lane worked).
import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSession } from '../../../src/shared/types'

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-changes-only-test-'))
process.env.HOME = SANDBOX
process.env.OPERATOR_DIR = join(SANDBOX, 'operator-home')
const { Transcript } = await import('./transcript')

const A = 'aaaaaaaa-bbbb-cccc-dddd-000000000001'
const B = 'aaaaaaaa-bbbb-cccc-dddd-000000000002'
const dir = join(SANDBOX, '.claude', 'projects', '-Users-dev-thing')
mkdirSync(dir, { recursive: true })
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))

const prompt = (id: string, text: string, ts: string) =>
  JSON.stringify({ sessionId: id, type: 'user', timestamp: ts, message: { role: 'user', content: text } }) + '\n'

describe('session updates', () => {
  it('send the lane that changed, then nothing, and an ended lane once', async () => {
    writeFileSync(join(dir, `${A}.jsonl`), prompt(A, 'one', '2026-12-05T10:00:00.000Z'))
    writeFileSync(join(dir, `${B}.jsonl`), prompt(B, 'two', '2026-12-05T10:00:00.000Z'))
    const t = new Transcript()
    t.register('t0', { claudeSessionId: A, cwd: '/Users/dev/thing', projectId: 'p1' })
    t.register('t1', { claudeSessionId: B, cwd: '/Users/dev/thing', projectId: 'p1' })
    const sent: string[][] = []
    t.on('sessions', (list: AgentSession[]) => sent.push(list.map((s) => `${s.terminalId}:${s.status}`)))
    let alive = new Set(['t0', 't1'])
    const tick = () => t.tick({ isAlive: (id) => alive.has(id), isActive: () => false })

    await tick()
    expect(sent.pop()?.sort()).toEqual(['t0:active', 't1:active'])

    await tick()
    expect(sent).toEqual([])

    appendFileSync(join(dir, `${B}.jsonl`), prompt(B, 'three', '2026-12-05T10:01:00.000Z'))
    await tick()
    expect(sent.pop()).toEqual(['t1:active'])

    alive = new Set(['t1'])
    await tick()
    expect(sent.pop()).toEqual(['t0:ended'])
    await tick()
    expect(sent).toEqual([])
    // The full list is still there for a window that loads later.
    expect(t.sessions().map((s) => s.terminalId).sort()).toEqual(['t0', 't1'])
  })
})
