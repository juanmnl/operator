import { coerceRedlineUnit, type RedlineUnit } from '../lib/preview-view'
import { useEffect, useState, useCallback, useMemo, useRef, useReducer, useSyncExternalStore } from 'react'
import { AgentSession, SavedSession, Project, ProjectPatch, Role, ProjectTask, SessionConfig, DispatchRecord, ArtifactReport, EffortLevel, GoneCheckout, OwedSubmission, McpPrint } from '../../shared/types'
import { resolveProject } from '../lib/resolve-project'
import { LaneInstructionsDialog } from '../components/session/LaneInstructionsDialog'
import { orchestrationNote, modelFamilyLabel, migrateLegacyCoordinator, migrateStockCharters, presetFor, rolePresets, isCoordinator, reorderRoles, laneFromTeam } from '../lib/roster'
import { launchWorkspace, suspendedToResume } from '../lib/lane-workspace'
import { emptyDeliveryState, evaluateDelivery, resetChainFor, laneKey, chatterPausedFrom, CHATTER_KEY, DELIVER_MAX_CHARS, taskMessage, taskListMessage, type DeliveryState } from '../lib/agent-delivery'
import {
  resolveAgentConfig, remoteControlLaunch, clearSeededRoleFields, clearCoordinatorWorktree, migrateGlobalsToLanePins, type LegacyGlobalDefaults,
} from '../lib/model-config'
import { migrateEffort, migrateProjectEfforts, migrateSavedEfforts, settingsEffort, isLegacyEffort } from '../lib/effort'
import { projectActivity, lanesToEnd, closeProjectLabel, type ProjectActivity } from '../lib/project-status'
import { landingWithLastAgent } from '../lib/project-landing'
import { shelvingMoves, closePlan, stuckAfterClose, closeToast, isOnRail } from '../lib/project-shelf'
import { closeKeyAction, LaneCloses, type CloseKeyArm } from '../lib/close-key'
import { laneActionItems, type LaneAction } from '../lib/lane-actions'
import { reorderByIds } from '../lib/reorder'
import { reorderRail } from '../lib/project-shelf'
import { reconcileStaleRunning, liveLaneOf, finishedTurn, withTask, type LiveLane } from '../lib/task-lifecycle'
import { planLaneCloses, laneClosePolicy, releasedClosePlan, afterRetireClose, closedLaneRow, type LaneSnapshot, type LaneCloseReason, doneStampsFrom } from '../lib/lane-lifecycle'
import { pruneSavedSessions } from '../lib/session-prune'
import { pruneSeededIdleLanes } from '../lib/prune-seeded-lanes'
import { IDLE, installPressed, installProgressed, installFailed, type InstallState } from '../lib/update-install'
import { sessionLabel } from '../lib/session-label'
import type { MemoryLaneInfo } from '../lib/lane-memory-view'
import { loadSessionAccents, saveSessionAccent } from '../lib/session-accents'
import { AccentPicker } from '../components/AccentPicker'
import { CardMenu, CONFIRM_MS, type CardMenuItem } from '../components/CardMenu'
import { dispatchSender, resolveDispatch, readDeliveryResult, trackSend, takeSend, type SendBook } from '../lib/dispatch-bus'
import { routeDispatch, mayMarkTask, liveLaneNames, reusableLane, pickSuspendedTab, dispatchNeedsApproval, orphanTabs, markReleased, isReleased, RETIRE_ACTIVITY_QUIET_MS, RETIRE_TYPING_QUIET_MS } from '../lib/dispatch'
import { noteFinishing, clearWatch, dueSignals, signalLine, finishingDelivery, type WatchBook } from '../lib/retire-watch'
import { typedWithin, lastKeystrokeAt, hasUnsentInput, clearUnsentInput, onDraftChange, restoreDrafts, strandedSubmission } from '../lib/lane-keystrokes'
import { planSuspends, suspendPlanned, suspendDecision, withCap, SUSPEND_STEP_CAP_MS, type IdleThreshold, quietFor, runSuspend, needsPortCheck, needsConversationCheck, servesDevServer, heldDeliveriesFor, laneReady, LaneWaker, LaneGate, GATE_WAIT_CAP_MS, closeUnderGate, rowAfterClose, typeHeldKeys, HeldKeys, spawnStampsFromList, isPlaceholderId, placeholderTab, failedResume, tookTurnSince, backToSuspended, offeredForResume, suspendedRowsToRestore, wakesOnFocus, type SuspendCandidate } from '../lib/idle-suspend'
import { SuspendedOverlay } from '../components/terminal/SuspendedOverlay'
import { DraftHoldNotice } from '../components/terminal/DraftHoldNotice'
import { ReportsWaitingNotice } from '../components/terminal/ReportsWaitingNotice'
import { getIdleSuspendMinutes } from '../lib/tuning'
import { reducePressure, NORMAL_BANNER, bannerVisible, autoSuspendAllowed, bannerCopy, PRESSURE_RECHECK_MS } from '../lib/memory-pressure'
import { MemoryBanner, MEMORY_BANNER_H } from '../components/MemoryBanner'
import { isWorkPrompt, replyPrefix } from '../../shared/prompt-kind'
import { findTask } from '../../shared/task-ref'
import { canDismissDispatch, findDispatch, flipHeld, logDispatched, withDelivery, replyRecorded, settleUnreturnedHeld, skipLogged, skippedDirectiveRecord, splitOwed, wakeOrEnded, wasTypedAs, withOutcome, withWholeText } from '../lib/dispatch-outcome'
import { endedByBackend } from '../lib/terminal-liveness'
import { joinReattach } from '../lib/session-reattach'
import { sidebarSessions, type SidebarEntry } from '../lib/sidebar-sessions'
import { fingerprint } from '../lib/fingerprint'
import { mergeSessionUpdate, mergeSnapshot } from '../lib/session-merge'
import { laneBusName, projectSlug } from '../lib/bus-name'
import { useRefocusOnActivate, type ActivationView } from '../lib/use-refocus-on-activate'
import { checkoutGoneDetail, checkoutGoneLabel, newlyGone } from '../lib/checkout-gone'
import { submitQueue, onUndeliveredSubmission, onSubmission, onSubmissionLedger, composerLines, owesSubmission, droppedByDivert } from '../lib/submit-queue'
import { matchSubmission, promptsSince } from '../lib/delivery-confirm'
import { ProjectRail, RAIL_W, RAIL_W_OPEN } from '../components/sidebar/ProjectRail'
import { AppShell } from '../components/AppShell'
import { TerminalSurface } from '../components/terminal/TerminalSurface'
import { getTerminal } from '../lib/terminal-registry'
import { captureLane } from '../lib/lane-capture'
import { ShellSheet } from '../components/terminal/ShellSheet'
import { scratchShellOwner, shellOwnersToKeep, withShellOpen, prunedShellState, type ShellOpenState } from '../lib/scratch-shell'
import { FolderPreferencesView, type FolderPrefsTab } from '../components/preferences/FolderPreferencesView'
import { busRecord, announcement, announceSkip, canAnnounceTo, holdsTyping, heldWhy, heldRestartOffered, isBetweenTurns, isMidTurnForDelivery, coordinatorsToAnnounce, announceCutoff, ANNOUNCE_TICK_MS, ANNOUNCE_MAX_UNCONFIRMED, announceUnconfirmed, announceConfirmed, staleSummary, waitingReportsFor, reportsWaitingNote, dropStaleInFlight, inFlightLogDue, claimLine, releaseLine, ageText, reportsPendingLog, type InFlightEntry } from '../lib/comms'
import { SessionToolbar } from '../components/session/SessionToolbar'
import { FooterReading } from '../components/session/FooterReading'
import { usePlanLimits } from '../lib/plan-limits'
import { TuningView } from '../components/tuning/TuningView'
import { CanvasPanel } from '../components/session/CanvasPanel'
import { ImagePanel } from '../components/session/ImagePanel'
import { LaneDiffPanel } from '../components/session/LaneDiffPanel'
import { createLaneDiffs } from '../lib/lane-diff'
import { TerminalLinkCard } from '../components/terminal/TerminalLinkCard'
import { onPanelRequest } from '../lib/terminal-link-card'
import { laneLinks } from '../lib/lane-links-collector'
import { ArtifactsPanel } from '../components/session/ArtifactsPanel'
import { startedVisit, endedVisit, type PreviewVisit } from '../lib/preview-port'
import { forgetHeldLane } from '../lib/preview-held'
import { openPanelImage, closedPanelImage, createPanelImageViews, type PanelImage } from '../lib/panel-image'
import { SidePanelSlot } from '../components/session/SidePanelSlot'
import { terminalCellWidth } from '../lib/terminal-options'
import { TOOLBAR_BAND_H } from '../lib/chrome'
import { LAYOUT_MOVE_MS, LAYOUT_SETTLE_SLACK_MS, moveFor, pinWidth, useReducedMotion, type LayoutMove } from '../lib/layout-motion'
import { ProjectView } from '../components/session/ProjectView'
import { AppPreviewPanel } from '../components/session/AppPreviewPanel'
import { DesignCanvas } from '../components/session/DesignCanvas'
import { coerceTeam, getTeam, setTeam, subscribeTeam } from '../lib/team'
import { DiffPanel } from '../components/session/DiffPanel'
import { AgentsHubView } from '../components/agents/AgentsHubView'
import { PrefsView } from '../components/prefs/PrefsView'
import { CommandPalette, PaletteAction } from '../components/CommandPalette'
import { QuitGuard } from '../components/QuitGuard'
import { ProjectCloseGuard } from '../components/ProjectCloseGuard'
import { closeGuardCopy, closeGuardRows, type CloseGuardCopy, type CloseGuardRow, type CloseGuardLane, type LaneFolder } from '../lib/project-close-guard'
import { askBeforeQuitEnabled, type LaneIdentity, type QuitRequest } from '../lib/quit-guard'
import { chatSignal } from '../lib/chat-signal'
import { ProjectGallery, type GalleryTab } from '../components/dashboard/ProjectGallery'
import { Toasts, ToastMessage } from '../components/Toast'
import { resolveToastSource, type ToastAbout } from '../lib/toast-source'
import { themes, defaultTheme, applyTheme, resolveThemeKey, themeKey, identities } from '../themes'
import type { OperatorTheme } from '../themes'
import { playYourTurnChime } from '../lib/sounds'
import { needsYouLanes, needsYouQueue, nextNeedsYou, notificationsEnabled, onNotificationsChange, isCoordinatorRole, turnEndQuestion } from '../lib/needs-you'
import { workLanesOf, type WorkLaneRow } from '../lib/work-lanes'
import { WorkPanel } from '../components/session/work/WorkPanel'
import { alertLine, alertStillTrue, askingDue, stallKindOf, coordinatorTabFor, dropAlert, enqueueAlert, owedTask, reportQueryFor, stillOwed, taskStateWords, type AlertLane, type AskingBook, type LaneAlert, type ReportQuery } from '../lib/lane-alerts'
import { designViewEnabled, setDesignViewEnabled } from '../lib/design-view'
import { computeFanMembership } from '../lib/fan-out'
import { isAppChord } from '../lib/key-routing'
import { requestFind } from '../lib/terminal-find'
import { loadForgottenProjects, rememberProjectForgotten, rememberProjectOpened } from '../lib/forgotten-projects'
import { DragRegion } from '../components/DragRegion'
import { planRestore, readWorkspace, describeRestore, resumeOnLaunchEnabled, launchLanding, continueLabel, carriedLaneKeys, snapshotLaneKeys, previousRunOffer, withLastRun, crashResumeLanes, describeCrashResume, NO_PENDING, type PendingLanes, WORKSPACE_KEY, WORKSPACE_VERSION, type Workspace, type ContinueTarget } from '../lib/workspace'
import { launchKind } from '../lib/launch-kind'
import { previousRun } from '../lib/previous-run'
import { laneIsLive, restoreOnce, newBranchToast, restoreCwdPlan, type RestoreOutcome } from '../lib/restore-guard'
import { describeOrigin, isPageMode, originKey, originLabel, pushOrigin, type LaneRef, type NavOrigin } from '../lib/nav-origin'
import { PageBackProvider } from '../components/settings/PageShell'
import { splitStale, describeSkipped } from '../lib/task-staleness'
import { planTaskSend, laneSendKind, laneStateOfTab } from '../lib/task-send'
import { writesForDroppedPaths } from '../lib/paste-image'
import { paneVisibility } from '../lib/pane-visibility'
import {
  applyLayout, coerceLayouts, shownLayout, panelTabsFor, workTabOffered, afterImageClosed, afterVisitLeft, panelOpenPatch, panelDragBounds, clampPanelW, halfPanelW, PANEL_MIN_W,
  PREVIEW_PANEL_MIN_W, consoleMinWidth, placePanel,
  type MainView, type PanelTab, type SessionLayout, type LayoutPatch, type PreviewView,
} from '../lib/session-layout'
import { applyGridPreset, coerceGridSpec, DEFAULT_GRID_SPEC, type GridSpec } from '../../shared/layout-grid'
import {
  canRestartByHand, canRestartLane, pickAutoRestart, servingRecently, backgroundWork, restartStops, restartConfirmLabel, restartLaunchOptions, replaceTab, rekeyTasks,
  autoRestartEnabled, AUTO_RESTART_TICK_MS, PendingManualRestarts, type RestartCandidate,
} from '../lib/cli-update'
import { diffMcp, mcpAutoRestart, laneUpdate, laneUpdateLabel, laneUpdateHead, laneUpdateMenuLabel, laneUpdateDetail } from '../lib/mcp-update'

/** Who asked for a project upsert. `user` may lift a shelf and cancel a forget; `background`
 *  may do neither. Default is `background` — a new call site opts IN to the destructive
 *  direction rather than inheriting it. */
type UpsertIntent = 'user' | 'background'
/** What closing a lane came to. `took-work` and `unconfirmed` happen only on an automatic close of
 *  a released lane, which then leaves it running (see `handleCloseSession`). */
type CloseOutcome = 'closed' | 'took-work' | 'unconfirmed'
/** What a dispatch launch came to. `old-lane`: a retire whose lane took work first, so the task
 *  went into that lane. `not-retired`: a retire that could not end its lane. `failed`: no lane. */
type LaunchResult = { tab?: TerminalTab; via: 'launch' | 'old-lane' | 'not-retired' | 'failed' }

interface TerminalTab {
  id: string
  /** Stable key that survives restart, used to persist & restore this session. */
  key: string
  cwd: string
  model?: string
  effortLevel?: EffortLevel
  permissionMode?: string
  worktreeBranch?: string
  worktreeBase?: string
  sourceCwd?: string
  /** Canonical project id (repo root) — links this session to its Project. */
  projectId?: string
  /** Orchestration role (lane) this session was launched against, if any. */
  roleId?: string
  /** Shared id across the N agents of one fan-out launch (undefined = solo). */
  fanGroup?: string
  /** 1-based position within the fan-out group, and the group size. */
  fanIndex?: number
  fanTotal?: number
  /** Pty has exited (Claude/shell finished). Pane stays mounted showing the
   *  final frame; user dismisses it explicitly. */
  ended?: boolean
  /** This tab was re-attached to a surviving pty after a reload (not freshly
   *  launched), so its pane should replay buffered scrollback on mount. */
  reattached?: boolean
  /** The Claude Code version this tab's pty was spawned on, recorded by the backend. Compared with
   *  the installed version to offer a restart (lib/cli-update). Null when it could not be read. */
  claudeVersion?: string | null
  /** The MCP servers its configuration named at spawn, recorded by the backend. Compared with the
   *  files now to offer a restart (lib/mcp-update). Null or absent when it could not be read. */
  mcpServers?: McpPrint | null
  /** The pty exited without Operator killing it: the agent quit, or it crashed. A relaunch does
   *  not offer it again. A pty killed by quit, close or restart is not this. */
  selfExited?: boolean
  /** It called `worktree_done`. Kept after the pty ends, because main settles the release on exit
   *  and the poll stops listing it; the saved row carries it as `releasedAt`. Not `released`:
   *  routing reads that name off `markReleased`, which must answer from the open release alone. */
  releasedWorktree?: boolean
  /** SUSPENDED WHILE IDLE (lib/idle-suspend): its CLI was ended to free memory, so `ended` is set
   *  too and nothing types into it. Focus, typing or a message resumes it in place with
   *  `--resume <resumeSessionId>`. A tab restored suspended at launch has no pty at all, and its id
   *  is a placeholder (`suspendedTabId`). */
  idleSuspendedAt?: string
  /** The Claude session a suspended tab resumes. Kept on the tab because the tracked session drops
   *  out of `sessions` once the pty is gone. */
  resumeSessionId?: string
  /** The conversation the suspended lane's CLI was in, when it had moved off `resumeSessionId` with
   *  `/clear` or `/resume` (AgentSession `resumeId`). `--resume` opens it; `resumeSessionId` stays
   *  the lane's key. */
  resumeInto?: string
  /** When a suspended lane went quiet: the latest of its last transcript record, keystroke and
   *  spawn (lib/idle-suspend `quietFor`). The went-quiet close runs from it, and its saved row
   *  carries it as `lastActiveAt`. */
  quietSince?: string
}



// Height of the actions footer at the bottom of the main view + Canvas panel. The
// scratch-terminal sheet sits directly above the main footer (bottom = FOOTER_H).
const FOOTER_H = 34
/** The window frame's padding under the footer, which the toast stack has to clear as well. */
const TOAST_FRAME_PAD = 8
/** Default width (CSS px) of the right side panel. */
const CONVERSATION_PANEL_W = 460
/** The root row's gap: rail · card · side panel. */
const ROW_GAP = 8
/** The root row's padding on every side. */
const ROOT_PAD = 8
/** The settle timer's first arming for an opening panel; `onMoveStart` replaces it with the real
 *  one when the slide starts. Only a slot that never plays (unmounted mid-toggle) waits this out. */
const PANEL_OPEN_SETTLE_FALLBACK_MS = 1500

// Per-session Canvas layout — each session remembers whether its panel is open and
// which surface it shows. Keyed by session id, persisted across reloads. The types and the
// rules (one Preview per session, in the main view OR the panel) live in lib/session-layout.
// The seeded-lane prune runs ONCE per install; this records that it has. The stamp is for a human
// reading localStorage — nothing branches on the value, only on its presence. Storage being
// unreachable reads as DONE, because a prune that can't remember it ran would run every launch.
const PRUNE_KEY = 'operator.seededLanePrunedAt'
function seededLanePruneDone(): boolean {
  try { return !!localStorage.getItem(PRUNE_KEY) } catch { return true }
}
function markSeededLanePruneDone() {
  try { localStorage.setItem(PRUNE_KEY, new Date().toISOString()) } catch { /* quota */ }
}

// Same one-shot bookkeeping for the ONE-ALTITUDE migration: the global per-role tier
// (`role-defaults.json`, edited on the deleted Agents → Defaults tab) is written down onto each
// lane as explicit pins, so removing the tier changes nobody's effective config. Separate key
// from the lane prune: they answer to different stores and must run independently.
const ONE_ALTITUDE_KEY = 'operator.oneAltitudeMigratedAt'
function oneAltitudeMigrationDone(): boolean {
  try { return !!localStorage.getItem(ONE_ALTITUDE_KEY) } catch { return true }
}
function markOneAltitudeMigrationDone() {
  try { localStorage.setItem(ONE_ALTITUDE_KEY, new Date().toISOString()) } catch { /* quota */ }
}

const LAYOUT_KEY = 'operator.sessionLayouts'
/** Persisted layouts, coerced to values this build still has — see `coerceLayouts`. */
function loadLayouts(): Record<string, SessionLayout> {
  let raw: unknown
  try { raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) || '{}') } catch { return {} }
  return coerceLayouts(raw, { design: designViewEnabled() })
}

/** `roleOf` and `accentOf` are built out here, not with `useCallback` in the component. A callback
 *  made in the component keeps the render that made it, and these two change with `projects`,
 *  which dispatch and task traffic updates between lane switches: two sets of callbacks recreated
 *  at different moments hold each other's renders in a chain (renderer leak, see `setPanelOpen`).
 *  Made here they hold only their arguments, and their identity still changes when those do. */
/** A project's roster lanes with nothing live: the ones "Start …" can launch. A lane suspended
 *  while idle is on the rail, and opening it resumes it; it is not one to start. */
function idleRoles(project: Project, sessions: readonly AgentSession[]): Role[] {
  const liveRoles = new Set(
    sessions.filter((s) => s.projectId === project.id && (s.status !== 'ended' || s.suspended)).map((s) => s.roleId),
  )
  return (project.roster ?? []).filter((r) => !liveRoles.has(r.id))
}

function roleLookup(projects: readonly Project[]) {
  return (session: AgentSession): Role | undefined => {
    if (!session.roleId) return undefined
    return projects.find((p) => p.id === session.projectId)?.roster?.find((r) => r.id === session.roleId)
  }
}
function accentLookup(roleOf: (session: AgentSession) => Role | undefined, sessionAccents: Record<string, string>) {
  // The colour a session actually draws with: its lane's, else its own override. This is
  // exactly where `role?.accent` used to be read, so every call site keeps its own fallback.
  return (session: AgentSession): string | undefined => {
    const role = roleOf(session)
    if (role?.accent) return role.accent
    return session.savedKey ? sessionAccents[session.savedKey] : undefined
  }
}

/** No tasks, no dispatch records: one array, so the Work tab's graph is not rebuilt on every render. */
const EMPTY_WORK: never[] = []

export function DashboardView() {
  const [sessions, setSessions] = useState<AgentSession[]>([])
  const [terminals, setTerminals] = useState<TerminalTab[]>([])
  // The port the ACTIVE session is really serving on (session_ports): its reserved +
  // sniffed ports, filtered to the ones answering. The project usually ignores the
  // OPERATOR_DEV_PORT we hand it and binds its own default, so this — not the reserved
  // port — is what the toolbar's open-in-browser chip should point at. Only the active
  // session is polled; Preview does its own richer discovery (it needs the full list).
  const [detectedDevPort, setDetectedDevPort] = useState<number | undefined>(undefined)
  // Reserved OPERATOR_DEV_PORT per terminal — the Preview falls back to this when
  // no dev-server banner was detected (a best-effort guess; may not be serving).
  const [reservedDevPorts, setReservedDevPorts] = useState<Record<string, number>>({})
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [activeTerminalId, setActiveTerminalId] = useState<string | null>(null)
  // Latest active terminal, for the (single, mount-time) file-drop listener.
  const activeTerminalIdRef = useRef<string | null>(null)
  useEffect(() => { activeTerminalIdRef.current = activeTerminalId }, [activeTerminalId])
  // Native terminal: drop the opaque backmost layers once so the wgpu view shows
  // through (gated on the flag; not per-pane, so closing one terminal can't strip
  // transparency from the others).
  const [customNames, setCustomNames] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem('operator.customNames')
      const parsed: Record<string, string> = raw ? JSON.parse(raw) : {}
      // Drop `local-<terminalId>` keys on load. Terminal ids are a per-run counter
      // (t0, t1, … — see terminal_spawn), so they REPEAT every launch: a stray
      // `local-t0` left behind by a session that never migrated to its Claude id
      // (below) would silently name the next run's first agent after a dead one.
      // These keys are only meaningful within the run that created them.
      return Object.fromEntries(Object.entries(parsed).filter(([k]) => !k.startsWith('local-')))
    } catch { return {} }
  })
  const [activeFolderPrefs, setActiveFolderPrefs] = useState<{ projectPath: string; projectName: string; tab?: FolderPrefsTab } | null>(null)
  const [globalPrefsActive, setGlobalPrefsActive] = useState(false)
  const [agentsViewActive, setAgentsViewActive] = useState(false)
  const [tuningViewActive, setTuningViewActive] = useState(false)
  // ONE PLAN READING for the whole window. The rail's foot and the session footer both render it,
  // and two calls to the hook would be two fetch loops and two caches disagreeing about the same
  // number. Owned here, the common ancestor.
  const planLimits = usePlanLimits()
  const [prefsViewActive, setPrefsViewActive] = useState(false)
  // WHERE YOU ARE. The durable navigation scope: null = at the gallery (outside every
  // project), set = inside that project — the sidebar is scoped to it and it SURVIVES
  // visiting Preferences / Agents / Claude files / a session. Only the switcher's "All projects",
  // the logo and ⌘⇧O clear it. Split out of the old `projectView`, which conflated "which
  // project" with "show the workspace" and so was nulled by every view-switch handler.
  const [activeProjectId, setActiveProjectId] = useState<string | null>(() => {
    try { return localStorage.getItem('operator.activeProjectId') } catch { return null }
  })
  // Which tab of Project Home is showing. Independent of scope, so leaving and returning
  // to a project puts you back on the tab you were reading.
  const [projectTab, setProjectTab] = useState<'team' | 'memory'>('team')
  // Gallery sub-view: the project grid, or the cross-project ActivityDashboard behind the
  // rollup chip. That read is legitimate HERE (launcher level) and nowhere inside a project.
  const [galleryTab, setGalleryTab] = useState<GalleryTab>('projects')
  /** The kill switch for agent→agent delivery. It now DEFAULTS TO LIVE — flipped 2026-07-30.
   *
   *  It shipped paused, on the reasoning that two cooperative agents which can each answer the
   *  other ping-pong indefinitely and the bill arrives whether or not anyone is watching. That
   *  risk is real, but it is the job of the BRAKES (lib/agent-delivery: hop budget, per-pair
   *  cycle brake, length cap), and they exist now. Making the user opt in as well was belt AND
   *  braces where the braces already hold — and it had a cost that only showed up in use: a
   *  reply posted to the channel and reached nobody. The channel filled with `POSTED` rows while
   *  the lane they were addressed to sat idle, never learning it had been answered, which reads
   *  as the return path being broken rather than switched off.
   *
   *  So: absent key → LIVE. Both explicit choices are preserved — `'1'` stays paused, `'0'` stays
   *  live — because a user who deliberately pulled this switch must not have it pulled back.
   *
   *  THE SWITCH STAYS. A kill switch you can hit when something misbehaves is worth having; a
   *  default-off mode you have to discover is not. Human→lane is a different path, unaffected. */
  const [chatterPaused, setChatterPaused] = useState<boolean>(() => {
    try { return chatterPausedFrom(localStorage.getItem(CHATTER_KEY)) } catch { return false }
  })
  const toggleChatterPaused = useCallback(() => {
    setChatterPaused((p) => {
      const next = !p
      try { localStorage.setItem(CHATTER_KEY, next ? '1' : '0') } catch { /* quota */ }
      return next
    })
  }, [])
  /** Hop counts, pair windows and suspensions for agent→agent delivery. Deliberately in a ref and
   *  NOT persisted: a restart is a natural circuit-breaker reset, and a hop chain that survives one
   *  would be unkillable by the only recovery every user knows. */
  const deliveryStateRef = useRef<DeliveryState>(emptyDeliveryState())
  /** Bus dispatches whose board row exists but whose delivery is unconfirmed. Keyed by sender
   *  AND address, oldest first — see `SendBook`, which is where the reasons are. */
  const pendingSendsRef = useRef<SendBook>(new Map())
  /** The reply subscription mounts once, so it reads the switch through a ref — the file's idiom
   *  for a mount-once subscription reaching fresh state. Pausing must take effect on the NEXT
   *  reply, not on the next remount: a kill switch you have to restart to apply is not one. */
  const chatterPausedRef = useRef(chatterPaused)
  chatterPausedRef.current = chatterPaused
  // Project-switcher popover (sidebar header, ⌘⇧P).
  const [reviewingTerminalId, setReviewingTerminalId] = useState<string | null>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [toasts, setToasts] = useState<ToastMessage[]>([])
  // Sidebar hide/show — persisted so it survives restarts. The collapse itself is the rail's
  // width transition; the content card follows it (see `layoutMove` below).
  // Compact is the default: only a stored '0' (the user expanded it) opens the wide rail at launch.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem('operator.sidebarCollapsed') !== '0' } catch { return true }
  })
  // Reading panel (ConversationPanel) + Canvas surface — now PER SESSION (each
  // session keeps its own open-state and tab). Keyed by session id, persisted.
  // The Design view setting (lib/design-view), off by default. Held here so the Preferences switch
  // applies at once: off hides the Design tabs and shows a layout stored on Design as the Console.
  const [designView, setDesignView] = useState(designViewEnabled)
  const designViewRef = useRef(designView)
  designViewRef.current = designView
  const toggleDesignView = useCallback(() => {
    const next = !designViewRef.current
    setDesignViewEnabled(next)
    setDesignView(next)
  }, [])
  const [sessionLayouts, setSessionLayouts] = useState<Record<string, SessionLayout>>(loadLayouts)
  const sessionLayoutsRef = useRef(sessionLayouts)
  sessionLayoutsRef.current = sessionLayouts
  const activeSessionIdRef = useRef<string | null>(null)
  useEffect(() => { activeSessionIdRef.current = activeSessionId }, [activeSessionId])
  // The Work tab is offered only in a project's Operator lane, and is the tab that lane's panel is
  // on until the user chooses another (lib/session-layout `workTabOffered`, `defaultPanelTab`).
  const workLaneTab = terminals.find((t) => t.id === activeTerminalId)
  const workTab = workTabOffered(workLaneTab ? { projectId: workLaneTab.projectId, coordinator: isCoordinatorRole(workLaneTab.roleId) } : null)
  const workTabRef = useRef(workTab)
  workTabRef.current = workTab
  const workLanesMemo = useRef<{ sig: string; rows: WorkLaneRow[] } | null>(null)
  // WHEN EACH COORDINATOR LANE WAS LAST SEEN BETWEEN TURNS (main's `needsYouTurnFloors`), for the
  // Work tab's "ended its turn on a question". Main keeps them, so the tab reads a stale question
  // the way the notifier and the Dock badge do. Read when the tab is offered and a coordinator
  // lane of the project changes phase; null until the first answer, and until then no lane is
  // said to have ended on a question.
  const [workFloors, setWorkFloors] = useState<Record<string, number> | null>(null)
  const workFloorsSig = workTab && workLaneTab
    ? terminals.filter((t) => t.projectId === workLaneTab.projectId && !t.ended && isCoordinatorRole(t.roleId)).map((t) => `${t.id}:${sessions.find((s) => s.terminalId === t.id)?.phase ?? ''}`).join(' ')
    : ''
  useEffect(() => {
    if (!workFloorsSig) return
    let alive = true
    Promise.resolve(window.operator.needsYouTurnFloors?.()).then((f) => { if (alive) setWorkFloors(f ?? {}) }, () => { if (alive) setWorkFloors({}) })
    return () => { alive = false }
  }, [workFloorsSig])
  const activeLayout = shownLayout(activeSessionId ? sessionLayouts[activeSessionId] : undefined, designView, workTab)
  const mainView: MainView = activeLayout.mainView
  const panelOpen = activeLayout.panelOpen
  const panelOpenRef = useRef(panelOpen)
  panelOpenRef.current = panelOpen
  const panelTab: PanelTab = activeLayout.panelTab
  // (The roster is PROJECT-level now — it lives in the ProjectView opened from the
  // project title, not per-session here.)
  // The image each session has open in the side panel's Image tab, by session id: a path from a
  // link in the lane's terminal, and a number that goes up on every click so the same path is
  // read again (lib/panel-image). In memory only; main reads the file when the tab shows it.
  const [panelImages, setPanelImages] = useState<Record<string, PanelImage>>({})
  const panelImagesRef = useRef(panelImages)
  // Each session's zoom of its image, outside state so a pinch does not draw the dashboard.
  const panelImageViews = useMemo(() => createPanelImageViews(), [])
  panelImagesRef.current = panelImages
  // What the Diff tab keeps for each lane, by the lane's key. In memory only.
  const laneDiffs = useMemo(() => createLaneDiffs(), [])
  useEffect(() => laneDiffs.keepOnly(terminals.map((t) => t.key)), [laneDiffs, terminals])
  const panelImage = activeSessionId ? panelImages[activeSessionId] : undefined
  // A localhost URL clicked in a session's terminal, by session id: the Preview shows it without
  // changing the session's stored pin (lib/preview-port, "A VISIT"). In memory only.
  const [previewVisits, setPreviewVisits] = useState<Record<string, PreviewVisit>>({})
  // What was opened from the Artifacts list, by session id: closing that image or leaving that
  // visit goes back to the list. The same thing opened from the terminal clears the mark.
  const fromListRef = useRef<Record<string, { image?: boolean; visit?: boolean }>>({})
  const patchLayoutRef = useRef<(patch: LayoutPatch) => void>(() => {})
  const endPreviewVisit = useCallback((left?: boolean) => {
    const sid = activeSessionIdRef.current
    if (!sid) return
    const fromList = !!fromListRef.current[sid]?.visit
    fromListRef.current[sid] = { ...fromListRef.current[sid], visit: false }
    setPreviewVisits((prev) => endedVisit(prev, sid))
    if (left) {
      const patch = afterVisitLeft(shownLayout(sessionLayoutsRef.current[sid], designViewRef.current, workTabRef.current), fromList)
      if (patch.panelTab) patchLayoutRef.current(patch)
    }
  }, [])
  const panelTabs = panelTabsFor(designView, !!panelImage, workTab)
  const effPanelTab: PanelTab = panelTabs.includes(panelTab) ? panelTab : 'preview'
  const previewInPanel = panelOpen && effPanelTab === 'preview'
  const patchLayout = useCallback((patch: LayoutPatch) => {
    setSessionLayouts((prev) => {
      const sid = activeSessionIdRef.current
      if (!sid) return prev
      // Through `applyLayout`, never a bare spread: choosing Preview in one slot has to move it
      // out of the other.
      const next = { ...prev, [sid]: applyLayout(shownLayout(prev[sid], designViewRef.current, workTabRef.current), patch) }
      try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(next)) } catch { /* quota */ }
      return next
    })
  }, [])
  const selectMainView = useCallback((v: MainView) => patchLayout({ mainView: v }), [patchLayout])
  const selectPanelTab = useCallback((t: PanelTab) => patchLayout({ panelTab: t }), [patchLayout])
  // User-adjustable right side-panel width (drag handle on its left edge), persisted. ONE width
  // for every tab, so a tab switch never resizes the panel. No upper bound on load: a drag on the
  // Preview tab may go past 1000 in a wide window (see `panelDragBounds`).
  const [panelW, setPanelW] = useState<number>(() => {
    try { const v = parseInt(localStorage.getItem('operator.canvasWidth') || '', 10); return v >= PANEL_MIN_W ? v : CONVERSATION_PANEL_W } catch { return CONVERSATION_PANEL_W }
  })
  const panelWRef = useRef(panelW); panelWRef.current = panelW
  // WHERE THE PANEL IS DRAWN (lib/session-layout `placePanel`): at the user's width when the
  // Console beside it keeps MIN_CONSOLE_COLS, narrower when only that fits, over the Console when
  // not even the panel's minimum fits. Computed from the window's width rather than measured, so a
  // ⌘B or a panel toggle can know the card's END width at the moment it starts (the pin needs it).
  const [winW, setWinW] = useState(() => window.innerWidth)
  useEffect(() => {
    const on = () => setWinW(window.innerWidth)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  const minConsoleW = useMemo(() => consoleMinWidth(terminalCellWidth()), [])
  /** Card + gap + panel, for the rail at a given width. */
  const rowWFor = useCallback((railCollapsed: boolean) => (
    winW - 2 * ROOT_PAD - (railCollapsed ? RAIL_W : RAIL_W_OPEN) - ROW_GAP
  ), [winW])
  const placeFor = useCallback((railCollapsed: boolean) => placePanel({
    wantW: panelW, rowW: rowWFor(railCollapsed), gap: ROW_GAP,
    minPanelW: PREVIEW_PANEL_MIN_W, minConsoleW,
  }), [panelW, rowWFor, minConsoleW])
  /** The content card's width for a rail state and a panel state. An overlaid panel takes none. */
  const cardWFor = useCallback((railCollapsed: boolean, open: boolean) => {
    const place = placeFor(railCollapsed)
    return rowWFor(railCollapsed) - (open && place.mode === 'dock' ? place.width + ROW_GAP : 0)
  }, [placeFor, rowWFor])
  const panelPlace = placeFor(sidebarCollapsed)
  const panelPlaceRef = useRef(panelPlace); panelPlaceRef.current = panelPlace
  // The content card, measured at the start of a panel drag: card + panel = the row they share.
  const cardRef = useRef<HTMLDivElement>(null)
  // True while dragging the panel divider — the terminal suspends its fit during the drag.
  const [resizingPanel, setResizingPanel] = useState(false)
  // True while the OS window is actively resizing/zooming (edge-drag, titlebar
  // double-click maximize, display change). Same reason as the panel drag: each
  // ghostty fit reallocates the Canvas backing store, and doing that repeatedly
  // through a window zoom thrashes the WKWebView compositor into a hang. We suspend
  // the terminal's fit while the window churns and let it fit once after it settles.
  const [windowResizing, setWindowResizing] = useState(false)
  useEffect(() => {
    let settle = 0
    const unsub = window.operator.onWindowResize?.(() => {
      setWindowResizing(true)
      clearTimeout(settle)
      settle = window.setTimeout(() => setWindowResizing(false), 200)
    })
    return () => { clearTimeout(settle); unsub?.() }
  }, [])
  // THE LAYOUT MOVE (lib/layout-motion): set by a user's ⌘B or panel toggle, cleared once the
  // edge has settled. While it is set, every terminal holds its fit and the terminal/Preview stack
  // is held at `pinW`, so the card's box can follow the moving edge without re-laying out, or
  // resizing, anything heavy inside it. One refit when it clears. `rail`/`panel` say which edge is
  // moving. A move belongs to the lane it started on (`moveFor`): the render in which another lane
  // or session becomes active reads it as over, and the effect below then clears it.
  const reducedMotion = useReducedMotion()
  const [layoutMove, setLayoutMove] = useState<LayoutMove | null>(null)
  const activeMove = moveFor(layoutMove, activeSessionId, activeTerminalId)
  const layoutMoveTimer = useRef(0)
  // The terminal/Preview stack, measured when a move starts.
  const stackRef = useRef<HTMLDivElement>(null)
  // SETTLING IS TWO STEPS, so a terminal fits once. Releasing the pin changes the stack's width,
  // which fires every pane's ResizeObserver; lifting `suspendFit` fires the pane's own settle fit.
  // Done in one render, both ran and landed a column apart (xterm measures its scrollbar per fit):
  // measured in Electron as 986→790 then 790→798px, 16ms apart, on every rail expand. So the pin
  // goes first, while the hold is still on, and the hold lifts two frames later — after the
  // ResizeObserver has delivered (rAF runs before layout within a frame, hence two).
  const layoutSettleRaf = useRef(0)
  const restartLayoutSettle = useCallback((ms: number = LAYOUT_MOVE_MS + LAYOUT_SETTLE_SLACK_MS) => {
    clearTimeout(layoutMoveTimer.current)
    cancelAnimationFrame(layoutSettleRaf.current)
    layoutMoveTimer.current = window.setTimeout(() => {
      setLayoutMove((m) => (m ? { ...m, pinW: null } : m))
      layoutSettleRaf.current = requestAnimationFrame(() => {
        layoutSettleRaf.current = requestAnimationFrame(() => setLayoutMove(null))
      })
    }, ms)
  }, [])
  /** `settleMs` is the settle timer's first arming. An opening panel passes a long fallback and
   *  the real settle starts from `SidePanelSlot`'s `onMoveStart`: armed at the toggle, a mount
   *  slower than ~270ms let the hold lift before the slide had even begun (Review, finding 2). */
  const beginLayoutMove = useCallback((edge: 'rail' | 'panel', delta: number, settleMs?: number) => {
    // Reduced motion: the edge jumps in one frame, so there is no "during" to protect and the
    // terminal fits once off its ResizeObserver as it always has.
    if (reducedMotion) return
    const live = stackRef.current?.getBoundingClientRect().width ?? 0
    const sid = activeSessionId, tid = activeTerminalId
    setLayoutMove((m) => {
      const own = moveFor(m, sid, tid)
      return { ...own, [edge]: true, pinW: live > 0 ? pinWidth(own?.pinW ?? null, live, delta) : null, sid, tid }
    })
    restartLayoutSettle(settleMs)
  }, [reducedMotion, restartLayoutSettle, activeSessionId, activeTerminalId])
  useEffect(() => () => { clearTimeout(layoutMoveTimer.current); cancelAnimationFrame(layoutSettleRaf.current) }, [])
  // A lane or session switch ends the move: the render that switched already reads no move (see
  // `activeMove`), so this only drops the stale state and its timers.
  useEffect(() => {
    if (!layoutMove || activeMove) return
    clearTimeout(layoutMoveTimer.current)
    cancelAnimationFrame(layoutSettleRaf.current)
    setLayoutMove(null)
  }, [layoutMove, activeMove])
  // Open/close the right side panel (Preview, Diff, and Design when it is on). Per-session (ref avoids a stale id).
  // The card changes by the panel's docked share of the row, or not at all when it overlays.
  // SESSION STATE THROUGH REFS, here and in every callback below that reads `sessions`,
  // `terminals`, `sessionLayouts` or `savedSessions`. A memoised callback keeps the render that
  // made it alive, and that render's other callbacks keep theirs: one recreated on every session
  // event and one recreated on a lane switch held each other's renders in a chain that grew for
  // the life of the window, each link with that moment's sessions and their messages
  // (dev/results/renderer-leak-live-lanes-2026-10-26.md).
  patchLayoutRef.current = patchLayout
  const setPanelOpen = useCallback((open: boolean, patch: LayoutPatch = {}) => {
    const sid = activeSessionIdRef.current
    const cur = sid ? shownLayout(sessionLayoutsRef.current[sid], designViewRef.current, workTabRef.current).panelOpen : false
    if (sid && cur !== open) {
      const delta = cardWFor(sidebarCollapsed, open) - cardWFor(sidebarCollapsed, cur)
      beginLayoutMove('panel', delta, open ? PANEL_OPEN_SETTLE_FALLBACK_MS : undefined)
    }
    patchLayout({ ...patch, panelOpen: open })
  }, [patchLayout, beginLayoutMove, cardWFor, sidebarCollapsed])
  const togglePanel = useCallback(() => {
    const sid = activeSessionIdRef.current
    if (!sid) return
    const shown = shownLayout(sessionLayoutsRef.current[sid], designViewRef.current, workTabRef.current)
    const image = !!panelImagesRef.current[sid]
    if (shown.panelOpen) setPanelOpen(false)
    else setPanelOpen(true, panelOpenPatch(shown, designViewRef.current, image, workTabRef.current))
  }, [setPanelOpen])
  // TERMINAL LINKS THAT OPEN IN THE SIDE PANEL (lib/terminal-links): a local image goes to the
  // Image tab, a localhost URL to the Preview tab. The click came from the Console, so the main
  // view is the Console and opening the panel moves no surface out of it. The Preview gets the
  // URL as a visit: it shows it and leaves the session's stored pin and path alone.
  useEffect(() => onPanelRequest((r) => {
    const sid = activeSessionIdRef.current
    if (!sid) return
    const list = r.from === 'list'
    if (r.kind === 'image') {
      fromListRef.current[sid] = { ...fromListRef.current[sid], image: list }
      panelImageViews.opened(sid, r.path)
      setPanelImages((prev) => openPanelImage(prev, sid, r.path))
      setPanelOpen(true, { panelTab: 'image' })
      return
    }
    // From the list with the Preview in the main view: the visit shows there, and the panel
    // stays on the list. Moving the Preview into the panel would reload it.
    const inMain = list && shownLayout(sessionLayoutsRef.current[sid], designViewRef.current, workTabRef.current).mainView === 'preview'
    setPreviewVisits((prev) => startedVisit(prev, sid, r.url, list && !inMain))
    if (inMain) {
      fromListRef.current[sid] = { ...fromListRef.current[sid], visit: false }
      return
    }
    fromListRef.current[sid] = { ...fromListRef.current[sid], visit: list }
    setPanelOpen(true, { panelTab: 'preview' })
  }), [setPanelOpen])
  const closePanelImage = useCallback(() => {
    const sid = activeSessionIdRef.current
    if (!sid) return
    const patch = afterImageClosed(shownLayout(sessionLayoutsRef.current[sid], designViewRef.current, workTabRef.current), designViewRef.current, !!fromListRef.current[sid]?.image)
    fromListRef.current[sid] = { ...fromListRef.current[sid], image: false }
    panelImageViews.forget(sid)
    setPanelImages((prev) => closedPanelImage(prev, sid))
    if (patch.panelOpen === false) setPanelOpen(false)
    else if (patch.panelTab) patchLayout(patch)
  }, [setPanelOpen, patchLayout, panelImageViews])
  // Scratch terminal (ShellSheet) — opens as a bottom sheet from the main actions footer. ONE PER
  // SESSION (lib/scratch-shell): main keeps each session's shell and its output, keyed by the lane's
  // key, until the lane or project is closed, the app quits or the shell exits. Shown or hidden is
  // remembered per session too. Only the active session's sheet is mounted (two rendering at once
  // overprinted each other); it unmounts on a switch without ending the shell, and comes back to
  // the same one. `shellOwnerRef` is set below, once the active tab is known.
  const [shellOpenBy, setShellOpenBy] = useState<ShellOpenState>({})
  const shellOwnerRef = useRef<string | null>(null)
  // The Preview's device width, pointer mode and source, remembered per session. ⌘E and ⌘K switch
  // Interact ↔ Annotate, so the toggle is here; it reads the layout when it runs.
  const previewView = activeLayout.preview
  const previewAnnotate = previewView.mode === 'annotate'
  const changePreviewView = useCallback((preview: Partial<PreviewView>) => patchLayout({ preview }), [patchLayout])
  const togglePreviewAnnotate = useCallback(() => {
    const sid = activeSessionIdRef.current
    const on = !!sid && shownLayout(sessionLayoutsRef.current[sid], designViewRef.current, workTabRef.current).preview.mode === 'annotate'
    patchLayout({ preview: { mode: on ? 'interact' : 'annotate' } })
  }, [patchLayout])
  const openShell = useCallback(() => setShellOpenBy((s) => withShellOpen(s, shellOwnerRef.current, true)), [])
  const closeShell = useCallback(() => setShellOpenBy((s) => withShellOpen(s, shellOwnerRef.current, false)), [])

  // Drag the right panel's left edge to resize it — rAF-throttled, and the terminal
  // suspends fitting until release for a smooth drag.
  // The bounds (the panel may grow until the Console is MIN_CONSOLE_W) apply only to what the drag
  // produces: a click without movement leaves the width as it was.
  const startPanelResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    // From the width the panel is DRAWN at, which `placePanel` may have narrowed: starting from the
    // stored width made the first move of a drag jump by the difference.
    const startW = panelPlaceRef.current.width
    const rowW = (cardRef.current?.offsetWidth ?? 0) + (panelPlaceRef.current.mode === 'dock' ? startW : 0)
    const persist = (w: number) => { try { localStorage.setItem('operator.canvasWidth', String(w)) } catch { /* ignore */ } }
    // Double-click = split the row in half. Read off the second mousedown's `detail` rather than
    // an `onDoubleClick`: the first click mounts the full-window drag overlay, which can end up as
    // the second click's target, and then no dblclick reaches the handle.
    if (e.detail >= 2) {
      const half = halfPanelW(rowW)
      setPanelW(half)
      persist(half)
      return
    }
    const bounds = panelDragBounds(rowW)
    setResizingPanel(true)
    let raf = 0
    let target = startW
    const apply = () => { raf = 0; setPanelW(target) }
    const onMove = (ev: MouseEvent) => {
      target = clampPanelW(startW + (startX - ev.clientX), bounds)
      if (!raf) raf = requestAnimationFrame(apply)
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      if (raf) cancelAnimationFrame(raf)
      setPanelW(target)
      setResizingPanel(false)
      document.body.style.cursor = ''
      persist(target)
    }
    document.body.style.cursor = 'col-resize'
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [])

  // Keep the reserved-port map fresh (changes as sessions spawn) so Preview can
  // fall back to it when no dev-server banner was detected.
  useEffect(() => {
    let cancelled = false
    const load = () => window.operator.getDevPorts?.().then((p) => { if (!cancelled) setReservedDevPorts(p || {}) }).catch(() => { /* */ })
    load()
    const iv = setInterval(load, 5000)
    return () => { cancelled = true; clearInterval(iv) }
  }, [])

  // The active session's live dev-server port, for the toolbar chip. Reset to
  // undefined on switch so the chip can't briefly point at the previous session's app.
  useEffect(() => {
    setDetectedDevPort(undefined)
    if (!activeTerminalId) return
    let cancelled = false
    const load = () => {
      window.operator.sessionPorts?.(activeTerminalId)
        // Attributable ports only. The chip names "this session's dev server", and a `foreign`
        // port is one we cannot tie to this session — pointing the chip at it is the same
        // mistake the preview used to make, in a smaller box.
        .then((ps) => {
          if (cancelled) return
          setDetectedDevPort((ps ?? []).find((p) => p.attributed === 'sniffed' || p.attributed === 'reserved')?.port)
        })
        .catch(() => { /* best-effort */ })
    }
    load()
    const iv = setInterval(load, 5000)
    return () => { cancelled = true; clearInterval(iv) }
  }, [activeTerminalId])

  // ⌘B. A layout move like the panel's: the terminals hold their fit while the content column
  // follows the rail's edge, then fit once on settle. Without the hold the ghostty grid reflowed
  // every frame of the collapse/expand → overprint corruption.
  // `panelOpen` through a ref, so a panel toggle does not recreate this (renderer leak, see
  // `setPanelOpen`).
  const toggleSidebar = useCallback(() => {
    // The panel's docked width can change with the rail (`placePanel`), so the card's change is
    // computed from both, not just the rail's 194px.
    const open = panelOpenRef.current
    beginLayoutMove('rail', cardWFor(!sidebarCollapsed, open) - cardWFor(sidebarCollapsed, open))
    setSidebarCollapsed((c) => {
      const next = !c
      try { localStorage.setItem('operator.sidebarCollapsed', next ? '1' : '0') } catch { /* ignore */ }
      return next
    })
  }, [beginLayoutMove, sidebarCollapsed, cardWFor])

  /** Returns the toast's id, for a caller that has to take it down early (the ⌘W arm). */
  /** Open a lane by terminal id; assigned where `openLane` is defined, further down. */
  const openLaneByIdRef = useRef<(terminalId: string) => void>(() => {})
  /** Returns the toast's id, for a caller that has to take it down early (the ⌘W arm).
   *
   *  EVERY TOAST SAYS WHAT IT IS ABOUT (`about`, lib/toast-source): the app, a project, or a lane.
   *  The card names the project first and the lane second, resolved here from the open tabs, so a
   *  worktree lane reads as its project and role. The lane's name is the rail's (a custom name
   *  first), as in a notification. A toast about a lane carries the tab's KEY, and the card opens
   *  that lane when clicked for as long as it is open, unless the caller gave its own click. */
  const pushToast = useCallback((message: Omit<ToastMessage, 'id' | 'source' | 'laneKey'> & { about: ToastAbout }): string => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const { about, ...rest } = message
    const { source, laneKey } = resolveToastSource(about, terminalsRef.current, projectsRef.current, (tid) => {
      const session = sessionsRef.current.find((s) => s.terminalId === tid)
      return session ? sessionLabel({ session, role: roleOfRef.current(session), customName: customNamesRef.current[session.id] }) : undefined
    })
    setToasts((prev) => [...prev, { ...rest, id, source, laneKey }])
    return id
  }, [])
  /** A toast's lane, by its tab key: whether it is open, and open it. The key outlives a restart. */
  const toastLaneOpen = useCallback((laneKey: string) => terminalsRef.current.some((t) => t.key === laneKey), [])
  const openToastLane = useCallback((laneKey: string) => {
    const tab = terminalsRef.current.find((t) => t.key === laneKey)
    if (tab) openLaneByIdRef.current(tab.id)
  }, [])

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])
  // Presentation only. Clearing the notices never touches a DispatchRecord outcome:
  // an `undelivered` dispatch stays `undelivered` in the project log after its toast
  // is gone. The log is the record; the toast is the notice. Takes explicit ids
  // rather than emptying the array, so a toast pushed while the stack fades out
  // survives the clear.
  const dismissAllToasts = useCallback((ids: string[]) => {
    const gone = new Set(ids)
    setToasts((prev) => prev.filter((t) => !gone.has(t.id)))
  }, [])
  const [currentTheme, setCurrentTheme] = useState<OperatorTheme>(() => {
    return themes[resolveThemeKey(localStorage.getItem('operator.theme'))]
  })
  const handleRename = useCallback((sessionId: string, name: string) => {
    setCustomNames((prev) => {
      const next = { ...prev, [sessionId]: name }
      try { localStorage.setItem('operator.customNames', JSON.stringify(next)) } catch { /* quota */ }
      return next
    })
  }, [])

  useEffect(() => {
    /** What the submit queue is told about a lane from its session: whether a turn can be watched
     *  for, whether it is mid-turn, and whether Operator's writes must wait. */
    const tellQueue = (s: AgentSession & { terminalId: string }) => {
      // A tracked session means a transcript is being tailed, which is what makes waiting for a
      // turn worth doing at all. Told to the queue so it can wait patiently here and NOT on a
      // pty nobody is reading — see `rescueDelayFor`.
      if (!s.id.startsWith('local-')) submitQueue.observable(s.terminalId)
      // …and whether it is mid-turn, which is what tells the queue that silence is not yet a
      // verdict. A lane whose pty is gone is never "busy": that submission has nothing left to
      // wait for and must be reported.
      // `asking` and `approval` are mid-turn too (both read `running` before they had a name), so the
      // queue keeps waiting. Anything not between turns counts: an unknown phase is busy, not idle.
      submitQueue.busy(s.terminalId, isMidTurnForDelivery(s))
      // A PROMPT OR DIALOG IN THE LANE: nothing Operator sends may reach it until it closes, since
      // a Return would answer it (lib/comms `holdsTyping`). This is the gate every delivery path
      // passes through: dispatches, replies, announcements, alerts, queued tasks, held keys.
      submitQueue.blocked(s.terminalId, holdsTyping(s))
    }
    // Lanes an update has described already: the snapshot below is older than that update.
    const updated = new Set<string>()
    // Updates carry only what changed (lib/session-merge), so the full list goes under any that
    // arrived first.
    //
    // THE SNAPSHOT ALSO TELLS THE QUEUE (review H1). A lane already at a permission prompt when this
    // renderer loaded sends no update while the prompt waits, so without this the queue would never
    // hear of it and would type into the prompt. Until a lane's state arrives by either route, the
    // queue holds it (`holdUntilKnown`).
    window.operator.getSessions().then((snapshot) => {
      setSessions((received) => mergeSnapshot(snapshot, received))
      for (const s of snapshot) if (s.terminalId && !updated.has(s.terminalId)) tellQueue({ ...s, terminalId: s.terminalId })
    })

    // Push-only: the transcript tailer (transcript.rs) emits `session:update`
    // whenever anything actually changes — transcript lines AND pty-activity phase
    // transitions (running↔idle both set `dirty`). A 1s getSessions() poll used to
    // sit here too, but it was pure redundant overhead: an IPC round-trip + full
    // dashboard re-render every second even when nothing changed (a real idle-energy
    // sink). The push delivers the same updates at the same ~1s tailer cadence, only
    // when there's something to deliver.
    // CLOSING THE DISPATCH LOOP. Every session update is also the answer to "did the thing we
    // typed actually become a turn?" — the transcript records real human prompts as `user`
    // narration entries (transcript.rs `apply_user`), so a submission awaiting confirmation can
    // simply be looked for. Confirming here is what lets the submit queue skip its rescue CR,
    // and that CR arriving against an already-committed paste is what split long dispatches in
    // half. Reading it off an event we already receive costs nothing and adds no polling.
    const unsubSession = window.operator.onSessionUpdate((next) => {
      setSessions((prev) => mergeSessionUpdate(prev, next))
      for (const s of next) {
        if (!s.terminalId) continue
        updated.add(s.terminalId)
        tellQueue({ ...s, terminalId: s.terminalId })
        // A resumed lane whose transcript moved came back (lib/idle-suspend `failedResume`).
        const resumed = resumeWatchRef.current.get(s.terminalId)
        // `lastRecordAt`, not `lastActivityAt`: that one reads "now" before any record is read, so a
        // `--resume` that found nothing read as having come back (QA D2).
        if (resumed && tookTurnSince(s.lastRecordAt, resumed.spawnedAt)) resumeWatchRef.current.delete(s.terminalId)
        // A lane flagged as holding a stranded paste (lib/lane-keystrokes `markStranded`, review 2 N3)
        // whose transcript now shows that text as sent: the composer is empty again.
        const stranded = strandedSubmission(s.terminalId)
        if (stranded && matchSubmission(stranded.text, promptsSince([...(s.messages ?? []), ...(s.queued ?? [])], stranded.at)) === 'delivered') {
          clearUnsentInput(s.terminalId)
        }
        const waiting = submitQueue.pending(s.terminalId)
        if (!waiting) continue
        // Turns AND queued prompts: a message typed into a working lane is accepted into its
        // queue and consumed inside the turn it is already running, so it produces no turn of
        // its own — the queue entry is the only record that it arrived.
        const turns = promptsSince([...(s.messages ?? []), ...(s.queued ?? [])], waiting.at)
        // Only 'delivered' confirms. A 'split' is the failure this whole change exists to
        // catch, so it must NOT satisfy the loop — letting it through would report the broken
        // half as a success and leave the tail stranded exactly as before.
        if (matchSubmission(waiting.text, turns) === 'delivered') submitQueue.confirm(s.terminalId)
      }
    })

    const unsubExit = window.operator.onTerminalExit((id, _code, _signal, selfExit) => {
      // A pty ended BY A RESTART is not a lane finishing; its tab has been, or is about to be,
      // swapped for the resumed one (see handleRestartLane).
      // Its composer went with the process, so a draft flagged on it can no longer hold messages.
      clearUnsentInput(id)
      // An ended pty shows no prompt, and a lane that ends before its first session update would
      // otherwise stay held (`holdUntilKnown`): what waits goes to main, which answers `gone`.
      submitQueue.blocked(id, false)
      if (restartedFromRef.current.has(id)) { submitQueue.busy(id, false); return }
      // Don't drop the tab — unmounting the pane blanks the final output. xterm
      // keeps its buffer after the pty dies, so mark the tab ended and leave it
      // mounted + active; the last frame stays on screen until the user dismisses
      // it (Cmd+W / sidebar close / the pane's "ended" overlay). Intentional
      // closes (handleCloseSession, worktree merge/discard) still remove the tab.
      exitCompleteRef.current(id, !!selfExit) // a lane's session ended → its running tasks are done
      // A dead pty is done working, and this is the ONLY place that can say so: an ended
      // session drops out of `session:update` (it emits the active ones), so a lane that died
      // mid-turn would keep the queue waiting on a lane that no longer exists — and a message
      // written into that pty is exactly the loss the report must not swallow.
      submitQueue.busy(id, false)
      setTerminals((prev) => prev.map((t) => (t.id === id ? { ...t, ended: true, selfExited: !!selfExit } : t)))
    })

    // …and the same conclusion, reconciled, because the event above is not reliable.
    //
    // WebKit kills and respawns this renderer under memory pressure (measured: 737MB resting on a
    // project with eight mounted terminals, its WebContent 77s old inside an 11-hour-old app).
    // Every `terminal:exit` fired while it was dead is gone, so the respawned renderer carries
    // tabs marked live for children that exited long ago. `routeDispatch` reads exactly that flag,
    // so the cost is not cosmetic: a dispatch takes the SEND path into a dead pty, the write is
    // swallowed, and the task is filed `running` against a terminal id nothing can ever match.
    // Measured 2026-08-04: three dispatches, two filed running against a five-hour-dead pty, zero
    // delivered, and no error raised anywhere — which is why it went unnoticed for a session.
    //
    // `terminal_list` now reports each child's real `try_wait` state, so this heals from the one
    // source that cannot be stale. One direction only (see `endedByBackend`), and it skips the
    // state update entirely when nothing changed — this polls a renderer already under memory
    // pressure, and a `setState` per tick would be its own bug.
    const RECONCILE_MS = 5000
    let reconciling = false
    const reconcile = async () => {
      if (reconciling) return // a slow list must not stack up behind itself
      reconciling = true
      try {
        const live = await window.operator.terminalList?.()
        // The call failed: believing nothing is far safer than concluding everything is dead.
        if (!Array.isArray(live)) return
        // RE-STAMP FIRST — recovery without a restart, and it runs on every tick rather than
        // once at mount. A tab that is alive but carries no `projectId`/`roleId` is UNROUTABLE:
        // `pickLaneTab` cannot see it, so `routeDispatch` returns `queue` and the work silently
        // never leaves. Re-stamping here means the cure for that state is waiting five seconds,
        // not relaunching six healthy agents.
        //
        // Keyed on `claudeSessionId`, which is why this can work at all: the backend reports it
        // per live pty and it outlives every renderer.
        setTerminals((prev) => {
          const saved = savedSessionsRef.current
          let healed = 0
          const next = prev.map((t) => {
            if (t.ended || (t.projectId && t.roleId)) return t
            const info = live.find((x) => x.id === t.id)
            const row = info?.claudeSessionId
              ? saved.find((sv) => sv.claudeSessionId === info.claudeSessionId)
              : undefined
            const projectId = t.projectId ?? row?.projectId ?? info?.projectId
            const roleId = t.roleId ?? row?.roleId
            if (projectId === t.projectId && roleId === t.roleId) return t
            healed++
            return { ...t, projectId, roleId, key: t.key ?? row?.key }
          })
          // WHAT RE-STAMPING COULD NOT HEAL is the real bug state, and it gets said out loud
          // ONCE. A live pty we cannot label is not "no lane running" — it is an agent that will
          // never receive a dispatch, and the only signal until now was the user noticing six
          // lanes had gone quiet. Reported once per id rather than every 5s: a banner that
          // repeats is a banner people learn to ignore.
          const stuck = orphanTabs(next).filter((t: TerminalTab) => !reportedOrphansRef.current.has(t.id))
          if (stuck.length) {
            for (const t of stuck) reportedOrphansRef.current.add(t.id)
            pushToast({ about: 'app',
              text: `${stuck.length} live agent${stuck.length === 1 ? '' : 's'} could not be linked to a lane`,
              detail: 'They are running but will not receive dispatches. Their session records may be missing a project or role.',
            })
          }
          return healed ? next : prev
        })
        setTerminals((prev) => {
          const stale = endedByBackend(prev, live)
          if (stale.length === 0) return prev
          // The same bookkeeping the event path does, so a lane healed here also closes its
          // running tasks — otherwise they sit `running` forever, which is a leak this store
          // has already had once.
          const selfExited = new Set(live.filter((x) => x.selfExit).map((x) => x.id))
          for (const id of stale) { exitCompleteRef.current(id, selfExited.has(id)); submitQueue.busy(id, false); clearUnsentInput(id) }
          const dead = new Set(stale)
          return prev.map((t) => (dead.has(t.id) ? { ...t, ended: true, selfExited: selfExited.has(t.id) } : t))
        })
      } catch { /* transient — the next tick tries again */ } finally { reconciling = false }
    }
    void reconcile()
    const reconcileTimer = setInterval(() => { void reconcile() }, RECONCILE_MS)

    // Files dropped ANYWHERE ELSE on the window → into the active terminal, so you can drop an
    // image straight into the conversation without aiming at the terminal. A drop that lands ON
    // a pane never gets here: `TerminalPane.handleDrop` stops it, because that pane already
    // delivers the file itself and two deliveries per gesture is the bug this replaced.
    //
    // Images go as a bracketed paste of the raw path, so they become `[Image #N]` here exactly
    // as they do on the pane; other files keep the shell-quoted plain write.
    const unsubDrop = window.operator.onFileDrop?.((paths) => {
      const tid = activeTerminalIdRef.current
      if (!tid || !paths.length) return
      for (const write of writesForDroppedPaths(paths)) window.operator.terminalWrite(tid, write)
    }) ?? (() => {})

    return () => { unsubSession(); unsubExit(); unsubDrop(); clearInterval(reconcileTimer) }
  }, [])

  // ── THE WAY BACK OUT OF A FULL-PAGE VIEW ──────────────────────────────────────────────────
  //
  // The five PageShell modes (folderPrefs, globalPrefs, prefs, agents, tuning) had no back control
  // and no breadcrumb — AppShell's 44px header carries only the sidebar toggle. So the Worktrees
  // tab, which the launcher's worktree overview links straight into, was a room with no door.
  //
  // WHERE YOU CAME FROM is recorded HERE because `contentMode` is this view's one routing fact and
  // nothing below it knows what preceded it. The rules live in lib/nav-origin; this is the state.
  //
  // A CHAIN, not one slot: the rail's foot reaches Preferences, Global settings and Agents from
  // any of them, so `gallery → prefs → globals` is an ordinary path, and a single slot would leave
  // those two pages each pointing at the other. `pushOrigin` keeps it honest (and short).
  const [originStack, setOriginStack] = useState<NavOrigin[]>([])
  /** The view currently on screen, as a place. Written after each commit, so a click handler reads
   *  where the user WAS rather than where this render is taking them. */
  const currentViewRef = useRef<NavOrigin | null>(null)
  /** Called by every handler that enters a PageShell mode, BEFORE it switches. `targetKey` is the
   *  page being entered — `pushOrigin` needs it to tell a re-entry and a loop from a real step. */
  const recordOrigin = useCallback((targetKey: string) => {
    setOriginStack((prev) => pushOrigin(prev, currentViewRef.current, targetKey))
  }, [])

  const [globalPrefsTab, setGlobalPrefsTab] = useState<FolderPrefsTab | undefined>(undefined)
  const handleOpenGlobalPrefs = useCallback((tab?: FolderPrefsTab) => {
    recordOrigin('globalPrefs')
    setGlobalPrefsTab(typeof tab === 'string' ? tab : undefined)
    setGlobalPrefsActive(true)
    setAgentsViewActive(false); setTuningViewActive(false)
    setPrefsViewActive(false)
    setActiveFolderPrefs(null)
    setActiveSessionId(null)
    setActiveTerminalId(null)
  }, [recordOrigin])

  const handleOpenAgents = useCallback(() => {
    recordOrigin('agents')
    setAgentsViewActive(true)
    setPrefsViewActive(false)
    setGlobalPrefsActive(false)
    setActiveFolderPrefs(null)
    setActiveSessionId(null)
    setActiveTerminalId(null)
  }, [recordOrigin])

  const handleOpenTuning = useCallback(() => {
    recordOrigin('tuning')
    setTuningViewActive(true)
    setAgentsViewActive(false)
    setPrefsViewActive(false)
    setGlobalPrefsActive(false)
    setActiveFolderPrefs(null)
    setActiveSessionId(null)
    setActiveTerminalId(null)
  }, [recordOrigin])

  const handleOpenPrefs = useCallback(() => {
    recordOrigin('prefs')
    setPrefsViewActive(true)
    setAgentsViewActive(false); setTuningViewActive(false)
    setGlobalPrefsActive(false)
    setActiveFolderPrefs(null)
    setActiveSessionId(null)
    setActiveTerminalId(null)
    // NB: scope (activeProjectId) is deliberately kept — an overlay view is somewhere you
    // VISIT from inside a project, so leaving it returns you there (spec §4 rule 5).
  }, [recordOrigin])

  // Enter a project: sets the navigation scope and drops the active session so Project
  // Home can surface (see contentMode). Landing tab resets to the roster when you switch
  // to a DIFFERENT project; re-entering the one you were in keeps the tab you left on.
  //
  // This deliberately does NOT clear `archivedAt`. Browsing a shelved project — to read its
  // notes, or to check what's in there before deciding — is not a decision to un-shelve it.
  // OPEN ≠ REVIVE, LAUNCH = REVIVE (upsertProject's auto-lift); that asymmetry is the whole
  // ergonomics of the shelf, so don't "fix" this by adding a restore here.
  /** ENTER a project — from the gallery, the rail tile, ⌘K, the Agents hub or a folder open.
   *
   *  It lands on Project Home's Team tab unless the rule below picks a lane (lib/project-landing).
   *
   *  RE-ENTERING RESTORES THE LAST AGENT — "when switching projects, show me the last selected
   *  agent, not the project itself". This REVERSES what this comment used to say (re-apply the
   *  rule, never restore, predictable beats clever): the memory is now the rule and `landingFor`
   *  is the fallback. Both live in lib/project-landing — `landingWithLastAgent` in front,
   *  `landingFor` unchanged behind it — so the pure rule stays pure and separately testable.
   *  The memory only wins when the remembered lane is LIVE; a lane that ended, was deleted, or
   *  simply isn't running after a restart falls through to Team. There is no session object
   *  for a lane with no pty, so landing on one would mean landing on nothing.
   *
   *  Two things it does NOT change. `handleOpenProjectHome`/`handleOpenProjectTeam` are explicit
   *  destinations — the back chevron and the sidebar project header must keep reaching Project Home,
   *  or the dead-control bug those two just had comes straight back. And opening the project you
   *  are ALREADY in still does not yank you off what you are looking at; only a genuine change of
   *  project re-lands.
   *
   *  It does not launch anything. Landing somewhere is navigation; starting an agent is a decision
   *  that costs a process, a worktree and a dev port. */
  const handleOpenProject = useCallback((projectId: string) => {
    setPrefsViewActive(false)
    setAgentsViewActive(false); setTuningViewActive(false)
    setGlobalPrefsActive(false)
    setActiveFolderPrefs(null)
    setActiveProjectId((prev) => {
      // Already here — leave the view alone. The sidebar header and the toolbar's back chevron
      // want the project HOME and go through handleOpenProjectHome instead, so this branch is
      // only ever a re-select of the current project.
      if (prev === projectId) return projectId
      const landing = landingWithLastAgent(
        projectsRef.current.find((p) => p.id === projectId),
        terminalsRef.current,
        lastAgentRef.current[projectId],
      )
      setProjectTab('team')
      if (landing.kind === 'session') {
        // Focus its pty. `focusTerminal` also stamps the scope, which is the same rule the
        // backstop enforces — landing on a session must never desync `activeProjectId`.
        setActiveTerminalId(landing.terminalId)
        setActiveSessionId(sessionsRef.current.find((x) => x.terminalId === landing.terminalId)?.id ?? `local-${landing.terminalId}`)
      } else {
        setActiveSessionId(null)
        setActiveTerminalId(null)
      }
      return projectId
    })
  }, [])

  /** The project HOME, on its Team tab, regardless of where the landing rule would put you.
   *
   *  A separate verb on purpose. The sidebar's project header and the toolbar's `‹ name` chevron
   *  are requests to go home; routing them through `handleOpenProject` would make them
   *  no-ops now that re-selecting the current project deliberately leaves the view alone. Two
   *  intents that were sharing one function, which is how the "don't yank me" rule and the "take
   *  me home" button would have cancelled each other out. */
  const handleOpenProjectHome = useCallback(() => {
    setProjectTab('team')
    setPrefsViewActive(false)
    setAgentsViewActive(false); setTuningViewActive(false)
    setGlobalPrefsActive(false)
    setActiveFolderPrefs(null)
    setActiveSessionId(null)
    setActiveTerminalId(null)
  }, [])

  /** Project Home on the TEAM tab — the roster, where lanes are added and launched.
   *
   *  Same unfocus-the-session move as `handleOpenProjectHome`, landing on a different tab.
   *  The collapsed rail's foot button is one caller: that rail lists this project's AGENTS,
   *  so its one control belongs to the roster rather than duplicating the project rail's
   *  new-session verb (which it did — same handler, same ⌘N, same `+`, two labels). The
   *  expanded sidebar's `+` and its empty-state control are the others: both say "roster",
   *  and both used to call `handleOpenProjectHome` and land on the board instead. */
  /** The sidebar's `+` says "Add or edit lanes on the roster" — a CREATION verb, and one that
   *  has to produce something visible every time it's pressed. `handleOpenProjectTeam` alone
   *  doesn't: press it while you are already on the team tab and all six setStates below are
   *  no-ops, so the `+` advertises itself and does nothing — the exact defect this pair of
   *  commits exists to remove. So it navigates AND asks the roster to open its add-lane menu
   *  (`RosterPanel` owns the one implementation; there is no second one here).
   *  The flag is consume-once: the roster clears it via `onAddLaneRequestHandled` as soon as it
   *  acts, so arriving on the team tab by any other route never opens the menu. */
  const [addLaneRequest, setAddLaneRequest] = useState(false)

  const handleOpenProjectTeam = useCallback(() => {
    setProjectTab('team')
    setPrefsViewActive(false)
    setAgentsViewActive(false); setTuningViewActive(false)
    setGlobalPrefsActive(false)
    setActiveFolderPrefs(null)
    setActiveSessionId(null)
    setActiveTerminalId(null)
  }, [])

  /** …and the same landing WITH the add-lane menu opened. The sidebar's `+` and its
   *  empty-state control are the callers; the rail's foot button is not — that one says
   *  "open the roster", which is navigation, and it already has a visible result.
   *  The rail's `+` is on every project's header, so it names its project: that project becomes the
   *  open one. Set directly, not through `handleOpenProject`, whose landing rule would put the
   *  view on a lane instead of the roster. */
  const handleAddLane = useCallback((projectId?: string) => {
    if (projectId) setActiveProjectId(projectId)
    handleOpenProjectTeam()
    setAddLaneRequest(true)
  }, [handleOpenProjectTeam])
  // Stable identity: the roster calls this from an effect, so a new function each render would
  // re-run it.
  const clearAddLaneRequest = useCallback(() => setAddLaneRequest(false), [])

  // Leave every project — the logo, the switcher's "All projects" and ⌘⇧O. This is the ONE
  // path that clears scope; it stops nothing, the agents keep running (spec §4 rule 3).
  const handleShowGallery = useCallback(() => {
    setPrefsViewActive(false)
    setAgentsViewActive(false); setTuningViewActive(false)
    setGlobalPrefsActive(false)
    setActiveFolderPrefs(null)
    setActiveSessionId(null)
    setActiveTerminalId(null)
    setActiveProjectId(null)
    // …and land on the PROJECT GRID. Without this, leaving via "All projects" reopened
    // whatever gallery sub-view you last used — including the activity page, which on a
    // machine with nothing running is an empty screen where the projects should be.
    setGalleryTab('projects')
  }, [])

  const rememberRecent = useCallback((cwd: string) => {
    try {
      const raw = localStorage.getItem('operator.recentProjects')
      const list: Array<{ path: string; name: string; lastUsedAt: string }> = raw ? JSON.parse(raw) : []
      const name = cwd.split('/').pop() || cwd
      const filtered = list.filter((p) => p.path !== cwd)
      filtered.unshift({ path: cwd, name, lastUsedAt: new Date().toISOString() })
      localStorage.setItem('operator.recentProjects', JSON.stringify(filtered.slice(0, 10)))
    } catch { /* quota */ }
  }, [])

  const [recentProjects, setRecentProjects] = useState<Array<{ path: string; name: string; lastUsedAt: string }>>(() => {
    try {
      const raw = localStorage.getItem('operator.recentProjects')
      return raw ? JSON.parse(raw) : []
    } catch { return [] }
  })

  // Sessions that were open in a previous run, restorable on this launch.
  // Seeded from localStorage for instant render, then reconciled against the
  // durable file store (~/.operator/sessions.json) once hydrated below.
  const [savedSessions, setSavedSessions] = useState<SavedSession[]>(() => {
    try {
      const raw = localStorage.getItem('operator.savedSessions')
      // Effort migration on the seed too, so the pre-hydrate paint never shows a lane badged with
      // an effort level Claude Code does not have (see lib/effort).
      return raw ? migrateSavedEfforts(JSON.parse(raw) as SavedSession[]).sessions : []
    } catch { return [] }
  })

  // Projects: the durable top-level unit (a folder/repo owning many sessions over time).
  // Seeded from localStorage for instant render, reconciled with ~/.operator/projects.json
  // on hydrate (below), and migrated from prior session/recent data on first run.
  const [projects, setProjects] = useState<Project[]>(() => {
    try {
      const raw = localStorage.getItem('operator.projects')
      // Legacy-coordinator migration on the seed too, so the pre-hydrate first paint
      // never flashes the old "Orchestrator" lane.
      return raw ? (JSON.parse(raw) as Project[]).map(migrateLegacyCoordinator).map(migrateProjectEfforts).map(migrateStockCharters) : []
    } catch { return [] }
  })

  /** WHO is asking for this upsert. The distinction exists because one of the four callers is an
   *  EFFECT — it adopts a surviving pty at boot, with no user anywhere near it — and only a
   *  deliberate act may lift a shelf or resurrect a forgotten project. Default is `background`,
   *  so a caller that does not say cannot do either. */
  // Create-or-touch a project by id: fills missing defaults, bumps lastActiveAt, and keeps
  // any user rename (existing name wins). The single mutation point for the projects store.
  const upsertProject = useCallback((r: { id: string; path: string; name: string }, opts?: { defaults?: Project['defaults']; intent?: UpsertIntent }) => {
    const now = new Date().toISOString()
    // WHO ASKED. Defaulting to `background` is the safe half of the asymmetry: a caller that does
    // not say is not allowed to un-shelve anything, so a new call site has to opt IN to the
    // destructive direction rather than inherit it by omission.
    const intent: UpsertIntent = opts?.intent ?? 'background'
    // DECIDED OUT HERE, not inside the updater, so the updater stays pure — and so the trace
    // below is emitted once rather than once per React invocation.
    const shelved = projectsRef.current.find((p) => p.id === r.id)?.archivedAt
    const lifting = intent === 'user' && !!shelved
    // A DELIBERATE ACT ALSO CANCELS A FORGET. Opening the folder or launching a lane in it is
    // the user saying they want the project back; the durable list must not keep refusing to
    // adopt its own agents afterwards.
    if (intent === 'user' && forgottenProjectsRef.current.has(r.id)) {
      forgottenProjectsRef.current.delete(r.id)
      rememberProjectOpened(r.id, forgottenProjectsRef.current)
    }
    if (lifting) {
      // AN AUTOMATIC LIFT WITH NO TRACE IS WHAT MADE THIS INVISIBLE. Even now that only a
      // deliberate action can do it, say so: "why is this back on Active" must always have an
      // answer on screen.
      pushToast({ about: { projectId: r.id }, text: `${r.name} is back on Active`, detail: 'It was shelved; opening or launching here brought it back.' })
    }
    setProjects((prev) => {
      const existing = prev.find((p) => p.id === r.id)
      if (existing) {
        return prev.map((p) => {
          if (p.id !== r.id) return p
          const next: Project = { ...p, path: r.path, name: p.name || r.name, lastActiveAt: now, defaults: p.defaults ?? opts?.defaults }
          // THE ASYMMETRY, FIXED. `archivedAt` used to be cleared unconditionally here, which
          // made un-shelving a SIDE EFFECT of four unrelated paths — one of them background cwd
          // resolution, which involves no user at all. Setting the flag has always required
          // explicit intent (see `archiveProjects`); clearing it now does too, and a project the
          // user shelved survives every background touch.
          if (lifting) delete next.archivedAt
          return next
        })
      }
      // THE LIFT IS NOW OPT-IN, and the four callers are categorised rather than assumed:
      //
      //   openFolderAsProject   USER        picked a folder in the dialog
      //   handleLaunchSession   USER        launched a lane here
      //   handleRestoreSession  USER        clicked a dormant session (incl. Resume project)
      //   cwd resolution        BACKGROUND  an effect adopting a surviving pty — NO user
      //
      // The last one is the bug the user reported as "a whole project that i marked as forget,
      // is launching by itself": it runs at boot for every pty that outlived a restart, and it
      // used to clear `archivedAt` on the way past. A shelved project came back on its own, and
      // once on Active its saved sessions are eligible to restore.
      //
      // A running agent can now sit inside a shelved project, which the old comment argued
      // against. That is the correct trade: the agent is still reachable (the gallery's activity
      // view lists it, and the strip shows any project with something live regardless of shelf),
      // and "the user's decision stands until the user changes it" outranks tidiness.
      // Note that merely OPENING a project does not come through here: see handleOpenProject.
      // New project → ONE lane: Operator.
      //
      // This PARTLY REVERSES `dev/briefs/roster-on-demand.md`, deliberately — do not "restore"
      // the empty default as a regression fix. That brief was right about the real objection
      // (six lanes nobody asked for, sitting in the sidebar looking like they were waiting for
      // something) but overshot to zero, and zero is a dead end rather than a blank canvas:
      // `OPERATOR-DISPATCH [lane] …` addresses a lane by id, so a project with no roster has
      // nothing to talk to and nothing that can create the others. Operator is the coordinator —
      // the lane that receives an intent and routes it — so it is the one lane worth seeding.
      // The other presets stay templates behind "+ Add agent" (lib/roster rolePresets).
      //
      // The empty state that brief added is still needed: a user can still delete their way to
      // zero, which is their decision to make.
      // Seeded WITHOUT model/effort, on purpose. Copying the preset verbatim would write
      // `model: 'fable'` onto the lane, and a value on the lane is a PIN — it beats the user's
      // global role default (lib/model-config's cascade), which is the exact mistake
      // `clearSeededRoleFields` exists to undo. Absent means inherit, so the cascade resolves it
      // to the same place while leaving a global default able to reach it.
      const preset = rolePresets().find((role) => isCoordinator(role.id))!
      const operator: Role[] = [{ id: preset.id, name: preset.name, accent: preset.accent }]
      return [...prev, { id: r.id, path: r.path, name: r.name, createdAt: now, lastActiveAt: now, defaults: opts?.defaults, roster: operator }]
    })
  }, [])

  // Latest snapshots for callbacks that must read the CURRENT state synchronously — the
  // forget path's undo snapshot (a setState updater runs too late to build one) and the
  // async task helpers — without re-subscribing every render.
  const projectsRef = useRef(projects)
  projectsRef.current = projects
  // Live pty set for the completion matcher below (which must not re-subscribe per render).
  const terminalsRef = useRef(terminals)
  terminalsRef.current = terminals
  // THE LINKS TAB'S COLLECTOR (lib/lane-links-collector) listens to every lane's output from here
  // on, and is told which lanes exist: a lane that is closed loses its list, a suspended one
  // keeps it. Named by the tab's stable key, so a restarted lane keeps its list.
  useEffect(() => laneLinks.start(window.operator), [])
  useEffect(() => {
    laneLinks.setLanes(terminals.map((t) => ({ key: t.key, terminalId: t.id, cwd: t.cwd || null })))
  }, [terminals])
  const activeLaneTab = terminals.find((t) => t.id === activeTerminalId)
  const activeLaneKey = activeLaneTab?.key ?? null
  // Stable while the lane's folders are: the list's rows are memoized on it.
  const activeLaneFolders = useMemo(() => [activeLaneTab?.cwd, activeLaneTab?.sourceCwd], [activeLaneTab?.cwd, activeLaneTab?.sourceCwd])
  /** Saved-session keys a restore is under way for, whichever path started it (see
   *  `handleRestoreSession`). */
  const restoringKeysRef = useRef(new Set<string>())
  // Lanes main recorded in last-run.json as having called worktree_done in the last run. With
  // `SavedSession.releasedAt`, what `restoreCwdPlan` refuses to rebuild. Set once at boot.
  const releasedKeysRef = useRef<ReadonlySet<string>>(new Set())
  const savedSessionsRef = useRef(savedSessions)
  savedSessionsRef.current = savedSessions
  const sessionsRef = useRef(sessions)
  sessionsRef.current = sessions

  /** A terminal's Claude session id — the task lifecycle's liveness key. `terminalId` is a
   *  per-run counter that collides across runs (three sessions in the real store hold `t5`), so
   *  it can't answer "is this lane alive?"; this UUID can. Undefined for an untracked session,
   *  whose tasks then fall back to the legacy terminal+role bridge in lib/task-lifecycle. */
  const claudeIdOf = (terminalId?: string): string | undefined => {
    if (!terminalId) return undefined
    const s = sessionsRef.current.find((x) => x.terminalId === terminalId && x.status !== 'ended')
    return s && !s.id.startsWith('local-') ? s.id : undefined
  }
  /** The conversation a live lane's CLI is in when it is not its key (`claudeIdOf`): it ran `/clear`
   *  or `/resume`. What a suspend or restart resumes. */
  const resumeIntoOf = (terminalId?: string): string | undefined => {
    if (!terminalId) return undefined
    return sessionsRef.current.find((x) => x.terminalId === terminalId && x.status !== 'ended')?.resumeId
  }
  /** Main's open `worktree_release` rows for this run, refreshed by the poll below and read
   *  fresh by the bus tick before it routes. Stale only toward "not released", which routes the
   *  way it did before retiring existed. */
  const pendingReleasesRef = useRef<Array<{ terminalId: string; projectId: string | null; path: string; at: string }>>([])
  /** Releases Operator cancelled itself by typing work into the lane, by terminal → when. A poll
   *  answered before main applied the cancel would otherwise bring the row back. */
  const cancelledReleasesRef = useRef(new Map<string, string>())
  /** Lanes being retired right now. Routing treats them as ended, so a second dispatch in the
   *  same moment joins the relaunch instead of retiring (or typing into) the same lane again. */
  const retiringRef = useRef(new Set<string>())
  /** Resume a lane suspended while idle, delivering `message` if given (lib/idle-suspend). Set where
   *  it is built, below; a ref so the dispatch, reply and restore paths declared above it reach it.
   *  `'timed-out'`: it waited on the lane's gate past `GATE_WAIT_CAP_MS` and did nothing (review
   *  R3-2); a caller holding a message reports it undelivered with the `waited` wording. */
  const wakeLaneRef = useRef<(tab: Pick<TerminalTab, 'id' | 'key'>, message?: string) => Promise<TerminalTab | null | 'timed-out'>>(async () => null)
  /** Suspends whose kill is in flight and closes of suspended lanes up to their worktree removal, by
   *  lane key. A wake waits for them, then looks at the lane again (review N1, N2, R3-1). */
  const laneGateRef = useRef(new LaneGate())
  /** The WIP snapshot and directory removal a close left running, by lane key (review R3-1). The
   *  close of a suspended lane holds its gate until this settles. */
  const worktreeRemovalsRef = useRef(new Map<string, Promise<void>>())
  /** When Operator spawned each pty, so a message typed into a lane that is still starting can wait
   *  for it (`whenLaneReady`). Absent for a lane it did not just start. */
  const spawnedAtRef = useRef(new Map<string, number>())
  /** Every terminal id each lane has had in this renderer's life, by lane key, oldest first. A resume
   *  in place (`spawnInPlace`) appends; any other spawn starts the list again, so a key reused for a
   *  new launch does not inherit the last lane's ids. Read by the lane alerts (lib/lane-alerts), which
   *  match a lane's reports under any of its ids. Lost on reload, which only makes them send less:
   *  the lane's first spawn then reads as its current pty's. */
  const laneIdsRef = useRef(new Map<string, string[]>())
  /** THE ONE WAY A LANE'S PTY IS SPAWNED here, so every path stamps `spawnedAtRef`: a launch, a
   *  restore (the project-resume card), and a resume in place. The restore path did not, and the
   *  lanes the card brought back read as quiet since their last transcript record and were
   *  suspended again on the next tick (QA final pass, O2). */
  const spawnLanePty = async (cwd: string, launchOptions: Record<string, unknown>, resumedFrom?: string) => {
    const result = await window.operator.terminalSpawn(cwd, launchOptions)
    if (result) {
      spawnedAtRef.current.set(result.terminalId, Date.now())
      const key = launchOptions.laneKey
      if (typeof key === 'string' && key) {
        // Only an id spawned in this run continues the list: a tab carried over from an earlier run
        // holds a counter this run may have handed to another lane.
        const before = resumedFrom && spawnedAtRef.current.has(resumedFrom) ? (laneIdsRef.current.get(key) ?? [resumedFrom]) : []
        laneIdsRef.current.set(key, [...before, result.terminalId])
      }
    }
    return result
  }
  /** Claude session ids whose transcript holds a turn (main `conversationsWithTurn`). Positives only:
   *  a turn once written stays, so each id is read until it has one. */
  const conversationSeenRef = useRef(new Set<string>())
  /** Can `--resume` open this session? Undefined when it could not be told (no read, or a config
   *  dir main cannot resolve); callers go ahead then. */
  const hasConversation = async (claudeSessionId: string, projectId: string | undefined): Promise<boolean | undefined> => {
    if (conversationSeenRef.current.has(claudeSessionId)) return true
    try {
      const have = await window.operator.conversationsWithTurn?.([{ id: claudeSessionId, projectId }])
      if (!have) return undefined
      if (have.turn.includes(claudeSessionId)) {
        conversationSeenRef.current.add(claudeSessionId)
        return true
      }
      return have.none.includes(claudeSessionId) ? false : undefined
    } catch { return undefined }
  }
  /** Claude session ids of saved rows whose transcript has no turn (QA D2): the resume card and
   *  "Resume project" leave those rows out. Read again when the rows' ids change or a lane comes or goes. */
  const [noTurnIds, setNoTurnIds] = useState<ReadonlySet<string>>(() => new Set())
  const noTurnIdsRef = useRef(noTurnIds)
  noTurnIdsRef.current = noTurnIds
  // With each row's project: main looks the id up under that project's config dir (R5-1).
  const savedIdsKey = useMemo(() => JSON.stringify([...new Set(savedSessions.filter((x) => !!x.claudeSessionId).map((x) => JSON.stringify([x.claudeSessionId, x.projectId ?? ''])))].sort()), [savedSessions])
  const terminalCount = terminals.length
  useEffect(() => {
    const rows = (JSON.parse(savedIdsKey) as string[])
      .map((x) => { const [id, projectId] = JSON.parse(x) as [string, string]; return { id, projectId: projectId || undefined } })
      .filter((x) => !conversationSeenRef.current.has(x.id))
    if (!rows.length) { setNoTurnIds((prev) => (prev.size ? new Set() : prev)); return }
    let live = true
    Promise.resolve(window.operator.conversationsWithTurn?.(rows))
      .then((have) => {
        if (!live || !have) return
        for (const id of have.turn) conversationSeenRef.current.add(id)
        // Only ids main looked for where the lane writes; an unknown one stays offered.
        const none = [...new Set(have.none)].filter((x) => !conversationSeenRef.current.has(x))
        setNoTurnIds((prev) => (prev.size === none.length && none.every((x) => prev.has(x)) ? prev : new Set(none)))
      })
      .catch(() => { /* unknown: every row stays offered, and a restore checks again */ })
    return () => { live = false }
  }, [savedIdsKey, terminalCount])
  /** Resolves once a just-spawned lane can take a typed message (lib/idle-suspend `laneReady`). ONE
   *  promise per lane, so messages waiting on the same lane are typed in the order they arrived. A
   *  lane Operator did not just start resolves at once. */
  const readyRef = useRef(new Map<string, Promise<void>>())
  const whenLaneReady = useCallback((terminalId: string): Promise<void> => {
    const known = readyRef.current.get(terminalId)
    if (known) return known
    const ready = new Promise<void>((resolve) => {
      const check = () => {
        const observed = sessionsRef.current.some((x) => x.terminalId === terminalId && !x.id.startsWith('local-'))
        if (laneReady({ spawnedAt: spawnedAtRef.current.get(terminalId), observed }, Date.now())) resolve()
        else window.setTimeout(check, 250)
      }
      check()
    })
    readyRef.current.set(terminalId, ready)
    return ready
  }, [])
  /** Messages waiting on `whenLaneReady` per lane. They are not in the submit queue yet, so the
   *  suspend tick reads this to keep the lane up until they are typed (lib/idle-suspend). */
  const awaitingReadyRef = useRef(new Map<string, number>())
  /** Type `text` into a lane once it is ready (`whenLaneReady`), counted as waiting until then. */
  const submitWhenReady = useCallback(async (terminalId: string, text: string): Promise<void> => {
    const waiting = awaitingReadyRef.current
    waiting.set(terminalId, (waiting.get(terminalId) ?? 0) + 1)
    try {
      await whenLaneReady(terminalId)
      await submitQueue.submit(terminalId, text)
    } finally {
      const n = (waiting.get(terminalId) ?? 1) - 1
      if (n > 0) waiting.set(terminalId, n)
      else waiting.delete(terminalId)
    }
  }, [whenLaneReady])
  /** Open `finishing` watches (lib/retire-watch). */
  const finishingRef = useRef<WatchBook>(new Map())
  /** Tabs stamped with their session's last activity, so `pickLaneTab` can break a duplicate
   *  tie by recency rather than by whatever order reattach produced; and with what
   *  `routeDispatch` needs to retire a lane that called `worktree_done`: its phase, whether it
   *  settled, the release record, and whether a retire of it is already under way. */
  const withActivity = (tabs: TerminalTab[]) => {
    const now = Date.now()
    return markReleased(tabs.map((t) => {
      const session = sessionsRef.current.find((s) => s.terminalId === t.id)
      const activeAt = session?.lastActivityAt ? Date.parse(session.lastActivityAt) : NaN
      return {
        ...t,
        ended: t.ended || retiringRef.current.has(t.id),
        suspended: !!t.idleSuspendedAt,
        lastActivityAt: session?.lastActivityAt,
        phase: session && session.status !== 'ended' ? session.phase : undefined,
        // A dialog open in it, or a startup screen: ending the lane would close it under the person.
        settling: typedWithin(t.id, RETIRE_TYPING_QUIET_MS, now)
          || !!session?.dialogOpen || !!session?.startupScreen
          || owesSubmission(submitQueue, t.id)
          || (!Number.isNaN(activeAt) && now - activeAt < RETIRE_ACTIVITY_QUIET_MS),
      }
    }), pendingReleasesRef.current)
  }

  /** The live lanes of one project, as lib/task-lifecycle wants them. */
  const liveLanesOf = (projectId: string): LiveLane[] => terminalsRef.current
    .filter((t) => !t.ended && t.projectId === projectId)
    .map((t) => ({ claudeSessionId: claudeIdOf(t.id), terminalId: t.id, roleId: t.roleId, projectId: t.projectId }))

  // Forget a project: drops it from the store (and from the gallery). Its folder, worktrees
  // and any live sessions are untouched — this only removes Operator's record of it, so
  // re-opening the folder brings it back with a fresh roster.
  // Forgetting must ALSO strip the project's id off everything that references it. A live
  // session left stamped with a deleted project id is a dangling scope pointer: it survives
  // into sessions.json, and re-focusing that session made the scope-validation effect and the
  // focus-implies-scope backstop fight each other to React's update ceiling (measured: 5084
  // scope writes before "Maximum update depth exceeded"). The guard in the backstop below
  // stops the loop; this stops the dangling data that armed it.
  //
  // DURABLE, NOT PER-RUN — and that was the second half of "a project i marked as forget is
  // launching by itself". This was a bare `useRef(new Set())`, so the guard existed only for the
  // lifetime of the renderer. Forgetting drops the project from the store and unstamps its
  // sessions, but it does NOT kill the ptys — so on the next boot (or the next renderer respawn,
  // which happens on its own under memory pressure) the cwd-resolution effect sees an unstamped
  // live pty, resolves its folder, finds an EMPTY guard, and re-creates the project from scratch
  // with a fresh roster and a bumped `lastActiveAt`. It then looks like the most recently used
  // project you own.
  //
  // `archivedAt` could not carry this: a forgotten project has no record left to hold a flag.
  // So the id list is the record, and it has to outlive the process that made the decision.
  /** Orphans already reported, so the 5s reconcile names each one once rather than every tick. */
  const reportedOrphansRef = useRef(new Set<string>())

  const forgottenProjectsRef = useRef<Set<string>>(new Set(loadForgottenProjects()))

  /** Projects whose teardown is in flight. Rendered immediately so "close" has an effect on
   *  screen the instant it is asked for, instead of after every pty has been confirmed dead —
   *  and now that Close writes nothing at all, this chip is the ONLY progress signal, which is
   *  the job it was written for.
   *
   *  Deliberately NOT persisted: a closing project that outlives the renderer is just a project
   *  whose ptys are gone, and a stuck "closing…" restored from disk would be a lie no action
   *  could clear. */
  const [closingProjects, setClosingProjects] = useState<Set<string>>(new Set())

  /** Everything forgetting destroys, captured so Undo can put it back. The roster, tasks,
   *  dispatches and notes all ride along inside `project`; the two id lists are what has to
   *  be re-stamped, since unstamping is what makes them unfindable afterwards. */
  type ForgottenSnapshot = { project: Project; terminalIds: string[]; savedKeys: string[] }

  const restoreForgottenProject = useCallback((snap: ForgottenSnapshot) => {
    const { project, terminalIds, savedKeys } = snap
    // TRAP: the cwd-resolution effect below reads this set to refuse re-adoption. A restored
    // project left in it gets its terminals silently unstamped again a tick later, so the
    // undo only half-works — and the half that fails is the scope pointer.
    forgottenProjectsRef.current.delete(project.id)
    rememberProjectOpened(project.id, forgottenProjectsRef.current)
    setProjects((prev) => (prev.some((p) => p.id === project.id) ? prev : [...prev, project]))
    const tids = new Set(terminalIds)
    setTerminals((prev) => prev.map((t) => (tids.has(t.id) ? { ...t, projectId: project.id } : t)))
    const keys = new Set(savedKeys)
    setSavedSessions((prev) => prev.map((sv) => (keys.has(sv.key) ? { ...sv, projectId: project.id } : sv)))
  }, [])

  const forgetProject = useCallback((id: string) => {
    const project = projectsRef.current.find((p) => p.id === id)
    if (!project) return
    // Blocked while its lanes are open: their ptys would keep running with no project. The menus
    // disable the item (forgetProjectItem); this holds for any other caller.
    if (lanesToEnd(activitiesRef.current[id]) > 0) return
    // Snapshot BEFORE anything is unstamped — after the writes below there is no way left to
    // tell which terminals and saved sessions belonged here.
    const snap: ForgottenSnapshot = {
      project,
      terminalIds: terminalsRef.current.filter((t) => t.projectId === id).map((t) => t.id),
      savedKeys: savedSessionsRef.current.filter((sv) => sv.projectId === id).map((sv) => sv.key),
    }
    forgottenProjectsRef.current.add(id)
    // DURABLE: the ptys outlive this renderer, so the decision has to as well — otherwise the
    // next boot re-adopts the project from its own surviving agents.
    rememberProjectForgotten(id, forgottenProjectsRef.current)
    setProjects((prev) => prev.filter((p) => p.id !== id))
    setActiveProjectId((cur) => (cur === id ? null : cur))
    setTerminals((prev) => (prev.some((t) => t.projectId === id)
      ? prev.map((t) => (t.projectId === id ? { ...t, projectId: undefined } : t))
      : prev))
    setSavedSessions((prev) => (prev.some((sv) => sv.projectId === id)
      ? prev.map((sv) => (sv.projectId === id ? { ...sv, projectId: undefined } : sv))
      : prev))
    // This delete is persisted and otherwise unrecoverable — the roster, the backlog, the
    // dispatch log and the description all go. The menu already made you click twice; the
    // toast is the way back for the time you meant the item above it.
    pushToast({ about: 'app',
      text: `Forgot ${project.name}`,
      detail: 'Its roster, tasks and notes are gone — the folder itself is untouched.',
      action: { label: 'Undo', run: () => restoreForgottenProject(snap) },
    })
  }, [pushToast, restoreForgottenProject])

  // Patch a project by id (roster edits, rename, …) and persist via the effect below.
  // `patch` may be a function of the CURRENT project rather than a fixed object: a caller
  // holding a rendered snapshot (the roster board) would otherwise compute its next state
  // from a stale copy, so two edits in quick succession lost the earlier one.
  const updateProject = useCallback((id: string, patch: ProjectPatch) => {
    setProjects((prev) => prev.map((p) => (p.id === id ? { ...p, ...(typeof patch === 'function' ? patch(p) : patch) } : p)))
  }, [])

  // Shelving: `archivedAt` is a DECISION, so it is only ever written from here (and cleared
  // by upsertProject's auto-lift). No confirm — confirming a one-click-reversible action just
  // teaches people to click through the confirms that matter — but an undo toast, which
  // doubles as discovery for a verb the ⋯ menu only just grew.
  const restoreProject = useCallback((id: string) => {
    updateProject(id, { archivedAt: undefined })
  }, [updateProject])

  // One write path for shelving, whether it's one card's ⋯ menu or a tidy pass over twelve.
  // Everything in a batch shares ONE `archivedAt`, which is exactly the tie the Previous
  // shelf's `lastActiveAt` tiebreak exists to break. Undo restores precisely the ids this
  // call shelved — not "everything archived" — so it can't unshelve someone else's work.
  const archiveProjects = useCallback((ids: string[]) => {
    if (!ids.length) return
    const at = new Date().toISOString()
    const set = new Set(ids)
    setProjects((prev) => prev.map((p) => (set.has(p.id) ? { ...p, archivedAt: at } : p)))
    const only = ids.length === 1 ? projectsRef.current.find((p) => p.id === ids[0]) : undefined
    // HONESTY: a project with a live lane is lifted straight back onto the active shelf
    // (`isActiveProject`), so "it moves to Previous" was a success message for something that
    // visibly did not happen — flag written, Undo offered, nothing moved. The flag is still
    // written, because it IS the user's decision and it takes effect the moment the lane ends;
    // what changes is that the toast stops claiming a move it can't make.
    const stuck = ids.filter((id) => !shelvingMoves(activitiesRef.current[id]))
    // …and points at the verb that RESOLVES it: the lanes have to stop for the shelf to take
    // effect, and Close is the one gesture that stops them.
    const detail = only
      ? stuck.length
        ? 'Still running, so it stays on Active — Close ends its agents.'
        : 'It moves to Previous. Launching an agent here brings it straight back.'
      : stuck.length
        ? `${stuck.length} still running, so they stay on Active.`
        : 'They keep their rosters, tasks and notes. Launching an agent brings one back.'
    pushToast({ about: only ? { projectId: only.id } : 'app',
      text: only ? `Shelved ${only.name}` : `Shelved ${ids.length} projects`,
      detail,
      action: {
        label: 'Undo',
        run: () => setProjects((prev) => prev.map((p) => (set.has(p.id) ? { ...p, archivedAt: undefined } : p))),
      },
    })
  }, [pushToast])

  /** CLOSE a project: end its live agents. That is all it does.
   *
   *  IT NO LONGER SHELVES. Close and Shelve were fused — closing wrote `archivedAt` — which made
   *  one gesture do two unrelated things and left the user with no way to say "take this off the
   *  rail" without also filing it under Previous, the buried-away state they called "forget".
   *  Unfusing them is the whole change; everything else about this function is a consequence.
   *
   *  WHY NOT "HIDE IT WHILE IT RUNS" INSTEAD. Because `lib/forgotten-projects` is the written
   *  record of what happens when Operator drops a project from its UI while the project's ptys
   *  keep running: the cwd-resolution effect meets a live pty with no project, resolves its
   *  folder, upserts — and the project comes back by itself. That cost a durable localStorage
   *  list to fix. `isActiveProject` and `shelvingMoves` both exist to hold the same line: a
   *  running agent must never hide. So Close ENDS the lanes, and the rail clears itself because
   *  its membership is derived (`isOnRail`) — no new stored state anywhere.
   *
   *  `archivedAt` is now written from exactly ONE place, `archiveProjects` — the discipline
   *  v0.14.0 established for CLEARING it, finally applied to writing it too.
   *
   *  Reuses `handleCloseSession` per lane — the same path the ■ button takes, which already kills
   *  the pty, finishes its running tasks, removes the worktree dir (keeping the branch) and drops
   *  the saved session. No second teardown route, and nothing pattern-kills: every session is
   *  closed by id, and only ones stamped with THIS project.
   *
   *  Data — roster, tasks, notes, branches — is untouched, and the project stays on Active. */
  const closeProject = useCallback(async (id: string) => {
    const project = projectsRef.current.find((p) => p.id === id)
    if (!project) return
    // The rail's sessions, not the observer's: a suspended lane has no observed session, so the
    // observer's list never carried it, and closing a project left its suspended lanes behind.
    const railSessions = sidebarSessionsRef.current
    const plan = closePlan(id, railSessions)
    const live = railSessions.filter((s) => plan.sessions.includes(s.id))
    setActiveProjectId((cur) => (cur === id ? null : cur))
    // NOTHING IS WRITTEN TO THE PROJECT. This is where `archivedAt` used to be stamped, and its
    // absence is the change: the project stays exactly where it was, on Active, with its roster,
    // tasks, notes and branches. Reopening it is just opening it.
    await endProjectLanesRef.current(project, live)
  }, [])

  /** The close running per lane, kept by `handleCloseSession` for every caller (lib/close-key
   *  `LaneCloses`). Retry, or a ■ pressed meanwhile, joins it rather than starting a second one:
   *  two closes of one lane would commit and remove its worktree twice. */
  const laneClosesRef = useRef(new LaneCloses<CloseOutcome>((r) => r === 'closed'))

  /** End these lanes of a project, bounded and in parallel, and push ONE toast that says what
   *  happened. Close project and its Retry both come here. */
  const endProjectLanes = useCallback(async (project: Project, lanes: AgentSession[]) => {
    const id = project.id
    if (!lanes.length) {
      const t = closeToast(project.name, 0, [])
      pushToast({ about: { projectId: project.id }, text: t.text, detail: t.detail })
      return
    }

    // CLOSING IS A STATE, and it is rendered immediately. The old sequence awaited every pty
    // death before anything at all happened on screen, so with several lanes the project just sat
    // there for seconds looking ignored — the user's "it takes a while to get removed". With the
    // shelf write gone this chip is the WHOLE progress signal, which is what it was written for.
    //
    // Not armed when there is nothing to tear down: an idle close finishes in the same frame, and
    // a `closing…` chip that appears and vanishes for one frame is noise about no work.
    setClosingProjects((prev) => (prev.has(id) ? prev : new Set(prev).add(id)))

    // BOUNDED, AND IN PARALLEL. Sequentially awaiting each lane meant one hung `handleCloseSession`
    // stalled every lane behind it, so a single wedged pty could hold the whole close open
    // indefinitely — the user's "it takes a while to get removed". The bound decides when the
    // toast is pushed; it does not cancel anything.
    const KILL_TIMEOUT_MS = 4000
    // A PTY THAT IS ALREADY DEAD IS NOT AN AGENT THAT REFUSED TO STOP. Asked once, up front, so a
    // lane whose child exited hours ago can be marked ended below. `null` when the backend cannot
    // answer.
    const aliveIdsOf = (listed: unknown) => (Array.isArray(listed)
      ? new Set((listed as Array<{ id: string; alive: boolean }>).filter((t) => t.alive).map((t) => t.id))
      : null)
    const aliveBefore = aliveIdsOf(await window.operator.terminalList?.().catch(() => undefined))
    const wasDead = (s: AgentSession) => aliveBefore !== null && !!s.terminalId && !aliveBefore.has(s.terminalId)

    // Deduplicated in `handleCloseSession`: Retry, or a ■ pressed meanwhile, joins a close that is
    // still running instead of starting a second.
    const keyOf = new Map(lanes.map((s) => [s.terminalId!, terminalsRef.current.find((t) => t.id === s.terminalId)?.key]))
    const closes = lanes.map((s) => handleCloseSessionRef.current(s))
    const bound = new Promise<false>((resolve) => setTimeout(() => resolve(false), KILL_TIMEOUT_MS))
    const attempts = await Promise.all(lanes.map(async (s, i) => ({
      lane: s,
      settled: await Promise.race([closes[i].then(() => true, () => false), bound]),
      wasDead: wasDead(s),
    })))
    // EVERY ID THE LANE HAS HAD (review R3). A suspended lane being woken is closed under its new
    // terminal id, so the old one is dead whatever happens to the new CLI. The id the close
    // recorded, and the one the lane's tab carries now if it is still on the rail.
    const withIds = attempts.map((a) => {
      const tid = a.lane.terminalId!
      const key = keyOf.get(tid)
      const now = key ? terminalsRef.current.find((t) => t.key === key)?.id : undefined
      return { ...a, ids: [tid, laneClosesRef.current.closedAs(tid), now].filter((x): x is string => !!x) }
    })
    // "DID NOT STOP" MEANS THE PTY IS STILL ALIVE, asked again after the bound. A close that is
    // still running at 4 s has usually killed its pty and is finishing the worktree; it was
    // reported as stuck while it carried on, and the user closed each such lane by hand.
    const aliveAfter = aliveIdsOf(await window.operator.terminalList?.().catch(() => undefined))
    const stuck = stuckAfterClose(withIds, aliveAfter)

    // Whatever the teardown managed, a tab with no live pty must not keep the project on the rail:
    // `isOnRail` reads `projectActivity.live`, so one tab that never got dropped is the whole
    // "closing it left it there" bug. Marking them ended (rather than deleting) keeps the ordinary
    // exit bookkeeping — the sidebar still shows the lane as finished, it just stops counting.
    const deadIds = new Set(lanes.filter(wasDead).map((s) => s.terminalId!))
    if (deadIds.size) {
      setTerminals((prev) => (prev.some((t) => deadIds.has(t.id) && !t.ended)
        ? prev.map((t) => (deadIds.has(t.id) ? { ...t, ended: true } : t))
        : prev))
    }

    // The chip stays until every close has settled, the ones still stopping included.
    void Promise.allSettled(closes).then(() => {
      setClosingProjects((prev) => { const next = new Set(prev); next.delete(id); return next })
    })

    // ONE TOAST, AND IT IS TRUE (lib/project-shelf `closeToast`). It used to push "N did not stop"
    // and "Closed X — N agents ended" together, with N counting the lanes that did not stop. NO
    // UNDO: there is nothing to reverse, the ptys are gone. Retry closes the lanes that are still
    // alive, read fresh off the rail when it is pressed.
    const t = closeToast(project.name, lanes.length, stuck.map((s) => sessionLabel({ session: s })))
    pushToast({ about: { projectId: project.id },
      text: t.text,
      detail: t.detail,
      ...(t.retry ? {
        action: {
          label: 'Retry',
          run: () => {
            const fresh = stuck.map((s) => sidebarSessionsRef.current.find((x) => x.terminalId === s.terminalId) ?? s)
            void endProjectLanesRef.current(project, fresh)
          },
        },
      } : {}),
    })
  }, [pushToast])
  const endProjectLanesRef = useRef(endProjectLanes)
  endProjectLanesRef.current = endProjectLanes

  const archiveProject = useCallback((id: string) => archiveProjects([id]), [archiveProjects])

  // Open a folder as its Project workspace (Agents/Roster) — this is now how "New Session"
  // / picking a folder works: no ad-hoc single-session form, land straight on the roster so
  // the user picks/tunes agent lanes and launches from there (RosterPanel's Launch/Launch all).
  // Registers the project (seeding the default roster) if this is the first time we've seen
  // it; launches nothing itself.
  const openFolderAsProject = useCallback(async (cwd: string) => {
    const proj = await resolveProject(cwd)
    upsertProject(proj, { intent: 'user' }) // picked a folder in the dialog — may lift a shelf
    rememberRecent(proj.path)
    setRecentProjects((prev) => {
      const filtered = prev.filter((p) => p.path !== proj.path)
      return [{ path: proj.path, name: proj.name, lastUsedAt: new Date().toISOString() }, ...filtered].slice(0, 10)
    })
    handleOpenProject(proj.id)
  }, [upsertProject, rememberRecent, handleOpenProject])

  const handleNewSession = useCallback(async () => {
    const folder = await window.operator.pickFolder()
    if (folder) await openFolderAsProject(folder)
  }, [openFolderAsProject])

  const handleNewSessionInFolder = useCallback((cwd: string) => {
    void openFolderAsProject(cwd)
  }, [openFolderAsProject])

  // --- Project task backlog (race-safe functional updates) ------------------------------
  // `fromRoleId`: the role of the lane that dispatched it, as `addRunningTask` takes it. A queued task
  // keeps it when it later starts (`markTasksRunning` spreads the task).
  // `id`: made by a dispatch before its text, because the header it types carries the task's ref.
  const addProjectTask = useCallback((projectId: string, text: string, roleId?: string, source?: ProjectTask['source'], fromRoleId?: string, id?: string) => {
    const t = text.trim()
    if (!t) return
    const task: ProjectTask = { id: id ?? crypto.randomUUID(), text: t, roleId, createdAt: new Date().toISOString(), ...(source ? { source } : {}), ...(fromRoleId ? { fromRoleId } : {}) }
    setProjects((prev) => prev.map((p) => (p.id === projectId ? { ...p, tasks: withTask(p.tasks, task) } : p)))
    // Returned for the retire path, which queues the task before it ends the old lane and marks
    // that same task running once the fresh lane is up. Every other caller ignores it.
    return task.id
  }, [])
  const assignProjectTask = useCallback((projectId: string, taskId: string, roleId?: string) => {
    setProjects((prev) => prev.map((p) => (p.id === projectId
      ? { ...p, tasks: (p.tasks ?? []).map((t) => (t.id === taskId ? { ...t, roleId } : t)) }
      : p)))
  }, [])
  const removeProjectTasks = useCallback((projectId: string, ids: string[]) => {
    const idset = new Set(ids)
    setProjects((prev) => prev.map((p) => (p.id === projectId
      ? { ...p, tasks: (p.tasks ?? []).filter((t) => !idset.has(t.id)) }
      : p)))
  }, [])
  // Where a task's lane ran — stamped onto the task at dispatch so its diff stays
  // resolvable after the session (worktree lanes: dir + surviving branch/base).
  type TaskLane = { cwd?: string; sourceCwd?: string; worktreeBranch?: string; worktreeBase?: string }
  const laneOf = (tab?: { cwd: string; sourceCwd?: string; worktreeBranch?: string; worktreeBase?: string }): TaskLane | undefined =>
    tab ? { cwd: tab.cwd, sourceCwd: tab.sourceCwd, worktreeBranch: tab.worktreeBranch, worktreeBase: tab.worktreeBase } : undefined
  // Lifecycle transitions. Dispatching a task marks it running (with its lane) instead of
  // deleting it, so it stays visible until done. `terminalId` is optional — the lane pickup
  // path doesn't know the new terminal id yet, so it matches on roleId for auto-complete.
  const markTasksRunning = useCallback((projectId: string, ids: string[], terminalId?: string, lane?: TaskLane) => {
    if (!ids.length) return
    const idset = new Set(ids)
    const now = new Date().toISOString()
    setProjects((prev) => prev.map((p) => (p.id === projectId
      ? { ...p, tasks: (p.tasks ?? []).map((t) => (idset.has(t.id)
        // A task claimed before its lane existed (a launch claims first) starts when it gets the lane:
        // the lane alerts count only tasks started at or after their lane's spawn (lib/lane-alerts).
        ? { ...t, status: 'running' as const, startedAt: terminalId && !t.terminalId ? now : (t.startedAt ?? now), terminalId: terminalId ?? t.terminalId, claudeSessionId: claudeIdOf(terminalId) ?? t.claudeSessionId, ...(lane ?? {}) }
        : t)) }
      : p)))
  }, [])
  const setTaskStatus = useCallback((projectId: string, id: string, status: ProjectTask['status']) => {
    setProjects((prev) => prev.map((p) => (p.id === projectId
      ? { ...p, tasks: (p.tasks ?? []).map((t) => (t.id === id ? { ...t, status, doneAt: status === 'done' ? new Date().toISOString() : t.doneAt, blockedAt: undefined } : t)) }
      : p)))
    // Report-only: what the automatic worktree rule would remove now (see WorktreesSection).
    if (status === 'done') window.operator.worktreeAutoRemovalCheck?.('task-done')
  }, [])
  // `task_status(id,'blocked')` — a stamp, not a status: the task is still its lane's running work
  // (see ProjectTask.blockedAt). Any later status clears it.
  const setTaskBlocked = useCallback((projectId: string, id: string) => {
    const now = new Date().toISOString()
    setProjects((prev) => prev.map((p) => (p.id === projectId
      ? { ...p, tasks: (p.tasks ?? []).map((t) => (t.id === id ? { ...t, blockedAt: now } : t)) }
      : p)))
  }, [])
  // Record a task that's ALREADY running (orchestrator dispatched it straight to a live lane).
  // `fromRoleId`: the role of the lane that dispatched it, so a coordinator can be told when this
  // lane stalls or ends without a report (lib/lane-alerts).
  const addRunningTask = useCallback((projectId: string, text: string, roleId: string, terminalId: string, lane?: TaskLane, source?: ProjectTask['source'], fromRoleId?: string, id?: string): string | undefined => {
    const t = text.trim()
    if (!t) return undefined
    const now = new Date().toISOString()
    const task: ProjectTask = { id: id ?? crypto.randomUUID(), text: t, roleId, status: 'running', terminalId, claudeSessionId: claudeIdOf(terminalId), createdAt: now, startedAt: now, ...(lane ?? {}), ...(source ? { source } : {}), ...(fromRoleId ? { fromRoleId } : {}) }
    setProjects((prev) => prev.map((p) => (p.id === projectId ? { ...p, tasks: withTask(p.tasks, task) } : p)))
    // Returned for the bus dispatch path, which has to tell the lane which task its own
    // `SendMessage` result belongs to. Every other caller ignores it.
    return task.id
  }, [])
  // When a lane's session ends, its still-running tasks are treated as done (auto-complete).
  // `lane` backfills provenance the pickup path missed.
  //
  // `outcome` exists for ONE caller: the went-quiet backstop (lib/lane-lifecycle). A lane that
  // was closed because it fell silent without ever reporting has not been seen to finish
  // anything, and writing `done` on its tasks would be the exact lie `abandoned` was added to
  // stop — reconciliation used to do it to 56 tasks at a time. Same close path, honest label.
  const completeTerminalTasks = useCallback(async (terminalId: string, roleId?: string, projectId?: string, lane?: TaskLane, outcome: 'done' | 'abandoned' = 'done') => {
    const now = new Date().toISOString()
    // Matched by SESSION id first — `terminalId` collides across runs, so matching on it alone
    // let an exiting lane close a previous run's tasks that happened to share its counter.
    // The role fallback stays for tasks stamped before the session id existed, and is still
    // gated on the stamped terminal not being live in this run.
    const claudeId = claudeIdOf(terminalId)
    const lanes = projectId ? liveLanesOf(projectId) : []
    const isMatch = (t: ProjectTask) =>
      t.status === 'running' && (
        (!!claudeId && t.claudeSessionId === claudeId)
        || (!t.claudeSessionId && t.terminalId === terminalId)
        || (!!roleId && t.roleId === roleId && !t.claudeSessionId && !liveLaneOf(t, lanes))
      )
    // `abandoned` carries `reconciledAt`, not `doneAt` — the same split the reconciler uses, so
    // every reader that already distinguishes "its run ended" from "it finished" keeps working.
    setProjects((prev) => prev.map((p) => {
      if (projectId && p.id !== projectId) return p
      const tasks = (p.tasks ?? []).map((t) => (isMatch(t)
        ? {
          ...t,
          status: outcome,
          ...(outcome === 'done' ? { doneAt: now } : { reconciledAt: now }),
          cwd: t.cwd ?? lane?.cwd, sourceCwd: t.sourceCwd ?? lane?.sourceCwd, worktreeBranch: t.worktreeBranch ?? lane?.worktreeBranch, worktreeBase: t.worktreeBase ?? lane?.worktreeBase,
        }
        : t))
      return tasks === p.tasks ? p : { ...p, tasks }
    }))
  }, [])
  // Fresh closure over terminals + completeTerminalTasks for the mount-time exit subscription.
  /** Per-project liveness, and the per-lane close path — both declared far below the shelve and
   *  close actions that need them, so they arrive through refs assigned on render. */
  const activitiesRef = useRef<Record<string, ProjectActivity>>({})
  const handleCloseSessionRef = useRef<(s: AgentSession, suspend?: LaneCloseReason, opts?: { auto?: boolean }) => Promise<CloseOutcome>>(async () => 'unconfirmed')
  /** `focusTerminal` is declared much further down, so the undelivered toast reaches it the
   *  same way the exit handler reaches its own late sibling — through a ref assigned on render. */
  const focusTerminalRef = useRef<(id: string) => void>(() => {})
  /** Terminal ids ENDED BY A RESTART onto a new Claude Code. Their exit must not complete the lane's
   *  running tasks — the lane is still working on them under its new id. Never cleared: terminal ids
   *  are a per-run counter and are not reused within a run. */
  const restartedFromRef = useRef(new Set<string>())
  const exitCompleteRef = useRef<(id: string, selfExit?: boolean) => void>(() => {})
  /** Lanes just resumed from idle suspension whose transcript has not moved since the spawn, with
   *  the message that rode on the command line (lib/idle-suspend `failedResume`). */
  const resumeWatchRef = useRef(new Map<string, { spawnedAt: number; message?: string; back?: { suspendedAt: string; claudeSessionId: string; resumeInto?: string; quietSince?: string } }>())
  exitCompleteRef.current = (id: string, selfExit = false) => {
    if (restartedFromRef.current.has(id)) return
    const watch = resumeWatchRef.current.get(id)
    resumeWatchRef.current.delete(id)
    if (watch && failedResume({ spawnedAt: watch.spawnedAt, tookTurn: false }, Date.now(), selfExit)) {
      // THE RESUME DID NOT COME BACK (review M3), most likely because Claude Code deleted the
      // transcript (`cleanupPeriodDays`). Not the lane finishing: its tasks stay open, and the
      // message it was woken with was never read.
      const tab = terminalsRef.current.find((t) => t.id === id)
      const name = (projectsRef.current.find((p) => p.id === tab?.projectId)?.roster ?? []).find((r) => r.id === tab?.roleId)?.name ?? tab?.roleId ?? 'A lane'
      if (watch.message) reportUndelivered(id, watch.message, 'resume')
      // A suspended lane goes back to suspended, so it stays on the rail with its row, and focus
      // does not retry it on its own (QA D2). The exit handler's `ended` mark keeps these fields.
      const back = watch.back
      if (back && tab) {
        wakeFailedRef.current.add(tab.key)
        terminalsRef.current = terminalsRef.current.map((t) => (t.id === id ? backToSuspended(t, back) : t))
        setTerminals((prev) => prev.map((t) => (t.id === id ? backToSuspended(t, back) : t)))
        void reportSuspended(terminalsRef.current)
      }
      pushToast({ about: { terminalId: id, projectId: tab?.projectId, roleId: tab?.roleId }, kind: 'error', text: `${name} exited right after resuming`, detail: back
        ? 'Its conversation was not found. It stays suspended with its tasks open; close it and start the lane again if it keeps failing.'
        : 'Its tasks were left open. Its conversation may no longer exist.' })
      return
    }
    const tab = terminals.find((t) => t.id === id)
    // Before its tasks are closed, so the line says what the task was when the lane ended.
    if (tab) laneGoneRef.current.commitGone(laneGoneRef.current.prepareGone(tab))
    if (tab?.projectId) void completeTerminalTasks(id, tab.roleId, tab.projectId, laneOf(tab))
  }

  // Append a routed dispatch to the project's activity log (capped tail, newest last).
  /** Update one dispatch record's outcome in place (approval / rejection). Keeps the log at one
   *  row per dispatch, and is what makes a second approval a no-op. */
  const setDispatchOutcome = useCallback((projectId: string, id: string, outcome: DispatchRecord['outcome'], toRoleId?: string, taskId?: string) => {
    setProjects((prev) => prev.map((p) => (p.id === projectId
      ? { ...p, dispatches: withOutcome(p.dispatches ?? [], id, outcome, toRoleId, taskId) }
      : p)))
  }, [])

  /** THE LAST STEP OF THE LOOP: a submission that went to the pty and never became a turn.
   *
   *  It does not retry. A dispatch that re-sends itself unattended is how the same work gets
   *  done twice, and the failure it recovers from is rare enough that a human deciding is the
   *  right cost. What it must do is stop the log LYING: the record said `sent`, the lane never
   *  started, and until now those two facts never met — which is precisely how a stranded task
   *  could sit in a composer for an hour while the channel showed it delivered.
   *
   *  Matched by TEXT rather than by a terminal id, because a record carries no terminal: the
   *  submitted string is `replyPrefix(...) + task` on the agent→agent path and a `taskMessage`
   *  header plus the task elsewhere, so an endsWith covers both without either path having to hand anything over. */
  const reportUndelivered = useCallback((terminalId: string, text: string, cause?: 'resume' | 'waited' | 'ended', lane?: Pick<TerminalTab, 'projectId' | 'roleId'>) => {
    const live = terminalsRef.current.find((t) => t.id === terminalId)
    // `lane`: the tab as the caller saw it, for a lane closed since (review R3-2), so the record
    // still turns `undelivered`.
    const tab = live ?? lane
    const project = projectsRef.current.find((p) => p.id === tab?.projectId)
    const rec = [...(project?.dispatches ?? [])].reverse()
      .find((d) => (d.outcome === 'sent' || d.outcome === 'launched' || d.outcome === 'held') && wasTypedAs(d, text))
    if (project && rec) setDispatchOutcome(project.id, rec.id, 'undelivered')
    const name = tab?.roleId
      ? (project?.roster ?? []).find((r) => r.id === tab.roleId)?.name ?? tab.roleId
      : 'That lane'
    // Actionable, so it stays until dismissed: the recovery is to look at the lane, and a toast
    // that disappears on its own would be a notice nobody was guaranteed to see about work
    // nobody is doing.
    pushToast({ about: { terminalId: live?.id, projectId: tab?.projectId, roleId: tab?.roleId },
      text: cause ? `${name} did not get its message` : `${name} never started the task it was sent`,
      // One ellipsised line, minus the action button — about 40 characters land (Toast.tsx).
      detail: cause === 'waited' ? `It stayed busy for ${GATE_WAIT_CAP_MS / 1000} s; not resumed.`
        : cause === 'resume' ? 'Its resume failed, so it never read it.'
        : cause === 'ended' ? 'The lane ended before it was typed.' : 'It may still be sitting in its composer.',
      kind: 'error',
      // By the tab's key, read at the click: this toast stays until dismissed, and a lane restarted
      // meanwhile has a new terminal id.
      action: { label: 'Show', run: () => {
        const now = live ? terminalsRef.current.find((t) => t.key === live.key) : undefined
        if (now) focusTerminalRef.current(now.id)
      } },
    })
  }, [pushToast, setDispatchOutcome])

  // Installed rather than imported: lib/submit-queue must not learn what a project is.
  useEffect(() => { onUndeliveredSubmission(reportUndelivered) }, [reportUndelivered])

  // HELD ON A DRAFT, ON THE RECORD (review F1/F5, 2026-10-24). A message waiting on the person's
  // unsent text was logged `sent` at the enqueue, so the dispatch log, the board and the dispatcher
  // all read it as delivered while nothing had been typed. The queue says when the hold takes one
  // and when it is written; the record reads `held` in between. Matched by text, as
  // `reportUndelivered` does, and to the lane's role. Nothing changes when no record matches (an
  // `[Operator]` note or an announcement has none).
  const markHeldRecord = useCallback((terminalId: string, text: string, on: boolean, lane?: Pick<TerminalTab, 'projectId' | 'roleId'>) => {
    const tab = lane ?? terminalsRef.current.find((t) => t.id === terminalId)
    const roleId = tab?.roleId
    const projectId = tab?.projectId
    if (!projectId || !roleId) return
    setProjects((prev) => {
      const p = prev.find((x) => x.id === projectId)
      const next = p && flipHeld(p.dispatches ?? [], text, roleId, on)
      return next ? prev.map((x) => (x === p ? { ...x, dispatches: next } : x)) : prev
    })
  }, [])

  // A DISPATCH HELD ON A PROMPT, TOLD TO WHOEVER SENT IT (review M3). The dispatcher was told
  // "Dispatched" and its record read `sent` while the message waited, invisible, behind a permission
  // prompt, a question or a dialog. One `[Operator]` line per hold of the target lane: a dispatcher
  // that dispatches again into the same hold is not told twice, so the note cannot start a loop.
  // Only for a lane that shows something that takes the keys; a lane whose state is not known yet
  // (the first second after a launch) is held without a note.
  const heldToldRef = useRef(new Set<string>())
  const tellDispatcherHeld = useCallback((terminalId: string, text: string) => {
    if (heldToldRef.current.has(terminalId)) return
    const session = sessionsRef.current.find((s) => s.terminalId === terminalId)
    if (!session || !holdsTyping(session)) return
    const tab = terminalsRef.current.find((t) => t.id === terminalId)
    const project = projectsRef.current.find((p) => p.id === tab?.projectId)
    if (!tab?.roleId || !project) return
    const rec = [...(project.dispatches ?? [])].reverse()
      .find((d) => d.toRoleId === tab.roleId && !!d.fromRoleId && wasTypedAs(d, text))
    const src = rec && terminalsRef.current.find((t) => !t.ended && t.id !== terminalId && t.projectId === project.id && t.roleId === rec.fromRoleId)
    if (!src) return
    heldToldRef.current.add(terminalId)
    const name = (project.roster ?? []).find((r) => r.id === tab.roleId)?.name ?? tab.roleId
    void submitQueue.submit(src.id, `[Operator] Your dispatch to ${name} is held, not typed yet: ${name} ${heldWhy(session)}. `
      + 'Operator types it in once that closes. Do not send it again.')
  }, [])

  // WHAT A LANE IS OWED, KEPT IN MAIN (review F1). The queue and the draft flags are renderer memory;
  // the ptys and the text in their composers survive a crash or reload. Main keeps a copy of both
  // (electron/src/main/lane-holds.ts) and the next renderer takes them back after the re-attach.
  useEffect(() => {
    onSubmissionLedger({
      // With what a re-submission after a reload needs: the lane's key for a wake, the images, the
      // reports an announcement marks, and whether its record reads `held` (review S3-S6).
      owe: (id, key, text, opts) => {
        const tab = terminalsRef.current.find((t) => t.id === id)
        window.operator.laneHoldNote?.({ kind: 'owe', entry: {
          key, terminalId: id, text, at: Date.now(), projectId: tab?.projectId, roleId: tab?.roleId, laneKey: tab?.key,
          images: opts?.images?.length ? [...opts.images] : undefined,
          reports: opts?.reports?.length ? [...opts.reports] : undefined,
          held: opts?.held || undefined,
        } })
      },
      settle: (_id, key) => window.operator.laneHoldNote?.({ kind: 'settle', key }),
      held: (id, key, text, on, why) => {
        window.operator.laneHoldNote?.({ kind: 'held', key, on })
        markHeldRecord(id, text, on)
        if (on && why === 'prompt') tellDispatcherHeld(id, text)
        // Written: the hold it was told about is over, so the next one is news.
        if (!on) heldToldRef.current.delete(id)
      },
    })
    return onDraftChange((terminalId, on) => window.operator.laneHoldNote?.({ kind: 'draft', terminalId, on }))
  }, [markHeldRecord, tellDispatcherHeld])
  // For the mount-time reply subscriptions, which are declared above it.
  const reportUndeliveredRef = useRef(reportUndelivered)
  reportUndeliveredRef.current = reportUndelivered

  /** A message moved to a restarted or resumed lane without part of it (lib/submit-queue
   *  `droppedByDivert`, review 2 N2): its text arrived, its images or its idle-lane check did not. */
  const noteDroppedRef = useRef<(lane: Pick<TerminalTab, 'projectId' | 'roleId'>, text: string, dropped: string, how: 'restarted' | 'resumed') => void>(() => {})
  noteDroppedRef.current = (lane, text, dropped, how) => {
    const name = projectsRef.current.find((p) => p.id === lane.projectId)?.roster?.find((r) => r.id === lane.roleId)?.name ?? lane.roleId ?? 'The lane'
    pushToast({ about: { projectId: lane.projectId, roleId: lane.roleId }, kind: 'info', text: `Moved to the ${how} ${name} without ${dropped}`, detail: text.slice(0, 60) })
  }
  /** A divert stopped the replay of what the person typed at the lane's suspended pane (review nit):
   *  it is not typed into the new CLI, so the note says so. */
  const noteDraftDroppedRef = useRef<(lane: Pick<TerminalTab, 'projectId' | 'roleId'>, text: string, how: 'restarted' | 'suspended') => void>(() => {})
  noteDraftDroppedRef.current = (lane, text, how) => {
    const name = projectsRef.current.find((p) => p.id === lane.projectId)?.roster?.find((r) => r.id === lane.roleId)?.name ?? lane.roleId ?? 'The lane'
    pushToast({ about: { projectId: lane.projectId, roleId: lane.roleId }, kind: 'info', text: `What you typed in ${name} was not carried over when it ${how}`, detail: text.slice(0, 60) })
  }

  const logDispatch = useCallback((projectId: string, rec: DispatchRecord) => {
    setProjects((prev) => prev.map((p) => (p.id === projectId
      ? { ...p, dispatches: logDispatched(p.dispatches, rec, p.tasks) }
      : p)))
  }, [])

  // --- Orchestrator dispatch routing ----------------------------------------------------
  // An agent emitted `OPERATOR-DISPATCH [role] task`; the backend parsed it and fires the
  // event. Route it to the target lane WITHIN the emitting session's project: a live lane
  // gets the task typed into its pty (no focus steal); an idle lane is LAUNCHED with the
  // task as its opening brief (without stealing focus). Dedupe by dispatch id plus the
  // in-flight guard below bound any re-dispatch loop.
  // Latest routing inputs held in a ref so the subscription is set up once (no missed events).
  // The enricher, in a ref: the dispatch subscription below is mounted once and must not
  // re-subscribe per render just to see fresh session activity.
  const withActivityRef = useRef(withActivity)
  withActivityRef.current = withActivity
  // The sentinel path routes synchronously, so it reads the cache; 4s like the status poll.
  useEffect(() => {
    let stopped = false
    const refresh = () => {
      window.operator.pendingReleases?.()
        .then((rows) => {
          if (stopped) return
          pendingReleasesRef.current = liveReleases(rows ?? [])
          // ON THE TAB, for the saved row (`releasedAt`): a relaunch must not rebuild the worktree
          // of a lane that released it. A running lane follows the poll, since typed work cancels
          // a release; an ended one keeps what it had, since main settles the row when it exits.
          setTerminals((prev) => {
            let changed = false
            const next = prev.map((t) => {
              if (t.ended) return t
              const releasedWorktree = isReleased(t, pendingReleasesRef.current)
              if (releasedWorktree === !!t.releasedWorktree) return t
              changed = true
              return { ...t, releasedWorktree }
            })
            return changed ? next : prev
          })
        })
        .catch(() => { /* keep the last read */ })
    }
    refresh()
    const t = window.setInterval(refresh, 4000)
    return () => { stopped = true; clearInterval(t) }
  }, [])
  /** Drop rows Operator already cancelled locally; a later `worktree_done` is a new row and stays. */
  const liveReleases = (rows: Array<{ terminalId: string; projectId: string | null; path: string; at: string }>) =>
    rows.filter((r) => { const c = cancelledReleasesRef.current.get(r.terminalId); return !c || r.at > c })
  // WORK TYPED INTO A RELEASED LANE CANCELS ITS RELEASE, whoever typed it: a dispatch, `send` on a
  // queued task or Start all, a Launch that reuses the lane. Main also cancels it when the lane takes the
  // prompt up, which covers a person typing into the terminal; this covers the second before that,
  // so the lane is never retired with work it was just handed. NOT a reply or an Operator notice
  // (`isWorkPrompt`, review round 2, R2-3): "merged, thanks" to a lane that just released must
  // leave it released.
  useEffect(() => {
    onSubmission((id, text) => {
      if (!isWorkPrompt(text)) return
      if (!pendingReleasesRef.current.some((r) => r.terminalId === id)) return
      cancelledReleasesRef.current.set(id, new Date().toISOString())
      pendingReleasesRef.current = pendingReleasesRef.current.filter((r) => r.terminalId !== id)
      void window.operator.cancelRelease?.(id)?.catch(() => { /* main also cancels on the prompt */ })
    })
  }, [])
  // THE ONE MESSAGE a `finishing` refusal promised (lib/retire-watch): when the lane is idle, took
  // new work, ended, or the watch timed out. To the dispatchers; to the user when an approval
  // opened it.
  useEffect(() => {
    const t = window.setInterval(() => {
      const book = finishingRef.current
      if (!book.size) return
      for (const { watch, signal } of dueSignals(book, withActivityRef.current(terminalsRef.current), Date.now())) {
        clearWatch(book, watch.projectId, watch.roleId, watch.laneTerminalId)
        const line = signalLine(watch, signal)
        const live = watch.notify.filter((id) => terminalsRef.current.some((x) => x.id === id && !x.ended))
        for (const id of live) void submitQueue.submit(id, line)
        // The user too when an approval is waiting on this lane, not only when no dispatcher is
        // left to tell (R2-7).
        if (watch.toastUser || !live.length) pushToast({ about: { terminalId: watch.laneTerminalId, projectId: watch.projectId, roleId: watch.roleId }, text: `${watch.roleName}: ${signal === 'idle' ? 'idle now' : signal === 'took-work' ? 'working again' : signal === 'ended' ? 'ended' : 'still busy'}`, detail: `${line.replace('[Operator] ', '')} A held dispatch to it can be approved again.`, kind: 'info' })
      }
    }, 2000)
    return () => clearInterval(t)
  }, [pushToast])
  const dispatchRef = useRef({ terminals, projects, addProjectTask, addRunningTask, pushToast, logDispatch, updateProject })
  dispatchRef.current = { terminals, projects, addProjectTask, addRunningTask, pushToast, logDispatch, updateProject }
  // handleLaunchRole is declared further down; the subscription reaches it through a ref.
  const launchRoleRef = useRef<((project: Project, role: Role, prompt?: string, launchDevServer?: boolean, opts?: { focus?: boolean; replacing?: string }) => Promise<TerminalTab | undefined>) | null>(null)
  // One launch per (project, lane) at a time: a burst of dispatches to the same idle lane
  // must join the session being spawned, not fan out into sibling lanes.
  // The RETURN path, and since step 3 it is also a SEND path: a lane's reply is typed into the
  // addressee's session. The tailer has already persisted the reply itself (project-scoped) before
  // this fires, so nothing here stores the message — what it does is resolve the two identities the
  // backend can't (which lane SENT it, which lane the `to` token names), decide whether handing it
  // on is safe, and record what happened either way.
  useEffect(() => {
    const SEEN_KEY = 'operator.reply.seen'
    const unsub = window.operator.onOrchestratorReply?.((r) => {
      let seen: string[] = []
      try { seen = JSON.parse(localStorage.getItem(SEEN_KEY) || '[]') } catch { /* */ }
      if (seen.includes(r.id)) return // already handled (dedupe across transcript re-reads)
      try { localStorage.setItem(SEEN_KEY, JSON.stringify([...seen, r.id].slice(-500))) } catch { /* */ }

      const { terminals: tabs, projects: projs, pushToast: toast, logDispatch: log } = dispatchRef.current
      // The reply's own project first; the emitting tab only when it agrees with it (X5).
      const { projectId: replyProject, srcTab } = dispatchSender({ terminalId: r.terminalId, projectId: r.projectId || undefined }, tabs)
      const project = projs.find((p) => p.id === replyProject)
      const roster = project?.roster ?? []
      // Who spoke: the emitting terminal's lane, exactly as dispatch attributes its sender.
      const from = roster.find((role) => role.id === srcTab?.roleId)
      // Who it's for: `project` is a broadcast; anything else is matched against the live
      // roster, and an unmatched token is kept verbatim rather than dropped — the parser is
      // liberal on purpose and a reply nobody can route is still a reply somebody wrote.
      const to = r.to.toLowerCase() === 'project'
        ? null
        : roster.find((role) => role.id === r.to.toLowerCase())
      const preview = r.text.length > 60 ? r.text.slice(0, 60) + '…' : r.text
      toast({ about: { terminalId: srcTab?.id, projectId: project?.id, roleId: srcTab?.roleId },
        text: `${from?.name ?? 'A lane'} replied${to ? ` to ${to.name}` : ''}`,
        kind: 'info',
        detail: preview,
      })

      // DELIVERY — the step that makes agents actually talk to each other, and the only place in
      // the app where one agent's words become another agent's prompt. Every branch below is a
      // refusal to send; lib/agent-delivery owns the decision, this owns the plumbing.
      //
      // A broadcast (`to === 'project'`) is never delivered to anyone: it is addressed to the room,
      // and fanning it out would multiply one message by the roster on every hop — the fastest way
      // to a runaway. It is persisted by the tailer and stops here.
      //
      // There is no longer a room to address: the channel that rendered broadcasts is deleted, so
      // one written today is stored and displayed nowhere. `REPLY_PROTOCOL` (lib/roster) has been
      // changed to stop lanes emitting them — this branch stays as the backstop for a lane running
      // on an older system prompt, not as a supported path.
      if (!to || !from || !project) return
      // Durable double-delivery guard. The seen-set above is the fast one, but it lives in
      // localStorage; the record does not, so a cleared cache can't re-deliver a month of replies.
      if (replyRecorded(project.dispatches, r.id)) return

      const target = tabs.find((t) => t.roleId === to.id && t.projectId === project.id && !t.ended)
      // SUSPENDED WHILE IDLE is not "nobody home": the lane exists and resumes to take the reply
      // (lib/idle-suspend). It passes the same brakes a live lane does.
      const asleep = target ? undefined : tabs.find((t) => t.roleId === to.id && t.projectId === project.id && !!t.idleSuspendedAt)
      const { decision, state } = evaluateDelivery({
        // Per project (`laneKey`): every project's coordinator shares the role id `operator`.
        from: laneKey(project.id, from.id),
        to: laneKey(project.id, to.id),
        fromLabel: from.name,
        toLabel: to.name,
        text: r.text,
        targetLive: !!target || !!asleep,
        paused: chatterPausedRef.current,
        now: Date.now(),
        state: deliveryStateRef.current,
      })
      // The returned state already carries the hop the recipient inherits — assigning it here as
      // well would be a second copy of the rule that bounds the chain.
      deliveryStateRef.current = state
      // Record the outcome either way, keyed to the reply. This is what puts the brake on screen:
      // Team → Dispatches renders every one of these rows, so a stopped chain reads as an outcome
      // against the pair instead of looking like the addressee ignored it. It offers no action on
      // one: a `replyId` record is chat about work, never work (`needsHuman` in dispatch-outcome).
      const record = (outcome: DispatchRecord['outcome'], note?: string) => log(project.id, {
        id: crypto.randomUUID(), at: new Date().toISOString(),
        fromRoleId: from.id, toRoleId: to.id, task: r.text, outcome, replyId: r.id, note,
      })

      if (decision.kind === 'block') {
        // The brake's own sentence rides along, so the Comms log can show WHY without inventing a
        // second vocabulary for it. These notes have existed and been displayed nowhere.
        record(decision.reason === 'queued' ? 'queued' : decision.reason, decision.note)
        // Surface WHY. A message that silently fails to arrive is indistinguishable from an agent
        // that ignored you, and that ambiguity is what makes people stop trusting the feature.
        // `queued` is the ordinary case (nobody home) so the chip alone carries it; a brake means
        // something is looping and is worth interrupting the user for.
        //
        // NOTHING is written back to the SENDER's pty on a block — deliberately. A "wasn't
        // delivered" note is itself a prompt, so the one moment we've decided the lanes are talking
        // too much is the worst moment to make one of them talk again. The cost is real (the sender
        // may wait on an answer that never comes) and it is the cheaper of the two.
        if (decision.reason !== 'queued') {
          // 'info', not 'error': a tripped circuit-breaker is the system working. It still needs
          // to be seen, which is what the note is for.
          toast({ about: { terminalId: srcTab?.id, projectId: project?.id, roleId: srcTab?.roleId }, text: `Not delivered to ${to.name}`, kind: 'info', detail: decision.note })
        }
        return
      }
      if (!target && !asleep) return // belt: evaluateDelivery already blocks a dead target
      // One pty writer, shared with dispatch: serialized per terminal with a length-scaled
      // watchdog, so two arrivals can't merge into one composer draft.
      // A REPLY, marked as one (`replyPrefix`), so the lane and the release cancel can tell it
      // from a dispatch.
      const text = replyPrefix(from.name) + decision.text
      record('sent')
      if (target) void submitWhenReady(target.id, text)
      // Resumed with the reply as its opening prompt, so it cannot arrive before the CLI is up. A
      // resume that fails turns the record above to `undelivered` (review M3).
      else if (asleep) {
        void wakeLaneRef.current(asleep, text).then((tab) => {
          if (!tab || tab === 'timed-out') reportUndeliveredRef.current(asleep.id, text, tab ? 'waited' : 'resume', asleep)
        })
      }
      if (decision.truncated) {
        // Was "The full text is in the channel." — false the moment the channel went, and this
        // is the one toast whose whole job is telling you something was lost. The sender's own
        // transcript is where the untruncated text actually survives.
        toast({ about: { terminalId: srcTab?.id, projectId: project?.id, roleId: srcTab?.roleId }, text: `Trimmed a long message to ${to.name}`, kind: 'info', detail: `Only the first ${DELIVER_MAX_CHARS} characters were delivered; the full text is in ${from.name}'s transcript.` })
      }
    })
    return () => unsub?.()
  }, [])

  // ── DELIVERY CONFIRMATION, the other half of a bus dispatch ──────────────────────────────
  //
  // Operator routes the message; the LANE carries it. So `addRunningTask` above records a claim,
  // and this is what turns it into a fact — or catches it not being one. The pty path had no
  // confirmation at all (it typed bytes and inferred delivery from whether a turn started), which
  // is why a bus dispatch without this was the WEAKER of the two: the board would show work in
  // progress that was never delivered, the exact failure the bus path exists to end.
  //
  // The stale-socket case is the real one, and the spike measured what the CLI returns for it:
  // `{"success":false,"message":"Failed to send to uds:… ENOENT … this socket path is stale"}`.
  useEffect(() => {
    const unsub = window.operator.onLaneDelivery?.((d) => {
      // CONSUMED ONCE, oldest first. A transcript re-read replays every `SendMessage` in the
      // file, so a replayed result must find nothing to attribute rather than re-judge a task
      // that was already decided.
      const pending = takeSend(pendingSendsRef.current, d.terminalId, d.to, Date.now())
      if (!pending) return
      const report = readDeliveryResult(d.result)
      if (report.outcome === 'delivered') {
        console.info(`[dispatch] delivered → ${d.to} (${report.detail ?? 'no id'})`)
        const { projectId, recordId } = pending
        if (recordId) setProjects((prev) => prev.map((p) => (p.id === projectId ? { ...p, dispatches: withDelivery(p.dispatches, recordId, new Date().toISOString()) } : p)))
        return
      }
      // NOT DELIVERED. `abandoned` rather than `done` or a silent removal: its own type says it
      // means the run ended without the work being seen to finish, and that is exactly true here
      // — more precisely than any other value in the union, since nothing ever started.
      setTaskStatus(pending.projectId, pending.taskId, 'abandoned')
      if (pending.recordId) setDispatchOutcome(pending.projectId, pending.recordId, 'undelivered')
      pushToast({ about: { projectId: pending.projectId },
        text: 'A dispatch was never delivered',
        // The CLI's own sentence, unparaphrased: it names the reason (a stale socket, an unknown
        // agent) far better than a summary of ours would.
        detail: report.detail ?? 'The lane reported no result.',
        kind: 'error',
      })
    })
    return () => { unsub?.() }
  }, [setTaskStatus, setDispatchOutcome, pushToast])

  // ── DISPATCH OVER THE SESSION BUS ────────────────────────────────────────────────────────
  //
  // A lane calls `mcp__operator__dispatch`; that server process cannot hold the delivery brakes
  // (they are state in THIS component) so it writes a request and waits. This is the half that
  // answers. Operator stays the router — same brakes, same role resolution, same task and board
  // entry the sentinel applies — and the LANE does the send, with its own `SendMessage`.
  //
  // 500ms because a lane is blocked on the answer: the MCP side gives up at 15s and says plainly
  // that nothing was sent, so this has to be comfortably inside that and cheap enough to run
  // while idle. One indexed read of a table that is empty almost always.
  useEffect(() => {
    let stopped = false
    const tick = async () => {
      if (stopped) return
      let open: Awaited<ReturnType<typeof window.operator.openDispatches>>
      try { open = await window.operator.openDispatches() } catch { return }
      if (stopped || !open.requests.length) return
      // Fresh, not the 4s cache: a lane that called `worktree_done` a moment ago must be retired,
      // not sent new work in the directory it just gave up.
      try { pendingReleasesRef.current = liveReleases(await window.operator.pendingReleases()) } catch { /* keep the last read */ }
      const addresses = new Map(open.addresses.map((a) => [a.sessionId, a.address]))
      const byTerminal = new Map((open.lanes ?? []).map((l) => [l.terminalId, { address: l.address }]))
      for (const r of open.requests) {
        // Read per request, not once per tick: an earlier request in this loop may have retired a
        // lane or launched one, and `answerDispatch` awaits between them (review L3).
        const { terminals: tabs, projects: projs, pushToast: toast } = dispatchRef.current
        // The request's own stamps first; the tab only when it agrees with them (X5).
        const { projectId, fromRoleId } = dispatchSender(r, tabs)
        const project = projs.find((p) => p.id === projectId)
        if (!project || !projectId) {
          await window.operator.answerDispatch(r.id, {
            outcome: 'refused',
            reason: 'Operator cannot resolve which project this lane belongs to.',
          })
          continue
        }
        // The tailer's session id IS the Claude session uuid the bus addresses by; the tab only
        // knows its own terminal id, so the join happens here.
        const uuidOf = (terminalId: string) =>
          sessionsRef.current.find((x) => x.terminalId === terminalId)?.id
        const lanes = withActivityRef.current(tabs).map((t) => ({ ...t, claudeSessionId: uuidOf(t.id) }))

        // The task's id before its text: the header the lane reads carries its ref.
        const newTaskId = r.kind === 'reply' ? undefined : crypto.randomUUID()
        const { verdict, brakes } = resolveDispatch(
          {
            taskId: newTaskId,
            lane: r.lane,
            task: r.body,
            fromRoleId,
            fromLabel: (project.roster ?? []).find((x) => x.id === fromRoleId)?.name ?? 'Operator',
            projectId,
            // Carried through so only a DISPATCH can launch, retire or be refused as finishing (R2-1).
            kind: r.kind === 'reply' ? 'reply' : 'dispatch',
          },
          {
            project,
            otherProjectPaths: projs.filter((x) => x.id !== projectId).map((x) => x.path),
            lanes,
            addresses,
            byTerminal,
            brakes: deliveryStateRef.current,
            chatterPaused: chatterPausedRef.current,
            now: Date.now(),
            finishing: finishingRef.current,
          },
        )
        // Refused because the lane is finishing: open (or extend) the watch that sends the one
        // idle message the reason promised, to this caller.
        if (verdict.finishing) {
          noteFinishing(finishingRef.current, {
            projectId, roleId: verdict.finishing.roleId, roleName: verdict.finishing.roleName,
            laneTerminalId: verdict.finishing.laneTerminalId, notify: r.terminalId, now: Date.now(), unseen: verdict.finishing.unseen,
          })
        }
        deliveryStateRef.current = brakes

        // A BRAKE REFUSAL IS SHOWN. It used to reach only the calling lane, so a coordinator could
        // stay refused for the rest of a session while the user saw nothing (audit 2026-09-14).
        // The action puts the human back in the loop from the toast, and a toast with an action
        // stays until dismissed. Not for the kill switch, which the user turned on themselves.
        if (verdict.outcome === 'refused' && verdict.brake && verdict.brake !== 'paused') {
          const fromName = (project.roster ?? []).find((x) => x.id === fromRoleId)?.name ?? fromRoleId
          toast({ about: { projectId: project?.id, roleId: fromRoleId },
            text: `${fromName} was stopped from dispatching to ${r.lane}`,
            detail: verdict.reason,
            kind: 'info',
            ...(verdict.brake === 'hop-limit' ? {
              action: {
                label: 'Let it continue',
                run: () => { deliveryStateRef.current = resetChainFor(deliveryStateRef.current, laneKey(projectId, fromRoleId)) },
              },
            } : {}),
          })
        }

        // HELD FOR APPROVAL — recorded exactly as the sentinel records it, so a bus dispatch and
        // a sentinel dispatch from the same lane land in the same place and the same Approve
        // button delivers either. `deliverDispatchRef` is what approval runs, and it does not
        // care which transport asked.
        if (verdict.held) {
          const from = (project.roster ?? []).find((x) => x.id === fromRoleId)
          const preview = r.body.length > 60 ? r.body.slice(0, 60) + '…' : r.body
          dispatchRef.current.logDispatch(projectId, {
            id: `bus-${r.id}`, at: new Date().toISOString(),
            fromRoleId, toRoleId: verdict.held.toRoleId,
            task: r.body, taskId: newTaskId, outcome: 'pending-approval',
          })
          const target = verdict.held.toLabel ?? verdict.held.toRoleId
          toast({ about: { projectId: project?.id, roleId: fromRoleId },
            text: `${from?.name ?? 'A lane'} wants to dispatch to ${target}`,
            detail: `Needs your approval — see Dispatches.${verdict.held.retires ? ` Approving it now ends ${target}'s released lane and starts a fresh one.` : ''} ${preview}`,
            kind: 'info',
          })
        }

        // A REPLY TO A LANE SUSPENDED WHILE IDLE: Operator resumes it and hands it the message as
        // its opening prompt. Not the dispatch launch path below, which would file the reply on
        // the board as work.
        if (verdict.wake) {
          const { terminalId: asleepId, text } = verdict.wake
          const asleep = dispatchRef.current.terminals.find((t) => t.id === asleepId)
          // On the record like a sentinel reply, so a resume that fails can say the reply was lost:
          // the sender was told not to send it again (review M3).
          dispatchRef.current.logDispatch(projectId, {
            id: `bus-${r.id}`, at: new Date().toISOString(),
            fromRoleId, toRoleId: verdict.target?.roleId, task: r.body, outcome: 'sent', replyId: `bus-${r.id}`,
          })
          if (asleep) {
            void wakeLaneRef.current(asleep, text).then((tab) => {
              if (!tab || tab === 'timed-out') reportUndeliveredRef.current(asleepId, text, tab ? 'waited' : 'resume', asleep)
            })
          }
          else reportUndeliveredRef.current(asleepId, text, 'resume')
          toast({ about: { projectId: project?.id }, text: `Resuming ${r.lane} with a reply`, kind: 'info' })
        } else if (verdict.outcome === 'launching') {
          // LAUNCHING IS OPERATOR'S OWN JOB, and it runs the SAME path the sentinel does rather
          // than a second near-identical one — `deliverDispatchRef` is that path, and reusing it is
          // what keeps "dispatched over the bus" and "dispatched by sentinel" the same event.
          deliverDispatchRef.current({
            id: `bus-${r.id}`, roleToken: r.lane, task: r.body, taskId: newTaskId,
            terminalId: r.terminalId, projectId,
          })
        } else if (verdict.outcome === 'send') {
          // The task and its board entry are Operator's to create even though the lane carries
          // the message: the board is how a human sees what was asked of whom, and it must not
          // depend on the sender remembering to say so afterwards.
          //
          // TAKEN FROM THE VERDICT, not re-derived. This used to match `verdict.to` back against
          // the address map to find the lane, which was a second resolution of something the
          // router had already decided — and it failed SILENTLY, producing no task at all on a
          // miss. Once delivery confirmation was added the same miss also skipped the tracking,
          // so one lookup quietly gated both. The router knows the target; it returns it now.
          const tgt = verdict.target
          // A REPLY IS NOT WORK. `reply` shares this request table with `dispatch`, and filing a
          // running task for it recorded conversation as commissioned work.
          if (tgt && r.kind !== 'reply') {
            // Only for the worktree provenance stamped on the task. The task itself no longer needs
            // this to exist, so a lane that has gone since the verdict costs a diff link at worst.
            const tab = lanes.find((l) => l.id === tgt.terminalId)
            const taskId = dispatchRef.current.addRunningTask(projectId, r.body, tgt.roleId, tgt.terminalId, {
              cwd: tab?.cwd, sourceCwd: tab?.sourceCwd,
              worktreeBranch: tab?.worktreeBranch, worktreeBase: tab?.worktreeBase,
            }, 'mcp-dispatch', fromRoleId, newTaskId)
            // THE CONFIRMATION HALF. The task is marked running here, but Operator does not carry
            // the message — the lane does — so until its `SendMessage` result comes back through
            // the tailer this row is a claim, not a fact. Tracked against the SENDER's terminal
            // as well as the address: the result carries only a tool_use id and the `to` it was
            // called with, so without the sender any lane's send there would claim this one.
            if (taskId) {
              trackSend(pendingSendsRef.current, r.terminalId, verdict.to!, { taskId, projectId, at: Date.now(), recordId: `bus-${r.id}` })
              dispatchRef.current.logDispatch(projectId, busRecord({
                id: `bus-${r.id}`, at: new Date().toISOString(), fromRoleId, toRoleId: tgt.roleId, task: r.body, taskId,
              }))
            }
          }
          // WHICH PATH EACH DISPATCH USED, logged while both exist. The sentinel keeps working
          // unchanged for a release, and without this line there would be no way to tell whether
          // anything had actually moved to the bus.
          console.info(`[dispatch] bus → ${r.lane} (request ${r.id})`)
          toast({ about: { projectId: project?.id }, text: `Routed to ${r.lane} over the session bus`, kind: 'info' })
        }
        await window.operator.answerDispatch(r.id, {
          outcome: verdict.outcome, address: verdict.to, text: verdict.text,
          taskId: verdict.taskId, reason: verdict.reason,
        })
      }
    }
    // ONE TICK AT A TIME. `tick` awaits an IPC round trip and, on a launch, a worktree create and
    // a spawn — seconds. Without this guard a second tick starts while the first is still between
    // reading the open requests and answering them, and every side effect runs twice: the hop
    // budget charged twice for one dispatch, a duplicate board row, a second `[Operator] …` note
    // in the caller's pty. `answerDispatch`'s `WHERE answered_at IS NULL` makes only the WRITE
    // idempotent, so the lane still gets one correct answer while the board and the brakes carry
    // the second pass's damage — which is the worst shape for a bug to have.
    let busy = false
    const t = window.setInterval(() => {
      if (busy) return
      busy = true
      void tick().finally(() => { busy = false })
    }, 500)
    return () => { stopped = true; clearInterval(t) }
  }, [])

  /** A dispatch-launched lane in flight, per (project, role), and what it came to: the lane that
   *  took the task and how. A retire can end without a launch, and a dispatch that joined it has to
   *  follow the task, not assume a fresh lane (review round 3, R3-4). */
  const launchingLanesRef = useRef(new Map<string, Promise<LaunchResult>>())

  // DELIVERY, split out of the subscription so an APPROVAL can run the exact same path. A
  // pending dispatch that delivered through a second, near-identical code path would be a
  // guarantee nobody could check; this way "approved" is literally "what would have happened".
  // Held in a ref (the file's idiom for a mount-once subscription reaching fresh state).
  // `fromRoleId`: who dispatched it, from the dispatch record, for an approval, retry or assign. The
  // sender's tab may be suspended or closed by then, and the task still names who to tell.
  // `taskId`: the task it delivers, when one was made for it already (a bus request, or the record of
  // a held, lost or unrouted dispatch); otherwise it is made here, before the text that carries its ref.
  const deliverDispatchRef = useRef<(a: { id: string; roleToken: string; task: string; taskId?: string; terminalId?: string; projectId: string; approving?: boolean; fromRoleId?: string }) => void>(() => {})
  deliverDispatchRef.current = ({ id, roleToken, task, taskId = crypto.randomUUID(), terminalId, projectId, approving, fromRoleId }) => {
      const { terminals: tabs, projects: projs, addProjectTask: addTask, addRunningTask: addRunning, pushToast: toast, logDispatch: log } = dispatchRef.current
      // The sending tab, unless it is stamped with ANOTHER project: terminal ids restart every run, so
      // an id alone can name a different lane than the one that asked (X5).
      const srcTab = tabs.find((t) => t.id === terminalId && (!t.projectId || t.projectId === projectId))
      // Stamped on the task (lib/lane-alerts).
      const taskFrom = fromRoleId ?? srcTab?.roleId
      const project = projs.find((p) => p.id === projectId)
      // NEVER A SILENT RETURN. This line used to be `if (!project) return` with nothing before
      // it: no log row, no toast, no trace anywhere. It is the "2/9 dispatches vanished
      // traceless" in the standing handoff — and grepping the lane jsonls, which is the right
      // instinct, finds nothing, because the drop happens in the RENDERER on the sending lane's
      // own mis-tracked tab state, before the sentinel's target is ever consulted.
      //
      // A dispatch that cannot be routed is still a thing that HAPPENED. It gets a toast so a
      // human sees it now, and a dispatch-log row so it is still there tomorrow.
      if (!project) {
        toast({ about: 'app',
          text: 'A dispatch could not be routed',
          detail: srcTab
            ? `The lane that sent it isn't attached to a project, so there is no roster to route "${roleToken}" against.`
            : `No open project matches the one it came from, and Operator has no tab for the lane that sent it${terminalId ? ` (terminal ${terminalId})` : ''}.`,
          kind: 'error',
        })
        // Logged against the project id the event CARRIED, even though nothing matched it: an
        // orphan row under a stale id is recoverable, a dropped dispatch is not.
        if (projectId) {
          log(projectId, {
            id, at: new Date().toISOString(), fromRoleId: srcTab?.roleId,
            toRoleId: undefined, task, taskId, outcome: 'unassigned',
          })
        }
        return
      }
      const roster = project.roster ?? []
      const d = { id, role: roleToken, task }
      // What the lane reads: the task behind the header with its ref.
      const typed = taskMessage({ id: taskId, text: d.task }, roster.find((r) => r.id === taskFrom)?.name)
      const route = routeDispatch(d.role, roster, withActivityRef.current(tabs), project.id, { own: project.path, others: projs.filter((x) => x.id !== project.id).map((x) => x.path) })
      const routedRole = route.kind === 'unassigned' ? undefined : route.role
      const preview = d.task.length > 60 ? d.task.slice(0, 60) + '…' : d.task
      // A bus request's id is `bus-<n>` (the launch and approval paths both carry it through), so
      // its tasks are marked as dispatched over MCP (`ProjectTask.source`).
      const source: ProjectTask['source'] = id.startsWith('bus-') ? 'mcp-dispatch' : undefined
      // On approval the record already exists — UPDATE it in place, so the log keeps one row per
      // dispatch and re-approving a delivered one has nothing left to find (that is what makes
      // "delivers once and only once" true rather than merely likely).
      const record = (outcome: DispatchRecord['outcome'], note?: string) => (approving
        ? setDispatchOutcome(project.id, id, outcome, routedRole?.id, taskId)
        : log(project.id, { id, at: new Date().toISOString(), fromRoleId: srcTab?.roleId, toRoleId: routedRole?.id, task: d.task, taskId, outcome, ...(note ? { note } : {}) }))
      // Status notes typed back into the DISPATCHER's pty so it can adapt (e.g. an unknown
      // role, or confirmation that an idle lane was launched). Naming the currently-live
      // lanes (routing logic + the ended-lane guard live in lib/dispatch) lets it reassign
      // informedly. The note carries no OPERATOR-DISPATCH token, so it isn't itself parsed.
      const feedback = (msg: string) => {
        if (!srcTab) return
        const live = liveLaneNames(tabs, roster, project.id, srcTab.id)
        const liveHint = live.length ? ` Lanes running now: ${live.join(', ')}.` : ' No other lanes are running.'
        void submitQueue.submit(srcTab.id, `[Operator] ${msg}${liveHint}`)
      }
      // A dispatch named a template lane the project doesn't have yet: add it, then fall
      // through to the launch path below. `updateProject`'s function form reads the CURRENT
      // project, so two dispatches naming different new lanes in the same tick both land.
      if (route.kind === 'create') {
        dispatchRef.current.updateProject(project.id, (cur) => ({
          roster: (cur.roster ?? []).some((r) => r.id === route.role.id)
            ? (cur.roster ?? [])
            : [...(cur.roster ?? []), laneFromTeam(route.role)],
        }))
      }
      if (route.kind === 'send') {
        const { role, tab } = route
        // Queued, not written directly: a coordinator that emits several dispatches at once
        // would otherwise land them faster than the TUI commits each paste, merging them into
        // one composer draft that never runs as separate turns (see lib/submit-queue). After
        // readiness: the lane may have been resumed or launched a moment ago and still be starting.
        void submitWhenReady(tab.id, typed)
        // track it as running on the lane (with its dir, so the diff link resolves)
        addRunning(project.id, d.task, role.id, tab.id, { cwd: tab.cwd, sourceCwd: tab.sourceCwd, worktreeBranch: tab.worktreeBranch, worktreeBase: tab.worktreeBase }, source, taskFrom, taskId)
        record('sent')
        toast({ about: { projectId: project.id, roleId: role.id }, text: `Dispatched to ${role.name}`, kind: 'info', detail: preview })
      } else if (route.kind === 'finishing') {
        // Released its worktree, still mid-turn. Not ended and not typed into. A watch sends ONE
        // message when the lane is idle (lib/retire-watch); a repeat while it is open types
        // nothing, because a note typed into the dispatcher starts its next turn, and that turn
        // dispatching again was a loop with no human in it (review M1).
        const out = finishingDelivery(finishingRef.current, {
          projectId: project.id, roleId: route.role.id, roleName: route.role.name, laneTerminalId: route.tab.id,
          unseen: route.unseen, approving: !!approving, dispatcher: srcTab?.id, now: Date.now(),
        })
        // AN APPROVAL (or Retry, or Assign) KEEPS ITS RECORD: overwriting it with `finishing`
        // took the card out of Waiting with no button left (review M3). The watch tells the
        // user with a toast when it can be approved again.
        if (!out.record) {
          toast({ about: { projectId: project.id, roleId: route.role.id }, text: `${route.role.name} is still finishing — not delivered`, kind: 'info', detail: `It stays in Waiting; Operator will tell you when it can be approved again. ${preview}` })
          return
        }
        record(out.record.outcome, out.record.note)
        if (out.feedback) {
          toast({ about: { projectId: project.id, roleId: route.role.id }, text: `${route.role.name} is finishing — not dispatched`, kind: 'info', detail: preview })
          feedback(out.feedback)
        }
      } else if (route.kind === 'queue' || route.kind === 'create' || route.kind === 'retire') {
        // Idle lane → LAUNCH it with the task as its opening brief (the user asked for
        // dispatches to start the agent, not park work in the queue). If the launch fails,
        // the task falls back to the queue so it's never lost.
        //
        // RETIRE: the live lane called `worktree_done` and is between turns. Its session is ended
        // exactly as the user's close ends it (no suspend, so nothing resumes it later), which
        // lets main's on-exit release remove the worktree; the fresh lane gets a new one.
        const { role } = route
        const key = `${project.id}:${role.id}`
        const inflight = launchingLanesRef.current.get(key)
        // A retire already joined to a launch in flight retires nothing itself: that launch is
        // the fresh lane.
        const retiring = route.kind === 'retire' && !inflight ? route.tab : undefined
        const trackOrQueue = (tab: TerminalTab | undefined) => {
          if (tab) addRunning(project.id, d.task, role.id, tab.id, { cwd: tab.cwd, sourceCwd: tab.sourceCwd, worktreeBranch: tab.worktreeBranch, worktreeBase: tab.worktreeBase }, source, taskFrom, taskId)
          else addTask(project.id, d.task, role.id, source, taskFrom, taskId)
        }
        // RECORDED BEFORE THE LAUNCH STARTS: the retire corrects this record from inside the launch,
        // and one of its branches does so before its first await.
        // A retire writes `retiring` first (review round 3, R3-6): if the renderer respawns while
        // the old lane is being ended, the record says what is true, that the task is queued.
        record(retiring ? 'retiring' : 'launched')
        if (inflight) {
          // This lane is already spawning from a moments-ago dispatch — hand the task to
          // that same session once it's live instead of fanning out a sibling. It follows what
          // that launch came to, and its record and dispatcher are told the same (R3-4).
          void inflight.then(({ tab, via }) => {
            // Typed only once the lane can take it: a second message to a lane still starting was
            // lost (memory note "Dispatch #2 lost at lane launch").
            if (tab) void submitWhenReady(tab.id, typed)
            trackOrQueue(tab)
            if (via === 'old-lane') {
              setDispatchOutcome(project.id, id, 'sent', role.id)
              feedback(`"${role.name}" took new work before Operator could end it, so NO fresh lane was started. Your task was sent into that lane.`)
            } else if (via === 'not-retired') {
              setDispatchOutcome(project.id, id, 'not-retired', role.id)
              feedback(`Operator could not end "${role.name}", so NO fresh lane was started. Your task is queued for ${role.name} on the Team tab; do not dispatch it again.`)
            } else if (via === 'failed') {
              setDispatchOutcome(project.id, id, 'queued', role.id)
              feedback(`"${role.name}" could not be launched. Your task is queued for ${role.name} on the Team tab.`)
            }
          })
        } else {
          // Marked before anything awaits, so routing sees it as gone from this moment on.
          if (retiring) {
            retiringRef.current.add(retiring.id)
            clearWatch(finishingRef.current, project.id, role.id, retiring.id)
          }
          // The retire's task, queued before anything else so it survives a failed close, a failed
          // launch and a renderer respawn (review round 2, R2-6): it stays queued for the role
          // (Team lists it on the lane) until a lane takes it.
          let queuedId: string | undefined
          const launch = (async (): Promise<LaunchResult> => {
            try {
              if (retiring) {
                queuedId = addTask(project.id, d.task, role.id, source, taskFrom, taskId)
                const session = sessionsRef.current.find((s) => s.terminalId === retiring.id)
                // Never launch a second lane beside one that is still running: without its session
                // there is nothing to close, and the task stays queued.
                if (!session) {
                  retiringRef.current.delete(retiring.id)
                  setDispatchOutcome(project.id, id, 'not-retired', role.id)
                  feedback(`Operator could not find the session of "${role.name}", so it was not ended and NO fresh lane was started. Your task is queued for ${role.name} on the Team tab; do not dispatch it again.`)
                  return { via: 'not-retired' }
                }
                // CLOSED FIRST, LAUNCHED ONLY AFTER (review round 2, R2-4). The close finishes the
                // lane's tasks while its directory still exists,
                // re-reads the release, and only then ends the pty, so main's release rule decides
                // the directory (M2). If the lane took work meanwhile, or its state cannot be read,
                // it is left running and NOTHING is launched: two live lanes on one role, with the
                // coordinator told the old one ended, was the defect.
                let closed: CloseOutcome
                try {
                  closed = await handleCloseSessionRef.current(session, undefined, { auto: true })
                } catch (e) {
                  console.warn('[dispatch] retire close failed', e)
                  closed = 'unconfirmed'
                } finally {
                  retiringRef.current.delete(retiring.id)
                }
                // A release is also settled when the pty EXITS, so a lane the user closed or that
                // crashed during the close reads as `took-work`. It is gone: launch (R3-3).
                const oldTab = terminalsRef.current.find((t) => t.id === retiring.id)
                const oldSession = sessionsRef.current.find((s) => s.terminalId === retiring.id)
                const alive = !!oldTab && !oldTab.ended && oldSession?.status !== 'ended'
                const next = afterRetireClose(closed, alive)
                if (next === 'send-to-old-lane') {
                  // It is a working lane again, so the task goes where a dispatch to it would go now.
                  void submitQueue.submit(retiring.id, typed)
                  if (queuedId) markTasksRunning(project.id, [queuedId], retiring.id, laneOf(retiring))
                  setDispatchOutcome(project.id, id, 'sent', role.id)
                  toast({ about: { projectId: project.id, roleId: role.id }, text: `${role.name} took new work — not retired`, kind: 'info', detail: `No fresh lane was started; the task was sent into that lane. ${preview}` })
                  feedback(`"${role.name}" took new work before Operator could end it, so it was NOT retired and NO fresh lane was started. Your task was sent into that lane instead.`)
                  return { tab: oldTab, via: 'old-lane' }
                }
                if (next === 'leave-queued') {
                  setDispatchOutcome(project.id, id, 'not-retired', role.id)
                  toast({ about: { projectId: project.id, roleId: role.id }, text: `Could not confirm ${role.name}'s state — not retired`, kind: 'error', detail: `No fresh lane was started; the task is queued for ${role.name}. ${preview}` })
                  feedback(`Operator could not confirm the state of "${role.name}", so it was left running and NO fresh lane was started. Your task is queued for ${role.name} on the Team tab; do not dispatch it again.`)
                  return { via: 'not-retired' }
                }
                const tab = await launchRoleRef.current?.(project, role, typed, false, { focus: false, replacing: retiring.id })
                if (tab && queuedId) markTasksRunning(project.id, [queuedId], tab.id, laneOf(tab))
                // The record said `retiring` while the old lane was ended. Now it launched, or the
                // launch failed and the task stays queued with no lane running.
                setDispatchOutcome(project.id, id, tab ? 'launched' : 'queued', role.id)
                return tab ? { tab, via: 'launch' } : { via: 'failed' }
              }
              const tab = await launchRoleRef.current?.(project, role, typed, false, { focus: false })
              trackOrQueue(tab)
              if (!tab) setDispatchOutcome(project.id, id, 'queued', role.id)
              return tab ? { tab, via: 'launch' } : { via: 'failed' }
            } catch (e) {
              // THE TASK SURVIVES A FAILED LAUNCH, and so do the dispatches that joined it: they
              // resolve to no tab and queue their own task (review L1).
              console.warn('[dispatch] launch failed', e)
              toast({ about: { projectId: project.id, roleId: role.id }, text: `Could not launch ${role.name}`, kind: 'error', detail: `The task was queued instead. ${String(e)}` })
              if (!queuedId) trackOrQueue(undefined)
              setDispatchOutcome(project.id, id, 'queued', role.id)
              return { via: 'failed' }
            }
          })()
          launchingLanesRef.current.set(key, launch)
          void launch.finally(() => launchingLanesRef.current.delete(key))
        }
        const resuming = route.kind === 'queue' && !!route.suspended
        toast({ about: { projectId: project.id, roleId: role.id },
          text: retiring ? (approving ? `Approved — ending ${role.name}'s released lane and relaunching it` : `Relaunching ${role.name}`) : resuming ? `Resuming ${role.name}` : `Launching ${role.name}`,
          kind: 'info', detail: preview,
        })
        feedback(route.kind === 'create'
          ? `This project had no "${role.name}" lane, so Operator CREATED one from its template and is launching it now with your task as its opening brief.`
          : resuming
            ? `The "${role.name}" lane was suspended while idle. Operator is RESUMING it now (same conversation, same worktree) with your task as its next message.`
          : route.kind === 'retire'
            ? `The "${role.name}" lane had released its worktree and was idle. Operator is ENDING that session (its tasks are finished first) and will then LAUNCH a fresh one, in a new worktree, with your task as its opening brief. If it takes new work before it ends, Operator tells you and launches nothing.`
            : `The "${role.name}" lane wasn't running — Operator is LAUNCHING it now with your task as its opening brief.`)
      } else {
        // A DISPATCH TO A LANE THAT DOES NOT EXIST IS A DELIVERY FAILURE, NOT WORK.
        //
        // This used to call `addTask` as well, which minted a durable `ProjectTask`
        // indistinguishable from something a human queued — and once such a row exists it can be
        // assigned and started. That is not hypothetical: eight rows from 2026-07-21/22 were lane
        // STATUS REPORTS ("code done: …") filed this way, and months later they were assigned to
        // the coordinator and dispatched back into its session as if they were work. Six of the
        // eight described work that was already finished.
        //
        // So nothing is created. The failed dispatch surfaces where dispatches needing a human
        // already live — the Comms log on the Team tab, with route and dismiss — carrying its own
        // reason.
        record('unassigned')
        toast({ about: { projectId: project.id }, text: `No "${d.role}" lane — waiting for you`, kind: 'info', detail: preview })
        feedback(`No lane named "${d.role}" exists in this project, so your task was NOT queued — it is in the Comms log on the project's Team tab for the user to route or dismiss. Name one of the project's actual lanes, or ask the user.`)
      }
  }

  useEffect(() => {
    const SEEN_KEY = 'operator.dispatch.seen'
    const unsub = window.operator.onOrchestratorDispatch?.((d) => {
      let seen: string[] = []
      try { seen = JSON.parse(localStorage.getItem(SEEN_KEY) || '[]') } catch { /* */ }
      if (seen.includes(d.id)) return // already handled (dedupe across transcript re-reads)
      try { localStorage.setItem(SEEN_KEY, JSON.stringify([...seen, d.id].slice(-500))) } catch { /* */ }

      const { terminals: tabs, projects: projs, pushToast: toast, logDispatch: log } = dispatchRef.current
      const srcTab = tabs.find((t) => t.id === d.terminalId)
      const project = srcTab?.projectId ? projs.find((p) => p.id === srcTab.projectId) : undefined
      // The same traceless drop, on the subscription side. `orphanTabs` documents the shape: a
      // live tab missing `projectId` is invisible to routing, and six el-encanto lanes sat in
      // that state with "the only signal was the user noticing they had gone quiet".
      if (!project) {
        toast({ about: 'app',
          text: 'A dispatch could not be routed',
          detail: srcTab
            ? `"${srcTab.roleId ?? 'A lane'}" isn't attached to a project, so its dispatch has no roster to route against.`
            : `Operator has no tab for the lane that sent it (terminal ${d.terminalId}), so it cannot tell which project it belongs to.`,
          kind: 'error',
        })
        if (srcTab?.projectId) {
          log(srcTab.projectId, {
            id: d.id, at: new Date().toISOString(), fromRoleId: srcTab.roleId,
            toRoleId: undefined, task: d.task, outcome: 'unassigned',
          })
        }
        return
      }

      // AUTHORITY GATE. Only the coordinator commissions work unsupervised. Any other lane's
      // dispatch is recorded `pending-approval` and NOT delivered — lanes still talk, they just
      // can't silently put work into another lane's pty. Nothing expires into delivery: with no
      // approval it stays pending forever, which is the whole point of a guardrail.
      //
      // EVERY route is held, including `unassigned`. Filing a task into the backlog is still
      // commissioning work — "Start all" would run it — so the hold is on the decision to add
      // work to the project, not merely on writing into a pty.
      if (dispatchNeedsApproval(srcTab?.roleId)) {
        const roster = project.roster ?? []
        // Resolved only to NAME the target for the UI; no side effect runs here.
        const route = routeDispatch(d.role, roster, withActivityRef.current(tabs), project.id, { own: project.path, others: projs.filter((x) => x.id !== project.id).map((x) => x.path) })
        const toRole = route.kind === 'unassigned' ? undefined : route.role
        const from = roster.find((r) => r.id === srcTab?.roleId)
        const preview = d.task.length > 60 ? d.task.slice(0, 60) + '…' : d.task
        log(project.id, { id: d.id, at: new Date().toISOString(), fromRoleId: srcTab?.roleId, toRoleId: toRole?.id, task: d.task, taskId: crypto.randomUUID(), outcome: 'pending-approval' })
        // Tell the dispatcher, so it doesn't sit waiting on work that was never sent.
        if (srcTab) {
          void submitQueue.submit(srcTab.id, `[Operator] Held for approval: only the coordinator dispatches work directly. Your task for "${toRole?.name ?? d.role}" is in this project's dispatch log awaiting the user's approval — it has NOT been delivered. Recommend it in your report rather than dispatching it.`)
        }
        toast({ about: { terminalId: srcTab?.id, projectId: project?.id, roleId: srcTab?.roleId },
          text: `${from?.name ?? 'A lane'} wants to dispatch to ${toRole?.name ?? d.role}`,
          detail: `Needs your approval — see Dispatches.${route.kind === 'retire' ? ` Approving it now ends ${route.role.name}'s released lane and starts a fresh one.` : ''} ${preview}`,
          kind: 'info',
        })
        return
      }

      deliverDispatchRef.current({ id: d.id, roleToken: d.role, task: d.task, terminalId: d.terminalId, projectId: project.id })
    })
    return () => { unsub?.() }
  }, [])

  /** Approve a held dispatch: deliver it exactly as a coordinator's would have been. A no-op
   *  unless the record is still `pending-approval`, so a double-click (or a second approval from
   *  another surface) cannot deliver twice. */
  const approveDispatch = useCallback((projectId: string, id: string) => {
    const project = projectsRef.current.find((p) => p.id === projectId)
    const rec = findDispatch(project?.dispatches, id)
    if (!rec || rec.outcome !== 'pending-approval') return
    // Re-routed against the CURRENT lanes, not the ones alive when it was held — the target may
    // have started or died since, and the approval means "do this now".
    const srcTab = terminalsRef.current.find((t) => t.roleId === rec.fromRoleId && t.projectId === projectId && !t.ended)
    deliverDispatchRef.current({
      id, roleToken: rec.toRoleId ?? '', task: rec.task, taskId: rec.taskId,
      terminalId: srcTab?.id, projectId, approving: true, fromRoleId: rec.fromRoleId,
    })
  }, [])

  /** Decline it. Terminal: `rejected` never delivers, and nothing reads it as pending again.
   *
   *  Also the DISMISS verb for an `unassigned` failure and for an `undelivered` one. Neither mints
   *  a queued task, so the Comms log row is the only representation of that work and it needs a
   *  way to be closed — removing a row must never strand the need behind it. Same outcome, same
   *  finality. Which outcomes qualify is `canDismissDispatch`; this used to be an inline pair of
   *  `!==` comparisons that `undelivered` was simply missing from, so a dismiss drawn for it
   *  would have done nothing, silently. */
  const rejectDispatch = useCallback((projectId: string, id: string) => {
    const project = projectsRef.current.find((p) => p.id === projectId)
    const rec = findDispatch(project?.dispatches, id)
    if (!rec || !canDismissDispatch(rec.outcome)) return
    setDispatchOutcome(projectId, id, 'rejected')
  }, [])

  /** THE RECOVERY PATH for a dispatch that was SENT and never arrived.
   *
   *  `undelivered` is detected by the closed loop and, until now, offered no way forward: the card
   *  had `Open lane →` and `Dismiss`, one of which was broken and the other of which abandons the
   *  work. Nine of these accumulated over two days. Detection without recovery is why.
   *
   *  IT RE-DELIVERS THE WHOLE MESSAGE, rather than submitting whatever is in the lane's composer.
   *  Both were on the table and the composer-CR is cheaper, but it is only correct if the composer
   *  still holds exactly what was pasted there — and these cards are hours to days old. A bare CR
   *  against a composer someone has since typed into submits text nobody chose to send; against a
   *  cleared one it is a silent no-op. Re-delivery depends on nothing that may have changed.
   *
   *  It also goes through `deliverDispatch`, the SAME machinery approval and routing use, which is
   *  what makes a failed retry visible: that path arms the delivery confirmation, so a retry that
   *  does not arrive lands back on `undelivered` instead of quietly flipping the card to
   *  delivered. A second send path would have had to re-implement that, and would drift.
   *
   *  THE COST, STATED: if the original paste is still sitting in the composer, the new one appends
   *  to it and the lane reads the task twice, concatenated. That is ugly and it is not
   *  destructive — the lane still gets the task and acts once. There is no composer-clear
   *  primitive in the app today (the rescue is a CR, which submits rather than clears); adding one
   *  would remove the duplication and is the obvious follow-up.
   *
   *  SEVERAL CARDS, ONE LANE: they queue. `submitQueue` is an ordered FIFO per terminal, so
   *  retries are delivered in the order they were clicked rather than racing each other. No
   *  refusal to retry more than one — the queue already answers it. */
  const retryDispatch = useCallback((projectId: string, id: string) => {
    const project = projectsRef.current.find((p) => p.id === projectId)
    const found = findDispatch(project?.dispatches, id)
    if (!found || found.outcome !== 'undelivered') return
    const rec = withWholeText(found, project?.tasks)
    if (!rec) {
      pushToast({ about: { projectId, roleId: found.toRoleId }, kind: 'error', text: 'This dispatch cannot be sent again', detail: 'Its task was removed, and its text with\u00a0it.' })
      return
    }
    // From here Operator types it, so its record is found by its text like any other.
    if (rec !== found) setProjects((prev) => prev.map((p) => (p.id === projectId ? { ...p, dispatches: p.dispatches?.map((d) => (d.id === id ? rec : d)) } : p)))
    // Re-routed against the CURRENT lanes, exactly as an approval is: the target may have started
    // or died since it was sent, and the retry means "do this now".
    const srcTab = terminalsRef.current.find((t) => t.roleId === rec.fromRoleId && t.projectId === projectId && !t.ended)
    // CLEAR FIRST, when the target is live. The stale paste is very likely still sitting in that
    // composer — that is what `sent · never started` MEANS — and re-delivering onto it would make
    // the lane read the task twice, concatenated. Queued on the same per-terminal chain as the
    // delivery that follows, so it cannot overtake it. Bounded by the lines WE pasted; anything a
    // human typed beyond that survives, deliberately. Skipped by the queue while the lane has a
    // draft (`clearComposer`), and the delivery then waits for it: the walk would delete their text.
    const targetTab = terminalsRef.current.find((t) => t.roleId === rec.toRoleId && t.projectId === projectId && !t.ended)
    // Not for one that was sent over the bus: Operator never pasted it.
    if (targetTab && !found.overBus) void submitQueue.clearComposer(targetTab.id, composerLines(rec.task))
    deliverDispatchRef.current({
      id, roleToken: rec.toRoleId ?? '', task: rec.task, taskId: rec.taskId,
      terminalId: srcTab?.id, projectId, approving: true, fromRoleId: rec.fromRoleId,
    })
  }, [])

  /** THE RECOVERY PATH for a dispatch that named no lane: route it to a real one now.
   *
   *  The backlog row it used to create was a rescue path — you could assign and send it — so
   *  removing the row had to keep that. It re-enters the SAME delivery machinery an approval
   *  uses (`deliverDispatch` with a valid role token), so live lanes, idle lanes and
   *  create-from-template all behave exactly as they do for any other dispatch; there is no
   *  second send path to drift. */
  const assignDispatch = useCallback((projectId: string, id: string, roleId: string) => {
    const project = projectsRef.current.find((p) => p.id === projectId)
    const rec = findDispatch(project?.dispatches, id)
    if (!rec || rec.outcome !== 'unassigned') return
    const srcTab = terminalsRef.current.find((t) => t.roleId === rec.fromRoleId && t.projectId === projectId && !t.ended)
    deliverDispatchRef.current({
      id, roleToken: roleId, task: rec.task, taskId: rec.taskId,
      terminalId: srcTab?.id, projectId, approving: true, fromRoleId: rec.fromRoleId,
    })
  }, [])

  // A recent-project click: open its workspace if we already know it as a Project (so you can
  // launch/manage its agents even with nothing live), else fall back to starting fresh there.
  const openProjectOrFolder = useCallback((path: string) => {
    const proj = projectsRef.current.find((p) => p.path === path)
    if (proj) handleOpenProject(proj.id)
    else handleNewSessionInFolder(path)
  }, [handleOpenProject, handleNewSessionInFolder])

  // One-time, non-destructive backfill: derive Projects from existing saved sessions +
  // recent-project paths (mapping each unique source path through resolveProject → canonical
  // repo root), and stamp projectId onto those sessions. Only runs when projects.json is empty.
  const migrateProjects = useCallback(async (saved: SavedSession[]): Promise<{ projects: Project[]; sessions: SavedSession[] }> => {
    const paths = new Set<string>()
    for (const s of saved) paths.add(s.sourceCwd ?? s.cwd)
    try {
      const raw = localStorage.getItem('operator.recentProjects')
      const recents: Array<{ path?: string }> = raw ? JSON.parse(raw) : []
      for (const r of recents) if (r?.path) paths.add(r.path)
    } catch { /* ignore */ }

    const byPath = new Map<string, { id: string; path: string; name: string }>()
    for (const p of paths) {
      try { byPath.set(p, await resolveProject(p)) } catch { /* skip unresolvable */ }
    }

    const sessions = saved.map((s) => {
      const res = byPath.get(s.sourceCwd ?? s.cwd)
      return res ? { ...s, projectId: res.id } : s
    })

    const now = new Date().toISOString()
    const projById = new Map<string, Project>()
    for (const res of byPath.values()) {
      if (!projById.has(res.id)) {
        projById.set(res.id, { id: res.id, path: res.path, name: res.name, createdAt: now, lastActiveAt: '' })
      }
    }
    // Seed lastActiveAt from the newest contributing session.
    for (const s of sessions) {
      if (!s.projectId) continue
      const proj = projById.get(s.projectId)
      if (proj && s.lastActiveAt > proj.lastActiveAt) proj.lastActiveAt = s.lastActiveAt
    }
    for (const proj of projById.values()) {
      if (!proj.lastActiveAt) proj.lastActiveAt = now
      proj.createdAt = proj.lastActiveAt // best-effort; no earlier signal survives
    }
    return { projects: [...projById.values()], sessions }
  }, [])

  // The seeded-lane prune's one-shot flag. Read once into a ref: the hydrate effect below is the
  // only reader, and it must decide from the value as it was at mount.
  const pruneDoneRef = useRef<boolean>(seededLanePruneDone())
  const markPruneDone = useCallback(() => {
    pruneDoneRef.current = true
    markSeededLanePruneDone()
  }, [])

  // Block file-writes until the durable store has been read, so we never clobber
  // it with the (possibly staler) localStorage seed on launch.
  const [savedHydrated, setSavedHydrated] = useState(false)
  useEffect(() => {
    const sp = window.operator.loadSessions?.()
    if (!sp) { setSavedHydrated(true); return } // no file store (e.g. Electron) — localStorage only
    const pp = window.operator.loadProjects?.() ?? Promise.resolve([])
    Promise.all([sp, pp]).then(async ([sList, pList]) => {
      const hasSaved = Array.isArray(sList) && sList.length > 0
      const saved = (hasSaved ? sList : savedSessions) as SavedSession[]
      // Saved sessions launched on the legacy coordinator lane follow the rename too,
      // so they still resolve against the migrated roster.
      let nextSaved: SavedSession[] = saved.some((s) => s.roleId === 'orchestrator')
        ? saved.map((s) => (s.roleId === 'orchestrator' ? { ...s, roleId: 'operator' } : s))
        : saved
      // …and the effort ladder: a row saying `normal` names a level Claude Code never had, so it
      // becomes `medium` (lib/effort). Returns the same array when there is nothing to migrate.
      nextSaved = migrateSavedEfforts(nextSaved).sessions
      if (Array.isArray(pList) && pList.length) {
        // projects.json exists → no path backfill, but rosters saved before the
        // Orchestrator→Operator rename still migrate (persisted by the effect below).
        const renamed = (pList as Project[]).map(migrateLegacyCoordinator)
        // …and then the SEEDED-FIELD migration: clear every roster field that exactly equals its
        // built-in preset, so it reads as inherited and a global default can reach it. Content-
        // sniffing and idempotent — `clearSeededRoleFields` returns the same object when there is
        // nothing to do, so the second run finds nothing and the third is free.
        //
        // Clearing a field that equals the preset is a NO-OP today: the cascade falls straight
        // through to the same preset value. It only becomes meaningful once a global default is set,
        // which is what makes it safe to run unattended on hydrate.
        // …then the same treatment for a COORDINATOR's `useWorktree` pin, which is not a seeded
        // value that merely looks pinned but a stored value that is now contradicted: the
        // coordinator runs in the repo whatever it says (`resolveAgentConfig`), so leaving it
        // would keep `projects.json` claiming otherwise. Five projects carry it. Composed as its
        // own pass rather than folded into `clearSeededRoleFields` because the test is different —
        // that one clears what EQUALS the preset, this clears any value at all on a role that is
        // no longer offered the choice.
        // …the effort-ladder migration runs FIRST of the three, so `clearSeededRoleFields` compares a
        // migrated `medium` against the migrated preset rather than a stale `normal` against it —
        // otherwise every operator/design lane keeps a pin that is now identical to its preset.
        // …and a lane still carrying a superseded STOCK charter takes today's wording
        // (`migrateStockCharters`); a customised charter is never touched.
        const reconciled = renamed.map(migrateProjectEfforts).map(clearSeededRoleFields).map(clearCoordinatorWorktree).map(migrateStockCharters)
        const rewrites = reconciled.filter((p, i) => p !== renamed[i]).length
        // …and then, ONCE per install, the seeded-lane PRUNE: projects created before seeding was
        // removed still carry six lanes nobody asked for, so drop the ones that were never used and
        // never edited (lib/prune-seeded-lanes decides; it errs toward keeping).
        //
        // The flag is what makes this one-time, and it is not an optimisation: the predicate can't
        // tell a leftover seeded lane from one the user just added back and hasn't launched yet, so
        // without it every "+ Add agent" would be undone at the next launch. It is set even when
        // nothing was pruned — the scan happened, the answer was none.
        const prune = pruneDoneRef.current ? null : pruneSeededIdleLanes(reconciled, nextSaved)
        // A scan that found nothing is finished the moment it ran, whatever else this branch
        // writes — and it has to be recorded here, not only alongside a successful prune, or a
        // store with nothing to drop would re-scan on every launch and eventually catch a lane
        // the user added back in the meantime.
        if (prune && !prune.lanes) markPruneDone()
        if (rewrites || prune?.lanes) {
          // No backup, no write. A failed copy means we keep the pinned values rather than rewrite
          // rosters with no way back — the same rule chatstore's purge follows.
          try {
            const stamp = new Date().toISOString().replace(/[:.]/g, '-')
            await window.operator.backupProjects?.(stamp)
            setProjects(prune?.lanes ? prune.projects : reconciled)
            if (prune?.lanes) {
              markPruneDone()
              // Removing lanes off-screen during launch is the kind of change you notice a day
              // later, so it announces itself and stays until dismissed (an `action` toast does).
              // Undo restores the pre-prune rosters and leaves the flag SET — undo means "keep
              // them", so the next launch must not prune them again.
              pushToast({ about: 'app',
                text: `Tidied ${prune.lanes} unused lane${prune.lanes === 1 ? '' : 's'} from ${prune.touched} project${prune.touched === 1 ? '' : 's'}`,
                // The detail line is ONE line with an ellipsis (Toast.tsx) and the Undo button eats
                // into it: ~40 characters land, so this says why and lets the button say the rest.
                detail: 'Never launched, never edited.',
                action: { label: 'Undo', run: () => setProjects(reconciled) },
              })
            }
          } catch (e) {
            console.warn('roster reconcile skipped — projects.json backup failed:', e)
            setProjects(renamed)
          }
        } else {
          setProjects(renamed)
          if (prune) markPruneDone()
        }
      } else {
        try {
          const migrated = await migrateProjects(saved)
          if (migrated.projects.length) {
            setProjects(migrated.projects)
            window.operator.saveProjects?.(migrated.projects)
            try { localStorage.setItem('operator.projects', JSON.stringify(migrated.projects)) } catch { /* quota */ }
            nextSaved = migrated.sessions // projectId backfilled in-memory too
          }
        } catch { /* a migration failure must never block hydration */ }
      }
      if (hasSaved || nextSaved !== saved) setSavedSessions(nextSaved)
      setSavedHydrated(true)
    }).catch(() => setSavedHydrated(true))
  }, [])

  /** THE ONE-ALTITUDE MIGRATION, once per install.
   *
   *  Model, effort and worktree used to be settable at three altitudes — the lane's pin, a global
   *  per-role layer in `~/.operator/role-defaults.json`, and (for effort and permission mode) the
   *  project's own defaults. The global tier and its editor are gone; a lane now shows what it
   *  will use and lets you pin it, and that is the whole model.
   *
   *  Deleting a tier is only safe if nothing resolved THROUGH it changes answer, so this reads the
   *  old file one last time and writes its verdict down as per-lane pins wherever the two cascades
   *  would disagree (`migrateGlobalsToLanePins` resolves each lane both ways and compares, rather
   *  than pattern-matching what it thinks the tier was doing). The file is left on disk: nothing
   *  reads it again, and it is the record of what was there.
   *
   *  Gated on `savedHydrated`, which is not incidental — the projects hydrate applies
   *  `clearSeededRoleFields` first, and that changes the answer. A lane whose seeded `model`
   *  equals its preset resolves through the GLOBAL once that redundant pin is cleared, which is
   *  exactly today's post-hydrate behaviour and therefore what has to be preserved. Running this
   *  against the pre-hydrate rosters would faithfully migrate a state the user never launched in. */
  const oneAltitudeDoneRef = useRef(oneAltitudeMigrationDone())
  /** Set when pins are computed and not yet durable. The persist effect stamps and clears it —
   *  see the ORDERING note below. */
  // THE APP'S TEAM (lib/team). Subscribed here so an edit on the Team page re-renders everything
  // that reads `rolePresets()` below this component. First paint uses the copy in localStorage;
  // the file in ~/.operator is the durable one and replaces it when it arrives.
  useSyncExternalStore(subscribeTeam, getTeam)
  useEffect(() => {
    void window.operator.loadTeam?.()?.then((raw) => {
      if (raw && Object.keys(raw).length) setTeam(coerceTeam(raw), { persist: false })
      // A team made before the file existed lives only in localStorage: write it down.
      else if (getTeam().custom.length || Object.keys(getTeam().roles).length) window.operator.saveTeam?.(getTeam())
    }).catch(() => { /* the localStorage copy stays in use */ })
  }, [])
  const oneAltitudePendingRef = useRef(false)
  useEffect(() => {
    if (!savedHydrated || oneAltitudeDoneRef.current) return
    oneAltitudeDoneRef.current = true // in-memory too: the effect must not re-enter before the write lands
    const p = window.operator.loadRoleDefaults?.()
    if (!p) { markOneAltitudeMigrationDone(); return }
    void p.then((raw) => {
      const globals = (raw ?? {}) as LegacyGlobalDefaults
      // Counts for the TOAST only, and deliberately advisory: the authoritative migration is the
      // functional update below, which runs against whatever `prev` actually is.
      const preview = migrateGlobalsToLanePins(projectsRef.current, globals)
      // Nothing to write down → nothing can be lost, so the stamp is safe here and only here.
      if (!preview.pins) { markOneAltitudeMigrationDone(); return }
      oneAltitudePendingRef.current = true
      // FUNCTIONAL, not `setProjects(next)`. `projectsRef.current` is assigned in the render body,
      // so it lags any update scheduled in the current commit but not yet rendered — and the
      // stale-task reconciliation fires on the same `savedHydrated` flag. If `loadRoleDefaults()`
      // resolved first, a plain value would overwrite that reconciliation wholesale, taking any
      // `logDispatch` record written in the window with it. Reading `prev` cannot go stale.
      // Re-running the migration on `prev` is free: it is pure, idempotent, and returns its input
      // by reference when there is nothing to do.
      setProjects((prev) => migrateGlobalsToLanePins(prev, globals).projects)
      // No Undo, deliberately: by construction this changed no lane's effective config, so there
      // is nothing to undo. It is worth SAYING because the settings moved house — the place to
      // change them is now the lane itself.
      pushToast({ about: 'app',
        text: `${preview.pins} agent setting${preview.pins === 1 ? '' : 's'} moved onto ${preview.lanes} lane${preview.lanes === 1 ? '' : 's'}`,
        kind: 'info',
        // Names exactly the fields this can write. It briefly named a fourth, `permissionMode`,
        // which was 37 of the real store's 56 pins — that field now reads the project in both
        // cascades (see resolveAgentConfig), so the migration writes none of it and the toast is
        // true again. Permission mode is deliberately NOT "set on the agent": it stayed on the
        // project, which is the only thing that ever set it.
        detail: 'Model, effort and worktree are set on the agent now — your Agents defaults were written onto each lane, so nothing changed.',
      })
      // The stamp is NOT written here. See the persist effect.
    }).catch(() => {
      // Deliberately UNSTAMPED. A read that failed migrated nothing, so the next launch must try
      // again — stamping here would mean the file is never read and every lane silently falls to
      // preset/fallback, which is the exact flip this migration exists to prevent.
    })
  }, [savedHydrated, pushToast])

  // Scope is durable — relaunch lands you back inside your last project, at Project Home.
  useEffect(() => {
    try {
      if (activeProjectId) localStorage.setItem('operator.activeProjectId', activeProjectId)
      else localStorage.removeItem('operator.activeProjectId')
    } catch { /* quota */ }
  }, [activeProjectId])

  // …falling back to the gallery when the restored project is gone from the store. Gated on
  // hydration: projects.json arrives async, so checking any earlier would drop a valid scope
  // during the window where `projects` is still the (possibly empty) localStorage seed.
  useEffect(() => {
    if (!savedHydrated || !activeProjectId) return
    if (!projects.some((p) => p.id === activeProjectId)) setActiveProjectId(null)
  }, [savedHydrated, activeProjectId, projects])

  // The invariant behind spec §4 rule 1, as a backstop: whatever session is focused, the
  // scope contains it. Every user-facing path sets both itself; this catches the ones that
  // don't go through a handler at all — notably the pty re-attach after a webview reload,
  // which restores a focused terminal that may not belong to the restored scope.
  useEffect(() => {
    if (!activeTerminalId) return
    const tab = terminals.find((t) => t.id === activeTerminalId)
    if (!tab?.projectId || tab.projectId === activeProjectId) return
    // ONLY adopt a scope the store actually holds. Without this, a tab stamped with a
    // forgotten project id ping-pongs with the validation effect above — that one clears the
    // scope because it isn't in `projects`, this one restores it from the tab, forever.
    // Anchoring both effects to the same source of truth is what breaks the cycle.
    if (!projects.some((p) => p.id === tab.projectId)) return
    setActiveProjectId(tab.projectId)
  }, [activeTerminalId, terminals, activeProjectId, projects])

  // Spec §4 rule 9: a session launched before projects existed carries no projectId, so it
  // belongs to no scope and a project-first sidebar could never show it. Resolve each unknown
  // cwd to its canonical project once, register it, and stamp the tab — after which it lands
  // in that project like any other. Anything unresolvable (folder gone) stays reachable from
  // the gallery's activity view only.
  const resolvingCwdsRef = useRef(new Set<string>())
  useEffect(() => {
    for (const t of terminals) {
      if (t.projectId) continue
      const cwd = t.sourceCwd ?? t.cwd
      if (!cwd || resolvingCwdsRef.current.has(cwd)) continue
      resolvingCwdsRef.current.add(cwd)
      void resolveProject(cwd)
        .then((proj) => {
          // Don't re-adopt a project the user forgot in THIS run: its sessions keep running
          // with no scope (reachable from the gallery's activity view), which is what
          // "forget" means. Opening the folder again still registers it explicitly.
          if (forgottenProjectsRef.current.has(proj.id)) return
          upsertProject(proj)
          setTerminals((prev) => prev.map((x) => ((x.sourceCwd ?? x.cwd) === cwd && !x.projectId ? { ...x, projectId: proj.id } : x)))
        })
        .catch(() => { /* unresolvable — leave it unscoped */ })
    }
  }, [terminals, upsertProject])

  // Re-attach the sidebar to ptys that survived a renderer/webview reload. The Rust
  // backend (and its running ptys) outlive a reload, but React state resets, so the
  // sidebar would otherwise go blank. Once the durable store is hydrated, intersect
  // the live pty list with the saved metadata (matched by the still-valid terminalId
  // from this same backend run) and rebuild the tabs. A full app restart has no live
  // ptys → terminal_list is empty → nothing re-attaches (the restorable-sessions
  // splash handles cold starts instead).
  const reattachedRef = useRef(false)
  // Set once the re-attach has resolved (either way) — the task reconciliation below must
  // not run until the live pty set is actually known.
  const [reattachDone, setReattachDone] = useState(false)
  useEffect(() => {
    if (!savedHydrated || reattachedRef.current) return
    reattachedRef.current = true
    const p = window.operator.terminalList?.()
    if (!p) { setReattachDone(true); return }
    p.then((all) => {
      // Exclude scratch shells (`sh` ids from ShellModal) — those belong to the
      // toolbar modal, not the sidebar. Claude sessions use `t` ids.
      const live = (Array.isArray(all) ? all : []).filter((t) => !t.id.startsWith('sh'))
      if (live.length === 0) return // nothing survived; `finally` still settles reattachDone
      // The spawn times died with the old renderer; main kept them (review N6). Without them a
      // lane resumed a moment before the reload reads as quiet since its last transcript record.
      for (const [id, at] of spawnStampsFromList(live)) if (!spawnedAtRef.current.has(id)) spawnedAtRef.current.set(id, at)
      // JOINED ON THE DURABLE KEY, and on the recycled one only where it cannot lie — see
      // `joinReattach`, which owns the rule and is tested against it. The short version: a saved
      // `terminalId` is a per-run counter, so after a backend restart it can staple one project's
      // record onto another project's live pty, and a MISLABELLED tab never heals the way an
      // unlabelled one does (the 5s re-stamp below fixes unlabelled; nothing fixes wrong).
      setTerminals((prev) => {
        if (prev.length > 0) return prev // already populated (a launch raced the re-attach)
        return joinReattach(live, savedSessions).map(({ pty: t, saved: s }): TerminalTab => {
          return {
            id: t.id,
            key: s?.key ?? crypto.randomUUID(),
            cwd: s?.cwd ?? t.cwd,
            model: s?.model,
            effortLevel: s?.effortLevel,
            permissionMode: s?.permissionMode,
            worktreeBranch: s?.worktreeBranch,
            worktreeBase: s?.worktreeBase,
            sourceCwd: s?.sourceCwd,
            // The backend's record is the FALLBACK, not the fallback's fallback: a pty whose
            // saved row is missing entirely is still routable if Rust knows its project.
            projectId: s?.projectId ?? t.projectId,
            roleId: s?.roleId,
            reattached: true, // replay buffered scrollback on mount
            // Off the pty too: the version it was spawned on survives a renderer reload there.
            claudeVersion: t.claudeVersion ?? null,
            mcpServers: t.mcpServers ?? null,
            selfExited: t.selfExit,
          }
        })
      })
      setActiveTerminalId((cur) => cur ?? live[0].id)
      setActiveSessionId((cur) => cur ?? `local-${live[0].id}`)
    })
      .catch(() => { /* no re-attach */ })
      .finally(() => setReattachDone(true))
  }, [savedHydrated, savedSessions])
  // Main holds lane dispatches and replies while no renderer can route them: from a crash or a
  // reload until here, where the tabs they name exist again. Before this, one sent in that gap was
  // dropped, or found no sending tab and was reported as coming from a lane that was gone.
  //
  // Before that, what the old renderer owed its lanes (review F1). The drafts main kept are flagged
  // again, marked unknown: the person may have sent or cleared them since, and the TUI cannot be
  // read. The owed messages go back into the queue for a lane that is still running, where they
  // wait on that draft as before, and ahead of anything main releases next. One whose lane is gone
  // is reported. A `held` record no message came back for (the app quit with it held, so main
  // started empty) never reached its lane: it reads `undelivered`, with a note saying why.
  //
  // Each goes back as it was first submitted (review S3-S5, 2026-10-25): with its images, with its
  // record's `held` mark, and an announce-pass line with the pass's idle check, marking its reports
  // delivered once written. One whose terminal is gone may be for a lane suspended across the reload
  // (S6); it waits for the suspended tabs (`owedToWake`) and wakes that lane, as a divert would have.
  const [owedToWake, setOwedToWake] = useState<OwedSubmission[]>([])
  useEffect(() => {
    if (!reattachDone) return
    const resubmit = (o: OwedSubmission) => {
      const reports = o.reports
      if (!reports?.length) {
        void submitQueue.submit(o.terminalId, o.text, { images: o.images, held: o.held })
        return
      }
      // A pass already serving this coordinator announces these reports itself: they are undelivered.
      const inFlight = announceInFlightRef.current
      if (inFlight.has(o.terminalId)) return
      if (!claimLine(announceClaimsRef.current, o.terminalId, o.text)) return
      const entry: InFlightEntry = { since: Date.now(), token: ++announceTokenRef.current }
      inFlight.set(o.terminalId, entry)
      const stillIdle = (held: boolean) => !held && canAnnounceTo(sessionsRef.current.find((s) => s.terminalId === o.terminalId))
      void submitQueue.submit(o.terminalId, o.text, { reports, onlyIf: stillIdle })
        .then(async (ok) => {
          if (!ok || submitQueue.pending(o.terminalId)?.text === o.text) return
          for (const id of reports) await window.operator.artifactMarkDelivered?.(id)
          refreshReports()
        })
        .catch(() => {})
        .finally(() => {
          releaseLine(announceClaimsRef.current, o.terminalId, o.text)
          if (inFlight.get(o.terminalId)?.token === entry.token) inFlight.delete(o.terminalId)
        })
    }
    const restore = async () => {
      const holds = await window.operator.laneHoldsTake?.().catch(() => undefined)
      const live = new Set(terminalsRef.current.filter((t) => !t.ended && !t.selfExited).map((t) => t.id))
      const split = splitOwed(holds?.owed ?? [], live)
      if (holds) {
        restoreDrafts(holds.drafts.filter((id) => live.has(id)))
        for (const o of split.resubmit) resubmit(o)
        for (const o of split.ended) reportUndeliveredRef.current(o.terminalId, o.text, 'ended', { projectId: o.projectId, roleId: o.roleId })
        if (split.toWake.length) setOwedToWake(split.toWake)
      }
      const back = [...split.resubmit, ...split.toWake]
      setProjects((prev) => {
        let changed = false
        const next = prev.map((p) => {
          const settled = settleUnreturnedHeld(p.dispatches ?? [], back.filter((o) => o.projectId === p.id).map((o) => o.text))
          if (!settled) return p
          changed = true
          return { ...p, dispatches: settled }
        })
        return changed ? next : prev
      })
    }
    void restore().finally(() => window.operator.rendererReady?.())
  }, [reattachDone])
  // What main held too long to route (the window was closed for longer than its age limit). Named
  // here instead of acted on: routing them late would launch lanes and type replies hours after
  // they mattered. A dispatch listed here was never delivered; send it again if it still applies.
  // A directive or reply a resumed lane wrote and no run sent, too old to send now (review #4215 M1).
  // Into the Comms log as `stale`, once; nothing is typed into any lane.
  useEffect(() => window.operator.onDirectiveSkipped?.((k) => {
    const { terminals: tabs, projects: projs, logDispatch: log } = dispatchRef.current
    const { projectId, srcTab } = dispatchSender({ terminalId: k.terminalId, projectId: k.projectId || undefined }, tabs)
    const project = projs.find((p) => p.id === projectId)
    if (!project || skipLogged(project.dispatches, k.id)) return
    log(project.id, skippedDirectiveRecord(k, srcTab?.roleId, new Date().toISOString()))
  }), [])

  useEffect(() => window.operator.onHeldExpired?.((h) => {
    const n = h.dispatches.length
    const parts: string[] = []
    if (n) parts.push(h.dispatches.map((d) => `${d.role}: ${d.task.length > 80 ? `${d.task.slice(0, 80)}…` : d.task}`).join(' · '))
    if (h.replies.length) parts.push(`${h.replies.length} ${h.replies.length === 1 ? 'reply is' : 'replies are'} in the channel and were not typed into ${h.replies.length === 1 ? 'its lane' : 'their lanes'}.`)
    if (h.dropped) parts.push(`${h.dropped} older ${h.dropped === 1 ? 'event was' : 'events were'} dropped.`)
    pushToast({ about: 'app',
      text: n
        ? `${n} ${n === 1 ? 'dispatch' : 'dispatches'} arrived while the window was closed, not\u00a0sent`
        : 'Lane messages arrived while the window was\u00a0closed',
      detail: parts.join(' '),
      kind: 'error',
    })
  }), [pushToast])

  /** WHEN EACH LANE LAST REPORTED A TASK DONE, by terminal id — the only "finished" signal this
   *  app has that isn't a guess (see lib/lane-lifecycle for why silence is not one). Stamped by
   *  the poller below, read by the lane-close effect.
   *
   *  A REF, so it dies with the renderer: after a reload no lane counts as having reported, and
   *  the worst case is a lane that stays up until it reports again. Persisting it would make the
   *  failure point the other way — a stale stamp closing a lane that is mid-turn. */
  const doneReportsRef = useRef<Record<string, string>>({})
  /** When each lane last called `task_status(…, 'done')`, by lane KEY (a resume in place keeps it).
   *  Only that call: `doneReportsRef` also takes reports, and a coordinator told a lane "marked done
   *  with task_status" must not be told it about a lane that only reported (lib/lane-alerts). */
  const taskStatusDoneRef = useRef(new Map<string, string>())

  // THE ARTIFACT PLANE'S COMPLETION SIGNAL, applied here.
  //
  // `fix-session-task-lifecycle-RESULT.md` concluded, about the ~200 tasks stuck in `running`:
  // "Completion only fires when a lane DIES… there is no per-turn completion signal… Not fixed
  // here and not fixable by reconciliation… Closing them needs a real completion signal."
  // `operator__task_status` IS that signal, and this effect is where it lands.
  //
  // POLLED, NOT PUSHED, and that is a consequence of the design rather than a shortcut: the MCP
  // server runs in a separate short-lived process spawned by the lane's own Claude Code, so it
  // cannot emit a Tauri event into this window. It appends to `~/.operator/artifacts.db`; this
  // reads what has not been applied yet. 4s matches the session-ports poller already here.
  //
  // ACKED ONLY AFTER THE WRITE. `setTaskStatus` is synchronous state, so by the time we ack, the
  // task has been updated and the persist effect will write it. A renderer that dies in between
  // replays the event on the next boot rather than dropping it — applying `done` twice is the
  // same task; dropping it once is the leak.
  //
  // GATED ON HYDRATION, and this is not belt-and-braces — it is a bug I shipped into this effect
  // and caught in the harness. The first tick runs on mount, BEFORE `loadProjects` resolves, so
  // every task looks unknown; the unknown-task branch acked, and the event was gone forever. A
  // signal dropped because we asked too early is the same lost completion as no signal at all.
  useEffect(() => {
    if (!savedHydrated) return
    let stopped = false
    const tick = async () => {
      try {
        const pending = await window.operator.artifactPendingStatus?.()
        if (stopped || !pending?.length) return
        const applied: number[] = []
        for (const ev of pending) {
          // THE LANE-LIFECYCLE HALF of the same event: a `done` report is what makes its lane
          // closable (lib/lane-lifecycle). Stamped even when the TASK id resolves to nothing —
          // lanes are told to call `task_status(id,'done')` but are never handed the store's uuid,
          // so an unresolvable id is the common case and it is still an explicit "I finished".
          // What must not happen is inferring completion from silence, and this is not that.
          //
          // AGE-GUARDED because `terminalId` is a per-run counter that collides across runs: an
          // event left pending by a renderer that died could otherwise mark a DIFFERENT lane
          // done after a restart. Events are polled every 4s, so anything an hour old is not
          // this run's.
          if (ev.status === 'done' && Date.now() - Date.parse(ev.at) < 60 * 60 * 1000) {
            const tab = terminalsRef.current.find((t) => t.id === ev.terminalId)
            if (tab && (!ev.projectId || ev.projectId === tab.projectId)) {
              doneReportsRef.current[ev.terminalId] = ev.at
              taskStatusDoneRef.current.set(tab.key, ev.at)
            }
          }
          // Resolve the project from the EVENT first, then from the lane that sent it — a lane
          // that reported before `sessions.json` caught up still has a terminal id we can match.
          const projectId = ev.projectId
            ?? terminalsRef.current.find((t) => t.id === ev.terminalId)?.projectId
            ?? projectsRef.current.find((p) => (p.tasks ?? []).some((t) => t.id === ev.taskId))?.id
          if (!projectId) continue // leave it pending: unattributable now may be attributable later
          // By the full id or the ref. The MCP server has resolved it unless the task is so new that
          // main had not seen it; only this project's tasks are looked at.
          const named = findTask(projectsRef.current.find((p) => p.id === projectId)?.tasks, ev.taskId)
          const fromRole = ev.roleId ?? terminalsRef.current.find((t) => t.id === ev.terminalId && t.projectId === projectId)?.roleId
          const known = named && mayMarkTask(named.roleId, fromRole) ? named : undefined
          // A status for a task we do not have, or for another lane's task, is ACKED, not retried forever: the lane may have
          // invented an id, and an event that can never apply would otherwise be re-read every
          // 4 seconds for the life of the install.
          if (known && (ev.status === 'queued' || ev.status === 'running' || ev.status === 'done')) {
            setTaskStatus(projectId, known.id, ev.status)
          } else if (known && ev.status === 'blocked') {
            setTaskBlocked(projectId, known.id)
          }
          applied.push(ev.id)
        }
        if (applied.length) await window.operator.artifactAckStatus?.(applied)
      } catch { /* the store is best-effort; a failed poll retries in 4s */ }
    }
    void tick()
    const timer = window.setInterval(() => { void tick() }, 4000)
    return () => { stopped = true; clearInterval(timer) }
  }, [setTaskStatus, setTaskBlocked, savedHydrated])


  // Close out tasks left `running` by a previous run. `ProjectTask.terminalId` is a pty id
  // from the CURRENT backend run, so a task carrying a dead one can never be matched again by
  // the completion path — which is why the store had ~200 tasks stuck in `running`, one
  // project with 26 running and zero done. Runs ONCE, after re-attach has established which
  // ptys really survived (any earlier and it would close tasks whose terminal is about to
  // come back). See lib/task-lifecycle for why they land on `done` rather than `queued`.
  const reconciledRef = useRef(false)
  useEffect(() => {
    if (!savedHydrated || !reattachDone || reconciledRef.current) return
    reconciledRef.current = true

    // --- PRUNE THE RESTORE LIST (separate concern from the task reconcile below) -----------
    // Duplicate lane records: the same (project, role) saved four or five times, because the
    // launch path used to spawn a second lane for a role that already had a live one. Runs
    // AFTER reattach so `liveClaudeIds` is real — a live lane's record is never pruned, whatever
    // else exists for its role. Idempotent, so it early-bails on every launch after the first.
    void (async () => {
      const liveClaudeIds = new Set([
        ...sessionsRef.current.filter((x) => x.status !== 'ended' && !x.id.startsWith('local-')).map((x) => x.id),
        // A lane suspended while idle is still open (lib/idle-suspend); its row is what resumes it.
        ...savedSessionsRef.current.filter((x) => x.idleSuspendedAt && x.claudeSessionId).map((x) => x.claudeSessionId!),
      ])
      const { kept, dropped } = pruneSavedSessions(savedSessionsRef.current, liveClaudeIds)
      if (!dropped.length) return
      // Back up before the first destructive write. No Rust needed: folderPrefsSaveMd is a
      // verbatim text writer that creates its parent dirs (the buffer-dump uses it the same
      // way). Re-serialized rather than byte-copied — same data, not the same bytes.
      try {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        const path = `${await window.operator.operatorHome()}/backups/sessions.json.${stamp}`
        await window.operator.folderPrefsSaveMd(path, JSON.stringify(savedSessionsRef.current, null, 2))
      } catch (e) {
        // No backup, no prune. Losing restore records with no way back is not a trade worth
        // making for tidiness.
        console.warn('sessions.json backup failed; skipping prune', e)
        return
      }
      setSavedSessions(kept)
      pushToast({ about: 'app',
        text: `Pruned ${dropped.length} duplicate lane record${dropped.length === 1 ? '' : 's'}`,
        detail: 'Older duplicates of a lane that already had a newer session. Backed up first.',
        kind: 'info',
      })
    })()
    const now = new Date().toISOString()
    setProjects((prev) => {
      let changed = false
      const next = prev.map((p) => {
        // Scoped per project: a lane only owns tasks filed against its own project, and
        // `terminalId` is far too collidable to match across them.
        const tasks = reconcileStaleRunning(p.tasks, liveLanesOf(p.id), now)
        if (tasks === p.tasks) return p
        changed = true
        return { ...p, tasks }
      })
      return changed ? next : prev
    })
  }, [savedHydrated, reattachDone, terminals])

  // THE USER'S OWN `~/.claude/settings.json`, migrated once. Operator wrote `effortLevel: "normal"`
  // there on every launch, and the file's schema drops an out-of-enum value SILENTLY — so the
  // setting has been inert for as long as it has been there. Nothing else will fix it: the launch
  // path no longer writes the file at all, and Preferences only rewrites it if the user goes and
  // clicks something.
  //
  // Narrow on purpose. It rewrites ONLY the exact legacy value, on the two files Operator was ever
  // the author of (global user + global local), so it is idempotent, needs no one-shot flag, and
  // cannot touch a level the user chose in Claude Code itself.
  useEffect(() => {
    void (async () => {
      try {
        const prefs = await window.operator.folderPrefsLoadGlobal?.()
        for (const f of prefs?.settingsFiles ?? []) {
          if (f.scope !== 'global' && f.scope !== 'global-local') continue
          if (f.readOnly || !f.exists || !isLegacyEffort(f.settings.effortLevel)) continue
          await window.operator.folderPrefsSaveSettings(f.path, { effortLevel: settingsEffort('medium') })
        }
      } catch { /* the settings file is the user's, not ours — a failure here is not the app's problem */ }
    })()
  }, [])

  /** `resume` continues a SUSPENDED lane instead of starting a cold one: the same Claude thread
   *  (`--resume`), the same worktree branch reattached, and the same saved-session key so the
   *  record is updated in place rather than duplicated. Single-session launches only — fan-out
   *  spawns siblings, and there is one thread to resume. */
  const handleLaunchSession = useCallback(async (cwd: string, config: SessionConfig, opts?: { roleId?: string; orchestrationNote?: string; focus?: boolean; resume?: { key: string; claudeSessionId: string; resumeInto?: string; worktreeBranch?: string; worktreeBase?: string; fanIndex?: number } }): Promise<TerminalTab[]> => {
    // NO GLOBAL SETTINGS WRITE. This used to load the folder prefs and put `config.effortLevel`
    // into `~/.claude/settings.json` before spawning — one app-wide file standing in for a per-lane
    // choice, so launching six lanes at six efforts was last-write-wins across all of them (and the
    // value it wrote, `normal`, was not even in the file's enum). The effort rides the lane's own
    // `--effort` flag now; see lib/launch-args.

    // Resolve the project once (canonical repo root) — all fan-out agents of this launch,
    // worktrees included, belong to the same source project.
    const proj = await resolveProject(cwd)

    // Fan-out: launch the same task on N agents, each in its own worktree.
    const count = Math.max(1, config.count || 1)
    const fanGroup = count > 1 ? crypto.randomUUID() : undefined
    const spawned: TerminalTab[] = []

    for (let i = 0; i < count; i++) {
      // Each agent gets an isolated git worktree (forced on for fan-out).
      let spawnCwd = cwd
      let worktreeBranch: string | undefined
      let worktreeBase: string | undefined
      let worktreeNotes: Array<string | undefined> = []
      if (config.useWorktree) {
        // A resumed lane goes back on the branch it left, so its own committed work is in the
        // tree its transcript remembers writing (see worktree::reattach_worktree). A fresh lane
        // passes nothing and forks from the default branch exactly as before.
        const reuse = count === 1 ? opts?.resume?.worktreeBranch : undefined
        const result = await window.operator.worktreeCreate(cwd, reuse, opts?.roleId)
        // `!result` first: `'error' in undefined` THROWS, and it threw out of the whole launch —
        // so a worktree backend that answered unexpectedly took the session with it rather than
        // falling back. Now it degrades the same way a reported error does.
        if (!result || 'error' in result) {
          console.warn('Worktree creation failed:', result && 'error' in result ? result.error : 'no result')
        } else {
          spawnCwd = result.path
          worktreeBranch = result.branch
          worktreeBase = result.baseBranch
          worktreeNotes = [result.note, result.dependencies?.note]
          if (result.note) pushToast(newBranchToast(result.note, proj.id, opts?.roleId))
        }
      }

      const launchOptions: Record<string, unknown> = {}
      if (config.permissionMode !== 'default') launchOptions.permissionMode = config.permissionMode
      if (config.model) launchOptions.model = config.model
      if (config.effortLevel) launchOptions.effort = config.effortLevel
      if (config.allowedTools) launchOptions.allowedTools = config.allowedTools
      // "Launch dev server" → ask the agent (single session only; fan-out worktrees would
      // collide on ports) to start it in the background on its reserved port, before any task.
      const devInstr = config.launchDevServer && count === 1
        ? "First, make sure this project's dev server is up on the port Operator reserved for you (named in your system prompt): if that port already responds, another lane is serving the same code — just use it. Only if it's down, start the dev server yourself in the BACKGROUND on EXACTLY that port (--port with strict-port semantics, or the PORT env — never accept an auto-incremented fallback port), and don't block the terminal on it."
        : ''
      const initial = [devInstr, config.prompt].filter(Boolean).join('\n\n')
      if (initial) launchOptions.initialPrompt = initial
      // A dependency directory that could not be cloned into the worktree is the lane's to know
      // about before it runs anything: it rides in the same note, one line. So does another branch.
      const note = [opts?.orchestrationNote, ...worktreeNotes].filter(Boolean).join('\n')
      if (note) launchOptions.orchestrationNote = note
      // Rides to the tailer so any OPERATOR-REPLY this lane posts is stamped with its project
      // (the backend can't derive our canonical-repo-root ids).
      launchOptions.projectId = proj.id
      // And the role, for the same reason one layer down: it becomes `OPERATOR_ROLE_ID` in the
      // lane's environment, which is what lets its MCP server stamp a report with who filed it
      // rather than looking up a terminal id that several sessions share.
      if (opts?.roleId) launchOptions.roleId = opts.roleId
      // Its name on the machine-wide session bus: project and lane, `-2`… for a fan-out's extra
      // sessions (lib/bus-name). Without a role there is no lane to name, and the CLI derives one.
      // A resumed lane keeps the index it launched with (review L5).
      if (opts?.roleId) launchOptions.sessionName = laneBusName(proj, opts.roleId, count > 1 ? i + 1 : opts.resume?.fanIndex ?? 1)
      // REMOTE CONTROL, resolved through the same cascade as model and effort. The boolean drives
      // the settings file (which is what turns the bridge on, and must be written explicitly
      // `false` — absent inherits an org default that is currently ON, which is why the phone
      // started listing every lane). The name is what the phone shows, and it names the PROJECT
      // because "operator" alone is indistinguishable across six of them.
      // Resolved HERE rather than trusted from the dialog: a lane launched by a dispatch never
      // passes through that dialog, and the roster is the source either way.
      const rc = remoteControlLaunch(projectsRef.current.find((p) => p.id === proj.id), opts?.roleId)
      launchOptions.remoteControl = rc.remoteControl
      if (rc.remoteControlName) launchOptions.remoteControlName = rc.remoteControlName
      // `--resume <id>` instead of `--session-id <new uuid>` (lib/launch-args): the lane comes
      // back with its thread, so a re-dispatch costs a process start and not a cold context.
      if (count === 1 && opts?.resume) launchOptions.resumeSessionId = opts.resume.claudeSessionId
      if (count === 1 && opts?.resume?.resumeInto) launchOptions.resumeInto = opts.resume.resumeInto
      // A resumed lane keeps its saved-session KEY, so the persist effect rewrites that row
      // (clearing `suspendedAt` with it) instead of leaving a suspended twin behind — the
      // duplicate-lane-record shape this store has already been cleaned of once. Chosen before the
      // spawn so main records it in last-run.json.
      const key = (count === 1 ? opts?.resume?.key : undefined) ?? crypto.randomUUID()
      launchOptions.laneKey = key

      const result = await spawnLanePty(spawnCwd, launchOptions)
      if (!result) continue

      const tab: TerminalTab = {
        id: result.terminalId,
        key,
        cwd: result.cwd,
        model: config.model || undefined,
        effortLevel: config.effortLevel,
        permissionMode: config.permissionMode,
        worktreeBranch,
        worktreeBase,
        sourceCwd: worktreeBranch ? cwd : undefined,
        projectId: proj.id,
        roleId: opts?.roleId,
        fanGroup,
        fanIndex: fanGroup ? i + 1 : count === 1 ? opts?.resume?.fanIndex : undefined,
        fanTotal: fanGroup ? count : undefined,
        claudeVersion: result.claudeVersion ?? null,
        mcpServers: result.mcpServers ?? null,
      }
      setTerminals((prev) => [...prev, tab])
      spawned.push(tab)
      // Focus the first agent; the rest run in the background. An auto-launched lane
      // (dispatch to an idle lane) passes focus:false — it must not yank the user away
      // from whatever they're watching.
      if (i === 0 && opts?.focus !== false) {
        setActiveTerminalId(result.terminalId)
        setActiveSessionId(`local-${result.terminalId}`)
        setActiveProjectId(proj.id) // launching switches to the new agent's console, in its project
      }
    }

    rememberRecent(cwd)
    // USER: launching a lane here is as deliberate as opening the folder.
    upsertProject(proj, { intent: 'user', defaults: { model: config.model, effortLevel: config.effortLevel, permissionMode: config.permissionMode } })
    setRecentProjects((prev) => {
      const name = cwd.split('/').pop() || cwd
      const filtered = prev.filter((p) => p.path !== cwd)
      return [{ path: cwd, name, lastUsedAt: new Date().toISOString() }, ...filtered].slice(0, 10)
    })
    return spawned
  }, [rememberRecent, upsertProject])

  // Orchestration: launch a session on a project's role (lane) — spawns in the project
  // root with the role's model/effort/permission and tags the session with roleId. An
  // optional `prompt` is handed to Claude as the first message (delegation).
  //
  // In-flight guard: launching takes seconds (worktreeCreate + terminalSpawn) and the
  // UI's live-lane filtering only updates after the spawn resolves, so a double-click
  // (RosterPanel Launch, hub PassiveCard) would otherwise spawn two worktrees + two
  // ptys for one lane. Concurrent callers JOIN the pending launch; a joiner's prompt
  // is typed into the spawned pty instead of being dropped.
  const launchInFlightRef = useRef(new Map<string, Promise<TerminalTab | undefined>>())
  const handleLaunchRole = useCallback(async (project: Project, role: Role, prompt?: string, launchDevServer = false, opts?: { focus?: boolean; replacing?: string }): Promise<TerminalTab | undefined> => {
    const laneKey = `${project.id}:${role.id}`
    // REUSE A LIVE LANE. The in-flight guard below only covers the seconds a launch takes; it
    // never stopped a SECOND lane being spawned for a role that already had a live session, and
    // that is what actually happened — the real store held 4-5 sessions per role in one project.
    // The damage isn't the extra pty: dispatch resolves a role to ONE terminal, so every
    // duplicate beyond the winner is live, unreachable, and holding whatever it was last sent.
    // Work went into them and the answers came back where nothing was looking.
    // `pickLaneTab` is the SAME resolution dispatch uses, so a reused lane and a dispatched
    // one can never disagree about which terminal is the lane.
    // `replacing` is a lane the dispatch path is retiring: that dispatch asked for a FRESH lane, so
    // nothing is reused, not even another live tab on the role (review H2) (lib/dispatch).
    const paths = { own: project.path, others: projectsRef.current.filter((x) => x.id !== project.id).map((x) => x.path) }
    const existing = reusableLane(withActivity(terminalsRef.current), project.id, role.id, paths, opts?.replacing)
    if (existing) {
      const joined = prompt?.trim()
      // After readiness: the live lane may be one launched a moment ago and still starting.
      if (joined) void submitWhenReady(existing.id, joined)
      if (opts?.focus !== false) setActiveTerminalId(existing.id)
      return existing
    }
    // A LANE SUSPENDED WHILE IDLE is still this role's lane (lib/idle-suspend): resumed in place with
    // `--resume`, the prompt as its opening message, never a second lane beside it. Its queued tasks
    // are not folded in, exactly as for a live lane reused above.
    const asleep = opts?.replacing ? undefined : pickSuspendedTab(withActivity(terminalsRef.current), project.id, role.id, paths)
    if (asleep) {
      const tab = await wakeLaneRef.current(asleep, prompt?.trim() || undefined)
      // The lane stayed held past the cap (review R3-2): the dispatch path queues the task and
      // says so. Never the cold path below, which would meet whatever is still holding it.
      if (tab === 'timed-out') return undefined
      if (tab && opts?.focus !== false) setActiveTerminalId(tab.id)
      // Closed while the wake waited on it (review N2): it comes back the way a closed lane does,
      // below, resuming its thread from the saved row. The gate was held until the close's
      // worktree removal ended (review R3-1), so the branch can be put back in a fresh directory.
      if (tab || terminalsRef.current.some((t) => t.key === asleep.key)) return tab ?? undefined
    }
    const pending = launchInFlightRef.current.get(laneKey)
    if (pending) {
      const tab = await pending
      const joined = prompt?.trim()
      if (tab && joined) void submitWhenReady(tab.id, joined)
      return tab
    }
    const run = (async (): Promise<TerminalTab | undefined> => {
    // The agent picks up its assigned QUEUED tasks as its opening work; they move to running
    // (kept visible under this lane) rather than vanishing.
    const queued = (project.tasks ?? []).filter((t) => t.roleId === role.id && (t.status ?? 'queued') === 'queued')
    const taskBlock = queued.length
      ? taskListMessage(queued)
      : ''
    const combined = [prompt?.trim(), taskBlock].filter(Boolean).join('\n\n')
    if (queued.length) markTasksRunning(project.id, queued.map((t) => t.id)) // claim first (no double pickup)
    // THE ONE RESOLVER (lib/model-config). Per field: this lane's pin → the global role default →
    // the project's saved defaults → the built-in preset. Nothing here reads `role.model` or
    // `role.useWorktree` directly any more — that is what made every seeded value look pinned and
    // left a global default with nothing to override.
    const settings = resolveAgentConfig(role, project.defaults)
    // SPAWN ON DEMAND, BUT NOT FROM SCRATCH. A lane closed by the task-scoped path left a record
    // behind on purpose (see handleCloseSession's `suspend`); relaunching it resumes that thread
    // rather than starting cold, which is what makes closing a lane cheap enough to do at all.
    // Not when replacing a retired lane (lib/lane-workspace).
    const suspended = suspendedToResume(savedSessionsRef.current, project.id, role.id, opts?.replacing)
    // Own worktree or the main checkout. A suspended lane resumes where it was (lib/lane-workspace).
    const workspace = launchWorkspace(role.id, settings.useWorktree, suspended)
    // Auto-awareness: tell the agent its lane + its siblings (see orchestrationNote), and, when it
    // shares the main checkout, that it must leave git state and tracked files alone.
    const note = project.roster
      ? orchestrationNote(project.name, role, project.roster, { sharesMainCheckout: workspace.sharesMainCheckout, ownWorktree: workspace.ownWorktree, busSlug: projectSlug(project) })
      : undefined
    const tabs = await handleLaunchSession(
      project.path,
      {
        effortLevel: settings.effort,
        permissionMode: settings.permissionMode as SessionConfig['permissionMode'],
        model: settings.model,
        allowedTools: '',
        useWorktree: workspace.useWorktree, // isolated lane → attributable diff + merge-back
        launchDevServer,
        count: 1,
        prompt: combined,
      },
      {
        roleId: role.id,
        orchestrationNote: note,
        focus: opts?.focus,
        resume: suspended
          ? { key: suspended.key, claudeSessionId: suspended.claudeSessionId!, resumeInto: suspended.resumeInto, worktreeBranch: suspended.worktreeBranch, worktreeBase: suspended.worktreeBase, fanIndex: suspended.fanIndex }
          : undefined,
      },
    )
    // Now the terminal (and worktree) exist — stamp the picked-up tasks with their lane.
    if (tabs[0] && queued.length) markTasksRunning(project.id, queued.map((t) => t.id), tabs[0].id, laneOf(tabs[0]))
    return tabs[0]
    })()
    launchInFlightRef.current.set(laneKey, run)
    try {
      return await run
    } finally {
      launchInFlightRef.current.delete(laneKey)
    }
  }, [handleLaunchSession, markTasksRunning, submitWhenReady])
  launchRoleRef.current = handleLaunchRole // fresh closure every render for the dispatch subscription

  // Focus an already-live lane/session (the "View" action — vs "Launch" which spawns a new one).
  // Reads lanes through refs, like `setPanelOpen` (renderer leak).
  const focusTerminal = useCallback((terminalId: string) => {
    const tab = terminalsRef.current.find((t) => t.id === terminalId)
    if (!tab) return
    setActiveTerminalId(terminalId)
    const hook = sessionsRef.current.find((s) => s.terminalId === terminalId)
    setActiveSessionId(hook?.id ?? `local-${terminalId}`)
    // Focusing a session implies its project scope, so the sidebar always contains what
    // you're looking at (spec §4 rule 1).
    if (tab.projectId) setActiveProjectId(tab.projectId)
  }, [])
  focusTerminalRef.current = focusTerminal

  // Delegation: send a task to a lane. If the lane has a live session, type it into that pty
  // (bracketed paste + CR); otherwise launch the lane with the task. The autonomous
  // "orchestrator delegates on its own" remains the deferred structured-UI path.
  //
  // IT DOES NOT NAVIGATE. "Put this work into that lane" is not "take me to that lane": you stay
  // where you are. Its callers are the palette's "Start N queued tasks", which would otherwise
  // yank you into whichever lane happened to be last in the loop, and `send` on a queued task.
  const dispatchToRole = useCallback((project: Project, role: Role, task: string) => {
    const t = task.trim()
    if (!t) return
    // A HUMAN MESSAGE RESETS THE ADDRESSEE'S CHAIN. This used to live in `sendChannelMessage`,
    // the channel composer's send — which was `resetChainFor`'s only caller, so deleting the
    // channel would have taken the hop budget's only recovery path with it.
    //
    // That is not a cosmetic loss. `exhausted` has no timer of its own (see agent-delivery): a
    // lane that hits HOP_LIMIT is barred from SENDING as well as receiving, and the mark is
    // cleared by exactly two things — a delivery that itself passed the budget check, which a
    // barred lane can no longer produce, and this. Without a home for it the brakes would still
    // engage and never release: one runaway chain and that lane is mute until the app restarts.
    //
    // `dispatchToRole` is the right home because it is the same act by the same authority: the
    // human addressing a lane. Its callers, the palette's "Start N queued tasks" and `send` on a
    // queued task, are both human-initiated; agent→agent delivery goes through
    // `deliverDispatchRef`, never here.
    deliveryStateRef.current = resetChainFor(deliveryStateRef.current, laneKey(project.id, role.id))
    const liveTab = terminalsRef.current.find((tab) => tab.projectId === project.id && tab.roleId === role.id)
    if (liveTab) {
      void submitQueue.submit(liveTab.id, t)
    } else {
      // `focus: false` for the same reason: sending to an idle lane should not land you somewhere
      // different from sending to a live one. Where you end up must depend on the verb, never on
      // whether the lane happened to be running.
      void handleLaunchRole(project, role, t, false, { focus: false })
    }
  }, [handleLaunchRole])

  /** Queued tasks whose suspended lane is being resumed with them: still queued until it is back, so
   *  a second send would join the same wake and deliver them twice. Ignored until it settles. */
  const wakingTasksRef = useRef(new Set<string>())

  // "Start all": dispatch every ASSIGNED, still-QUEUED task, grouped per lane — live lanes get
  // the combined message (→ running), suspended lanes resume with it as their opening prompt, idle
  // lanes launch and pick up their queue. The lane's state is read as Team's `send` reads it
  // (lib/task-send `laneSendKind`): a suspended lane keeps its tab, and pasting into it typed into a
  // CLI that is not running.
  const startProjectTasks = useCallback((project: Project, opts?: { force?: boolean }) => {
    const queued = (project.tasks ?? []).filter((t) => t.roleId && (t.status ?? 'queued') === 'queued' && !wakingTasksRef.current.has(t.id))
    // Same gate as the per-task send, applied before anything is grouped or marked. NO SILENT
    // CAPS: whatever is held back is named, with a way to send it anyway — a skip the user
    // cannot see is how a "Start all" quietly becomes "start some".
    const { fresh, stale } = opts?.force ? { fresh: queued, stale: [] as ProjectTask[] } : splitStale(queued, Date.now())
    if (stale.length) {
      pushToast({ about: { projectId: project.id },
        text: `${stale.length} stale task${stale.length > 1 ? 's' : ''} held back`,
        kind: 'info',
        detail: describeSkipped(stale, Date.now()),
        action: { label: 'Send them too', run: () => startProjectTasksRef.current(project, { force: true }) },
      })
    }
    const byRole = new Map<string, ProjectTask[]>()
    for (const t of fresh) {
      const arr = byRole.get(t.roleId!) ?? []
      arr.push(t); byRole.set(t.roleId!, arr)
    }
    for (const [roleId, tasks] of byRole) {
      let role = project.roster?.find((r) => r.id === roleId)
      // The lane is gone (deleted, or never created now that rosters start empty). Silently
      // skipping is how these tasks became permanently stuck — recreate the lane from its
      // template if the id names one, otherwise hand the task back to the visible backlog.
      if (!role) {
        const preset = presetFor(roleId)
        if (preset) {
          role = preset
          updateProject(project.id, (cur) => ({
            roster: (cur.roster ?? []).some((r) => r.id === preset.id) ? (cur.roster ?? []) : [...(cur.roster ?? []), laneFromTeam(preset)],
          }))
        } else {
          for (const t of tasks) assignProjectTask(project.id, t.id, undefined)
          pushToast({ about: { projectId: project.id }, text: `No "${roleId}" lane — ${tasks.length} task${tasks.length > 1 ? 's' : ''} moved to "Queued for no lane" on Team`, kind: 'info' })
          continue
        }
      }
      const tab = terminalsRef.current.find((t) => t.projectId === project.id && t.roleId === roleId)
      const kind = laneSendKind(laneStateOfTab(tab))
      const message = taskListMessage(tasks)
      const ids = tasks.map((t) => t.id)
      if (kind === 'deliver' && tab) {
        dispatchToRole(project, role, message)
        markTasksRunning(project.id, ids, tab.id, laneOf(tab))
      } else if (kind === 'wake') {
        // Resumed with the tasks as its opening prompt, and marked running only once it is back, as
        // Team's `send` does: a wake that fails leaves them queued instead of running on nothing.
        const lane = role
        for (const id of ids) wakingTasksRef.current.add(id)
        deliveryStateRef.current = resetChainFor(deliveryStateRef.current, laneKey(project.id, lane.id))
        void handleLaunchRole(project, lane, message, false, { focus: false }).then((back) => {
          if (back) markTasksRunning(project.id, ids, back.id, laneOf(back))
          else pushToast({ about: { projectId: project.id, roleId: lane.id }, text: `${lane.name} did not resume`, kind: 'error', detail: `${ids.length === 1 ? 'Its task is' : `Its ${ids.length} tasks are`} still queued.` })
        }).finally(() => { for (const id of ids) wakingTasksRef.current.delete(id) })
      } else {
        void handleLaunchRole(project, role, undefined, false, { focus: false }) // picks up its queue
      }
    }
  }, [dispatchToRole, handleLaunchRole, markTasksRunning, updateProject, assignProjectTask, pushToast])

  // Send ONE queued task, the `send` in a lane's queued list on Team: to a live lane's pty, or
  // (if the lane isn't up) launch it, which picks up the whole queue for that lane, this task
  // included. The order of the checks lives in lib/task-send; this only carries them out.
  const sendProjectTask = useCallback((projectId: string, taskId: string, opts?: { force?: boolean }) => {
    const project = projectsRef.current.find((p) => p.id === projectId)
    if (!project || wakingTasksRef.current.has(taskId)) return
    const tabFor = (roleId: string) => terminalsRef.current.find((t) => t.projectId === projectId && t.roleId === roleId)
    const plan = planTaskSend(project, taskId, (roleId) => laneStateOfTab(tabFor(roleId)), Date.now(), opts)
    const task = project.tasks?.find((t) => t.id === taskId)
    if (plan.kind === 'none' || !task) return
    const message = taskMessage(task, project.roster?.find((r) => r.id === task.fromRoleId)?.name)
    if (plan.kind === 'held') {
      pushToast({ about: { projectId },
        text: `Held — ${plan.days} days old`,
        kind: 'info',
        detail: task.text.slice(0, 60),
        action: { label: 'Send anyway', run: () => sendProjectTaskRef.current(projectId, taskId, { force: true }) },
      })
      return
    }
    if (plan.kind === 'deliver') {
      const liveTab = tabFor(plan.role.id)!
      dispatchToRole(project, plan.role, message)
      markTasksRunning(project.id, [task.id], liveTab.id, laneOf(liveTab))
    } else if (plan.kind === 'wake') {
      // Resumed with the task as its opening prompt (handleLaunchRole → wakeLane), marked running
      // only once the lane is back: a wake that fails or times out leaves the task queued, where
      // `send` can try again, instead of running on nothing.
      // The task stays queued while the lane resumes, so a second press would join the same wake
      // and deliver it twice; it is ignored until this one settles.
      wakingTasksRef.current.add(task.id)
      deliveryStateRef.current = resetChainFor(deliveryStateRef.current, laneKey(project.id, plan.role.id))
      void handleLaunchRole(project, plan.role, message, false, { focus: false }).then((tab) => {
        if (tab) {
          markTasksRunning(project.id, [task.id], tab.id, laneOf(tab))
          pushToast({ about: { projectId, roleId: plan.role.id }, text: `Sent to ${plan.role.name}`, kind: 'info', detail: task.text.slice(0, 60) })
        } else pushToast({ about: { projectId, roleId: plan.role.id }, text: `${plan.role.name} did not resume`, kind: 'error', detail: 'The task is still queued.' })
      }).finally(() => { wakingTasksRef.current.delete(task.id) })
      return
    } else {
      // A human sending work to an IDLE lane is the same act as sending it to a live one, so it
      // resets the lane's chain the way `dispatchToRole` does: a lane you have to launch is the
      // one most likely to be sitting exhausted. `focus: false` because where you end up must
      // depend on the verb, never on whether the lane happened to be running.
      deliveryStateRef.current = resetChainFor(deliveryStateRef.current, laneKey(project.id, plan.role.id))
      void handleLaunchRole(project, plan.role, undefined, false, { focus: false }) // picks up its queue
    }
    pushToast({ about: { projectId, roleId: plan.role.id }, text: `Sent to ${plan.role.name}`, kind: 'info', detail: task.text.slice(0, 60) })
  }, [dispatchToRole, handleLaunchRole, markTasksRunning, pushToast])

  // The toast actions above re-enter these, and a `useCallback` cannot reference itself in its
  // own initialiser. A ref is the smallest honest way to give "Send them too" and "Send anyway"
  // the same code path as the press that was held — an override that took a second path could
  // drift from it.
  const startProjectTasksRef = useRef(startProjectTasks)
  startProjectTasksRef.current = startProjectTasks
  const sendProjectTaskRef = useRef(sendProjectTask)
  sendProjectTaskRef.current = sendProjectTask

  // Re-open a previously saved session. `resume` continues the prior Claude
  // conversation (--resume); otherwise it starts the agent clean in the same
  // folder/worktree with the same config.
  // `background`: start the lane without focusing it or changing the view. The launch's auto-resume
  // uses it, because the app opens on the home overview and a resumed lane must not pull you off it.
  //
  // ONE PROCESS PER CONVERSATION (lib/restore-guard): every path that restores a lane comes
  // through here, so the lane is claimed for the whole restore and checked against what is live
  // once more right before the spawn. 'skipped': already live or being restored. 'failed': the
  // spawn returned nothing.
  const handleRestoreSession = useCallback((saved: SavedSession, resume: boolean, opts?: { background?: boolean; quiet?: boolean }): Promise<RestoreOutcome> => {
    // ITS TAB IS SUSPENDED WHILE IDLE (lib/idle-suspend): resumed in that tab, so the lane keeps its
    // slot and is never spawned twice.
    const asleep = terminalsRef.current.find((t) => t.key === saved.key && !!t.idleSuspendedAt)
    if (asleep) {
      return wakeLaneRef.current(asleep).then((tab): RestoreOutcome | Promise<RestoreOutcome> => {
        if (tab === 'timed-out') return 'failed'
        // Closed while the wake waited on it (review N2): restored as the closed row it now is. A
        // close that forgot the row (the user's) leaves nothing to restore (review R3-3); the row
        // passed in is from before that close and must not bring the lane back.
        if (!tab && !terminalsRef.current.some((t) => t.key === saved.key)) {
          const row = rowAfterClose(savedSessionsRef.current, saved.key)
          return row === 'skipped' ? row : handleRestoreSession(row, resume, opts)
        }
        if (!tab) return 'failed'
        if (!opts?.background) {
          setActiveTerminalId(tab.id)
          setActiveProjectId(tab.projectId ?? null)
        }
        return 'started'
      })
    }
    const isLive = () => laneIsLive(saved, resume, () => terminalsRef.current, async () => window.operator.terminalList?.())
    return restoreOnce(restoringKeysRef.current, saved.key, isLive, async (conversationLive) => {
      // THE DIRECTORY MAY BE GONE, and since lanes close themselves it usually is: a suspended
      // worktree lane kept its branch and lost its dir. Put it back on that branch before anything
      // else touches the path — spawning into a missing cwd fails, and every step below (the prefs
      // read, the pty) assumes it exists. A rebuild that cannot happen falls back to the source
      // repo rather than failing the restore outright.
      let cwd = saved.cwd
      let worktreeBranch = saved.worktreeBranch
      let worktreeBase = saved.worktreeBase
      let worktreeNote: string | undefined
      // `?? true` for a bridge without `pathExists`: assume the dir is there and restore as before,
      // rather than rebuilding a worktree over a live one.
      const cwdGone = !(await window.operator.pathExists?.(saved.cwd).catch(() => true) ?? true)
      const plan = restoreCwdPlan(saved, cwdGone, releasedKeysRef.current)
      if (plan === 'released') {
        // Finished: it called worktree_done and its worktree is gone. Not rebuilt (R2-1).
        if (!opts?.quiet) pushToast({ about: { projectId: saved.projectId, roleId: saved.roleId }, kind: 'info', text: `${saved.customName || saved.roleId || 'This lane'} finished`, detail: 'It released its worktree with worktree_done, so the worktree is not rebuilt.' })
        return 'released'
      }
      // NOTHING TO RESUME (QA D2): `--resume` of a session never given a turn prints "No
      // conversation found" and exits. The row is kept; the resume card no longer offers it.
      if (resume && saved.claudeSessionId && await hasConversation(saved.resumeInto ?? saved.claudeSessionId, saved.projectId) === false) {
        pushToast({ about: { projectId: saved.projectId, roleId: saved.roleId }, kind: 'error', text: `Could not resume ${saved.customName || saved.roleId || 'this lane'}`, detail: 'It never took a turn, so there is no conversation to resume. Start the lane again from the Team tab.' })
        return 'failed'
      }
      if (plan === 'rebuild' && saved.worktreeBranch && saved.sourceCwd) {
        const made = await window.operator.worktreeCreate(saved.sourceCwd, saved.worktreeBranch, saved.roleId)
        if (made && !('error' in made)) {
          cwd = made.path
          worktreeBranch = made.branch
          worktreeBase = made.baseBranch ?? saved.worktreeBase
          worktreeNote = made.note
          if (made.note) pushToast(newBranchToast(made.note, saved.projectId, saved.roleId))
        } else {
          console.warn('Could not rebuild the lane worktree; restoring in the source repo', made && 'error' in made ? made.error : 'no result')
          cwd = saved.sourceCwd
          worktreeBranch = undefined
          worktreeBase = undefined
        }
      }

      const launchOptions: Record<string, unknown> = {}
      if (saved.permissionMode && saved.permissionMode !== 'default') launchOptions.permissionMode = saved.permissionMode
      if (saved.model) launchOptions.model = saved.model
      // Same rule as the launch path: the lane's effort is its own flag, never a global settings
      // write. `migrateEffort` because a saved row can predate the ladder fix.
      const restoredEffort = migrateEffort(saved.effortLevel)
      if (restoredEffort) launchOptions.effort = restoredEffort
      if (resume && saved.claudeSessionId) launchOptions.resumeSessionId = saved.claudeSessionId
      // The conversation its CLI was in when it stopped, if it had moved off its key (`/clear`).
      if (resume && saved.claudeSessionId && saved.resumeInto) launchOptions.resumeInto = saved.resumeInto
      launchOptions.laneKey = saved.key
      if (worktreeNote) launchOptions.orchestrationNote = worktreeNote

      // Resolve the project (canonical repo root) — always, so an old saved session with no
      // projectId gets backfilled and the project's lastActiveAt is touched on reopen.
      const proj = await resolveProject(saved.sourceCwd ?? saved.cwd)

      // Same reply-scoping stamp as the launch path.
      launchOptions.projectId = saved.projectId ?? proj.id
      if (saved.roleId) launchOptions.roleId = saved.roleId
      const namedProject = projectsRef.current.find((p) => p.id === (saved.projectId ?? proj.id))
      if (saved.roleId && namedProject) launchOptions.sessionName = laneBusName(namedProject, saved.roleId, saved.fanIndex ?? 1)
      // REMOTE CONTROL, through the same role cascade the launch path uses. Missing here it fell
      // through to `o.remoteControl === true` → false in ipc.ts, so every RESTORED lane wrote
      // `remoteControlAtStartup: false` — including the coordinator, which is the one lane the
      // whole feature exists to keep on the phone. A restored session is the ordinary way a
      // coordinator comes back, so the bug hit the exact case it was built for.
      const rc = remoteControlLaunch(
        projectsRef.current.find((p) => p.id === (saved.projectId ?? proj.id)),
        saved.roleId,
      )
      launchOptions.remoteControl = rc.remoteControl
      if (rc.remoteControlName) launchOptions.remoteControlName = rc.remoteControlName

      // Every await above is a window in which another path can have brought this lane back.
      if (await conversationLive()) return 'skipped'
      // Restore spawns directly into the saved cwd (the worktree path persists
      // across quits), or into the one just reattached for a suspended lane.
      const result = await spawnLanePty(cwd, launchOptions)
      if (!result) return 'failed'
      // Watched like a suspended lane's resume: a `--resume` that found no conversation exits at once,
      // and that is said, not taken for the lane finishing (QA D2).
      if (launchOptions.resumeSessionId) resumeWatchRef.current.set(result.terminalId, { spawnedAt: spawnedAtRef.current.get(result.terminalId) ?? Date.now() })

      const tab: TerminalTab = {
        id: result.terminalId,
        key: saved.key,
        cwd: result.cwd,
        model: saved.model,
        effortLevel: saved.effortLevel,
        permissionMode: saved.permissionMode,
        worktreeBranch,
        worktreeBase,
        sourceCwd: saved.sourceCwd,
        projectId: saved.projectId ?? proj.id,
        roleId: saved.roleId,
        fanIndex: saved.fanIndex,
        claudeVersion: result.claudeVersion ?? null,
        mcpServers: result.mcpServers ?? null,
      }
      setTerminals((prev) => [...prev, tab])
      // Now, not at the next render: the claim is released below, and a restore that starts in
      // between must already see this lane as live.
      terminalsRef.current = [...terminalsRef.current, tab]
      if (!opts?.background) {
        setActiveTerminalId(result.terminalId)
        setActiveSessionId(`local-${result.terminalId}`)
        setActiveProjectId(tab.projectId ?? null) // restoring focuses the session → scope follows it
      }
      if (saved.customName) {
        setCustomNames((prev) => {
          const next = { ...prev, [`local-${result.terminalId}`]: saved.customName! }
          try { localStorage.setItem('operator.customNames', JSON.stringify(next)) } catch { /* quota */ }
          return next
        })
      }
      rememberRecent(cwd) // the same value unless a suspended lane's worktree was just rebuilt
      upsertProject(proj, { intent: 'user' }) // clicked a dormant session (or Resume project)
      if (opts?.background) return 'started'
      setActiveFolderPrefs(null)
      setGlobalPrefsActive(false)
      setAgentsViewActive(false); setTuningViewActive(false)
      setPrefsViewActive(false)
      return 'started'
    })
  }, [rememberRecent, upsertProject, pushToast])

  // Resume a PROJECT: re-open every saved agent of the project that isn't already live,
  // each resuming its prior Claude conversation when one exists (else clean in the same
  // cwd/worktree). Sequential on purpose — each spawn allocates its port and re-attaches
  // cleanly; the last restored session ends up focused.
  // `skipSuspended`: leave lanes suspended while idle as they are. Resume-on-launch passes it,
  // because a relaunch restores those as suspended tabs and must not start their CLIs (review M2);
  // `skipKeys` adds the ones main's last-run record lists, for a row not stamped yet.
  const handleResumeProject = useCallback(async (projectId: string, opts?: { background?: boolean; skipSuspended?: boolean; skipKeys?: ReadonlySet<string> }) => {
    // Read now, not from the render that built this callback; `handleRestoreSession` checks each
    // lane again before it spawns.
    const liveKeys = new Set(terminalsRef.current.map((t) => t.key))
    const toRestore = offeredForResume(savedSessionsRef.current, noTurnIdsRef.current)
      .filter((s) => s.projectId === projectId && !liveKeys.has(s.key))
      .filter((s) => !opts?.skipSuspended || (!s.idleSuspendedAt && !opts.skipKeys?.has(s.key)))
      .sort((a, b) => a.lastActiveAt.localeCompare(b.lastActiveAt)) // oldest first → sidebar keeps its familiar order
    const finished: string[] = []
    for (const s of toRestore) {
      if (await handleRestoreSession(s, true, { ...opts, quiet: true }) === 'released') finished.push(s.customName || s.roleId || s.key)
    }
    if (finished.length) pushToast({ about: { projectId }, kind: 'info', text: `${finished.length} finished lane${finished.length > 1 ? 's' : ''} not resumed`, detail: `${finished.join(', ')}: released ${finished.length > 1 ? 'their worktrees' : 'its worktree'} with worktree_done.` })
  }, [handleRestoreSession, pushToast])

  const forgetSavedSession = useCallback((key: string) => {
    // The ref says now what the state will say on the next render: a restore that waited on the
    // close of this lane reads it as soon as the close ends, and must find the row gone (review R3-3).
    savedSessionsRef.current = savedSessionsRef.current.filter((s) => s.key !== key)
    setSavedSessions((prev) => {
      const next = prev.filter((s) => s.key !== key)
      try { localStorage.setItem('operator.savedSessions', JSON.stringify(next)) } catch { /* quota */ }
      window.operator.saveSessions?.(next) // keep the durable store in sync
      return next
    })
  }, [])

  /** A lane that is gone for good takes the note it had open in the Preview, under either id its panel
   *  was keyed by. Not for a lane that is suspended: it comes back under the same id, with its note. */
  const forgetPreviewNotes = useCallback((terminalId?: string, sessionId?: string) => {
    for (const id of new Set([sessionId, terminalId && `local-${terminalId}`])) {
      if (id) forgetHeldLane(`main-${id}`)
    }
  }, [])

  /** Close a lane.
   *
   *  `suspend` is what makes lanes task-scoped: the automatic path passes it, and then close
   *  means DETACH — the pty dies and the worktree directory goes, but the saved session survives
   *  carrying `claudeSessionId` + `worktreeBranch`, which is exactly what `handleLaunchRole`
   *  needs to bring the lane back with `--resume` on its own branch. If "close" ever means
   *  "gone" here, task-scoped lanes are wrong. A close the USER asks for keeps its old meaning
   *  and forgets the record. */
  const closeLane = useCallback(async (session: AgentSession, suspend?: LaneCloseReason, opts?: { auto?: boolean }): Promise<CloseOutcome> => {
    const terminalId = session.terminalId
    if (!terminalId) return 'unconfirmed'
    // The ref, not the render's list: a lane a resume brought back a moment ago is in it already.
    const tab = terminalsRef.current.find((t) => t.id === terminalId)
    // A LANE THAT CALLED `worktree_done` has its directory decided by MAIN, on pty exit, by the
    // release rule the lane was told: removed if clean, KEPT if anything is unsaved. The snapshot
    // and removal below would override that, committing the unsaved files as WIP on a branch that
    // may already be merged and removing the directory anyway (review M2).
    // Read FRESH, not from the 4 s cache: a close moments after `worktree_done` must still see the
    // release (review round 2, re-check of M2). The cache is the fallback if main does not answer.
    const releases = await window.operator.pendingReleases().then(liveReleases, () => pendingReleasesRef.current)
    const released = !!tab && isReleased(tab, releases)
    const plan = releasedClosePlan({ released, auto: !!opts?.auto, reason: suspend })
    suspend = plan.suspend
    // The coordinator's line if this lane owes it a report (lib/lane-alerts), worked out before the
    // tasks are closed and queued once the lane is really ending.
    const gone = tab ? laneGoneRef.current.prepareGone(tab, suspend === 'went-quiet' ? 'abandoned' : 'done') : null
    // A kill that fails leaves the lane running, so it is not handled yet: its later exit must still
    // be able to tell the coordinator (review L6). The rejection goes on to the caller as before.
    const killLane = () => window.operator.terminalKill(terminalId).catch((e: unknown) => {
      laneGoneRef.current.forgetGone(terminalId)
      throw e
    })
    const finish = () => (tab?.projectId
      ? completeTerminalTasks(terminalId, tab.roleId, tab.projectId, laneOf(tab), suspend === 'went-quiet' ? 'abandoned' : 'done')
      : Promise.resolve())
    let finishTasks: Promise<void>
    if (plan.finishBeforeKill) {
      // AUTOMATIC CLOSE OF A RELEASED LANE (a dispatch retiring it, or the lifecycle). It is idle,
      // so there are no git operations to kill first: its tasks are finished while the directory
      // still exists, and only then does the pty end and main remove the directory.
      await finish().catch(() => { /* the close goes on; the task record says what it could */ })
      // It may have taken work while that ran. Then it is not finished, and it is left running.
      // An unreadable answer is not "took work" (review round 2, R2-4): it is reported as
      // unconfirmed, and the lane is left running either way.
      const still = await window.operator.pendingReleases()
        .then((rows) => (isReleased(tab!, liveReleases(rows)) ? 'released' : 'took-work'), () => 'unconfirmed' as const)
      if (still !== 'released') { laneGoneRef.current.forgetGone(terminalId); return still }
      await killLane()
      laneGoneRef.current.commitGone(gone)
      finishTasks = Promise.resolve()
    } else {
      // Kill the pty first so any in-flight git operations on the worktree die.
      await killLane()
      laneGoneRef.current.commitGone(gone)
      // Its running tasks → done: capture their diff summary and run the verification
      // gate while the dir still exists. NOT awaited here (a check can take minutes) —
      // worktree removal is CHAINED behind it instead, so close stays snappy and the
      // dir survives until the capture + check finish.
      finishTasks = finish()
    }
    delete doneReportsRef.current[terminalId]
    if (tab) { taskStatusDoneRef.current.delete(tab.key); laneIdsRef.current.delete(tab.key) }
    // If this was a worktree session, clean up the worktree directory afterwards.
    // Branch is intentionally left intact — user may want to merge or review later.
    // A lane in the main checkout has neither field, and `cwd === sourceCwd` is refused as well:
    // the directory removal must never be pointed at the project itself (main refuses it too).
    // Not for a released lane: main's release rule decides its directory (above).
    if (plan.rendererRemovesWorktree && tab?.worktreeBranch && tab?.sourceCwd && tab.cwd !== tab.sourceCwd) {
      const removal = finishTasks.then(async () => {
        // SNAPSHOT FIRST, UNCONDITIONALLY. `worktree remove` takes uncommitted edits with it, and
        // with lanes now closing on their own that is no longer a directory the user chose to
        // delete. The precedent is the "WIP preserved before reaping this worktree" commits from
        // 2026-08-05, message and all; the branch survives the close, so the commit is how the
        // work survives with it. A failed commit CANCELS the removal — leaving a stray directory
        // is recoverable, deleting unsaved work is not.
        const kept = (detail: string) => pushToast({ about: { terminalId: tab.id, projectId: tab.projectId, roleId: tab.roleId },
          text: `Kept the worktree folder for ${tab.worktreeBranch}`, detail, kind: 'error' })
        // Git that does not answer, or answers with an error, cancels it too: whether there is unsaved
        // work is not known. Not for a folder that is already gone, which the removal only clears up.
        const status = await window.operator.worktreeStatus(tab.cwd).catch((e: unknown) => { console.warn('No git status', e); return null })
        if (!status?.valid && (await window.operator.pathExists?.(tab.cwd).catch(() => true)) !== false) {
          console.warn('Git gave no status; keeping the worktree', tab.cwd)
          kept(`${status?.why ? `It was not checked for unsaved work, because ${status.why}.` : 'Git did not say whether it has unsaved work.'} Remove it from Settings → Worktrees if you no longer need\u00a0it.`)
          return
        }
        if (status?.valid && status.changes > 0) {
          const saved = await window.operator.worktreeCommit(tab.cwd, 'WIP preserved before reaping this worktree')
          if (!saved?.ok) {
            console.warn('WIP snapshot failed; keeping the worktree', saved?.error)
            kept('Its unsaved work could not be committed and is still in the\u00a0folder.')
            return
          }
        }
        const result = await window.operator.worktreeRemove(tab.cwd, tab.sourceCwd!)
        // `result?.ok` — an unexpected answer became an unhandled rejection here, and with
        // worktrees now a global default this path runs on every close of a writing lane.
        if (!result?.ok) {
          console.warn('Worktree removal failed:', result?.error ?? 'no result')
          // Shown, not only logged: a refusal now means git did not vouch for the folder (broken
          // .git, not a worktree of this repo, locked), and it stays on disk for Settings to handle.
          // `left`: work the commit above could not take, or that was written after it.
          kept(`${result?.left ? `Not removed, because ${result.left}.` : result?.error ?? 'No answer from the removal.'} Remove it from Settings → Worktrees if you no longer need\u00a0it.`)
        }
      })
      // Recorded for the close of a suspended lane, which holds the lane's gate until it settles
      // (review R3-1).
      const key = tab.key
      worktreeRemovalsRef.current.set(key, removal)
      const drop = () => { if (worktreeRemovalsRef.current.get(key) === removal) worktreeRemovalsRef.current.delete(key) }
      void removal.then(drop, (e) => { console.warn('Worktree removal failed:', e); drop() })
    }
    // Drop the tab; the onTerminalExit handler also runs and will reconcile state.
    // Closing is intentional — forget the saved session so it won't offer to restore. Unless it
    // is a SUSPEND, where the record is the whole point: stamped, and stripped of the pty id it
    // no longer has (a stale `terminalId` is what made tasks unmatchable for months).
    if (tab && suspend) {
      const reason = suspend
      const at = new Date().toISOString()
      // The refs say now what the state will say on the next render: a wake waiting on this close
      // reads them as soon as it ends (review N2), and a dispatch it lets through must find this
      // row closed, so it resumes the thread instead of starting a fresh one.
      savedSessionsRef.current = savedSessionsRef.current.map((sv) => (sv.key === tab.key ? closedLaneRow(sv, reason, at) : sv))
      setSavedSessions((prev) => {
        const next = prev.map((sv) => (sv.key === tab.key ? closedLaneRow(sv, reason, at) : sv))
        try { localStorage.setItem('operator.savedSessions', JSON.stringify(next)) } catch { /* quota */ }
        window.operator.saveSessions?.(next)
        return next
      })
    } else if (tab) {
      forgetSavedSession(tab.key)
    }
    if (!suspend) forgetPreviewNotes(session.terminalId, session.id)
    terminalsRef.current = terminalsRef.current.filter((t) => t.id !== terminalId)
    setTerminals((prev) => prev.filter((t) => t.id !== terminalId))
    setActiveTerminalId((current) => (current === terminalId ? null : current))
    setActiveSessionId((current) => {
      if (current === session.id) return null
      if (current === `local-${terminalId}`) return null
      return current
    })
    // Leave the session's settings view when its session is closed, so the main
    // area returns to the workspace instead of staying stuck in settings.
    setActiveFolderPrefs(null)
    return 'closed'
  }, [forgetSavedSession, forgetPreviewNotes, completeTerminalTasks, pushToast])

  /** Close a lane (`closeLane`). A LANE SUSPENDED WHILE IDLE is closed with its gate held (review
   *  N2), as the released-lane close registers in `retiringRef`: the close awaits two IPC calls
   *  before it drops the tab, and a dispatch, reply, focus or click in that time resumed the lane.
   *  That CLI then ran with no tab, in a worktree the close went on to remove. A wake that arrives
   *  now waits for the close and finds no tab. A resume already under way when the close starts is
   *  let finish, and the lane it brought back is the one closed.
   *
   *  The gate is held past the close's return, until its WIP snapshot and worktree removal have
   *  settled (lib/idle-suspend `closeUnderGate`, review R3-1): a dispatch let through earlier
   *  resumed the thread on a fresh branch, because the old directory still held the path. */
  const handleCloseSession = useCallback((session: AgentSession, suspend?: LaneCloseReason, opts?: { auto?: boolean }): Promise<CloseOutcome> => {
    // ONE CLOSE PER LANE, whoever asks (lib/close-key `LaneCloses`, review R2). A second ask gets
    // the first close, with the first one's reason: a lane being suspended is not also forgotten.
    // Except a person's ask during an automatic close: it runs its own if the lane is left (T3).
    const tid = session.terminalId
    const tab = tid ? terminalsRef.current.find((t) => t.id === tid) : undefined
    const start = (alias: (other: string) => void): Promise<CloseOutcome> => (!tab?.idleSuspendedAt
      ? closeLane(session, suspend, opts)
      : closeUnderGate(laneGateRef.current, tab.key, async () => {
        const waker = wakerRef.current
        const back = waker?.waking(tab.key) ? await waker.wake(tab.key, tab.id) : null
        // The lane a resume brought back has a new terminal id. The project close judges whether it
        // stopped by that one (review R3), and a close asked for under it joins this one.
        if (back) alias(back.id)
        return closeLane(back ? { ...session, terminalId: back.id } : session, suspend, opts)
      }, () => worktreeRemovalsRef.current.get(tab.key)))
    if (!tid) return start(() => {})
    const closes = laneClosesRef.current
    const close = closes.run(tid, start, !!opts?.auto)
    // The alias is kept a while for the project close's check after its bound, then forgotten.
    const forget = () => { setTimeout(() => closes.forget(tid), 60_000) }
    void close.then(forget, forget)
    return close
  }, [closeLane])
  handleCloseSessionRef.current = handleCloseSession

  // A LANE'S CHECKOUT REMOVED OUTSIDE OPERATOR (electron/src/main/checkout-health.ts). Main sends the
  // full list when it changes; a new entry is announced once, and the lane header keeps saying it
  // for as long as it holds. Nothing is repaired.
  const [goneCheckouts, setGoneCheckouts] = useState<GoneCheckout[]>([])
  useEffect(() => {
    let live = true
    let prev: GoneCheckout[] = []
    const apply = (list: GoneCheckout[], announce: boolean) => {
      if (!live) return
      if (announce) {
        for (const g of newlyGone(prev, list)) {
          const launched = terminalsRef.current.find((t) => t.id === g.terminalId)?.worktreeBranch
          pushToast({ about: { terminalId: g.terminalId }, text: checkoutGoneLabel(g, launched), kind: 'error', detail: checkoutGoneDetail(g, launched) })
        }
      }
      prev = list
      setGoneCheckouts(list)
    }
    Promise.resolve(window.operator.checkoutGoneList?.())
      .then((list) => { if (list) apply(list, false) })
      .catch(() => { /* none known */ })
    const off = window.operator.onCheckoutGone?.((list) => apply(list, true))
    return () => { live = false; off?.() }
  }, [pushToast])

  // CLAUDE CODE UPDATED UNDER A RUNNING LANE (lib/cli-update). Main records the version each pty was
  // spawned on and pushes the installed one when the `claude` link moves.
  const [installedClaudeVersion, setInstalledClaudeVersion] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    Promise.resolve(window.operator.claudeVersion?.())
      .then((v) => { if (live && v !== undefined) setInstalledClaudeVersion(v) })
      .catch(() => { /* no reading: no restart offered */ })
    const off = window.operator.onClaudeVersion?.((v) => setInstalledClaudeVersion(v))
    return () => { live = false; off?.() }
  }, [])

  // MCP CONFIGURATION CHANGED UNDER A RUNNING LANE (lib/mcp-update). Main records each lane's servers
  // at spawn and pushes what the files name now when that moves, by terminal id.
  const [mcpNow, setMcpNow] = useState<Record<string, McpPrint | null>>({})
  const mcpNowRef = useRef(mcpNow)
  mcpNowRef.current = mcpNow
  useEffect(() => {
    let live = true
    Promise.resolve(window.operator.mcpServersNow?.())
      .then((p) => { if (live && p) setMcpNow(p) })
      .catch(() => { /* no reading: no restart offered */ })
    const off = window.operator.onMcpServers?.((p) => setMcpNow(p))
    return () => { live = false; off?.() }
  }, [])

  /** When auto-restart last found a lane serving a dev server (or could not read its ports), by
   *  terminal id. Such a lane is passed over for `DEV_SERVER_RECHECK_MS`. */
  const autoServingRef = useRef(new Map<string, number>())
  const installedClaudeVersionRef = useRef(installedClaudeVersion)
  installedClaudeVersionRef.current = installedClaudeVersion

  /** A tab as the restart decisions see it. Off refs, so the auto-restart timer reads the present.
   *  `session` is the whole tracked session, so `backgroundTasks` reaches `restartGate`. */
  const restartCandidateOf = useCallback((tab: TerminalTab): RestartCandidate => ({
    terminalId: tab.id,
    claudeVersion: tab.claudeVersion,
    mcpAuto: mcpAutoRestart(diffMcp(tab.mcpServers, mcpNowRef.current[tab.id])),
    devServer: servingRecently(autoServingRef.current.get(tab.id)),
    ended: tab.ended,
    session: sessionsRef.current.find((s) => s.terminalId === tab.id),
    pendingSubmission: owesSubmission(submitQueue, tab.id),
    resumable: !!(claudeIdOf(tab.id) ?? savedSessionsRef.current.find((s) => s.key === tab.key)?.claudeSessionId),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [])

  // WHAT A RESTART BY HAND WOULD STOP. For lanes with a restart offer only (a newer Claude Code or an
  // MCP change), the live port each one serves, read as the toolbar's chip reads the active lane's,
  // so the header, the menus and the palette can name the dev server the click would end.
  const restartOfferIds = useMemo(
    () => terminals.filter((t) => laneUpdate(t, installedClaudeVersion, mcpNow[t.id])).map((t) => t.id).join(' '),
    [terminals, installedClaudeVersion, mcpNow],
  )
  const [offerServerPorts, setOfferServerPorts] = useState<Readonly<Record<string, number>>>({})
  useEffect(() => {
    const ids = restartOfferIds ? restartOfferIds.split(' ') : []
    if (!ids.length) { setOfferServerPorts({}); return }
    let cancelled = false
    const load = async () => {
      const next: Record<string, number> = {}
      for (const id of ids) {
        try {
          // A port another lane claims is that lane's and survives this one ending.
          const port = (await window.operator.sessionPorts?.(id) ?? []).find((p) => p.attributed !== 'claimed')?.port
          if (port) next[id] = port
        } catch { /* not named; the count of background commands still is */ }
      }
      if (!cancelled) setOfferServerPorts((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    }
    void load()
    const iv = window.setInterval(() => { void load() }, 15_000)
    return () => { cancelled = true; window.clearInterval(iv) }
  }, [restartOfferIds])
  /** `stops 1 background command and the dev server on port 1428`, or null (lib/cli-update). */
  const restartStopsOf = (t: TerminalTab): string | null => restartStops(backgroundWork(restartCandidateOf(t)), offerServerPorts[t.id])

  // RESUME A LANE'S CONVERSATION IN PLACE: `--resume` with the launch args it had, into the same tab
  // slot. The restart onto a new Claude Code and the resume of a lane suspended while idle both come
  // through here, so there is one way a lane comes back. Not `handleCloseSession`, which completes
  // the lane's running tasks and removes its worktree; this does neither. The tab keeps its key,
  // slot, worktree, role, model and effort. Only the terminal id changes, so what is keyed on it
  // moves to the new id here: the active selection, terminal-stamped tasks, and a pending done
  // report. Dispatch resolves lanes through the tabs (`pickLaneTab`) and saved rows by Claude
  // session id, which `--resume` keeps. Null when nothing spawned; the tab is left as it was.
  const spawnInPlace = async (tab: TerminalTab, claudeSessionId: string, opts: { effort?: EffortLevel; initialPrompt?: string; cwd?: string; resumeInto?: string; moved?: { worktreeBranch: string; note: string } } = {}): Promise<TerminalTab | null> => {
    const project = projectsRef.current.find((p) => p.id === tab.projectId)
    const role = tab.roleId ? project?.roster?.find((r) => r.id === tab.roleId) : undefined
    const rc = remoteControlLaunch(project, tab.roleId)
    const effort = opts.effort ?? tab.effortLevel
    const launchOptions = restartLaunchOptions(
      { model: tab.model, effort, permissionMode: tab.permissionMode, projectId: tab.projectId, roleId: tab.roleId },
      claudeSessionId,
      {
        // `--append-system-prompt` belongs to the process, so the lane's note is sent again.
        orchestrationNote: [role && project?.roster ? orchestrationNote(project.name, role, project.roster, { busSlug: projectSlug(project) }) : undefined, opts.moved?.note].filter(Boolean).join('\n') || undefined,
        remoteControl: rc.remoteControl,
        remoteControlName: rc.remoteControlName,
        sessionName: project && tab.roleId ? laneBusName(project, tab.roleId, tab.fanIndex ?? 1) : undefined,
        initialPrompt: opts.initialPrompt,
      },
    )
    // `--resume` opens the conversation the CLI was in (`resumeInto`); the lane keeps its key.
    const result = await spawnLanePty(opts.cwd ?? tab.cwd, { ...launchOptions, laneKey: tab.key, ...(opts.resumeInto ? { resumeInto: opts.resumeInto } : {}) }, tab.id)
    if (!result) return null
    const next: TerminalTab = {
      ...tab,
      id: result.terminalId,
      cwd: result.cwd,
      worktreeBranch: opts.moved?.worktreeBranch ?? tab.worktreeBranch,
      effortLevel: effort,
      claudeVersion: result.claudeVersion ?? null,
      // A restart reads the files again: the new process has the servers they name now.
      mcpServers: result.mcpServers ?? null,
      ended: undefined,
      reattached: undefined,
      selfExited: undefined,
      idleSuspendedAt: undefined,
      resumeSessionId: undefined,
      resumeInto: undefined,
      quietSince: undefined,
    }
    setTerminals((prev) => replaceTab(prev, tab.id, next))
    // Now, not at the next render: a message joining this resume looks the lane up by key.
    terminalsRef.current = replaceTab(terminalsRef.current, tab.id, next)
    // Focus stays where it was: a lane on screen stays on screen, a background lane stays behind.
    setActiveTerminalId((cur) => (cur === tab.id ? next.id : cur))
    setActiveSessionId((cur) => (cur === `local-${tab.id}` ? `local-${next.id}` : cur))
    setProjects((prev) => prev.map((p) => {
      if (!p.tasks) return p
      const tasks = rekeyTasks(p.tasks, tab.id, next.id)
      return tasks === p.tasks ? p : { ...p, tasks: tasks as ProjectTask[] }
    }))
    const done = doneReportsRef.current[tab.id]
    if (done) {
      doneReportsRef.current[next.id] = done
      delete doneReportsRef.current[tab.id]
    }
    return next
  }

  // RESTART A LANE ONTO THE INSTALLED CLAUDE CODE: end its process and resume the same session in
  // place (`spawnInPlace`).
  const restartingRef = useRef(new Set<string>())
  /** Manual clicks that land during an automatic restart's port read (`PendingManualRestarts`). */
  const pendingManualRef = useRef(new PendingManualRestarts())

  /** AT THE MOMENT OF ACTING, for an automatic restart: does the automatic rule still pick this
   *  lane (between turns, no background work, still out of date or with an MCP change it may take),
   *  and is nothing serving on its ports? The port read is the one suspend makes
   *  (lib/idle-suspend `servesDevServer`): it catches a server the transcript does not count. A
   *  lane found serving, or whose ports cannot be read, is passed over for `DEV_SERVER_RECHECK_MS`.
   *  The rule is read again after the port read, since a turn can start meanwhile. Marked in flight
   *  during the read, so the tick does not pick another lane at the same time.
   *
   *  A manual Restart clicked during the read is kept (`pendingManualRef`) and wins: the answer is
   *  then `{ manual }`, whatever the read found, and the caller runs it as the person's restart. */
  const autoRestartStillWanted = async (terminalId: string): Promise<boolean | { manual: { held: boolean } }> => {
    const picks = () => {
      const tab = terminalsRef.current.find((t) => t.id === terminalId)
      return !!tab && !restartingRef.current.has(terminalId)
        && pickAutoRestart([restartCandidateOf(tab)], installedClaudeVersionRef.current, false) === terminalId
    }
    if (!picks()) return false
    restartingRef.current.add(terminalId)
    pendingManualRef.current.begin(terminalId)
    let serving: boolean | undefined
    try { serving = servesDevServer(await window.operator.sessionPorts?.(terminalId) ?? []) } catch { serving = undefined }
    restartingRef.current.delete(terminalId)
    const manual = pendingManualRef.current.settle(terminalId)
    if (serving !== false) autoServingRef.current.set(terminalId, Date.now())
    else autoServingRef.current.delete(terminalId)
    if (manual) return { manual }
    return serving === false && picks()
  }
  //
  // `held` (review M3): the person restarts a lane that holds Operator's writes, from the lane menu,
  // because its prompt never closes (a descriptor stuck at `waiting`). The between-turns rule is
  // waived for it, and what is queued for the old pty is moved to the resumed one instead of being
  // dropped; it is held there too until that lane's state is known and typeable. Only while the
  // lane's session itself holds typing (review 2 N2): a hold only the queue or main has comes with a
  // lane that is working, and the restart would end its turn. The divert wakes messages parked on
  // the prompt, so they move too; the resumed lane gets their text only, and a note names what was
  // left behind.
  //
  // `auto`: the auto-restart tick picked it. The tick's reading may be up to a tick old, so the whole
  // automatic rule is checked again here (`autoRestartStillWanted`), with the lane's ports.
  //
  // A manual click while that port read is in flight is not dropped (review #3708 L1): it is kept,
  // and when the read settles this call goes on as the person's restart, with the same checks as
  // any click, and the automatic one stands down. No await between those checks and the restart.
  const handleRestartLane = useCallback(async (terminalId: string, opts?: { held?: boolean; auto?: boolean }) => {
    let askedHeld = !!opts?.held
    if (opts?.auto) {
      const wanted = await autoRestartStillWanted(terminalId)
      if (!wanted) return
      if (wanted !== true) askedHeld = wanted.manual.held
    } else if (pendingManualRef.current.defer(terminalId, askedHeld)) {
      return
    }
    const tab = terminalsRef.current.find((t) => t.id === terminalId)
    if (!tab || tab.ended || restartingRef.current.has(terminalId)) return
    const session = sessionsRef.current.find((s) => s.terminalId === terminalId)
    // Re-checked at the moment of acting: a turn can start between drawing the button and the click.
    const held = askedHeld && heldRestartOffered(session, submitQueue.mainHold(terminalId), Date.now())
    if (!held && !canRestartLane(session, owesSubmission(submitQueue, terminalId))) return
    const savedRow = savedSessionsRef.current.find((s) => s.key === tab.key)
    const claudeSessionId = claudeIdOf(terminalId) ?? savedRow?.claudeSessionId
    if (!claudeSessionId) return // nothing to resume; a restart would open a blank session
    // After `/clear` or `/resume` the CLI is in another conversation; the restart reopens that one.
    const resumeInto = claudeIdOf(terminalId) ? resumeIntoOf(terminalId) : savedRow?.resumeInto
    // The live effort first, as the toolbar reads it: a mid-session `/effort` is what the lane runs.
    const effort = (session?.effort as EffortLevel | undefined) ?? tab.effortLevel

    restartingRef.current.add(terminalId)
    restartedFromRef.current.add(terminalId)
    // Messages owed to the old pty, taken out of its held chain before the kill.
    const moved: Array<{ text: string; dropped?: string }> = []
    if (held) {
      submitQueue.divert(
        terminalId,
        (text, o) => { moved.push({ text, dropped: droppedByDivert(o) }) },
        (text) => noteDraftDroppedRef.current(tab, text, 'restarted'),
      )
    }
    try {
      await window.operator.terminalKill(terminalId)
      // The resumed CLI starts with an empty composer. Also cleared on the exit event; done here
      // too in case that event is lost.
      clearUnsentInput(terminalId)
      const next = await spawnInPlace(tab, claudeSessionId, { effort, resumeInto })
      if (held) {
        submitQueue.divert(terminalId, undefined)
        for (const { text, dropped } of moved.splice(0)) {
          if (!next) { reportUndeliveredRef.current(terminalId, text, 'ended', tab); continue }
          void submitQueue.submit(next.id, text)
          if (dropped) noteDroppedRef.current(tab, text, dropped, 'restarted')
        }
      }
      if (!next) {
        // The old process is gone and nothing replaced it. Leave the tab in the state any exited
        // lane is in; its saved row is untouched, so it can still be resumed.
        setTerminals((prev) => prev.map((t) => (t.id === terminalId ? { ...t, ended: true } : t)))
        pushToast({ about: { terminalId }, kind: 'error', text: 'Restart failed', detail: 'The lane ended but did not start again. It can still be resumed from its project.' })
        return
      }
      submitQueue.busy(terminalId, false)
    } catch (e) {
      console.warn('Lane restart failed:', e)
      pushToast({ about: { terminalId }, kind: 'error', text: 'Restart failed', detail: String(e) })
      if (held) {
        submitQueue.divert(terminalId, undefined)
        for (const { text } of moved.splice(0)) reportUndeliveredRef.current(terminalId, text, 'ended', tab)
      }
    } finally {
      restartingRef.current.delete(terminalId)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pushToast])

  // ── SUSPENDING IDLE LANES (lib/idle-suspend) ──────────────────────────────────────────────────
  //
  // A lane idle or waiting past the Tuning setting has its CLI ended to free memory. The tab stays,
  // marked suspended; focus, typing, a dispatch or a reply resumes it in place with `--resume`.

  /** Tell main which lanes are suspended, so last-run.json restores them suspended. */
  const reportedSuspendedRef = useRef('')
  const reportSuspended = useCallback(async (tabs: readonly TerminalTab[]) => {
    const list = tabs.filter((t) => t.idleSuspendedAt).map((t) => ({ key: t.key, at: t.idleSuspendedAt! }))
    const ser = JSON.stringify(list)
    if (ser === reportedSuspendedRef.current) return
    reportedSuspendedRef.current = ser
    try { await window.operator.setSuspendedLanes?.(list) } catch (e) { console.warn('[lanes] could not record suspended lanes', e) }
  }, [])

  /** Every session the rail lists, suspended lanes included, for the lifecycle tick. */
  const sidebarSessionsRef = useRef<AgentSession[]>([])
  /** Lanes whose suspend is in flight, between the decision and the kill. */
  const suspendingRef = useRef(new Set<string>())

  /** End an idle lane's CLI and keep its tab. The caller decided it is eligible; the parts that can
   *  change between that decision and now are checked again here, and once more right before the
   *  kill.
   *
   *  NO RESUME BEFORE THE KILL HAS SETTLED (review M4, N1). Routing reads a suspended tab as "wake
   *  it", so the tab reads as suspended only once the last re-check has passed, and from then the
   *  lane's gate is held until the kill returns: a message routed during the kill waits there and
   *  then resumes the lane with it, rather than starting a second CLI beside the dying one or being
   *  typed into it. A message already queued for the old pty is diverted into the same wake. A kill
   *  that fails leaves the lane running and not suspended, and what waited is typed into it. */
  const suspendLane = useCallback(async (terminalId: string, why: string, eligible?: () => boolean, opts?: { byHand?: boolean }): Promise<boolean> => {
    const tab = terminalsRef.current.find((t) => t.id === terminalId)
    if (!tab || tab.ended || restartingRef.current.has(terminalId) || suspendingRef.current.has(terminalId)) return false
    const claudeSessionId = claudeIdOf(terminalId)
    if (!claudeSessionId) return false
    // The conversation it wakes into: the one its CLI is in now (review F1, `/clear`).
    const resumeInto = resumeIntoOf(terminalId)
    const session = sessionsRef.current.find((s) => s.terminalId === terminalId)
    const stillIdle = () => terminalsRef.current.some((t) => t.id === terminalId && !t.ended)
      && canRestartLane(sessionsRef.current.find((s) => s.terminalId === terminalId), owesSubmission(submitQueue, terminalId))
      && !hasUnsentInput(terminalId)
      && !awaitingReadyRef.current.get(terminalId)
      // The lane being looked at is kept, unless the person suspends it themselves (the lane menu).
      && (!!opts?.byHand || terminalId !== activeTerminalIdRef.current)
      // The pass's full decision on fresh state (review M1): background tasks, subagents, a dev
      // server, held deliveries, a release or another end of the lane in flight.
      && (eligible?.() ?? true)
    if (!stillIdle()) return false
    const now = Date.now()
    const quiet = quietFor({ lastActivityAt: session?.lastActivityAt, lastKeystrokeAt: lastKeystrokeAt(terminalId), spawnedAt: spawnedAtRef.current.get(terminalId) }, now)
    const withSuspended = (list: readonly TerminalTab[]) => list.map((t): TerminalTab => (t.id === terminalId ? {
      ...t,
      ended: true,
      idleSuspendedAt: new Date(now).toISOString(),
      quietSince: quiet === undefined ? undefined : new Date(now - quiet).toISOString(),
      resumeSessionId: claudeSessionId,
      resumeInto,
      // The live effort, so a mid-session `/effort` survives the resume.
      effortLevel: (session?.effort as EffortLevel | undefined) ?? t.effortLevel,
    } : t))
    const withLive = (list: readonly TerminalTab[]) => list.map((t): TerminalTab => (t.id === terminalId
      ? { ...t, ended: false, idleSuspendedAt: undefined, quietSince: undefined, resumeSessionId: undefined, resumeInto: undefined }
      : t))
    suspendingRef.current.add(terminalId)
    // The lane's gate, held from the moment the tab reads as suspended until the kill settles.
    let release: (() => void) | undefined
    let outcome: Awaited<ReturnType<typeof runSuspend>>
    try {
      outcome = await runSuspend({
        stillIdle,
        report: (withThisLane) => reportSuspended(withThisLane ? withSuspended(terminalsRef.current) : terminalsRef.current),
        // Its exit is not the lane finishing: no tasks completed, no exit bookkeeping (onTerminalExit).
        guardExit: (on) => { if (on) restartedFromRef.current.add(terminalId); else restartedFromRef.current.delete(terminalId) },
        kill: () => window.operator.terminalKill(terminalId),
        markSuspended: () => {
          release = laneGateRef.current.hold(tab.key)
          submitQueue.busy(terminalId, false)
          // Owed to the old pty and not typed yet: it wakes the lane instead (review N1).
          submitQueue.divert(terminalId, (text, o) => {
            const dropped = droppedByDivert(o)
            void wakeLaneRef.current({ id: terminalId, key: tab.key }, text)
              .then((next) => {
                if (!next || next === 'timed-out') reportUndeliveredRef.current(terminalId, text, next ? 'waited' : 'resume', tab)
                else if (dropped) noteDroppedRef.current(tab, text, dropped, 'resumed')
              })
          }, (text) => noteDraftDroppedRef.current(tab, text, 'suspended'))
          // Suspended by hand, it stays suspended while it is on screen (review T1).
          if (opts?.byHand) suspendedByHandRef.current.add(tab.key)
          terminalsRef.current = withSuspended(terminalsRef.current)
          setTerminals((prev) => withSuspended(prev))
        },
        unmarkSuspended: () => {
          suspendedByHandRef.current.delete(tab.key)
          submitQueue.divert(terminalId, undefined)
          terminalsRef.current = withLive(terminalsRef.current)
          setTerminals((prev) => withLive(prev))
        },
      })
    } finally {
      suspendingRef.current.delete(terminalId)
      release?.()
    }
    if (outcome === 'kill-failed') console.warn('[lanes] suspend: kill failed; the lane stays running')
    if (outcome !== 'suspended') return false
    const name = projectsRef.current.find((p) => p.id === tab.projectId)?.roster?.find((r) => r.id === tab.roleId)?.name ?? tab.roleId ?? tab.key
    console.info(`[lanes] suspended ${name} ${why}`)
    return true
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportSuspended])

  /** Keys of suspended lanes being resumed, for the pane's "Resuming…". */
  const [wakingKeys, setWakingKeys] = useState<ReadonlySet<string>>(() => new Set())
  /** Suspended lanes whose wake gave up on the gate (review R3-2), for the pane; `true` when a
   *  message was dropped with it. Cleared by a click and by a resume that comes back. */
  const [stalledKeys, setStalledKeys] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  /** Lanes whose resume failed. Focus does not retry them on its own; a click or a message does. */
  const wakeFailedRef = useRef(new Set<string>())
  /** Lanes the person suspended from the lane menu, by key. Focus does not resume them either
   *  (`wakesOnFocus`, review T1): a click or a key in the pane does, or a message. */
  const suspendedByHandRef = useRef(new Set<string>())

  /** Start a suspended lane's CLI again, in its tab. `first` is its opening prompt. */
  const resumeSuspended = async (terminalId: string, first?: string): Promise<TerminalTab | null> => {
    const tab = terminalsRef.current.find((t) => t.id === terminalId)
    if (!tab?.idleSuspendedAt || !tab.resumeSessionId) return null
    const name = projectsRef.current.find((p) => p.id === tab.projectId)?.roster?.find((r) => r.id === tab.roleId)?.name ?? tab.roleId ?? 'The lane'
    setWakingKeys((prev) => new Set(prev).add(tab.key))
    try {
      // NOTHING TO RESUME (QA D2): a lane suspended before its first turn, by a build without the
      // suspend tick's transcript rule. `--resume` would print "No conversation found" and exit.
      if (await hasConversation(tab.resumeInto ?? tab.resumeSessionId, tab.projectId) === false) {
        wakeFailedRef.current.add(tab.key)
        pushToast({ about: { terminalId: tab.id, projectId: tab.projectId, roleId: tab.roleId }, kind: 'error', text: `Could not resume ${name}`, detail: 'It was suspended before its first turn, so there is no conversation to resume. It stays suspended; close it and start the lane again.' })
        return null
      }
      // The worktree is kept while suspended, but a person can still remove it. A worktree lane is
      // put back on its branch, as a restore does.
      let cwd = tab.cwd
      let moved: { worktreeBranch: string; note: string } | undefined
      const gone = (await window.operator.pathExists?.(tab.cwd).catch(() => true)) === false
      if (gone) {
        const made = tab.worktreeBranch && tab.sourceCwd
          ? await window.operator.worktreeCreate(tab.sourceCwd, tab.worktreeBranch, tab.roleId)
          : null
        if (!made || 'error' in made) {
          wakeFailedRef.current.add(tab.key)
          pushToast({ about: { terminalId: tab.id, projectId: tab.projectId, roleId: tab.roleId }, kind: 'error', text: `Could not resume ${name}`, detail: `Its folder ${tab.cwd} is gone and could not be rebuilt. It stays suspended.` })
          return null
        }
        cwd = made.path
        if (made.note) {
          moved = { worktreeBranch: made.branch, note: made.note }
          pushToast(newBranchToast(made.note, tab.projectId, tab.roleId))
        }
      }
      const next = await spawnInPlace(tab, tab.resumeSessionId, { initialPrompt: first, cwd, resumeInto: tab.resumeInto, moved })
      if (!next) {
        wakeFailedRef.current.add(tab.key)
        pushToast({ about: { terminalId: tab.id, projectId: tab.projectId, roleId: tab.roleId }, kind: 'error', text: `Could not resume ${name}`, detail: 'Its CLI did not start. It stays suspended; open it to try again.' })
        return null
      }
      wakeFailedRef.current.delete(tab.key)
      suspendedByHandRef.current.delete(tab.key)
      setStalledKeys((prev) => { if (!prev.has(tab.key)) return prev; const n = new Map(prev); n.delete(tab.key); return n })
      // The old id stays in `restartedFromRef` for good (review M4): its exit event can still be
      // on its way, and ids are not reused within a run.
      // Watched until its transcript moves: a `--resume` that exits on its own right away did not
      // come back, and its exit must not complete the lane's tasks (`failedResume`).
      resumeWatchRef.current.set(next.id, {
        spawnedAt: spawnedAtRef.current.get(next.id) ?? Date.now(),
        message: first,
        back: { suspendedAt: tab.idleSuspendedAt, claudeSessionId: tab.resumeSessionId, resumeInto: tab.resumeInto, quietSince: tab.quietSince },
      })
      return next
    } catch (e) {
      wakeFailedRef.current.add(tab.key)
      pushToast({ about: { terminalId: tab.id, projectId: tab.projectId, roleId: tab.roleId }, kind: 'error', text: `Could not resume ${name}`, detail: String(e) })
      return null
    } finally {
      setWakingKeys((prev) => { const n = new Set(prev); n.delete(tab.key); return n })
    }
  }
  const resumeSuspendedRef = useRef(resumeSuspended)
  resumeSuspendedRef.current = resumeSuspended

  const wakerRef = useRef<LaneWaker<TerminalTab> | null>(null)
  if (!wakerRef.current) {
    wakerRef.current = new LaneWaker<TerminalTab>({
      resume: (terminalId, first) => resumeSuspendedRef.current(terminalId, first),
      ready: (tab) => whenLaneReady(tab.id),
      submit: (tab, text) => { void submitQueue.submit(tab.id, text) },
    })
  }

  /** Keys typed at a suspended pane, per lane key: the latest text the overlay handed over. */
  const heldKeysRef = useRef(new HeldKeys())
  /** Type what was held at the overlay into the resumed lane's composer, once it is ready, and
   *  unsent (lib/idle-suspend `typeHeldKeys`). Through the submit queue's chain, behind any message
   *  already waiting on the lane (review N3). */
  const typeHeldKeysInto = (key: string, terminalId: string) => {
    void typeHeldKeys(heldKeysRef.current, key, terminalId, () => whenLaneReady(terminalId), (text, onWrite) => submitQueue.draft(terminalId, text, onWrite))
  }

  /** Resume the lane `tab` names (by key, since a resume changes its id) and deliver `message`. A
   *  lane already back takes the message once it is ready; a lane gone takes nothing. While its
   *  suspend is killing the old CLI, or it is being closed, the wake waits and then looks again
   *  (review N1, N2): after a close there is no tab, and it resolves null. */
  const wakeNow = (ref: Pick<TerminalTab, 'id' | 'key'>, message?: string): Promise<TerminalTab | null> => {
    const waker = wakerRef.current!
    if (waker.waking(ref.key)) return waker.wake(ref.key, ref.id, message)
    const tab = terminalsRef.current.find((t) => t.key === ref.key)
    if (tab?.idleSuspendedAt) return waker.wake(tab.key, tab.id, message)
    if (!tab || tab.ended) return Promise.resolve(null)
    if (message) void submitWhenReady(tab.id, message)
    return Promise.resolve(tab)
  }
  // Capped (review R3-2): a kill, close or removal that hangs used to hold every message to the
  // lane with no sign. Past the cap the wake does nothing; the pane says so, and a caller holding a
  // message reports it undelivered.
  wakeLaneRef.current = (ref, message) => laneGateRef.current.after(ref.key, () => wakeNow(ref, message), () => {
    // Only while the lane still has a pane; a lane closed meanwhile has nowhere to say it.
    if (terminalsRef.current.some((t) => t.key === ref.key)) {
      setStalledKeys((prev) => new Map(prev).set(ref.key, !!message || prev.get(ref.key) === true))
    }
    return 'timed-out' as const
  })

  // AUTO-RESTART, on unless switched off in Preferences (read per tick, so the switch applies at
  // once). For a new Claude Code, and for MCP servers added or edited since a lane started (not one
  // that needs approval, not a removal: lib/mcp-update `mcpAutoRestart`). One lane per tick, never
  // while another restart is in flight, never a lane mid-turn or blocked on a permission prompt —
  // `pickAutoRestart` owns all of that.
  useEffect(() => {
    if (!reattachDone) return
    const tick = () => {
      if (!autoRestartEnabled()) return
      const lane = pickAutoRestart(terminalsRef.current.map(restartCandidateOf), installedClaudeVersion, restartingRef.current.size > 0)
      if (lane) void handleRestartLane(lane, { auto: true })
    }
    tick()
    const timer = window.setInterval(tick, AUTO_RESTART_TICK_MS)
    return () => window.clearInterval(timer)
  }, [installedClaudeVersion, reattachDone, restartCandidateOf, handleRestartLane])

  // THE SUSPEND TICK. The decision is lib/idle-suspend's; this gathers what it needs and acts. It
  // ticks on a timer because the input is time passing: a lane goes idle by nothing happening.
  // The setting is read per tick, so Off applies at once. The ports are read only for lanes that
  // passed every other rule, and the suspends run one after another.
  const suspendLaneRef = useRef(suspendLane)
  suspendLaneRef.current = suspendLane

  /** A lane as the suspend rules see it now. `suspending`: its own suspend in progress counts as in
   *  flight, which it does when planning and not for the re-check inside that suspend. Its ports
   *  are not read here. */
  const suspendCandidate = (tab: TerminalTab, now: number, suspending: boolean): SuspendCandidate => {
    const session = sessionsRef.current.find((x) => x.terminalId === tab.id && x.status !== 'ended')
    const project = projectsRef.current.find((p) => p.id === tab.projectId)
    return {
      terminalId: tab.id,
      roleId: tab.roleId,
      phase: session?.phase,
      ended: tab.ended,
      lastActivityAt: session?.lastActivityAt,
      lastKeystrokeAt: lastKeystrokeAt(tab.id),
      // A resume writes no record: without its spawn time, a lane resumed by focus read as
      // quiet for as long as it had been suspended (review H1).
      spawnedAt: spawnedAtRef.current.get(tab.id),
      focused: tab.id === activeTerminalIdRef.current,
      unsentInput: hasUnsentInput(tab.id),
      pendingSubmission: owesSubmission(submitQueue, tab.id),
      awaitingDelivery: awaitingReadyRef.current.get(tab.id),
      heldDeliveries: heldDeliveriesFor(project?.dispatches, tab.roleId, now),
      backgroundTasks: session?.backgroundTasks,
      activeSubagents: session?.activeSubagents,
      usageLimitAt: session?.usageLimitAt,
      // A startup screen is a dialog too (review 2 N1): suspending the lane would end it unanswered.
      dialogOpen: session?.dialogOpen || session?.startupScreen,
      released: !!tab.releasedWorktree || isReleased(tab, pendingReleasesRef.current),
      resumable: !!claudeIdOf(tab.id),
      // Read below for the lanes that pass every earlier rule; once a turn is seen it stays seen.
      conversation: conversationSeenRef.current.has(claudeIdOf(tab.id) ?? '') ? true : undefined,
      inFlight: restartingRef.current.has(tab.id) || retiringRef.current.has(tab.id) || (suspending && suspendingRef.current.has(tab.id))
        || laneGateRef.current.busy(tab.key)
        || launchInFlightRef.current.has(`${tab.projectId}:${tab.roleId}`)
        || launchingLanesRef.current.has(`${tab.projectId}:${tab.roleId}`),
    }
  }
  /** Does the lane serve a dev server? Undefined when the port read failed: an unknown lane is kept. */
  const readDevServer = async (terminalId: string): Promise<boolean | undefined> => {
    try { return servesDevServer(await window.operator.sessionPorts?.(terminalId) ?? []) } catch { return undefined }
  }

  /** Every lane that may be suspended now under `threshold`, quietest first, at most `limit`. The
   *  transcript and the ports are read only for lanes that passed every other rule. */
  const suspendableLanes = async (threshold: IdleThreshold, limit: number): Promise<SuspendCandidate[]> => {
    const now = Date.now()
    const lanes: SuspendCandidate[] = terminalsRef.current.map((tab) => suspendCandidate(tab, now, true))
    // A lane never given a turn has nothing for `--resume` to open (QA D2). A read that fails
    // leaves it unknown, and an unknown lane is kept.
    const unread = needsConversationCheck(lanes, now, threshold)
    if (unread.length) {
      try {
        const rows = unread.flatMap((l) => {
          const id = claudeIdOf(l.terminalId)
          return id ? [{ id, projectId: terminalsRef.current.find((t) => t.id === l.terminalId)?.projectId }] : []
        })
        const have = await window.operator.conversationsWithTurn?.(rows)
        if (have) {
          for (const id of have.turn) conversationSeenRef.current.add(id)
          const none = new Set(have.none)
          // An id main could not look for where the lane writes stays unknown, and is kept.
          for (const lane of unread) {
            const id = claudeIdOf(lane.terminalId) ?? ''
            lane.conversation = conversationSeenRef.current.has(id) ? true : none.has(id) ? false : undefined
          }
        }
      } catch { /* kept */ }
    }
    for (const lane of needsPortCheck(lanes, now, threshold)) lane.devServer = await readDevServer(lane.terminalId)
    return planSuspends(lanes, Date.now(), threshold, limit)
  }
  const suspendableLanesRef = useRef(suspendableLanes)
  suspendableLanesRef.current = suspendableLanes
  const suspendFreshRef = useRef({ suspendCandidate, readDevServer })
  suspendFreshRef.current = { suspendCandidate, readDevServer }

  /** SUSPEND BY HAND, from the lane menu (lifecycle audit task 9, approved 2026-10-24). The only
   *  manual stop used to be Close, which forgets the conversation. This ends the CLI and keeps the
   *  tab and the thread, as the idle pass does, under the same rules at the `now` threshold: the
   *  quiet time is dropped and "you are looking at it" is lifted, since the person asked. Every
   *  other rule holds (between turns, nothing owed, no unsent text, no background work, no dev
   *  server, a turn to resume), and a refusal says which. */
  const laneSuspendCandidate = (tab: TerminalTab, suspending: boolean): SuspendCandidate =>
    ({ ...suspendFreshRef.current.suspendCandidate(tab, Date.now(), suspending), focused: false })
  /** Whether the lane menu offers Suspend: the rules that can be read now, with the transcript and
   *  ports, which need a read, taken as passing. The click checks them. */
  const canSuspendByHand = (tab: TerminalTab): boolean => !tab.ended
    && suspendDecision({ ...laneSuspendCandidate(tab, true), conversation: true, devServer: false }, Date.now(), 'now').suspend
  const suspendByHand = async (terminalId: string, name: string): Promise<void> => {
    const tab = terminalsRef.current.find((t) => t.id === terminalId)
    if (!tab) return
    const lane = laneSuspendCandidate(tab, true)
    const cid = claudeIdOf(terminalId)
    if (lane.conversation === undefined && cid) {
      try {
        const have = await window.operator.conversationsWithTurn?.([{ id: cid, projectId: tab.projectId }])
        if (have?.turn.includes(cid)) { conversationSeenRef.current.add(cid); lane.conversation = true }
        else if (have?.none.includes(cid)) lane.conversation = false
      } catch { /* unknown, and an unknown lane is kept */ }
    }
    const fresh = (id: string) => {
      const t = terminalsRef.current.find((x) => x.id === id)
      return t ? laneSuspendCandidate(t, false) : undefined
    }
    let skipped = ''
    const done = await suspendPlanned({
      planned: [lane],
      threshold: 'now',
      fresh,
      readDevServer: suspendFreshRef.current.readDevServer,
      suspend: (id, eligible) => suspendLaneRef.current(id, 'by hand', eligible, { byHand: true }),
      onSkip: (_id, why) => { skipped = why },
    })
    if (done) return
    const now = fresh(terminalId)
    const why = skipped || (now
      ? suspendDecision({ ...now, conversation: now.conversation ?? lane.conversation, devServer: await suspendFreshRef.current.readDevServer(terminalId) }, Date.now(), 'now').why
      : 'not running')
    pushToast({ about: { terminalId }, text: `${name} keeps running`, detail: `Not suspended: ${why}.` })
  }
  /** The running lanes for the Tuning page's Memory section: a name, and the idle rules' own reason
   *  each is still running at the configured threshold. Read from refs at each call. */
  const memoryLanes = (): MemoryLaneInfo[] => {
    const now = Date.now()
    const minutes = getIdleSuspendMinutes()
    return terminalsRef.current.filter((t) => !t.ended && !t.idleSuspendedAt).map((tab) => {
      const session = sessionsRef.current.find((x) => x.terminalId === tab.id && x.status !== 'ended')
      const project = projectsRef.current.find((p) => p.id === tab.projectId)
      const d = suspendDecision(suspendFreshRef.current.suspendCandidate(tab, now, false), now, minutes * 60_000)
      const eligible = d.suspend || ('checkPorts' in d && d.checkPorts) || ('checkConversation' in d && d.checkConversation)
      return {
        terminalId: tab.id,
        name: session ? sessionLabel({ session, role: roleOfRef.current(session), customName: customNamesRef.current[session.id], fallback: tab.roleId ?? 'Session' }) : tab.roleId ?? 'Session',
        project: project?.name ?? '',
        kept: eligible ? 'idle long enough; it is suspended on the next pass unless it serves a dev server' : d.why,
        canSuspend: canSuspendByHand(tab),
      }
    })
  }
  const memoryLanesRef = useRef(memoryLanes)
  memoryLanesRef.current = memoryLanes
  const suspendByHandRef = useRef(suspendByHand)
  suspendByHandRef.current = suspendByHand
  const canSuspendByHandRef = useRef(canSuspendByHand)
  canSuspendByHandRef.current = canSuspendByHand

  /** The suspend pass in progress, timed or under memory pressure. One at a time: the timed tick
   *  skips while one runs, and a pressure pass waits for it. */
  const suspendPassRef = useRef<Promise<number> | null>(null)
  /** Suspend every lane `threshold` allows, at most `limit`, one after another, each judged again
   *  on fresh state right before its kill (lib/idle-suspend `suspendPlanned`). Resolves to how many
   *  were. Every step is capped (review L2), so a hung IPC call cannot hold the lock for good. */
  const runSuspendPass = useCallback(async (threshold: IdleThreshold, limit: number, why: string): Promise<number> => {
    while (suspendPassRef.current) await suspendPassRef.current.catch(() => 0)
    const pass = (async () => {
      const planned = await withCap(suspendableLanesRef.current(threshold, limit), SUSPEND_STEP_CAP_MS)
      if (planned === 'timed-out') {
        console.warn(`[lanes] suspend pass: reading the lanes took longer than ${SUSPEND_STEP_CAP_MS / 1000} s; nothing suspended`)
        return 0
      }
      const { suspendCandidate: candidate, readDevServer: ports } = suspendFreshRef.current
      return suspendPlanned({
        planned,
        threshold,
        fresh: (terminalId) => {
          const tab = terminalsRef.current.find((t) => t.id === terminalId)
          return tab ? candidate(tab, Date.now(), false) : undefined
        },
        readDevServer: ports,
        suspend: (terminalId, eligible) => suspendLaneRef.current(terminalId, why, eligible),
        onSkip: (terminalId, skipped) => console.warn(`[lanes] suspend of ${terminalId} ${skipped}`),
      })
    })()
    suspendPassRef.current = pass
    try { return await pass } finally { if (suspendPassRef.current === pass) suspendPassRef.current = null }
  }, [])

  useEffect(() => {
    if (!savedHydrated || !reattachDone) return
    const tick = () => {
      const minutes = getIdleSuspendMinutes()
      if (minutes <= 0 || suspendPassRef.current) return
      void runSuspendPass(minutes * 60_000, 2, `after ${minutes} min idle`)
    }
    const timer = window.setInterval(tick, 60_000)
    return () => window.clearInterval(timer)
  }, [savedHydrated, reattachDone, runSuspendPass])

  // MEMORY PRESSURE (lib/memory-pressure). Main pushes the kernel's level when it changes; the
  // banner shows above normal. "Suspend idle lanes" suspends what lib/idle-suspend allows with
  // the quiet-time rule dropped; at critical the same pass runs without asking, unless idle
  // suspension is Off in Tuning.
  const [pressure, dispatchPressure] = useReducer(reducePressure, NORMAL_BANNER)
  /** Lanes the button would suspend now; undefined while it is being read. */
  const [pressureEligible, setPressureEligible] = useState<number | undefined>(undefined)
  /** Pressure passes asked for and not finished (review L3): the button reads busy until all are. */
  const pressurePendingRef = useRef(0)
  const [pressureBusy, setPressureBusy] = useState(false)
  useEffect(() => {
    let live = true
    Promise.resolve(window.operator.memoryPressure?.())
      .then((p) => { if (live && p) dispatchPressure({ type: 'level', level: p.level, at: Date.now() }) })
      .catch(() => { /* no reading yet; the next change is pushed */ })
    const off = window.operator.onMemoryPressure?.((p) => dispatchPressure({ type: 'level', level: p.level, at: Date.now() }))
    return () => { live = false; off?.() }
  }, [])

  const readPressureEligible = useCallback(async () => {
    try { setPressureEligible((await suspendableLanesRef.current('now', Infinity)).length) } catch { setPressureEligible(undefined) }
  }, [])
  const pressureShown = bannerVisible(pressure)
  useEffect(() => {
    if (!pressureShown || !reattachDone) { setPressureEligible(undefined); return }
    void readPressureEligible()
    const timer = window.setInterval(() => { void readPressureEligible() }, PRESSURE_RECHECK_MS)
    return () => window.clearInterval(timer)
  }, [pressureShown, reattachDone, readPressureEligible])

  /** `limit`: the button suspends at most the count it showed, quietest first (review L4); a lane
   *  that went quiet since the count was read waits for the next look. */
  const suspendUnderPressure = useCallback(async (why: string, limit = Infinity) => {
    pressurePendingRef.current++
    setPressureBusy(true)
    try {
      const n = await runSuspendPass('now', limit, why)
      dispatchPressure({ type: 'suspended', count: n })
    } finally {
      if (--pressurePendingRef.current === 0) setPressureBusy(false)
      void readPressureEligible()
    }
  }, [runSuspendPass, readPressureEligible])

  // CRITICAL: suspend without asking, at once and again every PRESSURE_RECHECK_MS while it lasts.
  // The Tuning setting is read per pass, so turning it Off stops the next one.
  useEffect(() => {
    if (pressure.level !== 4 || !savedHydrated || !reattachDone) return
    const pass = () => {
      // Not queued behind a pressure pass already asked for (review L3): that one re-plans anyway.
      if (!autoSuspendAllowed(4, getIdleSuspendMinutes()) || pressurePendingRef.current > 0) return
      void suspendUnderPressure('because memory is critically low')
    }
    pass()
    const timer = window.setInterval(pass, PRESSURE_RECHECK_MS)
    return () => window.clearInterval(timer)
  }, [pressure.level, savedHydrated, reattachDone, suspendUnderPressure])

  // FOCUS RESUMES. Opening a suspended lane (rail, roster, ⌘1-9, a toast) starts it again. A lane
  // whose resume failed is left for a click, so a broken one does not retry on every render. So is
  // one suspended by hand: it is the lane on screen when it is suspended (review T1).
  useEffect(() => {
    if (!reattachDone) return
    const tab = terminals.find((t) => t.id === activeTerminalId)
    if (!tab || !wakesOnFocus(tab, wakeFailedRef.current, suspendedByHandRef.current)) return
    void wakeLaneRef.current(tab)
  }, [activeTerminalId, terminals, reattachDone])

  // TASK-SCOPED LANES: a lane that has finished stops holding a pty.
  //
  // The decision is entirely in lib/lane-lifecycle (pure, tested); this is the side effect. It
  // ticks on a timer rather than on state, because the interesting input is the PASSAGE of time —
  // a lane goes quiet by nothing happening, so there is no render to react to.
  //
  // WHAT IT CANNOT DO IS INVENT A COMPLETION. Only two things put a lane on this path: an
  // explicit `operator__task_status(id,'done')` (`doneReportsRef`), or the long went-quiet
  // backstop, which closes on different terms and labels its work `abandoned`. Idle alone is
  // never enough — see the `waiting`/`idle` guard, the one the brief calls out as the one that
  // will bite.
  useEffect(() => {
    if (!savedHydrated || !reattachDone) return
    const tick = () => {
      const policy = laneClosePolicy()
      if (policy.keepWarmMs <= 0) return // auto-close off
      const lanes: LaneSnapshot[] = terminalsRef.current.map((tab) => {
        const session = sessionsRef.current.find((s) => s.terminalId === tab.id)
        // A lane suspended while idle has no tracked session; its tab holds the conversation id.
        const claudeId = claudeIdOf(tab.id) ?? (tab.idleSuspendedAt ? tab.resumeSessionId : undefined)
        // OPEN WORK = tasks IN FLIGHT, not the whole backlog. A lane's queued tasks are not
        // being worked on and are picked up again by the launch path when it comes back, so
        // counting them would pin a lane open for a backlog nobody is touching.
        const project = projectsRef.current.find((p) => p.id === tab.projectId)
        const openWork = (project?.tasks ?? []).filter((t) => (
          t.status === 'running' && (
            (!!claudeId && t.claudeSessionId === claudeId)
            || (!!tab.roleId && t.roleId === tab.roleId)
          )
        )).length
        // A lane that took new work invalidates its old report: it is not the same "finished".
        if (openWork > 0) delete doneReportsRef.current[tab.id]
        // What is still on its way to it, or typed into it, and would be lost with the pty.
        const owed = owesSubmission(submitQueue, tab.id) || !!awaitingReadyRef.current.get(tab.id)
        const unsentInput = hasUnsentInput(tab.id)
        const heldDeliveries = heldDeliveriesFor(project?.dispatches, tab.roleId, Date.now())
        // SUSPENDED WHILE IDLE is still a lane, and closes on the went-quiet backstop like a live
        // one (review H2), or its tab, row and worktree claim would stay forever. Its quiet runs
        // from when it went quiet, which the tab or its saved row keeps (lib/lane-lifecycle).
        if (tab.idleSuspendedAt) {
          return {
            terminalId: tab.id,
            roleId: tab.roleId,
            projectId: tab.projectId,
            ended: true,
            suspended: true,
            lastActivityAt: tab.quietSince ?? savedSessionsRef.current.find((sv) => sv.key === tab.key)?.lastActiveAt,
            reportedDoneAt: doneReportsRef.current[tab.id],
            openWork,
            owed,
            unsentInput,
            heldDeliveries,
            focused: tab.id === activeTerminalIdRef.current,
          }
        }
        return {
          terminalId: tab.id,
          roleId: tab.roleId,
          projectId: tab.projectId,
          phase: session?.status === 'ended' ? undefined : session?.phase,
          dialogOpen: session?.status === 'ended' ? undefined : session?.dialogOpen || session?.startupScreen,
          ended: tab.ended || session?.status === 'ended',
          lastActivityAt: session?.lastActivityAt,
          reportedDoneAt: doneReportsRef.current[tab.id],
          openWork,
          owed,
          unsentInput,
          heldDeliveries,
          focused: tab.id === activeTerminalIdRef.current,
          released: isReleased(tab, pendingReleasesRef.current),
          backgroundTasks: session?.backgroundTasks,
          activeSubagents: session?.activeSubagents,
        }
      })
      const plan = planLaneCloses(lanes, Date.now(), policy)
      if (!plan.close.length) return
      for (const { lane, reason } of plan.close) {
        // Always found: a lane with no tracked session has no phase, and an unknown phase is
        // never closable (lib/lane-lifecycle). A suspended lane has none, so its rail session is
        // the one closed.
        const session = lane.suspended
          ? sidebarSessionsRef.current.find((s) => s.terminalId === lane.terminalId)
          : sessionsRef.current.find((s) => s.terminalId === lane.terminalId)
        if (!session) continue
        const name = projectsRef.current.find((p) => p.id === lane.projectId)?.roster?.find((r) => r.id === lane.roleId)?.name
          ?? lane.roleId ?? 'A lane'
        // A dispatch is already retiring it.
        if (retiringRef.current.has(lane.terminalId)) continue
        const tab = terminalsRef.current.find((t) => t.id === lane.terminalId)
        // Its suspend is killing the CLI, a resume is bringing it back, or a close is under way
        // (review N2): it is not quiet, or it is someone else's to end.
        if (suspendingRef.current.has(lane.terminalId)
          || (tab && (laneGateRef.current.busy(tab.key) || !!wakerRef.current?.waking(tab.key)))) continue
        // A LANE THAT RELEASED ITS WORKTREE IS ENDED, NOT SUSPENDED. A suspended record carries
        // its branch, and the next dispatch would resume the released thread in a worktree
        // reattached to that branch, which is often merged by then (review M4). Ended, the next
        // dispatch launches a fresh lane in a new worktree, as the coordinator's brief says.
        const released = !!tab && isReleased(tab, pendingReleasesRef.current)
        if (released) {
          // Registered like a retire (review round 2, R2-5): a dispatch arriving during the close
          // routes as if the lane were gone instead of starting a second close, and the toast is
          // shown only for a close that happened.
          const id = lane.terminalId
          retiringRef.current.add(id)
          void handleCloseSessionRef.current(session, undefined, { auto: true })
            .then((out) => {
              if (out === 'closed') pushToast({ about: { terminalId: lane.terminalId, projectId: lane.projectId, roleId: lane.roleId }, text: `Closed ${name} — released its worktree`, kind: 'info', detail: 'Ended, not suspended: the next dispatch to it starts a fresh lane in a new worktree.' })
            })
            .catch((e) => console.warn('[lanes] close of a released lane failed', e))
            .finally(() => retiringRef.current.delete(id))
          continue
        }
        void handleCloseSessionRef.current(session, reason)
        // TWO OUTCOMES, SAID DIFFERENTLY — silence must never read as success. The reported one
        // is routine housekeeping; the quiet one is a lane that never called `task_status`, and
        // that is a fact about the lane worth seeing.
        pushToast({ about: { terminalId: lane.terminalId, projectId: lane.projectId, roleId: lane.roleId }, ...(reason === 'reported-done'
          ? { text: `Closed ${name} — reported done`, kind: 'info', detail: 'Suspended, not gone: re-dispatching resumes the same thread on its branch.' }
          : { text: `${name} went quiet — closed`, kind: 'info', detail: 'It never reported a task done. Its work is marked abandoned, not done; the thread is still resumable.' }) })
      }
      // Paced, never silently capped (lib/lane-lifecycle) — the rest go on the next tick.
      if (plan.deferred) console.info(`[lanes] ${plan.deferred} more eligible to close; pacing to the next tick`)
    }
    const timer = window.setInterval(tick, 30_000)
    return () => clearInterval(timer)
  }, [savedHydrated, reattachDone, pushToast])

  const handleSelectSession = useCallback((session: AgentSession) => {
    const localTerminalIds = new Set(terminalsRef.current.map((t) => t.id))
    setActiveSessionId(session.id)
    setActiveFolderPrefs(null)
    setGlobalPrefsActive(false)
    setAgentsViewActive(false); setTuningViewActive(false)
    setPrefsViewActive(false)
    // The single rule that keeps every entry point honest — ⌘1-9, the ⌘K palette, a toast,
    // the Agents hub, a restore: selecting a session scopes you to its project, so you can
    // never end up focused on a session that isn't in the sidebar (spec §4 rule 1). A legacy
    // session with no projectId can't be scoped, so it leaves scope alone (spec §4 rule 9).
    if (session.projectId) setActiveProjectId(session.projectId)
    if (session.terminalId && localTerminalIds.has(session.terminalId)) {
      setActiveTerminalId(session.terminalId)
    } else {
      setActiveTerminalId(null)
    }
  }, [])

  // The toggle swaps mode within the current identity (Mission Control dark ↔
  // Mission Control light), instead of jumping to a different theme.
  const handleToggleTheme = useCallback(() => {
    const nextKey = themeKey(currentTheme.identity, currentTheme.isDark ? 'light' : 'dark')
    const next = themes[nextKey] ?? defaultTheme
    setCurrentTheme(next)
    applyTheme(next)
    localStorage.setItem('operator.theme', themeKey(next.identity, next.mode))
  }, [currentTheme])

  // The picker selects an identity and keeps the current light/dark mode.
  const handleSelectTheme = useCallback((identityId: string) => {
    const mode = currentTheme.isDark ? 'dark' : 'light'
    const next = themes[themeKey(identityId, mode)] ?? defaultTheme
    setCurrentTheme(next)
    applyTheme(next)
    localStorage.setItem('operator.theme', themeKey(next.identity, next.mode))
  }, [currentTheme])

  // Effort map + fan-out membership (per-agent badge), recomputed from the open
  // terminals each render so closing siblings shrinks the totals (see lib/fan-out).
  const { effortLevels, fanInfo } = computeFanMembership(terminals)

  // `tab` opens the view on one of its tabs (e.g. `Environment`) — for deep links. Nothing passes
  // it yet.
  const handleOpenFolderPrefs = useCallback((projectPath: string, projectName: string, tab?: FolderPrefsTab) => {
    // Keyed by PATH: the per-project settings page is a different page for each project, so
    // opening B's from A's is a step, not a re-entry.
    recordOrigin(`folderPrefs:${projectPath}`)
    setActiveFolderPrefs({ projectPath, projectName, tab })
    setActiveSessionId(null)
    setActiveTerminalId(null)
    setGlobalPrefsActive(false)
    setAgentsViewActive(false); setTuningViewActive(false)
    setPrefsViewActive(false)
  }, [recordOrigin])

  // Sidebar entries are only the sessions Operator launched in-app. External
  // Claude Code processes are intentionally not tracked — no OPERATOR_TERMINAL_ID,
  // so nothing arrives without a managed pty.
  const localTerminalIds = new Set(terminals.map((t) => t.id))

  // One entry per lane, built in lib/sidebar-sessions (the tracked session with the tab's
  // Operator-side fields over it, or a synthetic one). An unchanged lane keeps its entry object.
  const sidebarEntriesRef = useRef<ReadonlyMap<string, SidebarEntry>>(new Map())
  const sidebarBuilt = sidebarSessions(terminals, sessions, sidebarEntriesRef.current)
  sidebarEntriesRef.current = sidebarBuilt.cache
  const localSessions: AgentSession[] = sidebarBuilt.sessions

  const allSidebarSessions = localSessions

  // The left strip takes ALL of these and groups them by project itself. There is no
  // `scopedSessions` any more: it existed because the rail and the sidebar were scoped
  // differently — one to every project, one to the open one — and joining them into a single
  // surface is exactly what made a second, narrower list of the same sessions unnecessary.
  // ⌘1-9 still scopes to the open project (`shortcutTerminals`), which is where that rule lives.
  // Legacy sessions carry no projectId and belong to no group; they stay reachable from the
  // gallery's activity view.
  // What each project is doing — the switcher's per-row orb and state label. Rolled up by
  // lib/project-status so the popover and the gallery card read a project identically.
  sidebarSessionsRef.current = allSidebarSessions
  const projectActivities = useMemo(() => {
    const byProject: Record<string, AgentSession[]> = {}
    for (const s of allSidebarSessions) {
      if (!s.projectId) continue
      ;(byProject[s.projectId] ??= []).push(s)
    }
    const out: Record<string, ProjectActivity> = {}
    for (const p of projects) out[p.id] = projectActivity(byProject[p.id] ?? [], p.roster?.length ?? 0)
    return out
  }, [allSidebarSessions, projects])
  activitiesRef.current = projectActivities


  // Drag-to-reorder the sidebar's AD-HOC session rows: move the dragged terminal before/after
  // the drop target in the canonical `terminals` order (which drives the list + ⌘1..9).
  // Per-run; not persisted across restarts.
  const handleReorderSession = (draggedId: string, targetId: string, edge: 'before' | 'after') => {
    const tidOf = (id: string) => allSidebarSessions.find((s) => s.id === id)?.terminalId
    const dragTid = tidOf(draggedId)
    const targetTid = tidOf(targetId)
    if (!dragTid || !targetTid || dragTid === targetTid) return
    setTerminals((prev) => reorderByIds(prev, dragTid, targetTid, edge))
  }

  // Dragging a LANE row reorders the roster itself — the roster is what orders those rows,
  // so anything else would be a drag with no effect. Same helper (and therefore the same
  // result) as dragging the lane on the roster board.
  // Drag-to-reorder the PROJECT RAIL. `reorderRail` restamps the durable `railOrder` field across
  // the whole store (see lib/project-shelf), and the persist effect below writes it to
  // projects.json — so the arrangement survives a restart, which is the acceptance test here.
  // Deliberately NOT the array's own order: that happens to be stable today, but nothing declares
  // it, and the sidebar's own reorder is already a shipped example of a position that looks saved
  // and isn't.
  const handleReorderProject = useCallback((draggedId: string, targetId: string, edge: 'before' | 'after') => {
    setProjects((prev) => reorderRail(prev, draggedId, targetId, edge))
  }, [])

  // Dragging a LANE row reorders the ROSTER itself — the roster is what orders those rows, so
  // anything else would be a drag with no effect. Same helper, and therefore the same result, as
  // dragging the lane on the Team screen: one order, two surfaces. `updateProject` already
  // persists it, so the arrangement survives a restart, which is the real acceptance test.
  //
  // THIS WAS DELETED BY THE v0.13.7 RAIL/SIDEBAR JOIN and the tombstone that replaced it reasoned:
  // "those rows are gone (the strip lists only what is live), and with them the only caller."
  // That was half true and it is why the regression shipped — the IDLE lane rows went, but a LIVE
  // lane row is still a lane row, and since an agent is exactly a session WITH a roleId, dropping
  // the lane half of the drag removed reordering for every agent. Only ad-hoc sessions kept it,
  // which is why it looked half-working rather than gone.
  //
  // The project comes from the DRAG, not from `activeProjectId` as the pre-join version had it:
  // the joined strip shows several projects' groups at once, so the lane you dragged is not
  // necessarily in the project you are in, and rewriting the active project's roster from another
  // group's drag would be a silent misroute.
  const handleReorderLane = useCallback((projectId: string, draggedRoleId: string, targetRoleId: string, edge: 'before' | 'after') => {
    updateProject(projectId, (p) => ({ roster: reorderRoles(p.roster ?? [], draggedRoleId, targetRoleId, edge) }))
  }, [updateProject])

  // --- Agent colour --------------------------------------------------------------------
  // A lane's colour belongs to its Role (roster = source of truth, so every surface
  // recolours together). A session with NO lane keeps a per-session override, keyed by the
  // stable saved key rather than the per-run session id.
  const [sessionAccents, setSessionAccents] = useState<Record<string, string>>(() => loadSessionAccents())
  const [accentPicker, setAccentPicker] = useState<{ sessionId: string; top: number; left: number } | null>(null)
  /** One lane's actions menu, open at `top`/`left` (lifecycle audit B1): from the toolbar's ⋯, or a
   *  right-click on the lane's orb or row at either rail width. */
  const [laneActions, setLaneActions] = useState<{ sessionId: string; top: number; left: number } | null>(null)
  const [laneInstructionsFor, setLaneInstructionsFor] = useState<{ name: string; claudeSessionId?: string; cwd: string } | null>(null)
  // The rail tile's context menu. Held HERE, not in ProjectRail, for the same reason the accent
  // picker is: the rail's tile column clips its overflow at 44px.
  const [railMenu, setRailMenu] = useState<{ projectId: string; top: number; left: number } | null>(null)
  // The strip's `+ Start an agent` menu. Held here for the same reason as the two above: the
  // strip is a clipping scroller at the window's edge, so it reports an anchor and the view
  // renders the popover.
  const [laneMenu, setLaneMenu] = useState<{ projectId: string; top: number; left: number } | null>(null)

  const roleOf = useMemo(() => roleLookup(projects), [projects])
  const accentOf = useMemo(() => accentLookup(roleOf, sessionAccents), [roleOf, sessionAccents])
  // For the callbacks that read them when called (renderer leak, see `roleLookup`).
  const roleOfRef = useRef(roleOf)
  roleOfRef.current = roleOf
  const accentOfRef = useRef(accentOf)
  accentOfRef.current = accentOf
  const customNamesRef = useRef(customNames)
  customNamesRef.current = customNames

  const setAccentForSession = useCallback((session: AgentSession, accent: string) => {
    const role = roleLookup(projectsRef.current)(session)
    if (role) {
      // On a lane → write the ROSTER, so the board, sidebar, rail and dashboard all follow.
      const project = projectsRef.current.find((p) => p.id === session.projectId)
      if (project?.roster) {
        updateProject(project.id, { roster: project.roster.map((r) => (r.id === role.id ? { ...r, accent } : r)) })
      }
      return
    }
    // No lane → per-session override. Without a saved key there's nowhere durable to put
    // it, so skip rather than write an entry that can't be read back.
    if (!session.savedKey) return
    // Merge against what's on disk right now, not this instance's snapshot — the other app
    // instance shares this localStorage (see saveSessionAccent). Done outside the state
    // updater so the updater stays pure.
    setSessionAccents(saveSessionAccent(session.savedKey, accent))
  }, [updateProject])

  // --- Quit guard ----------------------------------------------------------------------
  // Rust holds the veto and sends the snapshot; this only renders it. Kept as a frozen
  // payload rather than derived state on purpose: a list that re-orders (or a dialog that
  // disappears) because a lane finished mid-decision is a mis-click generator, and the
  // mis-click here is the accident again.
  const [quitRequest, setQuitRequest] = useState<QuitRequest | null>(null)

  useEffect(() => {
    // Rust cannot read localStorage, and must still be right when the renderer is gone.
    window.operator.quitSetAsk?.(askBeforeQuitEnabled())
    return window.operator.onQuitRequested?.((req) => {
      // Frozen once it's up: a second ⌘Q re-emits, and swapping the snapshot would re-order
      // the list under the pointer. The re-emit exists for the other case — a renderer that
      // respawned mid-question and has no dialog to show.
      setQuitRequest((cur) => cur ?? req)
      window.operator.quitDialogShown?.()
    })
  }, [])

  const answerQuit = useCallback((quit: boolean) => {
    setQuitRequest(null)
    window.operator.quitDecision?.(quit)
  }, [])

  /** What only this view knows about a lane Rust named: the label ladder, the lane accent,
   *  and the same state wording the chat and sidebar already use. A lane it cannot match
   *  still renders — quit-guard.ts falls back to the payload's own project and phase word. */
  const identifyQuitLane = useCallback((terminalId: string): LaneIdentity | undefined => {
    const session = sessions.find((s) => s.terminalId === terminalId)
    if (!session) return undefined
    return {
      name: sessionLabel({ session, role: roleOf(session), customName: customNames[session.id] }),
      state: chatSignal(session)?.label,
      accent: accentOf(session),
    }
  }, [sessions, roleOf, customNames, accentOf])

  // --- Project close guard ---------------------------------------------------------------
  // Close project's confirm (lib/project-close-guard). Every entry point comes through
  // `requestCloseProject`: with no lanes to end the project closes at once, otherwise the dialog
  // names them. Rows and copy are frozen when it opens; End plans the close again (`closeProject`).
  const [closeGuard, setCloseGuard] = useState<{ projectId: string; copy: CloseGuardCopy; rows: CloseGuardRow[] } | null>(null)

  const requestCloseProject = useCallback((id: string) => {
    const project = projectsRef.current.find((p) => p.id === id)
    if (!project) return
    const railSessions = sidebarSessionsRef.current
    const plan = closePlan(id, railSessions)
    if (!plan.sessions.length) { void closeProject(id); return }
    const lanes = railSessions.filter((s) => plan.sessions.includes(s.id)).map((s): CloseGuardLane => {
      const tab = terminalsRef.current.find((t) => t.id === s.terminalId)
      // What `closeLane` will do to its folder, so the dialog says what is true of it (review R6).
      // The release cache is enough for the copy; the close reads it fresh.
      const folder: LaneFolder = tab && isReleased(tab, pendingReleasesRef.current) ? 'released'
        : tab?.worktreeBranch && tab.sourceCwd && tab.cwd !== tab.sourceCwd ? 'worktree' : 'checkout'
      return {
        terminalId: s.terminalId!,
        name: sessionLabel({ session: s, role: roleOfRef.current(s), customName: customNamesRef.current[s.id], fallback: project.name }),
        phase: s.phase,
        suspended: !!s.suspended,
        lastActivityAt: s.lastActivityAt,
        accent: accentOfRef.current(s),
        folder,
      }
    })
    setCloseGuard({
      projectId: id,
      rows: closeGuardRows(lanes).rows,
      copy: closeGuardCopy(project.name, plan.sessions.length, plan.running, lanes),
    })
  }, [closeProject])

  // ⌘1..9 over the SCOPED list, in the order the sidebar shows it (terminals order), so the
  // hint on a row is the chord that reaches it. Kept as the single source both the hints and
  // the key handler read from.
  const shortcutTerminals = useMemo(() => {
    if (!activeProjectId) return []
    const scoped = terminals.filter((t) => t.projectId === activeProjectId)
    // In the order the sidebar DRAWS them — roster order for lanes, then the ad-hoc rows —
    // so ⌘1..9 counts down the list you can see rather than down the launch order.
    const roster = projects.find((p) => p.id === activeProjectId)?.roster ?? []
    const byRole = new Map(scoped.filter((t) => t.roleId).map((t) => [t.roleId!, t]))
    const lanes = roster.map((r) => byRole.get(r.id)).filter((t): t is TerminalTab => !!t)
    const seen = new Set(lanes.map((t) => t.id))
    return [...lanes, ...scoped.filter((t) => !seen.has(t.id))].slice(0, 9)
  }, [terminals, activeProjectId, projects])
  const shortcutIndices = useMemo(() => {
    const map: Record<string, number> = {}
    shortcutTerminals.forEach((t, i) => {
      const session = localSessions.find((s) => s.terminalId === t.id)
      if (session) map[session.id] = i + 1
    })
    return map
  }, [shortcutTerminals, localSessions])

  // The `N active` count is GONE with the sidebar that footed it: in the joined strip the agents
  // ARE the count — two live rows is what "2 active" was telling you, and a line counting what is
  // visible 40px above it is not information.

  // Notify main process of active session for widget visibility
  useEffect(() => {
    window.operator.setActiveSession(activeSessionId)
  }, [activeSessionId])

  // Keep activeSessionId in sync — if a local-* placeholder gets a real hook session, update
  useEffect(() => {
    if (activeSessionId?.startsWith('local-')) {
      const tid = activeSessionId.replace('local-', '')
      const hookSession = sessions.find((s) => s.terminalId === tid)
      if (hookSession) {
        setActiveSessionId(hookSession.id)
      }
    }
  }, [sessions, activeSessionId])

  // Migrate a custom name from the local-* placeholder to the real Claude
  // session id once it arrives, so renames survive the id handoff.
  useEffect(() => {
    setCustomNames((prev) => {
      let changed = false
      const next = { ...prev }
      for (const t of terminals) {
        const localKey = `local-${t.id}`
        if (next[localKey] === undefined) continue
        const hook = sessions.find((s) => s.terminalId === t.id)
        if (hook && next[hook.id] === undefined) {
          next[hook.id] = next[localKey]
          delete next[localKey]
          changed = true
        }
      }
      if (!changed) return prev
      try { localStorage.setItem('operator.customNames', JSON.stringify(next)) } catch { /* quota */ }
      return next
    })
  }, [sessions, terminals])

  // Persist open sessions (merged over previously-saved ones) so they survive a
  // restart. Enriched with the live Claude session id to enable resume.
  // The last write is remembered as a fingerprint (lib/fingerprint), not as its text: the text
  // lived as long as the renderer, at twice its character count.
  const savedSerRef = useRef<string>('')
  useEffect(() => {
    if (!savedHydrated) return // wait for the durable store so we don't overwrite it
    setSavedSessions((prev) => {
      const liveByKey = new Map<string, SavedSession>()
      for (const t of terminals) {
        const hook = sessions.find((s) => s.terminalId === t.id)
        const nameKey = hook?.id ?? `local-${t.id}`
        liveByKey.set(t.key, {
          key: t.key,
          cwd: t.cwd,
          projectName: t.cwd.split('/').pop() || t.cwd,
          projectId: t.projectId,
          roleId: t.roleId,
          customName: customNames[nameKey] || customNames[`local-${t.id}`] || (t.resumeSessionId ? customNames[t.resumeSessionId] : undefined),
          model: t.model,
          effortLevel: t.effortLevel,
          permissionMode: t.permissionMode,
          worktreeBranch: t.worktreeBranch,
          worktreeBase: t.worktreeBase,
          sourceCwd: t.sourceCwd,
          // A suspended tab's tracked session is gone with its pty; the tab holds the id it resumes.
          // A lane woken or restarted a moment ago has neither until the tailer's first update, and
          // resumes the same conversation under the same key, so its row keeps the id it had. The row
          // was written with none on 2026-12-17 (mantel Code, woken 14:22:13Z), and a relaunch from
          // it could not have resumed the lane.
          claudeSessionId: hook?.id ?? t.resumeSessionId ?? prev.find((sv) => sv.key === t.key)?.claudeSessionId,
          // What `--resume` opens when its CLI moved off the key (`/clear`, `/resume`). A lane resumed a
          // moment ago has no tracked session yet; its row keeps what it was resumed into.
          resumeInto: hook ? hook.resumeId : t.idleSuspendedAt ? t.resumeInto : prev.find((sv) => sv.key === t.key)?.resumeInto,
          claudeVersion: t.claudeVersion ?? undefined,
          // No pty to claim. The reaper reads `idleSuspendedAt` as the claim instead.
          terminalId: t.idleSuspendedAt ? undefined : t.id,
          releasedAt: t.releasedWorktree ? (prev.find((sv) => sv.key === t.key)?.releasedAt ?? new Date().toISOString()) : undefined,
          idleSuspendedAt: t.idleSuspendedAt,
          // A suspended tab has no tracked session: its row keeps when it went quiet, which the
          // went-quiet close reads after a relaunch.
          lastActiveAt: (t.idleSuspendedAt ? t.quietSince ?? prev.find((sv) => sv.key === t.key)?.lastActiveAt : hook?.lastActivityAt) || hook?.lastActivityAt || new Date().toISOString(),
          fanIndex: t.fanIndex,
        })
      }
      const merged = [...prev.filter((s) => !liveByKey.has(s.key)), ...liveByKey.values()]
      // Compare ignoring the volatile timestamp to avoid churning localStorage.
      const ser = JSON.stringify(merged.map(({ lastActiveAt: _omit, ...rest }) => rest))
      const fp = fingerprint(ser)
      if (fp === savedSerRef.current) return prev
      savedSerRef.current = fp
      try { localStorage.setItem('operator.savedSessions', JSON.stringify(merged)) } catch { /* quota */ }
      window.operator.saveSessions?.(merged) // durable, crash-safe file write
      return merged
    })
  }, [terminals, sessions, customNames, savedHydrated])

  // Persist projects to localStorage + the durable file, mirroring savedSessions. The
  // JSON-diff (ignoring the volatile lastActiveAt) avoids churning writes on every touch; like
  // `savedSerRef`, it keeps a fingerprint of the last text, not the text (about 10 MB with a 5 MB
  // store).
  const projectsSerRef = useRef<string>('')
  useEffect(() => {
    if (!savedHydrated) return // don't clobber projects.json before it's been read
    const ser = fingerprint(JSON.stringify(projects.map(({ lastActiveAt: _omit, ...rest }) => rest)))
    if (ser === projectsSerRef.current) return
    projectsSerRef.current = ser
    try { localStorage.setItem('operator.projects', JSON.stringify(projects)) } catch { /* quota */ }
    window.operator.saveProjects?.(projects)
    // ORDERING: the one-altitude migration stamps HERE, never at the point it computed its pins.
    // Stamping first left a window — this effect is separate, and `saveProjects` is an async IPC
    // — in which a crash, a quit or a failed write leaves the stamp set and the pins unwritten.
    // `role-defaults.json` is then never read again and every lane silently falls to
    // preset/fallback, which is precisely the flip the migration exists to prevent (37 of the
    // real store's 56 pins are `permissionMode`). localStorage.setItem above is synchronous and
    // durable, so by this line the pins genuinely survive a hard kill.
    //
    // If the functional update found nothing to write, `ser` is unchanged, this effect returned
    // early, and no stamp lands — so the migration simply runs again next launch, finds nothing,
    // and stamps through its own zero-pin path. Self-correcting rather than silently done.
    if (oneAltitudePendingRef.current) {
      oneAltitudePendingRef.current = false
      markOneAltitudeMigrationDone()
    }
  }, [projects, savedHydrated])

  // (No roster "top-up" migration here: a trimmed roster must never regrow. The one-time
  // backfill that added Review/Design/QA to pre-existing rosters has already run on real
  // data, and new projects seed the full defaultRoster() at creation — see upsertProject,
  // and RosterPanel's seed-if-absent for a project that somehow has none.)

  // App version (shown next to the name) + a pending update (surfaced as a badge
  // in the sidebar, in addition to the toast).
  const [appVersion, setAppVersion] = useState('')
  const [availableUpdate, setAvailableUpdate] = useState<{ version: string } | null>(null)
  // …and what the install is DOING, which the toasts alone could not carry: a toast is a moment
  // and a download is a duration. The sidebar's arrow renders this (see ProjectRail's RailFoot),
  // so there is a live thing to look at after the toast has faded.
  const [installState, setInstallState] = useState<InstallState>(IDLE)
  useEffect(() => { window.operator.getVersion?.().then(setAppVersion).catch(() => {}) }, [])

  // THE UPDATE'S OWN VOICE. Both of these used to end at `console.error` in main, which in a
  // packaged app is nowhere the user can reach — so "Install & Restart did nothing" was
  // indistinguishable from "the button is broken". Subscribed ONCE on mount, not per check: the
  // check runs on a timer and on demand, and re-subscribing there would stack listeners.
  useEffect(() => {
    const offProgress = window.operator.onUpdateProgress?.((percent, transferred, total) => {
      // The arrow gets EVERY tick — it is a live affordance and can afford to move.
      setInstallState((prev) => installProgressed(prev, percent, transferred, total))
      // Coarse steps only. A toast per percent is a stream, not information.
      if (percent > 0 && percent < 100 && percent % 25 !== 0) return
      pushToast({ about: 'app',
        text: percent >= 100 ? 'Update downloaded' : `Downloading update… ${percent}%`,
        kind: 'info',
      })
    })
    const offError = window.operator.onUpdateError?.((message) => {
      setInstallState(installFailed(message))
      pushToast({ about: 'app', text: 'Update failed', detail: message, kind: 'error' })
    })
    return () => { offProgress?.(); offError?.() }
  }, [pushToast])

  // One press, whichever control was pressed — the toast's action and the sidebar's arrow both
  // land here, so both see the same state move.
  const startInstall = useCallback(() => {
    setInstallState(installPressed())
    void window.operator.installUpdate?.()
  }, [])

  // Check the public releases feed; prompt to install + restart if an update is
  // available. `manual` adds feedback toasts for the no-update / error cases so
  // an explicit "Check for updates" never looks like it did nothing.
  const runUpdateCheck = useCallback((manual = false) => {
    window.operator.checkUpdate?.().then((u) => {
      if (!u) {
        setAvailableUpdate(null)
        if (manual) pushToast({ about: 'app', text: "Operator is up to date", kind: 'success' })
        return
      }
      setAvailableUpdate(u)
      pushToast({ about: 'app',
        text: `Update ${u.version} available`,
        detail: 'Install and restart Operator.',
        action: { label: 'Install & Restart', run: startInstall },
      })
    }).catch(() => {
      if (manual) pushToast({ about: 'app', text: 'Update check failed', detail: 'Could not reach the releases feed.', kind: 'error' })
    })
  }, [pushToast, startInstall])

  // Check on launch, then re-check every 3h so a long-running instance still
  // notices releases published after it started (the launch-only check missed
  // them — see v0.1.2). Cleared on unmount.
  useEffect(() => {
    runUpdateCheck()
    const id = setInterval(() => runUpdateCheck(), 1000 * 60 * 60 * 3)
    return () => clearInterval(id)
  }, [runUpdateCheck])

  // "Ready for review" detection — watch worktree sessions transitioning to idle
  // A LANE THAT FINISHES A TURN CLOSES ITS RUNNING TASKS.
  //
  // Until now the only automatic close was `exitCompleteRef` — the lane's SESSION ENDING. Lanes
  // are long-lived and take task after task, so nothing ever closed while a lane stayed alive.
  // Measured across the real store: 72 tasks `running`, zero done, every one stamped with a LIVE
  // terminal id. Not the old stale-id leak; a lifecycle with no exit. See `finishedTurn` for why
  // the busy→not-busy edge is the right signal and what it cannot know.
  //
  // Its own phase ref, deliberately not shared with the review-toast effect below: that one is
  // gated on `worktreeBranch` and skips lanes without a worktree, and a task must close whether
  // or not its lane happens to have one. Two readers of the same edge, two records.
  const lastTaskPhaseRef = useRef<Record<string, string>>({})
  useEffect(() => {
    for (const tab of terminals) {
      const session = sessions.find((s) => s.terminalId === tab.id)
      if (!session) continue
      const prev = lastTaskPhaseRef.current[tab.id]
      lastTaskPhaseRef.current[tab.id] = session.phase
      if (!finishedTurn(prev, session.phase)) continue
      // Only if this lane actually holds running work — `completeTerminalTasks` rewrites the
      // project store, which must not happen on every idle arrival.
      const hasRunning = projectsRef.current.some((p) => (p.tasks ?? []).some((t) => (
        t.status === 'running' && (t.terminalId === tab.id || (!!tab.roleId && t.roleId === tab.roleId))
      )))
      if (!hasRunning) continue
      void completeTerminalTasks(tab.id, tab.roleId, tab.projectId, laneOf(tab))
    }
  }, [terminals, sessions, completeTerminalTasks])

  // with uncommitted changes. Show one in-app toast per (terminalId, idle-arrival).
  const lastPhaseRef = useRef<Record<string, string>>({})
  // REPORT DELIVERY-ON-IDLE. The audit is explicit that this must NOT be pty-typed like an
  // OPERATOR-REPLY: reports exist precisely because pasting a long result into a live TUI races
  // its own composer. So a report is announced, not delivered — one short line naming the id and
  // where the text is, and only when the lane is between turns so nothing is interrupted.
  //
  // `delivered_at` is written by the same pass, which is what stops a report being announced on
  // every subsequent idle. The mark is the memory; there is no in-renderer seen-set to lose on a
  // respawn (which is how the delivery brakes lost theirs — see the audit's loss #5).
  // THE REPORT FETCH. One poll, app-wide, feeding the project's Comms log. It is hoisted because it used
  // to live inside the panel that showed it, so nothing outside that panel could know a report
  // had landed — the mount was the fetch.
  const [reports, setReports] = useState<ArtifactReport[]>([])
  const refreshReports = useCallback(() => {
    window.operator.artifactReports?.(200)
      .then((rs) => setReports(rs ?? []))
      .catch(() => { /* best-effort; an empty list reads as "nothing yet", which is honest */ })
  }, [])
  useEffect(() => {
    refreshReports()
    const t = window.setInterval(refreshReports, 4000)
    return () => clearInterval(t)
  }, [refreshReports])

  // A REPORT COUNTS AS DONE for the close policy.
  //
  // `reportedDoneAt` was fed only by `task_status(id,'done')`, and the measurement is decisive:
  // over a month lanes called `report` 643 times and `task_status` 5 times. The lifecycle was
  // keyed on the call nobody makes, so in practice nothing was ever closable by having finished —
  // only by the went-quiet backstop, which is a timer and not a statement.
  //
  // A report IS the statement. A lane calls it when it has something to hand back, which is what
  // "I am done with this" looks like in this fleet's actual usage. The went-quiet backstop stays
  // for lanes that report nothing at all, and the open-tasks guard below still overrides both:
  // a lane with work outstanding does not close because it filed a report.
  //
  // Scoped to the LANE, and age-guarded for the same reason the status path is: `terminalId` is a
  // per-run counter that collides across runs, so a report from an earlier run must not mark this
  // run's t3 done.
  useEffect(() => {
    const stamps = doneStampsFrom(reports, terminalsRef.current, Date.now())
    for (const [terminalId, at] of Object.entries(stamps)) {
      const prev = doneReportsRef.current[terminalId]
      if (!prev || Date.parse(at) > Date.parse(prev)) doneReportsRef.current[terminalId] = at
    }
  }, [reports])


  // LANE ALERTS (lib/lane-alerts): one `[Operator]` line to the coordinator that dispatched to a lane
  // when that lane has sat on a question for ASKING_ALERT_AFTER_MS, or ended without a report. The
  // lines wait in a per-coordinator queue, keyed by the tab's KEY so a suspended coordinator gets
  // them when it wakes, and the announce pass writes them with the report gates (`serveCoordinator`).
  const laneAlertsRef = useRef<Map<string, LaneAlert[]>>(new Map())
  const askingBookRef = useRef<AskingBook>(new Map())
  /** Lanes whose end has been looked at once: the close path and the exit event both see it. */
  const goneHandledRef = useRef<Set<string>>(new Set())
  const reportsRef = useRef(reports)
  reportsRef.current = reports
  const alertLaneOf = useCallback((tab: TerminalTab): AlertLane => {
    // The newest tracked session for this terminal, ended or not: at exit it has just ended.
    const session = [...sessionsRef.current].reverse().find((x) => x.terminalId === tab.id)
    const project = projectsRef.current.find((p) => p.id === tab.projectId)
    const role = (project?.roster ?? []).find((r) => r.id === tab.roleId)
    const known = laneIdsRef.current.get(tab.key) ?? []
    const terminalIds = known.includes(tab.id) ? known : [tab.id]
    const stamps = terminalIds.map((id) => spawnedAtRef.current.get(id)).filter((x): x is number => x !== undefined)
    return {
      terminalId: tab.id, projectId: tab.projectId, roleId: tab.roleId,
      terminalIds, firstSpawnedAt: stamps.length ? Math.min(...stamps) : undefined,
      laneName: session ? sessionLabel({ session, role, customName: customNamesRef.current[session.id] }) : (role?.name ?? tab.roleId ?? 'A lane'),
      claudeSessionId: session && !session.id.startsWith('local-') ? session.id : undefined,
      phase: session?.phase, status: tab.ended ? 'ended' : session?.status, question: session?.question,
      approvalTool: session?.approvalTool,
    }
  }, [])
  /** The line for a lane that is ending, worked out BEFORE its tasks are closed, or null when it can
   *  owe no coordinator a report. Marks the lane handled; `forgetGone` undoes that when the close is
   *  called off. Whether a report came is asked of the store when the line is committed. */
  type PreparedGone = { key: string; alert: LaneAlert; query: ReportQuery }
  const prepareGone = (tab: TerminalTab, closeOutcome?: 'done' | 'abandoned'): PreparedGone | null => {
    if (goneHandledRef.current.has(tab.id)) return null
    goneHandledRef.current.add(tab.id)
    const lane = alertLaneOf(tab)
    const task = owedTask(lane, projectsRef.current.find((p) => p.id === tab.projectId)?.tasks ?? [])
    const coord = task && coordinatorTabFor(lane, task, terminalsRef.current)
    if (!task || !coord) return null
    const said = taskStatusDoneRef.current.get(tab.key)
    const calledDone = !!said && Date.parse(said) >= Date.parse(task.startedAt ?? task.createdAt)
    return { key: coord.key, query: reportQueryFor(lane, task), alert: { kind: 'gone', laneTerminalId: tab.id, line: alertLine('gone', lane, task, taskStateWords(task, calledDone, closeOutcome)) } }
  }
  /** Queue the line once the lane is really ending, if the store says no report came. */
  const commitGone = (prepared: PreparedGone | null) => {
    if (!prepared) return
    void stillOwed(prepared.query, reportsRef.current, window.operator.artifactHasReportSince).then((owed) => {
      if (owed) enqueueAlert(laneAlertsRef.current, prepared.key, prepared.alert)
    })
  }
  const forgetGone = (terminalId: string) => { goneHandledRef.current.delete(terminalId) }
  const laneGoneRef = useRef({ prepareGone, commitGone, forgetGone })
  laneGoneRef.current = { prepareGone, commitGone, forgetGone }
  // The asking and approval half, on a timer: the stall is measured, nothing else changes when it is
  // due. Also drops the queue of a coordinator whose tab is gone (closed, not suspended).
  useEffect(() => {
    const t = window.setInterval(() => {
      const tabs = terminalsRef.current
      const keys = new Set(tabs.map((x) => x.key))
      for (const k of [...laneAlertsRef.current.keys()]) if (!keys.has(k)) laneAlertsRef.current.delete(k)
      const lanes = tabs.map(alertLaneOf)
      for (const lane of askingDue(askingBookRef.current, lanes, Date.now())) {
        const task = owedTask(lane, projectsRef.current.find((p) => p.id === lane.projectId)?.tasks ?? [])
        const coord = task && coordinatorTabFor(lane, task, tabs)
        if (!task || !coord) continue
        const kind = stallKindOf(lane)
        if (!kind) continue
        const alert: LaneAlert = { kind, laneTerminalId: lane.terminalId, line: alertLine(kind, lane) }
        void stillOwed(reportQueryFor(lane, task), reportsRef.current, window.operator.artifactHasReportSince).then((owed) => {
          if (owed) enqueueAlert(laneAlertsRef.current, coord.key, alert)
        })
      }
    }, ANNOUNCE_TICK_MS)
    return () => clearInterval(t)
  }, [alertLaneOf])

  // THE ANNOUNCE PASS: type a line into each idle coordinator for every report it has not been
  // shown. EVERY idle coordinator per pass (`coordinatorsToAnnounce`), each guarded by its own
  // in-flight entry, so one coordinator's slow `submit` holds only that coordinator. It used to be
  // one coordinator per pass behind one app-wide flag, and the pass ran only when `sessions` or
  // `terminals` changed, so a report that landed while its coordinator sat idle waited for some
  // unrelated session update, or a Mac wake, and was then expired unseen after twelve hours
  // (dev/results/lane-signal-back-research-2026-10-02.md, D1-D3). It now also runs when a new
  // report arrives and every ANNOUNCE_TICK_MS.
  const announceInFlightRef = useRef<Map<string, InFlightEntry>>(new Map())
  const announceTokenRef = useRef(0)
  // Lines a pass is writing, per coordinator, until their reports are marked (`claimLine`).
  const announceClaimsRef = useRef<Map<string, Set<string>>>(new Map())
  // When each coordinator held by an in-flight pass was last logged (`inFlightLogDue`).
  const inFlightLoggedRef = useRef<Map<string, number>>(new Map())
  // The last long-pending line logged per coordinator (`reportsPendingLog`), so each is logged once.
  const pendingLoggedRef = useRef<Map<string, string>>(new Map())
  // The pass's last result per coordinator, the reason for long-pending reports when nothing skips it.
  const announceOutcomeRef = useRef<Map<string, string>>(new Map())
  // Unconfirmed writes per coordinator and line (`announceUnconfirmed`).
  const announceUnconfirmedRef = useRef<Map<string, number>>(new Map())
  // The last line written to the announce log per tab, so an unchanged state is logged once.
  const announceLoggedRef = useRef<Record<string, string>>({})
  const noteAnnounce = useCallback((tab: TerminalTab, what: string) => {
    if (announceLoggedRef.current[tab.id] === what) return
    announceLoggedRef.current[tab.id] = what
    const project = dispatchRef.current.projects.find((p) => p.id === tab.projectId)?.name ?? tab.projectId ?? 'none'
    window.operator.announceLog?.(`tab=${tab.id} role=${tab.roleId ?? ''} project=${project} ${what}`)
  }, [])

  const serveCoordinator = useCallback(async (tab: TerminalTab, role: string): Promise<string> => {
    // SCOPED TO THIS COORDINATOR'S PROJECT. `artifacts.db` is one global store for every
    // project on the machine, so the role filter alone had `uwazi-app`'s reports announced into
    // the composer of whatever project's coordinator was idle first — observed with #313/#316/
    // #318. A coordinator is only told about work in the project it is coordinating.
    //
    // OLD REPORTS ARE SUMMARISED INSTEAD OF ANNOUNCED ONE BY ONE. The queue had no age limit, so
    // reports filed while no coordinator was idle waited days and were then typed in one per idle
    // turn, oldest first, ahead of new ones: operator #623 waited 9 days, and a report filed that
    // morning waited 31 minutes behind 36 old rows (audit 2026-09-14). Past the cutoff they get
    // ONE line naming their ids and lanes, and are marked delivered only after that line has
    // gone in. They used to be marked delivered with nothing typed at all, which is how Design's
    // #1789 was lost on 2026-10-02.
    // AFTER A HOLD, NOT AT ALL (review F6, 2026-10-24). A line enqueued just before the person started
    // typing waits on their draft, and their Enter releases it into the turn that Enter starts; the
    // session still reads idle for about a second after. So a held line is refused at the write and
    // stays undelivered for the next pass, and an unheld one re-checks the phase there.
    const stillIdle = (held: boolean) => !held && canAnnounceTo(sessionsRef.current.find((s) => s.terminalId === tab.id))
    // LANE ALERTS FIRST, AT MOST ONE PER PASS (lib/lane-alerts). Writing one starts a turn, so the
    // rest, and the reports, wait for the next idle. The same gates and the same unconfirmed-write
    // cap as a report line; held while agent-to-agent delivery is paused, since the user turned
    // that off to keep lanes from waking each other.
    // EACH LINE IS CLAIMED while it is written and its reports marked (`claimLine`): a pass whose
    // in-flight entry was dropped may still be writing it, and the next pass must not write it again.
    const claims = announceClaimsRef.current
    let alertNote = ''
    const queued = laneAlertsRef.current.get(tab.key) ?? []
    const lanesNow = terminalsRef.current.map(alertLaneOf)
    for (const answered of queued.filter((a) => !alertStillTrue(a, lanesNow))) dropAlert(laneAlertsRef.current, tab.key, answered)
    const alert = (laneAlertsRef.current.get(tab.key) ?? [])[0]
    if (alert && chatterPausedRef.current) alertNote = ` alerts=${laneAlertsRef.current.get(tab.key)?.length} held (delivery paused)`
    else if (alert) {
      const line = alert.line
      if (!claimLine(claims, tab.id, line)) return `alert=${alert.kind} lane=${alert.laneTerminalId} still being written by an earlier pass`
      try {
        if (!(await submitQueue.submit(tab.id, line, { onlyIf: stillIdle }))) return `alert=${alert.kind} lane=${alert.laneTerminalId} not written (draft or turn), kept`
        if (submitQueue.pending(tab.id)?.text === line) {
          if (!announceUnconfirmed(announceUnconfirmedRef.current, tab.id, line)) return `alert=${alert.kind} lane=${alert.laneTerminalId} unconfirmed, kept`
          dropAlert(laneAlertsRef.current, tab.key, alert)
          return `alert=${alert.kind} lane=${alert.laneTerminalId} unconfirmed x${ANNOUNCE_MAX_UNCONFIRMED}, dropped`
        }
        announceConfirmed(announceUnconfirmedRef.current, tab.id, line)
        dropAlert(laneAlertsRef.current, tab.key, alert)
        return `alert=${alert.kind} lane=${alert.laneTerminalId} written`
      } finally { releaseLine(claims, tab.id, line) }
    }
    const stale = (await window.operator.artifactStaleUndelivered?.(role, announceCutoff(Date.now()), tab.projectId)) ?? []
    let summarised = ''
    if (stale.length) {
      const line = staleSummary(stale)
      if (!claimLine(claims, tab.id, line)) return `stale=${stale.length} outcome=summary still being written by an earlier pass`
      try {
        if (!(await submitQueue.submit(tab.id, line, { onlyIf: stillIdle, reports: stale.map((r) => r.id) }))) return `stale=${stale.length} outcome=summary not written (draft or turn), left undelivered`
        if (submitQueue.pending(tab.id)?.text === line) {
          // Left for the next pass, up to the limit; then marked delivered with the rest (`ANNOUNCE_MAX_UNCONFIRMED`).
          if (!announceUnconfirmed(announceUnconfirmedRef.current, tab.id, line)) return `stale=${stale.length} outcome=summary unconfirmed, left undelivered`
          for (const report of stale) await window.operator.artifactMarkDelivered?.(report.id)
          refreshReports()
          return `stale=${stale.length} outcome=summary unconfirmed x${ANNOUNCE_MAX_UNCONFIRMED}, marked delivered`
        }
        announceConfirmed(announceUnconfirmedRef.current, tab.id, line)
        for (const report of stale) await window.operator.artifactMarkDelivered?.(report.id)
      } finally { releaseLine(claims, tab.id, line) }
      summarised = ` summarised=${stale.map((r) => `#${r.id}`).join(',')}`
      refreshReports()
    }
    const pending = (await window.operator.artifactUndelivered?.(role, 3, tab.projectId)) ?? []
    if (pending.length) refreshReports()
    const announced: string[] = []
    let stop = ''
    for (const report of pending) {
      // RE-ASKED PER REPORT, off the REF rather than the closure's `sessions` — the first
      // announcement is what wakes the lane, so by the second one the phase has usually
      // flipped to `running` and this closure's snapshot still says `idle`. Without this the
      // batch pasted lines 2 and 3 straight into a live composer, which is the exact race
      // reports exist to avoid. Whatever is left stays undelivered and goes out on the next
      // idle.
      if (!canAnnounceTo(sessionsRef.current.find((s) => s.terminalId === tab.id))) { stop = ' stopped=turn started'; break }
      // Mark AFTER the line has actually gone in, and only if it did. The other order
      // marked a report delivered whether or not it ever reached the composer, so a failed
      // announcement was silently swallowed — the report sat on its task and in the project
      // Comms log with nothing ever saying it had arrived.
      //
      // THE OUTCOME IS READ FROM THE QUEUE, NOT FROM A THROW. `submit` never rejects: its
      // chain ends in `.catch()` so one dropped write cannot break ordering for everything
      // queued behind it, which means a `try/catch` here is dead code that only looks like
      // a check. `pending(id)` is the real signal — it is cleared when the transcript
      // confirms a user turn for that write, and still holds the text when the write went
      // out unconfirmed (the rescue-CR path, or a lane nobody is tailing). Unconfirmed
      // leaves the row announceable; the worst case is one duplicate line, which is
      // recoverable where a silent drop is not.
      //
      // AND IT HOLDS THE BATCH. `submit` resolves on the write, but not before waiting out
      // the confirmation deadline — up to RESCUE_AFTER_MS (30s) for a lane whose turn never
      // appears, so a batch of three can occupy this coordinator for a minute and a half. That
      // is acceptable because it is serialised per coordinator and bounded: the in-flight entry
      // keeps a second pass off this tab, other coordinators are served alongside it, and the
      // alternative — firing all three and marking them — is the mid-turn paste this whole
      // guard exists to prevent.
      const line = announcement(report)
      if (!claimLine(claims, tab.id, line)) { stop = ` stopped=#${report.id} still being written by an earlier pass`; break }
      let done = false
      try {
        if (!(await submitQueue.submit(tab.id, line, { onlyIf: stillIdle, reports: [report.id] }))) { stop = ` stopped=#${report.id} not written (draft or turn), left undelivered`; break }
        if (submitQueue.pending(tab.id)?.text === line) {
          // Written and not seen in the transcript. The next pass writes it once more; after that
          // it is marked delivered, so a lane whose transcript cannot be read is not typed the same
          // line on every pass (`ANNOUNCE_MAX_UNCONFIRMED`). The batch stops either way: the lane's
          // state is unknown.
          if (!announceUnconfirmed(announceUnconfirmedRef.current, tab.id, line)) { stop = ` stopped=#${report.id} unconfirmed, left undelivered`; break }
          await window.operator.artifactMarkDelivered?.(report.id)
          stop = ` stopped=#${report.id} unconfirmed x${ANNOUNCE_MAX_UNCONFIRMED}, marked delivered`
          break
        }
        announceConfirmed(announceUnconfirmedRef.current, tab.id, line)
        await window.operator.artifactMarkDelivered?.(report.id)
        done = true
      } finally { releaseLine(claims, tab.id, line) }
      if (done) announced.push(`#${report.id}`)
    }
    const outcome = pending.length ? `announced=${announced.join(',') || 'none'}${stop}` : 'nothing pending'
    return `stale=${stale.length}${summarised} pending=${pending.length} outcome=${outcome}${alertNote}`
  }, [refreshReports, alertLaneOf])

  const announcePass = useCallback(() => {
    const inFlight = announceInFlightRef.current
    const now = Date.now()
    // A PASS HELD PAST `ANNOUNCE_IN_FLIGHT_MAX_MS` NO LONGER HOLDS THE LANE. Its entry used to stay for
    // as long as whatever held the pass lasted, and nothing was logged (2026-12-17 research).
    for (const { id, ageMs } of dropStaleInFlight(inFlight, now)) {
      const tab = terminalsRef.current.find((x) => x.id === id)
      if (tab) noteAnnounce(tab, `in flight for ${ageText(ageMs)}, dropped; the next pass serves it again`)
    }
    const serve = coordinatorsToAnnounce(terminalsRef.current, sessionsRef.current, inFlight, hasUnsentInput)
    for (const tab of terminalsRef.current) {
      const served = serve.includes(tab)
      const skip = served ? null : announceSkip(tab, sessionsRef.current, inFlight, hasUnsentInput)
      if (skip === 'not a coordinator') continue
      // IN FLIGHT IS LOGGED TOO, with its age: when it first holds the lane, then every
      // `ANNOUNCE_IN_FLIGHT_LOG_MS` while it does.
      if (skip === 'in flight') {
        if (inFlightLogDue(inFlightLoggedRef.current.get(tab.id), now)) {
          inFlightLoggedRef.current.set(tab.id, now)
          noteAnnounce(tab, `skip=in flight age=${ageText(now - (inFlight.get(tab.id)?.since ?? now))}`)
        }
      } else {
        inFlightLoggedRef.current.delete(tab.id)
        if (skip) noteAnnounce(tab, `skip=${skip}`)
      }
      // REPORTS WAITING `REPORTS_PENDING_LONG_MS` are logged with the reason, once per oldest report and reason.
      const long = reportsPendingLog(waitingReportsFor(tab, reportsRef.current), skip, now, announceOutcomeRef.current.get(tab.id))
      if (!long) pendingLoggedRef.current.delete(tab.id)
      else if (pendingLoggedRef.current.get(tab.id) !== long.key) {
        pendingLoggedRef.current.set(tab.id, long.key)
        noteAnnounce(tab, long.line)
      }
    }
    for (const tab of serve) {
      const role = (tab.roleId ?? '').toLowerCase()
      const entry: InFlightEntry = { since: now, token: ++announceTokenRef.current }
      inFlight.set(tab.id, entry)
      const outcome = (what: string) => { announceOutcomeRef.current.set(tab.id, what); noteAnnounce(tab, what) }
      void serveCoordinator(tab, role)
        .then(outcome)
        .catch((err) => outcome(`outcome=error ${err instanceof Error ? err.message : String(err)}`))
        // Only its own entry: a pass whose entry was dropped must not clear its successor's.
        .finally(() => { if (inFlight.get(tab.id)?.token === entry.token) inFlight.delete(tab.id) })
    }
  }, [noteAnnounce, serveCoordinator])

  // The newest report id, so the pass re-runs when a report lands rather than on every 4s poll.
  const newestReportId = reports.reduce((max, r) => Math.max(max, r.id), 0)
  useEffect(() => { announcePass() }, [terminals, sessions, newestReportId, announcePass])
  // A timer, not state: a tick that re-rendered this view every few seconds would cost more than
  // the pass. Timers resume after a Mac sleep, so the first tick after a wake does the catch-up.
  useEffect(() => {
    const t = window.setInterval(announcePass, ANNOUNCE_TICK_MS)
    return () => clearInterval(t)
  }, [announcePass])

  const notifiedRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    for (const tab of terminals) {
      if (!tab.worktreeBranch) continue
      const session = sessions.find((s) => s.terminalId === tab.id)
      if (!session) continue
      const prevPhase = lastPhaseRef.current[tab.id]
      lastPhaseRef.current[tab.id] = session.phase
      if (prevPhase === 'running' && session.phase === 'waiting') {
        // Verify changes exist before notifying; key by terminal+timestamp so each idle arrival fires once.
        const key = `${tab.id}-${session.lastActivityAt}`
        if (notifiedRef.current.has(key)) continue
        // With new files also when the user hides them in git: this is about what the lane left.
        window.operator.worktreeStatus(tab.cwd).then(({ changes }) => {
          if (!changes) return
          notifiedRef.current.add(key)
          pushToast({ about: { terminalId: tab.id },
            text: 'Ready for review',
            detail: `${changes} change${changes === 1 ? '' : 's'} on ${tab.worktreeBranch}`,
            kind: 'info',
            // Clicking it opens the lane, in its own project (the default click for a lane's toast).
          })
        }, () => { /* git did not answer in time: nothing to say */ })
      }
    }
  }, [sessions, terminals, pushToast, handleSelectSession])

  // Your-turn chime — a soft cue when ANY session finishes its turn
  // (running/compacting → waiting). Separate from the worktree "ready for review"
  // toast above so it fires for every session, worktree or not. The chime itself
  // is gated on the Operator-preferences toggle (off by default).
  const lastSoundPhaseRef = useRef<Record<string, string>>({})
  useEffect(() => {
    for (const s of sessions) {
      const prev = lastSoundPhaseRef.current[s.id]
      lastSoundPhaseRef.current[s.id] = s.phase
      // `asking` and `approval` chime too: the turn handed back, with a blocker on it.
      if ((prev === 'running' || prev === 'compacting') && (s.phase === 'waiting' || s.phase === 'asking' || s.phase === 'approval')) {
        playYourTurnChime()
      }
    }
  }, [sessions])

  // A LANE THAT NEEDS YOU is announced by main (electron/src/main/needs-you-watch.ts): a macOS
  // notification and the Dock badge while the user is not looking at the window. Main has the
  // window's real state and keeps running with the window closed. This sends it what only the renderer
  // knows, when that changes. Read every second, and the setting also at once when it is switched: the
  // window can be closed within that second, and main would keep the old one (review #5182 H2).
  useEffect(() => {
    let sent = ''
    const tell = () => {
      const context = {
        enabled: notificationsEnabled(),
        names: customNamesRef.current,
        stranded: terminalsRef.current.filter((t) => strandedSubmission(t.id)).map((t) => t.id),
      }
      const next = JSON.stringify(context)
      if (next === sent) return
      sent = next
      window.operator.needsYouContext?.(context)
    }
    tell()
    const t = window.setInterval(tell, 1000)
    const off = onNotificationsChange(tell)
    return () => { clearInterval(t); off() }
  }, [])
  // A needs-you notification was clicked: main has shown and focused the window; open the lane. By its
  // KEY: a lane resumed in place since the notice (an idle coordinator, most often) has a new id.
  useEffect(() => window.operator.onNeedsYouOpen?.((laneKey) => {
    const tab = terminalsRef.current.find((t) => t.key === laneKey)
    if (tab) openLaneRef.current(tab.id)
  }), [])

  /** ⌘W armed on a mid-turn lane: which one, until when, and the toast that says so. */
  const closeKeyArmRef = useRef<(CloseKeyArm & { toastId: string }) | null>(null)
  /** Close `active`, or arm first when it is mid-turn (lib/close-key). ⌘W and the palette's "Close
   *  this session" share the arm, so a second ask from either within CONFIRM_MS closes (review r2:
   *  the palette item carries the ⌘W hint and closed a mid-turn lane on one Enter). `again` is the
   *  toast's wording for the second ask. */
  const closeOrArm = (active: AgentSession, repeat: boolean, again: (name: string) => string) => {
    // No terminal, so no turn to lose: closed at once, as the palette always did.
    if (!active.terminalId) { void handleCloseSession(active); return }
    const armed = closeKeyArmRef.current
    const action = closeKeyAction({ terminalId: active.terminalId, status: active.status, phase: active.phase }, armed, Date.now(), repeat)
    if (action === 'ignore') return
    if (action === 'arm') {
      if (armed) dismissToast(armed.toastId)
      const name = sessionLabel({ session: active, role: roleOf(active), customName: customNames[active.id] })
      const toastId = pushToast({ about: { terminalId: active.terminalId }, text: again(name) })
      closeKeyArmRef.current = { terminalId: active.terminalId, until: Date.now() + CONFIRM_MS, toastId }
      setTimeout(() => dismissToast(toastId), CONFIRM_MS)
      return
    }
    if (armed) dismissToast(armed.toastId)
    closeKeyArmRef.current = null
    void handleCloseSession(active)
  }
  const closeOrArmRef = useRef(closeOrArm)
  closeOrArmRef.current = closeOrArm

  /** Open a lane by terminal id, in whichever project it is: the ⌘1-9 path, with the project taken
   *  from the tab, since the tailer's session does not carry one. */
  const openLane = (terminalId: string) => {
    const t = terminalsRef.current.find((x) => x.id === terminalId)
    if (!t) return
    const hookSession = sessionsRef.current.find((s) => s.terminalId === t.id)
    if (hookSession) {
      handleSelectSession({ ...hookSession, projectId: t.projectId ?? hookSession.projectId })
    } else {
      setActiveTerminalId(t.id)
      setActiveSessionId(`local-${t.id}`)
      setActiveFolderPrefs(null)
      setGlobalPrefsActive(false)
      if (t.projectId) setActiveProjectId(t.projectId)
    }
  }
  const openLaneRef = useRef(openLane)
  openLaneRef.current = openLane
  openLaneByIdRef.current = openLane
  /** ⌘J and the palette: open the next lane that needs you, across every project (lib/needs-you):
   *  lanes asking first, then coordinators that asked you something, then any coordinator between
   *  turns; wraps. A short toast when there is none. */
  const jumpToNeedsYou = async () => {
    // Main keeps the turn floors, so a coordinator's stale question reads the same here and in the
    // notifier. Without them the jump still works.
    const floors = await Promise.resolve(window.operator.needsYouTurnFloors?.()).catch(() => undefined)
    const lanes = needsYouLanes(terminalsRef.current, sessionsRef.current, projectsRef.current,
      (session, role) => sessionLabel({ session, role, customName: customNamesRef.current[session.id] }), (id) => !!strandedSubmission(id),
        (id) => floors?.[id])
    const next = nextNeedsYou(needsYouQueue(lanes, projectsRef.current.map((p) => p.id)), activeTerminalIdRef.current)
    if (next) openLane(next.terminalId)
    else pushToast({ about: 'app', text: 'No lane needs you right now' })
  }

  // Global keyboard shortcuts: Cmd+N new session, Cmd+W close active session,
  // Cmd+1..9 switch to local terminal by index.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Shared predicate with the terminal's key handler (lib/key-routing) so the
      // two can't disagree about which chords belong to the app vs the pty.
      if (!isAppChord(e)) return
      // ⌘⇧O and ⌘⇧P both leave for the gallery. Checked before the unshifted keys so neither
      // can read as ⌘O / ⌘P. ⌘⇧P used to open the sidebar's project-switcher popover; that
      // popover is gone, and the gallery is now the one place that lists every project — so
      // the chord keeps meaning "go to projects" rather than becoming dead muscle memory.
      if (e.shiftKey && (e.key === 'o' || e.key === 'O' || e.key === 'p' || e.key === 'P')) {
        e.preventDefault()
        handleShowGallery()
        return
      }
      if (e.key === 'k' || e.key === 'K') {
        e.preventDefault()
        setPaletteOpen((open) => !open)
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault()
        handleNewSession()
      } else if (e.key === 'b' || e.key === 'B') {
        e.preventDefault()
        toggleSidebar()
      } else if (e.key === 'j' || e.key === 'J') {
        // The next lane that needs you, in any project.
        e.preventDefault()
        jumpToNeedsYou()
      } else if (e.key === 'e' || e.key === 'E') {
        // Quick-switch the Preview between Interact and Annotate.
        e.preventDefault()
        togglePreviewAnnotate()
      } else if (e.key === 'w' || e.key === 'W') {
        // ALWAYS preventDefault, even with nothing to close. The File menu's native
        // `performClose:` is also bound to ⌘W, so falling through here doesn't close a lane —
        // it closes the WINDOW, which is the same blast radius as the red traffic-light, for a
        // shortcut people believe is lane-scoped. ⌘W with nothing to close is a no-op.
        e.preventDefault()
        const active = allSidebarSessions.find((s) => s.id === activeSessionId)
        if (active && active.terminalId && localTerminalIds.has(active.terminalId)) {
          // A LANE MID-TURN ARMS FIRST (lib/close-key). One press ended it, and the close forgets
          // its saved session, so the turn was lost with no way to resume it. The mouse routes
          // take two clicks. The second press within CONFIRM_MS closes; an idle or waiting lane
          // closes on the first, as before.
          closeOrArmRef.current(active, e.repeat, (name) => `Press ⌘W again to close ${name} — it is mid-turn`)
        }
      } else if (e.key >= '1' && e.key <= '9') {
        const idx = parseInt(e.key, 10) - 1
        const t = shortcutTerminals[idx]
        if (t) {
          e.preventDefault()
          // Synthesize a select via the same path used by sidebar click
          const hookSession = sessions.find((s) => s.terminalId === t.id)
          if (hookSession) {
            handleSelectSession(hookSession)
          } else {
            setActiveTerminalId(t.id)
            setActiveSessionId(`local-${t.id}`)
            setActiveFolderPrefs(null)
            setGlobalPrefsActive(false)
            if (t.projectId) setActiveProjectId(t.projectId) // scope follows focus (rule 1)
          }
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [handleNewSession, handleCloseSession, handleSelectSession, toggleSidebar, allSidebarSessions, activeSessionId, localTerminalIds, shortcutTerminals, sessions, handleShowGallery, activeProjectId, roleOf, customNames, pushToast, dismissToast, togglePreviewAnnotate])

  // The scratch shell on screen is the active lane's (lib/scratch-shell): keyed by the lane's key,
  // so a restart, suspend or wake keeps it.
  const shellOwner = scratchShellOwner(terminals.find((t) => t.id === activeTerminalId), activeSessionId)
  shellOwnerRef.current = shellOwner
  const shellOpen = !!(shellOwner && shellOpenBy[shellOwner])

  // Esc closes the scratch terminal hub (ShellSheet) when it's open. Only mounted while open,
  // and CAPTURE phase + stopPropagation so it beats the sheet's xterm (which would otherwise
  // swallow Esc into the pty). With the hub closed there's no listener, so Esc reaches the
  // main terminal normally (vim, etc.).
  useEffect(() => {
    if (!shellOpen) return
    const onEsc = (e: KeyboardEvent) => {
      // Esc in a terminal's find bar closes the bar, not the hub (TerminalFindBar).
      if (e.target instanceof Element && e.target.closest('[data-terminal-find]')) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeShell()
      }
    }
    window.addEventListener('keydown', onEsc, { capture: true })
    return () => window.removeEventListener('keydown', onEsc, { capture: true } as EventListenerOptions)
  }, [shellOpen, closeShell])

  // Saved sessions not currently open — offered for restore on the splash & palette.
  const restorableSessions = useMemo(() => {
    const liveKeys = new Set(terminals.map((t) => t.key))
    return savedSessions
      .filter((s) => !liveKeys.has(s.key))
      .sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt))
  }, [savedSessions, terminals])
  /** What "Resume N agents" and "Resume project" offer: not a row with no conversation (QA D2). The
   *  splash list keeps every row, with its "clean" reopen. */
  const resumeOffered = useMemo(() => offeredForResume(restorableSessions, noTurnIds), [restorableSessions, noTurnIds])

  // (The "open at last quit" key set — `operator.lastOpenKeys` — was read only by the
  // sidebar's dormant-session list, which is now a Recent PROJECTS list; restoring an
  // individual session lives on the splash, ⌘K, and the workspace's "Resume N agents".)

  // Match on the session id, but fall back to the active terminal: when a session
  // ends it drops out of getSessions() and its sidebar id flips from the hook id
  // to `local-<tid>`, which would otherwise leave activeSessionId stale and
  // activeSession undefined (blank toolbar over a still-open terminal).
  const activeSession =
    allSidebarSessions.find((s) => s.id === activeSessionId) ??
    (activeTerminalId ? allSidebarSessions.find((s) => s.terminalId === activeTerminalId) : undefined)

  // Debug diagnostic (⌘K "Dump terminal buffer"): make the recurring composer
  // garble decidable — buffer corruption vs pixel-only compositing. Walks the LIVE
  // xterm buffer read-only (the on-screen rows + ~50 lines of scrollback tail) via
  // translateToString and writes it to ~/.operator/terminal-dumps/. If the dumped
  // buffer is clean while the screen is garbled → the corruption is pixel-only.
  // Ids, not the session object: the object changes with every event of the active lane, and
  // recreating this callback on each one would link renders the way `setPanelOpen` describes.
  const activeSessionKey = activeSession?.id
  const activeSessionTerminalId = activeSession?.terminalId
  const handleDumpBuffer = useCallback(async () => {
    const tid = activeSessionTerminalId ?? activeTerminalId
    if (!tid) { pushToast({ about: 'app', text: 'No active terminal to dump', kind: 'error' }); return }
    const term = getTerminal(tid)
    if (!term) { pushToast({ about: 'app', text: 'Terminal buffer not available', kind: 'error' }); return }

    const buf = term.buffer.active
    const rows = term.rows
    const TAIL = 50
    const start = Math.max(0, buf.length - (rows + TAIL))
    const lines: string[] = []
    for (let i = start; i < buf.length; i++) {
      lines.push(buf.getLine(i)?.translateToString(true) ?? '')
    }

    const now = new Date()
    const sid = activeSessionKey ?? tid
    const short = (s: string, fallback: string) => s.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || fallback
    // BOTH ids in the NAME, not just the body: a garble report is matched against a pty,
    // and terminal ids are what the backend and the heal loop talk about. Two dumps of the
    // same session across a restart carry different terminal ids, and that difference is
    // the first thing you want to see in a directory listing.
    const shortId = short(sid, 'session')
    const shortTid = short(tid, 'term')
    const ts = now.toISOString().replace(/[:.]/g, '-')
    const content =
      [`# terminal buffer dump`,
        `timestamp: ${now.toISOString()}`,
        `sessionId: ${sid}`,
        `terminalId: ${tid}`,
        `size: ${term.cols}x${rows}  bufferLength: ${buf.length}  dumped: ${start}..${buf.length - 1}`,
        ``].join('\n') + lines.join('\n') + '\n'

    try {
      // folderPrefsSaveMd is a generic verbatim text writer that creates parent
      // dirs — reused here so the diagnostic needs no new bridge/Rust surface.
      const path = `${await window.operator.operatorHome()}/terminal-dumps/${shortId}-${shortTid}-${ts}.txt`
      await window.operator.folderPrefsSaveMd(path, content)
      pushToast({ about: 'app', text: 'Terminal buffer dumped', kind: 'success', detail: path })
    } catch (e) {
      pushToast({ about: 'app', text: 'Buffer dump failed', kind: 'error', detail: String(e) })
    }
  }, [activeSessionKey, activeSessionTerminalId, activeTerminalId, pushToast])

  // "Capture lane output" (View menu and ⌘K): everything the focused lane's terminal holds, in one
  // private folder, for finding out why rows are missing. The folder is revealed only after it is
  // written: Finder takes focus from the lane. No dialog first, for the same reason.
  const handleCaptureLane = useCallback(async () => {
    const tid = activeSessionTerminalId ?? activeTerminalId
    if (!tid) { pushToast({ about: 'app', text: 'No lane is open to capture', kind: 'error' }); return }
    const about = { terminalId: tid }
    const session = sessionsRef.current.find((s) => s.terminalId === tid)
    const tab = terminalsRef.current.find((t) => t.id === tid)
    const lane = session
      ? sessionLabel({ session, role: roleOfRef.current(session), customName: customNamesRef.current[session.id], fallback: tab?.roleId ?? 'lane' })
      : tab?.roleId ?? 'lane'
    try {
      const captured = await captureLane(tid, lane)
      if (!captured) {
        pushToast({ about, text: 'Nothing to capture', kind: 'error', detail: 'This lane has had no terminal since Operator started, so there is no output to read.' })
        return
      }
      if (captured === 'closed') {
        pushToast({ about, text: 'The lane was closed during the capture', kind: 'error', detail: 'Its output went with it, so nothing was written.' })
        return
      }
      const { dir, rawOutputGone, unparsed } = captured
      pushToast({ about, text: rawOutputGone ? 'Only the terminal buffers were captured' : 'Lane output captured', kind: 'success',
        detail: `${rawOutputGone ? 'The raw output is gone, because the lane was suspended or closed. ' : unparsed ? 'The lane was still printing, so its newest rows are only in history.bin. ' : ''}It holds what this lane printed, so treat it as private. Only your user account can read it, and it was not sent anywhere. ${dir}` })
      await window.operator.revealPath(dir)
    } catch (e) {
      pushToast({ about, text: 'The lane output was not captured', kind: 'error', detail: String(e) })
    }
  }, [activeSessionTerminalId, activeTerminalId, pushToast])

  // Adopt transcript-reported model CHANGES into the tab. The first report just fills the
  // blank for account-default launches (handled by the ?? merge in localSessions); a change
  // from one reported model to another means the model really switched mid-session (e.g. the
  // user typed /model in the terminal, which Operator can't see) — adopt it so the sidebar
  // label and composer pill follow. Keyed per terminal; skips the '<synthetic>' placeholder.
  const lastTranscriptModelRef = useRef<Record<string, string>>({})
  useEffect(() => {
    const updates: Array<{ tid: string; model: string }> = []
    for (const s of sessions) {
      const tid = s.terminalId
      if (!tid || !s.model || s.model.startsWith('<')) continue
      const prev = lastTranscriptModelRef.current[tid]
      lastTranscriptModelRef.current[tid] = s.model
      if (prev && prev !== s.model) updates.push({ tid, model: s.model })
    }
    if (updates.length) {
      setTerminals((prev) => prev.map((t) => {
        const u = updates.find((x) => x.tid === t.id)
        return u ? { ...t, model: u.model } : t
      }))
    }
  }, [sessions])

  // Persist a tuning change onto the active session's tab, so the toolbar chip survives a tab
  // switch and the new value is written into the durable SavedSession. Keyed by terminalId.
  const patchActiveTerminal = useCallback((patch: Partial<TerminalTab>) => {
    const tid = activeSession?.terminalId
    if (!tid) return
    setTerminals((prev) => prev.map((t) => (t.id === tid ? { ...t, ...patch } : t)))
  }, [activeSession?.terminalId])

  // Single source of truth for content area routing. Order = priority.
  const contentMode: 'folderPrefs' | 'globalPrefs' | 'agents' | 'tuning' | 'prefs' | 'localTerminal' | 'project' | 'gallery' = useMemo(() => {
    if (prefsViewActive) return 'prefs'
    if (agentsViewActive) return 'agents'
    if (tuningViewActive) return 'tuning'
    if (globalPrefsActive) return 'globalPrefs'
    if (activeFolderPrefs) return 'folderPrefs'
    // Only 'localTerminal' if the active id still refers to a live terminal — a
    // stale activeTerminalId (e.g. left set after its tab was removed) would
    // otherwise render neither the terminal container (needs terminals.length>0)
    // nor the gallery, i.e. a blank screen.
    if (activeTerminalId && terminals.some((t) => t.id === activeTerminalId)) return 'localTerminal'
    // Inside a project with no session focused → Project Home, on Team.
    if (activeProjectId && projects.some((p) => p.id === activeProjectId)) return 'project'
    return 'gallery'
  }, [prefsViewActive, agentsViewActive, tuningViewActive, globalPrefsActive, activeFolderPrefs, activeTerminalId, terminals, activeProjectId, projects])
  /** The rail is at 70: always on the gallery, and wherever ⌘B collapsed it. */
  const railCollapsed = contentMode === 'gallery' || sidebarCollapsed

  // KEYBOARD FOCUS ON APP ACTIVATION (lib/use-refocus-on-activate, rules in lib/refocus). A lane counts as
  // on screen only when its terminal is what you see: the session view, the terminal main view, a live
  // tab, and not the diff review laid over it. Other views may offer a primary input instead
  // (`data-primary-input`); none does since the Board's task composer was deleted.
  const activationViewRef = useRef<ActivationView>({})
  {
    const tab = terminals.find((t) => t.id === activeTerminalId)
    const onScreen = contentMode === 'localTerminal' && mainView === 'terminal' && !!tab && !tab.ended
      && reviewingTerminalId !== activeTerminalId
    activationViewRef.current = { laneOnScreen: onScreen ? tab!.id : undefined }
  }
  useRefocusOnActivate(() => activationViewRef.current)

  // ── WHERE YOU WERE ────────────────────────────────────────────────────────────────────────
  // Written on CHANGE, never only at quit. An app that records your place solely on a clean
  // exit loses it to exactly the stop this feature exists to survive.
  // WHERE "CONTINUE" GOES after a launch opened on the home overview (lib/workspace `launchLanding`).
  // Cleared the moment you go anywhere but the gallery: by then you have chosen, and the offer
  // would be pointing at a place you already left.
  const [continueTarget, setContinueTarget] = useState<ContinueTarget | null>(null)
  /** The last project you were IN, persisted as `Workspace.lastProjectId` so the offer survives a
   *  launch spent entirely on the overview. */
  const lastProjectRef = useRef<string | null>(null)
  /** Land on a recorded view. Takes a `NavOrigin` — a `ContinueTarget` with the four extra facts
   *  a BACK control needs and the launch offer never did (which gallery tab; which of the two
   *  pages that both report `mode: 'prefs'`; which tab of Global settings; which lane).
   *
   *  IT CLEARS WHAT IT USED TO LEAVE STANDING, and the reason is the ORDER in `contentMode`. The
   *  four flags below cover `prefs`, `agents`, `tuning` and `globalPrefs`, and setting them false
   *  is enough to leave any of those. `activeFolderPrefs` is the fifth and LOWEST of the page
   *  flags — but it still ranks above `localTerminal`, `project` and `gallery`, so leaving it set
   *  pinned you to the per-project settings page: the old `applyView` set six states and changed
   *  nothing on screen. A stale `activeTerminalId` is the same trap one rung down, turning a
   *  'project' landing into `localTerminal`.
   *
   *  So both are cleared — EXCEPT when the target names a lane, which is the one view whose
   *  restoration needs them. The session id is resolved here rather than recorded: a lane's
   *  session object can be replaced while the user sits in settings, and `handleOpenProject`
   *  already resolves it this way. */
  const applyView = useCallback((v: NavOrigin) => {
    setActiveProjectId(v.projectId)
    setProjectTab(v.projectTab)
    setPrefsViewActive(v.mode === 'prefs' && !v.folderPrefs)
    setAgentsViewActive(v.mode === 'agents')
    setTuningViewActive(v.mode === 'tuning')
    setGlobalPrefsActive(v.mode === 'globalPrefs')
    if (v.mode === 'globalPrefs') setGlobalPrefsTab(v.globalPrefsTab)
    setActiveFolderPrefs(v.folderPrefs ? { ...v.folderPrefs } : null)
    // Only when the target names one: a `ContinueTarget` from the launch plan doesn't, and
    // overwriting the tab with a default would move a screen nobody asked to move.
    if (v.galleryTab) setGalleryTab(v.galleryTab)
    if (v.lane) {
      setActiveTerminalId(v.lane.terminalId)
      setActiveSessionId(sessionsRef.current.find((x) => x.terminalId === v.lane!.terminalId)?.id ?? `local-${v.lane.terminalId}`)
    } else {
      setActiveSessionId(null)
      setActiveTerminalId(null)
    }
  }, [])
  const continueWhereYouWere = useCallback(() => {
    if (!continueTarget) return
    setContinueTarget(null)
    applyView(continueTarget)
  }, [continueTarget, applyView])
  useEffect(() => {
    if (contentMode !== 'gallery' && continueTarget) setContinueTarget(null)
  }, [contentMode, continueTarget])

  // ── WHERE YOU CAME FROM, part 2: keeping the record current ───────────────────────────────
  //
  // The view on screen as a PLACE, refreshed after every commit. Read by `recordOrigin` from the
  // click handler that is about to leave it, which is why it is a ref and not a dependency: those
  // handlers are deliberately stable, and this value changes on every navigation.
  const currentView = useMemo(() => describeOrigin({
    contentMode,
    projectId: activeProjectId,
    projectTab,
    galleryTab,
    folderPrefs: activeFolderPrefs,
    globalPrefsTab,
    terminalId: activeTerminalId,
  }), [contentMode, activeProjectId, projectTab, galleryTab, activeFolderPrefs, globalPrefsTab, activeTerminalId])
  useEffect(() => { currentViewRef.current = currentView }, [currentView])

  // Cleared the moment you are no longer on a page that has a back control — by then you left by
  // some other door, and a chain kept across that would send you back to a screen two navigations
  // old. Same shape as the `continueTarget` reset above.
  useEffect(() => {
    if (!isPageMode(contentMode) && originStack.length) setOriginStack([])
  }, [contentMode, originStack.length])

  /** The lane the control would name, IF the top of the chain names one and it is still open.
   *
   *  THE EXISTENCE GUARD lives in this list. `contentMode` calls a lane on screen by exactly this
   *  test — `terminals.some(t => t.id === activeTerminalId)` — so the control and the router agree
   *  about what exists. A lane that ended, was closed, or had its worktree reaped drops out, the
   *  label comes back null, and no control renders. It is NEVER replaced by the lane's project.
   *
   *  Built for the one lane that matters rather than for every open terminal: the chain names at
   *  most one place at a time, and the rest would be work nothing reads.
   *
   *  The name comes from `lib/session-label`, the app's one label ladder — a user rename, then the
   *  lane it was launched on, then its own first prompt, then the model. The same words the rail,
   *  the palette and the dashboard use, so the control names the lane the way the user knows it. */
  const backLanes = useMemo((): LaneRef[] => {
    const tid = originStack[originStack.length - 1]?.lane?.terminalId
    if (!tid) return []
    const t = terminals.find((x) => x.id === tid)
    if (!t) return []
    const s = allSidebarSessions.find((x) => x.terminalId === tid)
    const project = t.projectId ? projects.find((p) => p.id === t.projectId) : undefined
    const role = t.roleId ? project?.roster?.find((r) => r.id === t.roleId) : undefined
    const name = s
      ? sessionLabel({ session: s, role, customName: customNames[s.id], fallback: s.projectName || 'Session' })
      : (role?.name ?? 'Session')
    return [{ terminalId: tid, name }]
  }, [originStack, terminals, allSidebarSessions, projects, customNames])

  /** The control PageShell renders, or null for none. Null whenever there is no origin — a reload,
   *  or a page the launch plan restored straight into — and null again when the origin has since
   *  stopped existing: a forgotten project, a lane that ended. Never a control that guesses. */
  const pageBack = useMemo(() => {
    const top = originStack[originStack.length - 1]
    if (!top) return null
    const label = originLabel(top, projects, backLanes)
    // The project it names has been forgotten since, or the lane it names has ended. A label is a
    // promise about where the press lands; with nowhere to land, no control.
    if (!label) return null
    return {
      label,
      onBack: () => {
        // Pop only the entry this control was built for. A double press within one render would
        // otherwise unwind two steps — the second press still holds the first's `top`.
        setOriginStack((prev) => {
          const head = prev[prev.length - 1]
          return head && originKey(head) === originKey(top) ? prev.slice(0, -1) : prev
        })
        applyView(top)
      },
    }
  }, [originStack, projects, backLanes, applyView])

  // projectId → durable key of the agent last selected there. Kept in a ref because
  // `handleOpenProject` is a stable callback that reads refs by design, and this is exactly the
  // kind of value that must be current at the moment of the click rather than at the moment the
  // callback was built. Persisted inside the workspace snapshot — one record, see its type.
  const lastAgentRef = useRef<Record<string, string>>({})
  // Lanes that were live before the restart, in EVERY project, and have not been resumed or
  // dismissed yet: the last run's, and the run before's (lib/workspace `carriedLaneKeys`). The
  // persist effect keeps them in the snapshot; the gallery overview's resume card offers them.
  // State, not a ref, because the card renders from it.
  const [pendingLanes, setPendingLanes] = useState<PendingLanes>(NO_PENDING)
  // Their folders known to be gone, for the card's "left out" line. Filled once at launch.
  const [pendingMissing, setPendingMissing] = useState<ReadonlySet<string>>(() => new Set())
  // A lane that comes back (from the card, the sidebar, Project Home, anywhere) is no longer
  // pending. Dropping it here rather than filtering at read time keeps a lane resumed and later
  // suspended from reappearing as "from your last session".
  useEffect(() => {
    const live = new Set(terminals.map((t) => t.key))
    if (![...pendingLanes.lastRun, ...pendingLanes.older].some((k) => live.has(k))) return
    setPendingLanes((prev) => ({ lastRun: prev.lastRun.filter((k) => !live.has(k)), older: prev.older.filter((k) => !live.has(k)) }))
  }, [terminals, pendingLanes])
  // True once the launch restore below has finished reading the snapshot (or decided there was
  // nothing to read). Declared here because the PERSIST effect is gated on it — see there.
  const [restoreSettled, setRestoreSettled] = useState(false)
  // Set by the launch restore when main handed it a last-run record: the persist effect's first
  // write tells main it has them (`previousRunTaken`), so main stops carrying them.
  const lastRunToTakeRef = useRef(false)

  // ⚠ Gated on `restoreSettled`, and that gate is the whole reason this works. Both effects key
  // off `savedHydrated`, so without it the persist ran FIRST — writing the fresh, default state
  // (gallery, board, no live keys) over the snapshot a beat before the restore read it. The
  // symptom was a restore that "worked" but always landed on the defaults, which reads as the
  // feature being broken rather than as a race. Nothing may write the snapshot until the launch
  // has finished reading it.
  useEffect(() => {
    if (!savedHydrated || !restoreSettled) return // pre-restore state is a seed, not a place
    const focused = allSidebarSessions.find((s) => s.id === activeSessionId)
    // RECORDED ON SELECTION, not on quit — same reasoning as the snapshot itself: it has to
    // survive a crash. A selection only counts when we can name both halves durably.
    if (focused?.savedKey && focused.projectId) {
      lastAgentRef.current = { ...lastAgentRef.current, [focused.projectId]: focused.savedKey }
    }
    const snapshot: Workspace = {
      v: WORKSPACE_VERSION,
      projectId: activeProjectId,
      // `localTerminal` is this view's name for "a lane is focused"; the workspace calls it
      // `session`, because what it records is the LANE, not the pty that happened to serve it.
      mode: contentMode === 'localTerminal' ? 'session'
        : contentMode === 'folderPrefs' ? 'prefs'
        : contentMode,
      projectTab,
      // The lane's DURABLE key, not its terminal id — `SavedSession.terminalId`'s own comment
      // says it is stale after a restart, and it is.
      focusedKey: focused?.savedKey,
      // The resume offer has to be "the ones you had". `savedSessions` cannot answer that: it
      // keeps every session never explicitly closed, including ones from earlier runs.
      //
      // ⚠ CARRIED FORWARD until resumed or dismissed. The obvious version — always write the
      // current terminals — erases the offer the moment it is restored: launch with the setting
      // off, the restore reads "four lanes", nothing is spawned, and the very next snapshot
      // records zero. So the earlier runs' lanes not yet back are written alongside this run's
      // (lib/workspace `snapshotLaneKeys`), across every project, not only the focused one.
      // A lane that ended on its own is left out of this run's; one ended by the quit is not.
      ...snapshotLaneKeys(terminals, pendingLanes),
      lastAgentByProject: lastAgentRef.current,
      lastProjectId: (lastProjectRef.current = activeProjectId ?? continueTarget?.projectId ?? lastProjectRef.current),
      at: new Date().toISOString(),
    }
    try {
      localStorage.setItem(WORKSPACE_KEY, JSON.stringify(snapshot))
      // The previous run's lanes are in this snapshot now (owed or live): main can stop carrying them.
      if (lastRunToTakeRef.current) {
        lastRunToTakeRef.current = false
        window.operator.previousRunTaken?.().catch(() => {})
      }
    } catch { /* quota */ }
  }, [savedHydrated, restoreSettled, activeProjectId, contentMode, projectTab, activeSessionId, allSidebarSessions, terminals, continueTarget, pendingLanes])

  // SUSPENDED LANES COME BACK SUSPENDED (lib/idle-suspend). A lane suspended while idle had no CLI
  // when the app ended, and starting it now would cancel the saving, so it is restored as a tab
  // with no pty that resumes on focus, typing or a message. Its saved row says so; main's last-run
  // record covers a row the renderer had not written yet. After the launch restore, which reads
  // "no tabs" as a launch and "tabs" as a reload.
  const [suspendedRestored, setSuspendedRestored] = useState(false)
  useEffect(() => {
    if (!savedHydrated || !reattachDone || !restoreSettled || suspendedRestored) return
    let live = true
    void (async () => {
      const [kind, previous] = await Promise.all([launchKind(), previousRun()])
      if (!live) return
      // Main's record describes the run before this one, so it is read on a launch only. A key it
      // lists as live was live at the end, whatever the row says, and crash auto-resume owns it.
      // ONE TAB PER KEY (review M2): not for a key that has a tab, nor one whose restore is in
      // flight and has no tab yet, which would end up with a live tab beside the placeholder.
      const tabs = suspendedRowsToRestore(savedSessionsRef.current, {
        tabs: terminalsRef.current.map((t) => t.key),
        restoring: restoringKeysRef.current,
        fromMain: kind === 'launch' ? previous?.suspended ?? [] : [],
        liveAtEnd: kind === 'launch' ? previous?.lanes.map((l) => l.key) ?? [] : [],
      })
        .map((sv): TerminalTab => ({ ...placeholderTab(sv, new Date().toISOString()), effortLevel: migrateEffort(sv.effortLevel) }))
      if (tabs.length) {
        terminalsRef.current = [...terminalsRef.current, ...tabs.filter((t) => !terminalsRef.current.some((x) => x.key === t.key))]
        setTerminals((prev) => [...prev, ...tabs.filter((t) => !prev.some((x) => x.key === t.key))])
      }
      setSuspendedRestored(true)
    })()
    return () => { live = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedHydrated, reattachDone, restoreSettled, suspendedRestored])

  // What the old renderer owed a lane whose terminal is gone (review S6): a lane suspended across
  // the reload is woken with it, as the suspend's divert would have; any other ended.
  useEffect(() => {
    if (!suspendedRestored || !owedToWake.length) return
    setOwedToWake([])
    for (const { o, tab } of wakeOrEnded(owedToWake, terminalsRef.current)) {
      const lane = { projectId: o.projectId, roleId: o.roleId }
      if (!tab) { reportUndeliveredRef.current(o.terminalId, o.text, 'ended', lane); continue }
      void wakeLaneRef.current(tab, o.text).then((next) => {
        if (!next || next === 'timed-out') reportUndeliveredRef.current(tab.id, o.text, next ? 'waited' : 'resume', lane)
        else if (o.held) markHeldRecord(next.id, o.text, false, lane)
      })
    }
  }, [suspendedRestored, owedToWake, markHeldRecord])

  // Main records the suspended set in last-run.json; told whenever it changes, once the restore
  // above has put this run's set together.
  useEffect(() => {
    if (!suspendedRestored) return
    void reportSuspended(terminals)
  }, [terminals, suspendedRestored, reportSuspended])

  // A CLOSED LANE OR PROJECT TAKES ITS SCRATCH SHELL WITH IT. Every shell whose lane is no longer a
  // tab, being restored, or owed from the last run is ended in main, and its open state dropped.
  // Not before the launch restore has settled (`suspendedRestored` comes last): until then the tab
  // list is not the session's, and a shell that survived a renderer reload would be ended.
  useEffect(() => {
    if (!suspendedRestored) return
    const keep = shellOwnersToKeep(terminals, [...restoringKeysRef.current, ...pendingLanes.lastRun, ...pendingLanes.older])
    void window.operator.shellReleaseExcept?.(keep)
    setShellOpenBy((s) => prunedShellState(s, keep))
  }, [terminals, pendingLanes, suspendedRestored])

  // ── AND PUTTING YOU BACK ──────────────────────────────────────────────────────────────────
  // ⚠ RUNS EXACTLY ONCE, AT LAUNCH. This is NOT "restore where I was" as a general rule, and the
  // distinction is load-bearing: `handleOpenProject` deliberately re-applies `landingFor` rather
  // than restoring a remembered view, because re-entering a project mid-session is a different
  // event from starting the app. Both behaviours are correct and they look contradictory side by
  // side — the `restoredRef` guard is the boundary between them. Do not remove one thinking it
  // duplicates the other.
  //
  // Gated on `reattachDone` because ptys can survive a renderer reload: if the terminals came
  // back, you were never away, and there is nothing to restore.
  // Claim the launch as early as this view mounts, not only when the restore below gets to it: if
  // this first renderer died in between, the respawn would otherwise be taken for the launch.
  useEffect(() => { void launchKind() }, [])
  const restoredRef = useRef(false)
  useEffect(() => {
    if (!savedHydrated || !reattachDone || restoredRef.current) return
    restoredRef.current = true
    // Which carried lanes have no folder any more, for the card. Asked on a reload too, so the
    // card's "left out" line is right after one.
    const missingFolders = async (keys: Iterable<string>): Promise<Set<string>> => {
      const wanted = new Set(keys)
      const missing = new Set<string>()
      await Promise.all(savedSessions.filter((s) => wanted.has(s.key)).map(async (s) => {
        try {
          // `pathExists`, not `worktreeStatus`: the latter reports `valid: false` for any
          // folder that isn't a git repo, which would call a perfectly good directory gone.
          if ((await window.operator.pathExists?.(s.cwd)) === false) missing.add(s.cwd)
        } catch { /* unknown → assume present; a wrong "gone" is worse than a late one */ }
      }))
      return missing
    }
    // Every path below must release the persist gate, including the ones that restore nothing.
    if (terminals.length > 0) {
      // ptys survived: a reload, not a restart. The previous run's lanes not yet resumed are still
      // owed, so carry them, or the first snapshot of this renderer would drop them. Same run, so
      // the snapshot is right and main's last-run record (the run before) is not used for keys.
      const live = new Set(terminals.map((t) => t.key))
      const carried = carriedLaneKeys(readWorkspace(localStorage.getItem(WORKSPACE_KEY)), savedSessions, { relaunch: false, live })
      setPendingLanes(carried)
      setRestoreSettled(true)
      void (async () => {
        releasedKeysRef.current = new Set((await previousRun())?.released ?? [])
        setPendingMissing(await missingFolders([...carried.lastRun, ...carried.older]))
      })()
      return
    }

    void (async () => {
      // LAUNCH OR RELOAD, asked of main (lib/launch-kind). A launch opens on the home overview with
      // where you were one click away; a reload (watchdog respawn, crash, ⌘R) restores it as before.
      // One IPC round trip, while the window is still hidden behind the launch splash.
      // With it, main's record of the last run (last-run.json): which lanes its pty table had and
      // whether it ended through teardown.
      const [kind, previous] = await Promise.all([launchKind(), previousRun()])
      releasedKeysRef.current = new Set(previous?.released ?? [])
      // On a relaunch main's record is "the lanes the last run had"; the snapshot's own `liveKeys`
      // are the fallback when there is no record. A reload is the same run: the snapshot stands.
      const stored = kind === 'reload'
        ? readWorkspace(localStorage.getItem(WORKSPACE_KEY))
        : withLastRun(readWorkspace(localStorage.getItem(WORKSPACE_KEY)), previous)
      // Main carries those lanes in this run's record until they are in a snapshot of ours: the
      // persist effect tells it after its first write. A reload does not, because it does not read
      // main's record; main then carries them to the end of the run, which offers them again at
      // most once.
      if (kind !== 'reload' && previous) lastRunToTakeRef.current = true
      if (!stored) {
        if (kind === 'launch') { setActiveProjectId(null); setGalleryTab('overview') }
        setRestoreSettled(true)
        return
      }

      // Carried so the offer survives a second restart (see the persist effect). The WHOLE previous
      // set, not `plan.lanes`: the plan is scoped to the focused project, and carrying it wrote one
      // project's lanes over seven projects' on 2026-10-06.
      const carried = carriedLaneKeys(stored, savedSessions, { relaunch: kind !== 'reload' })
      setPendingLanes(carried)
      const carriedKeys = [...carried.lastRun, ...carried.older]
      // The plan reads `liveKeys` as "the lanes owed", which is now the carried set: the snapshot's
      // own `liveKeys` can be empty after a run that started nothing.
      const workspace: Workspace = { ...stored, liveKeys: carriedKeys }

      // The filesystem check is best-effort and asynchronous, so the plan is computed and applied
      // FIRST (a launch that waits on stat() before drawing is a slow launch for a rare case) and
      // the folder-missing notes arrive a beat later.
      const plan = planRestore({
        workspace,
        projectIds: projects.map((p) => p.id),
        savedSessions,
      })
      // The per-project last agent outlives the restart too. It only ever WINS when the lane is
      // live, so seeding it from a run where nothing is running is harmless — it starts mattering
      // again the moment something is resumed.
      lastAgentRef.current = workspace.lastAgentByProject ?? {}
      const landing = launchLanding(kind, plan, workspace.lastProjectId, projects.map((p) => p.id))
      lastProjectRef.current = landing.continueTo?.projectId ?? workspace.lastProjectId ?? null
      applyView(landing.view)
      if (landing.galleryTab) setGalleryTab(landing.galleryTab)
      setContinueTarget(landing.continueTo)

      // Which of those lanes could not be resumed even if asked. `worktreeStatus` answers for
      // any path, worktree or not — a missing folder and a removed worktree are the same
      // question here: is there still somewhere to spawn into.
      // Every carried lane, not only the plan's: the resume card covers all projects.
      const missing = await missingFolders(carriedKeys)
      setPendingMissing(missing)
      const settled = planRestore({
        workspace,
        projectIds: projects.map((p) => p.id),
        savedSessions,
        missingPaths: missing,
      })
      const line = describeRestore(settled)
      // Every failure mode gets a VISIBLE state. A lane whose folder is gone, or which has no
      // saved conversation and could therefore only start FRESH, is named before anything acts
      // on it — silently starting a new agent where someone expected their conversation back is
      // the outcome this whole feature is trying not to produce.
      //
      // A LAUNCH with lanes to offer says it on the overview's resume card instead: a toast is gone
      // in seconds, and it only ever spoke for the focused project.
      if (line && !(kind === 'launch' && carriedKeys.length)) pushToast({ about: 'app', text: kind === 'launch' ? 'Where you left off' : 'Picked up where you left off', kind: 'info', detail: line })

      // AUTO-RESUME — off by default, and deliberately so: reopening the app should not silently
      // spawn six processes, six worktrees and six dev ports. When it is on, it runs the SAME
      // per-project resume the ⌘K action and Project Home use; there is no second resume path.
      //
      // AFTER A CRASH it is not a choice: the last run did not end through teardown (a crash, a force
      // quit, the machine going down), so exactly its lanes are resumed now, in the background,
      // oldest first, through the same queue as the card's button. A clean quit only offers them.
      const crashed = crashResumeLanes({ previous, kind, savedSessions, projects, missingPaths: missing })
      const resumable = settled.lanes.filter((l) => !l.blocked)
      // Main's crash-loop guard runs from the end of the resume, not from when it handed it out: a
      // long queue can outlast it (review L1).
      const crashResumeDone = () => { window.operator.crashResumeDone?.().catch(() => {}) }
      if (previous?.autoResume && !crashed.length) crashResumeDone()
      if (crashed.length) {
        const { text, detail } = describeCrashResume(crashed, projects)
        pushToast({ about: 'app', text, kind: 'info', detail })
        void runResumeQueueRef.current(crashed).finally(crashResumeDone)
      } else if (resumeOnLaunchEnabled() && settled.projectId && resumable.length) {
        // In the BACKGROUND on a launch: the lanes start, the overview stays on screen. The resume
        // card is hidden until it finishes, so its button cannot race this for the same lanes.
        setAutoResuming(true)
        void handleResumeProject(settled.projectId, {
          background: kind === 'launch',
          skipSuspended: true,
          skipKeys: new Set(kind === 'launch' ? previous?.suspended ?? [] : []),
        }).finally(() => setAutoResuming(false))
      }
      // Released only now: the folder checks can still change what the plan says, and a
      // snapshot written mid-check would record a half-applied restore.
      setRestoreSettled(true)
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot: reads current values by design
  }, [savedHydrated, reattachDone])

  // THE RESUME CARD on the gallery overview: the earlier runs' lanes, every project, one button.
  // It stays until each lane is back or the card is dismissed; a relaunch in between offers it again.
  const [autoResuming, setAutoResuming] = useState(false)
  // Lanes the card's button could not start in this run. Shown on the card, not retried by it.
  const [resumeFailed, setResumeFailed] = useState<ReadonlySet<string>>(() => new Set())
  const resumeOffer = useMemo(() => previousRunOffer({
    keys: [...pendingLanes.lastRun, ...pendingLanes.older],
    savedSessions,
    liveKeys: new Set(terminals.map((t) => t.key)),
    projects,
    missingPaths: pendingMissing,
    failedKeys: resumeFailed,
    releasedKeys: releasedKeysRef.current,
  }), [pendingLanes, savedSessions, terminals, projects, pendingMissing, resumeFailed])
  const [resumingPrevious, setResumingPrevious] = useState<{ done: number; total: number } | null>(null)
  const resumingPreviousRef = useRef(false)
  // Exactly the offered lanes, through the per-lane restore path with --resume, oldest first. Not
  // `handleResumeProject`: that restarts EVERY saved row of a project, earlier runs' included.
  // Sequential for the same reason that one is (ports, re-attach), and in the background so the
  // overview stays on screen while they come up. A lane another path brought back in the meantime
  // is skipped by `handleRestoreSession`.
  //
  // The crash auto-resume runs through the same queue, so the card shows its progress and its button
  // cannot start a second pass over the same lanes.
  const runResumeQueue = useCallback(async (lanes: readonly SavedSession[]) => {
    if (resumingPreviousRef.current) return
    resumingPreviousRef.current = true
    try {
      for (let i = 0; i < lanes.length; i++) {
        setResumingPrevious({ done: i, total: lanes.length })
        let outcome: RestoreOutcome
        try {
          outcome = await handleRestoreSession(lanes[i], true, { background: true })
        } catch (e) {
          console.warn('Could not resume lane', lanes[i].key, e)
          outcome = 'failed'
        }
        // One lane that cannot start must not strand the rest. It stays pending, so a relaunch
        // offers it again; in this run the card names it instead of retrying it.
        if (outcome === 'failed') setResumeFailed((prev) => new Set(prev).add(lanes[i].key))
        // Finished (worktree_done, folder gone): nothing to resume, now or after a relaunch.
        if (outcome === 'released') {
          const key = lanes[i].key
          setPendingLanes((prev) => ({ lastRun: prev.lastRun.filter((k) => k !== key), older: prev.older.filter((k) => k !== key) }))
        }
      }
    } finally {
      resumingPreviousRef.current = false
      setResumingPrevious(null)
    }
  }, [handleRestoreSession])
  // The launch restore above runs once and calls this from an older render.
  const runResumeQueueRef = useRef(runResumeQueue)
  runResumeQueueRef.current = runResumeQueue
  // The offer through a ref: it is rebuilt on every `terminals` change (renderer leak, see
  // `setPanelOpen`).
  const resumeOfferRef = useRef(resumeOffer)
  resumeOfferRef.current = resumeOffer
  const resumePreviousRun = useCallback(async () => {
    const offer = resumeOfferRef.current
    if (offer) await runResumeQueue(offer.resumable)
  }, [runResumeQueue])

  // THE LAYOUT GRID over the Preview. The spec is per project (`Project.previewGrid`, written
  // through updateProject); whether it is shown is per session (`SessionLayout.tools.grid`). A
  // session with no project edits a spec that lives only in memory, and the settings band says
  // so. Owned here rather than in AppPreviewPanel because ⌘' and ⌘K reach it, and because the
  // component remounts every time the preview moves between the main view and the panel.
  const gridProject = activeSession?.projectId ? projects.find((p) => p.id === activeSession.projectId) : undefined
  const gridProjectId = gridProject?.id
  const [looseGridSpec, setLooseGridSpec] = useState<GridSpec>(DEFAULT_GRID_SPEC)
  // Bumped to ask the Preview for its View band, where the grid's settings are.
  const [viewBandAsk, setViewBandAsk] = useState(0)
  useEffect(() => { setLooseGridSpec(DEFAULT_GRID_SPEC) }, [activeSessionId])
  const storedGrid = gridProject?.previewGrid
  // Memoised: a new object on every render would re-send the overlay configuration to the page on
  // every render while the inspect view is up.
  const gridSpec = useMemo(
    () => (gridProjectId ? (coerceGridSpec(storedGrid) ?? DEFAULT_GRID_SPEC) : looseGridSpec),
    [gridProjectId, storedGrid, looseGridSpec],
  )
  const gridOn = activeLayout?.tools.grid ?? false
  const toggleGrid = useCallback(() => patchLayout({ tools: { grid: !gridOn } }), [patchLayout, gridOn])
  const changeGridSpec = useCallback((spec: GridSpec) => {
    if (gridProjectId) updateProject(gridProjectId, { previewGrid: spec })
    else setLooseGridSpec(spec)
  }, [gridProjectId, updateProject])
  // Opening the settings turns the grid on: they are opened to watch the columns move.
  const editGrid = useCallback((open: boolean) => {
    if (!open) return
    patchLayout({ tools: { grid: true } })
    setViewBandAsk((n) => n + 1)
  }, [patchLayout])
  // REDLINES: shown or not per session, like the grid. They draw inside the page, so the Preview
  // hosts the page in the native inspect view while they are on (and pauses them in Annotate).
  const redlinesOn = activeLayout?.tools.redlines ?? false
  const toggleRedlines = useCallback(() => patchLayout({ tools: { redlines: !redlinesOn } }), [patchLayout, redlinesOn])
  // Their unit is the project's, beside its grid; a lane with no project keeps it in memory.
  const [looseRedlineUnit, setLooseRedlineUnit] = useState<RedlineUnit>('px')
  useEffect(() => { setLooseRedlineUnit('px') }, [activeSessionId])
  const redlineUnit = gridProjectId ? coerceRedlineUnit(gridProject?.previewRedlineUnit) : looseRedlineUnit
  const changeRedlineUnit = useCallback((unit: RedlineUnit) => {
    if (gridProjectId) updateProject(gridProjectId, { previewRedlineUnit: unit })
    else setLooseRedlineUnit(unit)
  }, [gridProjectId, updateProject])
  // Whether a measurement anchor is set in the page, for ⌘K's "Clear measurement anchor". The page
  // reports it through the preview panel; the main process reports false when overlays close or the
  // page navigates.
  const [previewAnchored, setPreviewAnchored] = useState(false)
  useEffect(() => {
    const unsub = window.operator.onPreviewAnchor?.((anchored) => setPreviewAnchored(anchored))
    return () => unsub?.()
  }, [])
  // ⌘' and ⌘⇧' arrive from the View menu (electron `app-menu.ts`), which is what makes them work
  // while the previewed page has focus. The window keydown handler deliberately does nothing with
  // either.
  useEffect(() => {
    const unsub = window.operator.onMenuCommand?.((command) => {
      if (command === 'toggle-grid') toggleGrid()
      else if (command === 'toggle-redlines') toggleRedlines()
      else if (command === 'capture-lane-output') void handleCaptureLane()
    })
    return () => unsub?.()
  }, [toggleGrid, toggleRedlines, handleCaptureLane])

  const paletteActions: PaletteAction[] = useMemo(() => {
    const actions: PaletteAction[] = []

    // Session switches
    allSidebarSessions.forEach((s, i) => {
      const project = s.projectId ? projects.find((p) => p.id === s.projectId) : undefined
      const role = s.roleId ? project?.roster?.find((r) => r.id === s.roleId) : undefined
      actions.push({
        id: `select-${s.id}`,
        group: 'Session',
        // The one label ladder (lib/session-label), same as the sidebar, the rail and the
        // dashboard: custom name → lane → its own first prompt → the model it runs → the
        // project. Built from the RAW summary, this showed Operator's injected dev-server
        // preamble as the session's title — every launched lane reading identically.
        label: sessionLabel({ session: s, role, customName: customNames[s.id], fallback: s.projectName || 'Session' }),
        detail: s.workingDirectory,
        hint: i < 9 ? `⌘${i + 1}` : undefined,
        run: () => handleSelectSession(s),
      })
    })

    // Lanes on an older Claude Code than the one installed, or whose MCP servers changed since they
    // started, while they can be restarted.
    for (const t of terminals) {
      const update = laneUpdate(t, installedClaudeVersion, mcpNow[t.id])
      if (!update || !canRestartByHand(restartCandidateOf(t))) continue
      const s = allSidebarSessions.find((x) => x.terminalId === t.id)
      const project = t.projectId ? projects.find((p) => p.id === t.projectId) : undefined
      const role = t.roleId ? project?.roster?.find((r) => r.id === t.roleId) : undefined
      const name = s ? sessionLabel({ session: s, role, customName: customNames[s.id], fallback: s.projectName || 'Session' }) : (role?.name ?? 'Session')
      actions.push({
        id: `restart-cli-${t.id}`,
        group: 'Session',
        label: laneUpdateHead(update, name),
        detail: laneUpdateDetail(update, t.claudeVersion, restartStopsOf(t)),
        run: () => { void handleRestartLane(t.id) },
      })
    }

    // Folder prefs entries (one per unique project)
    const seenProjects = new Set<string>()
    for (const s of allSidebarSessions) {
      if (!s.workingDirectory || seenProjects.has(s.workingDirectory)) continue
      seenProjects.add(s.workingDirectory)
      actions.push({
        id: `prefs-${s.workingDirectory}`,
        group: 'Settings',
        label: `Project settings · ${s.projectName}`,
        detail: s.workingDirectory,
        run: () => handleOpenFolderPrefs(s.workingDirectory, s.projectName),
      })
    }

    // Saved sessions — resume the prior conversation or start clean
    restorableSessions.slice(0, 8).forEach((s) => {
      const name = s.customName || s.projectName
      if (s.claudeSessionId && !noTurnIds.has(s.claudeSessionId)) {
        actions.push({
          id: `resume-${s.key}`,
          group: 'Continue',
          label: `Resume ${name}`,
          detail: s.worktreeBranch || s.cwd,
          run: () => handleRestoreSession(s, true),
        })
      }
      actions.push({
        id: `reopen-${s.key}`,
        group: 'Continue',
        label: `${s.claudeSessionId ? 'Reopen' : 'Open'} ${name} (clean)`,
        detail: s.worktreeBranch || s.cwd,
        run: () => handleRestoreSession(s, false),
      })
    })

    // Recent projects — one-click relaunch
    recentProjects.slice(0, 8).forEach((p) => {
      actions.push({
        id: `recent-${p.path}`,
        group: 'Recent',
        label: `New session in ${p.name}`,
        detail: p.path,
        run: () => handleNewSessionInFolder(p.path),
      })
    })

    // --- Operator's own functions -------------------------------------------------------
    // The palette used to reach only sessions/settings/themes, so most of what Operator can
    // DO (switch surface, open a panel, launch a lane, dispatch a backlog) was mouse-only.
    // Each block is gated on the state that makes it meaningful, so the list stays honest.
    if (activeSession) {
      const view = (v: MainView, label: string, hint?: string) => actions.push({
        id: `view-${v}`, group: 'View',
        label: `${label}${mainView === v ? ' ✓' : ''}`,
        hint,
        run: () => selectMainView(v),
      })
      view('terminal', 'Show Console')
      if (designView) view('design', 'Show Design', 'screens and flows')
      view('preview', 'Show Preview')
      actions.push(
        { id: 'toggle-panel', group: 'View', label: panelOpen ? 'Hide side panel' : 'Show side panel', run: togglePanel },
        // One patch, so the move out of the main view and the open land together.
        { id: 'panel-preview', group: 'View', label: 'Side panel: Preview', run: () => setPanelOpen(true, { panelTab: 'preview' }) },
        { id: 'panel-diff', group: 'View', label: 'Side panel: Diff', run: () => setPanelOpen(true, { panelTab: 'diff' }) },
        { id: 'close-session', group: 'Session', label: 'Close this session', hint: '⌘W', run: () => closeOrArmRef.current(activeSession, false, (name) => `Choose Close this session again, or press ⌘W, to close ${name} — it is mid-turn`) },
      )
      if (mainView === 'preview' || previewInPanel) {
        actions.push({
          id: 'preview-annotate', group: 'View',
          label: previewAnnotate ? 'Preview: Interact mode' : 'Preview: Annotate mode',
          hint: '⌘E',
          run: togglePreviewAnnotate,
        })
        // The layout grid. Picking a preset also turns it on, since it is picked to be seen.
        actions.push(
          { id: 'preview-grid', group: 'Preview', label: gridOn ? 'Preview: Hide layout grid' : 'Preview: Show layout grid', hint: "⌘'", run: toggleGrid },
          ...(['auto', '4', '8', '12'] as const).map((p) => ({
            id: `preview-grid-${p}`, group: 'Preview',
            label: `Preview: Grid — ${p === 'auto' ? 'Auto (4 · 8 · 12)' : `${p} columns`}${gridSpec.preset === p ? ' ✓' : ''}`,
            run: () => { changeGridSpec(applyGridPreset(gridSpec, p)); patchLayout({ tools: { grid: true } }) },
          })),
          { id: 'preview-grid-edit', group: 'Preview', label: 'Preview: Edit layout grid…', run: () => editGrid(true) },
          { id: 'preview-redlines', group: 'Preview', label: redlinesOn ? 'Preview: Hide redlines' : 'Preview: Show redlines', hint: "⌘⇧'", run: toggleRedlines },
          ...(previewAnchored
            ? [{ id: 'preview-redlines-clear', group: 'Preview', label: 'Preview: Clear measurement anchor', run: () => window.operator.previewInspectClearAnchor?.() }]
            : []),
        )
      }
    }
    // Find in the lane on screen (⌘F in its pane). Not for a suspended lane (no pane is mounted for
    // it) or with another view over the console.
    {
      const findTab = terminals.find((t) => t.id === activeTerminalId)
      if (findTab && !findTab.ended && !isPlaceholderId(findTab.id) && mainView === 'terminal') {
        actions.push({
          id: 'find-in-lane', group: 'Session', label: 'Find in this lane',
          detail: 'Searches this lane’s terminal scrollback', hint: '⌘F',
          run: () => { requestFind(findTab.id) },
        })
      }
    }
    actions.push(
      { id: 'next-needs-you', group: 'Session', label: 'Go to the next lane that needs you', detail: 'Lanes asking a question or holding an unsent message, then coordinators waiting on you, in every project', hint: '⌘J', run: jumpToNeedsYou },
      { id: 'toggle-sidebar', group: 'View', label: sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar', run: toggleSidebar },
      { id: 'gallery', group: 'View', label: 'All projects', hint: '⌘⇧O', run: handleShowGallery },
      { id: 'scratch-shell', group: 'New', label: 'Open scratch terminal', run: openShell },
    )

    // Per project: open its workspace, launch any lane, and start its queued backlog —
    // the orchestration surface, previously reachable only through the Agents board.
    projects.forEach((p) => {
      // The palette lists BOTH shelves — it's the one surface that reaches a shelved project
      // without expanding anything — so it has to say which shelf you're about to land on,
      // and offer the way back. A mis-archive should be recoverable from anywhere.
      const shelved = !!p.archivedAt
      actions.push({
        id: `project-${p.id}`, group: 'Project',
        label: `Open ${p.name} workspace`, detail: shelved ? `${p.path} · previous` : p.path,
        run: () => handleOpenProject(p.id),
      })
      if (shelved) {
        actions.push({
          id: `restore-project-${p.id}`, group: 'Project',
          label: `Restore ${p.name} to active`,
          detail: 'Brings it back out of Previous',
          run: () => restoreProject(p.id),
        })
      }
      const resumable = resumeOffered.filter((s) => s.projectId === p.id).length
      if (resumable > 0) {
        actions.push({
          id: `resume-project-${p.id}`, group: 'Project',
          label: `Resume ${p.name} — ${resumable} agent${resumable > 1 ? 's' : ''}`,
          detail: 'Re-opens every previously open agent, continuing its conversation',
          run: () => { void handleResumeProject(p.id) },
        })
      }
      // Close, for every project on the rail: the same gate and label as the rail and gallery
      // menus, and the same request, so it opens the close guard when there are lanes to end.
      if (isOnRail(p, projectActivities[p.id], activeProjectId)) {
        const toEnd = lanesToEnd(projectActivities[p.id])
        actions.push({
          id: `close-project-${p.id}`, group: 'Project',
          label: toEnd > 0 ? `Close ${p.name} · end ${toEnd} agent${toEnd === 1 ? '' : 's'}` : `Close ${p.name}`,
          detail: 'Ends its agents and takes it off the rail. Its\u00a0roster, tasks and notes stay.',
          run: () => requestCloseProject(p.id),
        })
      }
      const queued = (p.tasks ?? []).filter((t) => t.roleId && (t.status ?? 'queued') === 'queued').length
      if (queued > 0) {
        actions.push({
          id: `start-tasks-${p.id}`, group: 'Project',
          label: `Start ${queued} queued task${queued > 1 ? 's' : ''} in ${p.name}`,
          detail: 'Dispatches each to its assigned lane',
          run: () => startProjectTasks(p),
        })
      }
      ;(p.roster ?? []).forEach((role) => {
        const live = terminals.some((t) => t.projectId === p.id && t.roleId === role.id && !t.ended)
        if (live) return // already running — the Session group switches to it
        actions.push({
          id: `launch-${p.id}-${role.id}`, group: 'Project',
          label: `Launch ${role.name} in ${p.name}`,
          // RESOLVED, not the raw pin: a coordinator resolves to `false` however it is stored, so
          // the palette stops advertising a worktree the launch will not create.
          detail: `${modelFamilyLabel(role.model)}${resolveAgentConfig(role, p.defaults).useWorktree ? ' · worktree' : ''}`,
          run: () => { void handleLaunchRole(p, role) },
        })
      })
    })

    // Static entries
    actions.push(
      { id: 'new-session', group: 'New', label: 'New session (pick folder)', hint: '⌘N', run: handleNewSession },
      { id: 'agents', group: 'Settings', label: 'Agents — one team for the whole app', run: handleOpenAgents },
      { id: 'tuning', group: 'Settings', label: 'Tuning — where the window went', run: handleOpenTuning },
      { id: 'prefs', group: 'Settings', label: 'Operator preferences', run: handleOpenPrefs },
      { id: 'globals', group: 'Settings', label: 'Global settings (~/.claude)', run: handleOpenGlobalPrefs },
      { id: 'check-update', group: 'Settings', label: 'Check for updates', run: () => runUpdateCheck(true) },
      { id: 'theme', group: 'View', label: currentTheme.isDark ? 'Switch to light mode' : 'Switch to dark mode', run: handleToggleTheme },
    )

    // Debug: dump the active terminal's live buffer to disk (buffer-vs-pixel triage).
    if (activeSession?.terminalId ?? activeTerminalId) {
      actions.push({
        id: 'dump-terminal-buffer', group: 'Settings',
        label: 'Dump terminal buffer (debug)',
        detail: 'Writes the live xterm buffer to ~/.operator/terminal-dumps/',
        run: () => { void handleDumpBuffer() },
      }, {
        id: 'capture-lane-output', group: 'Settings',
        label: 'Capture lane output',
        detail: 'Saves everything this lane\'s terminal holds to a private folder. The View menu has it too, and does not take focus from the lane.',
        run: () => { void handleCaptureLane() },
      })
    }

    // One entry per registered theme, so every palette (incl. Mission Control
    // and 1984) is reachable — not just the binary light/dark toggle.
    identities.forEach(({ id, name }) => {
      actions.push({
        id: `theme-${id}`,
        group: 'View',
        label: `Theme: ${name}${currentTheme.identity === id ? ' ✓' : ''}`,
        detail: currentTheme.isDark ? 'Dark' : 'Light',
        run: () => handleSelectTheme(id),
      })
    })

    return actions
  }, [allSidebarSessions, customNames, recentProjects, restorableSessions, resumeOffered, noTurnIds, currentTheme, handleSelectSession, handleOpenFolderPrefs, handleNewSession, handleNewSessionInFolder, handleRestoreSession, handleOpenAgents, handleOpenPrefs, handleOpenGlobalPrefs, handleToggleTheme, handleSelectTheme, runUpdateCheck,
      activeSession, activeTerminalId, handleDumpBuffer, handleCaptureLane, mainView, panelOpen, previewInPanel, previewAnnotate, togglePreviewAnnotate, sidebarCollapsed, projects, terminals,
      gridOn, gridSpec, toggleGrid, changeGridSpec, editGrid, redlinesOn, toggleRedlines, previewAnchored, designView,
      selectMainView, selectPanelTab, patchLayout, togglePanel, setPanelOpen, toggleSidebar, handleShowGallery, handleCloseSession, handleOpenProject, handleLaunchRole, startProjectTasks, handleResumeProject, restoreProject, handleOpenTuning,
      installedClaudeVersion, mcpNow, offerServerPorts, restartCandidateOf, handleRestartLane, sessions, projectActivities, activeProjectId, requestCloseProject])

  const accentTarget = accentPicker ? allSidebarSessions.find((s) => s.id === accentPicker.sessionId) : undefined
  const accentTargetRole = accentTarget ? roleOf(accentTarget) : undefined

  // THE RAIL TILE'S MENU — deliberately SHORTER than the gallery card's, because the rail is a
  // switcher and the card is the project's admin surface.
  //
  //   Reveal in Finder / Project settings…      carry straight over: they act on the folder, need
  //                                             no room, and are the two things you want about a
  //                                             project you are working beside.
  //   Add an agent…                             at 70 only, first. The `+` that does this sits on
  //                                             the title row at 264; at 70 it would take width
  //                                             from the name and push it off the axis.
  //   Close project · end N agents              the one verb that belongs HERE rather than there:
  //                                             the rail is where you notice a project is still
  //                                             live, because a tile only appears while it is.
  //   Rename / Edit description                 NOT here. Both edit in place on the card, and a
  //                                             44px strip has nowhere to host an editor.
  //   Forget project                            NOT here, and this is the deliberate omission.
  //                                             Rail membership IS liveness — a tile is on screen
  //                                             because something is running in that project — so
  //                                             the one surface where Forget would sit next to a
  //                                             running agent is this one. It destroys roster,
  //                                             tasks and notes; the gallery is ⌘⇧O away and is
  //                                             where it already lives, separated and confirmed.
  const railMenuProject = railMenu ? projects.find((p) => p.id === railMenu.projectId) : undefined
  const railMenuItems = useMemo((): CardMenuItem[] => {
    if (!railMenuProject) return []
    const project = railMenuProject
    const lost = !project.path
    // Suspended lanes count: Close ends them too (QA O4).
    const live = lanesToEnd(projectActivities[project.id])
    const at = railMenu ? { top: railMenu.top, left: railMenu.left } : null
    return [
      // What the 264 title row's `+` does: the agents menu when lanes are idle, the roster when none
      // are. The agents menu opens where this one was. Not while the project is closing, as the
      // `+` is not.
      ...(railCollapsed && at && !closingProjects.has(project.id) ? [{
        id: 'add-agent',
        label: 'Add an agent…',
        onClick: () => {
          if (idleRoles(project, allSidebarSessions).length) setLaneMenu({ projectId: project.id, ...at })
          else handleAddLane(project.id)
        },
      }] : []),
      { label: 'Reveal in Finder', onClick: () => { void window.operator.revealPath?.(project.path) }, disabled: lost },
      { label: 'Project settings…', onClick: () => handleOpenFolderPrefs(project.path, project.name), disabled: lost },
      // Lanes of this project still on an older Claude Code than the one installed. Listed while
      // busy too, disabled, so the menu says why the header's Restart is not live yet.
      ...terminals
        .filter((t) => t.projectId === project.id)
        .flatMap((t) => { const u = laneUpdate(t, installedClaudeVersion, mcpNow[t.id]); return u ? [{ t, u }] : [] })
        .map(({ t, u }, i): CardMenuItem => {
          const s = allSidebarSessions.find((x) => x.terminalId === t.id)
          const role = project.roster?.find((r) => r.id === t.roleId)
          const name = s ? sessionLabel({ session: s, role, customName: customNames[s.id], fallback: project.name }) : (role?.name ?? project.name)
          const stops = restartStopsOf(t)
          return {
            id: `restart-cli-${t.id}`,
            label: laneUpdateMenuLabel(u, name),
            onClick: () => { void handleRestartLane(t.id) },
            disabled: !canRestartByHand(restartCandidateOf(t)),
            ...(stops ? { confirm: true, confirmLabel: restartConfirmLabel(stops) } : {}),
            separator: i === 0,
          }
        }),
      // ALWAYS PRESENT. Close means "take this off the rail", and every tile in this menu is on
      // the rail by definition (`isOnRail` is the filter that drew it) — so the `live > 0` gate
      // that used to hide it here was always answering the wrong question. It hid the case the
      // user actually asked for: a project you opened, launched nothing in, and could not remove
      // from the strip except by shelving it away to Previous.
      //
      // ONE VERB, GRADUATED. The label carries the count only when there is a count. The item does
      // not arm: with lanes to end it opens the close guard, which names them, and an idle close
      // has nothing irreversible to confirm. Not danger-toned: red is the gallery's mark for
      // Forget, and one verb must not read as two weights.
      {
        id: 'close-project',
        label: closeProjectLabel(live),
        onClick: () => requestCloseProject(project.id),
        separator: true,
      },
    ]
  }, [railMenuProject, railMenu, railCollapsed, closingProjects, handleAddLane, projectActivities, handleOpenFolderPrefs, requestCloseProject, terminals, sessions, allSidebarSessions, customNames, installedClaudeVersion, mcpNow, offerServerPorts, restartCandidateOf, handleRestartLane])

  /** ONE LANE'S ACTIONS (lifecycle audit B1 and task 9). One list for the toolbar's ⋯ and the rail's
   *  right-click. Close arms when the lane has anything to lose (running or suspended); ⌘W is
   *  shown only for the lane it would close. Restart appears only when the lane is out of date,
   *  Suspend only when the rules allow it now. Colour opens the picker where the menu was. */
  const laneActionsTarget = laneActions ? allSidebarSessions.find((s) => s.id === laneActions.sessionId) : undefined
  const laneActionsName = laneActionsTarget
    ? sessionLabel({ session: laneActionsTarget, role: roleOf(laneActionsTarget), customName: customNames[laneActionsTarget.id], fallback: laneActionsTarget.projectName })
    : ''
  const laneActionMenu = useMemo((): CardMenuItem[] => {
    const s = laneActionsTarget
    if (!s || !laneActions) return []
    const tab = s.terminalId ? terminals.find((t) => t.id === s.terminalId) : undefined
    const live = tab && !tab.ended ? tab : undefined
    const run: Record<LaneAction, () => void> = {
      close: () => { void handleCloseSession(s) },
      restart: () => { if (live) void handleRestartLane(live.id) },
      restartHeld: () => { if (live) void handleRestartLane(live.id, { held: true }) },
      suspend: () => { if (live) void suspendByHandRef.current(live.id, laneActionsName) },
      colour: () => setAccentPicker({ sessionId: s.id, top: laneActions.top, left: laneActions.left }),
      instructions: () => setLaneInstructionsFor({ name: laneActionsName, claudeSessionId: (tab ? claudeIdOf(tab.id) ?? savedSessionsRef.current.find((x) => x.key === tab.key)?.claudeSessionId : undefined) ?? tab?.resumeSessionId, cwd: tab?.cwd ?? s.workingDirectory }),
    }
    const update = live ? laneUpdate(live, installedClaudeVersion, mcpNow[live.id]) : null
    return laneActionItems({
      active: s.id === activeSessionId,
      live: s.status !== 'ended' || !!s.suspended,
      closable: !!s.terminalId,
      restart: live && update
        ? { version: update.cli, label: laneUpdateMenuLabel(update), canRestart: canRestartByHand(restartCandidateOf(live)), stops: restartStopsOf(live) }
        : undefined,
      canSuspend: !!live && canSuspendByHandRef.current(live),
      // A lane whose session shows a prompt, question or dialog: restartable by hand when it never
      // closes. A hold main alone has, after 10 s: its state cannot be read, say, after an in-lane
      // `/clear` the gate did not follow (review F1). Not for the queue's own hold while the lane
      // works (review 2 N2). Not at a startup screen: a restart shows the same screen again.
      restartHeld: !!live && heldRestartOffered(s, submitQueue.mainHold(live.id), Date.now()),
      restartEndsTurn: !isBetweenTurns(s.phase),
    }).map(({ action, ...item }) => ({ ...item, onClick: run[action] }))
    // `sessions`: the suspend rules read the tracked phase through a ref, so a phase change must rebuild.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laneActionsTarget, laneActions, laneActionsName, terminals, sessions, activeSessionId, installedClaudeVersion, mcpNow, offerServerPorts, restartCandidateOf, handleRestartLane, handleCloseSession])

  /** THE LAUNCH PATH THE IDLE ROWS USED TO CARRY. The strip lists only what is LIVE now, so the
   *  roster's quiet lanes have no row to click — and removing a control must never strand the need
   *  behind it. Same verb, same one step, one gesture further in: pick the lane, it launches. */
  const laneMenuProject = useMemo(
    () => (laneMenu ? projects.find((p) => p.id === laneMenu.projectId) ?? null : null),
    [laneMenu, projects],
  )
  const laneMenuItems = useMemo((): CardMenuItem[] => {
    const project = laneMenuProject
    if (!project) return []
    const idle = idleRoles(project, allSidebarSessions)
    return [
      ...idle.map((role) => ({
        label: `Start ${role.name}`,
        onClick: () => { void handleLaunchRole(project, role) },
      })),
      // The other verb, named, under a hairline — never sharing a glyph or a word with the four
      // above it.
      { label: 'Add an agent on the roster…', onClick: () => handleAddLane(project.id), separator: idle.length > 0 },
    ]
  }, [laneMenuProject, allSidebarSessions, handleLaunchRole, handleAddLane])

  // THE PREVIEW, built for whichever slot holds it: the main overlay or the side panel's Preview
  // tab. `applyLayout` keeps it to one slot at a time. Moving slots remounts it, so the page
  // reloads, at the same address because the pin and the path are persisted.
  // An overlaid panel covers the right of the Console, including a main-view Preview's stage, so
  // the stage's native inspect view (which paints above everything) hides while it is open.
  const panelOverlaid = contentMode === 'localTerminal' && panelOpen && panelPlace.mode === 'overlay'
  // The Design board, for the main view or the side panel (one copy per session, `applyLayout`).
  const renderDesign = (session: AgentSession) => {
    const proj = session.projectId ? projects.find((p) => p.id === session.projectId) : undefined
    const reserved = session.terminalId ? reservedDevPorts[session.terminalId] : undefined
    const termId = session.terminalId
    return (
      <DesignCanvas
        board={proj?.design}
        laneOrigin={reserved ? `http://localhost:${reserved}` : null}
        onChange={(next) => { if (proj) updateProject(proj.id, { design: next }) }}
        onSendNote={termId ? (text) => { void submitQueue.submit(termId, text) } : undefined}
        onOpenInPreview={() => selectMainView('preview')}
      />
    )
  }
  // THE WORK TAB of the Operator lane that is shown: the project's tasks and dispatch records from
  // this component's state, and the project's reports read by the panel itself. `reportsRev` is
  // the newest report of the project that the app's one report poll has seen, so the panel reads
  // again when a report is filed and has no timer of its own.
  const renderWork = () => {
    const lane = workLaneTab
    const project = lane?.projectId ? projects.find((p) => p.id === lane.projectId) : undefined
    if (!lane || !project || !lane.roleId) return undefined
    const rows = workLanesOf(project.roster ?? [], lane.roleId, project.id, terminals, sessions, claudeIdOf, (id) => !!strandedSubmission(id),
      (id) => (workFloors ? turnEndQuestion(sessions.find((s) => s.terminalId === id)?.messages, workFloors[id]) : undefined))
    const sig = JSON.stringify(rows)
    if (workLanesMemo.current?.sig !== sig) workLanesMemo.current = { sig, rows }
    const reportsRev = reports.reduce((n, r) => (r.projectId === project.id && r.id > n ? r.id : n), 0)
    return (
      <WorkPanel
        projectId={project.id} laneKey={lane.key} coordinator={lane.roleId} lanes={workLanesMemo.current.rows}
        tasks={project.tasks ?? EMPTY_WORK} dispatches={project.dispatches ?? EMPTY_WORK} reportsRev={reportsRev}
        onOpenLane={(terminalId) => openLaneRef.current(terminalId)}
      />
    )
  }

  const renderLaneDiff = (session: AgentSession) => {
    const tab = terminals.find((t) => t.id === session.terminalId)
    return tab && (
      <LaneDiffPanel
        key={JSON.stringify([tab.key, tab.cwd, tab.worktreeBase])}
        lane={tab.key}
        path={tab.cwd}
        branch={tab.worktreeBranch}
        base={tab.worktreeBase}
        phase={session.phase}
        visible={contentMode === 'localTerminal' && panelOpen}
        store={laneDiffs}
      />
    )
  }
  const renderPreview = (session: AgentSession, inPanel = false) => {
    // The reserved port is only the starting hint — AppPreviewPanel asks the
    // backend which ports this session is ACTUALLY serving on and picks (or
    // offers) among those.
    const reserved = activeTerminalId ? reservedDevPorts[activeTerminalId] : undefined
    const projId = session.projectId
    return (
      <AppPreviewPanel
        url={reserved ? `http://localhost:${reserved}` : null}
        terminalId={activeTerminalId}
        // `main-` in BOTH slots. A `panel-` key would reset the pin, the path and the
        // annotations on every move.
        storageKey={`main-${session.id}`}
        visit={previewVisits[session.id] ?? null}
        visitReturnsToList={inPanel && !!previewVisits[session.id]?.fromList}
        onVisitEnd={endPreviewVisit}
        projectId={projId}
        projectName={projects.find((p) => p.id === projId)?.name ?? session.projectName}
        onToast={(m) => pushToast({ ...m, about: { terminalId: session.terminalId, projectId: projId } })}
        // A note's screenshots are pasted first (Claude Code attaches a pasted image path as
        // `[Image #N]`), in the same write step as the text, which submits them as one prompt.
        onDispatch={session.terminalId ? (text, images) => {
          // One step, after any hold on the person's draft: pasted on their own, the images went into
          // the draft at once while the text waited (review F7).
          void submitQueue.submit(session.terminalId!, text, { images })
        } : undefined}
        view={previewView}
        onViewChange={changePreviewView}
        panelW={panelPlace.width}
        // R1: every renderer surface that can open over the stage hides the native inspect view
        // while it is open. The picker and port editor are the component's own.
        // A layout move slides the stage without resizing it, which the view's placement does not
        // follow; hidden for the move, it is re-placed at the stage's settled rect when it shows.
        inspectHidden={resizingPanel || paletteOpen || !!quitRequest || !!closeGuard || !!activeMove || panelOverlaid}
        grid={{ on: gridOn, spec: gridSpec, savedTo: gridProject?.name ?? null }}
        onGridToggle={toggleGrid}
        onGridSpecChange={changeGridSpec}
        viewBandAsk={viewBandAsk}
        redlines={{ on: redlinesOn, unit: redlineUnit, savedTo: gridProject?.name ?? null }}
        onRedlineUnitChange={changeRedlineUnit}
        onRedlinesToggle={toggleRedlines}
        onAnchorChange={setPreviewAnchored}
      />
    )
  }

  return (
    // WHERE YOU CAME FROM, delivered to every PageShell page at once. It wraps the whole tree
    // rather than each of the five mode branches: a provider per branch is five places to forget
    // one, which is the copy-per-surface pattern AppShell exists to stop.
    <PageBackProvider value={pageBack}>
    {/* THE FRAME — 8 on all four sides, and the top is not an exception. That is the decision, and
       it is the vertical half of the traffic-light relationship `ProjectRail`'s `RAIL_W` settles
       horizontally.
    
       Under `titleBarStyle: 'hidden'` the cluster spans y 9 → 23, so the card's lid at 8 sits a
       point ABOVE the crown of the lights — an almost-alignment, which normally reads as a mistake.
       Here it is not one, because the card's toolbar IS the title bar on the right of the window:
       the card is not ignoring the band the lights sit in, it is being it. Push it below that band
       and you get the 84px double-count this file already rejected once — see the note by the
       disabled 40px `DragRegion` further down.
    
       TWO ALTERNATIVES WERE RENDERED, not argued, and both rejected:
         • card top = 9, tangent to the lights' crown — PIXEL-IDENTICAL to the frame at 2x. It buys
           an invisible relationship (a straight edge tangent to a circle is not one the eye reads)
           and costs a uniform frame.
         • card top = 16, on the lights' centreline — visible, and it does read as deliberate, but
           it costs 8pt of height in EVERY mode to buy a relationship that exists in one corner.
       Shots and numbers: `~/.operator/briefs/OUT-rail-cluster-vertical.md`.
    
       What the user actually saw ("the border looking like a bump, and the traffic lights almost
       overlapping") was HORIZONTAL: at `RAIL_W = 60` the card's edge came within 7pt of the zoom
       button. It is 17 now. `dev/drive-rail-invariant.mjs` assertion TL gates both halves — the
       frame, and the gap — so neither can drift back without the driver saying so. */}
    <div style={{ display: 'flex', width: '100%', height: '100vh', background: 'var(--bg-sidebar)', padding: ROOT_PAD, gap: ROW_GAP, boxSizing: 'border-box' }}>
      {/* Agent colour picker (right-click an orb). Rendered here, outside the sidebar and
          rail scrollers, which clip their overflow. */}
      {accentPicker && accentTarget && (
        <AccentPicker
          top={accentPicker.top}
          left={accentPicker.left}
          value={accentOf(accentTarget)}
          title={accentTargetRole ? `${accentTargetRole.name} lane` : (customNames[accentTarget.id] || accentTarget.projectName)}
          onPick={(accent) => { setAccentForSession(accentTarget, accent); setAccentPicker(null) }}
          onClose={() => setAccentPicker(null)}
        />
      )}
      {/* Project actions (right-click a rail tile). Same reason it lives out here: the rail's
          tile column is a 44px clipping scroller. Same menu the gallery card uses, shorter list. */}
      {railMenu && railMenuProject && (
        <CardMenu
          at={{ top: railMenu.top, left: railMenu.left }}
          title={railMenuProject.name}
          items={railMenuItems}
          onClose={() => setRailMenu(null)}
        />
      )}
      {laneInstructionsFor && <LaneInstructionsDialog {...laneInstructionsFor} onClose={() => setLaneInstructionsFor(null)} />}
      {laneActions && laneActionsTarget && (
        <CardMenu
          at={{ top: laneActions.top, left: laneActions.left }}
          title={laneActionsName}
          items={laneActionMenu}
          onClose={() => setLaneActions(null)}
        />
      )}
      {laneMenu && laneMenuProject && (
        <CardMenu
          at={{ top: laneMenu.top, left: laneMenu.left }}
          title={`${laneMenuProject.name} — agents`}
          items={laneMenuItems}
          onClose={() => setLaneMenu(null)}
        />
      )}
      {/* THE LEFT SURFACE — one strip at two widths. There is no pair to group any more: the
          rail and the sidebar were two components each listing agents, which is why the same
          list kept appearing twice 40px apart, and the sidebar is deleted. ⌘B and the gallery
          set `collapsed`; the strip animates its own width and NOTHING unmounts, which is what
          keeps the theme toggle, Preferences and both `.claude` shortcuts on screen at 60px. */}
      <ProjectRail
        collapsed={railCollapsed}
        // A move cancelled by a lane switch snaps the strip to its end width (see `moveFor`).
        animate={!(layoutMove && !activeMove)}
        // THE PLAN READING, only while no session is open. The session footer owns it otherwise,
        // and two readings of the same three limits on screen at once would invite the reader to
        // look for a difference between them. Null is the hide: the rail draws nothing rather
        // than deciding for itself when to.
        planLimits={activeSession ? null : planLimits.limits}
        planNow={planLimits.now}
        projects={projects}
        activities={projectActivities}
        activeProjectId={contentMode === 'gallery' ? null : activeProjectId}
        // Clicking the tile of the project you are ALREADY in takes you to its home.
        // `handleOpenProject` deliberately no-ops on a re-select (the "don't yank me out of my
        // session" rule), but that rule was written for the sidebar header and the toolbar
        // chevron — which have their own way home. The rail tile had none, so from inside an
        // agent it was a control that did nothing at all. Going home is only a "yank" if you
        // are already home, and that case is still a no-op here.
        onOpenProject={(id) => {
          if (id === activeProjectId && contentMode !== 'project') handleOpenProjectHome()
          else handleOpenProject(id)
        }}
        onShowGallery={handleShowGallery}
        onOpenFolder={handleNewSession}
        onOpenAgents={handleOpenAgents}
        agentsActive={contentMode === 'agents'}
        closingIds={closingProjects}
        tuningActive={contentMode === 'tuning'}
        onOpenTuning={handleOpenTuning}
        onReorder={handleReorderProject}
        onTileMenu={(projectId, anchor) => setRailMenu({ projectId, ...anchor })}
        menuProjectId={railMenu?.projectId ?? null}
        // EVERY live session, not just this project's. The strip groups them itself — which is
        // the whole point of joining the two surfaces: membership is one rule applied in one
        // place, rather than a rail scoped one way and a panel scoped another.
        sessions={allSidebarSessions}
        activeSessionId={activeSessionId}
        onSelectSession={handleSelectSession}
        accentOf={accentOf}
        onLaneMenu={(session, anchor) => setLaneActions({ sessionId: session.id, ...anchor })}
        onOpenProjectHome={handleOpenProjectHome}
        projectHomeActive={contentMode === 'project'}
        onRestoreProject={restoreProject}
        customNames={customNames}
        effortLevels={effortLevels}
        fanInfo={fanInfo}
        shortcutIndices={shortcutIndices}
        onRenameSession={handleRename}
        onCloseSession={handleCloseSession}
        onAgentMenu={(projectId, anchor) => setLaneMenu({ projectId, ...anchor })}
        onAddLane={handleAddLane}
        onReorderSession={handleReorderSession}
        onReorderLane={handleReorderLane}
        activeFolderPrefs={activeFolderPrefs?.projectPath ?? null}
        globalPrefsActive={globalPrefsActive}
        prefsViewActive={prefsViewActive}
        isDark={currentTheme.isDark}
        onOpenFolderPrefs={handleOpenFolderPrefs}
        onOpenGlobalPrefs={handleOpenGlobalPrefs}
        onOpenPrefs={handleOpenPrefs}
        onToggleTheme={handleToggleTheme}
        version={appVersion}
        update={availableUpdate}
        installState={installState}
        onInstallUpdate={startInstall}
      />

      <div ref={cardRef} data-term-focus-zone style={{
        position: 'relative', flex: 1,
        display: 'flex', flexDirection: 'column', minWidth: 0, background: 'var(--bg-terminal)', borderRadius: 'var(--radius-lg)', overflow: 'hidden',
        // ELEVATION — the landing kit's `.panel` depth, and the one place it belongs: this is
        // THE content card, so every mode inherits it and no mode can drift.
        //
        // The card and the field it sits on are one step apart in lightness, and until now
        // nothing else separated them — the card read as the field. A shadow plus a defined
        // edge is the difference between a surface and an object.
        //
        // Both come from `box-shadow`, not `border`. This element is radiused and the panel
        // edge is a colour, and a colour-CHANGING border on a radiused element is the
        // WKWebView re-rasterization trap. `inset` for the edge so it paints within the
        // card's own footprint rather than over the sidebar's last column; the drop shadow
        // is the only thing allowed outside it.
        boxShadow: 'var(--shadow-panel), inset 0 0 0 1px var(--panel-edge)',
      }}>
        {/* NO VERTICAL RULE CROSSES THE TITLEBAR. With the strip's own right-hand seam deleted,
            this card's edge is the only vertical line left in that corner — and it ran the full
            height, straight through the 40px drag band the traffic lights sit in.
            A gradient masks it over the band. NOT as this element's `background-image`, which was
            the first attempt and cannot work: an inset box-shadow paints ABOVE the background, so
            the edge drew straight over the mask. A child does paint above it.
            NARROW, not full-width: the card's top 40px is where the toolbar's own controls live,
            and an opaque band across all of it would cover them. It is 4px — the vertical rule and
            nothing else. The card keeps its top and its full height; nothing is pushed down, and
            no radiused element changes border colour (the WKWebView re-rasterize trap).
            WHAT IT DOES NOT COVER, measured rather than assumed: this element is clipped by the
            card's own `overflow: hidden` and 12px radius, so above y≈12 it covers NOTHING. The
            corner ARC and the top edge draw across the band regardless, and the run it actually
            hides starts below the lights rather than beside them.
            THAT IS CORRECT, and widening it is not the fix — tried at 14px, which is the radius:
            the arc vanishes and the top edge starts in mid-air, so the card reads as a lid with a
            broken corner. The rule this mask enforces is the one it is named for — no VERTICAL
            rule in the titlebar — and an arc is where a vertical rule becomes a horizontal one.
            It stays. */}
        <div aria-hidden style={{
          position: 'absolute', top: 0, left: 0, width: 4, height: 40, zIndex: 2, pointerEvents: 'none',
          background: 'linear-gradient(to bottom, var(--bg-terminal) 0, var(--bg-terminal) 28px, transparent 40px)',
        }} />
        {/* Drag region — only where nothing else is acting as one. Three modes bring their
            own: the session toolbar (`localTerminal`), the gallery's taller header (which
            also clears the traffic lights, since no rail sits beside it), and ProjectView's
            own 44px strip — adding this 40px spacer on top of that double-counted to 84px.
            PageShell's pages (prefs / agents / folderPrefs) have NO strip of their own and
            still need it. */}
        {/* The PageShell modes used to get a bare 40px DragRegion here purely to clear the traffic
            lights, and no sidebar toggle at all — six modes had no way to collapse the sidebar.
            They sit in AppShell now, whose 44px header does both jobs: it clears the lights AND
            carries the toggle, in the same box every other mode uses. The channel and Project Home
            bring their own shell below, and the session keeps its own frame for now — see
            dev/briefs/one-app-shell-RESULT.md for why it is migrated separately. */}
        {false && <DragRegion style={{ height: 40, flexShrink: 0 }} />}

        {contentMode === 'folderPrefs' && activeFolderPrefs && (
          <AppShell onToggleSidebar={toggleSidebar} sidebarCollapsed={sidebarCollapsed}>
          <FolderPreferencesView
            projectPath={activeFolderPrefs.projectPath}
            projectName={activeFolderPrefs.projectName}
            initialTab={activeFolderPrefs.tab}
            // The Operator-side record, for the Environment tab. Matched by PATH because that
            // is all this view is opened with; `projects.json` keys on the canonical repo root,
            // which is what `projectPath` already is here.
            project={projects.find((p) => p.path === activeFolderPrefs.projectPath) ?? null}
            onPatchProject={(patch) => {
              const proj = projects.find((p) => p.path === activeFolderPrefs.projectPath)
              if (proj) updateProject(proj.id, patch)
            }}
          />
          </AppShell>
        )}

        {contentMode === 'globalPrefs' && (
          <AppShell onToggleSidebar={toggleSidebar} sidebarCollapsed={sidebarCollapsed}>
          <FolderPreferencesView
            projectPath=""
            projectName="Global settings"
            initialTab={globalPrefsTab}
            globalOnly
            projects={projects}
            onOpenFolderPrefs={handleOpenFolderPrefs}
          />
          </AppShell>
        )}

        {contentMode === 'tuning' && (
          <AppShell onToggleSidebar={toggleSidebar} sidebarCollapsed={sidebarCollapsed}>
            <TuningView
              projects={projects}
              saved={savedSessions}
              memoryLanes={() => memoryLanesRef.current()}
              onSuspendLane={(id, name) => { void suspendByHandRef.current(id, name) }}
              // The whole point of the card and of every Roster button: land on the team tab of
              // the project whose lane is being argued about. The role is not preselected —
              // nothing in `ProjectView` takes a role to focus, and inventing that plumbing for
              // a scroll target is more than this earns.
              onOpenRoster={(projectId) => {
                if (projectId && projects.some((x) => x.id === projectId)) {
                  setActiveProjectId(projectId)
                  handleOpenProjectTeam()
                } else handleShowGallery()
              }}
            />
          </AppShell>
        )}

        {contentMode === 'agents' && (
          <AppShell onToggleSidebar={toggleSidebar} sidebarCollapsed={sidebarCollapsed}>
          <AgentsHubView projects={projects} />
          </AppShell>
        )}

        {contentMode === 'project' && activeProjectId && (() => {
          const proj = projects.find((p) => p.id === activeProjectId)
          if (!proj) return null
          const live: Record<string, string> = {}
          for (const t of terminals) if (t.projectId === proj.id && t.roleId) live[t.roleId] = t.id
          // The tab `live` picked for each role, when that tab is suspended while idle (QA O1).
          const suspendedRoles = new Set(terminals.filter((t) => t.idleSuspendedAt && t.roleId && live[t.roleId] === t.id).map((t) => t.roleId!))
          // Live runtime per lane, from the transcript observer: RosterPanel's `LaneSession`
          // (phase + usage, for the Team card's mission-control read).
          const laneRuntime: Record<string, {
            phase: AgentSession['phase']; usage?: AgentSession['usage']; lastActivityAt?: string
          }> = {}
          for (const [roleId, tid] of Object.entries(live)) {
            const s = sessions.find((x) => x.terminalId === tid)
            if (s) laneRuntime[roleId] = { phase: s.phase, usage: s.usage, lastActivityAt: s.lastActivityAt }
          }
          return (
            <ProjectView
              project={proj}
              reports={reports}
              tab={projectTab}
              onSelectTab={setProjectTab}
              onBack={handleShowGallery}
              onToggleSidebar={toggleSidebar}
              sidebarCollapsed={sidebarCollapsed}
              onUpdateProject={updateProject}
              // The roster's brief IS `handleLaunchRole`'s `prompt` — the same argument the
              // dispatch auto-launch path uses, so a launch brief reaches the agent by the
              // route that already works. Empty brief → undefined → today's behaviour exactly.
              // No `??` default on launchDevServer: the field is required by the prop type, so
              // there is nothing to default and no way to silently launch with it off.
              onLaunchRole={(project, role, o) => handleLaunchRole(project, role, o.brief, o.launchDevServer)}
              liveRoles={live}
              suspendedRoles={suspendedRoles}
              laneSessions={laneRuntime}
              onFocusTerminal={focusTerminal}
              // Closing a lane's session from its card goes through the SAME path as closing it
              // from the sidebar — pty kill, running tasks completed,
              // worktree chained behind. A second close route must not become a second lifecycle.
              // The rail's sessions, not the observer's: a suspended lane has no observed session,
              // so the observer lookup found nothing and the card's ■ did nothing on it.
              onCloseTerminal={(tid) => {
                const s = allSidebarSessions.find((x) => x.terminalId === tid)
                if (s) void handleCloseSession(s)
              }}
              onRemoveTask={(taskId) => removeProjectTasks(proj.id, [taskId])}
              // `send` in a lane's queued list: the one per-task send left after the Board went.
              onSendTask={(taskId) => sendProjectTask(proj.id, taskId)}
              // The lane picker on "Queued for no lane": the Board's AssigneePicker, rehomed.
              onAssignTask={(taskId, roleId) => assignProjectTask(proj.id, taskId, roleId)}
              // A dispatch from a non-coordinator lane is HELD (`pending-approval`) and can only
              // be delivered from here. Without these two wires the hold is a silent drop:
              // The Comms log would render the pending row with nothing able to act on it.
              onApproveDispatch={approveDispatch}
              onRejectDispatch={rejectDispatch}
              onRetryDispatch={retryDispatch}
              onAssignDispatch={assignDispatch}
              // The delivery kill switch, rehomed from the channel header onto Team.
              chatterPaused={chatterPaused}
              onToggleChatter={toggleChatterPaused}
              addLaneRequest={addLaneRequest}
              onAddLaneRequestHandled={clearAddLaneRequest}
              resumableCount={resumeOffered.filter((s) => s.projectId === proj.id).length}
              onResumeProject={() => { void handleResumeProject(proj.id) }}
              // Shown always: this page is the active project, so it is on the rail (`isOnRail`).
              onCloseProject={() => requestCloseProject(proj.id)}
            />
          )
        })()}

        {contentMode === 'prefs' && (
          <AppShell onToggleSidebar={toggleSidebar} sidebarCollapsed={sidebarCollapsed}>
          <PrefsView
            currentTheme={currentTheme} onSelectTheme={handleSelectTheme} onToggleTheme={handleToggleTheme}
            designView={designView} onToggleDesignView={toggleDesignView}
          />
          </AppShell>
        )}

        {contentMode === 'localTerminal' && activeSession && (() => {
          const tab = terminals.find((t) => t.id === activeTerminalId)
          return (
            <SessionToolbar
              key={activeSession.workingDirectory}
              projectPath={activeSession.workingDirectory}
              projectName={activeSession.projectName}
              onOpenProjectHome={activeProjectId ? handleOpenProjectHome : undefined}
              terminalId={activeTerminalId}
              detectedDevPort={detectedDevPort}
              // THE LIVE VALUE FIRST, the launch pin as fallback. `activeSession.effort` is what
              // the transcript reports on every assistant record, so it catches a mid-session
              // `/effort` — including one typed straight into the terminal — that the pin cannot
              // see. Before this the field was captured and read by nothing.
              effortLevel={(activeSession.effort as EffortLevel | undefined) ?? tab?.effortLevel}
              model={tab?.model ?? activeSession.model}
              phase={activeSession.phase}
              dialogOpen={activeSession.dialogOpen}
              onModelChange={(m) => patchActiveTerminal({ model: m })}
              onEffortChange={(e) => patchActiveTerminal({ effortLevel: e })}
              permissionMode={tab?.permissionMode || activeSession.permissionMode}
              lastToolName={activeSession.lastToolName}
              branch={tab?.worktreeBranch}
              mainView={mainView}
              onSelectMainView={selectMainView}
              designView={designView}
              panelOpen={panelOpen}
              onTogglePanel={togglePanel}
              sidebarCollapsed={sidebarCollapsed}
              onToggleSidebar={toggleSidebar}
              // A second click on ⋯ closes it: the trigger is not "outside" for the menu's dismiss.
              onLaneActions={(anchor) => setLaneActions((cur) => (cur?.sessionId === activeSession.id ? null : { sessionId: activeSession.id, ...anchor }))}
              laneActionsOpen={laneActions?.sessionId === activeSession.id}
              checkoutGone={(() => {
                const g = tab && goneCheckouts.find((x) => x.terminalId === tab.id)
                return g ? { label: checkoutGoneLabel(g, tab.worktreeBranch), detail: checkoutGoneDetail(g, tab.worktreeBranch) } : null
              })()}
              cliUpdate={(() => {
                const u = tab ? laneUpdate(tab, installedClaudeVersion, mcpNow[tab.id]) : null
                return tab && u
                  ? {
                    label: laneUpdateLabel(u, restartStopsOf(tab)),
                    detail: laneUpdateDetail(u, tab.claudeVersion, restartStopsOf(tab)),
                    canRestart: canRestartByHand(restartCandidateOf(tab)),
                    onRestart: () => { void handleRestartLane(tab.id) },
                  }
                  : null
              })()}
            />
          )
        })()}

        {/* Diff review panel — overlays the terminal when reviewing */}
        {contentMode === 'localTerminal' && reviewingTerminalId === activeTerminalId && (() => {
          const tab = terminals.find((t) => t.id === activeTerminalId)
          if (!tab?.worktreeBranch) return null
          const handleSessionEnded = async () => {
            // Worktree is already gone (merge or discard handled it). Kill the pty and drop the tab.
            if (tab) {
              await window.operator.terminalKill(tab.id)
              forgetPreviewNotes(tab.id, sessions.find((s) => s.terminalId === tab.id)?.id)
              setTerminals((prev) => prev.filter((t) => t.id !== tab.id))
              setActiveTerminalId((c) => c === tab.id ? null : c)
              setActiveSessionId((c) => c === `local-${tab.id}` ? null : c)
              setReviewingTerminalId(null)
            }
          }
          return (
            <DiffPanel
              worktreePath={tab.cwd}
              branch={tab.worktreeBranch}
              baseBranch={tab.worktreeBase}
              sourceRoot={tab.sourceCwd}
              onClose={() => setReviewingTerminalId(null)}
              onSessionEnded={handleSessionEnded}
              terminalId={tab.id}
              laneRunning={!tab.ended}
            />
          )
        })()}

        {/* Terminal panes stay mounted across mode changes so xterm state persists.
            Hidden when reviewing diff, or in another content mode. */}
        {terminals.length > 0 && (
          <div ref={stackRef} style={{
            flex: 1,
            minHeight: 0,
            position: 'relative',
            // Small gap so the terminal's last line (Claude's "auto mode" composer
            // hint) doesn't sit flush against the actions footer below.
            marginBottom: 8,
            display: contentMode === 'localTerminal'
              && reviewingTerminalId !== activeTerminalId
              ? 'block' : 'none',
          }}>
            {/* THE PIN. Every pane and the main-view Preview are `inset: 0` inside this box, and
                during a layout move it is held at `pinW` — the wider of the move's two widths —
                instead of following the card. So the moving edge covers or uncovers finished
                content, the Preview iframe and the grid panes see one resize instead of one per
                frame, and the stack's subtree is out of the per-frame layout. The card's own
                `overflow: hidden` clips what is past its edge. */}
            <div style={{
              position: 'absolute', top: 0, bottom: 0, left: 0,
              width: activeMove?.pinW ?? '100%',
            }}>
            {terminals.map((t) => (
              <div
                key={t.id}
                style={{
                  position: 'absolute',
                  inset: 0,
                  // Not just "is this the active lane" — also "is anything covering it". A
                  // cross-origin preview iframe is composited out-of-process under Chromium and
                  // the terminal below it can land ON TOP; see `paneVisibility`.
                  visibility: paneVisibility(t.id, activeTerminalId, mainView),
                  // Inert while a Chat/Preview overlay covers it — otherwise the wheel falls
                  // through the canvas (pointerEvents:none) to the still-visible console and
                  // scrolls ITS scrollback under the overlay (the "chat won't scroll, but the
                  // scrollbar moves" bug — that scrollbar was the console's).
                  pointerEvents: mainView === 'terminal' ? undefined : 'none',
                }}
              >
                {isPlaceholderId(t.id) ? null : (
                  <TerminalSurface
                    terminalId={t.id}
                    theme={currentTheme.xterm}
                    // Deactivated when a Chat/Preview overlay covers it, so the hidden terminal
                    // doesn't grab focus/keystrokes; re-activates on switch back (its size is
                    // unchanged, so the activation fit is a no-op — no resize-hang risk).
                    active={t.id === activeTerminalId && !t.ended && mainView === 'terminal'}
                    suspendFit={resizingPanel || windowResizing || !!activeMove}
                    // Hand every sniffed dev-server port to the backend, for EVERY pane
                    // (not just the active one) — a background lane's server is still its
                    // server, and the banner scrolls past exactly once. This is the only
                    // attribution source that survives a session Operator didn't hand a
                    // port to, now that nothing inspects the process tree.
                    onDevServerDetected={(port) => window.operator.noteSessionPort?.(t.id, port)}
                    // A PERSON SUBMITTING INPUT TO THIS LANE puts a human back in its loop, which is
                    // what the delivery brakes measure the absence of. Typing to a braked coordinator
                    // used to change nothing; only a board Send → did.
                    onHumanSubmit={() => {
                      if (t.roleId) deliveryStateRef.current = resetChainFor(deliveryStateRef.current, laneKey(t.projectId, t.roleId, t.id))
                    }}
                  />
                )}
                {/* Messages waiting on what the person typed (lib/submit-queue). */}
                {!t.ended && !isPlaceholderId(t.id) && <DraftHoldNotice terminalId={t.id} session={sessions.find((x) => x.terminalId === t.id)} />}
                {/* Reports waiting for this coordinator, and why. `reports` is polled every 4 s, which re-renders this. */}
                {!t.ended && !isPlaceholderId(t.id) && (
                  <ReportsWaitingNotice
                    terminalId={t.id}
                    note={reportsWaitingNote(waitingReportsFor(t, reports), announceSkip(t, sessions, announceInFlightRef.current, hasUnsentInput), Date.now())}
                  />
                )}
                {t.idleSuspendedAt ? (
                  <SuspendedOverlay
                    active={t.id === activeTerminalId && mainView === 'terminal'}
                    resuming={wakingKeys.has(t.key)}
                    stalled={stalledKeys.get(t.key)}
                    onResume={(held) => {
                      wakeFailedRef.current.delete(t.key)
                      suspendedByHandRef.current.delete(t.key)
                      setStalledKeys((prev) => { if (!prev.has(t.key)) return prev; const n = new Map(prev); n.delete(t.key); return n })
                      heldKeysRef.current.set(t.key, held)
                      void wakeLaneRef.current(t).then((tab) => { if (tab && tab !== 'timed-out') typeHeldKeysInto(t.key, tab.id) })
                    }}
                  />
                ) : t.ended && (
                  <EndedOverlay
                    onClose={() => {
                      const s = allSidebarSessions.find((x) => x.terminalId === t.id)
                      if (s) handleCloseSession(s)
                      else {
                        forgetPreviewNotes(t.id)
                        setTerminals((prev) => prev.filter((x) => x.id !== t.id))
                        setActiveTerminalId((c) => (c === t.id ? null : c))
                        setActiveSessionId((c) => (c === `local-${t.id}` ? null : c))
                      }
                    }}
                  />
                )}
              </div>
            ))}

            {/* Main-view overlay — Preview covers the (still-mounted, still-sized) terminal in
                the SAME area. OVERLAYING it (rather than display:none-ing) means the terminal
                never resizes on a Console⇄Preview switch, so it can't trip the ghostty
                resize/render hang. Hidden while reviewing a diff. */}
            {mainView !== 'terminal' && activeSession
              && reviewingTerminalId !== activeTerminalId && (
              // A FLEX COLUMN, for the same reason the panel body is one: the surfaces mounted
              // here ask for their height with `flex: 1`, and a plain block gives them nothing —
              // they size to their content, overflow this box, and get clipped. Column keeps
              // full-width stretch, so Preview lays out exactly as it did.
              // Square at the bottom: the preview's stage runs to this edge, and a rounded corner cut
              // the page's own corners off.
              <div style={{ position: 'absolute', inset: 0, borderRadius: 'var(--radius-lg) var(--radius-lg) 0 0', overflow: 'hidden', background: 'var(--bg-terminal)', display: 'flex', flexDirection: 'column' }}>
                {mainView === 'preview' && renderPreview(activeSession)}
                {mainView === 'design' && renderDesign(activeSession)}
              </div>
            )}
            </div>
          </div>
        )}

        {/* The launcher: full-bleed, no sidebar and no rail beside it (see the wrapper
            above), so "outside a project" is unmistakable. */}
        {contentMode === 'gallery' && (
          <ProjectGallery
            projects={projects}
            sessions={allSidebarSessions}
            activities={projectActivities}
            tab={galleryTab}
            onSelectTab={setGalleryTab}
            accentOf={accentOf}
            customNames={customNames}
            onOpenProject={handleOpenProject}
            onOpenFolder={handleNewSession}
            onRenameProject={(id, name) => updateProject(id, { name })}
            onSetProjectNotes={(id, contextNotes) => updateProject(id, { contextNotes })}
            onForgetProject={forgetProject}
            onArchiveProject={archiveProject}
            onCloseProject={requestCloseProject}
            activeProjectId={activeProjectId}
            closingIds={closingProjects}
            onArchiveProjects={archiveProjects}
            onRestoreProject={restoreProject}
            onOpenFolderPrefs={handleOpenFolderPrefs}
            onOpenGlobalPrefs={handleOpenGlobalPrefs}
            continueTo={continueTarget ? {
              label: continueLabel(continueTarget, projects),
              onContinue: continueWhereYouWere,
            } : undefined}
            resumeOffer={resumeOffer && !autoResuming ? {
              offer: resumeOffer,
              progress: resumingPrevious,
              onResume: () => { void resumePreviousRun() },
              onDismiss: () => { setPendingLanes(NO_PENDING); setResumeFailed(new Set()) },
            } : undefined}
            onSelectSession={handleSelectSession}
            restorableSessions={restorableSessions}
            recentProjects={recentProjects}
            onRestore={handleRestoreSession}
            onForget={(key) => {
              const row = savedSessions.find((s) => s.key === key)
              if (row) forgetPreviewNotes(row.terminalId, row.claudeSessionId)
              forgetSavedSession(key)
            }}
            onOpenFolderPath={openProjectOrFolder}
          />
        )}

        {/* Consolidated action bar — the SINGLE place for session actions (scratch Terminal,
            Review changes) + the working dir. Replaces the old
            SessionInfoBar strip (deleted — it had no consumer and kept being read as the bottom
            bar), so there's one action surface, not three. It ends in the session's reading:
            context, model · effort, and the plan. */}
        {contentMode === 'localTerminal' && activeSession && (() => {
          const tab = terminals.find((t) => t.id === activeTerminalId)
          const worktreePath = tab?.worktreeBranch ? tab.cwd : null
          const reviewing = reviewingTerminalId === activeTerminalId
          return (
          <div className="actions-footer" style={{ marginTop: 'auto', zIndex: 31, background: 'var(--bg-terminal)' }}>
            <button
              className={`actions-footer-btn${shellOpen ? ' is-active' : ''}`}
              onClick={() => (shellOpen ? closeShell() : openShell())}
              title="Open a terminal in this path"
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.1" />
                <path d="M4 6l2.4 2L4 10M8.6 10.5H12" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              Terminal
            </button>
            {worktreePath && (
              <button
                className={`actions-footer-btn${reviewing ? ' is-active' : ''}`}
                onClick={() => setReviewingTerminalId(reviewing ? null : activeTerminalId)}
                title="Review working-tree changes (commit / merge / discard)"
              >
                Review
              </button>
            )}
            {/* THE WORKING DIRECTORY TRUNCATES FIRST as the footer narrows — the reading beside
                it is the thing that must survive. `minWidth: 0` is what lets the ellipsis fire at
                all inside a flex row. */}
            <span className="actions-footer-label" style={{ marginLeft: 'auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {activeSession.workingDirectory}
            </span>
            <FooterReading
              session={activeSession}
              pinnedEffort={tab?.effortLevel}
              limits={planLimits.limits}
              now={planLimits.now}
              loading={planLimits.loading}
              onRefresh={planLimits.refresh}
              onRevalidate={planLimits.revalidate}
              onOpenTuning={handleOpenTuning}
              onOpenRoster={() => {
                if (tab?.projectId && projects.some((p) => p.id === tab.projectId)) {
                  setActiveProjectId(tab.projectId)
                  handleOpenProjectTeam()
                } else handleShowGallery()
              }}
            />
          </div>
          )
        })()}

        {/* Scratch-terminal bottom sheet — mounted once opened, then only slid out of
            view on close so the shell persists. Lives inside the card → matches the
            main view's width, sits above the footer. */}
        {shellOwner && shellOwner in shellOpenBy && contentMode === 'localTerminal' && activeSession && (
          <ShellSheet
            key={shellOwner}
            owner={shellOwner}
            cwd={activeSession.workingDirectory}
            theme={currentTheme.xterm}
            open={shellOpen}
            bottom={FOOTER_H + (pressureShown ? MEMORY_BANNER_H : 0)}
            suspendFit={resizingPanel || windowResizing || !!activeMove}
            onClose={closeShell}
          />
        )}

        {pressureShown && (
          <MemoryBanner
            level={pressure.level}
            copy={bannerCopy(pressure, {
              running: terminals.filter((t) => !t.ended).length,
              eligible: pressureEligible,
              autoOff: getIdleSuspendMinutes() <= 0,
            })}
            busy={pressureBusy}
            onSuspend={() => { if (pressureEligible) void suspendUnderPressure('because memory is low', pressureEligible) }}
            onDismiss={() => dispatchPressure({ type: 'dismiss' })}
          />
        )}
      </div>

      {/* Right side panel — the "working" surfaces (Preview, Diff, and Design when it is on). A sibling of the
          content card so it sits to its right. Resizable via the left-edge handle; opened/closed
          from the toolbar's panel button, sliding in and out through `SidePanelSlot`. */}
      <SidePanelSlot
        open={contentMode === 'localTerminal' && panelOpen && !!activeSession}
        width={panelPlace.width}
        gap={ROW_GAP}
        overlay={panelPlace.mode === 'overlay'}
        overlayTop={TOOLBAR_BAND_H}
        animate={!!activeMove}
        onMoveStart={restartLayoutSettle}
        style={{ background: 'var(--bg-terminal)', borderRadius: 'var(--radius-lg)' }}
      >
        {activeSession && (<>
          <div
            className={`panel-resize-handle${resizingPanel ? ' is-active' : ''}`}
            onMouseDown={startPanelResize}
            title="Drag to resize"
          />
          <CanvasPanel
            tabs={panelTabs}
            mode={effPanelTab}
            onSelectMode={selectPanelTab}
            // Not `previewInPanel`, which turns false the moment the panel is told to close: the
            // Preview has to stay in the panel while it slides out, or the panel leaves blank.
            // Work stays for the same reason. `SidePanelSlot` drops its children when the close
            // has finished, so the tab reads nothing while the panel is closed.
            work={effPanelTab === 'work' ? renderWork() : undefined}
            preview={effPanelTab === 'preview' && mainView !== 'preview' ? renderPreview(activeSession, true) : undefined}
            design={effPanelTab === 'design' && mainView !== 'design' && activeSession ? renderDesign(activeSession) : undefined}
            artifacts={effPanelTab === 'artifacts' ? <ArtifactsPanel laneKey={activeLaneKey} folders={activeLaneFolders} /> : undefined}
            diff={effPanelTab === 'diff' ? renderLaneDiff(activeSession) : undefined}
            image={effPanelTab === 'image' && panelImage ? <ImagePanel key={activeSessionId} path={panelImage.path} seq={panelImage.seq} onClose={closePanelImage} initialView={activeSessionId ? panelImageViews.get(activeSessionId, panelImage.path) : undefined} onViewChange={(path, view) => { if (activeSessionId) panelImageViews.set(activeSessionId, path, view) }} /> : undefined}
          />
        </>)}
      </SidePanelSlot>

      {/* Full-window capture overlay during a panel drag (iframes/xterm swallow mousemove). */}
      {resizingPanel && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 9999, cursor: 'col-resize' }} />
      )}

      {paletteOpen && (
        <CommandPalette actions={paletteActions} onClose={() => setPaletteOpen(false)} />
      )}

      {/* Mounted HERE rather than in AppShell: AppShell is instantiated once per content mode,
          so a dialog placed in it would exist once per mode. This is the one root that renders
          over the gallery, settings and preview alike — the same place the palette mounts. */}
      {quitRequest && (
        <QuitGuard
          request={quitRequest}
          identify={identifyQuitLane}
          onStay={() => answerQuit(false)}
          onQuit={() => answerQuit(true)}
        />
      )}
      {closeGuard && !quitRequest && (
        <ProjectCloseGuard
          copy={closeGuard.copy}
          rows={closeGuard.rows}
          onKeep={() => setCloseGuard(null)}
          onEnd={() => { const { projectId } = closeGuard; setCloseGuard(null); void closeProject(projectId) }}
          // Opened from the rail or gallery ⋯ or the palette, the menu that had focus is gone: the
          // lane on screen takes it, if one is (review T2).
          restoreFocus={() => { const id = activationViewRef.current.laneOnScreen; if (id) getTerminal(id)?.focus() }}
        />
      )}

      {/* The hover card for links in the lane terminal: one for the app (lib/terminal-link-card). */}
      <TerminalLinkCard />
      {/* Bottom right, above the footer and the memory banner when it is shown (FRAME_PAD is the
          window frame under the footer). */}
      <Toasts messages={toasts} onDismiss={dismissToast} onDismissAll={dismissAllToasts} laneOpen={toastLaneOpen} onOpenLane={openToastLane} bottom={TOAST_FRAME_PAD + FOOTER_H + (pressureShown ? MEMORY_BANNER_H : 0)} />
    </div>
    </PageBackProvider>
  )
}

/** Floating pill shown over an ended session's pane — small enough that the
 *  terminal's final frame stays readable behind it. The container ignores
 *  pointer events so only the pill is interactive. */
function EndedOverlay({ onClose }: { onClose: () => void }) {
  return (
    <div
      style={{
        position: 'absolute', left: 0, right: 0, bottom: 16,
        display: 'flex', justifyContent: 'center',
        pointerEvents: 'none',
        fontFamily: "var(--font-body)",
      }}
    >
      <div
        style={{
          pointerEvents: 'auto',
          display: 'flex', alignItems: 'center', gap: 10,
          padding: '6px 8px 6px 12px',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 999,
          boxShadow: '0 6px 20px rgba(0,0,0,0.35)',
          fontSize: 11, color: 'var(--fg-muted)',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span style={{ width: 6, height: 6, borderRadius: 999, background: 'var(--fg-muted)', opacity: 0.55 }} />
          Session ended
        </span>
        <button
          onClick={onClose}
          style={{
            background: 'var(--btn-bg)', color: 'var(--fg)', border: 'none',
            borderRadius: 999, padding: '3px 12px', fontSize: 11, fontWeight: 500,
            cursor: 'pointer', fontFamily: 'inherit',
          }}
        >
          Close
        </button>
      </div>
    </div>
  )
}

