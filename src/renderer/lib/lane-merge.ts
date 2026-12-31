// The Diff panel's Merge and Discard, with the bridge calls injected so the panel's part is testable
// without rendering it.
//
// THE ORDER LIVES IN MAIN (Review N1). Merge must stop the lane before committing, so nothing it
// writes afterwards is left behind (Review finding 1), and it must stop the lane only once nothing
// can refuse: a refused merge (another lane in the worktree, a dirty source repo, a missing branch)
// used to stop the lane for nothing. Only main can do both in one step, so the panel passes its
// lane's id and main runs refusals, then the stop, then the commit, then the merge
// (`mergeBranch` in electron/src/main/worktree.ts). Discard is the same.

import type { WorktreeStatus } from '../../shared/types'
import { checkoutsText } from '../../shared/checkouts'
import { submoduleCommitsText } from '../../shared/submodule-commits'

export interface LaneMergeCalls {
  merge: (path: string, sourceRoot: string, branch: string, baseBranch: string, ownTerminalId?: string, commitMessage?: string) => Promise<{ ok: boolean; message?: string }>
  discard: (path: string, sourceRoot: string, branch: string, ownTerminalId?: string) => Promise<{ ok: boolean; message?: string; error?: string }>
}

export interface LaneRef {
  worktreePath: string
  sourceRoot: string
  branch: string
  /** The lane this panel reviews, and whether its process is still running. */
  terminalId?: string
  laneRunning: boolean
}

export type StepResult = { ok: true; message?: string } | { ok: false; error: string }

/** The lane's id goes to main only while it runs: main stops that terminal, after its refusals. */
const ownId = (lane: LaneRef) => (lane.laneRunning ? lane.terminalId : undefined)

export async function mergeLane(calls: LaneMergeCalls, lane: LaneRef, baseBranch: string, commitMessage: string): Promise<StepResult> {
  const r = await calls.merge(lane.worktreePath, lane.sourceRoot, lane.branch, baseBranch, ownId(lane), commitMessage)
  return r.ok ? { ok: true, message: r.message } : { ok: false, error: r.message || 'Merge failed' }
}

export async function discardLane(calls: LaneMergeCalls, lane: LaneRef): Promise<StepResult> {
  const r = await calls.discard(lane.worktreePath, lane.sourceRoot, lane.branch, ownId(lane))
  return r.ok ? { ok: true, message: r.message } : { ok: false, error: r.error || 'Discard failed' }
}

/** What the worktree holds besides the branch, as the confirmation says it. `status` is null until git
 *  has answered, and 'unknown' when it did not. */
function alsoLost(status: WorktreeStatus | null | 'unknown'): string {
  if (status === null) return ' Uncommitted files in it are lost too.'
  if (status === 'unknown') return ' Uncommitted files in it are lost too; git could not say whether there are\u00a0any.'
  const parts: string[] = []
  if (status.changes) parts.push(`${status.changes} uncommitted file${status.changes === 1 ? '' : 's'}`)
  if (status.submoduleCommits) parts.push(submoduleCommitsText(status.submoduleCommits))
  return (parts.length ? ` Also lost: ${parts.join(', and ')}.` : '')
    + (status.submoduleCommits === null ? ' Git could not say whether its submodules have commits that are on no\u00a0remote.' : '')
}

/** What is known about other checkouts in the worktree. Discard asks for it when it is pressed; until the
 *  answer is there the confirmation says that it is missing. */
function checkoutsInside(status: WorktreeStatus | null | 'unknown'): string {
  if (status === 'unknown') return ' Operator could not check whether another checkout is inside\u00a0it.'
  const inside = status?.inside
  if (!inside) return ' Operator has not checked yet whether another checkout is inside\u00a0it.'
  if (inside.blocked) return ` Discard will refuse, because ${inside.blocked}.`
  return (inside.checkouts ? ` Also deleted: ${checkoutsText(inside.checkouts)}, with no changes and no commits of ${inside.checkouts.length === 1 ? 'its' : 'their'}\u00a0own.` : '')
    + (inside.changedCheckouts ? ` Also deleted: ${checkoutsText([], inside.changedCheckouts)}.` : '')
    + (inside.unchecked ? ` Operator could not check whether another checkout is inside it (${inside.unchecked}); one would be deleted with\u00a0it.` : '')
}

/** The confirmation Discard shows first: it deletes the branch and what is in the worktree, and the
 *  lane may be running. */
export function discardConfirmText(branch: string, laneRunning: boolean, status: WorktreeStatus | null | 'unknown'): string {
  return `Delete branch ${branch} and its worktree? Commits only on that branch are lost.`
    + alsoLost(status)
    + checkoutsInside(status)
    + (laneRunning ? ' The lane is still running; it will be stopped once nothing refuses the discard.' : '')
}
