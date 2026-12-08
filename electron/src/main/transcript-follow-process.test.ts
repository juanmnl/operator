// THE LANE IS ITS PROCESS (review F1, 2026-12-08; dev/results/in-lane-clear-probe-2026-12-08.md).
//
// `/clear`, `/resume`, `/branch` and plan approval with "clear context" give the same CLI process a
// new session id and write no `continued-in`. Found by id, the lane was lost: no descriptor, so the
// write gate held it for good and no prompt was seen. Found by its pty's pid, it is not.
import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BusSession } from './session-bus'

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-follow-process-test-'))
process.env.HOME = SANDBOX
process.env.OPERATOR_DIR = join(SANDBOX, 'operator-home')
const { Transcript } = await import('./transcript')

const LAUNCH = '7a1c0000-0000-4000-8000-000000000001'
const CLEARED = '7a1c0000-0000-4000-8000-000000000002'
const dir = join(SANDBOX, '.claude', 'projects', '-Users-dev-thing')
mkdirSync(dir, { recursive: true })
const fileOf = (id: string) => join(dir, `${id}.jsonl`)
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))

const rec = (sessionId: string, o: Record<string, unknown>) => JSON.stringify({ sessionId, ...o }) + '\n'
const prompt = (id: string, text: string, ts: string) => rec(id, { type: 'user', timestamp: ts, message: { role: 'user', content: text } })

const PTY = 4100
const desc = (o: Partial<BusSession>): BusSession => ({
  pid: PTY, sessionId: LAUNCH, socketPath: `/tmp/cc-socks/${o.pid ?? PTY}.sock`, status: 'idle', startedAt: Date.now(), kind: 'interactive', ...o,
})

function lane(terminalId: string) {
  writeFileSync(fileOf(LAUNCH), prompt(LAUNCH, 'first prompt', '2026-12-08T10:00:00.000Z'))
  const t = new Transcript()
  t.ptyPidOf = (id) => (id === terminalId ? PTY : undefined)
  t.register(terminalId, { claudeSessionId: LAUNCH, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340' })
  return t
}
const tick = (t: InstanceType<typeof Transcript>, all: BusSession[]) =>
  t.tick({ isAlive: () => true, isActive: () => false, busDescriptors: async () => all })

describe('identity by process', () => {
  it('after /clear the pty\'s descriptor is still the lane\'s, and its prompt is seen', async () => {
    const t = lane('t0')
    await tick(t, [desc({ sessionId: CLEARED, status: 'waiting', waitingFor: 'permission prompt' })])
    expect(t.sessions()[0].phase).toBe('approval')
    expect(t.gateLane('t0')?.ptyPid).toBe(PTY)
  })

  it('another process on the lane\'s id, a background one, is not the lane', async () => {
    const t = lane('t1')
    await tick(t, [desc({ pid: 4200, kind: 'bg', status: 'waiting', waitingFor: 'permission prompt' })])
    expect(t.sessions()[0].phase).not.toBe('approval')
    expect(t.sessions()[0].startupScreen).toBeFalsy()
  })

  it('a match by id on a pid that is not the pty\'s is pinned, for the gate too', async () => {
    const t = lane('t2')
    const startedAt = Date.now()
    await tick(t, [desc({ pid: 4300, startedAt })])
    expect(t.gateLane('t2')?.pinned).toEqual({ pid: 4300, startedAt })
    // Its /clear is still followed; a new process on the launch id is not.
    await tick(t, [desc({ pid: 4300, startedAt, sessionId: CLEARED, status: 'waiting', waitingFor: 'input needed' }), desc({ pid: 4400, status: 'idle' })])
    expect(t.sessions()[0].phase).toBe('asking')
  })
})
