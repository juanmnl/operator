import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { RosterPanel } from './RosterPanel'
import type { Project, ProjectTask } from '../../../shared/types'

// QUEUED TASKS ON THE LANE (scale-back batch 2, 2026-12-07). The Board's backlog was the only place
// to read or delete a queued task. On Team the lane's `N queued` chip opens its list: each task can
// be read in full and deleted (two presses).

let host: HTMLDivElement
let root: Root
let savedAct: unknown

const task = (id: string, roleId: string | undefined, status: ProjectTask['status'], createdAt: string, text = `task ${id}`): ProjectTask =>
  ({ id, text, roleId, status, createdAt }) as ProjectTask

const project: Project = {
  id: 'p1', path: '/tmp/p1', name: 'p1',
  createdAt: '2026-10-01T00:00:00Z', lastActiveAt: '2026-12-07T00:00:00Z',
  roster: [{ id: 'research', name: 'Research' }, { id: 'code', name: 'Code' }] as Project['roster'],
  tasks: [
    task('t2', 'code', 'queued', '2026-12-06T10:00:00Z', 'second queued task\nwith a second line'),
    task('t1', 'code', undefined, '2026-12-05T10:00:00Z'), // absent status = queued
    task('t3', 'code', 'running', '2026-12-05T09:00:00Z'),
    task('t4', 'code', 'done', '2026-12-04T10:00:00Z'),
    task('t5', 'research', 'queued', '2026-12-06T11:00:00Z'),
  ],
}

const removed: string[] = []
const render = async (liveRoles: Record<string, string> = {}) => {
  await act(async () => {
    root.render(h(RosterPanel, { project, liveRoles, onRemoveTask: (id: string) => { removed.push(id) } }))
  })
}
const q = (sel: string) => host.querySelector(sel) as HTMLElement | null
const click = async (sel: string) => { await act(async () => { q(sel)!.click() }) }
const listed = (roleId: string) => [...host.querySelectorAll(`[data-queued-list="${roleId}"] [data-queued-task]`)].map((e) => e.getAttribute('data-queued-task'))

beforeEach(() => {
  const g = globalThis as Record<string, unknown>
  savedAct = g.IS_REACT_ACT_ENVIRONMENT
  g.IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  removed.length = 0
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = savedAct
})

for (const state of ['idle', 'live'] as const) {
  describe(`a lane's queued tasks (${state} lane)`, () => {
    const live: Record<string, string> = state === 'live' ? { code: 't-code' } : {}

    it('are hidden until the chip is pressed, then listed oldest first, queued only', async () => {
      await render(live)
      expect(q('[data-queued-list]')).toBeNull()
      const chip = q('[data-queued-toggle="code"]')!
      expect(chip.textContent).toBe('2 queued')
      await click('[data-queued-toggle="code"]')
      expect(listed('code')).toEqual(['t1', 't2'])
      expect(q('[data-queued-toggle="code"]')!.getAttribute('aria-expanded')).toBe('true')
      await click('[data-queued-toggle="code"]')
      expect(q('[data-queued-list]')).toBeNull()
    })

    it('opens one lane at a time', async () => {
      await render(live)
      await click('[data-queued-toggle="code"]')
      await click('[data-queued-toggle="research"]')
      expect(listed('code')).toEqual([])
      expect(listed('research')).toEqual(['t5'])
    })

    it('shows a task in full on press', async () => {
      await render(live)
      await click('[data-queued-toggle="code"]')
      const view = q('[data-queued-view="t2"]')!
      expect(view.getAttribute('aria-expanded')).toBe('false')
      await click('[data-queued-view="t2"]')
      expect(q('[data-queued-view="t2"]')!.getAttribute('aria-expanded')).toBe('true')
      expect(q('[data-queued-view="t2"]')!.style.whiteSpace).toBe('pre-wrap')
      expect(q('[data-queued-view="t2"]')!.textContent).toBe('second queued task\nwith a second line')
    })

    it('deletes a task on the second press only', async () => {
      await render(live)
      await click('[data-queued-toggle="code"]')
      await click('[data-queued-delete="t1"]')
      expect(removed).toEqual([])
      expect(q('[data-queued-delete="t1"]')!.textContent).toBe('delete?')
      await click('[data-queued-delete="t1"]')
      expect(removed).toEqual(['t1'])
    })
  })
}

it('a lane with nothing queued has no chip', async () => {
  const empty = { ...project, tasks: [task('t3', 'code', 'running', '2026-12-05T09:00:00Z')] }
  await act(async () => { root.render(h(RosterPanel, { project: empty, liveRoles: {} })) })
  expect(q('[data-queued-toggle]')).toBeNull()
})
