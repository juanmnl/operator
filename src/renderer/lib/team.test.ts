import { describe, it, expect, afterEach } from 'vitest'
import {
  EMPTY_TEAM, addTeamRole, applyTeam, coerceTeam, getTeam, overriddenFields, patchTeamRole, removeTeamRole,
  resetTeamRole, setTeam, teamRoleId,
} from './team'
import { builtInRoles, charterOf, orchestrationNote, presetFor, rolePresets } from './roster'
import { resolveAgentConfig, clearSeededRoleFields } from './model-config'
import type { Project, Role } from '../../shared/types'

const builtIns = builtInRoles()
const builtIn = (id: string) => builtIns.find((r) => r.id === id)!
afterEach(() => setTeam(EMPTY_TEAM, { persist: false }))

describe('the team as data', () => {
  it('with nothing changed, the team is the built-in roles', () => {
    expect(applyTeam(builtIns, EMPTY_TEAM)).toEqual(builtIns)
  })

  it('a change to a built-in role is stored as the difference only', () => {
    const t = patchTeamRole(EMPTY_TEAM, builtIns, 'code', { model: 'sonnet', effort: builtIn('code').effort })
    expect(t.roles).toEqual({ code: { model: 'sonnet' } })
    expect(applyTeam(builtIns, t).find((r) => r.id === 'code')).toMatchObject({ model: 'sonnet', prompt: builtIn('code').prompt })
  })

  it('setting a value back to the built-in removes the override, the same as Reset', () => {
    const t = patchTeamRole(EMPTY_TEAM, builtIns, 'code', { model: 'sonnet' })
    expect(patchTeamRole(t, builtIns, 'code', { model: builtIn('code').model })).toEqual(EMPTY_TEAM)
    expect(resetTeamRole(t, 'code')).toEqual(EMPTY_TEAM)
  })

  it('adds a role with an id from its name, never one a built-in or the legacy coordinator uses', () => {
    const made = addTeamRole(EMPTY_TEAM, builtIns, '  Docs writer ')!
    expect(made.id).toBe('docs-writer')
    expect(addTeamRole(made.team, builtIns, 'Docs writer')!.id).toBe('docs-writer-2')
    expect(addTeamRole(EMPTY_TEAM, builtIns, 'Code')!.id).toBe('code-2')
    expect(teamRoleId('Orchestrator', ['orchestrator'])).toBe('orchestrator-2')
    expect(addTeamRole(EMPTY_TEAM, builtIns, '   ')).toBeNull()
    expect(removeTeamRole(made.team, 'docs-writer')).toEqual(EMPTY_TEAM)
  })

  it('reads a damaged file as far as it is sound', () => {
    const t = coerceTeam({
      roles: { code: { model: 'sonnet', effort: 'ludicrous', bogus: 1 }, 'BAD ID': { model: 'opus' }, qa: {} },
      custom: [{ id: 'docs', name: 'Docs', effort: 'high' }, { id: 'docs', name: 'Again' }, { id: 'x' }, 'nope'],
    })
    expect(t).toEqual({ roles: { code: { model: 'sonnet' } }, custom: [{ id: 'docs', name: 'Docs', effort: 'high' }] })
    expect(coerceTeam(null)).toEqual(EMPTY_TEAM)
    expect(coerceTeam([])).toEqual(EMPTY_TEAM)
  })

  it('a custom role cannot shadow a built-in', () => {
    const roles = applyTeam(builtIns, { roles: {}, custom: [{ id: 'code', name: 'Impostor', model: 'haiku' }] })
    expect(roles.filter((r) => r.id === 'code')).toEqual([builtIn('code')])
  })

  it('says which of a lane\'s settings differ from the team', () => {
    const team = builtIn('code')
    expect(overriddenFields({ id: 'code', name: 'Code' }, team)).toEqual([])
    expect(overriddenFields({ id: 'code', name: 'Code', model: team.model, effort: 'low', prompt: 'mine' }, team)).toEqual(['effort', 'prompt'])
    expect(overriddenFields({ id: 'nope', name: 'x', model: 'opus' }, undefined)).toEqual([])
  })
})

describe('the live team reaches every reader', () => {
  const lane: Role = { id: 'code', name: 'Code' }

  it('a lane with no setting of its own launches with the team\'s', () => {
    expect(resolveAgentConfig(lane).model).toBe(builtIn('code').model)
    setTeam(patchTeamRole(getTeam(), builtIns, 'code', { model: 'haiku', effort: 'low', useWorktree: false }), { persist: false })
    expect(resolveAgentConfig(lane)).toMatchObject({ model: 'haiku', effort: 'low', useWorktree: false })
  })

  it('a project\'s own setting still wins over the team', () => {
    setTeam(patchTeamRole(getTeam(), builtIns, 'code', { model: 'haiku' }), { persist: false })
    expect(resolveAgentConfig({ ...lane, model: 'opus' }).model).toBe('opus')
  })

  it('the coordinator never gets a worktree, whatever the team says', () => {
    setTeam({ roles: { operator: { useWorktree: true } }, custom: [] }, { persist: false })
    expect(resolveAgentConfig({ id: 'operator', name: 'Operator' }).useWorktree).toBe(false)
  })

  it('a team charter edit reaches a lane that has no charter of its own, and not one that does', () => {
    setTeam(patchTeamRole(getTeam(), builtIns, 'code', { prompt: 'Team says: write tests first.' }), { persist: false })
    expect(charterOf(lane)).toBe('Team says: write tests first.')
    expect(orchestrationNote('Demo', lane, [lane])).toContain('Your role charter: Team says: write tests first.')
    expect(charterOf({ ...lane, prompt: 'Project says otherwise.' })).toBe('Project says otherwise.')
    expect(charterOf({ ...lane, prompt: '' })).toBe('')
  })

  it('a role added to the team can be dispatched to by id or name', () => {
    const made = addTeamRole(getTeam(), builtIns, 'Docs')!
    setTeam(patchTeamRole(made.team, builtIns, 'docs', { prompt: 'Keep the docs matching the code.' }), { persist: false })
    expect(presetFor('docs')).toMatchObject({ id: 'docs', name: 'Docs', prompt: 'Keep the docs matching the code.' })
    expect(presetFor('DOCS')?.id).toBe('docs')
    expect(rolePresets().slice(-1)[0]?.id).toBe('docs')
  })

  it('tells the coordinator about team roles the project has not used, and how to start one', () => {
    const operator: Role = { id: 'operator', name: 'Operator' }
    const note = orchestrationNote('Demo', operator, [operator, lane])
    expect(note).toContain('Other roles on the app\'s team, not yet in this project')
    expect(note).toContain('id: research')
    // Code is in the project, so it is in the team list and not in the "other roles" list.
    const other = note.slice(note.indexOf('Other roles on the app'))
    expect(other.slice(0, other.indexOf('OPERATOR-DISPATCH'))).not.toContain('id: code,')
    // A worker lane is not told about them: it does not commission work.
    expect(orchestrationNote('Demo', lane, [operator, lane])).not.toContain('Other roles on the app')
  })
})

describe('moving existing projects onto the team', () => {
  const project = (roster: Role[]): Project => ({ id: 'p', path: '/p', name: 'p', createdAt: '', lastActiveAt: '', roster })

  it('drops a charter that is the built-in text, so the lane reads the team', () => {
    const p = clearSeededRoleFields(project([{ id: 'code', name: 'Code', prompt: builtIn('code').prompt }]))
    expect(p.roster![0]).toEqual({ id: 'code', name: 'Code' })
  })

  it('keeps a charter somebody wrote, and a custom lane\'s', () => {
    const before = project([{ id: 'code', name: 'Code', prompt: 'Ours.' }, { id: 'mine', name: 'Mine', prompt: 'x' }])
    expect(clearSeededRoleFields(before)).toBe(before)
  })

  it('compares with the built-in roles, so editing the team does not clear a project\'s own choice', () => {
    setTeam(patchTeamRole(getTeam(), builtIns, 'code', { model: 'haiku', prompt: 'Team text.' }), { persist: false })
    const before = project([{ id: 'code', name: 'Code', model: 'haiku', prompt: 'Team text.' }])
    expect(clearSeededRoleFields(before)).toBe(before)
  })

  it('changes nothing about what the lane launches with', () => {
    const stored: Role = { id: 'design', name: 'Design', model: builtIn('design').model, effort: builtIn('design').effort, prompt: builtIn('design').prompt }
    const after = clearSeededRoleFields(project([stored])).roster![0]
    expect(resolveAgentConfig(after)).toEqual(resolveAgentConfig(stored))
    expect(charterOf(after)).toBe(charterOf(stored))
  })
})
