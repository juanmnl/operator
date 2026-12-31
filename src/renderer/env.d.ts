declare module '*.png' {
  const src: string
  export default src
}

import type { QuitRequest } from './lib/quit-guard'
import { AgentSession, ManagedTerminal, FolderPreferences, ClaudeSettings, McpServersResult, RepoInfo, WorktreeCreateResult, WorktreeStatus, WorktreeDiff, ProjectIdentity, AgentDefinition, UsageStats, UsageInsights, NarrationEntry, OperatorReply, ProjectReply, ArtifactReport, ReportHeadline, ArtifactStatusEvent, SkillsCatalog, ReapPlan, ReapRunResult, SessionPort, DevServerProc, TuningData, WorktreeQuickEntry, PreviewShot, PreviewShotRequest, GoneCheckout, MemoryPressure, LaneHoldOp, OwedSubmission, SubmitWriteResult, McpPrint, SkippedDirective } from '../shared/types'

interface PlanLimits {
  sessionPct?: number | null
  sessionResets?: string | null
  weekPct?: number | null
  weekResets?: string | null
  modelLabel?: string | null
  modelPct?: number | null
  modelResets?: string | null
  plan?: string | null
  fetchedAt: string
  /** The latest refresh failed: the figures, if any, are from an earlier fetch. */
  refreshFailedAt?: string | null
  /** The CLI ran but said something unexpected. Shown, never swallowed. */
  note?: string | null
}

declare global {
  interface Window {
    operator: {
      onSessionUpdate: (callback: (sessions: AgentSession[]) => void) => () => void
      /** Orchestrator dispatch directives parsed from an agent's output. */
      onOrchestratorDispatch: (callback: (d: { id: string; sessionId: string; terminalId: string; role: string; task: string }) => void) => () => void
      /** A lane posted `OPERATOR-REPLY [to] text`. Already persisted by the tailer when this fires. */
      onOrchestratorReply?: (callback: (r: OperatorReply) => void) => () => void
      /** A lane's own `SendMessage` finished. The bus dispatch path routes but does not carry the
       *  message, so this is the only confirmation the dispatch was actually delivered. */
      onLaneDelivery?: (callback: (d: { sessionId: string; terminalId: string; to: string; result: string; ts: string }) => void) => () => void
      /** A directive or reply a resumed lane wrote and no run sent, too old to send now (main
       *  transcript `UNSENT_MAX_AGE_MS`). For the Comms log only: it is never delivered. */
      onDirectiveSkipped?: (callback: (k: SkippedDirective) => void) => () => void
      getSessions: () => Promise<AgentSession[]>
      /** Every reply posted to a project, oldest first. Read-only — see the bridge. */
      projectReplies?: (projectId: string) => Promise<ProjectReply[]>
      rendererHeartbeat: () => void
      /** The lane tabs are back after a launch or reload, so lane dispatches and replies can be
       *  routed. Main holds them until this is called (electron/src/main/renderer-gate.ts). */
      rendererReady?: () => void
      /** A lane's draft flag changed, or a message to it was queued or settled (lib/submit-queue).
       *  Main keeps them for the next renderer (electron/src/main/lane-holds.ts). */
      laneHoldNote?: (op: LaneHoldOp) => void
      /** After a reload: the lanes main knew to have a draft, and the messages the old renderer
       *  owed and never wrote. The owed list is handed over once. */
      laneHoldsTake?: () => Promise<{ drafts: string[]; owed: OwedSubmission[] }>
      /** Lane dispatches and replies main held longer than its age limit while no renderer was
       *  ready (the window was closed), so it did not route them; and how many it dropped past its
       *  cap. Replies are in the channel already; dispatches were not acted on. */
      onHeldExpired?: (callback: (h: {
        dispatches: Array<{ role: string; task: string; terminalId: string }>
        replies: Array<{ to: string; projectId: string }>
        dropped: number
      }) => void) => () => void
      terminalSpawn: (cwd?: string, launchOptions?: Record<string, unknown>) => Promise<{ terminalId: string; cwd: string; claudeVersion?: string | null; mcpServers?: McpPrint | null } | null>
      /** Launch a deferred session's Claude process at the pane's fitted size (defer-launch). */
      terminalStart: (id: string, cols: number, rows: number) => void
      /** Spawn a plain interactive shell in `cwd` (toolbar scratch terminal); returns its id. */
      shellSpawn: (cwd: string) => Promise<string>
      /** The scratch shell of `owner` (a lane's key): the one it has, or a new one in `cwd`. Main
       *  keeps it, and its output, until it is released, the app quits or it exits by itself. */
      shellAttach: (owner: string, cwd: string) => Promise<{ id: string; cwd: string; fresh: boolean }>
      /** End `owner`'s scratch shell. */
      shellRelease: (owner: string) => Promise<void>
      /** End every scratch shell whose owner is not listed (lanes and projects closed). The number ended. */
      shellReleaseExcept: (owners: string[]) => Promise<number>
      /** The person's own input: keys, paste, xterm's replies. Never checked against the lane's state. */
      terminalWrite: (id: string, data: string) => void
      /** OPERATOR'S OWN WRITES (lib/submit-queue): main reads the lane's session descriptor right
       *  before writing and refuses while it shows a prompt, question or dialog, or cannot be read
       *  (electron/src/main/write-gate.ts). `held` means nothing was written. `ledgerKey`, when the
       *  write is a submission the ledger holds (lib/submit-queue `SubmissionLedger`): main settles
       *  that entry itself once the bytes are written (review 2 N4). */
      terminalSubmitWrite: (id: string, data: string, ledgerKey?: string) => Promise<SubmitWriteResult>
      terminalResize: (id: string, cols: number, rows: number) => void
      terminalKill: (id: string) => Promise<void>
      /** Reports lanes handed to Operator via `operator__report` — newest first. */
      artifactReports: (limit?: number) => Promise<ArtifactReport[]>
      /** Reports written FOR `role` that have never been shown to it, oldest first.
       *
       *  `projectId` is the RECEIVING lane's. The store is global across every project on the
       *  machine, so an unscoped queue lets the first idle coordinator drain another repo's
       *  reports — and the mark is exclusive, so the real owner is never told. Omit for the
       *  unscoped, pre-scoping behaviour. */
      artifactUndelivered: (role: string, limit?: number, projectId?: string) => Promise<ArtifactReport[]>
      /** The recipient has now been shown it. Idempotent.
       *
       *  THE LIFECYCLE ENDS HERE. There was a third step — `acked`, written when someone expanded
       *  a report — and it went with the mailbox on 2026-08-29: the reader is usually an AGENT,
       *  so the receipt measured an automated read while looking authoritative. `written` vs
       *  `delivered` stays, because a `written` row means the announcer is broken. */
      artifactMarkDelivered: (id: number) => Promise<void>
      /** Undelivered reports filed before `before` (ISO), oldest first. Reading does not mark them:
       *  the announce pass types one summary line, then marks each with `artifactMarkDelivered`. */
      artifactStaleUndelivered: (role: string, before: string, projectId?: string) => Promise<ArtifactReport[]>
      /** One line for `~/.operator/logs/announce.log` — what an announce pass did, and why. */
      announceLog: (line: string) => void
      /** Has a lane reported since `since`, under one of its terminal ids or naming the task? Asked by
       *  lib/lane-alerts before it tells a coordinator a lane owes a report. */
      /** The Work tab: the newest `limit` reports of one project, newest first, without their text. */
      workReportHeadlines?: (projectId: string, limit?: number) => Promise<ReportHeadline[]>
      /** The Work tab's reading view: one report of that project, or null. */
      workReport?: (projectId: string, id: number) => Promise<ArtifactReport | null>
      artifactHasReportSince?: (q: { since: string; terminalIds: string[]; taskId?: string; projectId?: string }) => Promise<boolean>
      /** `operator__task_status` signals not yet applied to projects.json. */
      artifactPendingStatus: () => Promise<ArtifactStatusEvent[]>
      /** Ack AFTER the task is written through, so a crash replays rather than drops. */
      artifactAckStatus: (ids: number[]) => Promise<void>
      terminalList: () => Promise<ManagedTerminal[]>
      /** Base64 of a terminal's retained output, replayed on re-attach after reload. */
      terminalHistory: (id: string) => Promise<string>
      /** All the output main kept for a terminal (up to about 2 MB), as base64, and whether older
       *  output had already been dropped. Null when main has no such terminal. Electron only. */
      terminalKeptOutput?: (id: string) => Promise<{ data: string; trimmed: boolean } | null>
      /** Write what a lane's terminal holds to a private folder and return its path (main's
       *  lane-capture.ts). Reads the lane only. Null when there is nothing to capture. Electron only. */
      captureLaneOutput?: (req: import('../shared/types').LaneCaptureRequest) => Promise<import('../shared/types').LaneCaptureResult | null>
      /** Dev-port registry: terminal id → reserved port (OPERATOR_DEV_PORT). */
      getDevPorts: () => Promise<Record<string, number>>
      /** TCP ports this session is serving on: its reserved + sniffed ports, filtered to
       *  those answering loopback. Attributed by candidate set, never by process inspection. */
      /** The lane's live servers, each with how confidently it can be attributed to this lane.
       *  A `foreign` port is answering but is NOT this lane's — never preview it. */
      sessionPorts: (id: string) => Promise<SessionPort[]>
      /** Record a dev-server port sniffed from this session's own terminal output. */
      noteSessionPort: (id: string, port: number) => void
      onTerminalData: (callback: (id: string, data: string) => void) => () => void
      onTerminalExit: (callback: (id: string, exitCode: number, signal: number, selfExit?: boolean) => void) => () => void
      showMainWindow: () => void
      /** Begin dragging the OS window for the current mousedown gesture. */
      startWindowDrag: () => void
      /** Toggle window zoom (fill screen ⇆ restore) — titlebar double-click. */
      toggleWindowMaximize: () => void
      /** Subscribe to OS window resize/zoom events; returns an unsubscribe fn. */
      onWindowResize: (callback: () => void) => () => void
      /** Quit the whole app. Goes through the backend's quit guard like every other path. */
      quitApp: () => void
      /** Rust asked before quitting: busy lanes + how many idle ones go with them. */
      onQuitRequested?: (callback: (req: QuitRequest) => void) => () => void
      /** Ack the dialog mounted — cancels the 400ms native-dialog fallback. */
      quitDialogShown?: () => void
      /** `false` = Stay open. The veto then stands and nothing else happens. */
      quitDecision?: (quit: boolean) => void
      /** Mirror the "Ask before quitting with agents running" preference into Rust. */
      quitSetAsk?: (ask: boolean) => void
      /** How many full test, typecheck, build or Playwright runs the lanes may have at once. 0 is no limit. */
      heavyRunLimit?: () => Promise<number>
      /** Store it and return what was stored. Lanes that are already running follow it. */
      heavyRunLimitSet?: (slots: number) => Promise<number>
      /** Grow/shrink the OS window width by `delta` CSS px (negative shrinks). */
      growWindowWidth: (delta: number) => void
      openExternal: (url: string) => void
      /** Show a path in the OS file manager (Finder) — the gallery's "Reveal in Finder". */
      revealPath: (path: string) => Promise<void>
      /** Swap the live macOS dock icon between the 'light' and 'dark' variants. */
      setDockIcon: (variant: 'light' | 'dark') => void
      /** What main needs from the renderer to announce a lane that needs the user (main's
       *  needs-you-watch decides and shows). Sent when it changes. Electron only. */
      needsYouContext?: (context: import('../shared/types').NeedsYouContext) => void
      /** Main's turn floors by terminal id (lib/needs-you `turnEndQuestion`), for the needs-you jump.
       *  Electron only. */
      needsYouTurnFloors?: () => Promise<Record<string, number>>
      /** A needs-you notification was clicked: main has focused the window; open this lane. */
      onNeedsYouOpen?: (callback: (laneKey: string) => void) => () => void
      /** A local image's name and size, for a terminal link (lib/terminal-links). Main answers only
       *  for a regular file with an image extension (src/shared/image-preview). Electron only. */
      imageInfo?: (path: string, within?: readonly (string | null | undefined)[]) => Promise<import('../shared/image-preview').ImageInfo>
      /** The same file as a data URL, when it is at most IMAGE_PREVIEW_MAX_BYTES. Electron only. */
      imagePreview?: (path: string, within?: readonly (string | null | undefined)[]) => Promise<import('../shared/image-preview').ImagePreview>
      /** Open a local image in the system's default viewer. False when main refused the path or
       *  the viewer could not open it. Electron only. */
      imageOpenSystem?: (path: string) => Promise<boolean>
      /** Write a pasted image (base64) to a temp file; resolves to its path. */
      savePastedImage: (dataB64: string, ext: string) => Promise<string>
      onFileDrop: (callback: (paths: string[]) => void) => () => void
      setActiveSession: (sessionId: string | null) => void
      /** Every skill Claude Code would load for this project, walked off disk (three roots).
       *  Read-only: nothing here writes a skill's state. Pass '' for the global view. */
      skillsCatalog: (projectPath: string) => Promise<SkillsCatalog>
      /** Download progress for an update in flight — percent, and the byte counts behind it. */
      onUpdateProgress?: (cb: (percent: number, transferred: number, total: number) => void) => () => void
      /** The REAL message when an update fails. Everything used to end at `console.error`, which
       *  in a packaged app is nowhere the user can reach. */
      onUpdateError?: (cb: (message: string) => void) => () => void
      /** Classify every directory under `~/.operator/worktrees`. READ-ONLY — computing the plan
       *  never removes anything. */
      /** Every dev-server-shaped process attributable to a project or worktree, with how it was
       *  attributed. Read-only — killing is a separate, explicitly confirmed call. */
      /** Dispatch requests a lane's MCP call is waiting on, with the bus addresses to resolve
       *  them against. Operator answers; the LANE does the sending. */
      openDispatches: () => Promise<{
        requests: Array<{ id: number; at: string; terminalId: string; projectId?: string; roleId?: string; kind: string; lane: string; body: string }>
        addresses: Array<{ sessionId: string; address: string }>
        /** Each live lane's own process by its pty pid: its session, address and bus name. */
        lanes?: Array<{ terminalId: string; sessionId: string; address: string; name?: string }>
      }>
      answerDispatch: (id: number, verdict: { outcome: string; address?: string; text?: string; taskId?: string; reason?: string }) => Promise<void>
      /** Lanes in this app run that called `worktree_done` and have not ended yet. */
      pendingReleases: () => Promise<Array<{ terminalId: string; projectId: string | null; path: string; at: string }>>
      /** Cancel this lane's open release: Operator is typing new work into it. */
      cancelRelease: (terminalId: string) => Promise<void>
      /** Everything the Tuning page reads, for a 1/7/30-day window, in one call. */
      getTuning: (days: number) => Promise<TuningData>
      devServerList: () => Promise<DevServerProc[]>
      /** Kill exactly these pids and their descendants. Only ever called after the user has seen
       *  the list and confirmed; returns how many processes were signalled. */
      devServerKill: (pids: number[]) => Promise<number>
      /** Sizes come from a cache keyed on each directory's mtime; `refreshSizes` re-measures all. */
      worktreeReapPlan: (opts?: { refreshSizes?: boolean }) => Promise<ReapPlan>
      /** Every worktree folder with its source repo, lane claim and CACHED size. No git, no `du`: the
       *  Home overview's first paint. */
      worktreeQuickList: () => Promise<WorktreeQuickEntry[]>
      /** `launch` the first time a renderer asks in this app run, `reload` after (watchdog respawn,
       *  crash, ⌘R). Ask once per document: see lib/launch-kind. */
      launchKind?: () => Promise<'launch' | 'reload'>
      /** The previous app run as main recorded it in last-run.json, or null when there is no record
       *  (first run with this build, another instance owns it). `autoResume` is true for the first
       *  renderer of this app run only. */
      previousRun?: () => Promise<import('../shared/types').PreviousRunInfo | null>
      /** The previous run's lanes are saved in this renderer's snapshot (or resumed): main stops
       *  carrying them in last-run.json. */
      previousRunTaken?: () => Promise<void>
      /** The lanes this renderer holds suspended while idle (lib/idle-suspend), the whole list each
       *  time. Main records them in last-run.json so a relaunch restores them suspended. */
      setSuspendedLanes?: (lanes: Array<{ key: string; at: string }>) => Promise<void>
      /** Which of these Claude sessions `--resume` can open, each looked up under the config dir
       *  its project's lanes run with. `turn`: the transcript holds a user turn. `none`: it has none
       *  or is not where the lane writes. An id in neither is unknown. A lane without a turn is never
       *  suspended while idle and a saved row without one is not offered for resume. */
      conversationsWithTurn?: (sessions: Array<{ id: string; projectId?: string }>) => Promise<{ turn: string[]; none: string[] }>
      /** The crash auto-resume queue has finished; main's crash-loop guard counts from now. */
      crashResumeDone?: () => Promise<void>
      /** Remove directories the user picked and confirmed. `confirmedUnsaved` names the paths whose
       *  unsaved work was confirmed separately; main re-checks everything before acting. */
      worktreeRemoveSelected: (paths: string[], confirmedUnsaved: string[]) => Promise<{ removed: string[]; failed: Array<{ path: string; error: string; unread?: boolean }> }>
      /** Copy a worktree's unsaved work (uncommitted and untracked files, a diff patch, a bundle of
       *  commits held nowhere else) to ~/.operator/rescued/<dir>-<date>/. Removes nothing. */
      worktreeRescue: (path: string) => Promise<{ dir: string; files: number; commits: number; preserved: boolean; skipped: string[] }>
      /** Report-only: record what the automatic worktree rule would remove after `trigger`. */
      worktreeAutoRemovalCheck?: (trigger: string) => void
      /** Remove the plan's automatic tier. `dryRun` defaults to TRUE; pass `false` only from a
       *  deliberate user action. */
      worktreeReap: (dryRun?: boolean, confirmedPaths?: string[]) => Promise<ReapRunResult>
      folderPrefsLoad: (projectPath: string) => Promise<FolderPreferences>
      folderPrefsLoadGlobal: () => Promise<FolderPreferences>
      folderPrefsSaveSettings: (filePath: string, settings: ClaudeSettings) => Promise<void>
      folderPrefsSaveMd: (filePath: string, content: string) => Promise<void>
      folderPrefsCreateFile: (filePath: string, type: 'settings' | 'md') => Promise<void>
      getMcpServers: (projectPath: string) => Promise<McpServersResult>
      pickFolder: () => Promise<string | null>
      inspectRepo: (cwd: string) => Promise<RepoInfo>
      worktreeCreate: (cwd: string, branch?: string, laneId?: string) => Promise<WorktreeCreateResult | { error: string }>
      /** `withInside` also looks for other checkouts in it, which reads every folder. */
      worktreeStatus: (path: string, withInside?: boolean) => Promise<WorktreeStatus>
      /** What a project IS (derived sources) + what its folder is doing. */
      projectIdentity: (path: string) => Promise<ProjectIdentity>
      /** Does this path still exist as a directory? See `path_exists` in lib.rs for why this
       *  is not `worktreeStatus` — that conflates "deleted" with "not a git repo". */
      pathExists?: (path: string) => Promise<boolean>
      /** `left`: refused because of this unsaved work, as the end of a sentence. */
      worktreeRemove: (path: string, sourceRoot: string) => Promise<{ ok: boolean; error?: string; left?: string }>
      worktreeDiff: (path: string, base?: string) => Promise<WorktreeDiff>
      /** Which of these commits (full ids, at most 1,000) are in the project's local main branch, `base`
       *  (`origin/…` only when there is no local one). One merged on GitHub and not pulled yet is not. One
       *  that is not in the answer is unknown: not in the repository, or git did not answer (`error`).
       *  Runs git, so the Work tab asks only while it is visible. */
      workMergedHeads?: (projectId: string, heads: string[]) => Promise<{ base?: string; merged: Record<string, boolean>; error?: string }>
      worktreeCommit: (path: string, message: string) => Promise<{ ok: boolean; sha?: string; error?: string }>
      /** Refused while a lane other than `ownTerminalId` runs in the worktree that has `branch`
       *  checked out. `ownTerminalId` is the lane being merged on purpose: main STOPS it, after every
       *  refusal has passed, then commits the worktree (`commitMessage`) and merges. A refusal leaves
       *  it running. */
      worktreeMerge: (worktreePath: string, sourceRoot: string, branch: string, baseBranch: string, ownTerminalId?: string, commitMessage?: string) => Promise<{ ok: boolean; message?: string }>
      worktreeDiscard: (worktreePath: string, sourceRoot: string, branch: string, ownTerminalId?: string) => Promise<{ ok: boolean; message?: string; error?: string }>
      agentsList: (projectPath?: string) => Promise<AgentDefinition[]>
      agentSave: (def: AgentDefinition, originalPath?: string) => Promise<{ ok: boolean; path?: string; error?: string }>
      agentDelete: (path: string) => Promise<{ ok: boolean; error?: string }>
      getUsageStats: (days?: number) => Promise<UsageStats>
      getUsageInsights: (days?: number) => Promise<UsageInsights>
      /** Durable, crash-safe session snapshot (~/.operator/sessions.json). */
      saveSessions: (sessions: unknown[]) => void
      loadSessions: () => Promise<unknown[]>
      /** Durable project store (~/.operator/projects.json), same crash-safe pattern. */
      saveProjects: (projects: unknown[]) => void
      loadProjects: () => Promise<unknown[]>
      /** GLOBAL per-role launch defaults (~/.operator/role-defaults.json) — an object keyed by
       *  role id, opaque to Rust exactly like projects.json. */
      saveRoleDefaults?: (defaults: unknown) => void
      loadRoleDefaults?: () => Promise<Record<string, unknown>>
      /** The app's team (lib/team). Absent on a shell that predates it. */
      saveTeam?: (team: unknown) => void
      loadTeam?: () => Promise<Record<string, unknown>>
      /** A project's CLAUDE.md and Claude Code memory folder: the list, then one file's text. */
      projectMemory?: (projectPath: string) => Promise<import('../shared/types').ProjectMemory>
      projectDocRead?: (projectPath: string, path: string) => Promise<string>
      projectDocWrite?: (projectPath: string, path: string, text: string) => Promise<void>
      /** Delete one memory file and its line in the index. */
      projectMemoryDelete?: (projectPath: string, path: string) => Promise<void>
      /** The instruction sources for one lane: Operator's launch note and every file Claude Code
       *  loads that can be read from disk. */
      laneInstructions?: (claudeSessionId: string | undefined, cwd: string) => Promise<import('../shared/types').LaneInstructions>
      /** Copy projects.json to ~/.operator/backups/ before a migration rewrites rosters.
       *  Rejects rather than silently continuing — no backup, no write. */
      backupProjects?: (stamp: string) => Promise<string>
      /** The plan's session/weekly limits, read from `claude -p "/usage"` by the backend and
       *  cached there (5-min TTL). `force` skips the cache for an explicit refresh. Never
       *  rejects: an unreadable answer comes back with empty fields and a `note`. */
      planLimits?: (force?: boolean) => Promise<PlanLimits>
      /** `~/.operator` — the durable store's root.
       *
       *  Exists because `DashboardView` needed it and reached for `@tauri-apps/api/path`
       *  directly, which is the ONE place a view bypassed this seam. That import throws under
       *  any shell that is not Tauri (there is no `invoke` to answer it), and it silently
       *  disabled the saved-session prune's backup — "no backup, no prune". A path the backend
       *  already knows belongs on the seam, not in a view. */
      operatorHome: () => Promise<string>
      /** The user's home folder, for showing paths under it as `~` (lib/format `tildePath`). Synchronous,
       *  so a path is right on its first render. Empty when the shell does not know it. */
      homeDir?: () => string
      /** Preview inspector window (Stage 3): open on the app URL with an injected inspector. */
      previewInspectOpen: (url: string, x: number, y: number, w: number, h: number) => Promise<void>
      previewInspectMove: (x: number, y: number, w: number, h: number) => void
      /** Capture, outline, size-cap and store a screenshot crop for a Preview note. Null when the
       *  source is not available or the capture failed; the note is still sent without it. */
      previewShotCapture?: (req: PreviewShotRequest) => Promise<PreviewShot | null>
      /** A stored note screenshot as a data URL ('' when there is none). */
      previewShotImage?: (project: string, id: string) => Promise<string>
      /** Delete a note's screenshot. */
      previewShotDelete?: (project: string, id: string) => Promise<void>
      /** THE PREVIEW SCREENSHOT (src/shared/preview-screenshot.ts), web preview: hide or show
       *  Operator's drawing inside the page, capture one tile of the window over the stage, then
       *  stitch the capture's tiles, save it to ~/Downloads and copy it. Electron only. */
      previewScreenshotHide?: (hidden: boolean) => Promise<void>
      previewScreenshotTile?: (req: import('../shared/types').PreviewScreenshotTileRequest) => Promise<boolean>
      previewScreenshotSave?: (id: string, project: string, page: { w: number; h: number }) => Promise<import('../shared/types').PreviewScreenshot | null>
      /** The same for an attached Electron app, captured whole over CDP at its own viewport. */
      previewCdpScreenshot?: (project: string) => Promise<import('../shared/types').PreviewScreenshot | null>
      previewInspectClose: () => void
      /** Hide or show the inspector without closing it, so the page inside keeps its state. Used
       *  while a side-panel drag needs the pixels it covers. Electron only. */
      previewInspectSetVisible?: (visible: boolean) => void
      /** What the inspector view does inside the page: zoom, inspector on/off, redlines, the grid,
       *  and Operator's resolved palette. Electron only. */
      previewInspectConfigure?: (config: import('../shared/types').PreviewOverlayConfig) => void
      /** Clear the redline anchor in the inspector view's page. Electron only. */
      previewInspectClearAnchor?: () => void
      /** Electron apps over CDP (Electron shell only). The windows of the app a lane runs, on the
       *  debugging port Operator reserved for it; `port` is null for a lane whose project is not an
       *  Electron app. */
      previewCdpTargets?: (terminalId: string) => Promise<{ port: number | null; targets: import('../shared/types').CdpTarget[] }>
      /** Attach Preview to one window: its screencast starts, and Inspect/Redlines/Grid act in it. */
      previewCdpAttach?: (terminalId: string, targetId: string) => Promise<{ ok: true } | { ok: false; error: string }>
      /** Reload the page of the attached window. Refused for any window other than the attached one. */
      previewCdpReload?: (terminalId: string, targetId: string) => Promise<{ ok: true } | { ok: false; error: string }>
      previewCdpDetach?: () => void
      /** Mouse, wheel and keys for the attached window, in its CSS px. */
      previewCdpInput?: (input: import('../shared/types').CdpInput) => void
      /** A note screenshot of the attached window (targets in its CSS px). */
      previewCdpShot?: (req: import('../shared/types').CdpShotRequest) => Promise<import('../shared/types').PreviewShot | null>
      onPreviewCdpFrame?: (callback: (frame: import('../shared/types').CdpFrame) => void) => () => void
      /** CSS controls on the attached app: a command for its page's edit engine (`__operatorEditCmd`). */
      previewCdpEditCommand?: (msg: Record<string, unknown>) => void
      /** CSS controls state from the attached app's page, as the JSON string the engine posts. */
      onPreviewCdpEdit?: (callback: (data: string) => void) => () => void
      /** The attached app went away (closed window, quit app, dropped connection). */
      onPreviewCdpDetached?: (callback: (reason: string) => void) => () => void
      /** Inspector picked an element — payload is a JSON string (selector/component/source/…). */
      onPreviewPick: (callback: (data: string) => void) => () => void
      /** A View-menu accelerator fired. Electron only. A menu accelerator reaches the app while
       *  the previewed page has focus; a window keydown listener does not. */
      onMenuCommand?: (callback: (command: 'toggle-grid' | 'toggle-redlines' | 'capture-lane-output') => void) => () => void
      /** Whether a redline anchor is set in the inspector view's page. Reported false when the view
       *  closes or navigates. Electron only. */
      onPreviewAnchor?: (callback: (anchored: boolean) => void) => () => void
      /** Auto-update against the public releases feed. */
      getVersion: () => Promise<string>
      checkUpdate: () => Promise<{ version: string } | null>
      installUpdate: () => Promise<void>
      /** The Claude Code version the `claude` link resolves to now, or null when it cannot be read. */
      claudeVersion?: () => Promise<string | null>
      /** Pushed when the installed Claude Code version changes (main re-reads it once a minute). */
      onClaudeVersion?: (callback: (version: string | null) => void) => () => void
      /** Each live lane's MCP servers as its files name them now, by terminal id; null when unknown
       *  (main re-stats the files once a minute, electron/src/main/mcp-config.ts). */
      mcpServersNow?: () => Promise<Record<string, McpPrint | null>>
      /** Pushed when any lane's MCP print changes. */
      onMcpServers?: (callback: (prints: Record<string, McpPrint | null>) => void) => () => void
      /** The app or its window was activated (Cmd-Tab, the Dock, a click on the window). Main has
       *  already focused the web contents; the renderer decides which element (lib/refocus). */
      onWindowActivated?: (callback: () => void) => () => void
      /** Lanes whose checkout was removed outside Operator (a `gh pr merge --delete-branch`, an
       *  `rm`), as a full list each time it changes. Not repaired; shown on the lane. */
      onCheckoutGone?: (callback: (list: GoneCheckout[]) => void) => () => void
      checkoutGoneList?: () => Promise<GoneCheckout[]>
      /** Pushed when the kernel's memory-pressure level changes (main polls `sysctl`). */
      onMemoryPressure?: (callback: (p: MemoryPressure) => void) => () => void
      /** The latest reading, or null before the first one (and on a platform without it). */
      memoryPressure?: () => Promise<MemoryPressure | null>
      /** What the app and each lane hold in memory, from one `ps` snapshot. */
      laneMemory?: () => Promise<import('../shared/types').MemorySnapshot>
      /** End processes a lane started. Main checks each pid against a fresh snapshot. */
      laneProcessesEnd?: (terminalId: string, pids: number[]) => Promise<{ ended: number }>
    }
  }
}
