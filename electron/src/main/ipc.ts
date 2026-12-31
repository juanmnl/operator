// IPC registration — the transport for the contract in ../shared.
//
// Every handler below is checked against the SAME signature `src/renderer/env.d.ts` declares,
// so the compiler is what keeps main and renderer in step. There are no channel-name string
// literals here and no `any` on a payload: both are the usual way an Electron main process
// drifts a quarter-degree from its renderer and nobody notices for a month.
import { endable, memorySnapshot, readMemTable } from './lane-memory'
import { BrowserWindow, dialog, ipcMain, shell, app, nativeImage } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildArgs, resumeIntoOf } from '../../../src/renderer/lib/launch-args'
import { safeExt } from '../../../src/renderer/lib/paste-image'
import { channel, eventChannel, SPEC, type ApiMethod } from '../shared/operator-api'
import type { EventMethod, EventPayload, InvokeHandlers, SendHandlers } from '../shared/ipc-contract'
import { LaneHolds } from './lane-holds'
import type { TerminalManager } from './terminals'
import type { Transcript } from './transcript'
import { sessionsWithTurn } from './transcript'
import type { ChatStore, ArtifactStore } from './chat-store'
import type { QuitGuard } from './quit'
import { SPAWN_VERSION_WAIT_MS, type ClaudeVersionWatcher } from './claude-version'
import type { McpConfigWatcher } from './mcp-config'
import * as store from './store'
import * as prefs from './folder-prefs'
import * as agents from './agents'
import * as wt from './worktree'
import { fetchPlanLimits } from './plan-limits'
import { computeUsage, computeInsights, computeTuning } from './usage'
import { checkUpdate, installUpdate, type InstallHost } from './updater'
import { previewApi } from './preview-inspect'
import { capturePreviewShot } from './preview-shot-capture'
import { captureTile, savePng, saveTiles } from './preview-screenshot-capture'
import { logAnnounce } from './announce-log'
import { listTargets, previewCdp } from './preview-cdp'
import { deleteShot, shotDataUrl } from './preview-shots'
import { skillsCatalog } from './skills'
import { readHeavyRunLimit, writeHeavyRunLimit } from './heavy-slots'
import type { CheckoutWatcher } from './checkout-health'
import type { MemoryPressureWatcher } from './memory-pressure'
import { reapPlan, reap, removeWorktreeDurably, removeSelected, checkAutoRemoval, quickWorktreeList, rescueWorktree, stampSessionClaims } from './worktree-reap'
import { createLaunchTracker } from './launch-kind'
import type { NeedsYouWatch } from './needs-you-watch'

/** One per main process, i.e. per app run: see launch-kind.ts. Module scope, not per registration. */
const launchTracker = createLaunchTracker()
import { snapshotPs, sweepTagged, descendantsOf, reapTree, isPidAlive } from './reap'
import { devServerInventory, ageSnapshot } from './dev-servers'
import { readBusDescriptors, bySession, lanesByPty, defaultSessionsDir } from './session-bus'
import { createSubmitWriter } from './write-gate'
import { readProjectConfig, laneProjectsDir, effectiveConfigDir, type ProjectLayers } from './project-config'
import type { LastRunRecorder } from './last-run'
import { laneInstructions } from './lane-instructions'
import { writeLaneCapture } from './lane-capture'
import { imageInfo, imagePreview, imagePathForSystem } from './image-preview'
import { projectMemory, readProjectDoc, writeProjectDoc, deleteProjectMemory } from './project-memory'

export function broadcast<K extends EventMethod>(win: BrowserWindow, method: K, ...payload: EventPayload<K>): void {
  if (!win.isDestroyed()) win.webContents.send(eventChannel(method), ...payload)
}

/** Windows `showMainWindow` has already revealed once. */
const revealed = new WeakSet<BrowserWindow>()

/** A coordinator tab with no project asked for the report queue. Logged ONCE per role and process:
 *  the renderer polls every few seconds, and the point is to see that it happens, not how often. */
const unscopedAnnounceSeen = new Set<string>()
function noteUnscopedAnnounce(role: string): void {
  if (unscopedAnnounceSeen.has(role)) return
  unscopedAnnounceSeen.add(role)
  console.error(`[reports] a '${role}' tab with no project asked for the report queue; nothing announced or expired, so no other project's reports are taken`)
}

export interface Deps {
  terminals: TerminalManager
  transcript: Transcript
  chat: ChatStore
  artifacts: ArtifactStore
  quit: QuitGuard
  /** The installed Claude Code version, watched in main (claude-version.ts). */
  claudeVersion: ClaudeVersionWatcher
  /** Each lane's MCP servers from the files, at spawn and now (mcp-config.ts). */
  mcp?: McpConfigWatcher
  /** Lanes whose checkout was removed outside Operator (checkout-health.ts). */
  checkouts?: CheckoutWatcher
  /** The kernel's memory-pressure level (memory-pressure.ts). */
  memory?: MemoryPressureWatcher
  getWindow: () => BrowserWindow | null
  /** The needs-you notification and Dock badge (needs-you-notify.ts). */
  needsYou?: NeedsYouWatch
  /** The renderer saved the project list: main keeps a copy for the menu bar menu's names. */
  onProjectsSaved?: (projects: unknown[]) => void
  /** last-run.json (last-run.ts): the previous run's lanes, handed to the renderer at boot. */
  lastRun?: LastRunRecorder
  /** The renderer's lane tabs are back after a launch or reload: release the held dispatches and
   *  replies (renderer-gate.ts). */
  rendererReady?: () => void
  /** The ONE question and the quit preparation the install needs — see `index.ts`. Passed in
   *  rather than imported, because `index.ts` already imports this module and a cycle between
   *  the two bundles badly. */
  updateHost?: InstallHost
}

/** The project altitude of the env/skills cascade, read straight out of `projects.json`.
 *
 *  Only the PROJECT layer exists today — `Role.env` (S5) and the launch sheet's run layer (S6)
 *  are later steps, and the resolver already takes a list of layers so adding them is adding an
 *  element, not changing a shape.
 *
 *  Everything here fails soft. A store that cannot be read, or a project id that matches
 *  nothing, means a lane launches exactly as it did before this existed — which is the correct
 *  outcome for a feature whose whole job is to add optional configuration. */
async function projectConfig(projectId: string): Promise<ProjectLayers> {
  if (!projectId) return {}
  try {
    return (await readProjectConfig(projectId)) ?? {}
  } catch (e) {
    console.error('[ipc] could not resolve project config:', e)
    return {}
  }
}

export function registerIpc(d: Deps): void {
  // Drafts and owed messages per lane, for the next renderer (lane-holds.ts). Lives as long as
  // main does, which is as long as the ptys do.
  const laneHolds = new LaneHolds()
  // Operator's own writes into a lane, checked against the lane's session descriptor at the moment
  // of writing (write-gate.ts). The person's keys take `terminalWrite` below, unchecked.
  const submitWrite = createSubmitWriter({
    isAlive: (id) => d.terminals.isAlive(id),
    write: (id, data) => d.terminals.write(id, data),
    gateLane: (id) => d.transcript.gateLane(id),
    noteGateRead: (id, bus, pin, unpin) => d.transcript.noteGateRead(id, bus, pin, unpin),
    // The submission is typed: it is no longer owed, whether or not the renderer lives to say so.
    settle: (key) => laneHolds.apply({ kind: 'settle', key }),
  })
  const invoke: InvokeHandlers = {
    laneHoldsTake: async () => laneHolds.take(),
    terminalSubmitWrite: async (id, data, ledgerKey) => submitWrite(String(id), String(data), typeof ledgerKey === 'string' ? ledgerKey : undefined),
    // --- terminals ---------------------------------------------------------------------
    // The folder picker, the session uuid and `buildArgs` all run HERE. The renderer-only
    // inputs — the tui pref (localStorage) and the terminal's resolved theme colours (CSS
    // custom properties) — ride in `launchOptions` (electron/src/renderer/bridge.ts).
    terminalSpawn: async (cwd, launchOptions) => {
      let target = cwd
      if (!target) {
        const picked = await dialog.showOpenDialog({ properties: ['openDirectory'] })
        if (picked.canceled || !picked.filePaths[0]) return null
        target = picked.filePaths[0]
      }
      const o = launchOptions ?? {}
      const resumeId = o.resumeSessionId
      const sessionId = resumeId ? String(resumeId) : randomUUID()
      // The conversation the lane's CLI was in at its suspend or restart, when it ran `/clear` or
      // `/resume` (AgentSession `resumeId`). `--resume` opens it; the lane keeps `sessionId` as its key.
      const resumeInto = resumeIntoOf(o)
      // S3 — the project altitude, resolved HERE rather than in the renderer.
      //
      // Both launch paths already stamp `projectId` (it rides to the tailer for reply scoping),
      // so main can read the project's own env and skills out of `projects.json` without a new
      // surface or a renderer change. That is what makes S3 the first step where the feature
      // does something while adding no UI at all.
      const layers = await projectConfig(String(o.projectId ?? ''))
      // Which Claude Code this lane is about to run, so a later update can be detected against it.
      // Bounded: a slow shell costs the lane its version reading, never its launch.
      const claudeVersion = await Promise.race([
        d.claudeVersion.resolve(),
        new Promise<null>((r) => setTimeout(() => r(null), SPAWN_VERSION_WAIT_MS)),
      ])
      const spawned = await d.terminals.spawn({
        claudeVersion,
        cwd: target,
        args: buildArgs(o, sessionId),
        sessionId,
        tuiMode: o.tuiMode === 'fullscreen' ? 'fullscreen' : 'default',
        colorScheme: o.colorScheme === 'light' ? 'light' : 'dark',
        orchestrationNote: (o.orchestrationNote as string) ?? null,
        // Into the lane's ENVIRONMENT, so its `--mcp-serve` stamps reports with the project and
        // role it was launched as instead of resolving a non-unique terminal id against
        // `sessions.json` and taking the first row that matched.
        projectId: (o.projectId as string) ?? null,
        roleId: (o.roleId as string) ?? null,
        remoteControl: o.remoteControl === true,
        // The saved-session key, so last-run.json can name this lane after a crash (last-run.ts).
        laneKey: typeof o.laneKey === 'string' && o.laneKey ? o.laneKey : undefined,
        ...layers,
      })
      // Register BEFORE returning: the tailer must be watching before Claude's first line
      // lands, or the opening turn is read only on the next poll — or not at all if the pane
      // reloads first.
      // Where its descriptors will be, and which CLI writes them, for the write gate's rule on a lane
      // that has none yet (write-gate.ts `descriptorExpected`, review 2 N1).
      const configDir = effectiveConfigDir(layers, process.env)
      const descDir = configDir === null ? null : join(configDir, 'sessions')
      d.transcript.register(spawned.terminalId, {
        claudeSessionId: sessionId,
        cwd: target,
        permissionMode: (o.permissionMode as string) ?? null,
        projectId: (o.projectId as string) ?? '',
        claudeVersion: spawned.claudeVersion,
        sessionsDir: descDir === defaultSessionsDir() ? undefined : descDir,
        ...(resumeInto ? { resumeInto } : {}),
        ...(resumeId ? { resumed: true } : {}),
      })
      // The MCP servers its files name now, recorded as what it started with (mcp-config.ts). Bounded
      // like the version: a slow disk costs the lane its MCP restart offer, never its launch.
      const lane = d.mcp ? d.terminals.mcpLane(spawned.terminalId) : null
      const mcpServers = d.mcp && lane
        ? await Promise.race([d.mcp.printFor(lane), new Promise<null>((r) => setTimeout(() => r(null), SPAWN_VERSION_WAIT_MS))])
        : null
      d.terminals.setMcpServers(spawned.terminalId, mcpServers)
      return { ...spawned, mcpServers }
    },
    // AWAITED: `kill` now reaps the lane's whole process tree, and the frontend's close path
    // removes the worktree directory straight after this resolves — so the dev server holding
    // files open in there has to be gone first, not merely signalled.
    terminalKill: async (id) => { await d.terminals.kill(id) },
    terminalList: async () => d.terminals.list().map((t) => ({ ...t, ...(d.transcript.identity(t.id) ?? {}) })),
    // Which of these Claude sessions `--resume` can open (transcript.ts `sessionsWithTurn`), each
    // looked up under its lane's config dir: a project may set CLAUDE_CONFIG_DIR (R5-1).
    conversationsWithTurn: async (sessions) => {
      const rows = (Array.isArray(sessions) ? sessions : [])
        .filter((x): x is { id: string; projectId?: string } => !!x && typeof x.id === 'string')
      const dirs = new Map<string, Promise<string | null>>()
      const dirOf = (projectId: unknown) => {
        const key = typeof projectId === 'string' ? projectId : ''
        let dir = dirs.get(key)
        if (!dir) { dir = laneProjectsDir(key || undefined); dirs.set(key, dir) }
        return dir
      }
      return sessionsWithTurn(await Promise.all(rows.map(async (r) => ({ id: r.id, projects: await dirOf(r.projectId) }))))
    },
    claudeVersion: () => d.claudeVersion.resolve(),
    // Every live lane's MCP print now, for a renderer that (re)loads after an `onMcpServers` event.
    mcpServersNow: async () => d.mcp?.prints() ?? {},
    // The current list, for a renderer that (re)loads after an `onCheckoutGone` event went out.
    checkoutGoneList: () => d.checkouts?.list() ?? [],
    // The latest reading, for a renderer that (re)loads after an `onMemoryPressure` event went out.
    memoryPressure: async () => d.memory?.current() ?? null,
    // What each lane's processes and the app's own hold, from one `ps` snapshot.
    laneMemory: async () => memorySnapshot(await readMemTable(), d.terminals.list().filter((t) => t.alive).map((t) => ({ id: t.id, pid: t.pid })), process.pid),
    // End processes a lane started (a dev server, a test runner). The renderer's list is seconds
    // old, so each pid is checked against a fresh snapshot: only one that is still in this lane's
    // subtree, and is not its CLI or Operator's MCP server, is signalled.
    laneProcessesEnd: async (terminalId, pids) => {
      const lane = d.terminals.list().find((t) => t.id === terminalId && t.alive)
      if (!lane || !lane.pid || !Array.isArray(pids)) return { ended: 0 }
      let ended = 0
      for (const pid of endable(await readMemTable(), lane.pid, pids.map(Number))) {
        try { process.kill(pid, 'SIGTERM'); ended++ } catch { /* already gone */ }
      }
      return { ended }
    },
    terminalHistory: async (id) => d.terminals.history(id),
    // Everything main kept of a lane's output, for the side panel's Artifacts tab after a window
    // reload (src/renderer/lib/lane-links-collector). Null for a terminal main does not have.
    terminalKeptOutput: async (id) => {
      const kept = d.terminals.keptOutput(id)
      return kept.bytes ? { data: kept.bytes.toString('base64'), trimmed: kept.trimmed } : null
    },
    // Reads the lane and writes one private folder (lane-capture.ts). The bytes are copied before the
    // first await. Null when there is nothing to capture: no pane, and no terminal here either.
    captureLaneOutput: async (req) => {
      const kept = d.terminals.keptOutput(req.terminalId)
      return req.pane || kept.bytes ? writeLaneCapture(req, kept, app.getVersion()) : null
    },
    shellSpawn: async (cwd) => d.terminals.spawnShell(cwd),
    shellAttach: async (owner, cwd) => d.terminals.attachShell(String(owner), String(cwd)),
    shellRelease: async (owner) => { await d.terminals.releaseShell(String(owner)) },
    shellReleaseExcept: async (owners) => d.terminals.releaseShellsExcept(Array.isArray(owners) ? owners.map(String) : []),
    getDevPorts: async () => d.terminals.devPorts(),
    heavyRunLimit: async () => readHeavyRunLimit(),
    heavyRunLimitSet: async (slots) => writeHeavyRunLimit(Number(slots)),
    skillsCatalog: (projectPath) => skillsCatalog(String(projectPath ?? '')),
    sessionPorts: async (id) => d.terminals.sessionPorts(id),

    // --- sessions, chat, artifacts -----------------------------------------------------
    getSessions: async () => d.transcript.sessions(),
    projectReplies: async (projectId) => d.chat.replies(projectId),
    artifactReports: async (limit) => d.artifacts.listReports(Number(limit) || 50),
    // The lifecycle: `written → delivered`. Two facts, two calls — stored, and shown. There was a
    // third (`acked`, "read"), and it was cut with the mailbox on 2026-08-29; the store still
    // holds the column and its historical values, nothing writes it any more.
    //
    // `projectId` is the RECEIVING session's, not the report's: `artifacts.db` is one store for
    // every project on this machine, so an unscoped queue announces another repo's work into
    // this coordinator's composer — and because `markReportDelivered` stamps exclusively, the
    // real owner is then never told at all. No project = nothing, and it is logged once (X3).
    artifactUndelivered: async (role, limit, projectId) => {
      if (!projectId) { noteUnscopedAnnounce(String(role)); return [] }
      return d.artifacts.undeliveredFor(String(role), Number(limit) || 10, String(projectId))
    },
    artifactMarkDelivered: async (id) => { d.artifacts.markReportDelivered(Number(id), new Date().toISOString()) },
    // Reports filed before `before`, for the one summary line the announce pass types in place of
    // announcing each; see `staleUndeliveredFor`. Scoped like `artifactUndelivered`.
    artifactStaleUndelivered: async (role, before, projectId) => {
      if (!projectId) { noteUnscopedAnnounce(String(role)); return [] }
      return d.artifacts.staleUndeliveredFor(String(role), String(before), String(projectId))
    },
    artifactHasReportSince: async (q) => {
      const o = (q ?? {}) as { since?: unknown; terminalIds?: unknown; taskId?: unknown; projectId?: unknown }
      if (typeof o.since !== 'string' || !Array.isArray(o.terminalIds)) return false
      return d.artifacts.hasReportSince({
        since: o.since,
        terminalIds: o.terminalIds.filter((x): x is string => typeof x === 'string'),
        taskId: typeof o.taskId === 'string' ? o.taskId : null,
        projectId: typeof o.projectId === 'string' ? o.projectId : null,
      })
    },
    // The Work tab's two reads, both scoped to one project. Headlines carry no report text.
    workReportHeadlines: async (projectId, limit) => (typeof projectId === 'string' && projectId ? d.artifacts.listReportHeadlines(projectId, Number(limit) || 600) : []),
    workReport: async (projectId, id) => (typeof projectId === 'string' && projectId ? d.artifacts.getProjectReport(projectId, Number(id)) ?? null : null),
    artifactPendingStatus: async () => d.artifacts.pendingStatus(),
    needsYouTurnFloors: async () => d.needsYou?.turnFloors() ?? {},
    artifactAckStatus: async (ids) => { d.artifacts.markApplied(ids) },

    // --- folder prefs / agents / mcp ---------------------------------------------------
    folderPrefsLoad: (projectPath) => prefs.loadFolder(projectPath),
    folderPrefsLoadGlobal: () => prefs.loadGlobal(),
    folderPrefsSaveSettings: (path, settings) => prefs.saveSettings(path, settings),
    folderPrefsSaveMd: (path, content) => prefs.saveMd(path, content),
    folderPrefsCreateFile: (path, type) => prefs.createFile(path, type),
    getMcpServers: (projectPath) => prefs.getMcpServers(projectPath),
    agentsList: (projectPath) => agents.listAgents(projectPath),
    agentSave: (def, originalPath) => agents.saveAgent(def, originalPath),
    agentDelete: (path) => agents.deleteAgent(path),

    // --- worktrees ---------------------------------------------------------------------
    inspectRepo: (cwd) => wt.inspectRepo(cwd),
    worktreeCreate: async (cwd, branch, laneId) => {
      try { return await wt.createWorktree(cwd, branch, laneId) } catch (e) { return { error: String(e) } }
    },
    worktreeStatus: (path, withInside) => wt.worktreeStatus(path, withInside === true),
    pathExists: (path) => wt.pathExists(path),
    // DURABLE now, and the renderer did not have to change for it. The lifecycle audit's defect
    // #2: this removal lived in an un-awaited promise chain in renderer JS, and a renderer
    // respawn (measured roughly hourly on this machine) between the close and the `.then()` left
    // the directory orphaned with nothing anywhere that could resume it. The intent is written to
    // `worktree-pending.json` before the attempt, so boot and quit retry what never finished.
    worktreeRemove: async (path, sourceRoot) => {
      try { await removeWorktreeDurably(String(path), String(sourceRoot)); return { ok: true } } catch (e) { return { ok: false, error: String(e), left: e instanceof wt.UnsavedWorkError ? e.left : undefined } }
    },
    // Read-only. Returns the classification of every directory under `~/.operator/worktrees`
    // with sizes, for the Settings list. Sizes are one `du` over the root's children — skipped
    // by the boot/quit sweeps, which do not need them.
    // THE LIST IS READ-ONLY and the kill is a separate call, because the whole point of this
    // surface is that these processes are the ones the automatic reaper refuses to touch. One
    // `ps` pair per refresh; no per-pid `lsof` (TCC).
    devServerList: async () => {
      const [ps, tagged, ages] = await Promise.all([snapshotPs(), sweepTagged(), ageSnapshot()])
      const projects = await store.loadProjects()
      const roots = [
        ...projects.map((p) => (p as { path?: string }).path).filter((p): p is string => !!p),
        join(store.operatorDir(), 'worktrees'),
      ]
      return devServerInventory({
        tagged, ps, roots,
        openTerminalIds: d.terminals.openTerminalIds(),
        appPid: process.pid,
        selfPid: process.pid,
        isAppAlive: isPidAlive,
        ages,
      })
    },
    // EXPLICITLY CONFIRMED, always. Reached only from the Dev servers list after the user has
    // seen what each row is and pressed through a confirmation — never from a timer, never as a
    // side effect of anything else. The pids are re-expanded to their descendants from a FRESH
    // snapshot rather than trusting ones the renderer has been holding: a pid the user saw a
    // minute ago may have exited and been recycled, and this signals what it is handed.
    devServerKill: async (pids) => {
      const wanted = (Array.isArray(pids) ? pids : []).map(Number).filter((n) => Number.isInteger(n) && n > 1)
      if (!wanted.length) return 0
      const ps = await snapshotPs()
      const live = new Set(wanted.filter((pid) => ps.some((r) => r.pid === pid)))
      if (!live.size) return 0
      const all = new Set(live)
      for (const pid of live) for (const kid of descendantsOf(ps, pid)) all.add(kid)
      const { found } = await reapTree(0, ps, { alsoReap: all })
      console.error(`[ports] user-confirmed kill of ${found.length} process(es): ${[...all].join(', ')}`)
      return found.length
    },
    worktreeReapPlan: (opts) => reapPlan({ withSizes: true, refreshSizes: opts?.refreshSizes === true }),
    // Read-only, and cheap on purpose: no git, no `du`. The Home overview paints from this at launch
    // and fills in from `worktreeReapPlan` afterwards.
    worktreeQuickList: () => quickWorktreeList(),
    // Screenshot crops for Preview notes, stored under ~/.operator/preview-shots/<project>/.
    // ELECTRON APPS over CDP (preview-cdp.ts). The port is the one reserved for the lane's terminal.
    previewCdpTargets: async (terminalId) => {
      const port = d.terminals.cdpPort(String(terminalId)) ?? null
      return { port, targets: port ? await listTargets(port) : [] }
    },
    previewCdpAttach: async (terminalId, targetId) => {
      const port = d.terminals.cdpPort(String(terminalId))
      if (!port || !previewCdp) return { ok: false as const, error: 'This lane has no Electron debugging port.' }
      return previewCdp.attach(port, String(targetId))
    },
    previewCdpReload: async (terminalId, targetId) => {
      const port = d.terminals.cdpPort(String(terminalId))
      if (!port || !previewCdp) return { ok: false as const, error: 'This lane has no Electron debugging port.' }
      return previewCdp.reload(port, String(targetId))
    },
    previewCdpShot: async (req) => previewCdp?.shot(req) ?? null,
    previewShotCapture: (req) => capturePreviewShot(req, {
      window: d.getWindow,
      hideInspector: () => previewApi.hideOutline(),
    }),
    previewShotImage: (project, id) => shotDataUrl(String(project), String(id)),
    previewShotDelete: (project, id) => deleteShot(String(project), String(id)),
    // The Preview screenshot, saved to ~/Downloads (preview-screenshot-capture.ts).
    previewScreenshotHide: (hidden) => previewApi.setDrawingHidden(hidden === true),
    previewScreenshotTile: (req) => captureTile(d.getWindow(), req, previewApi.framePainted),
    previewScreenshotSave: (id, project, page) => saveTiles(String(id), String(project), { w: Number(page?.w) || 0, h: Number(page?.h) || 0 }),
    previewCdpScreenshot: async (project) => {
      const shot = await previewCdp?.screenshot()
      return shot ? savePng(shot.png, String(project), shot.css) : null
    },
    // `launch` for the first renderer of this app run, `reload` after. The renderer asks once per
    // document and decides whether to open on the home overview or where it was.
    launchKind: async () => launchTracker.claim(),
    // The previous run's lanes from last-run.json, or null when there is no record this run owns.
    // Waits for boot's read of the file. `autoResume` is true for the first caller only.
    previousRun: async () => (d.lastRun ? (await d.lastRun.ready(), d.lastRun.previousRun()) : null),
    // The renderer has saved the previous run's lanes in its snapshot: main stops carrying them.
    previousRunTaken: async () => { await d.lastRun?.previousRunTaken() },
    // The lanes the renderer holds suspended while idle: recorded apart from the live ones, so a
    // crash auto-resume does not start them.
    setSuspendedLanes: async (lanes) => {
      const list = (Array.isArray(lanes) ? lanes : [])
        .filter((x) => x && typeof x.key === 'string' && x.key)
        .map((x) => ({ key: String(x.key), at: typeof x.at === 'string' ? x.at : new Date().toISOString() }))
      await d.lastRun?.setSuspended(list)
    },
    // The crash auto-resume queue has finished: the crash-loop guard runs from here.
    crashResumeDone: async () => { d.lastRun?.crashResumeDone() },
    worktreeRemoveSelected: (paths, confirmedUnsaved) =>
      removeSelected((paths ?? []).map(String), (confirmedUnsaved ?? []).map(String)),
    // Copies unsaved work out to ~/.operator/rescued; removes nothing (the user still presses remove).
    worktreeRescue: (path) => rescueWorktree(String(path)),
    // The one button. `dryRun` defaults to TRUE everywhere in this module; the Settings button is
    // the only caller that ever passes false, and only on a press.
    worktreeReap: async (dryRun, confirmedPaths) => {
      // A real run removes only folders the confirm listed: no list, nothing removed (Review L2).
      const result = await reap({ dryRun: dryRun !== false, withSizes: true, confirmedPaths: (confirmedPaths ?? []).map(String) })
      return { removed: result.removed, failed: result.failed, bytesFreed: result.bytesFreed, dryRun: result.dryRun, plan: result.plan }
    },
    worktreeDiff: (path, base) => wt.worktreeDiff(path, base),
    workMergedHeads: async (projectId, heads) => {
      const project = (await store.loadProjects()).find((p) => (p as { id?: unknown })?.id === projectId) as { path?: unknown } | undefined
      return typeof project?.path === 'string' && Array.isArray(heads) ? wt.mergedHeads(project.path, heads) : { merged: {} }
    },
    worktreeCommit: async (path, message) => {
      try { return { ok: true, sha: await wt.commitAll(path, message) } } catch (e) { return { ok: false, error: String(e) } }
    },
    // Refused while another lane runs in the worktree (main's pty table). `ownTerminalId` is the one
    // lane the caller merges or discards on purpose and ends straight after: the session's Diff panel.
    // That lane is STOPPED by main, and only after every refusal has passed (Review N1).
    worktreeMerge: (worktreePath, sourceRoot, branch, baseBranch, ownTerminalId, commitMessage) =>
      wt.mergeBranch(worktreePath, sourceRoot, branch, baseBranch, { ptys: d.terminals.liveTerminals(), exceptTerminalId: ownTerminalId ?? undefined }, {
        stopLane: ownTerminalId ? () => d.terminals.kill(String(ownTerminalId)) : undefined,
        commitMessage: typeof commitMessage === 'string' && commitMessage.trim() ? commitMessage : undefined,
      }),
    worktreeDiscard: async (worktreePath, sourceRoot, branch, ownTerminalId) => {
      try {
        const message = await wt.discardBranch(worktreePath, sourceRoot, branch, { ptys: d.terminals.liveTerminals(), exceptTerminalId: ownTerminalId ?? undefined }, {
          stopLane: ownTerminalId ? () => d.terminals.kill(String(ownTerminalId)) : undefined,
        })
        return { ok: true, message }
      } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) } }
    },
    projectIdentity: async (path) => {
      const missing = !(await wt.pathExists(path))
      if (missing) return { dirty: 0, missing: true }
      const info = await wt.folderStatus(path)
      return { branch: info.branch, dirty: info.changes, missing: false }
    },

    // --- durable stores ----------------------------------------------------------------
    loadSessions: () => store.loadSessions(),
    loadProjects: () => store.loadProjects(),
    loadRoleDefaults: () => store.loadRoleDefaults(),
    loadTeam: () => store.loadTeam(),
    projectMemory: (projectPath) => projectMemory(String(projectPath)),
    projectDocRead: (projectPath, path) => readProjectDoc(String(projectPath), String(path)),
    projectDocWrite: (projectPath, path, text) => writeProjectDoc(String(projectPath), String(path), String(text ?? '')),
    projectMemoryDelete: (projectPath, path) => deleteProjectMemory(String(projectPath), String(path)),
    laneInstructions: (sessionId, cwd) => laneInstructions(typeof sessionId === 'string' && /^[0-9a-f-]{36}$/i.test(sessionId) ? sessionId : undefined, String(cwd ?? '')),
    backupProjects: (stamp) => store.backupProjects(stamp),
    planLimits: (force) => fetchPlanLimits(force ?? false),

    // --- project assets ----------------------------------------------------------------
    operatorHome: async () => store.operatorDir(),
    previewInspectOpen: async (url, x, y, w, h) => { if (!previewCdp?.isAttached()) previewApi.open(url, x, y, w, h) },

    // --- OS surface --------------------------------------------------------------------
    pickFolder: async () => {
      const picked = await dialog.showOpenDialog({ properties: ['openDirectory'] })
      return picked.canceled ? null : (picked.filePaths[0] ?? null)
    },
    revealPath: async (path) => { shell.showItemInFolder(path) },
    // Terminal link previews. The checks are in image-preview.ts: a regular file with an image
    // extension, and for the bytes at most IMAGE_PREVIEW_MAX_BYTES.
    // `within`: the folders the file has to be in for a read nobody clicked for (image-preview.ts).
    imageInfo: (path, within) => imageInfo(path, within),
    imagePreview: (path, within) => imagePreview(path, undefined, undefined, within),
    imageOpenSystem: async (path) => {
      const real = await imagePathForSystem(path)
      // `openPath` resolves to '' when the system opened the file, and to an error text otherwise.
      return real ? (await shell.openPath(real)) === '' : false
    },
    savePastedImage: async (dataB64, ext) => {
      const dir = await mkdtemp(join(tmpdir(), 'operator-paste-'))
      // The extension comes from a dropped file's name, and the path goes back into a pty
      // (lib/paste-image, security review R4), so only letters and digits are kept.
      const file = join(dir, `pasted-${Date.now()}.${safeExt(ext) ?? 'bin'}`)
      await writeFile(file, Buffer.from(dataB64, 'base64'))
      return file
    },
    // THE APP'S version, not Electron's. `app.getVersion()` reads the running bundle's
    // Info.plist — right when packaged, but under `electron .` it is Electron's own and the
    // gallery showed "v43.4.1". The SHELL's package.json is the source, and it is what the
    // packager stamps into Info.plist, so dev and packaged agree. (Reading the repo root
    // instead would report the Tauri app's version, which is a different number.)
    // ONE CALL for the whole Tuning page. The transcript scan and the chat.db query are joined
    // HERE rather than in the renderer so both halves describe the same window — two round trips
    // over a 30-day window would let transcripts land between them and the page paint two.
    // THE APP ANSWERS, the server asks — see `dispatch_requests` in chat-store. The bus
    // addresses come from `session-bus`, which reads Claude Code's own descriptors; Operator
    // never speaks the socket protocol itself.
    openDispatches: async () => {
      const rows = d.artifacts.openDispatches()
      if (!rows.length) return { requests: [], addresses: [], lanes: [] }
      const all = await readBusDescriptors()
      const sessions = bySession(all)
      // EACH LIVE LANE'S OWN PROCESS, by its pty pid (session-bus `laneDescriptor`): the address the
      // renderer uses when the tab has no Claude session id. On 2026-12-17 a woken lane's tab had
      // none for 26 minutes while its descriptor named the right session, name and socket, and two
      // dispatches to it were refused.
      const lanes = lanesByPty(d.terminals.list(), all)
      return {
        requests: rows,
        addresses: [...sessions.values()].map((s) => [s.sessionId, `uds:${s.socketPath}`] as const)
          .map(([sessionId, address]) => ({ sessionId, address })),
        lanes,
      }
    },
    answerDispatch: async (id, verdict) => {
      d.artifacts.answerDispatch(Number(id), verdict as { outcome: string })
    },
    // Scoped to this run: terminal ids restart at t0 every run, so a row from an earlier run
    // would name whichever lane holds that id now.
    pendingReleases: async () => d.artifacts.pendingReleases(String(process.pid)),
    // Operator typed work into this lane: the release no longer describes it.
    cancelRelease: async (terminalId) => { d.artifacts.cancelReleases(String(terminalId), String(process.pid), new Date().toISOString()) },
    getTuning: async (days) => {
      const n = Number(days) || 7
      // ONE WINDOW FOR BOTH HALVES, computed once here.
      //
      // `computeTuning` derives its own cutoff from `Date.now()` and the chat query used to
      // derive a second one a few milliseconds later, so the two halves described windows that
      // differed by however long the transcript scan took — seconds, on a 30-day window over
      // every project directory. A tool row could then belong to a session the lane table had
      // already excluded, and the page would render a lane whose p90 came from a turn outside
      // its own window.
      const sinceMs = n > 0 ? Date.now() - n * 86_400_000 : 0
      const since = sinceMs ? new Date(sinceMs).toISOString() : undefined
      const core = await computeTuning(n, sinceMs || undefined)
      return { ...core, toolOutput: d.chat.toolOutputStats(since) }
    },
    getUsageStats: (days) => computeUsage(days ?? 0),
    getUsageInsights: (days) => computeInsights(days ?? 0),
    checkUpdate: () => checkUpdate(),
    // The host carries the ONE question and the quit preparation — see `index.ts`. Without it
    // (no window, so nothing to ask in) the install is declined rather than attempted blind.
    installUpdate: async () => {
      if (!d.updateHost) return
      await installUpdate(d.updateHost)
    },
    getVersion: async () => {
      try {
        const pkg = JSON.parse(await readFile(join(__dirname, '..', '..', 'package.json'), 'utf8'))
        if (typeof pkg.version === 'string') return pkg.version
      } catch { /* packaged: fall through to the bundle's own version */ }
      return app.getVersion()
    },
  }

  const send: SendHandlers = {
    laneHoldNote: (op) => laneHolds.apply(op),
    terminalStart: (id, cols, rows) => d.terminals.start(id, cols, rows),
    terminalWrite: (id, data) => d.terminals.write(id, data),
    terminalResize: (id, cols, rows) => d.terminals.resize(id, cols, rows),
    noteSessionPort: (id, port) => d.terminals.noteSessionPort(id, port),
    worktreeAutoRemovalCheck: (trigger) => { void checkAutoRemoval(String(trigger)) },
    // Claims this process owns carry its pid, so another Operator on the same store keeps them.
    saveSessions: (sessions) => {
      const own = new Set(d.terminals.liveTerminals().map((t) => t.id))
      void store.saveSessions(Array.isArray(sessions) ? stampSessionClaims(sessions, own, process.pid) : sessions)
    },
    saveProjects: (projects) => { void store.saveProjects(projects); d.onProjectsSaved?.(projects) },
    saveRoleDefaults: (defaults) => { void store.saveRoleDefaults(defaults) },
    saveTeam: (team) => { void store.saveTeam(team) },
    setActiveSession: () => {},
    openExternal: (url) => { if (/^https?:\/\//i.test(url)) void shell.openExternal(url) },
    // The renderer asks on every mount, and since crash recovery a mount is not always something
    // the user did. Only the first reveal of a window shows it: `show()` also focuses, so showing
    // again on a reload would pull Operator in front of whatever the user is doing, or undo a
    // Cmd+H or a minimize.
    showMainWindow: () => {
      const w = d.getWindow()
      if (!w || revealed.has(w)) return
      revealed.add(w)
      w.show()
    },
    rendererReady: () => d.rendererReady?.(),
    quitApp: () => { app.quit() },
    quitDialogShown: () => d.quit.dialogShown(),
    quitDecision: (quit) => d.quit.decide(quit),
    quitSetAsk: (ask) => d.quit.setAsk(ask),
    toggleWindowMaximize: () => {
      const w = d.getWindow()
      if (!w) return
      if (w.isMaximized()) w.unmaximize()
      else w.maximize()
    },
    growWindowWidth: (delta) => {
      const w = d.getWindow()
      if (!w || w.isMaximized()) return
      const b = w.getBounds()
      w.setBounds({ ...b, width: Math.max(720, Math.round(b.width + delta)) })
    },
    // NO PROGRAMMATIC WINDOW DRAG EXISTS IN ELECTRON. Tauri's `startDragging()` has no
    // counterpart: a custom title bar is dragged with the CSS `-webkit-app-region: drag`, which
    // lives on the element — i.e. inside `src/renderer`. It is the one place where the
    // renderer's contract does not map onto Electron. See PORT-LEDGER.md.
    // That CSS now EXISTS (`.drag-region` in src/renderer/styles.css), so this no-op is the
    // finished shape of the method here, not a gap: the renderer still calls it on every
    // titlebar mousedown and there is nothing for it to do. WebKit doesn't implement the
    // property (verified: `CSS.supports('-webkit-app-region','drag')` is false there), so the
    // rule is inert under Tauri and its imperative path is untouched.
    previewInspectMove: (x, y, w, h) => previewApi.move(x, y, w, h),
    // While an Electron app is attached, the overlays live in ITS page (preview-cdp.ts); otherwise in
    // the Preview iframe (preview-inspect.ts). The renderer calls the same four either way.
    previewInspectClose: () => { if (previewCdp?.isAttached()) previewCdp.closeOverlays(); else previewApi.close() },
    previewInspectSetVisible: (visible) => previewApi.setVisible(visible),
    previewInspectConfigure: (config) => { if (previewCdp?.isAttached()) previewCdp.configure(config); else previewApi.configure(config) },
    previewInspectClearAnchor: () => { if (previewCdp?.isAttached()) previewCdp.clearAnchor(); else previewApi.clearAnchor() },
    previewCdpDetach: () => previewCdp?.detach(),
    previewCdpEditCommand: (msg) => { void previewCdp?.editCommand(msg) },
    previewCdpInput: (ev) => { void previewCdp?.input(ev) },
    startWindowDrag: () => {},
    setDockIcon: (variant) => {
      if (process.platform !== 'darwin' || !app.dock) return
      const icon = join(__dirname, '..', '..', '..', 'src-tauri', 'icons', variant === 'light' ? 'icon.png' : 'icon.png')
      const img = nativeImage.createFromPath(icon)
      if (!img.isEmpty()) app.dock.setIcon(img)
    },
    // Chromium's own unresponsive/responsive events are the equivalent of the Rust stall
    // watchdog and belong in the shell, not on this channel. Accepted and dropped so the
    // renderer's 1/s call is not an unhandled-channel warning every second.
    rendererHeartbeat: () => {},
    announceLog: (line) => { void logAnnounce(String(line)) },
    needsYouContext: (context) => { d.needsYou?.setContext(context) },
  }

  for (const [method, handler] of Object.entries(invoke) as Array<[ApiMethod, (...a: unknown[]) => unknown]>) {
    ipcMain.handle(channel(method), (_e, ...args) => handler(...args))
  }
  for (const [method, handler] of Object.entries(send) as Array<[ApiMethod, (...a: unknown[]) => void]>) {
    ipcMain.on(channel(method), (_e, ...args) => handler(...args))
  }

  // The ledger is not decoration: assert at boot that every method SPEC calls `native` is
  // actually registered. A method marked native with no handler is the exact bug this typed
  // layer exists to prevent, and it is the one thing the types cannot catch (the handler maps
  // are Partial by design).
  const registered = new Set<string>([...Object.keys(invoke), ...Object.keys(send)])
  const missing = (Object.keys(SPEC) as ApiMethod[]).filter(
    (m) => SPEC[m].impl === 'native' && SPEC[m].delivery !== 'event' && SPEC[m].delivery !== 'local' && !registered.has(m),
  )
  if (missing.length) console.error('[shell] SPEC says native but no handler is registered:', missing.join(', '))
  else console.error(`[shell] ${registered.size} native IPC handlers registered; ${(Object.keys(SPEC) as ApiMethod[]).filter((m) => SPEC[m].impl === 'mock').length} methods still on the mock`)
}
