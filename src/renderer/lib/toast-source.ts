import { folderName, projectLabels, worktreeProjectName, type NamedProject } from '../../shared/lane-names'

// WHICH PROJECT AND LANE A TOAST IS FROM. Every toast says what it is about when it is pushed
// (`ToastAbout`), and the names are resolved here, at that moment, from the open tabs and the
// project list. Something about the whole app (an update, a tidy-up across projects) says `'app'`
// and gets no project: naming the project that happens to be open would be wrong.

/** What a toast is about. `'app'`: nothing narrower than Operator itself. Otherwise a project, and a
 *  lane of it when `roleId` or `terminalId` is given. `terminalId` is read first: the tab knows its
 *  own project and role. The other two are for a lane whose tab is already closed. */
export type ToastAbout = 'app' | { projectId?: string; roleId?: string; terminalId?: string }

export interface ToastSource {
  /** The project's display name; for a lane in a plain folder with no project, the folder's name. */
  project: string
  /** The lane's name as the rail shows it: a custom name, else its role, else what the rail calls a
   *  lane that has neither. Absent for a toast about the project as a whole. */
  role?: string
}

export interface SourceTab { id: string; key?: string; cwd?: string; projectId?: string; roleId?: string }
export interface SourceProject extends NamedProject { roster?: ReadonlyArray<{ id: string; name: string }> }

export interface ResolvedSource {
  source?: ToastSource
  /** The lane a click opens, by its tab's KEY. The key survives a restart of the lane and the
   *  terminal id does not, so a toast that stays on screen ("Show", "Let it continue") still finds
   *  its lane afterwards. Only for a tab that was open when the toast was pushed. */
  laneKey?: string
}

/** The source of a toast, and the lane a click on it opens.
 *
 *  THE SAME NAMES AS THE NOTIFICATION AND THE MENU BAR MENU (lib/needs-you, tray-menu):
 *  - the project by its display name, told apart from another of the same name;
 *  - a worktree lane by its project and role, never by its folder (`mantel-7f5340`): its tab
 *    carries the project id, and when that id matches no project the folder's project part is used;
 *  - a lane in a plain folder with no project by that folder's name, so "Restart failed" still
 *    says where;
 *  - the lane by the rail's name for it (`laneNameOf`: a custom name first, then the role), so one
 *    lane is not "mantel · Code" here and "mantel · My name" in a notification. */
export function resolveToastSource(
  about: ToastAbout,
  tabs: readonly SourceTab[],
  projects: readonly SourceProject[],
  laneNameOf: (terminalId: string) => string | undefined = () => undefined,
): ResolvedSource {
  if (about === 'app') return {}
  // By its terminal; failing that, the open tab of that project and role (the lane may have been
  // restarted since, with a new terminal id).
  const tab = (about.terminalId ? tabs.find((t) => t.id === about.terminalId) : undefined)
    ?? (about.projectId && about.roleId ? tabs.find((t) => t.projectId === about.projectId && t.roleId === about.roleId) : undefined)
  const projectId = tab?.projectId ?? about.projectId
  const roleId = tab?.roleId ?? about.roleId
  const project = projectId ? projects.find((p) => p.id === projectId) : undefined
  const projectName = project
    ? projectLabels(projects).get(project.id)
    : worktreeProjectName(tab?.cwd) ?? (tab?.cwd ? folderName(tab.cwd) : undefined)
  const laneKey = tab?.key
  // Nothing to name (no project, no open tab): say nothing rather than guess.
  if (!projectName) return { ...(laneKey ? { laneKey } : {}) }
  const rosterName = roleId ? project?.roster?.find((r) => r.id === roleId)?.name : undefined
  const role = (tab ? laneNameOf(tab.id) : undefined) || (roleId ? (typeof rosterName === 'string' && rosterName.trim() ? rosterName : roleId) : undefined)
  return { source: { project: projectName, ...(role ? { role } : {}) }, ...(laneKey ? { laneKey } : {}) }
}
