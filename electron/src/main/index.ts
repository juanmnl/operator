// Main process — lifecycle, the window, the navigation guards, and the MCP branch.
//
// Written as the shell we would KEEP, not scaffolding: context isolation on, sandbox on, node
// integration off, and every way a webview can be talked into leaving the app closed off
// explicitly. That last part is not hygiene theatre — Operator has already lost a window to it
// (2026-08-14: a stray Finder drop navigated the WKWebView to `file:///…/image.png`, and
// closing the resulting window killed every lane's pty).
import { app, BrowserWindow, Menu, Notification, session, shell } from 'electron'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { TerminalManager, activePortRanges } from './terminals'
import { Transcript, type DispatchEvent, type ReplyEvent, type DeliveryEvent, type PromptEvent, type SkippedEvent } from './transcript'
import type { AgentSession, NarrationEntry, Project } from '../../../src/shared/types'
import { ChatStore, ArtifactStore } from './chat-store'
import { QuitGuard, isBusy } from './quit'
import { readBusDescriptors } from './session-bus'
import { registerIpc, broadcast } from './ipc'
import { HOME_ARG } from '../shared/operator-api'
import { startBench } from './bench'
import { serve as serveMcp } from './mcp-serve'
import { isAllowedNavigation } from './navigation'
import { installCrashRecovery, logRendererGone } from './renderer-recovery'
import { createReadyFallback, createRendererGate, READY_FALLBACK_MS } from './renderer-gate'
import { installPreviewInspect, previewApi } from './preview-inspect'
import { installPreviewCdp, previewCdp } from './preview-cdp'
import { ownCdpPort } from './preview-cdp-port'
import { appMenuTemplate } from './app-menu'
import { createTray, type OperatorTray, type TrayProject } from './tray'
import { reapOrphanedDevServers } from './reap'
import { releaseLeasesOf } from './leases'
import { checkAutoRemoval, reconcileAtBoot, reapOnQuit, releaseWorktreeOnExit, setLivePtyCwds } from './worktree-reap'
import { CheckoutWatcher } from './checkout-health'
import { onAppActivated, onWindowFocused } from './activation'
import { loadProjects, loadSessions, operatorDir } from './store'
import { SentPositions } from './sent-positions'
import { aggregateState, buildDots, frameImage, startTrayAnimation, type TrayPhase } from './tray-anim'
import { ClaudeVersionWatcher } from './claude-version'
import { McpConfigWatcher } from './mcp-config'
import { MemoryPressureWatcher, fakePressureFile, pressureSource } from './memory-pressure'
import { UpdateCounter, resourceLine, startResourceLog } from './resource-log'
import { logPhase } from './phase-log'
import { memorySnapshot, readMemTable } from './lane-memory'
import { LastRunRecorder, lastRunFile } from './last-run'
import { createNeedsYouNotifier, userIsLooking, type NeedsYouNotifier } from './needs-you-notify'
import { createNeedsYouWatch, needsYouLanesNow, type NeedsYouWatch } from './needs-you-watch'

// Bundled to CJS (node-pty is a native CJS addon and a sandboxed preload has no ESM loader),
// so `__dirname` is the real thing here — `import.meta.url` compiles to an empty string.
const here = __dirname

/** The dev server the renderer is served from. Operator reserves a port per worktree, so this
 *  is passed in rather than hardcoded — a spike that squats 1420 fights the real app. */
const DEV_URL = process.env.OPERATOR_ELECTRON_URL ?? null

let mainWindow: BrowserWindow | null = null
let terminals: TerminalManager | null = null
let transcript: Transcript | null = null
let chat: ChatStore | null = null
let artifacts: ArtifactStore | null = null
let tray: OperatorTray | null = null
/** The project list as last loaded or saved, for the menu bar menu's project and role names. */
let trayProjects: TrayProject[] = []
let trayPhase: TrayPhase = 'idle'
let stopTrayAnim: (() => void) | null = null
let sweepTimer: ReturnType<typeof setInterval> | null = null
/** Answered dispatch requests hold the whole text of every dispatch. Run at start and with the sweep. */
function pruneDispatches(): void {
  try { artifacts?.pruneDispatches() } catch (e) { console.error('[artifacts] dispatch requests not pruned:', e) }
}
let checkouts: CheckoutWatcher | null = null
let claudeVersion: ClaudeVersionWatcher | null = null
let mcpConfig: McpConfigWatcher | null = null
let memory: MemoryPressureWatcher | null = null
const sessionUpdates = new UpdateCounter()
let stopResourceLog: (() => void) | null = null
/** last-run.json: this run's live lanes, and whether it ended through teardown (last-run.ts). */
let lastRun: LastRunRecorder | null = null
let lastRunTimer: ReturnType<typeof setInterval> | null = null
/** The needs-you notification and Dock badge (needs-you-notify.ts). Set in `boot`. */
let needsYou: NeedsYouNotifier | null = null
let needsYouWatch: NeedsYouWatch | null = null

/** How often last-run.json is re-checked for a lane that called worktree_done. The MCP server
 *  records a release in the store, not through main, so nothing else announces it. */
const LAST_RUN_SYNC_MS = 15_000

/** Lane dispatches and replies, held while no renderer can route them (renderer-gate.ts). Released
 *  by the renderer's `rendererReady` once its lane tabs are back. */
type RoutedEvent =
  | { method: 'onOrchestratorDispatch'; payload: DispatchEvent }
  | { method: 'onOrchestratorReply'; payload: ReplyEvent }
  | { method: 'onDirectiveSkipped'; payload: SkippedEvent }
const routed = createRendererGate<RoutedEvent>((e) => {
  if (!mainWindow || mainWindow.isDestroyed()) return false
  if (e.method === 'onOrchestratorDispatch') broadcast(mainWindow, e.method, e.payload)
  else broadcast(mainWindow, e.method, e.payload)
  return true
}, {
  // A skipped directive is only a Comms record: routed whatever its age, and never counted toward
  // or dropped by the limit, so the record is always written (review #4218 N1).
  exempt: (e) => e.method === 'onDirectiveSkipped',
  // Held past the age limit (the window was closed): shown to the user, not routed (review M2).
  // Replies are already in the channel (`appendReply` runs before the gate); dispatches are listed
  // so they can be sent again by hand.
  onExpired: (expired, dropped) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    broadcast(mainWindow, 'onHeldExpired', {
      dispatches: expired.flatMap((e) => (e.method === 'onOrchestratorDispatch' ? [{ role: e.payload.role, task: e.payload.task, terminalId: e.payload.terminalId }] : [])),
      replies: expired.flatMap((e) => (e.method === 'onOrchestratorReply' ? [{ to: e.payload.to, projectId: e.payload.projectId }] : [])),
      dropped,
    })
  },
})

/** The app loaded and never said its tabs are back. Released anyway, with a record, rather than
 *  holding every dispatch with nothing on screen (review M1). */
const readyFallback = createReadyFallback(() => {
  if (routed.isReleased()) return
  const held = routed.held()
  console.error(`[shell] no rendererReady ${READY_FALLBACK_MS / 1000}s after the app loaded; releasing ${held} held events`)
  void logRendererGone({ at: new Date().toISOString(), reason: 'ready-timeout', exitCode: 0, reloaded: false, held })
  routed.release()
})

/** How often the live app re-checks for its own leaked lanes. See the call site. */
const ABANDONED_SWEEP_MS = 10 * 60 * 1000

/** The ONLY origins this app may navigate to. Anything else — a dropped file, a link the
 *  renderer mishandled, a redirect — is refused and, if it looks like a real web URL, handed to
 *  the system browser instead. The decision itself lives in `navigation.ts` so it is testable
 *  without a window. */
const allowNavigation = (url: string) => isAllowedNavigation(url, DEV_URL, join(here, '..', 'renderer'))

function installNavigationGuards(win: BrowserWindow): void {
  const wc = win.webContents

  // THE DROP BACKSTOP. A file dropped on a webview is a navigation, and the default answer is
  // "yes". Prevented here even though the preload also cancels the drop event: the renderer is
  // the layer that can be mid-reload, crashed, or not listening yet, and this is the layer that
  // cannot.
  wc.on('will-navigate', (e, url) => {
    if (allowNavigation(url)) return
    e.preventDefault()
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  })
  // Same guard, the redirect path — `will-navigate` does not fire for a server-side redirect.
  wc.on('will-redirect', (e, url) => { if (!allowNavigation(url)) e.preventDefault() })
  // `window.open` / target=_blank: never a new Electron window, always the system browser.
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // No <webview> tags. Nothing uses one, and an open door means a future preview surface can
  // quietly get node access.
  wc.on('will-attach-webview', (_e, webPreferences) => {
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
  })
}

/** Load the app itself into the window — the first load, and every recovery reload. */
function loadApp(win: BrowserWindow): void {
  if (DEV_URL) void win.loadURL(DEV_URL)
  else void win.loadFile(join(here, '..', 'renderer', 'index.html'))
}

/** Main's side of a renderer going away (crash, or a navigation replacing it). Nothing the old
 *  renderer set up in main is still wanted:
 *  - Lane dispatches and replies are held for the next renderer instead of being sent into the gap.
 *  - The Preview's CDP attachment is dropped. Only the renderer's unmount detaches it, a crashed
 *    renderer never unmounts, and while it stays attached Inspect is routed to the other app's page
 *    and its screencast keeps encoding frames nobody receives. The web preview's overlays go too.
 *  Each step runs on its own: one that throws must not skip the others. */
function rendererLeaving(): void {
  const steps: [string, () => void][] = [
    ['hold', () => routed.hold()],
    ['ready fallback', () => readyFallback.leaving()],
    ['preview cdp detach', () => previewCdp?.detach()],
    ['preview overlays close', () => previewApi.close()],
  ]
  for (const [name, step] of steps) {
    try { step() } catch (e) { console.error(`[shell] renderer leaving: ${name} failed:`, e) }
  }
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 720,
    // TAURI PARITY, and it is the traffic lights that decide it. `tauri.conf.json` asks for
    // `titleBarStyle: "Overlay"` + `hiddenTitle` — a standard titled window with a transparent,
    // full-size content view, buttons where AppKit puts them. Electron's equivalent is `hidden`;
    // `hiddenInset` is the TOOLBAR variant, which enlarges the buttons and spreads them (measured
    // on the packaged 0.17.0: ~13pt lights on 23pt centres, 23.75pt below the top edge, against
    // the standard 12pt on 20pt centres), and the explicit `trafficLightPosition` that used to
    // sit here only moved that wrong geometry around.
    titleBarStyle: 'hidden',
    show: false, // the renderer calls showMainWindow(), exactly as it does under Tauri
    backgroundColor: '#0b0d10',
    webPreferences: {
      preload: join(here, '..', 'preload', 'index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      additionalArguments: [`${HOME_ARG}${homedir()}`],
      // Runs the preload in the Preview <iframe> so a lane's dev server cannot badge Operator's
      // Dock tile. Sandboxed, so no node there either, and the preload exposes nothing to a
      // subframe; see preload/index.ts.
      nodeIntegrationInSubFrames: true,
      webSecurity: true,
      // A background Chromium renderer is throttled to ~1fps with coalesced timers. Operator's
      // whole premise is that a lane you are not looking at keeps working.
      backgroundThrottling: false,
    },
  })

  installNavigationGuards(win)
  installCrashRecovery(win, { loadApp: () => loadApp(win), quitting: () => teardownPromise !== null, rendererLeaving, rendererLoaded: () => readyFallback.loaded() })
  startBench(win)
  win.on('resize', () => broadcast(win, 'onWindowResize'))
  // Activation → page focus → the renderer picks the element (activation.ts, src/renderer/lib/refocus).
  win.on('focus', () => { onWindowFocused(win, () => broadcast(win, 'onWindowActivated')); needsYouWatch?.pass() })
  win.on('closed', () => { mainWindow = null })

  loadApp(win)
  return win
}

/** How long quit will wait for the lane trees to be reaped before going anyway.
 *
 *  `killAll` reaps concurrently and its own grace period is 1.5s, so the honest worst case is a
 *  little over that. This ceiling exists because the alternative failure mode is an app that
 *  cannot be quit — and a leaked dev server is a far smaller problem than that. */
const TEARDOWN_DEADLINE_MS = 4000
/** How long teardown waits for last-run.json's clean write before it starts killing lanes. One
 *  small file; the cap is for a boot still holding the lock when quit comes. */
const LAST_RUN_FREEZE_WAIT_MS = 1000

/** Memoized so every path into quit (`QuitGuard.decide`, the guard's non-asking branches,
 *  `will-quit`) waits on the SAME teardown rather than starting a second one. */
let teardownPromise: Promise<void> | null = null

/** Has teardown finished? `will-quit` holds the quit open for exactly ONE pass while teardown
 *  runs, and reads this to know it must not hold again.
 *
 *  THE UPDATE PATH SETS IT DELIBERATELY. `quitAndInstall(false, true)` relaunches us after the
 *  installer runs, and that hand-off wants an uninterrupted quit — a `preventDefault()` in the
 *  middle of it is the same shape as the veto that broke the install in the first place. So the
 *  install runs teardown to completion FIRST and then sets this, leaving `will-quit` nothing to
 *  hold. */
let tornDown = false


function teardown(): Promise<void> {
  if (teardownPromise) return teardownPromise
  teardownPromise = (async () => {
    // Before anything is killed: the lanes running now are the ones this run had, and the kills
    // below (quit or update install) must not take them off the list. The run is marked clean in
    // the same write and it is awaited here, so an install or a logout that ends the app during
    // `killAll` is still read as a quit, not a crash (last-run.ts). A crash never gets here.
    if (lastRunTimer) { clearInterval(lastRunTimer); lastRunTimer = null }
    stopResourceLog?.(); stopResourceLog = null
    try {
      await Promise.race([lastRun?.freeze() ?? Promise.resolve(), new Promise<void>((r) => setTimeout(r, LAST_RUN_FREEZE_WAIT_MS))])
    } catch (e) {
      console.error('[shell] last-run write failed:', e)
    }
    transcript?.stop()
    needsYouWatch?.stop()
    // AWAITED, and it is why teardown is async at all: `killAll` now reaps each lane's whole
    // process tree, and quit must not race the app's exit against the SIGTERM it just sent to a
    // dev server. Quitting used to leak exactly as much as closing a lane did.
    try {
      await Promise.race([
        terminals?.killAll() ?? Promise.resolve(),
        new Promise<void>((r) => setTimeout(r, TEARDOWN_DEADLINE_MS)),
      ])
      await releaseLeasesOf(process.pid)
    } catch (e) {
      console.error('[shell] teardown reap failed:', e)
    }
    // DEFECT #1 of the worktree lifecycle audit: `teardown` never touched worktrees, so every
    // worktree-backed lane still open at quit — a routine way to stop the app, given hours-long
    // agent runs — permanently orphaned its directory. 71 of 107 directories (28.4 GB) were
    // already in that state.
    //
    // AWAITED, and in MAIN. Both halves matter: awaited so the app does not exit out from under
    // the removal, and in main so a renderer respawn cannot take the continuation with it (the
    // other half of defect #2). Bounded by the same teardown deadline as the pty reap above —
    // an app that cannot be quit is worse than a directory that survives one more launch, and
    // boot finds it again anyway.
    try {
      await Promise.race([reapOnQuit(), new Promise<void>((r) => setTimeout(r, TEARDOWN_DEADLINE_MS))])
    } catch (e) {
      console.error('[shell] worktree reap on quit failed:', e)
    }
    chat?.close()
    artifacts?.close()
    if (sweepTimer) { clearInterval(sweepTimer); sweepTimer = null }
    claudeVersion?.stop()
    mcpConfig?.stop()
    memory?.stop()
    stopTrayAnim?.()
    stopTrayAnim = null
    tray?.destroy()
    tray = null
  })()
  return teardownPromise
}

function boot(): void {
  const win = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null)

  // Operator's own badge counts lanes that need the user (needs-you-notify.ts) and starts at zero,
  // so any badge present now is one a previewed page set through the Badging API before the
  // preloads blocked it (see preload/badge-block.ts). Clear it.
  app.setBadgeCount(0)
  // Service workers are the one context the frame preloads cannot reach. Before the window, so a
  // previewed page's worker never starts without it.
  session.defaultSession.registerPreloadScript({
    type: 'service-worker',
    id: 'operator-badge-block',
    filePath: join(here, '..', 'preload', 'service-worker.cjs'),
  })

  // BEFORE the first port is handed out. A previous run that crashed or was force-quit leaves
  // its dev servers bound to ports in the same 1420-1520 range this run is about to allocate
  // from, and the collision reaches the user as a lane whose dev server "won't start".
  // Not awaited: it takes up to its own grace period and nothing about opening the window
  // depends on it. It never throws, and it never signals anything it cannot prove is orphaned —
  // see `reapOrphanedDevServers`.
  void reapOrphanedDevServers(loadSessions)

  // Say which port windows this instance hands out. A dev instance (unpackaged, or a non-default
  // OPERATOR_DIR) uses its own, because it cannot see the installed app's leases (port-ranges.ts).
  {
    const r = activePortRanges()
    console.error(`[ports] ${r.isolated ? 'dev instance' : 'installed app'}: lane dev ports ${r.dev.base}-${r.dev.max}, CDP ports ${r.cdp.base}-${r.cdp.max}`)
  }

  // AND THEN EVERY TEN MINUTES, because the boot sweep can only ever collect what a PREVIOUS
  // run left. A close that raced or threw, or a lane whose server outlived it while this same
  // app kept running, produces rows the boot sweep will refuse for as long as this process
  // lives — their `OPERATOR_APP_PID` is alive, which is the boot sweep's strongest reason to
  // leave a row alone. See `TerminalManager.sweepAbandoned`.
  //
  // Ten minutes because the cost is one `ps -E` pair (the expensive form — it dumps every
  // process's environment) and the thing being caught is a leak measured in hours and days, not
  // seconds. `unref` so a pending timer can never be what keeps the app from exiting.
  // The same sweep also looks for lanes whose checkout was removed outside Operator — the one
  // chance to notice for a lane that has gone quiet (see checkout-health.ts).
  sweepTimer = setInterval(() => { void terminals?.sweepAbandoned(); void checkouts?.sweep(); pruneDispatches() }, ABANDONED_SWEEP_MS)
  sweepTimer.unref?.()

  // DEFECT #5: nothing at launch ever cross-referenced `~/.operator/worktrees` against
  // `sessions.json`, provenance and `git worktree list`, so a directory orphaned by any of the
  // close-path gaps was never revisited by anything, ever. This is that pass — it also retries
  // removals that were requested and interrupted, and queues the ended sessions whose only
  // remaining removal trigger was a renderer-only tab the user never dismissed (defect #3).
  //
  // Not awaited: it shells out to git once per source repo and nothing about opening the window
  // depends on it. It never throws. It removes only what someone already asked to remove and an
  // interruption stopped; everything else it only reports while `AUTO_REAP_ON_TRIGGERS` is false.
  // Wired BEFORE the boot pass reads any claim: a `sessions.json` claim is trusted only where this
  // table backs it, and an un-wired table means "trust the file". `terminals` may be unset for the
  // first moments; the closure answers an empty table then, which is the truth at boot.
  setLivePtyCwds(() => terminals?.liveCwds() ?? [])
  void reconcileAtBoot()

  checkouts = new CheckoutWatcher(
    () => terminals?.liveTerminals() ?? [],
    (list) => { const w = win(); if (w) broadcast(w, 'onCheckoutGone', list) },
  )
  terminals = new TerminalManager(
    (id, data) => {
      const w = win()
      if (w) broadcast(w, 'onTerminalData', id, data)
      checkouts?.noteActivity(id)
    },
    (id, code, signal, selfExit, laneCwd) => {
      const w = win()
      if (w) broadcast(w, 'onTerminalExit', id, code, signal, selfExit)
      checkouts?.forget(id)
      // A lane that called worktree_done has its worktree removed now that it has ended.
      if (artifacts) void releaseWorktreeOnExit(id, laneCwd, artifacts)
      // Report-only: what the automatic worktree rule would take now that a lane ended on its own.
      if (selfExit) void checkAutoRemoval('lane-exit')
    },
    () => { void lastRun?.sync() },
  )
  transcript = new Transcript(new SentPositions(join(operatorDir(), 'transcript-sent.json')))
  transcript.ptyPidOf = (id) => terminals?.ptyPid(id)
  chat = new ChatStore()
  artifacts = new ArtifactStore()
  pruneDispatches()

  // Which lanes this run has, for the next boot. Read the previous run's record and claim the file
  // before any lane can spawn into it; writes queued before then wait for the claim.
  lastRun = new LastRunRecorder({
    file: lastRunFile(),
    self: { pid: process.pid, startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString() },
    // With the conversation each lane's CLI is in now, when it moved off its launch id (`/clear`).
    lanes: () => (terminals?.liveLanes() ?? []).map((l) => {
      const resumeInto = transcript?.resumeTarget(l.terminalId)
      return resumeInto ? { ...l, resumeInto } : l
    }),
    openReleases: () => new Set((artifacts?.pendingReleases(String(process.pid)) ?? []).map((r) => r.terminalId)),
  })
  void lastRun.open({ releasesOf: (pid, since) => artifacts?.releasesOfRun(pid, since) ?? [] })
    .then((verdict) => {
      console.error(`[last-run] previous run: ${verdict}`)
      // A restored lane asks for the dev port it had in that run (terminals `previousPorts`).
      terminals?.rememberPorts(lastRun?.previousPorts() ?? [])
    })
  lastRunTimer = setInterval(() => { void lastRun?.sync() }, LAST_RUN_SYNC_MS)
  lastRunTimer.unref?.()

  // The tailer's outputs. `chat` is persisted BEFORE the event goes out, matching the Rust —
  // the frontend's re-read on a reply relies on the row already being there.
  // The tailer assigns the durable seq (it owns the tool-call→result pairing); main just
  // persists what it is handed.
  transcript.on('chat', (sessionId: string, entries: Array<[number, NarrationEntry]>) => {
    chat?.append(sessionId, entries)
  })
  transcript.on('dispatch', (d: DispatchEvent) => routed.send({ method: 'onOrchestratorDispatch', payload: d }))
  transcript.on('reply', (r: ReplyEvent) => {
    // PERSIST, then emit — the order the Rust guarantees, and what the channel's re-read relies
    // on: the event is a live notification, not the delivery mechanism.
    chat?.appendReply(r.id, r.sessionId, r.projectId, r.to, r.text, r.ts)
    routed.send({ method: 'onOrchestratorReply', payload: r })
  })
  // The lane's own `SendMessage` result, for the bus dispatch path. No persistence: this is a
  // confirmation about a task that already exists, and the task is the durable record.
  transcript.on('delivery', (d: DeliveryEvent) => { const w = win(); if (w) broadcast(w, 'onLaneDelivery', d) })
  // Found unsent at a resume and too old to send (transcript `UNSENT_MAX_AGE_MS`): for the Comms log
  // only. Held like a dispatch, so it reaches the renderer once its tabs are back.
  transcript.on('skipped', (k: SkippedEvent) => {
    console.warn(`[transcript] lane ${k.terminalId}: ${k.kind} to ${k.to} found unsent at the resume, written ${k.ageMs === undefined ? 'at an unknown time' : `${Math.round(k.ageMs / 60_000)} min before it`}; not sent`)
    routed.send({ method: 'onDirectiveSkipped', payload: k })
  })
  // A lane that called worktree_done and then took a new prompt is working again: its release is
  // cancelled, so its directory is not removed at exit and dispatch does not retire it. Every path
  // that puts work into a lane, including a person typing into its terminal, ends up here.
  transcript.on('prompt', (p: PromptEvent) => {
    try { artifacts?.cancelReleasesBefore(p.terminalId, String(process.pid), p.at, new Date().toISOString()) } catch { /* store gone at shutdown */ }
  })
  transcript.on('sessions', (sessions: AgentSession[]) => {
    const w = win()
    if (w) { broadcast(w, 'onSessionUpdate', sessions); sessionUpdates.add(sessions) }
    refreshTray()
  })

  // One line every five minutes with what Operator and its lanes are using (resource-log.ts).
  stopResourceLog = startResourceLog(async () => resourceLine({
    at: new Date().toISOString(),
    version: app.getVersion(),
    uptimeSec: process.uptime(),
    // `percentCPUUsage` is the average since the previous call, so it covers the whole interval.
    procs: app.getAppMetrics().map((m) => ({ type: m.type, cpuPercent: m.cpu.percentCPUUsage, memoryKb: m.memory.workingSetSize })),
    snapshot: await readMemTable()
      .then((rows) => memorySnapshot(rows, terminals!.list().filter((t) => t.alive).map((t) => ({ id: t.id, pid: t.pid })), process.pid))
      .catch(() => null),
    updates: sessionUpdates.take(),
    tracks: transcript!.trackCounts(),
    pressure: memory?.current() ? String(memory.current()!.level) : null,
  }))

  transcript.start({
    isAlive: (id) => terminals!.isAlive(id),
    isActive: (id) => terminals!.activeWithin(id, 1500),
    // The tailer polls once a second and Claude Code writes the prompt's record at submit, so the
    // record is normally read within a second or two of the Return.
    submittedRecently: (id) => terminals!.submittedWithin(id, 5000),
    // Claude Code's own descriptors say when a lane shows a permission prompt or a dialog
    // (session-bus `waitingState`); the transcript cannot.
    busDescriptors: readBusDescriptors,
    // Where the transcript and the descriptor disagree for long (~/.operator/logs/phase.log).
    logPhase: (line) => { void logPhase(line) },
  })

  const quit = new QuitGuard(
    () => mainWindow,
    () => transcript!.liveLanes((id) => terminals!.isAlive(id))
      .filter((l) => isBusy(l.phase))
      .map((l) => ({ terminalId: l.terminalId, project: l.project, phase: l.phase })),
    // The idle ones go too, and are counted in one line of the dialog.
    () => transcript!.liveLanes((id) => terminals!.isAlive(id)).filter((l) => !isBusy(l.phase)).length,
    teardown,
  )
  quit.install()

  installPreviewInspect(
    () => mainWindow,
    (anchored) => { const w = win(); if (w) broadcast(w, 'onPreviewAnchor', anchored) },
  )
  // An attached Electron app's picks and anchor arrive as the same events the web preview uses.
  installPreviewCdp({
    frame: (f) => { const w = win(); if (w) broadcast(w, 'onPreviewCdpFrame', f) },
    pick: (data) => { const w = win(); if (w) broadcast(w, 'onPreviewPick', data) },
    anchor: (anchored) => { const w = win(); if (w) broadcast(w, 'onPreviewAnchor', anchored) },
    edit: (data) => { const w = win(); if (w) broadcast(w, 'onPreviewCdpEdit', data) },
    detached: (reason) => { const w = win(); if (w) broadcast(w, 'onPreviewCdpDetached', reason) },
  })
  // Electron's default menu, rebuilt, plus the Preview's View-menu accelerators. See app-menu.ts.
  Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate((command) => { const w = win(); if (w) broadcast(w, 'onMenuCommand', command) })))
  // THE INSTALL HOST — the ordering that makes "Install & Restart" actually install.
  //
  // `confirm` asks through the guard, once, up front. `prepareQuit` then disarms the guard AND
  // runs teardown to completion before `quitAndInstall` is called, so nothing between the
  // decision and the relaunch can veto: not the guard (disarmed), not `will-quit` (nothing left
  // to hold). Both were cancelling the install before, and only the first was obvious.
  const updateHost: import('./updater').InstallHost = {
    confirm: (version) => quit.askInstall(version),
    prepareQuit: async () => {
      quit.beginQuitting()
      await Promise.race([teardown(), new Promise<void>((r) => setTimeout(r, TEARDOWN_DEADLINE_MS))])
      tornDown = true
    },
    // The updater's watchdog, for a `quitAndInstall` that did not quit after teardown ran. The
    // guard is already disarmed and `tornDown` set, so this goes straight through `will-quit`.
    quitAnyway: () => app.quit(),
  }

  // Which Claude Code is installed, re-read once a minute. A lane records the version it spawned
  // on, and the renderer offers a restart when this moves past it (see claude-version.ts).
  claudeVersion = new ClaudeVersionWatcher((v) => { const w = win(); if (w) broadcast(w, 'onClaudeVersion', v) })
  claudeVersion.start()

  // Which MCP servers each lane's files name, re-stat'ed once a minute and re-read only when a file
  // moved. A lane records its print at spawn; the renderer offers a restart when they differ
  // (mcp-config.ts, lib/mcp-update). Files only: never `claude mcp list`.
  const lanesNow = terminals
  mcpConfig = new McpConfigWatcher({
    lanes: () => lanesNow?.mcpLanes() ?? [],
    onChange: (prints) => { const w = win(); if (w) broadcast(w, 'onMcpServers', prints) },
  })
  mcpConfig.start()

  // The kernel's memory-pressure level, polled (memory-pressure.ts). macOS only: the sysctl names
  // are Darwin's. A dev build may read a fake level from OPERATOR_MEMORY_PRESSURE_FILE instead.
  const fakePressure = fakePressureFile(app.isPackaged, process.env)
  if (process.platform === 'darwin' || fakePressure) {
    memory = new MemoryPressureWatcher((p) => { const w = win(); if (w) broadcast(w, 'onMemoryPressure', p) }, pressureSource(fakePressure))
    memory.start()
  }

  // A lane that needs the user, while they are not looking at the window: a notification whose click
  // opens the lane, and the Dock badge. The watch decides which lanes and when.
  const looking = () => userIsLooking(win())
  needsYou = createNeedsYouNotifier({
    isSupported: () => Notification.isSupported(),
    create: (opts) => new Notification({ ...opts, silent: false }),
    looking,
    showWindow,
    rendererListening: () => routed.isReleased(),
    opened: (laneKey) => { const w = win(); if (w) broadcast(w, 'onNeedsYouOpen', laneKey) },
    setBadge: (n) => { app.setBadgeCount(n) },
  })
  needsYouWatch = createNeedsYouWatch({
    lanes: (context, turnFloorOf) => needsYouLanesNow({
      tabs: terminals?.liveLanes() ?? [], sessions: transcript?.reportedSessions() ?? [], projects: trayProjects as Project[],
      askedHere: (id) => transcript?.askedHere(id),
    }, context, turnFloorOf),
    looking,
    notifier: needsYou,
  })
  needsYouWatch.start()
  registerIpc({ terminals, transcript, chat, artifacts, quit, updateHost, claudeVersion, mcp: mcpConfig, checkouts, memory: memory ?? undefined, lastRun, needsYou: needsYouWatch, onProjectsSaved: (projects) => { try { artifacts?.noteTasks(projects) } catch (e) { console.error('[artifacts] task refs not recorded:', e) } trayProjects = (projects as TrayProject[]).filter((p) => p && typeof p.id === 'string'); refreshTray() }, getWindow: () => mainWindow, rendererReady: () => { readyFallback.ready(); routed.release(); needsYou?.rendererReady() } })
  mainWindow = createWindow()

  // The menu bar. AFTER the window, because "Show Operator" shows it — and it is the one way
  // back to a hidden app, so it must never be the thing that failed to start: a tray that
  // throws (no menu bar at all, a display swapped mid-launch) must not take the app with it.
  try {
    // `quit` is `app.quit()`: it fires `before-quit`, where QuitGuard asks before ending lanes that
    // are mid-turn, exactly as ⌘Q does. A lane row opens that lane through the notifier's click path.
    tray = createTray({ showWindow, openLane: (laneKey) => { if (needsYou) needsYou.open(laneKey); else showWindow() }, quit: () => app.quit() })
    refreshTray()
    // The names come from projects.json. Read once here; every later save reaches `onProjectsSaved`.
    void loadProjects().then((projects) => {
      if (!trayProjects.length) trayProjects = (projects as TrayProject[]).filter((p) => p && typeof p.id === 'string')
      refreshTray()
    }).catch(() => { /* an unreadable file reads as no projects: lanes are grouped by folder */ })
    // The icon breathes with the fleet. The animator PULLS `trayPhase` rather than being pushed
    // at, so a missed `sessions` event cannot leave it stuck mid-twinkle.
    const dots = buildDots()
    stopTrayAnim = startTrayAnimation(() => trayPhase, (state, t) => tray?.setImage(frameImage(dots, state, t)))
  } catch (e) {
    console.error('[shell] tray unavailable:', e)
  }
}

/** Show and focus the main window, recreating it if it is gone — the same answer `activate`
 *  gives. Closing the window is not quitting on macOS, and the lanes keep running behind it.
 *  True when it had to create the window. */
function showWindow(): boolean {
  const created = !mainWindow || mainWindow.isDestroyed()
  if (created) mainWindow = createWindow()
  mainWindow!.show()
  mainWindow!.focus()
  return created
}

/** Relabel the tray from the same lane list the quit guard reads, so the menu and the guard
 *  cannot disagree about what is running. */
function refreshTray(): void {
  if (!tray || !transcript || !terminals) return
  const lanes = transcript.liveLanes((id) => terminals!.isAlive(id))
  // The icon first: it does not depend on the menu, and must keep its state if the menu fails.
  trayPhase = aggregateState(lanes)
  // This runs on every session update. A throw here (one entry of projects.json the menu cannot
  // read) would be thrown into the tailer's `sessions` event on every update, so it is caught: the
  // menu keeps its last rows and the reason is logged once per distinct message.
  try {
    // The tailer knows each lane's phase; the terminal table knows its tab key, project and role.
    const tabs = new Map(terminals.liveLanes().map((l) => [l.terminalId, l]))
    tray.refresh(lanes.map((l) => {
      const tab = tabs.get(l.terminalId)
      return { terminalId: l.terminalId, laneKey: tab?.key, projectId: tab?.projectId ?? (l.projectId || undefined), roleId: tab?.roleId, cwd: tab?.cwd ?? l.project, phase: l.phase }
    }), trayProjects)
    trayRefreshError = ''
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (message !== trayRefreshError) console.error('[shell] menu bar menu not updated:', e)
    trayRefreshError = message
  }
}
/** The last failure of `refreshTray`, so the same one is not logged several times a second. */
let trayRefreshError = ''

if (process.argv.includes('--mcp-serve')) {
  // Never open a window, take a lock, or touch the dock on this path.
  try { app.dock?.hide() } catch { /* not on macOS, or too early — neither matters here */ }
  serveMcp()
} else {
  // A dev build started from a lane working on Operator opens that lane's debugging port, so the
  // lane's Preview can show this Operator (see `ownCdpPort`). Before `ready`, where the switch counts.
  const cdpPort = ownCdpPort(app.isPackaged, process.env, process.argv)
  if (cdpPort) app.commandLine.appendSwitch('remote-debugging-port', cdpPort)

  app.whenReady().then(boot)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow()
    else onAppActivated(mainWindow)
  })

  // Closing the last window must NOT end the app on macOS — and must not end the lanes.
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })

  // `before-quit` is also where QuitGuard hangs its veto; this runs after it decides.
  //
  // The quit is HELD OPEN for one pass so the reap can finish. Electron gives `will-quit` no way
  // to await anything, so the shape is: veto once, await the (memoized) teardown, quit again —
  // the second pass finds `tornDown` set and lets the app go. Without the hold, `app.quit()`
  // tears the process down microseconds after the SIGTERM goes out and the dev servers survive
  // the very fix meant to end them.
  app.on('will-quit', (e) => {
    if (tornDown) return
    e.preventDefault()
    void teardown().finally(() => { tornDown = true; app.quit() })
  })

  app.on('web-contents-created', (_e, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
  })

  process.on('unhandledRejection', (r) => { console.error('[shell] unhandled rejection:', r) })
}
