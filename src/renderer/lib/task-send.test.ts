import { describe, it, expect } from 'vitest'
import { planTaskSend, type LaneState } from './task-send'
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
