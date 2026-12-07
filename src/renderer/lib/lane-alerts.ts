import type { ArtifactReport, ProjectTask } from '../../shared/types'
import { headline } from './comms'
import { COORDINATOR_ROLE_IDS } from './dispatch'
import { approvalObject } from './needs-you'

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
// WHEN IDENTITY IS UNCERTAIN, NOTHING IS SENT. A wrong "ended without reporting" makes a coordinator
// redo finished work; a missing line costs a wait. So:
// - A task is this lane's only when its role is the lane's role, it started at or after the lane's
//   first spawn in this run, and its terminal id is one the lane has had in this run (or its Claude
//   session id is the lane's). Terminal ids restart at every launch, so `t3` alone names nothing.
// - A report counts when it was filed under ANY terminal id the lane has had in this run (a resume
//   in place gives the lane a new id; the report keeps the old one) or names the task, and it was
//   filed since the task started. The store is asked (`stillOwed`), not the renderer's newest-200
//   cache, which covers under five days while renderers stay up longer. No answer from the store
//   means no line.
//
// PERMISSION PROMPTS (`approval`) are a stall like a question: same identity rules, same two
// minutes, same queue. Their line names the tool when the tailer knows it (`approvalTool`).

/** How long a lane must sit on a question or a permission prompt before its coordinator is told.
 *  Long enough that a user at the keyboard answers first; short enough that the coordinator does not
 *  wait an hour. */
export const ASKING_ALERT_AFTER_MS = 2 * 60_000

/** The phase stalls a coordinator is told about. */
export type StallKind = 'asking' | 'approval'
export type LaneAlertKind = StallKind | 'gone'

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
  /** While `phase` is `approval`: the tool waiting, when known. */
  approvalTool?: string
  /** Every terminal id this lane has had in this run, `terminalId` included. A resume in place
   *  (DashboardView `spawnInPlace`) gives the lane a new id, and its earlier reports keep the old. */
  terminalIds?: readonly string[]
  /** When this lane was first spawned in this run (ms). Unknown means no task is this lane's. */
  firstSpawnedAt?: number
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

type OwedLane = Pick<AlertLane, 'terminalId' | 'projectId' | 'roleId' | 'claudeSessionId' | 'terminalIds' | 'firstSpawnedAt'>

const idsOf = (lane: Pick<AlertLane, 'terminalId' | 'terminalIds'>): readonly string[] =>
  lane.terminalIds?.includes(lane.terminalId) ? lane.terminalIds : [...(lane.terminalIds ?? []), lane.terminalId]

/** The task this lane may owe a coordinator a report on, or null: its newest task in this run, when
 *  a coordinator dispatched it. Whether a report came since is `stillOwed`'s question. */
export function owedTask(lane: OwedLane, tasks: readonly ProjectTask[]): ProjectTask | null {
  if (isCoordinatorRole(lane.roleId) || !lane.roleId || lane.firstSpawnedAt === undefined) return null
  const ids = idsOf(lane)
  const spawned = lane.firstSpawnedAt
  const mine = tasks.filter((t) => t.status !== 'queued'
    && t.roleId === lane.roleId
    && startedMs(t) >= spawned
    // Two different session ids are two conversations, whatever the terminal says.
    && (lane.claudeSessionId && t.claudeSessionId
      ? t.claudeSessionId === lane.claudeSessionId
      : !!t.terminalId && ids.includes(t.terminalId)))
  if (!mine.length) return null
  const newest = mine.reduce((a, b) => (startedMs(b) > startedMs(a) ? b : a))
  return isCoordinatorRole(newest.fromRoleId) ? newest : null
}

/** What answers "has this lane reported on this task?": the store's question (main
 *  `hasReportSince`) and the cache's. */
export interface ReportQuery { since: string; terminalIds: string[]; taskId: string; projectId?: string }

export function reportQueryFor(lane: Pick<AlertLane, 'terminalId' | 'terminalIds' | 'projectId'>, task: Pick<ProjectTask, 'id' | 'startedAt' | 'createdAt'>): ReportQuery {
  return { since: new Date(startedMs(task)).toISOString(), terminalIds: [...idsOf(lane)], taskId: task.id, projectId: lane.projectId }
}

/** Does this report answer the query? Same rule as main's `hasReportSince`. */
export function reportCovers(r: Pick<ArtifactReport, 'terminalId' | 'projectId' | 'at'> & { taskId?: string | null }, q: ReportQuery): boolean {
  return (q.terminalIds.includes(r.terminalId) || (!!r.taskId && r.taskId === q.taskId))
    && (!r.projectId || !q.projectId || r.projectId === q.projectId)
    && Date.parse(r.at) >= Date.parse(q.since)
}

/** Is the report still owed? False when the cache already holds one, and false when the store can't
 *  be asked or doesn't answer: an unanswered question sends nothing. */
export async function stillOwed(
  q: ReportQuery,
  cached: readonly (Pick<ArtifactReport, 'terminalId' | 'projectId' | 'at'> & { taskId?: string | null })[],
  ask: ((q: ReportQuery) => Promise<boolean>) | undefined,
): Promise<boolean> {
  if (cached.some((r) => reportCovers(r, q))) return false
  if (!ask) return false
  try { return (await ask(q)) === false } catch { return false }
}

/** The live coordinator tab to tell about this task's lane: the dispatching role's tab in the same
 *  project. Never the lane itself. Suspended coordinators count (their tab is kept, and the line
 *  waits for them); a closed one does not. */
export function coordinatorTabFor<T extends AlertTab>(lane: Pick<AlertLane, 'terminalId' | 'projectId'>, task: Pick<ProjectTask, 'fromRoleId'>, tabs: readonly T[]): T | null {
  if (!lane.projectId || !task.fromRoleId) return null
  return tabs.find((t) => t.id !== lane.terminalId && t.projectId === lane.projectId && t.roleId === task.fromRoleId) ?? null
}

/** The stall kind a lane's phase is, for the alerts; see the header. */
export function stallKindOf(lane: Pick<AlertLane, 'phase' | 'status'>): StallKind | null {
  if (lane.status === 'ended') return null
  return lane.phase === 'asking' || lane.phase === 'approval' ? lane.phase : null
}

/** How the task reads to a coordinator when its lane ends without a report. `calledTaskStatusDone`:
 *  the lane called `task_status(…, 'done')` since the task started. A report is not that call. */
export function taskStateWords(task: Pick<ProjectTask, 'status' | 'blockedAt'>, calledTaskStatusDone: boolean, closeOutcome?: 'done' | 'abandoned'): string {
  if (task.status === 'running' && task.blockedAt) return 'blocked'
  if (task.status === 'abandoned' || closeOutcome === 'abandoned') return 'abandoned'
  if (task.status === 'running') return 'unfinished: it was still running when the lane ended'
  if (calledTaskStatusDone) return 'marked done by the lane with task_status, with no report'
  return 'closed by Operator when the lane stopped working, not marked done by the lane'
}

export function alertLine(kind: StallKind, lane: Pick<AlertLane, 'laneName' | 'question' | 'approvalTool'>): string
export function alertLine(kind: 'gone', lane: Pick<AlertLane, 'laneName'>, task: Pick<ProjectTask, 'id' | 'text'>, state: string): string
export function alertLine(kind: LaneAlertKind, lane: Pick<AlertLane, 'laneName' | 'question' | 'approvalTool'>, task?: Pick<ProjectTask, 'id' | 'text'>, state?: string): string {
  if (kind === 'asking') {
    const q = headline(lane.question ?? '', 160)
    return `[Operator] ${lane.laneName} is waiting on a question only the user can answer${q ? `: ${q}` : '.'}`
  }
  if (kind === 'approval') {
    const tool = headline(approvalObject(lane.approvalTool) ?? '', 60)
    return `[Operator] ${lane.laneName} is waiting for the user to approve ${tool || 'a permission request'}.`
  }
  return `[Operator] ${lane.laneName} ended without reporting; its task is ${state} (task ${task!.id}: ${headline(task!.text, 80)})`
}

/** Open stalls (a question or a permission prompt): which kind, when each began and whether its
 *  coordinator was told. Per lane. */
export type AskingBook = Map<string, { kind: StallKind; since: number; alerted: boolean }>

/** One pass over the lanes: start a stall for a lane newly asking or at a prompt, drop the stall of
 *  one that is neither, and return the lanes whose stall has lasted `ASKING_ALERT_AFTER_MS` and has
 *  not been alerted. Each is marked alerted here, so a stall is alerted once however long it lasts.
 *  A lane already stalled when first seen starts its clock then. A lane that goes from a question to
 *  a prompt (or back) starts a new stall: it is a new thing to wait on. */
export function askingDue<L extends AlertLane>(book: AskingBook, lanes: readonly L[], now: number): L[] {
  const due: L[] = []
  const seen = new Set<string>()
  for (const lane of lanes) {
    const kind = stallKindOf(lane)
    if (!kind) continue
    seen.add(lane.terminalId)
    const old = book.get(lane.terminalId)
    const s = old && old.kind === kind ? old : { kind, since: now, alerted: false }
    if (!s.alerted && now - s.since >= ASKING_ALERT_AFTER_MS) { s.alerted = true; due.push(lane) }
    book.set(lane.terminalId, s)
  }
  for (const id of [...book.keys()]) if (!seen.has(id)) book.delete(id)
  return due
}

/** Is a queued line still worth writing? A question answered, or a prompt decided, before its line
 *  went out is not. */
export function alertStillTrue(alert: LaneAlert, lanes: readonly Pick<AlertLane, 'terminalId' | 'phase' | 'status'>[]): boolean {
  if (alert.kind === 'gone') return true
  const lane = lanes.find((l) => l.terminalId === alert.laneTerminalId)
  return !!lane && stallKindOf(lane) === alert.kind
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
