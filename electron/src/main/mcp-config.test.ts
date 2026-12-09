// Which MCP servers a lane's files name (mcp-config.ts), against real files in a temp dir shaped like
// the ones the probe read (dev/results/mcp-change-probe-2026-12-09.md): a `.claude.json` with its
// churning bookkeeping keys, a project `.mcp.json`, approvals in `.claude/settings.local.json`, a
// plugin installed per `installed_plugins.json` version 2, and a linked worktree.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync, utimesSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  computeMcpPrint, projectKeyFor, expandVars, configPaths, McpConfigWatcher, defaultMcpFs,
  type McpLane, type McpFs,
} from './mcp-config'
import { diffMcp, mcpAutoRestart } from '../../../src/renderer/lib/mcp-update'
import type { McpPrint } from '../../../src/shared/types'

const KEY = Buffer.alloc(32, 7)
let bump = 0
/** Write, and move the mtime on by a second each time, so the watcher's stat sees every write. */
function put(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value, null, 2))
  const t = new Date(Date.now() + 1000 * ++bump)
  utimesSync(path, t, t)
}
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>

function lab() {
  const root = mkdtempSync(join(tmpdir(), 'mcp-config-'))
  const home = join(root, 'home')
  const repo = join(root, 'repo')
  const wt = join(root, 'wt1')
  const managed = join(root, 'managed-settings.json')
  const installPath = join(home, '.claude', 'plugins', 'cache', 'mk', 'p1', '1.0.0')
  const srv = (name: string) => ({ command: 'node', args: [join(root, 'tools', 'srv.mjs'), name, join(root, 'log', `${name}.tools`)] })

  // ~/.claude.json: the real file's bookkeeping keys around the two MCP keys.
  put(join(home, '.claude.json'), {
    numStartups: 412, userID: 'u', tipsHistory: { 'new-user-warmup': 3 }, firstStartTime: '2026-01-01T00:00:00Z',
    mcpServers: { remote: { type: 'http', url: 'https://mcp.example.test/mcp' } },
    projects: {
      [repo]: {
        allowedTools: [], lastCost: 0.12, lastSessionId: 'x',
        mcpServers: { loc: srv('loc') }, disabledMcpServers: [], enabledMcpjsonServers: [], disabledMcpjsonServers: [],
      },
      '/somewhere/else': { lastCost: 1 },
    },
  })
  const mcpJson = { mcpServers: { alpha: { ...srv('alpha'), env: { FOO: 'recon' } }, zeta: srv('zeta'), iota: srv('iota') } }
  put(join(repo, '.mcp.json'), mcpJson)
  put(join(repo, '.claude', 'settings.local.json'), { enabledMcpjsonServers: ['zeta'] })
  put(join(home, '.claude', 'settings.json'), {
    enabledMcpjsonServers: ['alpha'],
    enabledPlugins: { 'p1@mk': true },
    extraKnownMarketplaces: { mk: { source: { source: 'directory', path: join(root, 'mk') } } },
  })
  put(join(home, '.claude', 'plugins', 'installed_plugins.json'), {
    version: 2,
    plugins: { 'p1@mk': [{ scope: 'user', installPath, version: '1.0.0', installedAt: '2026-12-09T17:17:39.275Z', lastUpdated: '2026-12-09T17:17:39.275Z', entryDeclarations: { strict: true, relativeSource: './plugins/p1' } }] },
  })
  put(join(installPath, '.mcp.json'), { mcpServers: { pl: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/srv.mjs', 'pl'] } } })
  put(join(installPath, '.claude-plugin', 'plugin.json'), { name: 'p1', version: '1.0.0', description: 'probe plugin with an MCP server' })

  // A linked worktree of `repo`: its own checked-out `.mcp.json`, no `.claude/`.
  mkdirSync(join(repo, '.git', 'worktrees', 'wt1'), { recursive: true })
  put(join(repo, '.git', 'worktrees', 'wt1', 'commondir'), '../..\n')
  put(join(wt, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'wt1')}\n`)
  put(join(wt, '.mcp.json'), mcpJson)

  const lane = (cwd = repo, env: Record<string, string> = {}): McpLane => ({ id: 't1', cwd, env })
  const print = async (l: McpLane = lane()) => computeMcpPrint(l, await projectKeyFor(l.cwd, defaultMcpFs.readText), (p) => readJson(p), { home, managedPath: managed, key: KEY })
  return { root, home, repo, wt, managed, installPath, lane, print, srv, mcpJson }
}

async function readJson(p: string): Promise<unknown> {
  const text = await defaultMcpFs.readText(p)
  return text === null ? undefined : JSON.parse(text)
}

const states = (p: McpPrint | null) => Object.fromEntries(Object.entries(p ?? {}).map(([n, s]) => [n, `${s.scope}:${s.state}`]))

describe('computeMcpPrint', () => {
  it('names every server with its scope and whether Claude Code starts it', async () => {
    const l = lab()
    expect(states(await l.print())).toEqual({
      alpha: 'project:on', // approved in the user settings
      iota: 'project:pending', // in .mcp.json, nobody decided
      zeta: 'project:on', // approved by the startup dialog's write to settings.local.json
      loc: 'local:on',
      remote: 'user:on',
      'plugin:p1:pl': 'plugin:on',
    })
  })

  it('a linked worktree reads its local servers and approvals under the main checkout', async () => {
    const l = lab()
    expect(await projectKeyFor(l.wt, defaultMcpFs.readText)).toBe(l.repo)
    expect(await projectKeyFor(l.repo, defaultMcpFs.readText)).toBe(l.repo)
    put(join(l.repo, '.claude', 'settings.local.json'), { enabledMcpjsonServers: ['zeta', 'iota'] })
    const p = await l.print(l.lane(l.wt))
    expect(p?.loc.state).toBe('on')
    expect(p?.iota.state).toBe('on')
  })

  it('rewriting unrelated .claude.json keys changes nothing', async () => {
    const l = lab()
    const before = await l.print()
    const g = json(join(l.home, '.claude.json'))
    const projects = g.projects as Record<string, Record<string, unknown>>
    put(join(l.home, '.claude.json'), {
      ...g,
      numStartups: 413, tipsHistory: { 'new-user-warmup': 4, other: 1 }, lastReleaseNotesSeen: '2.1.341',
      projects: { ...projects, [l.repo]: { ...projects[l.repo], lastCost: 0.5, lastSessionId: 'y' }, '/a/new/project': { mcpServers: { other: l.srv('other') } } },
    })
    const after = await l.print()
    expect(after).toEqual(before)
    expect(diffMcp(before, after)).toBeNull()
  })

  it('hashes the entry with ${VAR} expanded in the lane env, and never carries a value', async () => {
    const l = lab()
    put(join(l.home, '.claude.json'), {
      ...json(join(l.home, '.claude.json')),
      mcpServers: { remote: { type: 'http', url: 'https://mcp.example.test/mcp', headers: { Authorization: 'Bearer ${TOKEN}' } }, lab: { command: 'node', args: ['${LABVAR:-dflt}'] } },
    })
    const a = await l.print(l.lane(l.repo, { TOKEN: 'secret-token-value', LABVAR: 'fromenv' }))
    const b = await l.print(l.lane(l.repo, { TOKEN: 'secret-token-value' }))
    const c = await l.print(l.lane(l.repo, { TOKEN: 'another-token', LABVAR: 'fromenv' }))
    expect(a?.lab.hash).not.toBe(b?.lab.hash)
    expect(a?.remote.hash).toBe(b?.remote.hash)
    expect(a?.remote.hash).not.toBe(c?.remote.hash)
    expect(JSON.stringify(a)).not.toContain('secret-token-value')
    expect(JSON.stringify(a)).not.toContain('fromenv')
  })

  it('unknown input is an unknown print: half-written file, relative config dir', async () => {
    const l = lab()
    put(join(l.home, '.claude.json'), '{"numStartups": 41')
    await expect(l.print()).rejects.toThrow()
    expect(await l.print(l.lane(l.repo, { CLAUDE_CONFIG_DIR: 'relative/dir' }))).toBeNull()
  })

  it('a missing file is known and empty', async () => {
    const l = lab()
    const p = await l.print(l.lane(join(l.root, 'nowhere'), { CLAUDE_CONFIG_DIR: join(l.root, 'empty-config') }))
    expect(p).toEqual({})
  })

  it('CLAUDE_CONFIG_DIR keeps .claude.json, settings and plugins inside it', () => {
    expect(configPaths({ CLAUDE_CONFIG_DIR: '/cfg/M1' }, '/home/u')).toEqual({ global: '/cfg/M1/.claude.json', userSettings: '/cfg/M1/settings.json', plugins: '/cfg/M1/plugins' })
    expect(configPaths({}, '/home/u')).toEqual({ global: '/home/u/.claude.json', userSettings: '/home/u/.claude/settings.json', plugins: '/home/u/.claude/plugins' })
  })

  it('disabled, rejected and denied servers are off; enableAll turns pending ones on', async () => {
    const l = lab()
    const g = json(join(l.home, '.claude.json'))
    const projects = g.projects as Record<string, Record<string, unknown>>
    put(join(l.home, '.claude.json'), { ...g, projects: { ...projects, [l.repo]: { ...projects[l.repo], disabledMcpServers: ['loc', 'plugin:p1:pl'] } } })
    put(join(l.repo, '.claude', 'settings.local.json'), { enabledMcpjsonServers: ['zeta'], disabledMcpjsonServers: ['alpha'] })
    put(l.managed, { deniedMcpServers: [{ serverName: 'remote' }] })
    expect(states(await l.print())).toMatchObject({ loc: 'local:off', 'plugin:p1:pl': 'plugin:off', alpha: 'project:off', remote: 'user:off', iota: 'project:pending' })
    put(join(l.repo, '.claude', 'settings.json'), { enableAllProjectMcpServers: true })
    expect((await l.print())?.iota.state).toBe('on')
    // A policy entry that names a command cannot be decided by name: the list is not applied.
    put(l.managed, { allowedMcpServers: [{ serverName: 'alpha' }, { serverCommand: ['node'] }] })
    expect((await l.print())?.remote.state).toBe('on')
  })

  it('a plugin is read through its installed entry; a bare-map .mcp.json works too', async () => {
    const l = lab()
    put(join(l.installPath, '.mcp.json'), { linear: { type: 'http', url: 'https://mcp.linear.example/mcp' } })
    expect(Object.keys((await l.print()) ?? {}).filter((n) => n.startsWith('plugin:'))).toEqual(['plugin:p1:linear'])
  })
})

describe('the diff over real file changes', () => {
  it('added, edited, needs approval, removed', async () => {
    const l = lab()
    const spawn = await l.print()
    const mcp = { mcpServers: { ...l.mcpJson.mcpServers, alpha: { ...l.mcpJson.mcpServers.alpha, env: { FOO: 'changed' } }, kappa: l.srv('kappa') } as Record<string, unknown> }
    delete mcp.mcpServers.zeta
    put(join(l.repo, '.mcp.json'), mcp)
    const g = json(join(l.home, '.claude.json'))
    put(join(l.home, '.claude.json'), { ...g, mcpServers: { ...(g.mcpServers as object), added: l.srv('added') } })
    const change = diffMcp(spawn, await l.print())
    expect(change).toEqual({ added: ['added'], needsApproval: ['kappa'], edited: ['alpha'], removed: ['zeta'] })
    expect(mcpAutoRestart(change)).toBe(false) // kappa would stop the restart at a dialog
    expect(mcpAutoRestart({ ...change!, needsApproval: [] })).toBe(true)
  })

  it('a plugin enabled since spawn is no change; one disabled is a removal; a plugin update is an edit', async () => {
    const l = lab()
    const settings = join(l.home, '.claude', 'settings.json')
    put(settings, { ...json(settings), enabledPlugins: { 'p1@mk': false } })
    const off = await l.print()
    put(settings, { ...json(settings), enabledPlugins: { 'p1@mk': true } })
    const on = await l.print()
    expect(diffMcp(off, on)).toBeNull()
    expect(diffMcp(on, off)).toEqual({ added: [], needsApproval: [], edited: [], removed: ['plugin:p1:pl'] })
    const installed = join(l.home, '.claude', 'plugins', 'installed_plugins.json')
    const doc = json(installed) as { plugins: Record<string, Array<Record<string, unknown>>> }
    put(installed, { ...doc, plugins: { 'p1@mk': [{ ...doc.plugins['p1@mk'][0], version: '1.0.1' }] } })
    expect(diffMcp(on, await l.print())?.edited).toEqual(['plugin:p1:pl'])
  })
})

describe('McpConfigWatcher', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('re-reads only a file whose mtime moved, and sends only a print that changed', async () => {
    const l = lab()
    const reads: string[] = []
    const fs: McpFs = { stat: defaultMcpFs.stat, readText: async (p) => { reads.push(p); return defaultMcpFs.readText(p) } }
    const sent: Array<Record<string, McpPrint | null>> = []
    const lanes = [{ ...l.lane(), id: 't1' }]
    const w = new McpConfigWatcher({ lanes: () => lanes, onChange: (p) => sent.push(p), fs, home: l.home, managedPath: l.managed, key: KEY })
    const spawn = await w.printFor(lanes[0])
    await w.poll()
    expect(sent).toHaveLength(1)
    expect(sent[0].t1).toEqual(spawn)

    reads.length = 0
    await w.poll()
    expect(reads).toEqual([]) // nothing moved: stat only
    expect(sent).toHaveLength(1)

    // Claude Code rewrites .claude.json all the time; only that file is read again, and nothing is sent.
    const g = json(join(l.home, '.claude.json'))
    put(join(l.home, '.claude.json'), { ...g, numStartups: 999 })
    await w.poll()
    expect(reads).toEqual([join(l.home, '.claude.json')])
    expect(sent).toHaveLength(1)

    put(join(l.home, '.claude.json'), { ...g, mcpServers: { ...(g.mcpServers as object), added: l.srv('added') } })
    await w.poll()
    expect(sent).toHaveLength(2)
    expect(diffMcp(spawn, sent[1].t1)?.added).toEqual(['added'])
    expect(w.prints()).toBe(sent[1])
  })

  it('a half-written file makes the print unknown (null), which is no diff', async () => {
    const l = lab()
    const sent: Array<Record<string, McpPrint | null>> = []
    const lanes = [{ ...l.lane(), id: 't1' }]
    const w = new McpConfigWatcher({ lanes: () => lanes, onChange: (p) => sent.push(p), home: l.home, managedPath: l.managed, key: KEY })
    const spawn = await w.printFor(lanes[0])
    put(join(l.home, '.claude.json'), '{"mcpServers": {')
    await w.poll()
    expect(sent.at(-1)?.t1).toBeNull()
    expect(diffMcp(spawn, sent.at(-1)?.t1)).toBeNull()
    // And a lane spawned before prints existed has none: no diff either.
    expect(diffMcp(undefined, spawn)).toBeNull()
  })

  it('logs nothing', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}))
    const l = lab()
    const w = new McpConfigWatcher({ lanes: () => [{ ...l.lane(l.repo, { TOKEN: 'secret' }), id: 't1' }], onChange: () => {}, home: l.home, managedPath: l.managed })
    await w.poll()
    put(join(l.home, '.claude.json'), '{')
    await w.poll()
    for (const s of spies) expect(s).not.toHaveBeenCalled()
  })
})

describe('expandVars', () => {
  it('expands ${VAR} and ${VAR:-default} as Claude Code does, and leaves an unset one as written', () => {
    expect(expandVars({ a: ['${X}', '${Y:-dflt}', '${Z}'], b: { c: 'x${X}y' } }, { X: '1' })).toEqual({ a: ['1', 'dflt', '${Z}'], b: { c: 'x1y' } })
    expect(expandVars('${Y:-dflt}', { Y: '' })).toBe('dflt')
  })
})
