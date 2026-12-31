// THE WORK TAB'S LANES: the project's roster as columns, each with the lanes of its role that are
// open now. Pure. A column is a role, so a restarted lane and several lanes of one role share one.

import { needsYouKind, NOTIFYING_KINDS, type NeedsYouKind } from './needs-you'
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

/** DOES A LANE WAIT ON THE USER, AS THE WORK TAB COUNTS IT? The kinds the app announces and counts
 *  on the Dock badge (lib/needs-you `NOTIFYING_KINDS`), so that the tab and the badge agree. That
 *  is `needsYouKind` less `coordinator`, which only means that a coordinator is between turns: the
 *  tab is shown inside the Operator lane, which is between turns most of the time the user reads
 *  it. `decision` (its turn ended on a question to the user) is counted. One rule, in one place. */
const COUNTED: ReadonlySet<NeedsYouKind> = NOTIFYING_KINDS
export function laneAsks(kind: NeedsYouKind | null): WorkAsk | null {
  return kind && COUNTED.has(kind) ? (kind as WorkAsk) : null
}

/** What a lane that waits on the user waits for, after its name: "Code lane <words>". */
export const ASK_WORDS: Record<WorkAsk, string> = {
  asking: 'asks a\u00a0question',
  approval: 'waits for an\u00a0approval',
  startup: 'waits at a startup\u00a0screen',
  stranded: 'holds a message that was not\u00a0sent',
  decision: 'ended its turn on a\u00a0question',
}

/** One row a role of the roster, the Operator lane's role first, then the roster's order.
 *  `claudeIdOf` gives a lane's Claude session id; `strandedOf` says whether its composer holds a
 *  message that was never sent; `decisionOf` gives the question a lane's last turn ended on
 *  (lib/needs-you `turnEndQuestion`), which only a coordinator between turns is asked for. */
export function workLanesOf(
  roster: readonly RoleLike[], coordinator: string, projectId: string, tabs: readonly TabLike[], sessions: readonly SessionLike[],
  claudeIdOf: (terminalId: string) => string | undefined = () => undefined,
  strandedOf: (terminalId: string) => boolean = () => false,
  decisionOf: (terminalId: string) => string | undefined = () => undefined,
): WorkLaneRow[] {
  const roles = [...roster].sort((a, b) => Number(b.id === coordinator) - Number(a.id === coordinator))
  return roles.map((role) => {
    const open = tabs.filter((t) => t.projectId === projectId && t.roleId === role.id && !t.ended)
    const lanes: WorkLaneOpen[] = open.map((t) => {
      const s = sessions.find((x) => x.terminalId === t.id)
      const asks = s ? laneAsks(needsYouKind({ status: s.status ?? 'active', phase: s.phase ?? '', roleId: role.id, startupScreen: s.startupScreen, stranded: strandedOf(t.id), decision: decisionOf(t.id) })) : null
      return { terminalId: t.id, claudeSessionId: claudeIdOf(t.id), phase: s?.phase, asks }
    })
    return {
      roleId: role.id, name: role.name, accent: role.accent, lanes,
      terminalId: (lanes.find((l) => l.asks) ?? lanes[0])?.terminalId ?? null,
      open: lanes.length,
    }
  })
}
