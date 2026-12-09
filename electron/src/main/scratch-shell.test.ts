// The scratch terminal is the session's (2026-12-09): one shell per owner, kept until its lane or
// project is closed, the app quits or it exits by itself. Against the real TerminalManager, with
// node-pty and the reap probes faked.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type FakePty = { pid: number; killed: boolean; exit: (code: number) => void; emit: (s: string) => void }
const ptys: FakePty[] = []
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/tmp', getPath: () => '/tmp' } }))
vi.mock('node-pty', () => ({
  spawn: () => {
    let onExit: (e: { exitCode: number; signal?: number }) => void = () => {}
    let onData: (s: string) => void = () => {}
    const p = {
      pid: 0, killed: false,
      onData: (cb: typeof onData) => { onData = cb },
      onExit: (cb: typeof onExit) => { onExit = cb },
      exit: (code: number) => onExit({ exitCode: code }),
      emit: (s: string) => onData(s),
      kill: () => { p.killed = true },
      write: () => {},
      resize: () => {},
    }
    ptys.push(p as unknown as FakePty)
    return p
  },
}))
vi.mock('./reap', async (orig) => ({
  ...(await orig<typeof import('./reap')>()),
  snapshotPs: async () => [],
  sweepTagged: async () => [],
}))
vi.mock('./port-alloc', async (orig) => ({
  ...(await orig<typeof import('./port-alloc')>()),
  allocatePort: async () => ({ port: undefined, shared: false }),
}))
vi.mock('./preview-cdp-port', async (orig) => ({
  ...(await orig<typeof import('./preview-cdp-port')>()),
  isElectronProject: async () => false,
}))
vi.mock('./session-settings', async (orig) => ({
  ...(await orig<typeof import('./session-settings')>()),
  writeSessionSettings: () => null,
}))
vi.mock('./login-shell', () => ({ loginShell: () => '/bin/sh' }))

const dir = mkdtempSync(join(tmpdir(), 'scratch-shell-'))
beforeEach(() => { ptys.length = 0 })

async function manager() {
  const { TerminalManager } = await import('./terminals')
  const exits: string[] = []
  const tm = new TerminalManager(() => {}, (id) => { exits.push(id) })
  return { tm, exits }
}

describe('one scratch shell per owner', () => {
  it('attach starts one, and attaching again gives the same terminal and its output', async () => {
    const { tm } = await manager()
    const a = tm.attachShell('lane-a', dir)
    expect(a).toEqual({ id: expect.stringMatching(/^sh\d+$/), cwd: dir, fresh: true })
    ptys[0].emit('$ ls\r\nfile\r\n')
    // The sheet unmounted and came back, in another cwd: same shell, where it started.
    const again = tm.attachShell('lane-a', join(dir, 'elsewhere'))
    expect(again).toEqual({ id: a.id, cwd: dir, fresh: false })
    expect(ptys).toHaveLength(1)
    expect(Buffer.from(tm.history(a.id), 'base64').toString()).toContain('file')
  })

  it('each owner has its own', async () => {
    const { tm } = await manager()
    const a = tm.attachShell('lane-a', dir)
    const b = tm.attachShell('lane-b', dir)
    expect(a.id).not.toBe(b.id)
    expect(tm.shellOwners().sort()).toEqual(['lane-a', 'lane-b'])
  })

  it('a shell that exited by itself is replaced at the next attach, and its old entry dropped', async () => {
    const { tm } = await manager()
    const a = tm.attachShell('lane-a', dir)
    ptys[0].exit(0)
    expect(tm.list().find((t) => t.id === a.id)?.alive).toBe(false)
    const b = tm.attachShell('lane-a', dir)
    expect(b.fresh).toBe(true)
    expect(b.id).not.toBe(a.id)
    await new Promise((r) => setTimeout(r, 0))
    expect(tm.list().map((t) => t.id)).toEqual([b.id])
  })

  it('release ends it; releaseShellsExcept ends every shell whose owner was closed', async () => {
    const { tm } = await manager()
    const a = tm.attachShell('lane-a', dir)
    tm.attachShell('lane-b', dir)
    const c = tm.attachShell('lane-c', dir)
    expect(await tm.releaseShellsExcept(['lane-b', 'lane-x'])).toBe(2)
    expect(tm.shellOwners()).toEqual(['lane-b'])
    expect(ptys[0].killed).toBe(true)
    expect(ptys[2].killed).toBe(true)
    expect(ptys[1].killed).toBe(false)
    expect(tm.list().map((t) => t.id)).not.toContain(a.id)
    expect(tm.list().map((t) => t.id)).not.toContain(c.id)
    await tm.releaseShell('lane-b')
    expect(tm.shellOwners()).toEqual([])
    expect(tm.list()).toEqual([])
  })

  it('a shell killed by id leaves the owner map; quitting ends them all', async () => {
    const { tm } = await manager()
    const a = tm.attachShell('lane-a', dir)
    tm.attachShell('lane-b', dir)
    await tm.kill(a.id)
    expect(tm.shellOwners()).toEqual(['lane-b'])
    await tm.killAll()
    expect(tm.shellOwners()).toEqual([])
    expect(ptys.every((p) => p.killed)).toBe(true)
  })
})

describe('a scratch shell is not a lane', () => {
  it('its id is `sh<n>`, which the renderer leaves out of the reattach and spawn stamps', async () => {
    const { tm } = await manager()
    const s = tm.attachShell('lane-a', dir)
    const lane = await tm.spawn({ cwd: dir, args: [], sessionId: 's-1', tuiMode: 'default', colorScheme: 'dark', laneKey: 'k', projectId: 'p', roleId: 'r' })
    expect(s.id.startsWith('sh')).toBe(true)
    expect(lane.terminalId.startsWith('t')).toBe(true)
    const { spawnStampsFromList } = await import('../../../src/renderer/lib/idle-suspend')
    tm.start(lane.terminalId, 80, 24)
    expect(spawnStampsFromList(tm.list()).map(([id]) => id)).toEqual([lane.terminalId])
    expect(tm.liveLanes().map((l) => l.terminalId)).toEqual([lane.terminalId])
  })
})

describe('MCP prints are for lanes only (mcp-config.ts)', () => {
  it('a lane is read with its pty env and plugin layer; a shell is not read; the print is listed with the version', async () => {
    const { tm } = await manager()
    tm.attachShell('lane-a', dir)
    const lane = await tm.spawn({ cwd: dir, args: [], sessionId: 's-2', tuiMode: 'default', colorScheme: 'dark', laneKey: 'k2', env: { LABVAR: 'fromenv' }, enabledPlugins: { 'p1@mk': true } })
    const read = tm.mcpLanes()
    expect(read.map((l) => l.id)).toEqual([lane.terminalId])
    expect(read[0].env.LABVAR).toBe('fromenv')
    expect(read[0].enabledPlugins).toEqual({ 'p1@mk': true })
    const print = { alpha: { hash: 'h1', scope: 'project' as const, state: 'on' as const } }
    tm.setMcpServers(lane.terminalId, print)
    expect(tm.list().find((t) => t.id === lane.terminalId)?.mcpServers).toEqual(print)
    // An exited lane is not read again.
    tm.start(lane.terminalId, 80, 24)
    ptys[ptys.length - 1].exit(0)
    expect(tm.mcpLanes()).toEqual([])
  })
})
