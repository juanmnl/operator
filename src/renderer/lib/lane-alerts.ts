import type { ArtifactReport, ProjectTask } from '../../shared/types'
import { headline } from './comms'
import { COORDINATOR_ROLE_IDS } from './dispatch'

// TELL THE COORDINATOR WHEN A LANE IT DISPATCHED TO IS STUCK OR GONE. Pure: DashboardView keeps the
// book and the queue, and the announce pass writes the lines with the same gates as a report
// announcement (between turns, nothing in flight, no draft, the unconfirmed-write cap).
//
// Before this the coordinator heard about reports, held dispatches and retiring lanes, and nothing
// about a lane sitting on a question only the user can answer, or one that ended without a report.
// It waited on both with no way to tell.
//
// WHICH LANES. A lane owes a coordinator a report when its newest task was dispatched by that
// coordinator (`ProjectTask.fromRoleId`) and no report from the lane has arrived since the task
// started. The task's status is not the test: a lane's running tasks are closed when its turn ends
// (lib/task-lifecycle `finishedTurn`), and a question ends the turn, so by the time a question has
// waited two minutes its task already reads done. Tasks the user started from Team carry no
// `fromRoleId` and are never alerted on.
//
// EXTENSION POINT: PERMISSION PROMPTS. No phase exists for a lane stopped at a permission prompt
// (it reads `running`; see lib/needs-you). When one does, add `'approval'` to `LaneAlertKind`, treat
// it in `stallKindOf` like `asking`, and give it a line in `alertLine`. The book, the timing and the
// queue need no change.

/** How long a lane must sit on a question before its coordinator is told. Long enough that a user
 *  at the keyboard answers first; short enough that the coordinator does not wait an hour. */
export const ASKING_ALERT_AFTER_MS = 2 * 60_000

export type LaneAlertKind = 'asking' | 'gone'

/** What these functions need about one lane. */
export interface AlertLane {
  terminalId: string
  projectId?: string
  roleId?: string
  laneName: string
  claudeSessionId?: string
  phase?: string
  status?: string
  question?: string
}

export interface AlertTab { id: string; key: string; projectId?: string; roleId?: string; ended?: boolean }

/** One line waiting for a coordinator. */
export interface LaneAlert {
  kind: LaneAlertKind
  /** The lane the line is about. */
  laneTerminalId: string
  line: string
}

const isCoordinatorRole = (roleId: string | undefined | null): boolean =>
  COORDINATOR_ROLE_IDS.includes((roleId ?? '').toLowerCase())

const startedMs = (t: Pick<ProjectTask, 'startedAt' | 'createdAt'>): number => Date.parse(t.startedAt ?? t.createdAt)

/** The task this lane owes a coordinator a report on, or null. See the header for the rule. */
export function owedTask(
  lane: Pick<AlertLane, 'terminalId' | 'projectId' | 'roleId' | 'claudeSessionId'>,
  tasks: readonly ProjectTask[],
  reports: readonly Pick<ArtifactReport, 'terminalId' | 'projectId' | 'at'>[],
): ProjectTask | null {
  if (isCoordinatorRole(lane.roleId)) return null
  // Matched by session id first: `terminalId` is a per-run counter that collides across runs.
  const mine = tasks.filter((t) => (lane.claudeSessionId && t.claudeSessionId
    ? t.claudeSessionId === lane.claudeSessionId
    : t.terminalId === lane.terminalId) && t.status !== 'queued')
  if (!mine.length) return null
  const newest = mine.reduce((a, b) => (startedMs(b) > startedMs(a) ? b : a))
  if (!isCoordinatorRole(newest.fromRoleId)) return null
  const since = startedMs(newest)
  const reported = reports.some((r) => r.terminalId === lane.terminalId
    && (!r.projectId || !lane.projectId || r.projectId === lane.projectId)
    && Date.parse(r.at) >= since)
  return reported ? null : newest
}

/** The live coordinator tab to tell about this task's lane: the dispatching role's tab in the same
 *  project. Never the lane itself. Suspended coordinators count (their tab is kept, and the line
 *  waits for them); a closed one does not. */
export function coordinatorTabFor<T extends AlertTab>(lane: Pick<AlertLane, 'terminalId' | 'projectId'>, task: Pick<ProjectTask, 'fromRoleId'>, tabs: readonly T[]): T | null {
  if (!lane.projectId || !task.fromRoleId) return null
  return tabs.find((t) => t.id !== lane.terminalId && t.projectId === lane.projectId && t.roleId === task.fromRoleId) ?? null
}

/** The stall kind a lane's phase is, for the alerts. Only `asking` today; see the header. */
export function stallKindOf(lane: Pick<AlertLane, 'phase' | 'status'>): 'asking' | null {
  if (lane.status === 'ended') return null
  return lane.phase === 'asking' ? 'asking' : null
}

/** How the task reads to a coordinator when its lane ends without a report. */
export function taskStateWords(task: Pick<ProjectTask, 'status' | 'blockedAt'>, saidDone: boolean, closeOutcome?: 'done' | 'abandoned'): string {
  if (task.status === 'running' && task.blockedAt) return 'blocked'
  if (task.status === 'abandoned' || closeOutcome === 'abandoned') return 'abandoned'
  if (task.status === 'running') return 'unfinished: it was still running when the lane ended'
  if (saidDone) return 'marked done by the lane with task_status, with no report'
  return 'closed by Operator when the lane stopped working, not marked done by the lane'
}

export function alertLine(kind: 'asking', lane: Pick<AlertLane, 'laneName' | 'question'>): string
export function alertLine(kind: 'gone', lane: Pick<AlertLane, 'laneName'>, task: Pick<ProjectTask, 'id' | 'text'>, state: string): string
export function alertLine(kind: LaneAlertKind, lane: Pick<AlertLane, 'laneName' | 'question'>, task?: Pick<ProjectTask, 'id' | 'text'>, state?: string): string {
  if (kind === 'asking') {
    const q = headline(lane.question ?? '', 160)
    return `[Operator] ${lane.laneName} is waiting on a question only the user can answer${q ? `: ${q}` : '.'}`
  }
  return `[Operator] ${lane.laneName} ended without reporting; its task is ${state} (task ${task!.id}: ${headline(task!.text, 80)})`
}

/** Open asking stalls: when each began and whether its coordinator was told. Per lane. */
export type AskingBook = Map<string, { since: number; alerted: boolean }>

/** One pass over the lanes: start a stall for a lane newly asking, drop the stall of one that is not,
 *  and return the lanes whose stall has lasted `ASKING_ALERT_AFTER_MS` and has not been alerted.
 *  Each is marked alerted here, so a stall is alerted once however long it lasts. A lane already
 *  asking when first seen starts its clock then. */
export function askingDue<L extends AlertLane>(book: AskingBook, lanes: readonly L[], now: number): L[] {
  const due: L[] = []
  const seen = new Set<string>()
  for (const lane of lanes) {
    if (stallKindOf(lane) !== 'asking') continue
    seen.add(lane.terminalId)
    const s = book.get(lane.terminalId) ?? { since: now, alerted: false }
    if (!s.alerted && now - s.since >= ASKING_ALERT_AFTER_MS) { s.alerted = true; due.push(lane) }
    book.set(lane.terminalId, s)
  }
  for (const id of [...book.keys()]) if (!seen.has(id)) book.delete(id)
  return due
}

/** Is a queued line still worth writing? A question answered before its line went out is not. */
export function alertStillTrue(alert: LaneAlert, lanes: readonly Pick<AlertLane, 'terminalId' | 'phase' | 'status'>[]): boolean {
  if (alert.kind === 'gone') return true
  const lane = lanes.find((l) => l.terminalId === alert.laneTerminalId)
  return !!lane && stallKindOf(lane) === 'asking'
}

/** Add a line to a coordinator's queue, once: the same line for the same lane is not queued twice. */
export function enqueueAlert(queue: Map<string, LaneAlert[]>, coordinatorKey: string, alert: LaneAlert): boolean {
  const list = queue.get(coordinatorKey) ?? []
  if (list.some((a) => a.kind === alert.kind && a.laneTerminalId === alert.laneTerminalId && a.line === alert.line)) return false
  queue.set(coordinatorKey, [...list, alert])
  return true
}

/** Take one line off a coordinator's queue, by identity. A new array, so a line queued while a write
 *  was in flight stays queued. */
export function dropAlert(queue: Map<string, LaneAlert[]>, coordinatorKey: string, alert: LaneAlert): void {
  const rest = (queue.get(coordinatorKey) ?? []).filter((a) => a !== alert)
  if (rest.length) queue.set(coordinatorKey, rest)
  else queue.delete(coordinatorKey)
}
