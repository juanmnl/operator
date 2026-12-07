import type { Project, Role } from '../../shared/types'
import { isQueued } from './task-lifecycle'
import { isStaleTask, taskAgeDays } from './task-staleness'

// SENDING ONE QUEUED TASK, the `send` in a lane's queued list on Team. The Board's `Send →` did
// this until the Board was removed (2026-12-07); its removal left a task queued for a LIVE lane
// with no control that sends it, while the coordinator that queued it is told it waits on Team.
//
// The decision is here, pure, so the order of the checks is tested rather than read off a
// callback: the age gate comes BEFORE anything is marked running, because marking a task running
// and then not delivering it is the stuck-in-running failure this store has already had.

export type TaskSend =
  /** Nothing to do: the task is gone, already sent, or names no lane of the roster. */
  | { kind: 'none' }
  /** Older than the horizon. Ask first; `force` sends it anyway. */
  | { kind: 'held'; days: number }
  /** The lane is live: paste the task into it and mark it running on that lane. */
  | { kind: 'deliver'; role: Role }
  /** The lane was suspended while idle (lib/idle-suspend): its tab is still there but its CLI is
   *  not, so pasting would type into nothing. Resume it with the task as its opening prompt. A
   *  wake does not fold in the lane's queue, so this sends exactly the task pressed. */
  | { kind: 'wake'; role: Role }
  /** The lane is idle: launch it, which picks up its whole queue, this task included. */
  | { kind: 'launch'; role: Role }

/** What a lane is right now, as the caller's terminal list says. */
export type LaneState = 'live' | 'asleep' | 'idle'

export function planTaskSend(
  project: Pick<Project, 'roster' | 'tasks'>,
  taskId: string,
  laneState: (roleId: string) => LaneState,
  now: number,
  opts?: { force?: boolean },
): TaskSend {
  // Read from the project as it is now, not from the row that was clicked: a task sent twice
  // (double press, or sent by Launch in between) must not be pasted into the lane twice.
  const task = (project.tasks ?? []).find((t) => t.id === taskId)
  if (!task || !isQueued(task)) return { kind: 'none' }
  const role = project.roster?.find((r) => r.id === task.roleId)
  if (!role) return { kind: 'none' }
  if (!opts?.force && isStaleTask(task, now)) return { kind: 'held', days: taskAgeDays(task, now) }
  const state = laneState(role.id)
  return { kind: state === 'live' ? 'deliver' : state === 'asleep' ? 'wake' : 'launch', role }
}
