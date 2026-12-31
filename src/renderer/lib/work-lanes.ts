// THE WORK TAB'S LANES: the project's roster as columns, each with what its lane is doing now.
// Pure. A column is a role, so a restarted lane and several lanes of one role are one column.

import type { WorkLane } from './work-graph'

export interface WorkLaneRow extends WorkLane {
  /** An open lane of the role, for "Open lane": the one that asks, else the first. Null: none open. */
  terminalId: string | null
  /** How many lanes of the role are open. */
  open: number
}

interface RoleLike { id: string; name: string; accent?: string }
interface TabLike { id: string; projectId?: string; roleId?: string; ended?: boolean }
interface SessionLike { terminalId?: string; phase?: string; startupScreen?: boolean }

const BUSY = ['running', 'compacting']
/** A lane that waits on the person: a question, an approval or a startup screen. */
const asks = (s: SessionLike | undefined) => !!s && (s.phase === 'asking' || s.phase === 'approval' || !!s.startupScreen)

/** One row a role of the roster, the Operator lane's role first, then the roster's order. */
export function workLanesOf(roster: readonly RoleLike[], coordinator: string, projectId: string, tabs: readonly TabLike[], sessions: readonly SessionLike[]): WorkLaneRow[] {
  const roles = [...roster].sort((a, b) => Number(b.id === coordinator) - Number(a.id === coordinator))
  return roles.map((role) => {
    const open = tabs.filter((t) => t.projectId === projectId && t.roleId === role.id && !t.ended)
    const live = open.map((t) => ({ t, s: sessions.find((s) => s.terminalId === t.id) }))
    const asking = live.find((x) => asks(x.s))
    const busy = live.find((x) => BUSY.includes(x.s?.phase ?? ''))
    return {
      roleId: role.id, name: role.name, accent: role.accent,
      phase: asking?.s?.phase ?? busy?.s?.phase ?? live.find((x) => x.s?.phase)?.s?.phase,
      needsYou: !!asking,
      terminalId: (asking ?? live[0])?.t.id ?? null,
      open: open.length,
    }
  })
}
