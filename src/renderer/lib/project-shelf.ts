import type { Project } from '../../shared/types'
import type { ProjectActivity } from './project-status'
import { reorderByIds } from './reorder'

// Durable membership + ordering + query over the project store. Deliberately NOT part of
// lib/project-status: that module answers "what is this project doing right now" (pure over
// sessions, no notion of the store), this one answers "which shelf is it on, and in what
// order" (pure over Project[]). Keeping them apart is what keeps `projectActivity` free of
// any archive concept. The dependency runs one way only — this file reads ProjectActivity,
// project-status knows nothing about shelves.

/** Above this many rows a list earns a type-to-filter field. One definition for the switcher
 *  popover and the gallery — they had none and 8 respectively. */
export const FILTER_THRESHOLD = 8

/** Days without a run before we OFFER to shelve. Advisory only; never written automatically. */
export const STALE_DAYS = 14

/** Is this project on the ACTIVE shelf? `archivedAt` is the user's decision — but a project
 *  with a live session is active whatever the record says, because a running agent must never
 *  hide inside a collapsed section. Tolerates a missing activity entry (first frame, before
 *  the activity map is built), which reads as "nothing live here". */
export function isActiveProject(p: Project, activity?: ProjectActivity): boolean {
  return !p.archivedAt || (activity?.live ?? 0) > 0
}

/** Is this project ON THE RAIL right now? Live, holding a suspended lane, or the one you're in.
 *
 *  Derived, never stored — the rail's membership rule and CLOSE's gate are the same question,
 *  which is why they must be the same function. Close means "take it off the rail", so it is
 *  offered exactly when there is a rail entry to take off, and it is NOT gated on liveness: a
 *  project you opened and have not launched anything in is on the rail, and until now there was
 *  no way to remove it (Close was hidden, and Shelve files it to Previous — the buried-away
 *  feeling the user called "forget").
 *
 *  Deliberately separate from `isActiveProject`, which answers a different question about a
 *  different surface: which SHELF the gallery files it under. A project can be off the rail and
 *  active, or on the rail and shelved (a live lane pins it to Active). */
export function isOnRail(p: Project, activity: ProjectActivity | undefined, activeProjectId: string | null): boolean {
  return (activity?.live ?? 0) > 0 || (activity?.suspended ?? 0) > 0 || p.id === activeProjectId
}

/** Would writing `archivedAt` actually move this project to Previous *right now*?
 *
 *  `isActiveProject` lifts a project with a live session back onto the active shelf whatever its
 *  record says — correct, because a running agent must never hide inside a collapsed section. But
 *  the shelve action pushed a toast reading "It moves to Previous" unconditionally, so shelving a
 *  busy project produced a success message, an Undo button, and no visible change. That is the
 *  shape of bug that teaches people a control is broken.
 *
 *  So the toast asks this first. Same rule as `isActiveProject`, stated from the caller's side. */
export function shelvingMoves(activity?: ProjectActivity): boolean {
  return (activity?.live ?? 0) === 0
}

/** The sessions CLOSE will end, and how many of them are mid-turn. A lane suspended while idle
 *  (lib/idle-suspend) is one of them: its status is `ended`, but its tab, row and worktree are
 *  kept, and a close that skipped it left all three behind to come back at the next launch.
 *
 *  Pure over the session list so the sequencing is testable without a pty. `running` is never
 *  blocking: ending a lane mid-turn loses that turn's work, so the close guard names the count
 *  (lib/project-close-guard) rather than leaving it to be discovered afterwards.
 *
 *  Scoped by `projectId` alone — closing one project must never touch another's lanes, and a
 *  session with no project cannot be attributed to this one. */
export function closePlan(
  projectId: string,
  sessions: ReadonlyArray<{ id: string; projectId?: string; status?: string; phase?: string; terminalId?: string; suspended?: boolean }>,
): { sessions: string[]; running: number } {
  const live = sessions.filter((s) => s.projectId === projectId && (s.status !== 'ended' || !!s.suspended) && !!s.terminalId)
  return {
    sessions: live.map((s) => s.id),
    running: live.filter((s) => isMidTurn(s.phase)).length,
  }
}

/** Is a lane in the middle of a turn? Ending it now loses that turn: the work it is doing, or the
 *  question it has open. One definition for every close guard (project close, ⌘W). */
export function isMidTurn(phase: string | undefined): boolean {
  return phase === 'running' || phase === 'compacting' || phase === 'asking' || phase === 'approval'
}

/** One lane of a project close, as the close saw it when its time bound ran out. */
export interface CloseAttempt<T> {
  lane: T
  /** Its close finished within the bound. */
  settled: boolean
  /** Its pty was already dead when the close began. */
  wasDead: boolean
  /** Every terminal id the lane had during the close, when that is more than `lane.terminalId`:
   *  a suspended lane a resume brought back is closed under the new one (review R3). */
  ids?: readonly string[]
}

/** The lanes that DID NOT STOP: their pty is still alive after the bound.
 *
 *  Aliveness, not the race. A close that is still running at the bound (a WIP commit, a slow reap)
 *  has usually killed its pty already; it is still stopping, and calling it stuck sent the user to
 *  close by hand a lane that was on its way out. `aliveAfter` is `terminalList` read again after
 *  the bound. When the backend cannot answer (`null`), a close that did not finish in time and had
 *  a live process behind it is the best reading there is. */
export function stuckAfterClose<T extends { terminalId?: string }>(
  attempts: ReadonlyArray<CloseAttempt<T>>,
  aliveAfter: ReadonlySet<string> | null,
): T[] {
  const out: T[] = []
  for (const a of attempts) {
    const ids = a.ids ?? (a.lane.terminalId ? [a.lane.terminalId] : [])
    if (aliveAfter) {
      // Returned under the id that is alive, so Retry finds the lane as the rail has it now.
      const alive = ids.find((id) => aliveAfter.has(id))
      if (alive) out.push(alive === a.lane.terminalId ? a.lane : { ...a.lane, terminalId: alive })
    } else if (!a.settled && !a.wasDead) {
      out.push(a.lane)
    }
  }
  return out
}

/** `Code`, `Code and QA`, `Code, QA and Research`, `Code, QA, Research and 2 more`. */
function nameList(names: readonly string[]): string {
  const shown = names.length > 4 ? names.slice(0, 3) : names
  const rest = names.length - shown.length
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`
  if (shown.length < 2) return shown.join('')
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`
}

/** The ONE toast a project close pushes, and whether it offers Retry.
 *
 *  It used to push two at once when a lane missed the bound: "N did not stop" and "Closed X — N
 *  agents ended", where the second N counted the lanes the first one named. Now the receipt is
 *  only pushed when every lane ended, and the count is only ever the lanes that did.
 *
 *  `total` is the lanes the close set out to end; `stuck` names the ones still alive. In the
 *  details, the first word of every sentence after the first is bound to the next one with a
 *  no-break space, so a wrap never leaves it alone after the full stop. */
export function closeToast(
  projectName: string, total: number, stuck: readonly string[],
): { text: string; detail: string; retry: boolean } {
  if (total === 0) {
    // Nothing ended, so this is a pointer, not a receipt.
    return { text: `Closed ${projectName}`, detail: 'It stays in Active — open it again any time.', retry: false }
  }
  if (stuck.length === 0) {
    return {
      text: `Closed ${projectName} — ${total} agent${total === 1 ? '' : 's'} ended`,
      detail: 'It stays in Active. Launching\u00a0an agent here brings it back to the rail.',
      retry: false,
    }
  }
  const ended = total - stuck.length
  return {
    text: ended === 0
      ? `Could not close ${projectName}`
      : `Closed ${ended} of ${total} agents in ${projectName}`,
    detail: `${nameList(stuck)} did not stop.`,
    retry: true,
  }
}

/** Live first, then most recently RUN. The one ordering, shared by the gallery grid and the
 *  switcher popover, which each carried a copy. */
export function byActivityThenRecency(
  activities: Record<string, ProjectActivity>,
): (a: Project, b: Project) => number {
  return (a, b) =>
    ((activities[b.id]?.live ?? 0) > 0 ? 1 : 0) - ((activities[a.id]?.live ?? 0) > 0 ? 1 : 0)
    || b.lastActiveAt.localeCompare(a.lastActiveAt)
}

/** The ProjectRail's order: the user's, or store order for anything they haven't placed.
 *
 *  Stable-sort contract: returning 0 for two unplaced projects leaves them in store order, which
 *  is creation order. Do not "simplify" this to `(a.railOrder ?? Infinity) - (b.railOrder ?? …)`
 *  — Infinity minus Infinity is NaN, and a NaN comparator silently returns an arbitrary order. */
export function byRailOrder(a: Project, b: Project): number {
  const ao = a.railOrder, bo = b.railOrder
  if (ao == null && bo == null) return 0
  if (ao == null) return 1
  if (bo == null) return -1
  return ao - bo
}

/** Move one project before/after another and restamp `railOrder` across the WHOLE store.
 *
 *  Restamping everything, rather than just the tiles on screen, is what keeps the order total.
 *  Numbering only the visible subset would collide with the stale numbers still held by projects
 *  that are currently off the rail, and the collision would only surface later — when one of them
 *  goes live and lands in an arbitrary slot.
 *
 *  Reuses `reorderByIds`, the same helper the roster board and the sidebar's session rows use.
 *  There is exactly one implementation of "move this before that" in the app; keep it that way. */
export function reorderRail(
  projects: Project[], dragId: string, targetId: string, edge: 'before' | 'after',
): Project[] {
  const next = reorderByIds([...projects].sort(byRailOrder), dragId, targetId, edge)
  const idx = new Map(next.map((p, i) => [p.id, i]))
  // Return the SAME object for an unchanged project so the store's JSON-diff persist effect
  // doesn't churn a write when nothing moved.
  return projects.map((p) => (p.railOrder === idx.get(p.id) ? p : { ...p, railOrder: idx.get(p.id) }))
}

/** Split the store into the two shelves, each already ordered: active = live-first then
 *  last-run desc; previous = most recently shelved first, with a `lastActiveAt` tiebreak so
 *  the order is total (two projects shelved in the same bulk tidy share an `archivedAt`). */
export function partitionProjects(
  projects: Project[],
  activities: Record<string, ProjectActivity>,
): { active: Project[]; previous: Project[] } {
  const active: Project[] = []
  const previous: Project[] = []
  for (const p of projects) (isActiveProject(p, activities[p.id]) ? active : previous).push(p)
  active.sort(byActivityThenRecency(activities))
  previous.sort((a, b) =>
    (b.archivedAt ?? '').localeCompare(a.archivedAt ?? '')
    || b.lastActiveAt.localeCompare(a.lastActiveAt))
  return { active, previous }
}

/** Name-or-path substring match, case-insensitive — the switcher's filter, now shared. An
 *  empty query matches everything, so a caller can filter unconditionally. Matching the PATH
 *  is what makes the three `fastrack` casings findable. */
export function matchProject(p: Project, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q)
}

/** Active projects with nothing running that haven't run in STALE_DAYS — what the tidy prompt
 *  will offer later. `now` is injectable so the boundary is testable. Anything already shelved
 *  is excluded even if handed in: the prompt offers a decision, it doesn't repeat one. */
export function staleProjects(
  active: Project[],
  activities: Record<string, ProjectActivity>,
  now: number = Date.now(),
): Project[] {
  const cutoff = now - STALE_DAYS * 86_400_000
  return active.filter((p) =>
    !p.archivedAt
    && (activities[p.id]?.live ?? 0) === 0
    && Date.parse(p.lastActiveAt) <= cutoff)
}
