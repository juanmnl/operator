import type { SubmoduleCommits } from './submodule-commits'

export type Severity = 'low' | 'medium' | 'high'

/** Claude Code's reasoning-effort ladder, ascending. Two things about it are load-bearing:
 *
 *  1. `normal` IS NOT ON IT and never was. Operator used to write it, and `settings.json`'s
 *     schema is `enum(["low","medium","high","xhigh"]).catch(undefined)` — an out-of-enum value
 *     is dropped SILENTLY, so every lane that said "normal" ran at the CLI default instead.
 *     `migrateEffort` in lib/effort maps the stored value to `medium`.
 *  2. `max` is valid for the `--effort` FLAG and the `/effort` command, but NOT for the
 *     settings.json enum — hence `SettingsEffortLevel` below and `settingsEffort()`'s clamp.
 *
 *  Verified against the installed CLI (2.1.257), not against the docs. */
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
/** The subset `settings.json` accepts. Anything else is discarded on read, without an error. */
export type SettingsEffortLevel = Exclude<EffortLevel, 'max'>

/** `asking`: the lane's latest turn has an `AskUserQuestion` call with no result yet, so it is
 *  blocked on the user answering a question. Cleared by the result, whatever the answer.
 *
 *  `approval`: Claude Code reports a permission, sandbox or worker prompt open in the lane
 *  (`waitingFor` in its session descriptor, electron/src/main/session-bus). Mid-turn, and NOTHING
 *  may be typed into it: the prompt takes the keys, and a Return selects its highlighted option,
 *  which is "Yes". Every typing gate treats it as busy (lib/submit-queue `blocked`). */
export type SessionPhase = 'idle' | 'running' | 'compacting' | 'waiting' | 'asking' | 'approval'
export type SessionStatus = 'active' | 'ended'

export interface RequestOption {
  label: string
  value: string
  color?: string
}

export interface HookEvent {
  hook_event_name: string
  session_id?: string
  cwd?: string
  tool_name?: string
  tool_input?: Record<string, unknown>
  tool_response?: Record<string, unknown>
  tool_use_id?: string
  message?: string
  title?: string
  reason?: string
  agent_id?: string
  agent_type?: string
  transcript_path?: string
  permission_mode?: string
  last_assistant_message?: string
  /** UserPromptSubmit hook: the prompt the user typed. Field name per Claude Code hook spec. */
  prompt?: string
  user_prompt?: string
  terminal_id?: string
}

export interface ActivityEntry {
  toolName: string
  target?: string
  timestamp: string
  status: 'approved' | 'denied' | 'pending' | 'auto'
  /**
   * What kind of timeline event this is:
   * - 'tool': an ordinary tool call (default)
   * - 'delegate': the lead agent dispatched a subagent (Agent/Task tool)
   * - 'subagent': a SubagentStart/SubagentStop lifecycle marker
   */
  kind?: 'tool' | 'delegate' | 'subagent'
  /** Secondary line, e.g. a delegation's description/prompt or subagent type. */
  detail?: string
}

export interface AgentSession {
  id: string
  agentId: string
  workingDirectory: string
  projectName: string
  /** Canonical project id (repo root) — groups sessions by project in the sidebar. */
  projectId?: string
  /** Orchestration role (lane) this session was launched against, if any. */
  roleId?: string
  /** The saved-session key (Operator-side, stable across restarts — unlike `id`, which is
   *  a per-run `local-<terminalId>` for untracked sessions). Keys the per-session accent
   *  override, so a colour picked on a lane-less agent survives a relaunch. */
  savedKey?: string
  /** Model alias this session was launched with (Operator-side; the transcript omits it).
   *  MERGED, not observed: the launch config wins here, so a lane launched on `opus` reads
   *  "opus" whatever it is actually answering with. See `runningModel` for the observation. */
  model?: string
  /** The model on the LATEST ASSISTANT MESSAGE, read off the transcript (`transcript.rs`'s
   *  own `model` field) — the only reading of what this lane is actually running. Absent
   *  until the first assistant turn, and kept BESIDE `model` rather than folded into it so a
   *  readout can tell "running" apart from "what we asked for" instead of guessing. */
  runningModel?: string
  /** Reasoning effort this session was launched with (Operator-side). */
  effortLevel?: EffortLevel
  /** Short summary derived from the first user prompt, shown as the default label. */
  summary?: string
  status: SessionStatus
  phase: SessionPhase
  /** Effort as the TRANSCRIPT reports it — the value actually running, which a mid-session
   *  `/effort` changes and the roster's launch pin does not know about. Distinct from
   *  `SavedSession.effortLevel`, which is the pin. */
  effort?: string
  /** The LATEST prompt size — `input + cache_read + cache_creation` of the most recent
   *  main-thread assistant record. NOT `usage`, which is cumulative over the session and so can
   *  never say how full the context is right now. Absent before the first assistant turn, which
   *  the footer draws as `—` rather than `0k`. */
  contextTokens?: number
  /** `compact_boundary` records seen on THIS session, right now. Distinct from
   *  `SessionUsage.compactions`, which is a windowed historical count from the usage module over
   *  a 1/7/30-day range — a different question, and not a substitute. */
  compactions?: number
  activity: ActivityEntry[]
  /** Assistant prose (answers + thinking) for the reading panel; recent tail. */
  messages?: NarrationEntry[]
  /** Prompts the lane's TUI took into its message QUEUE (mirrors `queue-operation: enqueue`
   *  in the transcript), recent tail. A prompt that arrives mid-turn is queued and then
   *  consumed inside that turn, so it NEVER shows up in `messages` — this is the only place
   *  delivery of such a message can be observed. Not a reading surface; see delivery-confirm. */
  queued?: NarrationEntry[]
  /** Latest TodoWrite plan snapshot (the rail's hover card reads it). */
  todos?: TodoItem[]
  activeSubagents: number
  /** Background Bash commands and background agents this CLI started and has not seen finish
   *  (`Command running in background`, `Async agent launched`, closed by its `<task-notification>`).
   *  Ending the CLI ends them, so a lane with any is never suspended (lib/idle-suspend). Only those
   *  started by the current process count: a resumed transcript still holds the old process's. */
  backgroundTasks?: number
  /** Timestamp of a main-thread usage-limit record (`isApiErrorMessage`, `error: "rate_limit"`) that
   *  no answer or prompt has followed yet. Claude Code 2.1.234+ waits at a claude.ai usage limit and
   *  continues by itself at the reset; ending the CLI cancels that wait (lib/idle-suspend). */
  usageLimitAt?: string
  lastToolName: string | null
  startedAt: string
  lastActivityAt: string
  /** The newest transcript record's timestamp, absent while the tailer has read none. Unlike
   *  `lastActivityAt`, which reads "now" in that case, it says whether anything was written: a
   *  `--resume` that found no conversation writes nothing (lib/idle-suspend `failedResume`). */
  lastRecordAt?: string
  terminalId?: string
  /** Operator-side: the lane's CLI was ended while idle to free memory, and it resumes on focus,
   *  typing or a message (lib/idle-suspend). Its `status` is `ended`. */
  suspended?: boolean
  permissionMode?: string
  /** While `phase` is `asking`: the first line of the open question, capped at 160 characters.
   *  Absent when no question is open or its input had no text. */
  question?: string
  /** While `phase` is `approval`: the name of the tool waiting to be approved, when every open
   *  tool call has that one name. Absent when unknown. */
  approvalTool?: string
  /** Claude Code reports a dialog open in the lane (`waitingFor: "dialog open"`): the phase is kept,
   *  but nothing may be typed into the lane, since the dialog takes the keys. Absent when none. */
  dialogOpen?: boolean
  /** No session descriptor 10 s after the spawn, on a CLI that writes one: Claude Code is most likely
   *  showing a startup dialog (workspace trust, a `.mcp.json` server, a settings error), which it
   *  draws before writing the descriptor. Nothing may be typed into it (main write-gate, review 2 N1).
   *  Absent when not. */
  startupScreen?: boolean
  /** The conversation the lane's CLI is in now, when it is not `id`: it ran `/clear`, `/resume`,
   *  `/branch` or a clear-context plan approval (main transcript `Track.follow`). What a suspend,
   *  wake or restart resumes (`--resume`); `id` stays the lane's key. Absent when the same. */
  resumeId?: string
  /** The lane's CLI opened (`/resume`) a conversation another live lane is in. Operator does not
   *  follow it there, and holds its writes to the lane until it leaves (review D1). Absent when not. */
  sharedConversation?: boolean
  /** Cumulative token usage parsed from the transcript (absent until the first turn). */
  usage?: TokenUsage
}

/** Cumulative session token usage — the per-lane effort/cost signal. */
export interface TokenUsage {
  input: number
  output: number
  cacheRead: number
}

/** An orchestration role within a project's roster — a reusable "lane" that pins a model and
 *  its settings (e.g. Operator=Fable, Research=Sonnet, Code=Opus). Launching a session
 *  against a role prefills its config; the session then carries the role's id. */
export interface Role {
  id: string
  name: string
  /** Model alias: 'fable' | 'opus' | 'sonnet' | 'haiku' (or a full model id).
   *
   *  OPTIONAL, and that is the point: absent means "inherit" — the global role default, then the
   *  built-in preset (see lib/model-config `resolveAgentConfig`). It was required, which made every
   *  seeded roster entry indistinguishable from a deliberate pin and left a global default with
   *  nothing to override. Never read it directly for a launch; go through the resolver. */
  model?: string
  /** Absent = inherit, exactly as with `model`. */
  effort?: EffortLevel
  permissionMode?: string
  /** Optional `.claude/agents` definition name to launch this lane as. */
  agentName?: string
  /** Optional lane accent (CSS colour) for sidebar/board badges. */
  accent?: string
  /** Launch this lane in an isolated git worktree — gives its tasks an attributable
   *  diff and a merge-back story (vs sharing the project root with other lanes). */
  useWorktree?: boolean
  /** The lane's standing charter, appended to its system prompt at launch (how this
   *  role works — scope, method, output shape). Defaults per role; editable. */
  prompt?: string
  /** Expose this lane to Claude Code's Remote Control, i.e. the Claude phone app.
   *
   *  Absent = inherit the preset, exactly as with `model` and `effort` — and the preset says ON
   *  for the coordinator and OFF for everyone else. Since Claude Code changed Remote Control the
   *  default is auto-on, so every open lane appeared on the phone; one project's coordinator is
   *  the thing worth reaching from there, and a fleet of six is not. */
  remoteControl?: boolean
}

/** A queued unit of work in a project's backlog. Optionally assigned to an agent lane (roleId);
 *  unassigned tasks sit in the backlog until assigned. Dispatched tasks leave the queue. */
export interface ProjectTask {
  id: string
  text: string
  /** Assigned agent lane, or undefined = unassigned backlog. */
  roleId?: string
  /** Lifecycle: queued (backlog) → running (handed to a lane) → done.
   *  `abandoned` is the fourth: its lane is gone and it was never seen to finish, so we know
   *  its run ended but NOT that the work completed. It exists because the alternative was
   *  lying — reconciliation used to write `done`, which every count and chip reads as
   *  "finished". Absent = queued. */
  status?: 'queued' | 'running' | 'done' | 'abandoned'
  /** Set when the lane called `task_status(id,'blocked')`; cleared by any later status. A stamp
   *  beside `status` rather than a fifth value: a blocked task is still the lane's running work,
   *  and every reader that closes or counts `running` tasks must keep seeing it as such. */
  blockedAt?: string
  /** `mcp-dispatch` = Operator created this task while routing an `mcp__operator__dispatch`
   *  call. Absent for backlog tasks, sentinel dispatches and everything stored before the field. */
  source?: 'mcp-dispatch'
  /** The role of the lane that dispatched this task, when a lane did. A coordinator here is who
   *  gets told when the task's lane sits on a question or ends without a report (lib/lane-alerts).
   *  Absent for tasks the user started and for everything stored before the field. */
  fromRoleId?: string
  /** The lane's terminal this task was dispatched to (for auto-complete + diff link).
   *  NOT a liveness key: it's a per-run counter (`t0`, `t1`, …) that COLLIDES across runs —
   *  three different sessions in the real store hold `t5` — so "is this terminal alive?" is
   *  unanswerable from it. Use `claudeSessionId` for that. */
  terminalId?: string
  /** The lane's Claude session id — a UUID, globally unique and stable across restarts, which
   *  is what makes it the liveness key `terminalId` can't be. Absent on tasks stamped before
   *  this field existed; those are adopted or abandoned once on hydrate (lib/task-lifecycle). */
  claudeSessionId?: string
  /** Where the lane ran (worktree path or project root) — the live-diff source. */
  cwd?: string
  /** Worktree lanes: source repo root + branch/base, so the diff (and merge) survive
   *  worktree removal — close deletes the dir but keeps the branch. */
  sourceCwd?: string
  worktreeBranch?: string
  worktreeBase?: string
  createdAt: string
  startedAt?: string
  doneAt?: string
  /** Set when a task was closed by STARTUP RECONCILIATION rather than by its lane finishing:
   *  it was running on a pty from a previous run, so it can never complete normally (see
   *  lib/task-lifecycle). Distinct from doneAt because it means "its run ended", NOT
   *  "verified complete" — the done row says so. */
  reconciledAt?: string
}

/** Launch-time config for a single Claude Code session (model/effort/permissions/etc.) —
 *  built from a Role when launching a roster lane, or from a project's saved defaults. */
export interface SessionConfig {
  effortLevel: EffortLevel
  permissionMode: 'default' | 'auto' | 'bypassPermissions'
  model: string
  allowedTools: string
  useWorktree: boolean
  /** Ask the agent to start the project's dev server on launch (so Preview works right away). */
  launchDevServer: boolean
  /** Number of parallel agents to fan the task out to (1 = a single session). */
  count: number
  /** Initial task submitted to every agent on launch (required when count > 1). */
  prompt: string
  /** Expose this lane to the Claude phone app. Resolved from the role through the same cascade
   *  as `model` and `useWorktree` — see `Role.remoteControl`. */
  remoteControl?: boolean
}

/** A project = a folder/repo (its canonical git root) that owns many sessions over time.
 *  The durable home for a repo's sessions, defaults and roster. */
/** Claude Code's four listing modes for a skill. Absent = on.
 *
 *  Its own words, from the CLI binary — kept verbatim because the UI copy must describe the
 *  EFFECT without misrepresenting the mechanism: `"name-only"` lists the skill without its
 *  description; `"user-invocable-only"` hides it from the model but keeps `/name`; `"off"`
 *  hides it from both. */
export type SkillMode = 'on' | 'name-only' | 'user-invocable-only' | 'off'

/** One environment row at one altitude.
 *
 *  Three shapes, and the third is the one a `Record<string, string>` cannot hold: `unset` is a
 *  TOMBSTONE that masks whatever the altitude below set. Deleting a row is the only way to
 *  unset a name — clearing its value gives you `""`, which is a different thing, and `[ -z ]`
 *  and `[ -v ]` disagree exactly there. */
export type EnvEntry =
  | { name: string; value: string }
  /** A secret NAME, resolved into the pty environment at spawn. Never a value: this record is
   *  written to `projects.json`, and a value here would be plaintext in a file we own. */
  | { name: string; secret: string }
  | { name: string; unset: true }

export interface SkillPolicy {
  /** Keyed by skill name. Absent = on.
   *
   *  GLOBAL AND PROJECT SKILLS ONLY. Verified against CLI 2.1.235: no key form —
   *  `tdd`, `mattpocock-skills:tdd`, nor `mattpocock-skills@claude-plugins-official:tdd` —
   *  has any effect on a plugin-contributed skill. `plugins` below is the only control for
   *  those. See `dev/results/session-settings-s0-s3.md`. */
  overrides?: Record<string, SkillMode>
  /** Mirrors Claude Code's own `enabledPlugins` key, so it can be written straight through.
   *  Keyed `<plugin>@<marketplace>`. This is the ONLY way to turn a plugin's skills off. */
  plugins?: Record<string, boolean>
}

/** One skill found on disk. Built by the backend's directory walk, not by asking the CLI. */
export interface SkillCatalogEntry {
  name: string
  description: string
  source: {
    kind: 'global' | 'project' | 'plugin'
    label: string
    path: string
    /** `<plugin>@<marketplace>` — present only for plugin skills. */
    plugin?: string
  }
}

/** How confidently a live port can be tied to the lane asking about it.
 *
 *  - `sniffed`  — the port came out of the lane's OWN pty output. Proof.
 *  - `reserved` — Operator's reservation for this lane, and a process the lane started claims it.
 *  - `foreign`  — answering, but not attributable to this lane. Never shown as its app.
 *
 *  See `electron/src/main/port-attribution.ts` for what the inference can and cannot establish
 *  without `lsof`. */
export type PortAttribution = 'sniffed' | 'reserved' | 'shared' | 'claimed' | 'orphan'

export interface SessionPort {
  port: number
  attributed: PortAttribution
  /** How many lanes hold this reservation, when it is shared across a cwd. */
  sharedWith?: number
  /** The lane that claims it, when another one does — so the UI can name it. */
  claimedBy?: string
}

/** One process on the Dev servers list. Every row is a kill button, so each field says what it
 *  is EVIDENCE of rather than what it is assumed to mean. */
export interface DevServerProc {
  pid: number
  /** The lane's RESERVATION (`OPERATOR_DEV_PORT`), not a port anything was observed holding —
   *  finding the true holder needs per-pid `lsof`, which fires a macOS TCC prompt. */
  reservedPort?: number
  terminalId?: string
  appPid?: number
  cwd?: string
  command: string
  ageSeconds?: number
  /** `dead-app` is the safest to kill, `live-lane` the one to think about. */
  owner: 'live-lane' | 'dead-app' | 'abandoned-lane' | 'untagged'
}

/** A live lane whose checkout was removed outside Operator: its `.git` file is missing, or the git
 *  admin entry it names is gone. See electron/src/main/checkout-health.ts. */
export interface GoneCheckout {
  terminalId: string
  cwd: string
  /** The branch last seen checked out there; absent when never seen healthy this run. */
  branch?: string
  why: string
  since: number
}

/** The kernel's memory-pressure grade (`kern.memorystatus_vm_pressure_level`): 1 normal, 2 warn,
 *  4 critical. See electron/src/main/memory-pressure.ts. */
export type MemoryPressureLevel = 1 | 2 | 4

export interface MemoryPressure {
  level: MemoryPressureLevel
  /** `kern.memorystatus_level`: the percent of memory the kernel counts as available. */
  freePercent?: number
  /** Epoch ms of the reading. */
  at: number
}

/** How a worktree directory was classified by the reaper. See
 *  `dev/results/worktree-lifecycle-audit.md` for what each one measured on disk. */
export type ReapClass =
  | 'live-claimed' | 'merged-clean' | 'merged-dirty' | 'unmerged'
  | 'unattributed' | 'debris' | 'dead-source-repo' | 'corrupt'

export interface ReapEntry {
  path: string
  cls: ReapClass
  sizeBytes: number
  branch?: string
  sourceRepo?: string
  /** In the automatic tier: merged, clean and with no unsaved work, or pure debris; attributable,
   *  not live-claimed, and accepted by the removal guard. */
  auto: boolean
  /** One sentence saying what will happen, or what is blocking. */
  reason: string
  /** Source repo for grouping: provenance, else the directory's own `.git` pointer. */
  repo?: string
  /** A lane is open in it. Never selectable. */
  live: boolean
  /** Uncommitted files; absent when git could not read the directory. */
  uncommitted?: number
  /** Every uncommitted file is provably not work: a byte-identical copy of a file in the source
   *  checkout or on the default branch, or a root node_modules symlink. Not counted as unsaved. */
  uncommittedIsNonWork?: boolean
  /** Its unsaved work was rescued to this directory (~/.operator/rescued/…) and is unchanged since,
   *  so it counts as preserved. */
  rescuedTo?: string
  /** Commits on HEAD that no other local branch and no remote contains; absent when unknown. */
  unsavedCommits?: number
  /** Submodules with commits that are on no remote; removing the directory deletes them. */
  submoduleCommits?: SubmoduleCommits[]
  unsavedKnown: boolean
  /** Removing it needs the second confirmation: unsaved work, git could not tell, or it is deleted
   *  without git. */
  needsUnsavedConfirm: boolean
  /** Git does not vouch for it as a worktree of an existing repo; removal deletes the directory. */
  removedWithoutGit: boolean
  /** Why the automatic rule WOULD remove it. Report only in stage 1. */
  wouldRemove?: string
  /** Merged by squash or rebase: not an ancestor of the default branch, but `git cherry` finds every
   *  commit's patch there. A label only; the class stays `unmerged`. */
  mergedByPatch?: boolean
  /** Its provenance was written by the boot backfill. */
  backfilled?: boolean
  /** Why no removal is possible, whatever is confirmed: another checkout is inside it. */
  blocked?: string
  /** Why it could not be checked for another checkout. A person can confirm the removal. */
  unchecked?: string
  /** Checkouts inside it that hold nothing of their own. A person can confirm that they go too. */
  checkouts?: string[]
  /** Checkouts in `node_modules` with uncommitted changes, which a person can confirm as well. */
  changedCheckouts?: string[]
}

export interface ReapPlan {
  entries: ReapEntry[]
  auto: ReapEntry[]
  asks: ReapEntry[]
  totalBytes: number
  autoBytes: number
  /** Sizes were not collected — render no size rather than "0 GB". */
  sizesOmitted: boolean
  /** Entries the automatic rule would remove. Nothing acts on this in stage 1. */
  wouldRemove: ReapEntry[]
  /** The last report-only check a trigger ran (boot, lane-exit, task-done). */
  lastCheck?: { trigger: string; at: number; entries: Array<{ path: string; reason: string }> }
  /** Files (not directories) in the worktree root — agent logs, `.DS_Store`. Listed, not removed. */
  strayFiles?: Array<{ path: string; sizeBytes: number; modifiedAt: number }>
}

/** Capture a screenshot crop for a Preview note (see electron/src/main/preview-shots.ts). */
export interface PreviewShotRequest {
  /** The main window, over the preview stage. Annotate and Inspect notes both capture from it: in
   *  Electron the page is always the stage's iframe. */
  source: 'window'
  /** Folder under `~/.operator/preview-shots`: the project id. */
  project: string
  /** The note's id; Inspect notes use `pick-<uuid>`. */
  id: string
  /** What to outline, in window CSS px. */
  targets: Array<{ x: number; y: number; w: number; h: number }>
  /** The preview stage's rect; the crop never leaves it. */
  clip?: { x: number; y: number; w: number; h: number }
  /** Hide the in-page inspector's hover outline before capturing (Inspect notes). */
  hideInspector?: boolean
  /** Outline colour. */
  outline?: { r: number; g: number; b: number }
  /** Space around the targets, in the same units. Default 24; a point pin asks for more. */
  margin?: number
}

/** An Electron app window Preview can attach to over Chrome DevTools Protocol (a `page` target). */
export interface CdpTarget {
  id: string
  title: string
  url: string
}

/** One screencast frame of an attached Electron app, as a JPEG. */
export interface CdpFrame {
  /** Base64 JPEG. */
  data: string
  /** The page's CSS viewport the frame shows. Input coordinates are in these px. */
  cssWidth: number
  cssHeight: number
}

/** Input forwarded to an attached Electron app, in its CSS px. `modifiers`: alt 1, ctrl 2, meta 4, shift 8. */
export type CdpInput =
  | { kind: 'mouse'; type: 'mousePressed' | 'mouseReleased' | 'mouseMoved'; x: number; y: number; button: 'none' | 'left' | 'middle' | 'right'; clickCount: number; modifiers: number }
  | { kind: 'wheel'; x: number; y: number; deltaX: number; deltaY: number; modifiers: number }
  | { kind: 'key'; type: 'keyDown' | 'keyUp'; key: string; code: string; text?: string; keyCode: number; modifiers: number }

/** A note screenshot of an attached Electron app: targets in the page's CSS px, captured over CDP. */
export interface CdpShotRequest {
  project: string
  id: string
  targets: Array<{ x: number; y: number; w: number; h: number }>
  outline?: { r: number; g: number; b: number }
  margin?: number
}

export interface PreviewShot {
  /** Absolute path of the stored PNG or JPEG. */
  path: string
  width: number
  height: number
  bytes: number
  /** A small data URL for the note card. */
  thumb: string
}

/** One tile of a Preview screenshot (src/shared/preview-screenshot.ts): the window rect to capture,
 *  in window CSS px, and where it lands on the page, in page CSS px. */
export interface PreviewScreenshotTileRequest {
  /** The capture this tile belongs to. A new id starts a new capture. */
  id: string
  rect: { x: number; y: number; w: number; h: number }
  at: { x: number; y: number; w: number; h: number }
}

/** A Preview screenshot, copied and saved. The copy and the file are independent: either can fail
 *  alone, and the renderer says which. */
export interface PreviewScreenshot {
  /** Absolute path of the PNG in ~/Downloads, or null when the write failed (`saveError`). */
  path: string | null
  /** Why the write failed, in words, when `path` is null. */
  saveError?: string
  /** The page's viewport, in CSS px: the size the preview was set to. */
  cssWidth: number
  cssHeight: number
  /** The image, in device pixels. */
  width: number
  height: number
  /** The image is on the clipboard too. */
  copied: boolean
}

/** One directory under `~/.operator/worktrees`, read WITHOUT git or `du`: the Home overview's first
 *  paint. Everything here comes from small JSON files and each folder's own `.git` pointer. */
export interface WorktreeQuickEntry {
  path: string
  /** Source repo: the provenance record, else the folder's `.git` pointer. Absent when neither names one. */
  repo?: string
  /** The source repo is on disk. True when no repo is known (nothing to be missing). */
  repoExists: boolean
  /** `sessions.json` has a lane with a terminal in this folder. */
  live: boolean
  /** The last measured size from `worktree-sizes.json`, not re-checked against mtime. Absent when never measured. */
  cachedBytes?: number
}

export interface ReapRunResult {
  removed: string[]
  failed: Array<{ path: string; error: string }>
  bytesFreed: number
  dryRun: boolean
  plan: ReapPlan
}

export interface SkillsCatalog {
  entries: SkillCatalogEntry[]
  /** Roots that could not be READ — so the UI can say so rather than render an empty group
   *  that claims there are no skills. */
  errors: Array<{ label: string; path: string; message: string }>
  /** Plugin ids `installed_plugins.json` still lists. */
  installedPlugins: string[]
}

/** A layout grid over the Preview (see `src/shared/layout-grid`). */
export interface GridSpec {
  /** `auto` resolves columns, gutter and margin from the page width; `4` / `8` / `12` wrote their
   *  values into the fields; `custom` is any field edit after that. */
  preset: 'auto' | '4' | '8' | '12' | 'custom'
  /** 1–24 */
  columns: number
  /** CSS px, 0–200 */
  gutter: number
  /** CSS px on each side, 0–400 */
  margin: number
  /** CSS px ≥ 240; null = none */
  maxWidth: number | null
  /** The grid's colour as `#rrggbb`. Absent = the theme's `--grid`, which is also what every spec
   *  saved before this field existed reads as. */
  color?: string
  /** Column fill strength in percent: 10 (absent), 20 or 30. A busy page needs more than 10. */
  fill?: GridFill
}

export type GridFill = 10 | 20 | 30

/** Operator's palette as the Preview's page overlay draws with it, resolved to colours (or a
 *  `color-mix()` of colours). The page is another document and cannot read Operator's CSS vars. */
export interface PreviewOverlayTokens {
  measure: string
  measureInk: string
  grid: string
  surface: string
  fg: string
  border: string
}

/** What the Preview's native inspect view does inside the page (`src/shared/preview-overlay.js`). */
export interface PreviewOverlayConfig {
  /** The stage's scale. The page itself is scaled by the renderer (a CSS transform on the iframe in
   *  Electron, device emulation of the native webview in Tauri); the scripts divide their own sizes
   *  by it so a 1px line stays 1px on screen. */
  scale: number
  /** The inspector's hover outline and click-to-compose. Off when only redlines and the grid are
   *  drawn. */
  inspect: boolean
  /** Draw redlines. False when they are off, or paused by Annotate. */
  redlines: boolean
  /** The unit of the redlines' numbers. Absent = px. */
  redlineUnit?: 'px' | 'rem'
  /** The grid to draw in the page, or null when it is hidden. */
  grid: GridSpec | null
  tokens: PreviewOverlayTokens
}

export interface Project {
  id: string
  /** Canonical repo root, or the folder path itself for a non-git folder. */
  path: string
  /** Folder basename; renamable (id/path stay fixed). */
  name: string
  createdAt: string
  /** Last time an agent RAN or was restored here — *not* last opened. Only the launch and
   *  restore sites bump it; browsing into a project leaves it alone. Read it as "when this
   *  project last did work", never as "when you last looked at it". */
  lastActiveAt: string
  defaults?: { model?: string; effortLevel?: EffortLevel; permissionMode?: string }
  /** Orchestration roster — the project's agent lanes (see Role). */
  roster?: Role[]
  /** Backlog of tasks to dispatch to agents (see ProjectTask). */
  tasks?: ProjectTask[]
  /** Recent orchestrator dispatches (who asked whom to do what) — capped tail, newest last. */
  dispatches?: DispatchRecord[]
  /** Free text about what this project IS — the thing the folder name can't tell you.
   *  Written by the user, edited from the gallery card's ⋯ menu, and shown there as a
   *  two-line snippet. Absent or empty = no description; the card just omits the row. */
  contextNotes?: string
  /** Environment variables set on every lane Operator launches in this project.
   *
   *  A LIST, never a Record: a map keyed by name cannot carry a tombstone, and `unset` is
   *  exactly the case a map has no way to express. Stored in `projects.json` on this Mac — not
   *  in the repo, and never in the repo's own `.claude/settings.json`, which has its own writer
   *  (`FolderPreferencesView`). One writer per file. */
  env?: EnvEntry[]
  /** Per-skill listing modes and plugin toggles for every lane in this project. */
  skills?: SkillPolicy
  /** The user's chosen position in the ProjectRail, and the ONLY thing that orders it.
   *
   *  A total order over every project, not just the ones currently on the rail: a drag restamps
   *  all of them, so a project that is off the rail today (nothing live in it) still holds a
   *  place for when it comes back.
   *
   *  `undefined` = never placed. Those sort AFTER everything placed, in store order — which is
   *  creation order, since every write path in DashboardView appends. That is the defined slot
   *  for a brand-new project and for one that appears because something just went live in it:
   *  the end of the rail, never the middle of an arrangement the user has learned.
   *
   *  No migration needed. An existing store has none of these, they all read as unplaced, and
   *  the rail renders in store order exactly as it did before the first drag. */
  railOrder?: number
  /** When the user shelved this project. Absent = ACTIVE; present = PREVIOUS.
   *  A decision, never a measurement. Cleared automatically the moment a session launches
   *  here (upsertProject) — a running agent must never hide in a collapsed section.
   *  Nothing writes it yet; see lib/project-shelf for how it's read. */
  archivedAt?: string
  /** The layout grid drawn over this project's Preview. Per PROJECT, because it describes the
   *  project's layout system and every lane should see the same one; whether it is SHOWN is per
   *  session (`SessionLayout.tools.grid`). Absent = Auto. Read through `coerceGridSpec`. */
  previewGrid?: GridSpec
  /** The unit of the Preview's redline numbers in this project, beside the grid: its layout system
   *  is in px or in rem. Absent = px. Whether redlines are SHOWN is per session. */
  previewRedlineUnit?: 'px' | 'rem'
  /** The Design view's board: this project's screens, grouped into flows. Per PROJECT, so every
   *  lane sees the same board. Read through `coerceDesignBoard` (lib/design-board). */
  design?: DesignBoard
  // The moodboard (removed 2026-12-07) kept its images on disk under
  // `~/.operator/projects/<id>/`, never in projects.json; those files are left in place.
  // Remaining deferred seam: chatThreadId.
}

/** An edit to a project: either a fixed patch, or one computed from the project as it is
 *  RIGHT NOW. Surfaces that derive their next state from a rendered snapshot (the roster
 *  board) must use the function form — otherwise two edits landing in the same tick both
 *  build on the same stale copy and the first is lost. */
/** One screen on the Design view: a route of the project's running app at a fixed viewport. */
export interface DesignFrame {
  id: string
  label: string
  /** Path and query under the board's origin, starting with `/`. */
  path: string
  width: number
  height: number
}
/** Screens in the order a person meets them; drawn left to right with an arrow between each pair. */
export interface DesignFlow { id: string; name: string; frames: DesignFrame[] }
export interface DesignBoard {
  /** Where the screens are served, e.g. `http://localhost:5173`. Absent = the lane's own dev server. */
  origin?: string
  flows: DesignFlow[]
}

export type ProjectPatch = Partial<Project> | ((current: Project) => Partial<Project>)

/** One routed `OPERATOR-DISPATCH` directive, kept as a project activity log. */
export interface DispatchRecord {
  /** The backend's dedupe id (stable across transcript re-reads). */
  id: string
  at: string
  /** The lane that emitted the directive (unknown for non-role sessions). */
  fromRoleId?: string
  /** Absent = a lane authored it (`fromRoleId` names which). Present = the HUMAN sent it from the
   *  project channel. Provenance has to be recorded here or it is lost: delivery types into a pty
   *  either way, so in the target's own transcript a channel message and the user typing directly
   *  are the same `user` turn. NOT modelled as `fromRoleId: 'user'` — a roster could legitimately
   *  hold a lane with that id, and every existing consumer reads `fromRoleId` as a roster id. */
  /** HISTORICAL ONLY as of the channel's deletion: its one writer was the channel composer's
   *  fan-out send, so no new record can carry it. Kept because the Board READ it (removed 2026-12-07), and
   *  a stored record that says a human sent this is the only provenance those rows have — the
   *  alternative is relabelling real history "unknown lane". */
  fromHuman?: true
  /** The resolved target lane; absent when the role didn't match (→ unassigned). */
  toRoleId?: string
  task: string
  /** The task this dispatch created, or will create when it is approved, retried or routed. Kept so
   *  that each of those delivers the same task, under the ref the lane may already have read. Absent
   *  on a reply, and on every record stored before the field. */
  taskId?: string
  /** The sender carried this dispatch itself, over the session bus, and `task` is only its first line:
   *  the whole text is on the task `taskId`. Operator typed nothing, so a typed message is never matched
   *  to this record by its text. Absent once a retry has Operator type it. */
  overBus?: true
  /** When the sender's own `SendMessage` was seen to succeed. Only on a record sent over the bus: until
   *  then Operator knows the address it gave out, and not that anything was sent (Review #6540 G5). */
  deliveredAt?: string
  /** Set when this record is the DELIVERY of a lane's `OPERATOR-REPLY` rather than a dispatch of
   *  its own: the reply's content-hash id. The reply itself already lives in chat.db; this record
   *  exists only to say what happened when we tried to hand it to the addressee, and the channel
   *  merges it into that reply's row instead of drawing a second one. It is also the delivery
   *  seen-set — a transcript re-read reproduces the same hash, so a reply is never delivered
   *  twice. */
  replyId?: string
  /** sent = typed into a live lane · launched = idle lane spawned with the task ·
   *  queued = task queued (lane idle, pre-auto-launch records or a failed launch) ·
   *  unassigned = unknown role ·
   *  pending-approval = a NON-coordinator lane asked for this and it has NOT been delivered;
   *    it waits for an explicit human approval and never expires into delivery ·
   *  rejected = a pending one was declined; terminal, and never delivered.
   *  The last three are agent→agent delivery brakes, and only ever appear with `replyId`:
   *  hop-limit = the chain hit its budget with no human in it · pair-brake = that ordered pair
   *  was sending too fast and is suspended · paused = the human's kill switch was on.
   *  All three mean NOTHING was typed anywhere, and none of them retries on its own.
   *  Historical records predate everything after `unassigned` and keep whatever they were.
   *  ONE reclassification exists, and only this one: `sent` → `undelivered`, written by the
   *  delivery loop when the bytes went out but no turn ever followed. `sent` used to mean "it
   *  already went" and was treated as final for that reason — which is exactly how a dispatch
   *  that never arrived kept reading as a success. */
  outcome:
    | 'sent' | 'launched' | 'queued' | 'unassigned' | 'pending-approval' | 'rejected'
    | 'hop-limit' | 'pair-brake' | 'paused'
    // Written LATE, by the delivery loop, over an earlier `sent`: the bytes went to the pty but
    // no turn ever appeared in the target's transcript, so the task is sitting in its composer.
    // The one outcome that is a MEASUREMENT rather than a decision — see lib/delivery-confirm.
    | 'undelivered'
    // The target lane had released its worktree (`worktree_done`) and was still mid-turn, so
    // nothing was sent and it was not ended. The dispatcher is told to retry once it is idle.
    | 'finishing'
    // A RETIRE IN PROGRESS: the task is queued for the role while the released lane is ended, and
    // this becomes `launched` once the fresh lane is up. Written first so a renderer respawn
    // mid-retire leaves a record that says what is true: the task is queued.
    | 'retiring'
    // The released lane could not be ended (its state could not be confirmed), so no fresh lane
    // was launched and the task is queued for that role (listed on its lane on Team, where `send`
    // delivers it to the lane still running).
    | 'not-retired'
    // Written over `sent` while the message waits in the lane's submit queue on text the person
    // typed and has not sent (lib/submit-queue, 2026-10-24); back to `sent` once it is written.
    // Nothing was typed into the lane yet. A `held` record whose message did not survive (the app
    // quit with it held) becomes `undelivered` at the next launch.
    | 'held'
    // Found unsent when its lane was resumed, written longer before the resume than main's limit
    // (transcript `UNSENT_MAX_AGE_MS`) or at an unknown time. Never sent and never retried: shown so
    // the person can send it again by hand if it still applies (review #4215 M1). Terminal.
    | 'stale'
    // Written over `undelivered` on a dispatch sent over the bus, once its lane dispatched the same
    // task again. The newer record says what came of it. Terminal.
    | 'resent'
  /** On a `stale` record only: the id the skipped directive or reply would have carried. Kept apart
   *  from `id` and `replyId` so that the same directive sent live later is its own record, and used
   *  only so the same skip is not logged twice (review #4218 R1). */
  skippedId?: string
  /** THE BRAKE'S OWN SENTENCE, when one stopped this. `evaluateDelivery`'s `block()` already
   *  writes these as prose to a human — "…so that pair is suspended for 5 minutes. Other lanes
   *  are unaffected." — and until now they were shown NOWHERE. Persisted rather than regenerated:
   *  the note names counts and durations that were true at block time, and recomputing it later
   *  would quietly change what it said. */
  note?: string
}

/** A lane's `OPERATOR-REPLY`, as the tailer emits it live. The return path's event shape —
 *  the mirror of a dispatch, except nothing is typed anywhere: by the time this arrives the
 *  reply is already persisted, project-scoped, in chat.db. */
export interface OperatorReply {
  /** Content hash over `sessionId|to|text` — stable across transcript re-reads, so the
   *  frontend's seen-set can drop a repeat after a relaunch. */
  id: string
  sessionId: string
  terminalId: string
  /** The project whose channel it was posted to; '' for an ad-hoc session. */
  projectId: string
  /** Addressee token: a lane id, or `project` for a broadcast. Resolved against the live
   *  roster on arrival — the parser stays liberal, exactly as it is for a dispatch. */
  to: string
  text: string
}

/** A directive or reply a resumed lane wrote and no run of Operator sent, too old to send now
 *  (main transcript `SkippedEvent`). It reaches the Comms log as a `stale` record and nothing else. */
export interface SkippedDirective {
  /** The id the dispatch or reply would have carried (`directiveId`). */
  id: string
  kind: 'dispatch' | 'reply'
  sessionId: string
  terminalId: string
  projectId: string
  /** The role or addressee as written. */
  to: string
  text: string
  writtenAt?: string
  /** How long before the resume it was written; absent when the record has no timestamp. */
  ageMs?: number
  /** The age past which it is not sent. */
  limitMs: number
}

/** One stored reply, as read back per project (chat.db). */
export interface ProjectReply {
  /** The row's key: the same content hash `OperatorReply.id` carries, so a delivery outcome
   *  recorded against a live reply still matches it after a reload. */
  id: string
  /** The SENDER's session — resolve to a lane via its terminal's roleId. */
  sessionId: string
  to: string
  text: string
  timestamp: string
}

/** What resolveProject() returns for a source cwd. */
export interface ProjectResolution {
  id: string
  path: string
  name: string
}

/** A session's restorable config, persisted across restarts (~/.operator/sessions.json +
 *  localStorage mirror). Lives here (not in a view) so the sidebar can import it too. */
export interface SavedSession {
  key: string
  cwd: string
  projectName: string
  /** Canonical project id (repo root). Optional — older saved files predate it. */
  projectId?: string
  /** Orchestration role (lane) this session was launched against, if any. */
  roleId?: string
  customName?: string
  model?: string
  effortLevel?: EffortLevel
  permissionMode?: string
  worktreeBranch?: string
  worktreeBase?: string
  sourceCwd?: string
  /** Latest Claude Code session id seen — enables "resume conversation". */
  claudeSessionId?: string
  /** The conversation to `--resume` when it is not `claudeSessionId` (AgentSession `resumeId`): the
   *  lane's CLI moved to it with `/clear` or `/resume`. `claudeSessionId` stays the row's key. */
  resumeInto?: string
  /** The Claude Code version the lane's current process was spawned on (see lib/cli-update). */
  claudeVersion?: string
  /** Live pty id from the CURRENT backend run; stale (ignored) after a full restart. */
  terminalId?: string
  /** SUSPENDED, not gone. Set when a task-scoped lane was closed automatically: its pty is dead
   *  and its worktree directory has been removed, but this record — `claudeSessionId`,
   *  `worktreeBranch`, `sourceCwd` — is what brings it back with `--resume` on the same branch.
   *  Cleared the moment the lane is live again (the persist effect rewrites the row from the tab).
   *  A lane the USER closes is still forgotten; only the automatic path suspends. */
  suspendedAt?: string
  /** WHY it closed, and the two are not the same claim. `reported-done` = it called
   *  `operator__task_status(id,'done')` and then went quiet for the grace window. `went-quiet` =
   *  it never reported at all and the long backstop took it, which is a bug signal, not a
   *  completion. Kept on the record so the difference survives a restart. */
  suspendedReason?: 'reported-done' | 'went-quiet'
  /** It called `worktree_done`, so main removes its worktree when it exits. The branch may be
   *  merged and deleted after that, so a missing folder here is not one to rebuild. */
  releasedAt?: string
  /** SUSPENDED WHILE IDLE (lib/idle-suspend): its CLI was ended to free memory, and its tab, worktree
   *  and branch were kept. Not `suspendedAt`, which is a lane closed after finishing, with its tab
   *  and worktree directory gone. A row with this set is restored as a suspended tab and resumed
   *  with `--resume` on focus, typing or a message; the worktree reaper counts it as a claim. */
  idleSuspendedAt?: string
  /** 1-based position in a fan-out launch, so a relaunched or resumed lane keeps the bus name it
   *  launched with (`laneBusName`) instead of taking index 1 from a sibling. */
  fanIndex?: number
  lastActiveAt: string
}

/** What only the renderer knows about lanes that need the user (electron main needs-you-watch.ts). */
export interface NeedsYouContext {
  /** The notifications setting. */
  enabled: boolean
  /** Custom lane names, by session id. */
  names: Record<string, string>
  /** Terminal ids of lanes whose composer may hold a message of Operator's that was never sent. */
  stranded: string[]
}

/** The previous app run, as main recorded it in `~/.operator/last-run.json`
 *  (electron/src/main/last-run.ts). Handed to the renderer at boot. */
export interface PreviousRunInfo {
  /** The run ended through teardown (quit, or an update install). False: it crashed, was
   *  force-quit, or the machine went down. */
  clean: boolean
  /** Lanes that were running when it ended, oldest first. A lane that ended on its own, was
   *  closed or retired, or called worktree_done is not here.
   *  Includes lanes that run carried from the run before it and had not handed to its renderer
   *  yet (it ended in its first seconds). */
  lanes: Array<{
    key: string; claudeSessionId?: string; projectId?: string; roleId?: string; startedAt: string
    /** The conversation to `--resume` when the lane's CLI had moved off `claudeSessionId`. */
    resumeInto?: string
    /** Offered on the card, never auto-resumed: a carried lane from a clean quit, or one whose
     *  auto-resume was already handed out. */
    offerOnly?: boolean
  }>
  /** Keys of lanes that called worktree_done in that run. Their worktree is not rebuilt. */
  released: string[]
  /** Keys of lanes that run had suspended while idle (no CLI running). Restored as suspended,
   *  never auto-resumed or offered with `lanes`. Absent in records written before it existed. */
  suspended?: string[]
  /** The last time that run wrote the file: within 10 minutes of when it ended (last-run.ts
   *  `HEARTBEAT_MS`). */
  endedAt: string
  /** Resume `lanes` now, without asking: the run did not end cleanly. True for the first renderer
   *  of this app run only, and never after a run that crashed soon after auto-resuming or one that
   *  ended more than 24 h ago. */
  autoResume: boolean
}

/** A tool call as a first-class transcript block. Mirrors `ToolBlock` in src-tauri/core.rs. */
export interface ToolBlock {
  name: string
  /** What it acted on (path, command, pattern) — same summarizer as the activity timeline. */
  target?: string
  /** Which agent made the call. Present on 100% of real tool_use blocks (30,699 sampled);
   *  this is what makes a subagent's work attributable without inventing a mechanism. */
  caller?: string
  /** Result text, CAPPED at parse time (2000 chars — see TOOL_RESULT_CAP in transcript.rs;
   *  the real p99 is 172KB and the max seen is 3.5MB). Empty until the result arrives. */
  output?: string
  /** Length of the ORIGINAL result, so the UI can say "the first 2,000 of 71,194". */
  outputChars?: number
  truncated?: boolean
  /** The tool_use id, so a late result finds its call. */
  id?: string
}

export interface NarrationEntry {
  /** `queued` appears only in `AgentSession.queued` — a prompt the TUI accepted but has not
   *  turned into a turn yet. It is never mixed into `messages`, so the reading surface's
   *  `kind === 'user' ? user : agent` split is unaffected. */
  kind: 'text' | 'thinking' | 'user' | 'tool' | 'queued'
  text: string
  timestamp: string
  /** Cache-file paths for images the user dropped into this turn. */
  images?: string[]
  /** Set only on `kind: 'tool'`. Absent on every entry written before this existed. */
  tool?: ToolBlock
  /** A `user` entry that is not a prompt to the model and starts no turn: `compaction`, the summary
   *  Claude Code writes back after compacting (`isCompactSummary`, about 55 minutes into an idle
   *  wait), or `echo`, a local command's record no answer follows (an unsent `!` command). Readers
   *  of "what ended the last turn" skip it (lib/needs-you `turnEndQuestion`). */
  aside?: 'compaction' | 'echo'
}

export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export interface ManagedTerminal {
  id: string
  pid: number
  cwd: string
  command: string
  sessionId?: string
  alive: boolean
  /** Dev-server port Operator reserved for this session (OPERATOR_DEV_PORT). */
  devPort?: number
  /** THE DURABLE IDENTITY, reported by the backend because it outlives a renderer respawn. The
   *  re-attach joins saved sessions to live ptys on `claudeSessionId`; `terminalId` is a per-run
   *  counter and a tab that fails that join is created unstamped — alive, and unroutable. */
  claudeSessionId?: string
  /** The project this pty was launched into, straight from the backend's own record. */
  projectId?: string
  /** The Claude Code version this pty was spawned on, recorded by the backend at spawn. */
  claudeVersion?: string | null
  /** The MCP servers this pty's configuration named at spawn (electron/src/main/mcp-config.ts). */
  mcpServers?: McpPrint | null
  /** Exited without Operator killing it (the agent quit, or it crashed). Absent while alive. */
  selfExit?: boolean
  /** When the backend spawned this pty, ISO. Outlives a renderer reload, unlike the renderer's own
   *  spawn stamps (lib/idle-suspend `spawnedAt`). */
  startedAt?: string
}

// MCP configuration a lane was spawned with (electron/src/main/mcp-config.ts, lib/mcp-update)

/** Where a server is defined. Plugin servers are keyed `plugin:<plugin>:<server>`, as `/mcp` names them. */
export type McpScope = 'user' | 'local' | 'project' | 'plugin'

/** `on`: Claude Code starts it. `pending`: a project `.mcp.json` server nobody approved or rejected,
 *  so startup asks. `off`: disabled, rejected, or denied by policy. */
export type McpServerState = 'on' | 'pending' | 'off'

export interface McpServerPrint {
  /** Keyed hash of the entry with `${VAR}` expanded in the lane's environment. Equal hashes mean the
   *  same definition; the value says nothing else and is only compared. */
  hash: string
  scope: McpScope
  state: McpServerState
}

/** Server name -> its print. Computed from files only, by one function, at spawn and later. */
export type McpPrint = Record<string, McpServerPrint>

// Folder Preferences types

export interface ClaudePermissionRules {
  allow?: string[]
  deny?: string[]
  ask?: string[]
}

export interface ClaudeHookEntry {
  matcher: string
  hooks: { type: string; command: string; timeout?: number }[]
}

export interface ClaudeSandboxConfig {
  enabled?: boolean
  network?: Record<string, unknown>
  excludedCommands?: string[]
  [key: string]: unknown
}

export interface ClaudeSettings {
  permissions?: ClaudePermissionRules
  hooks?: Record<string, ClaudeHookEntry[]>
  effortLevel?: SettingsEffortLevel
  sandbox?: ClaudeSandboxConfig
  enabledPlugins?: Record<string, boolean>
  deniedMcpServers?: string[]
  [key: string]: unknown
}

export type MdFileScope = 'global' | 'project' | 'project-nested'
export type SettingsFileScope = 'global' | 'global-local' | 'project' | 'project-local' | 'managed'

export interface ClaudeMdFile {
  path: string
  label: string
  scope: MdFileScope
  exists: boolean
  content: string
}

export interface SettingsFile {
  path: string
  label: string
  scope: SettingsFileScope
  readOnly: boolean
  exists: boolean
  settings: ClaudeSettings
}

export interface FolderPreferences {
  projectPath: string
  projectName: string
  settingsFiles: SettingsFile[]
  mdFiles: ClaudeMdFile[]
}

export interface McpServerInfo {
  name: string
  type: 'stdio' | 'http' | 'cloud'
  source: string // e.g. "~/.claude.json", "cloud"
}

export interface McpServersResult {
  servers: McpServerInfo[]
}

export type AgentScope = 'user' | 'project'

/**
 * A Claude Code subagent definition, backed by a Markdown file with YAML
 * frontmatter in `~/.claude/agents/` (user) or `<project>/.claude/agents/`
 * (project). Operator is a visual editor over these files — the headline being
 * per-agent model selection.
 */
export interface AgentDefinition {
  /** Unique identifier; also the invocation name. Derives the filename. */
  name: string
  description: string
  /** Model alias (`opus`/`sonnet`/`haiku`/`fable`/`opusplan`/`inherit`/`default`) or full ID. Omitted = inherit. */
  model?: string
  /** Allowed tool names. Empty/omitted = inherit all tools from the parent. */
  tools?: string[]
  /** Effort level: low | medium | high | xhigh | max. */
  effort?: string
  /** Max agentic turns before the subagent stops. */
  maxTurns?: number
  /** Display color hint (CC `/agents` UI). */
  color?: string
  /** The system prompt — everything below the frontmatter. */
  prompt: string
  scope: AgentScope
  /** Project root when scope === 'project'. */
  projectPath?: string
  /** Absolute path of the backing file. Empty string for an unsaved draft. */
  path: string
}

export interface RepoInfo {
  isRepo: boolean
  root?: string
  branch?: string
}

export interface WorktreeCreateResult {
  path: string
  branch: string
  baseBranch?: string
  /** node_modules cloned into the new worktree. `note` is the line for the lane when one was not. */
  dependencies?: { cloned: string[]; skipped: Array<{ rel: string; reason: string }>; ms: number; note?: string }
  /** Said to the person and to the lane, when `branch` is not the branch that was asked for: git's record
   *  of the lane's deleted folder still has commits of a submodule, so it was kept with the branch. */
  note?: string
}

export interface WorktreeStatus {
  branch?: string
  changes: number
  valid: boolean
  /** The repository inside it that was not read, and the reason, when that is why it is not valid. */
  why?: string
  /** Submodules with commits that are on no remote; null when git could not say. */
  submoduleCommits?: SubmoduleCommits[] | null
  /** Other checkouts in it, when that was asked. */
  inside?: Pick<ReapEntry, 'blocked' | 'unchecked' | 'checkouts' | 'changedCheckouts'>
}

export interface FileChange {
  path: string
  status: string
  added: number
  removed: number
  /** Where the change is, when the diff is against a base. A file can have both. */
  committed?: boolean
  uncommitted?: boolean
  /** A new folder listed as one entry, because its files do not fit in the list: how many it holds. */
  folderFiles?: number
}

export interface WorktreeDiff {
  branch?: string
  files: FileChange[]
  diff: string
  /** `worktreeDiff` was given a base git could not resolve, so the diff is against HEAD: only the
   *  uncommitted changes. */
  baseMissing?: boolean
  /** The folder is not in a git repository. */
  noRepo?: boolean
  /** The diff could not be read, and why; `files` is then empty. */
  error?: string
  /** Changed files left out of `files` and `diff`, because there are too many to show. */
  moreFiles?: number
  /** The folder whose changes these are: the top one of the checkout, or the lane's own when the
   *  checkout is the user's home folder. */
  root?: string
  /** New files are not in `files`: git's `status.showUntrackedFiles` hides them, or the folder is the
   *  user's home folder, which is not searched for them. */
  newHidden?: 'setting' | 'home'
  /** Files whose committed change was taken back without committing that: they are the same as in
   *  the base, so not in `files`, and still have something to commit. */
  changedBack?: number
}

// Usage & cost (parsed from ~/.claude transcripts)

export interface ModelUsage {
  model: string
  inputTokens: number
  outputTokens: number
  cacheWriteTokens: number
  cacheReadTokens: number
  cost: number
  messages: number
  /** False when the app has no price for this id, so `cost` is an estimate at Opus 5.6 rates. */
  priceKnown: boolean
}

export interface ProjectUsage {
  slug: string
  name: string
  cost: number
  tokens: number
  messages: number
}

export interface DayUsage {
  date: string
  cost: number
  tokens: number
}

export interface UsageStats {
  totalCost: number
  totalTokens: number
  /** Summed API call duration (ms) and wall-clock span (ms) over the window. */
  apiMs: number
  wallMs: number
  byModel: ModelUsage[]
  byProject: ProjectUsage[]
  byDay: DayUsage[]
  /** ISO start of the window, if filtered. */
  since?: string
  generatedAt: string
}

// ── Tuning ───────────────────────────────────────────────────────────────────────────────────
//
// What the Tuning page reads. Design: `dev/results/usage-view-design.md`.
//
// The rule the shapes obey: every field is next to a change it argues for, or it admits it has no
// knob. The two knobs the app actually owns are a role's model and effort (RosterPanel) and its
// charter (`Role.prompt`) — so the page reports per LANE, and a number that cannot reach one of
// those is either omitted or explicitly labelled as having no control behind it.
//
// TOKENS ARE THE HEADLINE. `cost` rides along once per row for a sanity check and is rendered
// muted; nothing ranks or decides on it.

/** One transcript session's usage, keyed by the Claude session uuid — which is exactly
 *  `SavedSession.claudeSessionId`, so the lane join is a lookup and not new capture. */
export interface SessionUsage {
  /** Claude session uuid (the transcript filename stem). */
  session: string
  /** The `~/.claude/projects` directory name — a path slug, the fallback join when the uuid has
   *  rolled on a resumed lane. */
  slug: string
  /** Latest model seen on this session's records. */
  model: string
  /** Effort as the TRANSCRIPT reports it, per record — the real running value, including a
   *  mid-session `/effort`. Distinct from the roster's launch pin, and the reason the two can be
   *  shown disagreeing rather than the page quietly trusting the pin. */
  effort?: string
  tokens: number
  cost: number
  /** Assistant records counted (deduped by message id, like every other total here). The lane's
   *  own turns only; subagent turns are not counted here. */
  turns: number
  /** The part of `tokens` and `cost` spent by this session's subagents (sidechain records, read
   *  from `<session>/subagents/`). Included in `tokens` and `cost`; kept out of `turns`, the
   *  context stats, `model` and `effort`, which describe the lane's own turns. */
  subagentTokens: number
  subagentCost: number
  /** Turns whose context exceeded 150k. */
  highContextTurns: number
  /** Median per-turn context. A median and not a mean: one 900k turn should not describe a lane. */
  medianContext: number
  /** `compact_boundary` records in the window. */
  compactions: number
  /** Context rebuilt after those boundaries — the sum of `postTokens`, i.e. what the model has to
   *  read again. Its sibling `droppedTokens` is what was thrown away. */
  reReadTokens: number
  droppedTokens: number
  firstTsMs: number
  lastTsMs: number
}

/** Tokens for one (session, model, effort) triple — the grouping the page's lane table needs to
 *  show a lane that changed effort mid-window as two rows rather than one averaged lie. */
export interface EffortUsage {
  session: string
  model: string
  effort: string
  tokens: number
  cost: number
  turns: number
}

/** Tool-output distribution for one session, from `chat.db`'s persisted `tool` blocks.
 *
 *  p50 AND p90, never a mean: the distribution is the finding. A lane at p50 2.1k and p90 96k is
 *  not "a bit chatty" — it is one turn in ten swallowing half a context window, and a mean of 12k
 *  would have described neither turn. */
export interface ToolOutputStats {
  session: string
  p50: number
  p90: number
  /** Total characters of tool output recorded for the session. */
  totalChars: number
  calls: number
  /** The tool responsible for the most characters, and how many. */
  topTool?: string
  topToolChars: number
}

/** Everything the Tuning page reads, in one call. One IPC rather than four, because the page
 *  renders as a whole and four round trips would let it paint four inconsistent windows. */
export interface TuningData {
  /** Days in the window: 1, 7 or 30. */
  days: number
  totalTokens: number
  totalCost: number
  bySession: SessionUsage[]
  byEffort: EffortUsage[]
  byProject: ProjectUsage[]
  byModel: ModelUsage[]
  toolOutput: ToolOutputStats[]
  /** Transcript files, and folders of them, that could not be read. Their usage is in no total here. */
  unreadable: number
  generatedAt: string
}

export interface SkillUsage {
  name: string
  pct: number
}

/**
 * "What's contributing to your limits usage?" — approximate, derived from local
 * transcripts. (The session/week rate-limit % bars come from Anthropic's
 * servers and aren't reproducible locally.)
 */
export interface UsageInsights {
  totalTokens: number
  highContextPct: number
  subagentPct: number
  longSessionPct: number
  skills: SkillUsage[]
  since?: string
  generatedAt: string
}

export const IPC = {
  GET_SESSIONS: 'operator:get-sessions',
  SESSION_UPDATE: 'operator:session-update',
  QUEUE_UPDATE: 'operator:queue-update',
  TERMINAL_SPAWN: 'terminal:spawn',
  TERMINAL_WRITE: 'terminal:write',
  TERMINAL_RESIZE: 'terminal:resize',
  TERMINAL_KILL: 'terminal:kill',
  TERMINAL_DATA: 'terminal:data',
  TERMINAL_EXIT: 'terminal:exit',
  TERMINAL_LIST: 'terminal:list',
  SHOW_MAIN_WINDOW: 'operator:show-main-window',
  SET_ACTIVE_SESSION: 'operator:set-active-session',
  FOCUS_SESSION: 'operator:focus-session',
  FOLDER_PREFS_LOAD: 'folder-prefs:load',
  FOLDER_PREFS_LOAD_GLOBAL: 'folder-prefs:load-global',
  FOLDER_PREFS_SAVE_SETTINGS: 'folder-prefs:save-settings',
  FOLDER_PREFS_SAVE_MD: 'folder-prefs:save-md',
  FOLDER_PREFS_CREATE_FILE: 'folder-prefs:create-file',
  GET_MCP_SERVERS: 'operator:get-mcp-servers',
  PICK_FOLDER: 'operator:pick-folder',
  GET_USAGE_STATS: 'operator:get-usage-stats',
  REPO_INSPECT: 'git:inspect-repo',
  WORKTREE_CREATE: 'worktree:create',
  WORKTREE_STATUS: 'worktree:status',
  WORKTREE_REMOVE: 'worktree:remove',
  WORKTREE_DIFF: 'worktree:diff',
  WORKTREE_COMMIT: 'worktree:commit',
  WORKTREE_MERGE: 'worktree:merge',
  WORKTREE_DISCARD: 'worktree:discard',
  AGENTS_LIST: 'agents:list',
  AGENT_SAVE: 'agents:save',
  AGENT_DELETE: 'agents:delete',
  PREFS_UPDATE: 'operator:prefs-update',
} as const

/** What a project says about itself + what its folder says right now. Raw sources; the choosing
 *  happens in `lib/project-description` (pure, tested). See the Rust `project_identity`. */
export interface ProjectIdentity {
  branch?: string
  dirty: number
  lastCommit?: string
  lastCommitAt?: string
  hubNote?: string
  readme?: string
  claudeMd?: string
  packageJson?: string
  /** The folder is gone — two of the real projects point at directories that no longer exist. */
  missing: boolean
}

// --- the artifact plane (phase 1: lane → Operator) ---------------------------------------
//
// A lane reaches Operator through its own MCP server (`src-tauri/src/mcp.rs`) rather than by
// writing a file into a worktree nobody else can read. These are the shapes Operator reads back.

export interface ArtifactReport {
  id: number
  at: string
  /** The lane that called, from OPERATOR_TERMINAL_ID. Never absent — an unattributable call is
   *  refused at the server rather than stored. */
  terminalId: string
  projectId?: string | null
  roleId?: string | null
  taskId?: string | null
  summary: string
  /** JSON `[{name, content}]` — CONTENT, never a path into the caller's checkout. */
  artifacts: string
  /** Which role this report is FOR. Absent means the coordinator, which is what every row
   *  written before this column existed meant implicitly. */
  toRole?: string | null
  /** When the recipient was actually SHOWN this. A row without it has been written and stored
   *  and reached nobody — which, before there was any consumer, described every row. */
  deliveredAt?: string | null
  /** When someone OPENED it. The only signal in the system that a report was read. */
  ackedAt?: string | null
  /** The branch and commit of the lane's own folder when it reported, read by Operator. No branch when
   *  HEAD was detached; neither outside a repository, or on a report filed before 2026-12-31. A lane that
   *  worked in another folder than its own is stamped with its own. */
  branch?: string | null
  head?: string | null
  /** The result of a review, when the lane gave one. */
  verdict?: 'pass' | 'changes' | null
}

/** A report without its text, for the Work tab (lib/work-graph). `headline` is the first line of
 *  the summary that has text, cut at 200 characters. No artifact text. `branch`, `head` (the
 *  full commit id) and `verdict` are present when recorded (reports since 2026-12-31). `merged`
 *  is not stored: the Work tab fills it from `workMergedHeads`. */
export interface ReportHeadline {
  id: number
  at: string
  roleId?: string | null
  taskId?: string | null
  headline: string
  branch?: string | null
  head?: string | null
  verdict?: 'pass' | 'changes' | null
  merged?: boolean | null
}

export interface ArtifactStatusEvent {
  id: number
  at: string
  terminalId: string
  projectId?: string | null
  taskId: string
  status: string
  /** The role of the lane that sent it; absent when an MCP server of an older build stored it. */
  roleId?: string
}

/** A message the renderer's submit queue owes a lane and has not written yet, as main keeps it
 *  (electron/src/main/lane-holds.ts, review F1 2026-10-24). A renderer crash or reload loses the
 *  queue; the next renderer takes these and delivers them again, or reports them. */
export interface OwedSubmission {
  /** Unique per submission, across reloads. */
  key: string
  terminalId: string
  /** The exact text the queue was asked to submit. */
  text: string
  /** When it was enqueued, ms since the epoch. */
  at: number
  /** The lane it was for, so it can still be reported once that terminal is gone. */
  projectId?: string
  roleId?: string
  /** The lane's key, so a lane suspended across the reload (a new placeholder tab, no terminal) can
   *  still be woken with it (review S6, 2026-10-25). */
  laneKey?: string
  /** Image paths pasted with the text (`SubmitOptions.images`, review S4). */
  images?: string[]
  /** Set on an announce-pass line: the reports it announces. It goes only into an idle lane that did
   *  not hold it, and the reports are marked delivered once it is written (review S3). */
  reports?: number[]
  /** The person's draft held it, so its dispatch record reads `held` (review S5). */
  held?: boolean
}

/** Why main's write gate refused one of Operator's writes (electron/src/main/write-gate.ts
 *  `gateVerdict`): the lane shows a prompt (`waiting`) or closed one a moment ago (`settling`); its
 *  descriptor has a status Operator does not know; it was seen and cannot be found now
 *  (`no-descriptor`); it has not been written yet (`not-started`); the folder could not be read; its
 *  CLI is in a conversation another lane follows (`shared-conversation`, review D1). */
export type GateRefusal = 'waiting' | 'settling' | 'unknown-status' | 'no-descriptor' | 'not-started' | 'read-failed' | 'shared-conversation'

/** What main did with one of Operator's writes to a lane (`terminalSubmitWrite`,
 *  electron/src/main/write-gate.ts): `written` to the pty; `{ held }`, nothing written, and why
 *  (review F1); `gone`, the pty has ended. A bare `held` is the same refusal with no reason given. */
export type SubmitWriteResult = 'written' | 'held' | { held: GateRefusal } | 'gone'

/** What the renderer tells main about a lane's composer and its owed messages. */
export type LaneHoldOp =
  | { kind: 'draft'; terminalId: string; on: boolean }
  | { kind: 'owe'; entry: OwedSubmission }
  | { kind: 'settle'; key: string }
  | { kind: 'held'; key: string; on: boolean }

/** One instruction source for a lane (electron `lane-instructions.ts`). */
export interface InstructionFile {
  source: 'operator' | 'claude'
  label: string
  path: string
  bytes: number
  /** Loaded into the lane's context in full, as opposed to settings Claude Code reads. */
  inContext: boolean
}
export interface LaneInstructions {
  /** The text Operator appended to the system prompt; null when no copy was kept. */
  note: string | null
  files: InstructionFile[]
  folders: Array<{ label: string; path: string; entries: string[] }>
  plugins: string[]
}

/** One file of a project's standing instructions (electron `project-memory.ts`). */
export interface ProjectDoc {
  /** The project's CLAUDE.md, the memory index loaded into every session, or one memory file. */
  kind: 'instructions' | 'index' | 'memory'
  name: string
  path: string
  bytes: number
  modified: string
  description?: string
  /** A memory file's type: user, feedback, project or reference. */
  type?: string
}
export interface ProjectMemory {
  instructionsPath: string
  memoryDir: string
  memoryDirExists: boolean
  docs: ProjectDoc[]
}

/** A process a lane started under its CLI (a dev server, a test runner). */
export interface LaneProcess { pid: number; mb: number; elapsedSec: number; command: string }
/** What one lane's processes hold. `cliMb` is the pty shell and the Claude CLI, `serverMb` is
 *  Operator's MCP server for the lane, `processes` is everything else under it, largest first. */
export interface LaneMemory {
  terminalId: string
  cliMb: number
  serverMb: number
  processesMb: number
  processes: LaneProcess[]
  totalMb: number
}
/** One reading of the app's and every lane's memory (electron/src/main/lane-memory.ts). */
export interface MemorySnapshot {
  at: string
  app: { mainMb: number; rendererMb: number; helpersMb: number }
  lanes: LaneMemory[]
}

/** One xterm buffer as a capture writes it. `text` has one line per row, each after a two-column mark
 *  that says whether the row continues the one above (src/renderer/lib/lane-capture.ts). */
export interface LaneCaptureBuffer { length: number; ybase: number; ydisp: number; text: string }
/** What a lane's pane holds at the moment of a capture. */
export interface LaneCapturePane {
  /** ISO time the buffers were read. Main may have output newer than this. */
  readAt: string
  /** Output xterm had received and not parsed when the buffers were read (UTF-16 units), so its rows are in
   *  neither buffer. Null when xterm does not say. */
  unparsedChars: number | null
  cols: number
  rows: number
  /** The `scrollback` setting, in lines. */
  scrollback: number | null
  bufferType: 'normal' | 'alternate'
  /** The view was at the bottom, so new output moved it. */
  atBottom: boolean
  /** What the app asked for: with any mode but `none`, clicks go to the app. */
  mouseTracking: 'none' | 'x10' | 'vt200' | 'drag' | 'any'
  /** The pane's box in CSS px, or null when it is not in the page. */
  sizePx: { width: number; height: number } | null
  /** The pane was on screen. A hidden pane keeps less scrollback and holds its new output back. */
  active: boolean
  /** Output that arrived while the pane was hidden and is not in the buffer yet. */
  heldOutput: string
  buffers: { normal: LaneCaptureBuffer; alternate: LaneCaptureBuffer }
}
/** `pane` is null for a lane whose pane is not mounted. */
export interface LaneCaptureRequest { terminalId: string; lane: string; pane: LaneCapturePane | null }
/** `rawOutputGone`: main no longer had the lane's bytes, so only what the pane holds was written. */
export interface LaneCaptureResult { dir: string; rawOutputGone: boolean }
