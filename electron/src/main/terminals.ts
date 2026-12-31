// The pty layer — the one piece of the backend this shell implements for real.
//
// Mirrors `src-tauri/src/lib.rs` (`terminal_spawn` / `pump_pty` / `PtyManager`) closely
// enough that the UNMODIFIED `TerminalPane` cannot tell the difference: same `$SHELL -ilc`
// launch, same env, same base64 transport, same retained-history cap, and the same
// DEFERRED LAUNCH — the pty is not exec'd until the pane has fitted and told us its real
// grid size, because Claude Code wraps its output to the pty width at startup and never
// reflows it.
//
// node-pty makes the deferred half CLEANER than the Rust original rather than harder:
// `pty.spawn` takes cols/rows, so "open now, exec later" is just "don't call spawn yet",
// with no pending master/slave pair to hold open.
import { spawn as ptySpawn, type IPty } from 'node-pty'
import { randomUUID } from 'node:crypto'
import { loginShell } from './login-shell'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { buildArgs, mcpConfigArg } from '../../../src/renderer/lib/launch-args'
import { app } from 'electron'
import {
  reapTree, snapshotPs, sweepTagged, descendantsOf, selfPgidFrom, laneStrays, expandStrays,
  abandonedLaneRows,
  type PsRow, type TaggedRow,
} from './reap'
import { claimLease, releaseLease, loadLeases } from './leases'
import { isPortLive, isPortFree, retryScanWithoutV6, beginPortScan } from './port-probe'
import { allocateCdpPort, cdpLaunchNote, isElectronProject } from './preview-cdp-port'
import { attributePort, evidenceSnapshot, ownDeepPids, type SessionPort } from './port-attribution'
import { allocatePort, shouldReleaseCwdPort, provesOwnServer, waitForFree, waitsForPreviousPort, DEV_SERVER_RE, OPERATOR_BINARY_RE, type PreviousPort } from './port-alloc'
import { writeSessionSettings, writeSessionNote, type SkillMode } from './session-settings'
import { prepareHeavySlots } from './heavy-slots'
import { shellQuote } from './shell-quote'
import { OutputBatcher } from './pty-batch'
import type { KeptOutput } from './lane-capture'
import { portRangesFor, type PortRanges } from './port-ranges'
import { operatorDir } from './store'
import type { McpLane } from './mcp-config'
import type { McpPrint } from '../../../src/shared/types'

/** Same cap as `HISTORY_CAP` in lib.rs — 256KB of retained output per pty, replayed when a
 *  pane re-attaches after a renderer reload. Trimmed with the same hysteresis (let it reach
 *  2× then drain back to 1×) so the O(n) front-drain is rare during heavy streaming. */
const REPLAY_CAP = 256 * 1024

/** How much output is kept per pty in all, for a lane output capture (lane-capture.ts). What the replay
 *  window drops moves to `older` as one block of about 256KB, and the oldest block goes once the rest
 *  still holds this much, so a busy lane keeps between 2MB and about 2.5MB. It is not replayed: a reload
 *  writes the same 256 to 512KB into the pane as before. */
const HISTORY_CAP = 2 * 1024 * 1024

/** How long we wait for the pane's `terminalStart` before launching anyway, so a race or an
 *  older renderer can't leave a session dark. Idempotent with the explicit call. */
const DEFERRED_LAUNCH_FALLBACK_MS = 3000

/** Fallback pty size when the frontend can't measure — the historical 100×30 from lib.rs. */
const DEFAULT_COLS = 100
const DEFAULT_ROWS = 30

export interface SpawnOptions {
  cwd: string
  /** Claude Code CLI args, built by the renderer's own `buildArgs`. */
  args: string[]
  sessionId: string
  tuiMode: 'default' | 'fullscreen'
  colorScheme: 'light' | 'dark'
  orchestrationNote?: string | null
  cols?: number
  rows?: number
  /** Config env resolved from the project layer (S3). Values only — a secret's value never
   *  reaches here, and never reaches the settings file. */
  env?: Record<string, string>
  /** Tombstoned names: masked, so they must be DELETED from the inherited environment. The
   *  settings file cannot express "unset" — a key with any value is a key that gets set — so
   *  the pty env is the only place this can be honoured. */
  unsetEnv?: string[]
  skillOverrides?: Record<string, SkillMode>
  enabledPlugins?: Record<string, boolean>
  /** WHO THIS LANE IS, exported into its environment so `--mcp-serve` can stamp a report without
   *  guessing. Terminal ids repeat across app runs and projects, so the `sessions.json` lookup
   *  they used to be resolved through picked the wrong row — see `resolveCaller`. */
  projectId?: string | null
  roleId?: string | null
  /** Expose this lane to Claude Code's Remote Control (the Claude phone app). Written into the
   *  session settings file EXPLICITLY, false included — see `buildSessionSettings`. */
  remoteControl?: boolean
  /** The Claude Code version this lane launches on, resolved by main just before the spawn (see
   *  claude-version.ts). Only recorded and reported back, so the renderer can tell a lane running
   *  an older binary than the one installed now. */
  claudeVersion?: string | null
  /** The renderer's durable key for this lane (`SavedSession.key`). Recorded in last-run.json so
   *  the next boot can name the lanes this run had (last-run.ts). Absent for a plain shell. */
  laneKey?: string
}

interface Managed {
  id: string
  /** See `SpawnOptions.laneKey`. */
  laneKey?: string
  projectId?: string
  /** ISO time `spawn()` was called, for last-run.json's oldest-first order. */
  startedAt?: string
  cwd: string
  /** Claude session uuid — the durable key the dev-port lease is filed under. */
  sessionId?: string
  pty: IPty | null
  /** Set while the pty is open but the command has not been exec'd (deferred launch). */
  pending: { spawn: (cols: number, rows: number) => void; timer: NodeJS.Timeout } | null
  /** The replay window: the newest output, as it was sent. */
  history: Buffer[]
  historyBytes: number
  /** Output from before the replay window, oldest first, kept for a capture only. */
  older: Buffer[]
  olderBytes: number
  /** A block of `older` was dropped, so what is kept does not start at the lane's first byte. */
  olderDropped: boolean
  /** All output so far: received from the pty, and sent on (the rest waits in `out`). */
  receivedBytes: number
  sentBytes: number
  /** Each size the pty printed at and how much output had arrived when it was set, for a capture. One entry
   *  for any number of sizes with no output between them. `pruneSizes` drops those older than the kept
   *  output: at the next size, and when a capture reads them. */
  sizes: Array<{ at: number; cols: number; rows: number; received: number }>
  devPort?: number
  /** Chrome DevTools Protocol port for an Electron project's app (preview-cdp-port.ts). */
  cdpPort?: number
  /** Ports seen in this session's OWN output (dev-server banners). */
  sniffedPorts: Set<number>
  /** Claude Code version at spawn — see `SpawnOptions.claudeVersion`. */
  claudeVersion: string | null
  /** The MCP servers its configuration named at spawn (mcp-config.ts), set by `setMcpServers`.
   *  Undefined until then; null when it could not be read. */
  mcpServers?: McpPrint | null
  /** What the MCP print is computed from: the pty's environment and the lane's own plugin layer.
   *  Lanes only; a scratch shell has neither, which keeps it out of `mcpLanes`. Never logged. */
  mcpInput?: { env: Readonly<Record<string, string | undefined>>; enabledPlugins?: Readonly<Record<string, boolean>> }
  /** The roster lane it was launched for, when it was one — names it in refusals. */
  roleId?: string
  /** ms of the last pty chunk, for `activeWithin`. */
  lastActivityAt?: number
  /** ms of the last write that carried a Return, for `submittedWithin`. */
  lastSubmitAt?: number
  /** Output waiting to be sent to the renderer — see `pty-batch.ts`. `history` is fed from the
   *  same flush, so it always equals what has been sent and a re-attach cannot replay bytes that
   *  are about to arrive live. */
  out: OutputBatcher
  exited: boolean
  /** It exited without Operator killing it (the agent quit, or it crashed). Reported by `list()`
   *  so a renderer that reloads after the exit still knows it. */
  selfExit?: boolean
  /** A reap is in flight. `kill()` now runs for up to the grace period before it does its
   *  bookkeeping, so the map entry is still present in that window and a second `kill(id)` —
   *  the frontend closes a lane and then the project containing it — would otherwise signal the
   *  same tree twice and double-free the port. */
  killing?: Promise<void>
}

type DataSink = (id: string, base64: string) => void
/** A lane entered or left the table (spawn, exit, kill). Read by last-run.ts. */
type LanesChangedSink = () => void
/** `selfExit` = the process ended without Operator killing it (the agent quit, or it crashed).
 *  `laneCwd` is the directory a LANE was spawned in; undefined for a plain shell. */
type ExitSink = (id: string, exitCode: number, signal: number, selfExit: boolean, laneCwd?: string) => void

/** The windows this process hands out: the installed app's, or a dev instance's (port-ranges.ts).
 *  Read per allocation, not at import: `app.isPackaged` and OPERATOR_DIR are what they are at run time. */
export function activePortRanges(): PortRanges {
  return portRangesFor({ isPackaged: app.isPackaged, operatorDir: operatorDir(), defaultOperatorDir: join(homedir(), '.operator') })
}

export class TerminalManager {
  private readonly terminals = new Map<string, Managed>()
  /** Scratch shells by owner (the renderer's lane key): one per session, kept while the sheet that
   *  shows it is hidden or unmounted. See `attachShell`. */
  private readonly shells = new Map<string, string>()
  private readonly portsByCwd = new Map<string, number>()
  /** The dev port each Claude session last had, by session id, recorded when its lane ends (or read
   *  from the previous run's last-run.json). A restart, a wake or a resume spawns with the same
   *  session id (`--resume`), and asks for this port first (`allocatePort` `prefer`). */
  private readonly previousPorts = new Map<string, PreviousPort>()
  /** Previous ports a restart in place is waiting on, outside the allocation chain. Every other
   *  allocation skips them (`PortAllocDeps.held`), so the wait cannot lose the port to another lane. */
  private readonly heldPorts = new Set<number>()
  private next = 0

  constructor(private readonly onData: DataSink, private readonly onExit: ExitSink, private readonly onLanesChanged: LanesChangedSink = () => {}) {}

  /** `t<n>` for a lane (`t0`, `t1`, …, the scheme the renderer's saved sessions key on), `sh<n>` for a scratch shell. The renderer tells them apart by the prefix:
   *  after a reload it re-attaches every live `t` pty as a lane tab and leaves `sh` ones to their
   *  sheet (DashboardView, lib/idle-suspend `spawnStampsFromList`). */
  private nextId(prefix: 't' | 'sh' = 't'): string {
    return `${prefix}${this.next++}`
  }

  /** Keyed by CWD, not by terminal id: lanes in the same directory serve identical code, so
   *  the second lane joins the first's server rather than starting a redundant one.
   *
   *  The DECISION lives in `port-alloc.ts`, pure over the three probes below, because it is the
   *  part with branches worth testing and this class needs a pty and an Electron `app` to exist
   *  at all. What is left here is supplying reality: a real bind, the real lease file, and the
   *  real process table. */
  private async allocPort(cwd: string, prev?: PreviousPort): Promise<{ port?: number; shared: boolean }> {
    const prefer = prev?.port
    // A RESTART IN PLACE WAITS for its previous port, since its own server may still be exiting; it
    // waits HERE, before joining the chain, so later spawns are not held up behind it. The port is
    // held aside meanwhile: other allocations skip it. It is let go at this lane's turn in the chain,
    // where nothing else is allocating, so it cannot change hands in between. Every other resume
    // gets one bind check inside the chain (`allocatePort`).
    const hold = prefer !== undefined && waitsForPreviousPort(prev) && !this.heldPorts.has(prefer)
    if (hold) {
      this.heldPorts.add(prefer)
      await waitForFree(prefer, isPortFree).catch(() => false)
    }
    // SERIALIZED, and this is the one thing making the decision async cost us. The old scan was
    // synchronous, so "pick a port" and "record it" could not be interleaved. Now there are
    // awaits between them — a lease read and a bind per candidate — and two lanes launching at
    // once (open a project, click Start all) would both scan the same window, both find the same
    // first free port, and both take it, which is the collision this whole change is about.
    //
    // A promise chain rather than a lock: each allocation waits for the previous one to have
    // WRITTEN its reservation into `portsByCwd`, which is what makes the next scan see it. The
    // `catch` keeps one failed allocation from wedging every later launch.
    const run = this.allocGate.then(() => {
      if (hold) this.heldPorts.delete(prefer)
      return this.allocPortLocked(cwd, prefer)
    })
    this.allocGate = run.then(() => undefined, () => undefined)
    return run
  }

  private allocGate: Promise<unknown> = Promise.resolve()

  private async allocPortLocked(cwd: string, prefer?: number): Promise<{ port?: number; shared: boolean }> {
    const { port, displaced, shared } = await allocatePort(cwd, this.portsByCwd, {
      isFree: isPortFree,
      leased: async () => new Set((await loadLeases()).map((l) => l.devPort)),
      sharedHolderIsOurs: (p) => this.sharedHolderIsOurs(cwd, p),
      onEmptyScan: retryScanWithoutV6,
      beginScan: beginPortScan,
      range: activePortRanges().dev,
      held: () => this.heldPorts,
    }, prefer)
    if (displaced !== undefined) {
      // Visible on purpose. This is the 2026-09-05 failure being caught rather than repeated —
      // a stranger holding a port we had already promised to a cwd.
      console.error(
        `[ports] ${cwd}: reservation ${displaced} is held by a server that is not ours; ` +
        `allocated ${port ?? 'none'} instead`,
      )
    }
    return { port, shared: shared === true }
  }

  /** Is the server on this cwd's reserved port one WE started?
   *
   *  The same inference `attributePort` makes for the preview, and it has to be: the env tag
   *  alone proves nothing, because `OPERATOR_DEV_PORT` is set on the pty itself and so the
   *  lane's own shell and its `claude` child carry it forever, dev server or no dev server. The
   *  claimant must therefore be DEEPER than `claude` — something a lane actually started.
   *
   *  Fails CLOSED. If the process table cannot be read, we do not know the holder is ours, and
   *  handing the lane a port on the strength of an unanswered question is the bug. */
  private async sharedHolderIsOurs(cwd: string, port: number): Promise<boolean> {
    try {
      // The SAME 3s-cached snapshot the preview's attribution polls on, rather than a fresh
      // `ps -E` pair per allocation — that form dumps every process's environment, and a lane
      // launch should not pay for it twice.
      const { psRows } = await evidenceSnapshot()
      const leasedPorts = new Set((await loadLeases()).map((l) => l.devPort))
      const holders = [...this.terminals.values()].filter((o) => !o.exited && o.cwd === cwd && o.devPort === port)
      for (const sibling of holders) {
        if (provesOwnServer(port, {
          ps: psRows,
          shellPid: sibling.pty?.pid,
          leasedPorts,
          reservationHolders: holders.length,
        })) return true
      }
      return false
    } catch {
      // Fails closed: not knowing is not the same as knowing it is ours, and the cost of the
      // wrong answer here is one project's lane pointed at another project's server.
      return false
    }
  }

  /** Build the login-shell command line exactly as `terminal_spawn` does. The `-ilc` form is
   *  not incidental: Claude Code is usually on a PATH that only an interactive login shell
   *  sets up, and dropping to a bare exec is how a build "can't find claude" while the real
   *  app can. */
  private async buildCommand(o: SpawnOptions): Promise<{ shell: string; argv: string[]; env: NodeJS.ProcessEnv; devPort?: number; cdpPort?: number; id: string }> {
    const id = this.nextId()
    // A resumed session asks for the port it had, so its conversation and its system prompt agree.
    const prev = o.sessionId ? this.previousPorts.get(o.sessionId) : undefined
    const { port: devPort, shared: sharedPort } = await this.allocPort(o.cwd, prev)
    const cdpPort = await this.allocCdpPort(o.cwd)
    // S0 — a settings FILE, not an inline JSON string.
    //
    // The inline form (`--settings {"tui":"default"}`) works for exactly one scalar and nothing
    // else: env blocks, skill overrides and plugin toggles are objects, and a growing JSON
    // literal inside an `-ilc` command line is one quoting bug away from a lane that will not
    // start. The file is also the only form the user can read afterwards to see what a lane was
    // actually given. `--settings` MERGES at highest precedence (verified, not assumed — see
    // session-settings.ts), so writing only our keys does not drop the user's global model or
    // permissions.
    //
    // The fallback to the inline form is deliberate: an unwritable settings directory must cost
    // a lane its env block, never its launch.
    //
    // The hook that limits heavy runs across lanes (heavy-slots.ts). Its bundle is written next to this one
    // (scripts/build-main.mjs), packaged or not. Left out when it is missing.
    const heavyEntry = join(__dirname, 'heavy-run-hook.cjs')
    const hooks = existsSync(heavyEntry) ? prepareHeavySlots(process.execPath, heavyEntry) : null
    const settingsPath = writeSessionSettings(o.sessionId, {
      tui: o.tuiMode,
      env: o.env,
      skillOverrides: o.skillOverrides,
      enabledPlugins: o.enabledPlugins,
      // `?? false` and not `|| undefined`: leaving the key out inherits Claude Code's org
      // default, which is currently auto-ON, and that is exactly the behaviour being fixed.
      remoteControlAtStartup: o.remoteControl ?? false,
      ...(hooks ? { hooks } : {}),
    })
    const prefix = ['claude', '--settings', settingsPath ?? JSON.stringify({ tui: o.tuiMode })]
    const notes: string[] = []
    if (devPort) {
      // THE CONTRACT, and it is only worth stating to the extent `allocPort` makes it true —
      // which is different for a fresh port and a shared one, so the two say different things.
      //
      // A FRESH port was bind-checked against both loopbacks a moment ago and no lease claims it,
      // so "verified free" is a fact. A SHARED port is a sibling lane's reservation in the same
      // directory: it is either unbound or provably served by that sibling (see `provesOwnServer`,
      // which fails closed), and "provably" is still not "verified free at this instant" — the
      // sibling may start its server a second from now. Claiming otherwise is what the review
      // caught: the old hint asserted a verification the shared path had not done, and the agent
      // was told to trust it.
      //
      // Neither version asks the agent to identify a port's holder. `lsof -i :PORT` is how you
      // would, and it fires a macOS TCC prompt per inspected process.
      notes.push(
        sharedPort
          ? `Operator reserved localhost port ${devPort} for this session; start any dev server `
            + `on exactly that port (pass --port ${devPort}, or read it from the PORT env var). `
            + `Another session in this same directory shares this reservation and may already be `
            + `serving the same code on it — if something answers on ${devPort}, use it rather `
            + `than starting a second. Do not try to identify the process holding a port.`
          : `Operator reserved localhost port ${devPort} for this session; start any dev server `
            + `on exactly that port (pass --port ${devPort}, or read it from the PORT env var). `
            + `Operator verified the port was free when this session started, so nothing should `
            + `be answering on it yet. Do not try to identify the process holding a port.`,
      )
    }
    if (cdpPort) notes.push(cdpLaunchNote(cdpPort))
    if (o.orchestrationNote?.trim()) notes.push(o.orchestrationNote.trim())
    if (notes.length) prefix.push('--append-system-prompt', notes.join('\n\n'))
    // Kept beside the settings file so the lane's instructions can be read from the app.
    if (o.sessionId) writeSessionNote(o.sessionId, notes.join('\n\n'))

    // THE ARTIFACT PLANE, wired for real this time.
    //
    // The comment that used to sit here said the `--mcp-config` flag "is wired now — see
    // mcp-serve.ts and the --mcp-serve branch in index.ts". That was true about the SERVER and
    // false about the client: nothing ever built the flag, so `operator__report` was in no lane's
    // tool list from the day the Electron shell shipped. `dev/results/agent-comms-audit.md`
    // measured it — 0 of 13 live lanes had the flag, 0 calls in any transcript, and the store's
    // last write was the day the launch path changed hands.
    //
    // PACKAGED VS DEV is the whole subtlety. `process.execPath` in the packaged app is the
    // Operator binary and `--mcp-serve` alone is enough. In dev it is the `electron` binary,
    // which needs the app directory as argv[1] or it opens an empty shell and answers nothing.
    // `app.isPackaged` is the only thing that can tell those apart, so the branch lives here
    // rather than inside the pure arg builder.
    //
    // AS PLAIN NODE when the server's own bundle is there (it is in every build since
    // 2026-12-04). The same path works packaged and in dev: `getAppPath()` is `app.asar` in one
    // and the `electron/` directory in the other. A build without the bundle keeps the old form.
    const mcpScript = join(app.getAppPath(), 'out', 'main', 'mcp-serve.cjs')
    prefix.push('--mcp-config', mcpConfigArg(process.execPath, app.isPackaged ? undefined : app.getAppPath(), existsSync(mcpScript) ? mcpScript : undefined))

    const inner = [...prefix, ...o.args].map(shellQuote).join(' ')
    const shell = loginShell()
    const env: NodeJS.ProcessEnv = { ...stripNestedSessionEnv(process.env) }
    env.OPERATOR_TERMINAL_ID = id
    // WHICH Operator spawned this lane. Inherited by every descendant, so a next-launch sweep
    // can tell a survivor of a DEAD Operator (reap it) from a lane belonging to an instance
    // running right now (leave it strictly alone) — the distinction that makes the boot reap
    // safe at all. A live sweep of this machine found the running `Operator.app` ITSELF carrying
    // `OPERATOR_TERMINAL_ID` (it had been launched from a tagged shell), so "tagged" alone is
    // not evidence of an orphan. Nothing reads this at runtime; it exists to be found in `ps -E`.
    env.OPERATOR_APP_PID = String(process.pid)
    // WHOSE LANE THIS IS. Read by `mcp-serve.ts` to stamp `report` / `task_status` rows. The
    // terminal id alone could not answer it: ids restart at `t0` each run while `sessions.json`
    // is durable, so one id matches several rows and the first was taken — which is how a review
    // of `operator` was filed under `uwazi-app`. Stated at spawn, where it is known for certain.
    if (o.projectId) env.OPERATOR_PROJECT_ID = o.projectId
    if (o.roleId) env.OPERATOR_ROLE_ID = o.roleId
    // WHERE THIS LANE RUNS, stated at spawn like the two above. `worktree_done` removes the
    // caller's own worktree and takes no path argument, so the directory has to come from here,
    // not from the agent and not from the MCP process's cwd (which a `cd` does not reach).
    env.OPERATOR_LANE_CWD = o.cwd
    if (devPort) {
      env.OPERATOR_DEV_PORT = String(devPort)
      env.PORT = String(devPort)
    }
    if (cdpPort) env.OPERATOR_CDP_PORT = String(cdpPort)
    // The project's own variables, onto the pty as well as into the settings file. The file is
    // what Claude Code reads for its own subprocesses; the pty env is what the lane's SHELL
    // sees, which is where a user checks with `env | grep`. Set BEFORE the terminal-capability
    // block below so the names Operator manages still win — the denylist should already have
    // refused those at the UI, and this is the backstop for a hand-edited store.
    for (const [k, v] of Object.entries(o.env ?? {})) env[k] = v
    // Tombstones, honoured the only way they can be.
    for (const k of o.unsetEnv ?? []) delete env[k]
    env.FORCE_COLOR = '1'
    env.TERM = 'xterm-256color'
    env.COLORTERM = 'truecolor'
    // bg 0 = dark terminal, 15 = light — Claude's fallback when it can't OSC-query us.
    env.COLORFGBG = o.colorScheme === 'light' ? '0;15' : '15;0'
    // Claude gates its inline prompt suggestions on recognising the host terminal.
    env.TERM_PROGRAM = 'iTerm.app'
    return { shell, argv: ['-ilc', inner], env, devPort, cdpPort, id }
  }

  async spawn(o: SpawnOptions): Promise<{ terminalId: string; cwd: string; claudeVersion: string | null }> {
    const { shell, argv, env, devPort, cdpPort, id } = await this.buildCommand(o)
    const cols = clamp(o.cols, 20, 500) ?? DEFAULT_COLS
    const rows = clamp(o.rows, 5, 200) ?? DEFAULT_ROWS

    const managed: Managed = { id, laneKey: o.laneKey, projectId: o.projectId ?? undefined, startedAt: new Date().toISOString(), cwd: o.cwd, sessionId: o.sessionId, pty: null, pending: null, history: [], historyBytes: 0, older: [], olderBytes: 0, olderDropped: false, receivedBytes: 0, sentBytes: 0, sizes: [], devPort, cdpPort, sniffedPorts: new Set(), claudeVersion: o.claudeVersion ?? null, roleId: o.roleId ?? undefined, out: this.outputFor(() => managed), exited: false, mcpInput: { env, enabledPlugins: o.enabledPlugins } }
    this.terminals.set(id, managed)
    if (cdpPort) this.cdpReserving.delete(cdpPort)

    const launch = (c: number, r: number) => {
      if (managed.pty || managed.exited) return
      if (managed.pending) { clearTimeout(managed.pending.timer); managed.pending = null }
      const p = ptySpawn(shell, argv, { name: 'xterm-256color', cols: c, rows: r, cwd: o.cwd, env: env as Record<string, string> })
      managed.pty = p
      this.noteSize(managed, c, r)
      // The lease goes to disk HERE, not at `spawn()`: until the pty is exec'd there is no tree
      // to orphan. Not awaited — a lane must not wait on a file write to start, and the only
      // reader is the next boot.
      if (devPort && o.sessionId) {
        void claimLease({
          sessionId: o.sessionId, terminalId: id, devPort, cwd: o.cwd,
          shellPid: p.pid, appPid: process.pid, startedAt: new Date().toISOString(),
        })
      }
      // The transport is base64 all the way, matching `TerminalDataPayload`. `chunk` is already a
      // decoded string: node-pty's default `encoding: 'utf8'` puts a StringDecoder on the pty
      // socket, and that decoder holds back a multibyte character split across two reads until
      // the rest arrives. So `Buffer.from(chunk, 'utf8')` gives back the original bytes for any
      // valid UTF-8, and only invalid sequences come out as U+FFFD, which is what the renderer's
      // TextDecoder would have made of them too.
      p.onData((chunk) => {
        managed.lastActivityAt = Date.now()
        const buf = Buffer.from(chunk, 'utf8')
        managed.receivedBytes += buf.length
        managed.out.push(buf)
      })
      p.onExit(({ exitCode, signal }) => {
        managed.exited = true
        managed.selfExit = !managed.killing
        this.notePreviousPort(managed, !!managed.killing)
        managed.pty = null
        // Everything the process printed goes out BEFORE its exit does.
        managed.out.close()
        this.onExit(id, exitCode, signal ?? 0, managed.selfExit, managed.cwd)
        this.onLanesChanged()
      })
    }

    managed.pending = { spawn: launch, timer: setTimeout(() => launch(cols, rows), DEFERRED_LAUNCH_FALLBACK_MS) }
    this.onLanesChanged()
    return { terminalId: id, cwd: o.cwd, claudeVersion: managed.claudeVersion }
  }

  /** Deferred launch, explicit half: the pane fitted, so exec at the real grid size. */
  start(id: string, cols: number, rows: number): void {
    const t = this.terminals.get(id)
    t?.pending?.spawn(clamp(cols, 20, 500) ?? DEFAULT_COLS, clamp(rows, 5, 200) ?? DEFAULT_ROWS)
  }

  /** A plain interactive shell in `cwd` — the toolbar's scratch terminal. No deferral: there
   *  is no startup banner wrapped to the wrong width to protect. */
  spawnShell(cwd: string): string {
    const id = this.nextId('sh')
    const managed: Managed = { id, cwd, pty: null, pending: null, history: [], historyBytes: 0, older: [], olderBytes: 0, olderDropped: false, receivedBytes: 0, sentBytes: 0, sizes: [], sniffedPorts: new Set(), claudeVersion: null, out: this.outputFor(() => managed), exited: false }
    this.terminals.set(id, managed)
    const shell = loginShell()
    const p = ptySpawn(shell, ['-il'], {
      name: 'xterm-256color', cols: DEFAULT_COLS, rows: DEFAULT_ROWS, cwd,
      env: { ...stripNestedSessionEnv(process.env), TERM: 'xterm-256color', COLORTERM: 'truecolor' } as Record<string, string>,
    })
    managed.pty = p
    this.noteSize(managed, DEFAULT_COLS, DEFAULT_ROWS)
    p.onData((chunk) => {
      managed.lastActivityAt = Date.now()
      const buf = Buffer.from(chunk, 'utf8')
      managed.receivedBytes += buf.length
      managed.out.push(buf)
    })
    p.onExit(({ exitCode, signal }) => {
      managed.exited = true
      managed.pty = null
      managed.out.close()
      // The shell exited by itself (`exit`, Ctrl+D): it stays its owner's until the next open of
      // the sheet, which starts a new one and drops this entry (`attachShell`).
      // A plain shell is not a lane; its exit is never a worktree trigger.
      this.onExit(id, exitCode, signal ?? 0, false)
    })
    return id
  }

  /** The scratch shell of `owner` (a lane's key), started in `cwd` if it has none or its last one
   *  exited. THE SHELL BELONGS TO THE SESSION, NOT TO THE SHEET: the sheet unmounts when another
   *  session or view is shown, and remounting reattaches to the same terminal, whose output this
   *  side keeps (`history`). Ended by `releaseShell`, `releaseShellsExcept` (the lane or project
   *  was closed), `killAll` (quit), or its own exit. `cwd` in the answer is where it was started. */
  attachShell(owner: string, cwd: string): { id: string; cwd: string; fresh: boolean } {
    const existing = this.shells.get(owner)
    const t = existing ? this.terminals.get(existing) : undefined
    if (existing && t && !t.exited && !t.killing) return { id: existing, cwd: t.cwd, fresh: false }
    // The one it replaces exited by itself: drop its entry and retained output.
    if (existing && t) void this.kill(existing)
    const id = this.spawnShell(cwd)
    this.shells.set(owner, id)
    return { id, cwd, fresh: true }
  }

  /** End the scratch shell of `owner`, if it has one. */
  async releaseShell(owner: string): Promise<void> {
    const id = this.shells.get(owner)
    if (!id) return
    this.shells.delete(owner)
    await this.kill(id)
  }

  /** End every scratch shell whose owner is not in `owners`: the renderer's open lanes, closed
   *  lanes and closed or removed projects having left that list. The number ended. */
  async releaseShellsExcept(owners: readonly string[]): Promise<number> {
    const keep = new Set(owners)
    const gone = [...this.shells.keys()].filter((o) => !keep.has(o))
    await Promise.all(gone.map((o) => this.releaseShell(o)))
    return gone.length
  }

  /** Owners with a scratch shell (tests, and the renderer's reconcile). */
  shellOwners(): string[] { return [...this.shells.keys()] }

  private forgetShell(id: string): void {
    for (const [owner, sid] of this.shells) if (sid === id) this.shells.delete(owner)
  }

  write(id: string, data: string): void {
    const t = this.terminals.get(id)
    if (!t?.pty) return
    // A Return is what submits a prompt: a person's Enter, or the CR that ends Operator's own
    // submit sequence. xterm's replies to terminal queries and its focus reports carry none.
    if (data.includes('\r')) t.lastSubmitAt = Date.now()
    t.pty.write(data)
  }

  /** Was a Return written into this terminal within `ms`? The tailer asks this for a lane whose
   *  transcript says its turn is over: pty output then counts as a turn only while a prompt just
   *  submitted may not have reached the transcript yet (see `Transcript.tick`). */
  submittedWithin(id: string, ms: number): boolean {
    const at = this.terminals.get(id)?.lastSubmitAt
    return at != null && Date.now() - at < ms
  }

  resize(id: string, cols: number, rows: number): void {
    const t = this.terminals.get(id)
    if (!t?.pty) return
    // node-pty throws on a zero/NaN dimension; a pane mid-teardown can produce one.
    if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 1 || rows < 1) return
    try { t.pty.resize(Math.floor(cols), Math.floor(rows)) } catch { return /* pty can race teardown */ }
    this.noteSize(t, Math.floor(cols), Math.floor(rows))
  }

  /** End a lane AND everything it started.
   *
   *  `pty.kill()` alone signals ONE pid — the login shell — which is why every `npm run dev` a
   *  lane ever launched outlived it. The sequence here is: one `ps` snapshot taken BEFORE
   *  anything is signalled (at that instant every descendant is still attached to the shell by
   *  `ppid`, whatever its own process group), walk the tree, SIGTERM the shell plus each
   *  distinct group, wait out the grace period, SIGKILL whatever survived, and only then do the
   *  map/port bookkeeping. See `reap.ts` for why groups rather than sessions, and why never
   *  `lsof`.
   *
   *  THE TREE IS NOT THE WHOLE LANE. A dev server the agent backgrounded reparented to launchd
   *  the moment its intermediate shell exited, so it is not under the pty any more and the walk
   *  cannot reach it — that hole is what left 24 orphans live on this machine, the oldest 11
   *  days. The second half of the reap is therefore a `ps -E` sweep matched on the lane's own
   *  env tag, which survives reparenting; see `laneStrays` for why the tag alone is not enough
   *  and what is refused.
   *
   *  `snapshot` lets `killAll` reap the whole fleet from ONE `ps` pair rather than a pair per
   *  lane — the tagged sweep dumps every process's environment, so taking it per lane on quit
   *  would be the most expensive thing quitting does.
   *
   *  AWAITING THIS IS THE POINT at the call sites that remove a worktree afterwards: the tree
   *  holding files open in that directory is gone before `git worktree remove` runs, which the
   *  old fire-and-forget kill could not promise. */
  async kill(id: string, snapshot?: ReapSnapshot): Promise<void> {
    const t = this.terminals.get(id)
    if (!t) return
    if (t.killing) return t.killing
    // Send what the lane already printed before anything is signalled: the kill ends in an exit
    // event, and output must not trail it.
    t.out.flush()
    const done = this.reapAndForget(t, snapshot)
    t.killing = done
    return done
  }

  private async reapAndForget(t: Managed, shared?: ReapSnapshot): Promise<void> {
    if (t.pending) { clearTimeout(t.pending.timer); t.pending = null }
    const pid = t.pty?.pid
    // NO `pid` GUARD around this any more, and that is a fix in itself: a pty that already
    // exited on its own (the agent quit `claude`) leaves `t.pty` null, and the old shape then
    // skipped the reap entirely — while the dev server that lane started was still up. The
    // strays are attributable with or without a live pty, so the sweep runs either way.
    try {
      const { ps, tagged } = shared ?? await freshReapSnapshot()
      const selfPgid = selfPgidFrom(ps, process.pid)
      // What the walk will reach on its own, so a process already in the tree is not counted
      // twice or reported as a stray.
      const treePids = pid ? descendantsOf(ps, pid) : new Set<number>()
      const { reap: strayRows, refused } = laneStrays(
        tagged,
        { terminalId: t.id, devPort: t.devPort, appPid: process.pid },
        { treePids, selfPid: process.pid, selfPgid },
      )
      // The refusals are the interesting half when something is left behind: a stray carrying
      // this lane's id but another run's app pid is the cross-project collision the tag guards
      // against, and it should be visible rather than silent.
      for (const r of refused) console.error(`[reap] ${t.id}: left pid ${r.pid} alone — ${r.why}`)
      const strays = expandStrays(ps, strayRows)
      if (strays.size) {
        console.error(`[reap] ${t.id}: ${strays.size} reparented stray(s) the tree could not reach: ${[...strays].join(', ')}`)
      }
      if (pid || strays.size) {
        // `rootPid` 0 when the pty is already gone: `reapTree` walks nothing and signals only
        // the strays, which is exactly the intent.
        const { found, pgids, escalated } = await reapTree(pid ?? 0, ps, { alsoReap: strays })
        if (escalated.length) {
          console.error(`[reap] ${t.id}: SIGKILLed ${escalated.length} of ${found.length} (groups ${pgids.join(', ')})`)
        }
      }
    } catch (e) {
      console.error(`[reap] ${t.id}: tree reap failed, falling back to the pty:`, e)
    }
    // Belt and braces, and the ONLY path when there is no pty yet (a deferred launch cancelled
    // before it exec'd) or when the snapshot came back empty: node-pty's own single-pid SIGHUP,
    // which is what this method used to be in its entirety.
    try { t.pty?.kill() } catch { /* already gone */ }

    this.notePreviousPort(t, true)
    // Same as the Rust path: removing the entry is what makes a second `terminal:exit`
    // impossible, and the frontend's exit path must not run twice.
    this.terminals.delete(t.id)
    this.forgetShell(t.id)
    if (t.laneKey) this.onLanesChanged()
    // The lane is already out of `this.terminals` (line above), so what remains is every OTHER
    // live lane — see `shouldReleaseCwdPort` for the double-allocation this guards.
    if (this.portsByCwd.get(t.cwd) === t.devPort
        && shouldReleaseCwdPort([...this.terminals.values()], t.cwd, t.devPort)) {
      this.portsByCwd.delete(t.cwd)
    }
    // A CLEAN kill — so there is nothing left here for the next boot to hunt for.
    if (t.sessionId) await releaseLease(t.sessionId)
    // DID THE REAP ACTUALLY FREE THE PORT? Everything above signals a process tree; nothing
    // above confirms the socket went with it. A dev server that reparented past the walk (see
    // reap.ts:319) leaves the port held, the lease released, and no trace anywhere — which is
    // how 24 orphans accumulated unnoticed, one of them squatting 1420 since August. Now the
    // leak announces itself at the moment it is created, next to the lane that caused it.
    if (t.devPort) void this.reportStillBound(t.id, t.devPort)
  }

  /** Name whatever still holds a port after its lane was reaped. Best-effort and never awaited
   *  by the kill path — a diagnostic must not slow down a close, or fail one.
   *
   *  INFERRED FROM `ps`, not from `lsof`: the call that would say for certain which process owns
   *  a socket is the one this codebase forbids, because per-pid inspection fires a macOS TCC
   *  prompt. So the report says what it actually knows — a tagged process still carrying this
   *  port, or a command line mentioning it — and says plainly when it cannot attribute the
   *  holder at all, rather than naming a plausible pid. */
  private async reportStillBound(id: string, port: number): Promise<void> {
    try {
      if (await isPortFree(port)) return
      const [ps, tagged] = await Promise.all([snapshotPs(), sweepTagged()])
      const suspects = new Map<number, string>()
      for (const r of tagged) if (r.devPort === port) suspects.set(r.pid, r.command)
      // A server started with `--port 1425` need not carry our env tag at all — the agent may
      // have launched it from a shell that never inherited it.
      for (const r of ps) if (new RegExp(`\\b${port}\\b`).test(r.command)) suspects.set(r.pid, r.command)
      if (!suspects.size) {
        console.error(`[ports] ${id}: port ${port} is still bound after reap; holder not attributable from ps`)
        return
      }
      for (const [pid, command] of suspects) {
        console.error(`[ports] ${id}: port ${port} still bound after reap — pid ${pid}: ${command.slice(0, 200)}`)
      }
    } catch { /* a diagnostic that throws is worse than one that is missing */ }
  }

  list(): Array<{ id: string; pid: number; cwd: string; command: string; alive: boolean; selfExit?: boolean; devPort?: number; claudeVersion: string | null; mcpServers?: McpPrint | null; startedAt?: string }> {
    return [...this.terminals.values()].map((t) => ({
      // Reported so a tab re-attached after a renderer reload still knows its lane's version.
      claudeVersion: t.claudeVersion,
      // And its MCP servers at spawn, for the same reason.
      mcpServers: t.mcpServers,
      // And when it started: the renderer counts a lane's spawn as activity, so a lane resumed
      // a moment before a reload is not suspended again on its old transcript time.
      startedAt: t.startedAt,
      id: t.id,
      pid: t.pty?.pid ?? 0,
      cwd: t.cwd,
      command: 'claude',
      // A pty that has not been exec'd yet is NOT dead — it is deferred. Reporting it as
      // dead would have the frontend reconcile a launching lane away.
      alive: !t.exited,
      selfExit: t.selfExit,
      devPort: t.devPort,
    }))
  }

  /** Remember the port a lane's session had, for its next spawn (`previousPorts`). Lanes only.
   *  `killed`: this process ended it, which is what lets a restart in place wait for the port. */
  private notePreviousPort(t: Managed, killed: boolean): void {
    if (!t.laneKey || !t.sessionId || !t.devPort) return
    // An exit during a kill passes `killed` too (`managed.killing`), so the order of the two calls
    // does not matter.
    this.previousPorts.set(t.sessionId, killed ? { port: t.devPort, killedAt: Date.now() } : { port: t.devPort })
  }

  /** The previous run's lanes and their ports (last-run.json), so a relaunch restore asks for them
   *  too. A port this run already recorded for the session is newer and kept. */
  rememberPorts(lanes: Iterable<{ claudeSessionId?: string; devPort?: number }>): void {
    for (const l of lanes) {
      if (l.claudeSessionId && Number.isInteger(l.devPort) && !this.previousPorts.has(l.claudeSessionId)) {
        // No `killedAt`: a port from the last run is checked once, never waited for.
        this.previousPorts.set(l.claudeSessionId, { port: l.devPort as number })
      }
    }
  }

  /** Record a lane's MCP print at spawn (ipc.ts, after `spawn`). */
  setMcpServers(id: string, print: McpPrint | null): void {
    const t = this.terminals.get(id)
    if (t && t.mcpInput) t.mcpServers = print
  }

  /** One live lane as the MCP watcher reads it, or null (a shell, an exited or unknown id). */
  mcpLane(id: string): McpLane | null {
    const t = this.terminals.get(id)
    return t && t.mcpInput && !t.exited ? { id: t.id, cwd: t.cwd, ...t.mcpInput } : null
  }

  /** Every live lane, for the MCP watcher's poll. Scratch shells have no `mcpInput`. */
  mcpLanes(): McpLane[] {
    return [...this.terminals.keys()].map((id) => this.mcpLane(id)).filter((l): l is McpLane => !!l)
  }

  history(id: string): string {
    const t = this.terminals.get(id)
    return t ? Buffer.concat(t.history).toString('base64') : ''
  }

  /** Everything kept for a terminal, for a capture. A copy, taken in one go, of what has been sent.
   *  Output still waiting in the batcher is left there: flushing it would change its delivery. */
  keptOutput(id: string): KeptOutput {
    const t = this.terminals.get(id)
    const start = t ? this.keptFrom(t) : 0
    if (t) this.pruneSizes(t)
    return t
      ? { bytes: Buffer.concat([...t.older, ...t.history]), sizes: t.sizes.map((s) => ({ at: new Date(s.at).toISOString(), cols: s.cols, rows: s.rows, fromByte: Math.max(0, s.received - start) })), trimmed: t.olderDropped, lastOutputAt: t.lastActivityAt ? new Date(t.lastActivityAt).toISOString() : null, claudeVersion: t.claudeVersion }
      : { bytes: null, sizes: [], trimmed: false, lastOutputAt: null, claudeVersion: null }
  }

  /** Record a dev-server port sniffed from this session's own terminal output.
   *
   *  This is what REPLACED the per-pid `lsof` walk, which fired a macOS TCC prompt ("would
   *  like to access data from other apps") once per inspected process. Attribution comes from
   *  the session's own bytes, so a sibling lane's server can never be mistaken for this one's
   *  and nothing inspects another process. */
  noteSessionPort(id: string, port: number): void {
    const t = this.terminals.get(id)
    if (!t || !Number.isInteger(port) || port < 1 || port > 65535) return
    t.sniffedPorts.add(port)
  }

  /** Ports this session is serving on, EACH WITH HOW WELL WE CAN ATTRIBUTE IT.
   *
   *  This used to return a bare `number[]` under a comment claiming "every port here belongs to
   *  THIS session". It did not: the reserved port was included whenever anything at all was
   *  listening on it, so a stale orphan or a sibling lane squatting 1422 was reported as this
   *  lane's app and the preview showed someone else's server. That is the bug.
   *
   *  Attribution is decided in `port-attribution.ts` — sniffed from our own bytes is proof;
   *  reserved-and-claimed-by-our-own-subtree is strong evidence; everything else answering is
   *  `foreign` and the caller must not show it as ours. No `lsof` anywhere: the `ps -E` snapshot
   *  the reaper already takes is the evidence, and the limits of that inference are written down
   *  where the decision is made.
   *
   *  Sorted by port so the caller's pick cannot flip with the order the OS reports things. */
  async sessionPorts(id: string): Promise<SessionPort[]> {
    const t = this.terminals.get(id)
    if (!t) return []
    const candidates = new Set<number>(t.sniffedPorts)
    if (t.devPort) candidates.add(t.devPort)
    if (!candidates.size) return []

    const live = (await Promise.all([...candidates].map(async (p) => (await isPortLive(p)) ? p : null)))
      .filter((p): p is number => p != null)
    if (!live.length) return []

    // The `ps` evidence is only needed when a LIVE port is not one of ours by sniffing — which is
    // the only case attribution has to work for. A lane whose server announced itself pays
    // nothing here, and the rest share a 3s-cached snapshot rather than each dumping the whole
    // process table (this call is polled, twice per session).
    const needsEvidence = live.some((p) => !t.sniffedPorts.has(p))
    const { psRows, claimants } = needsEvidence
      ? await evidenceSnapshot()
      : { psRows: [], claimants: new Map<number, Array<{ pid: number; terminalId?: string }>>() }
    const deep = ownDeepPids(psRows, t.pty?.pid)

    // HOW MANY LANES HOLD THIS RESERVATION. `allocPort` hands one port to every lane in a cwd
    // deliberately ("a sibling lane serving the same code is not a collision"), so for N lanes in
    // one root the reserved value is identical and cannot tell them apart. Counting the holders
    // is what lets the frontend say `shared with 2 lanes` instead of showing one of them.
    const holders = (port: number) =>
      [...this.terminals.values()].filter((o) => o.devPort === port && !o.exited).length

    return live
      .map((port) => {
        const others = (claimants.get(port) ?? []).filter((c) => c.terminalId && c.terminalId !== id)
        const attributed = attributePort({
          port,
          sniffed: t.sniffedPorts.has(port),
          reservedPort: t.devPort,
          reservationHolders: holders(port),
          terminalId: id,
          claimants: claimants.get(port) ?? [],
          ownDeepPids: deep,
        })
        return {
          port,
          attributed,
          sharedWith: attributed === 'shared' ? holders(port) : undefined,
          claimedBy: attributed === 'claimed' ? others[0]?.terminalId : undefined,
        }
      })
      .sort((a, b) => a.port - b.port)
  }

  /** A lane in an Electron project: one CDP port per session, unshared (two lanes' apps are two
   *  apps). Serialized through the same gate as the dev port so concurrent launches see each other. */
  private async allocCdpPort(cwd: string): Promise<number | undefined> {
    if (!(await isElectronProject(cwd))) return undefined
    const run = this.allocGate.then(async () => {
      const inUse = new Set([...this.terminals.values()].filter((t) => !t.exited && t.cdpPort).map((t) => t.cdpPort!))
      for (const p of this.cdpReserving) inUse.add(p)
      const { cdp } = activePortRanges()
      const port = await allocateCdpPort(inUse, isPortFree, cdp.base, cdp.max)
      if (port) this.cdpReserving.add(port)
      return port
    })
    this.allocGate = run.then(() => undefined, () => undefined)
    return run
  }
  /** CDP ports handed out whose terminal is not in the map yet (between buildCommand and spawn). */
  private readonly cdpReserving = new Set<number>()

  /** The CDP port reserved for a terminal's app, if its project is an Electron app. */
  cdpPort(id: string): number | undefined {
    return this.terminals.get(id)?.cdpPort
  }

  devPorts(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const t of this.terminals.values()) if (t.devPort) out[t.id] = t.devPort
    return out
  }

  /** The pid of a terminal's pty, once it has started and until it exits. */
  ptyPid(id: string): number | undefined {
    return this.terminals.get(id)?.pty?.pid || undefined
  }

  /** Is this pty's child actually running? The frontend once hardcoded `true` for this, which
   *  made the list a register of ptys that EXIST rather than ptys that WORK. */
  isAlive(id: string): boolean {
    const t = this.terminals.get(id)
    return !!t && !t.exited
  }

  /** Did this terminal emit output within `ms`? i.e. is it actively working right now.
   *
   *  The tailer uses this to outrank the transcript: bytes are moving NOW, while the transcript
   *  is written after the fact, so deriving "waiting" from the file while output streams would
   *  flicker every lane between running and waiting once a second. */
  activeWithin(id: string, ms: number): boolean {
    const at = this.terminals.get(id)?.lastActivityAt
    return at != null && Date.now() - at < ms
  }

  /** Kill every pty AND every tree under them. Called from the quit path — the shell owns these
   *  children, and leaving them behind is the accident `CloseRequested` exists to prevent on the
   *  Tauri side. Quit had the IDENTICAL leak as lane close, because it was only ever a loop over
   *  `kill()`; it still is, which is what makes one fix cover both.
   *
   *  ONE snapshot for the whole fleet, and the lanes reap CONCURRENTLY: serialising ten lanes
   *  through their own grace periods would put a visible multi-second stall on every quit.
   *  `teardown()` awaits this before the app is allowed to exit. */
  async killAll(): Promise<void> {
    const ids = [...this.terminals.keys()]
    if (!ids.length) return
    const snapshot = await freshReapSnapshot()
    await Promise.all(ids.map((id) => this.kill(id, snapshot)))
  }

  /** THE LIVE-APP SWEEP — narrow on purpose, and much narrower than it was.
   *
   *  It used to reap ANY tagged row carrying this app's pid whose terminal id is not open here.
   *  That is far too broad for an automatic path: the tag is inherited, so the set includes every
   *  process a closed lane ever started and anything that merely ran in a tagged shell — a
   *  Homebrew `postgres` and an Xcode `Python3` were both carrying lane tags on this machine.
   *  Killing on that evidence, on a timer, with no user in the loop, is how a reaper takes down a
   *  database.
   *
   *  So it now applies the BOOT SWEEP'S GATES, all three, and reaps only their intersection:
   *
   *    1. a LEASE names that terminal id and port — written at spawn, released on a clean kill,
   *       so it says Operator issued this and never took it back;
   *    2. the port is STILL BOUND, so there is something to reclaim rather than a stale record;
   *    3. the command LOOKS LIKE A DEV SERVER, which is the only thing this sweep exists to
   *       reclaim a port from.
   *
   *  Everything else that is tagged-but-abandoned is left alone and surfaces in the Dev servers
   *  list as `abandoned-lane`, for a person to confirm. An Operator or Electron binary is refused
   *  outright regardless of tags — our own helpers carry the full set.
   *
   *  NOT A FORCE-QUIT BACKSTOP, which the previous comment claimed: a force-quit kills this timer
   *  with the process, so nothing here runs. The case it actually covers is a close that raced or
   *  threw while this app kept running. A previous run's leftovers are the BOOT sweep's job.
   *
   *  The open set is read at FIRE time, not captured when the timer was armed, so a lane opened
   *  during the interval is never treated as abandoned. */
  async sweepAbandoned(): Promise<number> {
    try {
      const { ps, tagged } = await freshReapSnapshot()
      const open = this.openTerminalIds()
      const candidates = abandonedLaneRows(tagged, {
        appPid: process.pid,
        openTerminalIds: open,
        selfPid: process.pid,
        selfPgid: selfPgidFrom(ps, process.pid),
      })
      if (!candidates.length) return 0

      // GATE 1 — a lease, by terminal id AND port. Both, because a lease for another port on the
      // same id says nothing about this row.
      const leases = await loadLeases()
      const leased = new Set(leases.map((l) => `${l.terminalId} ${l.devPort}`))
      const gated = candidates.filter((r) => {
        if (OPERATOR_BINARY_RE.test(r.command)) return false
        if (r.devPort == null || !r.terminalId) return false
        if (!leased.has(`${r.terminalId} ${r.devPort}`)) return false
        // GATE 3 — the shape. Cheap, so it runs before the socket probe.
        return DEV_SERVER_RE.test(r.command)
      })
      if (!gated.length) {
        if (candidates.length) {
          console.error(`[reap] sweep: ${candidates.length} tagged row(s) left for the Dev servers list — no lease, not a dev server, or ours`)
        }
        return 0
      }

      // GATE 2 — the port is still held. Last because it is the only check that costs a socket.
      const doomed: typeof gated = []
      for (const r of gated) {
        if (!(await isPortLive(r.devPort!))) continue
        doomed.push(r)
      }
      if (!doomed.length) return 0

      const pids = expandStrays(ps, doomed)
      for (const r of doomed) {
        console.error(`[reap] sweep: ${r.terminalId} is not open here and still serves ${r.devPort} — pid ${r.pid}`)
      }
      const { escalated, found } = await reapTree(0, ps, { alsoReap: pids })
      if (escalated.length) console.error(`[reap] sweep: SIGKILLed ${escalated.length} of ${found.length}`)
      return pids.size
    } catch (e) {
      console.error('[reap] sweep failed:', e)
      return 0
    }
  }

  /** Terminal ids open right now — the fact the inventory needs and only this object has. */
  openTerminalIds(): Set<string> {
    return new Set([...this.terminals.values()].filter((t) => !t.exited).map((t) => t.id))
  }

  /** Id, cwd and lane of every pty that has not exited — for the checkout watcher
   *  (checkout-health.ts) and the live-lane refusal on merge and discard (worktree.ts). */
  liveTerminals(): Array<{ id: string; cwd: string; roleId?: string }> {
    return [...this.terminals.values()].filter((t) => !t.exited).map((t) => ({ id: t.id, cwd: t.cwd, roleId: t.roleId }))
  }

  /** Every lane in the table that has not exited, for last-run.json. A lane that ended (on its
   *  own, or killed) is not here; one being killed is, until its exit. */
  liveLanes(): Array<{ terminalId: string; key: string; cwd: string; claudeSessionId?: string; projectId?: string; roleId?: string; startedAt: string; devPort?: number }> {
    return [...this.terminals.values()]
      .filter((t) => t.laneKey && !t.exited)
      .map((t) => ({ terminalId: t.id, key: t.laneKey!, cwd: t.cwd, claudeSessionId: t.sessionId, projectId: t.projectId, roleId: t.roleId, startedAt: t.startedAt ?? '', ...(t.devPort ? { devPort: t.devPort } : {}) }))
  }

  /** The cwd of every pty that has not exited, lanes and plain shells alike. Read by the worktree
   *  removal paths as the live claim that does not wait for `sessions.json`. */
  liveCwds(): string[] {
    return [...this.terminals.values()].filter((t) => !t.exited).map((t) => t.cwd)
  }

  /** A terminal's output batcher. Takes a getter because the `Managed` it feeds is still being
   *  built when this is called. One flush is one history entry and one renderer message. */
  private outputFor(t: () => Managed): OutputBatcher {
    return new OutputBatcher((buf) => {
      const m = t()
      this.pushHistory(m, buf)
      this.onData(m.id, buf.toString('base64'))
    })
  }

  /** How much output came before the oldest byte that is kept. */
  private keptFrom(t: Managed): number {
    return t.sentBytes - t.olderBytes - t.historyBytes
  }

  private noteSize(t: Managed, cols: number, rows: number): void {
    // Nothing was printed at the last size, so it is replaced: also back to the one before it.
    if (t.sizes.length && t.sizes[t.sizes.length - 1].received === t.receivedBytes) t.sizes.pop()
    const last = t.sizes[t.sizes.length - 1]
    if (last?.cols === cols && last.rows === rows) return
    t.sizes.push({ at: Date.now(), cols, rows, received: t.receivedBytes })
    this.pruneSizes(t)
  }

  /** The size at the oldest kept byte is still needed, those before it are not. */
  private pruneSizes(t: Managed): void {
    while (t.sizes.length > 1 && t.sizes[1].received <= this.keptFrom(t)) t.sizes.shift()
  }

  private pushHistory(t: Managed, buf: Buffer): void {
    t.sentBytes += buf.length
    t.history.push(buf)
    t.historyBytes += buf.length
    if (t.historyBytes <= REPLAY_CAP * 2) return
    // Drain whole chunks off the front until we are back under the cap. Clipping a partial
    // escape sequence on the oldest chunk is harmless — it has scrolled away.
    const drained: Buffer[] = []
    while (t.historyBytes > REPLAY_CAP && t.history.length > 1) {
      const chunk = t.history.shift()!
      t.historyBytes -= chunk.length
      drained.push(chunk)
    }
    // One block, not the chunks: a lane that prints a few bytes at a time would otherwise keep tens
    // of thousands of small Buffers, each costing more than it holds.
    const block = Buffer.concat(drained)
    t.older.push(block)
    t.olderBytes += block.length
    while (t.older.length && t.olderBytes - t.older[0].length + t.historyBytes >= HISTORY_CAP) {
      t.olderBytes -= t.older.shift()!.length
      t.olderDropped = true
    }
  }
}

/** The two process tables a reap reads: the `ppid` tree, and the env tags that survive a
 *  process leaving that tree. Taken together so `killAll` can share ONE pair across the fleet. */
export interface ReapSnapshot {
  ps: PsRow[]
  tagged: TaggedRow[]
}

/** Both tables, taken FRESH at kill time.
 *
 *  Deliberately not `evidenceSnapshot()` from `port-attribution.ts`, which caches the identical
 *  pair for 3s to serve the preview's polling. Cheap there, wrong here: a pid that died inside
 *  that window can have been recycled by an unrelated process, and this code sends SIGTERM to
 *  what it reads. The polling can afford to be 3s stale; a kill list cannot.
 *
 *  Both halves fail soft to an empty table — `snapshotPs` and `sweepTagged` swallow their own
 *  errors — so this cannot be what makes a quit hang. */
async function freshReapSnapshot(): Promise<ReapSnapshot> {
  const [ps, tagged] = await Promise.all([snapshotPs(), sweepTagged()])
  return { ps, tagged }
}

/** Drop the env a NESTED Claude Code session would inherit from its parent — otherwise a lane
 *  spawned from inside a Claude session believes it IS that session. Mirrors
 *  `strip_nested_session_env`. */
function stripNestedSessionEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env }
  // EXACTLY the five keys lib.rs removes, and no more. A tempting `CLAUDE_*` wildcard would
  // also take ANTHROPIC_API_KEY / CLAUDE_CONFIG_DIR with it and break the lane's auth — the
  // nested-session markers are a closed set, so it stays a closed set here.
  for (const k of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_EXECPATH']) {
    delete out[k]
  }
  // Ours, not Claude's: this shell sets them per lane below, and inheriting the parent's
  // would hand every lane the port reserved for whoever launched the app.
  delete out.OPERATOR_TERMINAL_ID
  delete out.OPERATOR_PROJECT_ID
  delete out.OPERATOR_ROLE_ID
  delete out.OPERATOR_LANE_CWD
  delete out.OPERATOR_APP_PID
  delete out.OPERATOR_DEV_PORT
  delete out.PORT
  return out
}

function clamp(v: number | undefined, lo: number, hi: number): number | undefined {
  return v != null && Number.isFinite(v) && v >= lo && v <= hi ? Math.floor(v) : undefined
}

/** Re-exported so the IPC layer builds the arg vector with the RENDERER's own function
 *  rather than a second copy of the launch rules. */
export { buildArgs, randomUUID, homedir }
