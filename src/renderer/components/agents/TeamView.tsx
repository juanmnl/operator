import { useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import type { EffortLevel, Project, Role } from '../../../shared/types'
import { ROSTER_MODELS, builtInRoles, isCoordinator, rolePresets } from '../../lib/roster'
import { EFFORT_OPTIONS } from '../../lib/effort'
import {
  addTeamRole, getTeam, overriddenFields, patchTeamRole, removeTeamRole, resetTeamRole, setTeam, subscribeTeam,
  type TeamRolePatch,
} from '../../lib/team'

// THE TEAM PAGE: the one place a role is defined.
//
// Each role's charter, model, effort, worktree and remote setting is edited here and applies in
// every project. A project's Team tab keeps only what that project does differently. A change here
// reaches a lane the next time it launches; a running lane keeps what it started with.

const LABEL: CSSProperties = { fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--fg-muted)' }
const quiet: CSSProperties = {
  fontFamily: 'var(--font-body)', fontSize: 11, lineHeight: 1, color: 'var(--fg-muted)', cursor: 'pointer', outline: 'none',
  padding: '6px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', background: 'transparent', whiteSpace: 'nowrap',
}

function Choice<T extends string>({ label, options, value, onChange, disabled }: {
  label: string; options: ReadonlyArray<{ id: T; label: string }>; value: T; onChange: (id: T) => void; disabled?: string
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-5)', minHeight: 28 }}>
      <span style={{ ...LABEL, width: 84, flexShrink: 0 }}>{label}</span>
      {disabled ? (
        <span style={{ fontSize: 11, color: 'var(--fg-muted)' }}>{disabled}</span>
      ) : (
        <div role="radiogroup" aria-label={label} style={{ display: 'flex', gap: 'var(--sp-1)', padding: 2, borderRadius: 'var(--radius-sm)', background: 'var(--overlay-subtle)' }}>
          {options.map((o) => {
            const on = o.id === value
            return (
              <button key={o.id} role="radio" aria-checked={on} onClick={() => onChange(o.id)} style={{
                fontFamily: 'var(--font-mono)', fontSize: 11, lineHeight: 1, padding: '5px 9px', cursor: 'pointer', outline: 'none', border: 'none',
                borderRadius: 'var(--radius-xs)', background: on ? 'var(--bg-surface)' : 'transparent',
                color: on ? 'var(--fg)' : 'var(--fg-muted)', boxShadow: on ? 'inset 0 0 0 1px var(--border)' : 'none',
              }}>{o.label}</button>
            )
          })}
        </div>
      )}
    </div>
  )
}

const ON_OFF = [{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }] as const

export function TeamView({ projects }: { projects: Project[] }) {
  const team = useSyncExternalStore(subscribeTeam, getTeam)
  const builtIns = builtInRoles()
  const roles = rolePresets()
  const [selectedId, setSelectedId] = useState<string>(roles[0]?.id ?? '')
  const [newName, setNewName] = useState('')
  const role = roles.find((r) => r.id === selectedId) ?? roles[0]
  const builtIn = role ? builtIns.find((b) => b.id === role.id) : undefined
  const changed = role ? Object.keys(team.roles[role.id] ?? {}) : []

  const patch = (p: TeamRolePatch) => { if (role) setTeam(patchTeamRole(team, builtIns, role.id, p)) }

  // Where the role is used, and where a project does something different with it.
  const usage = (r: Role) => {
    const using = projects.filter((p) => (p.roster ?? []).some((x) => x.id === r.id))
    const differing = using.filter((p) => overriddenFields((p.roster ?? []).find((x) => x.id === r.id)!, r).length > 0)
    return { using, differing }
  }

  const add = () => {
    const made = addTeamRole(team, builtIns, newName)
    if (!made) return
    setTeam(made.team)
    setSelectedId(made.id)
    setNewName('')
  }

  return (
    <div data-team-view style={{ display: 'grid', gridTemplateColumns: '260px minmax(0, 1fr)', gap: 'var(--sp-7)', alignItems: 'start' }}>
      {/* The roles. */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-1)' }}>
        {roles.map((r) => {
          const on = r.id === role?.id
          const { using, differing } = usage(r)
          return (
            <button key={r.id} data-team-role={r.id} onClick={() => setSelectedId(r.id)} style={{
              display: 'flex', alignItems: 'center', gap: 'var(--sp-4)', padding: '8px 10px', textAlign: 'left', cursor: 'pointer', outline: 'none',
              border: 'none', borderRadius: 'var(--radius-sm)', background: on ? 'var(--overlay-subtle)' : 'transparent',
            }}>
              <span aria-hidden style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: r.accent ?? 'var(--fg-muted)' }} />
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--fg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span>
                <span style={{ display: 'block', marginTop: 3, fontSize: 11, color: 'var(--fg-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {using.length === 0 ? 'not in a project yet' : `${using.length} ${using.length === 1 ? 'project' : 'projects'}`}
                  {differing.length > 0 ? `, ${differing.length} with changes` : ''}
                </span>
              </span>
            </button>
          )
        })}
        <div style={{ display: 'flex', gap: 'var(--sp-3)', marginTop: 'var(--sp-5)' }}>
          <input
            aria-label="Name of a new role"
            placeholder="New role name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') add() }}
            style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--fg)', padding: '6px 9px', outline: 'none', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', background: 'var(--bg-surface)' }}
          />
          <button style={{ ...quiet, color: newName.trim() ? 'var(--fg)' : 'var(--fg-muted)' }} disabled={!newName.trim()} onClick={add}>Add</button>
        </div>
      </div>

      {/* The selected role. */}
      {role && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-5)', padding: 'var(--sp-6)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)', background: 'var(--bg-surface)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-4)' }}>
            <input
              aria-label="Role name"
              value={role.name}
              onChange={(e) => patch({ name: e.target.value })}
              style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-body)', fontSize: 15, fontWeight: 600, color: 'var(--fg)', padding: '4px 6px', marginLeft: -6, outline: 'none', borderRadius: 'var(--radius-sm)', border: '1px solid transparent', background: 'transparent' }}
            />
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--fg-muted)' }} title="The id a dispatch addresses. It does not change when the role is renamed.">id: {role.id}</span>
            {builtIn
              ? changed.length > 0 && <button style={quiet} onClick={() => setTeam(resetTeamRole(team, role.id))} title="Return this role to the values Operator ships with">Reset</button>
              : <button style={{ ...quiet, color: 'var(--color-error)' }} onClick={() => { setTeam(removeTeamRole(team, role.id)); setSelectedId(roles[0]?.id ?? '') }} title="Remove this role from the team. Lanes already in projects keep working with their own settings.">Remove</button>}
          </div>

          <Choice label="Model" options={ROSTER_MODELS.map((m) => ({ id: m.id, label: m.label }))} value={role.model ?? 'sonnet'} onChange={(id) => patch({ model: id })} />
          <Choice label="Effort" options={EFFORT_OPTIONS.map((e) => ({ id: e.id as EffortLevel, label: e.label }))} value={(role.effort ?? 'high') as EffortLevel} onChange={(id) => patch({ effort: id })} />
          <Choice label="Worktree" options={ON_OFF} value={role.useWorktree ? 'on' : 'off'} onChange={(id) => patch({ useWorktree: id === 'on' })}
            disabled={isCoordinator(role.id) ? 'The coordinator always runs in the repository itself.' : undefined} />
          <Choice label="Remote" options={ON_OFF} value={role.remoteControl ? 'on' : 'off'} onChange={(id) => patch({ remoteControl: id === 'on' })} />

          <Field label="Charter" hint="How this role works. Added to the lane's system prompt when it launches.">
            <textarea
              // Keyed by role so switching roles swaps the text; saved on blur so typing does not
              // write the team file on every key.
              key={`${role.id}:${role.prompt ?? ''}`}
              aria-label="Charter"
              defaultValue={role.prompt ?? ''}
              onBlur={(e) => { if (e.target.value !== (role.prompt ?? '')) patch({ prompt: e.target.value }) }}
              rows={10}
              style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical', fontFamily: 'var(--font-body)', fontSize: 12, lineHeight: 1.55, color: 'var(--fg)', background: 'var(--bg-terminal)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '9px 11px', outline: 'none' }}
            />
          </Field>

          {(() => {
            const { using, differing } = usage(role)
            return (
              <p style={{ fontSize: 11, lineHeight: 1.5, color: 'var(--fg-muted)' }}>
                {using.length === 0
                  ? 'No project uses this role yet. A coordinator can start it in any project by dispatching to its id.'
                  : `Used in ${using.map((p) => p.name).join(', ')}.`}
                {differing.length > 0 && ` ${differing.map((p) => p.name).join(', ')} ${differing.length === 1 ? 'sets' : 'set'} something different for it, on ${differing.length === 1 ? 'its' : 'their'} Team tab.`}
                {' '}Changes apply the next time a lane launches.
              </p>
            )
          })()}
        </div>
      )}
    </div>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-3)' }}>
      <span data-team-field style={LABEL}>{label}</span>
      {hint && <span data-team-hint style={{ fontSize: 11, color: 'var(--fg-muted)' }}>{hint}</span>}
      {children}
    </div>
  )
}
