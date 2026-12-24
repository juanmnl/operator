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

const baseName = (p: string): string => p.replace(/\/+$/, '').split('/').pop() ?? ''
const parentName = (p: string): string => baseName(p.replace(/\/+$/, '').split('/').slice(0, -1).join('/'))

/** The name each project is shown by, keyed by id. Two projects with the same display name get
 *  their parent folder in brackets ("mantel (clients)"), and their whole path when the parent
 *  folders match too, so a row or a header never names two projects the same way. */
export function projectLabels(projects: readonly NamedProject[]): Map<string, string> {
  const out = new Map<string, string>()
  const byName = new Map<string, NamedProject[]>()
  for (const p of projects) {
    const name = (p.name || baseName(p.path ?? '') || p.id).trim()
    byName.set(name, [...(byName.get(name) ?? []), p])
  }
  for (const [name, same] of byName) {
    if (same.length === 1) { out.set(same[0].id, name); continue }
    const parents = same.map((p) => parentName(p.path ?? ''))
    const parentsDiffer = new Set(parents).size === same.length && parents.every(Boolean)
    same.forEach((p, i) => {
      const hint = parentsDiffer ? parents[i] : (p.path || p.id)
      out.set(p.id, `${name} (${hint})`)
    })
  }
  return out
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
