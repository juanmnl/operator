import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { RosterPanel } from './RosterPanel'
import type { Project, ProjectTask } from '../../../shared/types'

// QUEUED TASKS ON THE LANE (scale-back batch 2, 2026-12-07). The Board's backlog was the only place
// to read, send or delete a queued task. On Team the lane's `N queued` chip opens its list: each
// task can be read in full, sent to its lane, and deleted (two presses).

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
const sent: string[] = []
const assigned: [string, string][] = []
const render = async (liveRoles: Record<string, string> = {}) => {
  await act(async () => {
    root.render(h(RosterPanel, {
      project, liveRoles,
      onRemoveTask: (id: string) => { removed.push(id) },
      onSendTask: (id: string) => { sent.push(id) },
    }))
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
  sent.length = 0
  assigned.length = 0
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

    // Review M1: a live lane has no Launch, so this is the only per-task send on Team for it.
    it('sends one task on one press, and only that task', async () => {
      await render(live)
      await click('[data-queued-toggle="code"]')
      expect(q('[data-queued-send="t1"]')!.textContent).toBe('send')
      await click('[data-queued-send="t2"]')
      expect(sent).toEqual(['t2'])
      expect(removed).toEqual([])
    })
  })
}

it('draws no send when nothing can send', async () => {
  await act(async () => { root.render(h(RosterPanel, { project, liveRoles: { code: 't-code' } })) })
  await click('[data-queued-toggle="code"]')
  expect(listed('code')).toEqual(['t1', 't2'])
  expect(q('[data-queued-send]')).toBeNull()
})

it('a lane with nothing queued has no chip', async () => {
  const empty = { ...project, tasks: [task('t3', 'code', 'running', '2026-12-05T09:00:00Z')] }
  await act(async () => { root.render(h(RosterPanel, { project: empty, liveRoles: {} })) })
  expect(q('[data-queued-toggle]')).toBeNull()
})

// A queued task that names no lane of the roster (filed unassigned, its lane removed, or handed
// back by Start all) had the Board's backlog as its only surface. It gets one row on Team.
describe('queued tasks for no lane', () => {
  const orphaned: Project = {
    ...project,
    tasks: [
      ...(project.tasks ?? []),
      task('o1', undefined, 'queued', '2026-12-01T10:00:00Z'),
      task('o2', 'archaeology', 'queued', '2026-12-02T10:00:00Z'),
      task('o3', 'archaeology', 'done', '2026-12-02T11:00:00Z'),
    ],
  }
  const renderOrphaned = async () => {
    await act(async () => {
      root.render(h(RosterPanel, {
        project: orphaned, liveRoles: {},
        onRemoveTask: (id: string) => { removed.push(id) },
        onSendTask: (id: string) => { sent.push(id) },
        onAssignTask: (id: string, roleId: string) => { assigned.push([id, roleId]) },
      }))
    })
  }
  const pick = async (taskId: string, roleId: string) => {
    const sel = q(`[data-queued-assign="${taskId}"]`) as HTMLSelectElement
    await act(async () => {
      sel.value = roleId
      sel.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }

  it('are counted on one row and listed, oldest first, on press', async () => {
    await renderOrphaned()
    expect(q('[data-queued-no-lane]')!.textContent).toContain('2 queued')
    await click('[data-queued-toggle="__no-lane__"]')
    expect(listed('__no-lane__')).toEqual(['o1', 'o2'])
    // No lane to send to: these get a lane picker instead (Review M2).
    expect(q('[data-queued-list="__no-lane__"] [data-queued-send]')).toBeNull()
  })

  it('can be deleted', async () => {
    await renderOrphaned()
    await click('[data-queued-toggle="__no-lane__"]')
    await click('[data-queued-delete="o2"]')
    await click('[data-queued-delete="o2"]')
    expect(removed).toEqual(['o2'])
  })

  // Review M2: the Board's assignee picker was the only way to give such a task a lane, and the
  // delete-lane confirmation still promises that its tasks "will need reassigning".
  it('each get a lane picker listing the roster, which assigns on pick', async () => {
    await renderOrphaned()
    await click('[data-queued-toggle="__no-lane__"]')
    const sel = q('[data-queued-assign="o2"]') as HTMLSelectElement
    expect([...sel.options].map((o) => o.value)).toEqual(['', 'research', 'code'])
    expect(sel.value).toBe('')
    expect(sel.title).toContain('archaeology')
    await pick('o2', 'research')
    expect(assigned).toEqual([['o2', 'research']])
    expect(removed).toEqual([])
  })

  it('a lane\'s own list has no picker', async () => {
    await renderOrphaned()
    await click('[data-queued-toggle="code"]')
    expect(listed('code')).toEqual(['t1', 't2'])
    expect(q('[data-queued-assign]')).toBeNull()
  })

  it('an assigned task leaves the row and joins its lane\'s queue', async () => {
    const after: Project = { ...orphaned, tasks: orphaned.tasks!.map((t) => (t.id === 'o2' ? { ...t, roleId: 'research' } : t)) }
    await act(async () => { root.render(h(RosterPanel, { project: after, liveRoles: {} })) })
    expect(q('[data-queued-no-lane]')!.textContent).toContain('1 queued')
    expect(q('[data-queued-toggle="research"]')!.textContent).toBe('2 queued')
  })

  it('draw nothing when every queued task has a lane', async () => {
    await render()
    expect(q('[data-queued-no-lane]')).toBeNull()
  })
})
