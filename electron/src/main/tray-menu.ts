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
//     5 your turn                     with more than ten lanes, a project's lanes between turns are
//                                     one row: it shows the app on the first of them
//
// NO SUBMENU ANYWHERE. Electron reports a tray menu's submenu closing with the same
// `menu-will-close` event as the menu itself, while the menu is still open (Electron 43.4.1,
// `electron_menu_controller.mm` `menuDidClose`). tray.ts holds updates until the menu closes, and
// with a submenu it could not tell which close it was given: the open menu was replaced and the
// rows on screen stopped answering clicks. Without one, a close is always the menu's own.
//
// A lane is listed ONCE: one in "Needs you" is not repeated under its project.
import { NAME_SEP, folderName, phaseWord, projectLabelParts, worktreeProjectName } from '../../../src/shared/lane-names'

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
  /** Several lanes of one project between turns, as one row. It shows the app on the first of
   *  them that is still open at the click, where the rail lists the others. `laneKeys` are the tab
   *  keys of ALL of them, in row order: the menu can stay open while the first lane ends, and a
   *  lane may have no key at all. `title` is the row's tooltip. */
  | { kind: 'fold'; label: string; title: string; count: number; terminalId: string; laneKeys: string[] }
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

/** Lane rows the menu shows in full. With more than this, each project's lanes between turns
 *  become one row. Ten rows, their headers and the two fixed items fit a 13-inch screen's menu
 *  without scrolling.
 *
 *  WHY ONE ROW AND NOT ALL OF THEM, now that there is no submenu to put them in: the menu is opened
 *  to see what is working and what needs the person, and those lanes are never folded. A lane
 *  between turns asks for nothing. Listing every one is the 18-row menu this replaced. The row is
 *  not a dead count either: choosing it shows the app on the first of those lanes, in that project,
 *  where the rail lists the rest one click away. */
export const FULL_ROWS_MAX = 10
/** A project folds its quiet lanes only when it has at least this many: a row standing for one
 *  lane is longer to read than the lane's own row and saves nothing. */
export const FOLD_MIN = 2
/** Menu items are one line and are never wrapped, so a long name is cut here instead. Only the
 *  project's NAME is cut: what tells two projects of the same name apart is kept whole, because a
 *  cut there is how two headers came to read the same. */
export const PROJECT_MAX = 32
export const ROLE_MAX = 24

/** One line, cut to `max` characters IN THE MIDDLE, keeping the start and the end. A project's
 *  name is cut this way because names of one family differ at the end
 *  (`customer-portal-redesign-2026-web-app`, `…-web-api`), and a cut at the end gave both the same
 *  header. */
export const clipMiddle = (s: unknown, max: number): string => {
  const chars = [...(typeof s === 'string' ? s : '').replace(/\s+/g, ' ').trim()]
  if (chars.length <= max) return chars.join('')
  const tail = Math.floor((max - 1) / 2)
  const head = max - 1 - tail
  return `${chars.slice(0, head).join('')}…${chars.slice(chars.length - tail).join('')}`
}

/** One line, cut to `max` characters. Anything but text (a damaged projects.json can hold a role
 *  with no name) is the empty string, never a throw: this runs on every session update. */
const clip = (s: unknown, max: number): string => {
  const chars = [...(typeof s === 'string' ? s : '').replace(/\s+/g, ' ').trim()]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('')
}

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
  // One entry of projects.json that is not a project (no id) is skipped, not allowed to stop the menu.
  projects = projects.filter((p) => !!p && typeof p.id === 'string')
  const labels = projectLabelParts(projects)
  const projectIndex = new Map(projects.map((p, i) => [p.id, i]))
  // A long name is cut in the middle (`clipMiddle`). Two DIFFERENT names can still be cut to the
  // same text when they differ only in the part that was cut out; those are shown whole.
  const cutNames = new Map(projects.map((p) => [p.id, clipMiddle(labels.get(p.id)?.name ?? p.name, PROJECT_MAX) || p.id]))
  const fullNames = new Map(projects.map((p) => [p.id, clip(labels.get(p.id)?.name ?? p.name, Number.MAX_SAFE_INTEGER) || p.id]))
  const cutUse = new Map<string, Set<string>>()
  for (const p of projects) cutUse.set(cutNames.get(p.id)!, (cutUse.get(cutNames.get(p.id)!) ?? new Set()).add(fullNames.get(p.id)!))
  const projectLabel = (p: TrayProject): string => {
    const l = labels.get(p.id)
    const cut = cutNames.get(p.id)!
    const name = (cutUse.get(cut)?.size ?? 0) > 1 ? fullNames.get(p.id)! : cut
    return l?.hint ? `${name} (${l.hint})` : name
  }

  // Name every lane: its project (by id; a lane with none is grouped by its folder, a worktree by
  // the project part of its folder) and its role.
  const named: Named[] = lanes.map((lane) => {
    const project = lane.projectId ? projects.find((p) => p.id === lane.projectId) : undefined
    const folder = worktreeProjectName(lane.cwd) ?? (folderName(lane.cwd) || lane.cwd)
    const roster = Array.isArray(project?.roster) ? project.roster : []
    const roleIndex = roster.findIndex((r) => !!r && r.id === lane.roleId)
    return {
      lane,
      groupId: project ? `p:${project.id}` : `f:${folder}`,
      project: project ? projectLabel(project) : clipMiddle(folder, PROJECT_MAX),
      // A role the roster has no name for is shown by its id.
      role: lane.roleId ? clip(roleIndex >= 0 ? roster[roleIndex].name : '', ROLE_MAX) || clip(lane.roleId, ROLE_MAX) : 'Session',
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
    if (folded) {
      const first = quietOnes[0].lane
      rows.push({
        kind: 'fold',
        label: foldLabel(quietOnes.map((n) => n.lane.phase)),
        title: `Show ${members[0].project} in Operator`,
        count: quietOnes.length,
        terminalId: first.terminalId,
        laneKeys: quietOnes.flatMap((n) => (n.lane.laneKey ? [n.lane.laneKey] : [])),
      })
    }
  }
  return { rows, needsYou: needs.length }
}

/** Two models with the same key draw the same menu, so the menu is rebuilt only when this changes. */
export const modelKey = (m: TrayModel): string => JSON.stringify(m)
