import { describe, it, expect } from 'vitest'
import { resolveToastSource } from './toast-source'

const projects = [
  { id: 'p-mantel', name: 'mantel', path: '/Users/x/Developer/mantel', roster: [{ id: 'operator', name: 'Operator' }, { id: 'review', name: 'Review' }] },
  { id: 'p-op', name: 'operator', path: '/Users/x/Developer/operator', roster: [{ id: 'code', name: 'Code' }] },
]
const tabs = [
  { id: 't1', cwd: '/Users/x/Developer/mantel', projectId: 'p-mantel', roleId: 'operator' },
  // A worktree lane: its folder is a slug, its tab carries the project and the role.
  { id: 't2', cwd: '/Users/x/.operator/worktrees/mantel-7f5340', projectId: 'p-mantel', roleId: 'review' },
  { id: 't3', cwd: '/Users/x/Developer/operator', projectId: 'p-op' },
  { id: 't4', cwd: '/Users/x/.operator/worktrees/enfant-terrible-e2b1c0' },
  { id: 't5', cwd: '/Users/x/scratch' },
]

describe('resolveToastSource', () => {
  it('a toast about the app has no project, whatever is open', () => {
    expect(resolveToastSource('app', tabs, projects)).toEqual({})
  })

  it('a lane is named by its project and its role, and a click opens it', () => {
    expect(resolveToastSource({ terminalId: 't1' }, tabs, projects)).toEqual({ source: { project: 'mantel', role: 'Operator' }, terminalId: 't1' })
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
    expect(resolveToastSource({ projectId: 'p-op' }, tabs, projects)).toEqual({ source: { project: 'operator' }, terminalId: undefined })
  })

  it('a project and role find the open lane, so the click still goes to it after a restart', () => {
    expect(resolveToastSource({ terminalId: 'gone', projectId: 'p-mantel', roleId: 'review' }, tabs, projects)).toEqual({ source: { project: 'mantel', role: 'Review' }, terminalId: 't2' })
  })

  it('a lane that has closed is still named, and has nothing to open', () => {
    expect(resolveToastSource({ terminalId: 'gone', projectId: 'p-op', roleId: 'code' }, tabs, projects)).toEqual({ source: { project: 'operator', role: 'Code' }, terminalId: undefined })
  })

  it('a role the roster no longer has is shown by its id', () => {
    expect(resolveToastSource({ projectId: 'p-op', roleId: 'infra' }, tabs, projects).source).toEqual({ project: 'operator', role: 'infra' })
  })

  it('a worktree lane with no known project is named by the project part of its folder', () => {
    expect(resolveToastSource({ terminalId: 't4' }, tabs, projects).source).toEqual({ project: 'enfant-terrible' })
  })

  it('nothing is named when no project can be told: no label is better than a wrong one', () => {
    expect(resolveToastSource({ terminalId: 't5' }, tabs, projects)).toEqual({ terminalId: 't5' })
    expect(resolveToastSource({ projectId: 'forgotten' }, tabs, projects)).toEqual({ terminalId: undefined })
    expect(resolveToastSource({}, tabs, projects)).toEqual({ terminalId: undefined })
  })

  it('two projects with the same name are told apart', () => {
    const two = [...projects, { id: 'p-mantel-2', name: 'mantel', path: '/Users/x/clients/mantel', roster: [] }]
    expect(resolveToastSource({ projectId: 'p-mantel-2' }, tabs, two).source).toEqual({ project: 'mantel (clients)' })
    expect(resolveToastSource({ terminalId: 't1' }, tabs, two).source).toEqual({ project: 'mantel (Developer)', role: 'Operator' })
  })
})
