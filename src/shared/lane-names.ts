// How a lane is named outside its own pane: in a toast, a macOS notification and the menu bar menu.
// Project first, role second. Shared by the renderer and main so the three places cannot disagree,
// and so the menu bar menu uses the same state words as the rail.

/** The rail's word for each phase (components/sidebar/SessionItem reads this table). */
export const PHASE_WORD: Readonly<Record<string, string>> = {
  running: 'running', compacting: 'compacting', waiting: 'your turn', asking: 'asking you',
  approval: 'waiting for approval',
  idle: 'idle', ended: 'ended', error: 'error',
}

/** The rail's word for a phase; an unknown phase is shown as it is. */
export const phaseWord = (phase: string): string => PHASE_WORD[phase] ?? phase

/** The separator between project, role and what happened. */
export const NAME_SEP = ' · '

export interface NamedProject { id: string; name: string; path?: string }

const segments = (p: string): string[] => p.split('/').filter(Boolean)
/** The last folder of a path: what a lane in a plain folder, with no project, is called. */
export const folderName = (p: string): string => segments(p).pop() ?? ''

export interface ProjectLabel {
  /** The project's display name. */
  name: string
  /** What tells it apart from another project of the same name; absent when the name is enough. */
  hint?: string
}

/** What tells apart projects that share a display name: the NEAREST FOLDER ABOVE THEM THAT DIFFERS.
 *
 *  `~/Developer/mantel` and `~/clients/mantel` give "Developer" and "clients". When the parent
 *  folders have the same name too (`~/work/acme/apps/mantel`, `~/work/beta/apps/mantel`) the next
 *  folder up is read, and so on: "acme" and "beta". The hint is one folder name, so it stays short
 *  and is never the cut-off start of a long path, which is how two headers came to read the same.
 *
 *  With three or more projects no single level may tell them all apart. Then the shortest run of
 *  parent folders that does is used ("acme/apps"). Projects with the same path, or with none, fall
 *  back to a short form of their id (`shortIds`). */
function hintsFor(same: readonly NamedProject[]): string[] {
  // Each project's folders above it, nearest first.
  const above = same.map((p) => segments(p.path ?? '').slice(0, -1).reverse())
  const distinct = (values: string[]): boolean => values.every(Boolean) && new Set(values).size === values.length
  const depth = Math.max(0, ...above.map((a) => a.length))
  for (let level = 0; level < depth; level++) {
    const names = above.map((a) => a[level] ?? '')
    if (distinct(names)) return names
  }
  for (let n = 2; n <= depth; n++) {
    const runs = above.map((a) => a.slice(0, n).reverse().join('/'))
    if (distinct(runs)) return runs
  }
  return shortIds(same.map((p) => p.id))
}

/** Ids short enough to read in brackets, and still different from each other. A project id is long
 *  (`mantel-250c18f0`, or a random string in an older file), and it is shown only when the paths
 *  tell nothing apart. The first six characters are used; when those match (ids that start with
 *  the same project name do), the last six; when those match too, the whole id. Stable: the same
 *  ids always give the same short forms. */
function shortIds(ids: readonly string[]): string[] {
  const distinct = (values: string[]): boolean => new Set(values).size === values.length
  const first = ids.map((id) => [...id].slice(0, 6).join(''))
  if (distinct(first)) return first
  const last = ids.map((id) => [...id].slice(-6).join(''))
  if (distinct(last)) return last
  return [...ids]
}

/** Each project's name and, for projects that share a name, what tells them apart. Keyed by id. */
export function projectLabelParts(projects: readonly NamedProject[]): Map<string, ProjectLabel> {
  const out = new Map<string, ProjectLabel>()
  const byName = new Map<string, NamedProject[]>()
  for (const p of projects) {
    // `name` is read from projects.json, which a person can edit: anything but text is no name.
    const given = typeof p.name === 'string' ? p.name.trim() : ''
    const name = given || folderName(typeof p.path === 'string' ? p.path : '') || p.id
    byName.set(name, [...(byName.get(name) ?? []), p])
  }
  for (const [name, same] of byName) {
    if (same.length === 1) { out.set(same[0].id, { name }); continue }
    const hints = hintsFor(same.map((p) => ({ ...p, path: typeof p.path === 'string' ? p.path : '' })))
    same.forEach((p, i) => out.set(p.id, { name, hint: hints[i] }))
  }
  return out
}

/** "mantel", or "mantel (clients)" when another project is called mantel too. */
export const projectLabelText = (l: ProjectLabel): string => l.hint ? `${l.name} (${l.hint})` : l.name

/** The name each project is shown by, keyed by id, so a row or a header never names two projects
 *  the same way (`projectLabelParts`). */
export function projectLabels(projects: readonly NamedProject[]): Map<string, string> {
  return new Map([...projectLabelParts(projects)].map(([id, l]) => [id, projectLabelText(l)]))
}

/** A worktree folder's name is `<project>-<up to 6 hex>` under a `worktrees/` folder
 *  (`~/.operator/worktrees/`, or the same folder of another OPERATOR_DIR). The suffix is not padded
 *  (worktree.ts `shortId`), so it can be shorter than six. The project part, or undefined when the
 *  path does not have that shape. */
export function worktreeProjectName(cwd: string | undefined): string | undefined {
  if (!cwd) return undefined
  const m = /\/worktrees\/([^/]+?)-[0-9a-f]{1,6}(?:\/|$)/.exec(cwd)
  return m ? m[1] : undefined
}

/** "project · role", or the project alone for something that is not about one lane. */
export function sourceLabel(source: { project: string; role?: string }): string {
  return source.role ? `${source.project}${NAME_SEP}${source.role}` : source.project
}

/** Bind the last two words with a non-breaking space, so a line that wraps never ends on a single
 *  word. Text of one or two words is returned as it is. */
export function bindLastWords(text: string): string {
  const t = text.trimEnd()
  const i = t.lastIndexOf(' ')
  if (i <= 0 || t.lastIndexOf(' ', i - 1) < 0) return text
  return `${t.slice(0, i)}\u00a0${t.slice(i + 1)}`
}
