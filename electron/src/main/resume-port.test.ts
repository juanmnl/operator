// A resumed lane asks for the dev port its session had (terminals `previousPorts`, port-alloc
// `prefer`): after a restart, a suspend and wake, a self-exit, or a relaunch via last-run.json.
// Against the real TerminalManager, with node-pty, the reap, the leases and the allocator faked.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type FakePty = { exit: (code: number) => void }
const ptys: FakePty[] = []
const asked: Array<number | undefined> = []
let nextPort = 1420

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/tmp', getPath: () => '/tmp' } }))
vi.mock('node-pty', () => ({
  spawn: () => {
    let onExit: (e: { exitCode: number; signal?: number }) => void = () => {}
    const p = {
      pid: 0,
      onData: () => {},
      onExit: (cb: typeof onExit) => { onExit = cb },
      exit: (code: number) => onExit({ exitCode: code }),
      kill: () => {}, write: () => {}, resize: () => {},
    }
    ptys.push(p as unknown as FakePty)
    return p
  },
}))
vi.mock('./reap', async (orig) => ({ ...(await orig<typeof import('./reap')>()), snapshotPs: async () => [], sweepTagged: async () => [] }))
vi.mock('./leases', () => ({ claimLease: async () => {}, releaseLease: async () => {}, loadLeases: async () => [] }))
vi.mock('./port-probe', async (orig) => ({ ...(await orig<typeof import('./port-probe')>()), isPortLive: async () => false, isPortFree: async () => true }))
vi.mock('./port-alloc', async (orig) => ({
  ...(await orig<typeof import('./port-alloc')>()),
  // Records what was asked for; hands it back when asked, else the next port.
  allocatePort: async (_cwd: string, _map: Map<string, number>, _deps: unknown, prefer?: number) => {
    asked.push(prefer)
    return { port: prefer ?? nextPort++, shared: false }
  },
}))
vi.mock('./preview-cdp-port', async (orig) => ({ ...(await orig<typeof import('./preview-cdp-port')>()), isElectronProject: async () => false }))
vi.mock('./session-settings', async (orig) => ({ ...(await orig<typeof import('./session-settings')>()), writeSessionSettings: () => null }))
vi.mock('./login-shell', () => ({ loginShell: () => '/bin/sh' }))

const dir = mkdtempSync(join(tmpdir(), 'resume-port-'))
beforeEach(() => { ptys.length = 0; asked.length = 0; nextPort = 1420 })

async function manager() {
  const { TerminalManager } = await import('./terminals')
  return new TerminalManager(() => {}, () => {})
}
const lane = (sessionId: string, laneKey = `k-${sessionId}`) =>
  ({ cwd: dir, args: [], sessionId, tuiMode: 'default' as const, colorScheme: 'dark' as const, laneKey })

describe('a resumed session asks for the port it had', () => {
  it('after a restart (kill, then spawn with the same session id)', async () => {
    const tm = await manager()
    const a = await tm.spawn(lane('s-a'))
    const b = await tm.spawn(lane('s-b'))
    expect(asked).toEqual([undefined, undefined])
    expect(tm.liveLanes().map((l) => l.devPort)).toEqual([1420, 1421])
    await tm.kill(a.terminalId)
    await tm.spawn(lane('s-a'))
    expect(asked[2]).toBe(1420)
    expect(tm.liveLanes().find((l) => l.claudeSessionId === 's-a')?.devPort).toBe(1420)
    await tm.kill(b.terminalId)
  })

  it('after the lane exited by itself', async () => {
    const tm = await manager()
    const a = await tm.spawn(lane('s-a'))
    tm.start(a.terminalId, 80, 24)
    ptys[0].exit(0)
    await tm.spawn(lane('s-a'))
    expect(asked.at(-1)).toBe(1420)
  })

  it('a new session asks for nothing; a scratch shell is never remembered', async () => {
    const tm = await manager()
    tm.attachShell('k-x', dir)
    await tm.spawn(lane('s-new'))
    expect(asked).toEqual([undefined])
  })

  it('after a relaunch: the previous run\'s ports, unless this run already has a newer one', async () => {
    const tm = await manager()
    tm.rememberPorts([{ claudeSessionId: 's-old', devPort: 1425 }, { claudeSessionId: 's-none' }])
    await tm.spawn(lane('s-old'))
    expect(asked).toEqual([1425])
    const live = tm.liveLanes().find((l) => l.claudeSessionId === 's-old')!
    await tm.kill(live.terminalId)
    // A stale record read later does not overwrite the port this run recorded.
    tm.rememberPorts([{ claudeSessionId: 's-old', devPort: 1499 }])
    await tm.spawn(lane('s-old'))
    expect(asked.at(-1)).toBe(1425)
    await tm.spawn(lane('s-none'))
    expect(asked.at(-1)).toBeUndefined()
  })
})
