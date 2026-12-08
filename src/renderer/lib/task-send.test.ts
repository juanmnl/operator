import { describe, it, expect } from 'vitest'
import { planTaskSend, laneSendKind, laneStateOfTab, type LaneState } from './task-send'
import type { Project, ProjectTask } from '../../shared/types'

// `send` on a queued task (Team, since the Board was removed). Review M1, 2026-12-07: a task
// queued for a LIVE lane had no control that sent it. Each case below is one branch the Board's
// `Send →` had, in the order it checked them.

const NOW = Date.parse('2026-12-07T12:00:00Z')
const task = (id: string, o: Partial<ProjectTask> = {}): ProjectTask =>
  ({ id, text: `task ${id}`, roleId: 'code', createdAt: '2026-12-06T12:00:00Z', ...o }) as ProjectTask

const project = (tasks: ProjectTask[]): Pick<Project, 'roster' | 'tasks'> => ({
  roster: [{ id: 'code', name: 'Code' }, { id: 'review', name: 'Review' }] as Project['roster'],
  tasks,
})
const live = (...ids: string[]) => (roleId: string): LaneState => (ids.includes(roleId) ? 'live' : 'idle')

describe('planTaskSend', () => {
  it('delivers to a live lane', () => {
    const plan = planTaskSend(project([task('a')]), 'a', live('code'), NOW)
    expect(plan).toMatchObject({ kind: 'deliver', role: { id: 'code' } })
  })

  it('launches an idle lane', () => {
    const plan = planTaskSend(project([task('a')]), 'a', live('review'), NOW)
    expect(plan).toMatchObject({ kind: 'launch', role: { id: 'code' } })
  })

  // A suspended lane keeps its tab, so a "find the tab" test calls it live; pasting into it would
  // type into a CLI that is not there, and a plain launch would wake it without the task.
  it('wakes a lane that was suspended while idle', () => {
    const plan = planTaskSend(project([task('a')]), 'a', () => 'asleep', NOW)
    expect(plan).toMatchObject({ kind: 'wake', role: { id: 'code' } })
  })

  it('holds a task older than the horizon, on a live lane too, before anything is marked', () => {
    const old = task('a', { createdAt: '2026-11-27T12:00:00Z' }) // 10 days
    expect(planTaskSend(project([old]), 'a', live('code'), NOW)).toEqual({ kind: 'held', days: 10 })
    expect(planTaskSend(project([old]), 'a', live(), NOW)).toEqual({ kind: 'held', days: 10 })
  })

  it('sends a stale task when forced', () => {
    const old = task('a', { createdAt: '2026-11-27T12:00:00Z' })
    expect(planTaskSend(project([old]), 'a', live('code'), NOW, { force: true })).toMatchObject({ kind: 'deliver' })
  })

  it('does nothing for a task that is no longer queued, so a second press cannot paste it twice', () => {
    expect(planTaskSend(project([task('a', { status: 'running' })]), 'a', live('code'), NOW)).toEqual({ kind: 'none' })
    expect(planTaskSend(project([task('a', { status: 'done' })]), 'a', live('code'), NOW)).toEqual({ kind: 'none' })
    expect(planTaskSend(project([]), 'a', live('code'), NOW)).toEqual({ kind: 'none' })
  })

  it('does nothing for a task that names no lane of the roster', () => {
    expect(planTaskSend(project([task('a', { roleId: undefined })]), 'a', live('code'), NOW)).toEqual({ kind: 'none' })
    expect(planTaskSend(project([task('a', { roleId: 'gone' })]), 'a', live('gone'), NOW)).toEqual({ kind: 'none' })
  })

  it('reads an absent status as queued', () => {
    expect(planTaskSend(project([task('a', { status: undefined })]), 'a', live('code'), NOW)).toMatchObject({ kind: 'deliver' })
  })
})

// ⌘K's "Start N queued tasks" read a suspended lane's tab as live and pasted into its stopped CLI.
// It now reads the lane as Team's `send` does, through the same two functions.
describe('one reading of a lane for every queued-task send', () => {
  it('reads a tab: none is idle, suspended is asleep, any other is live', () => {
    expect(laneStateOfTab(undefined)).toBe('idle')
    expect(laneStateOfTab({ idleSuspendedAt: '2026-12-08T10:00:00Z' })).toBe('asleep')
    expect(laneStateOfTab({})).toBe('live')
  })

  it('delivers to a live lane, wakes a suspended one, launches an idle one', () => {
    expect(laneSendKind('live')).toBe('deliver')
    expect(laneSendKind('asleep')).toBe('wake')
    expect(laneSendKind('idle')).toBe('launch')
  })

  it('planTaskSend gives the same answer for every state', () => {
    for (const state of ['live', 'asleep', 'idle'] as LaneState[]) {
      expect(planTaskSend(project([task('a')]), 'a', () => state, NOW).kind).toBe(laneSendKind(state))
    }
  })

  const view = (import.meta.glob('../views/DashboardView.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../views/DashboardView.tsx']
  const startAll = view.slice(view.indexOf('const startProjectTasks = useCallback('), view.indexOf('const sendProjectTask = useCallback('))

  it('⌘K\'s Start all decides with them, and pastes only into a live lane', () => {
    expect(startAll).toMatch(/const kind = laneSendKind\(laneStateOfTab\(tab\)\)/)
    expect(startAll).toMatch(/if \(kind === 'deliver' && tab\) \{\s+dispatchToRole\(project, role, message\)/)
    // No other paste: a tab found is not a lane that is running.
    expect(startAll.match(/dispatchToRole\(/g)).toHaveLength(1)
    expect(startAll).not.toMatch(/if \(liveTab\)/)
  })

  it('wakes a suspended lane with the tasks as its opening prompt, marked running once it is back', () => {
    expect(startAll).toMatch(/else if \(kind === 'wake'\) \{[\s\S]{0,800}handleLaunchRole\(project, lane, message, false, \{ focus: false \}\)\.then\(\(back\) => \{\s+if \(back\) markTasksRunning\(project\.id, ids, back\.id, laneOf\(back\)\)/)
    // Not sent twice while the wake runs, by either path.
    expect(startAll).toMatch(/!wakingTasksRef\.current\.has\(t\.id\)/)
    expect(view).toMatch(/planTaskSend\(project, taskId, \(roleId\) => laneStateOfTab\(tabFor\(roleId\)\)/)
  })
})
