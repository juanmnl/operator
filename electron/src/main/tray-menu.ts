// WHAT THE MENU BAR MENU SHOWS, as data. Pure: no Electron here, so every rule below is tested
// without a tray (tray-menu.test.ts). tray.ts turns the model into native menu items.
//
// The menu was one flat row per lane, labelled with the lane's folder and its raw phase: four rows
// reading "mantel · waiting", and a worktree lane shown as "enfant-terrible-e2b1c0 · waiting". The
// rows could not be told apart and nothing said which lane needed the person.
//
//   Needs you                         lanes asking a question or waiting for an approval, first,
//     mantel · Review · asking you    each with its project and role
//   ─────
//   mantel                            then one section per project, headed by its display name,
//     Operator · your turn            one row per lane: role and the rail's word for its state
//     Code · running
//   operator
//     2 your turn, 3 idle  ▸          lanes between turns fold into one submenu when the menu is long
//
// A lane is listed ONCE: one in "Needs you" is not repeated under its project.
import { NAME_SEP, phaseWord, projectLabels, worktreeProjectName } from '../../../src/shared/lane-names'

/** One live lane: `Transcript.liveLanes` for the phase, `TerminalManager.liveLanes` for the rest. */
export interface TrayLane {
  terminalId: string
  /** The renderer's tab key, which a click opens the lane by. Absent for a pty that is not a lane tab. */
  laneKey?: string
  projectId?: string
  roleId?: string
  cwd: string
  phase: string
}

/** What the menu reads of a project (`projects.json`). */
export interface TrayProject { id: string; name: string; path?: string; roster?: ReadonlyArray<{ id: string; name: string }> }

export interface TrayLaneRow { kind: 'lane'; label: string; terminalId: string; laneKey?: string }
export type TrayRow =
  | { kind: 'header'; label: string }
  | TrayLaneRow
  /** Several lanes between turns, folded into a submenu. */
  | { kind: 'fold'; label: string; lanes: TrayLaneRow[] }
  | { kind: 'separator' }
  | { kind: 'empty'; label: string }

export interface TrayModel {
  rows: TrayRow[]
  /** Lanes asking or waiting for an approval: the rows of the "Needs you" section. */
  needsYou: number
}

/** The phases that stop a lane until the person acts. The same two the tray icon flashes for
 *  (tray-anim `aggregateState`). */
export const needsUser = (phase: string): boolean => phase === 'asking' || phase === 'approval'
/** Between turns: nothing is running and nothing is asked. */
const quiet = (phase: string): boolean => phase === 'waiting' || phase === 'idle'

/** Lane rows the menu shows in full. With more than this, each project's lanes between turns fold
 *  into one submenu row. Ten rows, their headers and the two fixed items fit a 13-inch screen's
 *  menu without scrolling. */
export const FULL_ROWS_MAX = 10
/** A project folds its quiet lanes only when it has at least this many: a submenu holding one lane
 *  takes the same row and costs a second click. */
export const FOLD_MIN = 2
/** Menu items are one line and are never wrapped, so a long name is cut here instead. */
export const PROJECT_MAX = 32
export const ROLE_MAX = 24

const clip = (s: string, max: number): string => {
  const chars = [...s.replace(/\s+/g, ' ').trim()]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('')
}

const baseName = (p: string): string => p.replace(/\/+$/, '').split('/').pop() ?? ''

/** "3 your turn, 1 idle": the fold row's label, in the rail's words and its order. */
function foldLabel(phases: string[]): string {
  const parts: string[] = []
  for (const phase of ['waiting', 'idle']) {
    const n = phases.filter((p) => p === phase).length
    if (n) parts.push(`${n} ${phaseWord(phase)}`)
  }
  return parts.join(', ')
}

interface Named { lane: TrayLane; groupId: string; project: string; role: string; order: number }

/** The menu's rows for these lanes. Stable: the same lanes in any order give the same rows. */
export function trayModel(lanes: readonly TrayLane[], projects: readonly TrayProject[]): TrayModel {
  if (!lanes.length) return { rows: [{ kind: 'empty', label: 'No lanes running' }], needsYou: 0 }
  const labels = projectLabels(projects)
  const projectIndex = new Map(projects.map((p, i) => [p.id, i]))

  // Name every lane: its project (by id; a lane with none is grouped by its folder, a worktree by
  // the project part of its folder) and its role.
  const named: Named[] = lanes.map((lane) => {
    const project = lane.projectId ? projects.find((p) => p.id === lane.projectId) : undefined
    const folder = worktreeProjectName(lane.cwd) ?? (baseName(lane.cwd) || lane.cwd)
    const roleIndex = project?.roster?.findIndex((r) => r.id === lane.roleId) ?? -1
    return {
      lane,
      groupId: project ? `p:${project.id}` : `f:${folder}`,
      project: clip(project ? labels.get(project.id) ?? project.name : folder, PROJECT_MAX),
      role: clip(lane.roleId ? (roleIndex >= 0 ? project!.roster![roleIndex].name : lane.roleId) : 'Session', ROLE_MAX),
      // Roster order, then lanes with no role.
      order: roleIndex >= 0 ? roleIndex : Number.MAX_SAFE_INTEGER,
    }
  })
  // Projects in the order of projects.json, then folders with no project, by name.
  const groupOrder = (n: Named): [number, string] =>
    [n.lane.projectId !== undefined && projectIndex.has(n.lane.projectId) ? projectIndex.get(n.lane.projectId)! : Number.MAX_SAFE_INTEGER, n.project]
  named.sort((a, b) => {
    const [ai, an] = groupOrder(a), [bi, bn] = groupOrder(b)
    return ai - bi || an.localeCompare(bn) || a.groupId.localeCompare(b.groupId)
      || a.order - b.order || a.role.localeCompare(b.role) || a.lane.terminalId.localeCompare(b.lane.terminalId)
  })
  // Two lanes of one project with the same name (two with no role, or one role launched twice) are
  // numbered, so no two rows of a project read the same.
  const seen = new Map<string, number>()
  const total = new Map<string, number>()
  for (const n of named) total.set(`${n.groupId}\u0000${n.role}`, (total.get(`${n.groupId}\u0000${n.role}`) ?? 0) + 1)
  for (const n of named) {
    const k = `${n.groupId}\u0000${n.role}`
    if ((total.get(k) ?? 0) < 2) continue
    const i = (seen.get(k) ?? 0) + 1
    seen.set(k, i)
    n.role = `${n.role} ${i}`
  }

  const row = (n: Named, withProject: boolean): TrayLaneRow => ({
    kind: 'lane',
    label: `${withProject ? `${n.project}${NAME_SEP}` : ''}${n.role}${NAME_SEP}${phaseWord(n.lane.phase)}`,
    terminalId: n.lane.terminalId,
    ...(n.lane.laneKey ? { laneKey: n.lane.laneKey } : {}),
  })

  const needs = named.filter((n) => needsUser(n.lane.phase))
  const rest = named.filter((n) => !needsUser(n.lane.phase))
  const fold = named.length > FULL_ROWS_MAX

  const rows: TrayRow[] = []
  if (needs.length) {
    rows.push({ kind: 'header', label: 'Needs you' }, ...needs.map((n) => row(n, true)))
  }
  const groups = new Map<string, Named[]>()
  for (const n of rest) groups.set(n.groupId, [...(groups.get(n.groupId) ?? []), n])
  for (const members of groups.values()) {
    if (rows.length) rows.push({ kind: 'separator' })
    rows.push({ kind: 'header', label: members[0].project })
    const quietOnes = members.filter((n) => quiet(n.lane.phase))
    const folded = fold && quietOnes.length >= FOLD_MIN
    for (const n of members) if (!folded || !quiet(n.lane.phase)) rows.push(row(n, false))
    if (folded) rows.push({ kind: 'fold', label: foldLabel(quietOnes.map((n) => n.lane.phase)), lanes: quietOnes.map((n) => row(n, false)) })
  }
  return { rows, needsYou: needs.length }
}

/** Two models with the same key draw the same menu, so the menu is rebuilt only when this changes. */
export const modelKey = (m: TrayModel): string => JSON.stringify(m)
