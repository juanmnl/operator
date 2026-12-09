// WHICH MCP SERVERS A LANE'S CONFIGURATION NAMES, at spawn and now.
//
// A running Claude Code does not follow its MCP configuration: an added or edited server reaches it
// only by a restart (or `/reload-plugins`), and a removed or disabled one stays connected until the
// process ends (dev/results/mcp-change-probe-2026-12-09.md, sections 2 and 3). So, like the CLI
// version (claude-version.ts), Operator records what each lane started with and watches what the
// files say now; the renderer diffs the two (src/renderer/lib/mcp-update.ts).
//
// FILES ONLY, one function for both readings (`computeMcpPrint`). `claude mcp list` / `get` start
// every server and contact remote ones, so they are never called. The whole of `~/.claude.json` is
// never hashed either: live lanes rewrite it every few seconds, and only the projection below is
// stable. Nothing here logs an entry: env values and headers can hold secrets. Names and hashes only.
//
// Inputs (probe section 6, items 1-5):
//   1. `<config>/.claude.json`: `mcpServers`, and under the lane's project key (the MAIN checkout's
//      path for a linked worktree) `mcpServers`, `disabledMcpServers`, `enabledMcpjsonServers`,
//      `disabledMcpjsonServers`.
//   2. `<lane cwd>/.mcp.json`: `mcpServers`.
//   3. Settings keys from the managed file, the project's `.claude/settings.local.json` and
//      `.claude/settings.json` (the main checkout's copies too, for a worktree) and the user's
//      `settings.json`.
//   4. Each enabled plugin's `installed_plugins.json` entry (version, installPath) and the servers in
//      its `.mcp.json` or `.claude-plugin/plugin.json`.
//   5. The lane's environment, for `${VAR}` and `${VAR:-default}` in those entries.
import { createHmac, randomBytes } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { McpPrint, McpScope, McpServerState } from '../../../src/shared/types'

/** How often the files are re-stat'ed. A re-read and re-hash happens only when one moved. */
export const MCP_CONFIG_POLL_MS = 60_000

/** macOS location of the managed settings file (docs). Absent on most Macs. */
export const MANAGED_SETTINGS_PATH = '/Library/Application Support/ClaudeCode/managed-settings.json'

export interface McpLane {
  id: string
  cwd: string
  /** The pty's environment. Decides `CLAUDE_CONFIG_DIR` and every `${VAR}` in an entry. */
  env: Readonly<Record<string, string | undefined>>
  /** Plugins the lane's own `--settings` file enables (the project layer in projects.json). Fixed
   *  for the life of the process, so it is the same on both readings. */
  enabledPlugins?: Readonly<Record<string, boolean>>
}

/** Parsed JSON, `undefined` for a missing file. Throws for a file that exists and cannot be read or
 *  parsed: an unknown input makes the whole print unknown, never an empty one. */
export type JsonReader = (path: string) => Promise<unknown>

interface ConfigPaths { global: string; userSettings: string; plugins: string }

/** Where Claude Code keeps its own files for this environment. With `CLAUDE_CONFIG_DIR` set, the
 *  global `.claude.json` lives inside that directory (seen in the probe's lab configs). Null for a
 *  relative value: what it resolves against is not known here. */
export function configPaths(env: McpLane['env'], home = homedir()): ConfigPaths | null {
  const dir = env.CLAUDE_CONFIG_DIR
  if (!dir) return { global: join(home, '.claude.json'), userSettings: join(home, '.claude', 'settings.json'), plugins: join(home, '.claude', 'plugins') }
  if (!isAbsolute(dir)) return null
  return { global: join(dir, '.claude.json'), userSettings: join(dir, 'settings.json'), plugins: join(dir, 'plugins') }
}

/** The key Claude Code files this lane's project under in `.claude.json`: the main checkout's path
 *  when `cwd` is a linked worktree (verified in the probe), else `cwd`. Read from the `.git` file and
 *  the `commondir` it points at; any surprise falls back to `cwd`. */
export async function projectKeyFor(cwd: string, readText: (p: string) => Promise<string | null>): Promise<string> {
  try {
    const dotGit = await readText(join(cwd, '.git'))
    const m = dotGit ? /^gitdir:\s*(.+)$/m.exec(dotGit) : null
    if (!m) return cwd
    const gitDir = resolve(cwd, m[1].trim())
    const common = (await readText(join(gitDir, 'commondir')))?.trim()
    if (!common) return cwd
    const commonDir = resolve(gitDir, common)
    return basename(commonDir) === '.git' ? dirname(commonDir) : cwd
  } catch {
    // `.git` is a directory (a plain checkout) or unreadable.
    return cwd
  }
}

/** `${VAR}` and `${VAR:-default}` in every string, as Claude Code expands them. A variable that is
 *  unset and has no default stays as written. */
export function expandVars(v: unknown, env: McpLane['env']): unknown {
  if (typeof v === 'string') {
    return v.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (whole, name: string, dflt: string | undefined) => {
      const val = env[name]
      if (val !== undefined && (val !== '' || dflt === undefined)) return val
      return dflt !== undefined ? dflt : whole
    })
  }
  if (Array.isArray(v)) return v.map((x) => expandVars(x, env))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expandVars(x, env)]))
  return v
}

/** JSON with object keys sorted, so equal entries hash equal whatever order the file wrote them in. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

/** Per-process key. The hashes are only compared within one run, and a keyed hash of an entry that
 *  holds a token is no use to anyone who reads it. */
const PROCESS_KEY = randomBytes(32)

function hashOf(v: unknown, key: Buffer): string {
  return createHmac('sha256', key).update(stableStringify(v)).digest('hex').slice(0, 16)
}

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {})
const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
/** Server entries only: an MCP entry is an object. */
const servers = (v: unknown): Array<[string, Obj]> => Object.entries(obj(v)).filter((e): e is [string, Obj] => !!e[1] && typeof e[1] === 'object' && !Array.isArray(e[1]))

export interface PrintOptions {
  home?: string
  managedPath?: string
  key?: Buffer
}

/** The lane's servers, by name, from files only. Null when any input is unknown: a relative config
 *  dir, or a file that exists and cannot be read or parsed. Throws only if `read` does. */
export async function computeMcpPrint(lane: McpLane, projectKey: string, read: JsonReader, o: PrintOptions = {}): Promise<McpPrint | null> {
  const paths = configPaths(lane.env, o.home)
  if (!paths) return null
  const key = o.key ?? PROCESS_KEY
  const worktree = projectKey !== lane.cwd

  const global = obj(await read(paths.global))
  const project = obj(obj(global.projects)[projectKey])
  const mcpJson = obj(await read(join(lane.cwd, '.mcp.json')))
  // Highest precedence first. The overlay is the lane's own `--settings` file.
  const settingsPaths = [
    o.managedPath ?? MANAGED_SETTINGS_PATH,
    join(lane.cwd, '.claude', 'settings.local.json'),
    join(lane.cwd, '.claude', 'settings.json'),
    ...(worktree ? [join(projectKey, '.claude', 'settings.local.json'), join(projectKey, '.claude', 'settings.json')] : []),
    paths.userSettings,
  ]
  const settings = (await Promise.all(settingsPaths.map(read))).map(obj)
  const layers: Obj[] = [settings[0], lane.enabledPlugins ? { enabledPlugins: lane.enabledPlugins } : {}, ...settings.slice(1)]

  const union = (k: string, extra: unknown = undefined) => new Set([...layers.flatMap((s) => names(s[k])), ...names(extra)])
  const enabledMcpjson = union('enabledMcpjsonServers', project.enabledMcpjsonServers)
  const disabledMcpjson = union('disabledMcpjsonServers', project.disabledMcpjsonServers)
  const enableAll = layers.some((s) => s.enableAllProjectMcpServers === true) || project.enableAllProjectMcpServers === true
  const disabledHere = new Set(names(project.disabledMcpServers))

  // Policy lists by server name. An entry that names a command or URL instead cannot be decided from
  // a name, so a list holding one is not applied: no guess, in either direction.
  const policy = (k: string): Set<string> | null => {
    const entries = layers.flatMap((s) => (Array.isArray(s[k]) ? s[k] as unknown[] : []))
    if (!layers.some((s) => Array.isArray(s[k]))) return null
    const byName = entries.map((e) => obj(e).serverName)
    return byName.every((n) => typeof n === 'string') ? new Set(byName as string[]) : null
  }
  const denied = policy('deniedMcpServers')
  const allowed = policy('allowedMcpServers')
  const policyOff = (name: string) => !!denied?.has(name) || (!!allowed && !allowed.has(name))

  const out: McpPrint = {}
  const put = (name: string, entry: unknown, scope: McpScope, state: McpServerState) => {
    out[name] = { hash: hashOf(entry, key), scope, state }
  }

  // User, project and local scopes share one namespace; the whole entry of the first in
  // local > project > user wins (docs), preferring one that is on.
  const scoped: Array<[McpScope, Array<[string, Obj]>]> = [
    ['local', servers(project.mcpServers)],
    ['project', servers(mcpJson.mcpServers)],
    ['user', servers(global.mcpServers)],
  ]
  const stateOf = (scope: McpScope, name: string): McpServerState => {
    if (policyOff(name) || disabledHere.has(name)) return 'off'
    if (scope !== 'project') return 'on'
    if (disabledMcpjson.has(name)) return 'off'
    return enableAll || enabledMcpjson.has(name) ? 'on' : 'pending'
  }
  const allNames = new Set(scoped.flatMap(([, list]) => list.map(([n]) => n)))
  for (const name of [...allNames].sort()) {
    const candidates = scoped
      .map(([scope, list]) => ({ scope, entry: list.find(([n]) => n === name)?.[1] }))
      .filter((c): c is { scope: McpScope; entry: Obj } => !!c.entry)
      .map((c) => ({ ...c, state: stateOf(c.scope, name) }))
    const win = candidates.find((c) => c.state === 'on') ?? candidates[0]
    put(name, expandVars(win.entry, lane.env), win.scope, win.state)
  }

  // Plugins: enabled by the highest layer that names them.
  const enabled = new Map<string, boolean>()
  for (const s of [...layers].reverse()) {
    for (const [id, on] of Object.entries(obj(s.enabledPlugins))) enabled.set(id, on === true)
  }
  const installed = obj(obj(await read(join(paths.plugins, 'installed_plugins.json'))).plugins)
  for (const id of [...enabled.keys()].sort()) {
    if (!enabled.get(id)) continue
    const rows = Array.isArray(installed[id]) ? (installed[id] as unknown[]).map(obj) : []
    const row = rows.find((r) => r.projectPath === projectKey || r.projectPath === lane.cwd)
      ?? rows.find((r) => r.scope === 'user') ?? rows[0]
    const installPath = row?.installPath
    if (typeof installPath !== 'string' || !isAbsolute(installPath)) continue
    const fromMcpJson = obj(await read(join(installPath, '.mcp.json')))
    // A plugin's `.mcp.json` is either `{ mcpServers: {...} }` or the map itself (both are in the
    // official marketplace).
    const listed = [
      ...servers(fromMcpJson.mcpServers && typeof fromMcpJson.mcpServers === 'object' ? fromMcpJson.mcpServers : fromMcpJson),
      ...servers(obj(await read(join(installPath, '.claude-plugin', 'plugin.json'))).mcpServers),
    ]
    const plugin = id.split('@')[0]
    const env = { ...lane.env, CLAUDE_PLUGIN_ROOT: installPath }
    for (const [server, entry] of listed) {
      const name = `plugin:${plugin}:${server}`
      if (out[name]) continue
      const state: McpServerState = policyOff(server) || disabledHere.has(name) ? 'off' : 'on'
      put(name, { entry: expandVars(entry, env), version: row.version ?? null, installPath }, 'plugin', state)
    }
  }
  return out
}

export interface McpFs {
  /** Null for a missing path. Throws for anything else. */
  stat: (p: string) => Promise<{ mtimeMs: number; size: number } | null>
  readText: (p: string) => Promise<string | null>
}

const missing = (e: unknown) => {
  const code = (e as NodeJS.ErrnoException)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export const defaultMcpFs: McpFs = {
  stat: async (p) => {
    try { const s = await stat(p); return { mtimeMs: s.mtimeMs, size: s.size } } catch (e) { if (missing(e)) return null; throw e }
  },
  readText: async (p) => {
    try { return await readFile(p, 'utf8') } catch (e) { if (missing(e)) return null; throw e }
  },
}

interface Cached { sig: string; value?: unknown; bad?: true }

export interface McpWatcherOptions extends PrintOptions {
  /** The live lanes (not scratch shells), read per poll. */
  lanes: () => McpLane[]
  /** Every live lane's current print, sent when any of them changed. */
  onChange: (prints: Record<string, McpPrint | null>) => void
  fs?: McpFs
}

/** Re-stats the inputs about once a minute and re-reads only a file whose mtime or size moved, so
 *  the constant `.claude.json` rewrites cost one parse and nothing else. */
export class McpConfigWatcher {
  private readonly files = new Map<string, Cached>()
  private readonly keys = new Map<string, Promise<string>>()
  private readonly fs: McpFs
  private current: Record<string, McpPrint | null> = {}
  private laneIds = ''
  private timer: ReturnType<typeof setInterval> | null = null
  private inflight: Promise<void> | null = null
  /** Paths read during a full pass; the rest (a closed lane's files) are dropped after it. */
  private used: Set<string> | null = null

  constructor(private readonly o: McpWatcherOptions) {
    this.fs = o.fs ?? defaultMcpFs
  }

  /** The last prints sent, for a renderer that (re)loads after an event went out. */
  prints(): Record<string, McpPrint | null> {
    return this.current
  }

  /** One lane's print now. Null when unknown. */
  async printFor(lane: McpLane): Promise<McpPrint | null> {
    try {
      return await computeMcpPrint(lane, await this.projectKey(lane.cwd), (p) => this.readJson(p), this.o)
    } catch {
      return null
    }
  }

  /** Compare now. Concurrent callers share one pass. */
  poll(): Promise<void> {
    if (!this.inflight) this.inflight = this.pass().finally(() => { this.inflight = null })
    return this.inflight
  }

  start(intervalMs = MCP_CONFIG_POLL_MS): void {
    if (this.timer) return
    this.timer = setInterval(() => { void this.poll() }, intervalMs)
  }

  stop(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null }
  }

  private projectKey(cwd: string): Promise<string> {
    let k = this.keys.get(cwd)
    if (!k) { k = projectKeyFor(cwd, (p) => this.fs.readText(p)); this.keys.set(cwd, k) }
    return k
  }

  private async sigOf(p: string): Promise<string> {
    const st = await this.fs.stat(p)
    return st ? `${st.mtimeMs}:${st.size}` : 'missing'
  }

  private async readJson(p: string): Promise<unknown> {
    this.used?.add(p)
    const sig = await this.sigOf(p)
    const cached = this.files.get(p)
    if (cached && cached.sig === sig) {
      if (cached.bad) throw new Error('unreadable')
      return cached.value
    }
    if (sig === 'missing') { this.files.set(p, { sig }); return undefined }
    try {
      const text = await this.fs.readText(p)
      const value = text === null ? undefined : JSON.parse(text) as unknown
      this.files.set(p, { sig, value })
      return value
    } catch {
      // Half-written or unreadable: unknown until its mtime moves again.
      this.files.set(p, { sig, bad: true })
      throw new Error('unreadable')
    }
  }

  private async moved(): Promise<boolean> {
    for (const [p, c] of this.files) {
      try { if ((await this.sigOf(p)) !== c.sig) return true } catch { return true }
    }
    return false
  }

  private async pass(): Promise<void> {
    const lanes = this.o.lanes()
    const ids = lanes.map((l) => l.id).sort().join('\n')
    if (ids === this.laneIds && !(await this.moved())) return
    this.laneIds = ids
    const next: Record<string, McpPrint | null> = {}
    this.used = new Set()
    try {
      for (const lane of lanes) next[lane.id] = await this.printFor(lane)
      for (const p of [...this.files.keys()]) if (!this.used.has(p)) this.files.delete(p)
    } finally {
      this.used = null
    }
    if (stableStringify(next) === stableStringify(this.current)) return
    this.current = next
    this.o.onChange(next)
  }
}
