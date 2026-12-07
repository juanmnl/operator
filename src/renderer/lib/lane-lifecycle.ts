import { COORDINATOR_ROLE_IDS } from './dispatch'

// TASK-SCOPED LANES: when a lane may be closed, and what "closed" is allowed to mean.
//
// THE INVARIANT THIS FILE SERVES: close means DETACH, never forget. Nothing here decides to
// delete anything — it decides which lanes stop holding a pty. The saved session (its
// `claudeSessionId`, its branch, its worktree provenance) survives every outcome below, which is
// what makes the lane resumable with `--resume` and its transcript still readable.
//
// WHY THIS IS POSSIBLE NOW. `fix-session-task-lifecycle-RESULT.md` concluded, about the ~200
// tasks stuck in `running`: "Completion only fires when a lane DIES… there is no per-turn
// completion signal." That is exactly why auto-close was never viable — the only "done" signal
// was the thing you were trying to trigger. `operator__task_status(id, 'done')` (v0.14.0) IS that
// signal, so this file needs no heuristic for "finished" and deliberately has none.
//
// THE ONE THING IT MUST NOT DO is treat SILENCE as success. A lane that reported done and a lane
// that went quiet are different facts and they get different outcomes: the first closes on the
// short path with its work marked `done`; the second closes only on a much longer backstop, and
// its work is marked `abandoned` (the status that already means "its run ended, but we never saw
// it finish"). See `LaneCloseReason`.

/** Why a lane was closed. Not cosmetic — the caller marks the lane's running tasks differently
 *  per reason, and the toast says which happened. */
export type LaneCloseReason = 'reported-done' | 'went-quiet'

/** What the policy needs to know about one live lane. Assembled by the caller from the terminal
 *  tab, its tracked session, and the project's tasks. */
export interface LaneSnapshot {
  terminalId: string
  roleId?: string
  projectId?: string
  /** The tracked session's phase: `running` | `compacting` | `waiting` | `idle`. Undefined when
   *  the transcript observer has not seen this lane yet — unknown is never closable. */
  phase?: string
  /** The pty already exited; its own exit path owns it. */
  ended?: boolean
  /** SUSPENDED WHILE IDLE (lib/idle-suspend): its CLI was ended to free memory and its tab kept.
   *  It has no pty and no phase, but it is still a lane, and it closes on the went-quiet backstop
   *  like a live one, so the suspension never pins its tab, row and worktree claim forever.
   *  `lastActivityAt` is its transcript's last record, from the saved row. */
  suspended?: boolean
  /** Last transcript activity, ISO. The clock the grace window runs on. */
  lastActivityAt?: string
  /** When this lane's most recent completion signal landed, ISO — a `task_status(id,'done')`
   *  OR an `operator__report`. Undefined = it has never reported, which is the whole point of
   *  the distinction. See `doneStampsFrom`. */
  reportedDoneAt?: string
  /** Queued or running tasks still assigned to this lane. Any open work cancels the close —
   *  the lane is not finished, whatever it reported a moment ago. */
  openWork: number
  /** A message to it in the submit queue not written yet (held on a draft included) or still
   *  waiting for its turn (lib/submit-queue `owesSubmission`), or waiting for it to be ready
   *  (`whenLaneReady`). A reply or an announcement has no task, so `openWork` does not see it. */
  owed?: boolean
  /** Text typed into its composer and not sent (lib/lane-keystrokes). Closing the pty loses it. */
  unsentInput?: boolean
  /** Dispatches and replies to it that are queued or held (lib/idle-suspend `heldDeliveriesFor`). */
  heldDeliveries?: number
  /** The lane the user is looking at right now. Never yanked out from under them. */
  focused?: boolean
  /** It called `worktree_done`. Idle suspension never takes a released lane (lib/idle-suspend), so
   *  this file closes it while it is live and between turns. See `laneCloseDecision`. */
  released?: boolean
  /** Background commands and agents, and subagents, still running in its CLI. Ending the CLI ends
   *  them. Read only for a released lane, the one kind closed while live and between turns. */
  backgroundTasks?: number
  activeSubagents?: number
  /** Claude Code reports a dialog open in it (`AgentSession.dialogOpen`). Ending it would close the
   *  dialog under the person. */
  dialogOpen?: boolean
}

export interface LaneClosePolicy {
  /** Grace window after a completion report. `0` disables auto-close ENTIRELY (backstop too). */
  keepWarmMs: number
  /** The went-quiet backstop: silence this long with no report at all. */
  quietMs: number
}

export type LaneCloseDecision =
  | { close: false; why: string }
  | { close: true; reason: LaneCloseReason; why: string }

/** `approval` is a permission prompt open mid-turn: closing it kills the turn and the prompt. */
const BUSY = new Set(['running', 'compacting', 'approval'])

/** Milliseconds since `iso`, or `undefined` if there is no usable timestamp. */
function ageOf(iso: string | undefined, nowMs: number): number | undefined {
  if (!iso) return undefined
  const t = Date.parse(iso)
  return Number.isNaN(t) ? undefined : nowMs - t
}

/** Should this lane close right now, and on which of the two very different grounds?
 *
 *  The guards are ordered from "not ours to close" to "not finished" to "finished but warm", and
 *  each returns its own reason so the caller can say why nothing happened.
 *
 *  `waiting` IS THE ONE THAT WILL BITE, and it has its own guard for that reason: a lane sitting
 *  on a permission prompt is indistinguishable from a lane with nothing to do, and closing it
 *  kills a turn mid-flight. Operator's status vocabulary already separates `waiting` (your turn)
 *  from `idle`, so this respects it rather than collapsing the two.
 *
 *  THE GRACE WINDOW RUNS FROM THE LATER of the report and the last activity. A lane usually keeps
 *  talking for a few seconds after calling `task_status` — closing from the report alone would
 *  cut the tail of the very turn that reported. */
export function laneCloseDecision(lane: LaneSnapshot, nowMs: number, policy: LaneClosePolicy): LaneCloseDecision {
  if (policy.keepWarmMs <= 0) return { close: false, why: 'auto-close is off' }
  if (lane.ended && !lane.suspended) return { close: false, why: 'the pty already exited' }
  if (lane.roleId && COORDINATOR_ROLE_IDS.includes(lane.roleId.toLowerCase())) {
    // Out of scope by design: the coordinator runs in the repo and is long-lived. It is the lane
    // that commissions task-scoped work, not one of them.
    return { close: false, why: 'the coordinator is not task-scoped' }
  }
  if (lane.focused) return { close: false, why: 'you are looking at it' }
  if (lane.openWork > 0) return { close: false, why: `${lane.openWork} task(s) still open` }
  // A report says the lane's task is finished, not that nothing more is on its way to it. Closing
  // over these loses the message or the person's text, so they hold a suspended lane too.
  if (lane.owed) return { close: false, why: 'a message to it has not become a turn yet' }
  if (lane.unsentInput) return { close: false, why: 'it has unsent text in its input' }
  if ((lane.heldDeliveries ?? 0) > 0) return { close: false, why: 'a dispatch or reply to it is queued or held' }
  if (lane.suspended) return suspendedCloseDecision(lane, nowMs, policy)
  if (!lane.phase) return { close: false, why: 'no tracked session yet' }
  if (BUSY.has(lane.phase)) return { close: false, why: `still ${lane.phase}` }
  if (lane.phase === 'asking') return { close: false, why: 'asking you a question' }
  // A PHASE THIS LIST DOES NOT KNOW IS NOT CLOSABLE. Only the two between-turn phases fall through to
  // the report and quiet checks below; anything added to SessionPhase later is kept until it is
  // given a rule here.
  if (lane.phase !== 'waiting' && lane.phase !== 'idle') return { close: false, why: `it is ${lane.phase}` }
  if (lane.dialogOpen) return { close: false, why: 'a dialog is open in it' }
  // A RELEASED LANE CLOSES FROM `waiting`. The tailer reports a finished turn as `waiting` and never
  // as `idle`, so this guard holds every live lane, and a live lane normally leaves through idle
  // suspension first and closes here once suspended. Idle suspension refuses a released lane, which
  // left it with no automatic close at all: one stayed up for eight days (measured 2026-12-04). It
  // has said its worktree is finished, and a permission prompt reads `approval` (or `running` when
  // Claude Code did not report it), not `waiting`, so closing it between turns interrupts nothing. What its CLI still runs is checked instead.
  if (lane.phase === 'waiting' && !lane.released) return { close: false, why: 'waiting on you' }
  if (lane.released) {
    if ((lane.backgroundTasks ?? 0) > 0) return { close: false, why: 'it has background tasks running' }
    if ((lane.activeSubagents ?? 0) > 0) return { close: false, why: 'it has subagents running' }
  }

  const idleFor = ageOf(lane.lastActivityAt, nowMs)
  const reportedFor = ageOf(lane.reportedDoneAt, nowMs)

  if (reportedFor !== undefined) {
    // Warm for `keepWarmMs` after the LATER of the two events — which is the SMALLER of the two
    // ages. `idleFor` may be undefined for a lane with no transcript timestamp; the report alone
    // is then the clock.
    const quietFor = idleFor === undefined ? reportedFor : Math.min(idleFor, reportedFor)
    return quietFor >= policy.keepWarmMs
      ? { close: true, reason: 'reported-done', why: 'reported done and went quiet for the grace window' }
      : { close: false, why: 'reported done, still inside the grace window' }
  }

  // NEVER REPORTED. This is the charter-dependency risk named honestly in the spike — "the same
  // risk as sentinels, moved, not removed": a lane that never calls `task_status` would never
  // close. So there is a backstop, and it is deliberately much longer than the grace window and
  // deliberately NOT called completion. Silence is a bug signal, not a lifecycle event.
  if (idleFor !== undefined && idleFor >= policy.quietMs) {
    return { close: true, reason: 'went-quiet', why: 'silent past the backstop without ever reporting' }
  }
  return { close: false, why: 'has not reported done' }
}

/** A suspended lane closes once its transcript has been quiet past `quietMs`, the backstop a live
 *  lane is closed on. It was between turns when it was suspended (lib/idle-suspend never suspends a
 *  busy lane), so there is no phase to check. Not the keep-warm window: a lane is suspended after
 *  15 minutes at the least, which is past the default window, so a reported lane would close on
 *  the tick after its suspension and the suspension would be pointless. The reason still follows
 *  the report, so a lane that reported has its work marked done, and one that never did,
 *  abandoned. */
function suspendedCloseDecision(lane: LaneSnapshot, nowMs: number, policy: LaneClosePolicy): LaneCloseDecision {
  const idleFor = ageOf(lane.lastActivityAt, nowMs)
  if (idleFor === undefined || idleFor < policy.quietMs) return { close: false, why: 'suspended, not quiet past the backstop yet' }
  return lane.reportedDoneAt !== undefined
    ? { close: true, reason: 'reported-done', why: 'suspended and quiet past the backstop after reporting done' }
    : { close: true, reason: 'went-quiet', why: 'suspended and silent past the backstop without ever reporting' }
}

/** The saved row of a lane the lifecycle closed: stamped `suspendedAt` with its reason, so the next
 *  dispatch resumes it cold, and stripped of the pty id it no longer has (a stale `terminalId` is
 *  what made tasks unmatchable for months). A lane closed while suspended idle loses
 *  `idleSuspendedAt` too, or it would be restored as a suspended tab at the next launch and kept as a
 *  worktree claim after its worktree was removed (review H2). */
export function closedLaneRow<R extends { terminalId?: string; suspendedAt?: string; suspendedReason?: LaneCloseReason; idleSuspendedAt?: string }>(
  row: R,
  reason: LaneCloseReason,
  nowIso: string,
): R {
  return { ...row, terminalId: undefined, suspendedAt: nowIso, suspendedReason: reason, idleSuspendedAt: undefined }
}

export interface LaneClosePlan {
  /** Lanes to close on this tick, capped at `limit`. */
  close: Array<{ lane: LaneSnapshot; reason: LaneCloseReason }>
  /** How many more are eligible but held for the next tick. NOT a silent cap: the caller says so. */
  deferred: number
}

/** Every eligible lane, oldest-idle first, capped per tick.
 *
 *  THE CAP IS PACING, NOT A LIMIT — the deferred ones close on the next tick. It exists because
 *  every close runs `git` in the same source repo (a WIP commit, then `worktree remove`), and 27
 *  of those firing in one tick after a restart contend on the same index lock. */
export function planLaneCloses(
  lanes: LaneSnapshot[],
  nowMs: number,
  policy: LaneClosePolicy,
  limit = 3,
): LaneClosePlan {
  const eligible: Array<{ lane: LaneSnapshot; reason: LaneCloseReason }> = []
  for (const lane of lanes) {
    const d = laneCloseDecision(lane, nowMs, policy)
    if (d.close) eligible.push({ lane, reason: d.reason })
  }
  // Quietest first, so a restart's oldest strays go before a lane that finished a minute ago.
  eligible.sort((a, b) => (ageOf(b.lane.lastActivityAt, nowMs) ?? 0) - (ageOf(a.lane.lastActivityAt, nowMs) ?? 0))
  return { close: eligible.slice(0, limit), deferred: Math.max(0, eligible.length - limit) }
}

// --- the setting -------------------------------------------------------------------------

/** Minutes of quiet after a completion report before the lane closes. */
export const KEEP_WARM_KEY = 'operator.lane.keepWarmMinutes'
/** Minutes of silence with NO report before the backstop closes the lane. */
export const QUIET_KEY = 'operator.lane.quietMinutes'

/** THE GRACE WINDOW, and why ten minutes.
 *
 *  A live pty is instant; a spawned one pays process start plus context rehydration on every
 *  dispatch, so closing the moment a lane reports done would thrash on bursty traffic — spawn,
 *  work, close, spawn again — and pay that cost repeatedly for lanes that were about to be used.
 *  Ten minutes is longer than the gap inside a burst (a coordinator's follow-up dispatch, a
 *  human reading a result and replying) and far shorter than the gaps that actually cost memory
 *  (the overnight lanes: the measured baseline was 27 lanes with 2 working, renderer peaking
 *  1.1–1.2GB and being killed hourly). It is the smallest window that keeps the common
 *  re-dispatch warm.
 *
 *  Configurable in Preferences, including OFF — see `laneCloseDecision`, where 0 disables the
 *  backstop too. */
export const DEFAULT_KEEP_WARM_MINUTES = 10

/** The went-quiet backstop. Two hours, because it is answering a different question: not "is this
 *  lane done" but "has this lane stopped being a lane". Long enough that a slow human turn-around
 *  on a `waiting` lane never reaches it (and `waiting` is guarded anyway), short enough that a
 *  crashed or wedged lane does not hold a pty and a worktree overnight. */
export const DEFAULT_QUIET_MINUTES = 120

function readMinutes(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return fallback
    const n = Number.parseInt(raw, 10)
    return Number.isFinite(n) && n >= 0 ? n : fallback
  } catch {
    return fallback
  }
}

export function getKeepWarmMinutes(): number {
  return readMinutes(KEEP_WARM_KEY, DEFAULT_KEEP_WARM_MINUTES)
}

export function setKeepWarmMinutes(minutes: number): void {
  try { localStorage.setItem(KEEP_WARM_KEY, String(Math.max(0, Math.round(minutes)))) } catch { /* quota */ }
}

export function getQuietMinutes(): number {
  return readMinutes(QUIET_KEY, DEFAULT_QUIET_MINUTES)
}

/** The policy as the effect reads it, once per tick. */
export function laneClosePolicy(): LaneClosePolicy {
  return { keepWarmMs: getKeepWarmMinutes() * 60_000, quietMs: getQuietMinutes() * 60_000 }
}


// ── What counts as "this lane said it finished" ──────────────────────────────────────────────

/** One completion signal, from either source. */
export interface DoneSignal {
  terminalId?: string | null
  projectId?: string | null
  at: string
}

/** How stale a signal may be before it is ignored.
 *
 *  `terminalId` is a per-run counter (`t0`, `t1`, …) that COLLIDES ACROSS RUNS, so a signal left
 *  behind by an earlier run would otherwise mark this run's lane of the same id done. An hour is
 *  far longer than the 4s poll and far shorter than a gap between runs. */
export const DONE_SIGNAL_MAX_AGE_MS = 60 * 60 * 1000

/** Fold completion signals into `terminalId → newest ISO`, applying the scoping rules.
 *
 *  WHY REPORTS COUNT. `reportedDoneAt` was fed only by `task_status(id,'done')`, and over a month
 *  the fleet called `report` 643 times and `task_status` 5 times — so the lifecycle was keyed on
 *  the call nobody makes, and in practice no lane was ever closable by having FINISHED, only by
 *  the went-quiet timer. A report is the statement a lane actually makes when it has something to
 *  hand back, which is what "done with this" looks like in real usage.
 *
 *  This does not weaken the guards it sits behind: `evaluateLaneClose` still refuses a lane with
 *  open work, a busy phase, or focus, whatever it reported a moment ago. */
export function doneStampsFrom(
  signals: readonly DoneSignal[],
  lanes: ReadonlyArray<{ id: string; projectId?: string | null }>,
  nowMs: number,
): Record<string, string> {
  const byId = new Map(lanes.map((l) => [l.id, l]))
  const out: Record<string, string> = {}
  for (const sig of signals) {
    if (!sig.terminalId) continue
    const lane = byId.get(sig.terminalId)
    if (!lane) continue
    const at = Date.parse(sig.at)
    if (Number.isNaN(at)) continue
    const age = nowMs - at
    if (age < 0 || age >= DONE_SIGNAL_MAX_AGE_MS) continue
    // A signal carrying a project must agree with the lane's. Absent is fine — a lane that
    // reported before `sessions.json` caught up still has a terminal id we can match.
    if (sig.projectId && lane.projectId && sig.projectId !== lane.projectId) continue
    const prev = out[sig.terminalId]
    if (!prev || at > Date.parse(prev)) out[sig.terminalId] = sig.at
  }
  return out
}

/** How a lane is closed, given whether it released its worktree with `worktree_done`. Pure.
 *
 *  A RELEASED LANE's directory is decided by main on pty exit, by the rule the lane was told:
 *  removed if clean, kept if anything is unsaved. So the renderer never snapshots or removes it
 *  (review M2). An AUTOMATIC close of one (a dispatch retiring it, or this lifecycle) happens only
 *  when it is idle, so its tasks are finished while the directory exists and the pty ends after:
 *  killing first let main delete the directory under the diff capture and verification gate.
 *  And it is never SUSPENDED: a suspended record would resume the released thread on its old,
 *  often merged, branch (review M4). A user's close of a busy released lane still kills first. */
export function releasedClosePlan(o: { released: boolean; auto: boolean; reason?: LaneCloseReason }): {
  finishBeforeKill: boolean
  rendererRemovesWorktree: boolean
  suspend: LaneCloseReason | undefined
} {
  return {
    finishBeforeKill: o.released && o.auto,
    rendererRemovesWorktree: !o.released,
    suspend: o.released ? undefined : o.reason,
  }
}

/** What a dispatch's retire does once the old lane's close has answered. Pure.
 *
 *  The fresh lane is launched ONLY after a confirmed close (review round 2, R2-4): launching
 *  beside the close left two live lanes on the role whenever the close was abandoned, while the
 *  coordinator had been told the old one ended. A lane that took work is a working lane again, so
 *  the task goes into it, as a dispatch to it would now. An unconfirmed close touches nothing and
 *  the task stays queued for the role, listed on its lane on Team. */
export function afterRetireClose(
  outcome: 'closed' | 'took-work' | 'unconfirmed',
  /** Is the old lane's pty still live? A release is also settled when the pty EXITS, so a lane the
   *  user closed, or that crashed, during the close reads as `took-work`. Typing the task into it
   *  would lose it (review round 3, R3-3). A dead lane is as good as closed: launch. */
  oldLaneAlive = true,
): 'launch' | 'send-to-old-lane' | 'leave-queued' {
  if (outcome === 'closed' || !oldLaneAlive) return 'launch'
  return outcome === 'took-work' ? 'send-to-old-lane' : 'leave-queued'
}
