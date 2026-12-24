import { describe, it, expect } from 'vitest'
import { resolveToastSource } from './toast-source'

const projects = [
  { id: 'p-mantel', name: 'mantel', path: '/Users/x/Developer/mantel', roster: [{ id: 'operator', name: 'Operator' }, { id: 'review', name: 'Review' }] },
  { id: 'p-op', name: 'operator', path: '/Users/x/Developer/operator', roster: [{ id: 'code', name: 'Code' }] },
]
const tabs = [
  { id: 't1', key: 'k1', cwd: '/Users/x/Developer/mantel', projectId: 'p-mantel', roleId: 'operator' },
  // A worktree lane: its folder is a slug, its tab carries the project and the role.
  { id: 't2', key: 'k2', cwd: '/Users/x/.operator/worktrees/mantel-7f5340', projectId: 'p-mantel', roleId: 'review' },
  { id: 't3', key: 'k3', cwd: '/Users/x/Developer/operator', projectId: 'p-op' },
  { id: 't4', key: 'k4', cwd: '/Users/x/.operator/worktrees/enfant-terrible-e2b1c0' },
  { id: 't5', key: 'k5', cwd: '/Users/x/scratch' },
]

describe('resolveToastSource', () => {
  it('a toast about the app has no project, whatever is open', () => {
    expect(resolveToastSource('app', tabs, projects)).toEqual({})
  })

  it('a lane is named by its project and its role, and a click opens it', () => {
    expect(resolveToastSource({ terminalId: 't1' }, tabs, projects)).toEqual({ source: { project: 'mantel', role: 'Operator' }, laneKey: 'k1' })
  })

  it('a worktree lane is named by its project and role, not by its folder', () => {
    const r = resolveToastSource({ terminalId: 't2' }, tabs, projects)
    expect(r.source).toEqual({ project: 'mantel', role: 'Review' })
    expect(JSON.stringify(r)).not.toContain('7f5340')
  })

  it("the tab's own project wins over the one the caller passed", () => {
    expect(resolveToastSource({ terminalId: 't1', projectId: 'p-op', roleId: 'code' }, tabs, projects).source).toEqual({ project: 'mantel', role: 'Operator' })
  })

  it('a lane with no role uses the name the rail gives it, or the project alone', () => {
    expect(resolveToastSource({ terminalId: 't3' }, tabs, projects, () => 'Session').source).toEqual({ project: 'operator', role: 'Session' })
    expect(resolveToastSource({ terminalId: 't3' }, tabs, projects).source).toEqual({ project: 'operator' })
  })

  it('a project alone has no role and no lane to open', () => {
    expect(resolveToastSource({ projectId: 'p-op' }, tabs, projects)).toEqual({ source: { project: 'operator' } })
  })

  it('a project and role find the open lane, so the click still goes to it after a restart', () => {
    expect(resolveToastSource({ terminalId: 'gone', projectId: 'p-mantel', roleId: 'review' }, tabs, projects)).toEqual({ source: { project: 'mantel', role: 'Review' }, laneKey: 'k2' })
  })

  it('a lane that has closed is still named, and has nothing to open', () => {
    expect(resolveToastSource({ terminalId: 'gone', projectId: 'p-op', roleId: 'code' }, tabs, projects)).toEqual({ source: { project: 'operator', role: 'Code' } })
  })

  it('a role the roster no longer has is shown by its id', () => {
    expect(resolveToastSource({ projectId: 'p-op', roleId: 'infra' }, tabs, projects).source).toEqual({ project: 'operator', role: 'infra' })
  })

  it('a worktree lane with no known project is named by the project part of its folder', () => {
    expect(resolveToastSource({ terminalId: 't4' }, tabs, projects).source).toEqual({ project: 'enfant-terrible' })
  })

  it('a lane in a plain folder with no project is named by that folder, as the notification and the menu do', () => {
    expect(resolveToastSource({ terminalId: 't5' }, tabs, projects)).toEqual({ source: { project: 'scratch' }, laneKey: 'k5' })
    expect(resolveToastSource({ terminalId: 't5' }, tabs, projects, () => 'Opus').source).toEqual({ project: 'scratch', role: 'Opus' })
  })

  it('nothing is named when there is no project and no open lane: no label is better than a wrong one', () => {
    expect(resolveToastSource({ projectId: 'forgotten' }, tabs, projects)).toEqual({})
    expect(resolveToastSource({ terminalId: 'gone' }, tabs, projects)).toEqual({})
    expect(resolveToastSource({}, tabs, projects)).toEqual({})
  })

  it("the lane is called what the rail calls it: a custom name wins over the role", () => {
    const rail = (id: string) => (id === 't1' ? 'My name' : id === 't2' ? 'Review' : undefined)
    expect(resolveToastSource({ terminalId: 't1' }, tabs, projects, rail).source).toEqual({ project: 'mantel', role: 'My name' })
    expect(resolveToastSource({ terminalId: 't2' }, tabs, projects, rail).source).toEqual({ project: 'mantel', role: 'Review' })
    // A lane the rail has no name for yet (no session) falls back to its role.
    expect(resolveToastSource({ terminalId: 't1' }, tabs, projects, () => undefined).source).toEqual({ project: 'mantel', role: 'Operator' })
  })

  it("carries the tab's key, not the terminal id, so the lane is still found after a restart", () => {
    const r = resolveToastSource({ terminalId: 't2' }, tabs, projects)
    expect(r.laneKey).toBe('k2')
    expect(JSON.stringify(r)).not.toContain('t2')
  })

  it('a role with no name in the roster is shown by its id', () => {
    const damaged = [{ id: 'p', name: 'mantel', roster: [{ id: 'code' }] }] as never
    expect(resolveToastSource({ projectId: 'p', roleId: 'code' }, tabs, damaged).source).toEqual({ project: 'mantel', role: 'code' })
  })

  it('two projects with the same name and the same parent folder name are told apart', () => {
    const two = [
      { id: 'a', name: 'mantel', path: '/Users/someone/Developer/clients/acme-corporation/apps/mantel' },
      { id: 'b', name: 'mantel', path: '/Users/someone/Developer/clients/beta-industries/apps/mantel' },
    ]
    expect(resolveToastSource({ projectId: 'a' }, tabs, two).source).toEqual({ project: 'mantel (acme-corporation)' })
    expect(resolveToastSource({ projectId: 'b' }, tabs, two).source).toEqual({ project: 'mantel (beta-industries)' })
  })

  it('two projects with the same name are told apart', () => {
    const two = [...projects, { id: 'p-mantel-2', name: 'mantel', path: '/Users/x/clients/mantel', roster: [] }]
    expect(resolveToastSource({ projectId: 'p-mantel-2' }, tabs, two).source).toEqual({ project: 'mantel (clients)' })
    expect(resolveToastSource({ terminalId: 't1' }, tabs, two).source).toEqual({ project: 'mantel (Developer)', role: 'Operator' })
  })
})
