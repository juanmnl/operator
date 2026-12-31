// THE WORK TAB'S LANES: the project's roster as columns, each with the lanes of its role that are
// open now. Pure. A column is a role, so a restarted lane and several lanes of one role share one.

import { needsYouKind, type NeedsYouKind } from './needs-you'
import type { WorkAsk, WorkLane, WorkLaneOpen } from './work-graph'

export interface WorkLaneRow extends WorkLane {
  lanes: WorkLaneOpen[]
  /** An open lane of the role, for "Open lane" when a node names none: the one that asks, else
   *  the first. Null: none is open. */
  terminalId: string | null
  /** How many lanes of the role are open. */
  open: number
}

interface RoleLike { id: string; name: string; accent?: string }
interface TabLike { id: string; projectId?: string; roleId?: string; ended?: boolean }
interface SessionLike { terminalId?: string; status?: 'active' | 'ended'; phase?: string; startupScreen?: boolean }

/** DOES A LANE WAIT ON THE USER, AS THE WORK TAB COUNTS IT? The app's own rule (lib/needs-you
 *  `needsYouKind`), less its two kinds that mean "a coordinator is between turns" (`decision`,
 *  `coordinator`). The tab is shown inside the Operator lane, which is between turns most of the
 *  time the user reads it, so counting those would keep Needs you at 1 or more. One rule, in one
 *  place. */
const COUNTED: ReadonlySet<NeedsYouKind> = new Set<NeedsYouKind>(['asking', 'approval', 'startup', 'stranded'])
export function laneAsks(kind: NeedsYouKind | null): WorkAsk | null {
  return kind && COUNTED.has(kind) ? (kind as WorkAsk) : null
}

/** What a lane that waits on the user waits for, after its name: "Code lane <words>". */
export const ASK_WORDS: Record<WorkAsk, string> = {
  asking: 'asks a\u00a0question',
  approval: 'waits for an\u00a0approval',
  startup: 'waits at a startup\u00a0screen',
  stranded: 'holds a message that was not\u00a0sent',
}

/** One row a role of the roster, the Operator lane's role first, then the roster's order.
 *  `claudeIdOf` gives a lane's Claude session id; `strandedOf` says whether its composer holds a
 *  message that was never sent. */
export function workLanesOf(
  roster: readonly RoleLike[], coordinator: string, projectId: string, tabs: readonly TabLike[], sessions: readonly SessionLike[],
  claudeIdOf: (terminalId: string) => string | undefined = () => undefined,
  strandedOf: (terminalId: string) => boolean = () => false,
): WorkLaneRow[] {
  const roles = [...roster].sort((a, b) => Number(b.id === coordinator) - Number(a.id === coordinator))
  return roles.map((role) => {
    const open = tabs.filter((t) => t.projectId === projectId && t.roleId === role.id && !t.ended)
    const lanes: WorkLaneOpen[] = open.map((t) => {
      const s = sessions.find((x) => x.terminalId === t.id)
      const asks = s ? laneAsks(needsYouKind({ status: s.status ?? 'active', phase: s.phase ?? '', roleId: role.id, startupScreen: s.startupScreen, stranded: strandedOf(t.id) })) : null
      return { terminalId: t.id, claudeSessionId: claudeIdOf(t.id), phase: s?.phase, asks }
    })
    return {
      roleId: role.id, name: role.name, accent: role.accent, lanes,
      terminalId: (lanes.find((l) => l.asks) ?? lanes[0])?.terminalId ?? null,
      open: lanes.length,
    }
  })
}
