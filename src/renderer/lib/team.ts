import type { EffortLevel, Role } from '../../shared/types'
import { EFFORT_LEVELS } from './effort'

// THE APP'S TEAM: one definition of each role, owned by the app and used by every project.
//
// A role's charter, model, effort, worktree and remote settings are defined once here. A project's
// roster says which roles it uses, and a field set on a roster entry overrides the team for that
// project only; an absent field inherits. That is two places, not three: the built-in roles are
// only the starting values of this team, never a separate layer a person has to reason about.
//
// Before this, each project held its own copy of every charter, so changing how Code works meant
// editing it once per project.
//
// This module holds the state and the pure merge. It does not import lib/roster (roster imports
// it), so the built-in roles are passed in.

/** What the team may change on a built-in role. `id` is fixed: dispatches address lanes by it. */
export type TeamRolePatch = Partial<Pick<Role, 'name' | 'model' | 'effort' | 'useWorktree' | 'remoteControl' | 'prompt' | 'accent'>>

export interface TeamState {
  /** Changes to built-in roles, by role id. A field that is absent keeps the built-in value. */
  roles: Record<string, TeamRolePatch>
  /** Roles the user added. Whole definitions. */
  custom: Role[]
}

export const EMPTY_TEAM: TeamState = { roles: {}, custom: [] }
const STORAGE_KEY = 'operator.team'
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/

function coercePatch(raw: unknown): TeamRolePatch {
  const r = (raw ?? {}) as Record<string, unknown>
  const out: TeamRolePatch = {}
  if (typeof r.name === 'string' && r.name.trim()) out.name = r.name.trim().slice(0, 40)
  if (typeof r.model === 'string' && r.model.trim()) out.model = r.model.trim()
  if (typeof r.effort === 'string' && (EFFORT_LEVELS as ReadonlyArray<string>).includes(r.effort)) out.effort = r.effort as EffortLevel
  if (typeof r.useWorktree === 'boolean') out.useWorktree = r.useWorktree
  if (typeof r.remoteControl === 'boolean') out.remoteControl = r.remoteControl
  if (typeof r.prompt === 'string') out.prompt = r.prompt
  if (typeof r.accent === 'string' && r.accent.trim()) out.accent = r.accent.trim()
  return out
}

/** What is on disk, made safe to use. Unknown fields and malformed entries are dropped. */
export function coerceTeam(raw: unknown): TeamState {
  const r = (raw ?? {}) as Partial<TeamState>
  const roles: Record<string, TeamRolePatch> = {}
  if (r.roles && typeof r.roles === 'object' && !Array.isArray(r.roles)) {
    for (const [id, patch] of Object.entries(r.roles)) {
      const p = coercePatch(patch)
      if (ID_RE.test(id) && Object.keys(p).length) roles[id] = p
    }
  }
  const custom: Role[] = []
  const seen = new Set<string>()
  for (const c of Array.isArray(r.custom) ? r.custom : []) {
    const id = (c as Role | undefined)?.id
    if (typeof id !== 'string' || !ID_RE.test(id) || seen.has(id)) continue
    const p = coercePatch(c)
    if (!p.name) continue
    seen.add(id)
    custom.push({ id, name: p.name, ...p })
  }
  return { roles, custom }
}

/** The team as a list of roles: built-ins with the team's changes, then the added roles. A custom
 *  role whose id matches a built-in is ignored, so a built-in can never be shadowed. */
export function applyTeam(builtIns: Role[], team: TeamState): Role[] {
  const ids = new Set(builtIns.map((b) => b.id))
  return [
    ...builtIns.map((b) => ({ ...b, ...(team.roles[b.id] ?? {}) })),
    ...team.custom.filter((c) => !ids.has(c.id)).map((c) => ({ ...c })),
  ]
}

/** Change a team role. For a built-in, a value equal to the built-in's removes the override, so
 *  "reset" and "set it back by hand" end in the same state. */
export function patchTeamRole(team: TeamState, builtIns: Role[], id: string, patch: TeamRolePatch): TeamState {
  const builtIn = builtIns.find((b) => b.id === id)
  if (!builtIn) {
    return { ...team, custom: team.custom.map((c) => (c.id === id ? { ...c, ...coercePatch({ ...c, ...patch }) } : c)) }
  }
  const next: Record<string, unknown> = { ...(team.roles[id] ?? {}), ...patch }
  for (const k of Object.keys(next)) {
    if (next[k] === undefined || next[k] === (builtIn as unknown as Record<string, unknown>)[k]) delete next[k]
  }
  const roles = { ...team.roles }
  if (Object.keys(next).length) roles[id] = next as TeamRolePatch
  else delete roles[id]
  return { ...team, roles }
}

export function resetTeamRole(team: TeamState, id: string): TeamState {
  if (!team.roles[id]) return team
  const roles = { ...team.roles }
  delete roles[id]
  return { ...team, roles }
}

/** An id for a new role, from its name: lowercase words joined by `-`, unique among `taken`. */
export function teamRoleId(name: string, taken: string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'role'
  let id = base
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`
  return id
}

export function addTeamRole(team: TeamState, builtIns: Role[], name: string): { team: TeamState; id: string } | null {
  const clean = name.trim().slice(0, 40)
  if (!clean) return null
  const id = teamRoleId(clean, [...builtIns.map((b) => b.id), ...team.custom.map((c) => c.id), 'orchestrator'])
  return { id, team: { ...team, custom: [...team.custom, { id, name: clean, model: 'sonnet', effort: 'high', useWorktree: false, prompt: '' }] } }
}

export function removeTeamRole(team: TeamState, id: string): TeamState {
  return { ...team, custom: team.custom.filter((c) => c.id !== id) }
}

/** Which of a roster entry's settings differ from the team's role. Empty = it inherits everything. */
export function overriddenFields(role: Role, teamRole: Role | undefined): Array<keyof TeamRolePatch> {
  if (!teamRole) return []
  const keys: Array<keyof TeamRolePatch> = ['model', 'effort', 'useWorktree', 'remoteControl', 'prompt']
  return keys.filter((k) => role[k] !== undefined && role[k] !== teamRole[k])
}

// ── The live team ────────────────────────────────────────────────────────────────────────────
// Module state rather than React state because `rolePresets()` is called from plain functions (the
// launch resolver, the dispatch router) that have no component to read from.

function readStored(): TeamState {
  try { return coerceTeam(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')) } catch { return EMPTY_TEAM }
}

let current: TeamState = readStored()
const listeners = new Set<() => void>()

export const getTeam = (): TeamState => current
export function subscribeTeam(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/** Replace the team. `persist: false` is for hydrating from the file, which must not write back. */
export function setTeam(next: TeamState, opts: { persist?: boolean } = {}): void {
  current = coerceTeam(next)
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(current)) } catch { /* first paint falls back to the file */ }
  if (opts.persist !== false) window.operator?.saveTeam?.(current)
  for (const fn of listeners) fn()
}
