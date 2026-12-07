import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ProjectRail } from './ProjectRail'
import { projectActivity } from '../../lib/project-status'
import type { AgentSession, Project } from '../../../shared/types'

// SELECTING A LANE IN ANOTHER PROJECT MUST NOT MOVE THE RAIL (reported 2026-12-07). The
// "+ Start an agent" row was drawn only in the open project's group, so opening another project
// took a row out of one group and put one into another, and every group below moved. The `+` is
// now on every project's title row at 264, and in each project's ⋯ menu at 70. Every project here
// has something live, so each is on the rail whichever is open (a project with nothing live is on
// it only while open). jsdom does no layout, so this asserts the cause instead of the
// pixels: the rail's element tree has the same shape whichever project is open. Row tops are
// measured in the mock harness by `dev/drive-rail-states.mjs` (scene `open-other`).

let host: HTMLDivElement
let root: Root
const saved: Record<string, unknown> = {}

const project = (id: string, roster: Project['roster']): Project => ({
  id, path: `/tmp/${id}`, name: id,
  createdAt: '2026-10-01T00:00:00Z', lastActiveAt: '2026-10-16T00:00:00Z',
  roster,
})
const projects = [
  project('alpha', [{ id: 'code', name: 'Code' }, { id: 'qa', name: 'QA' }] as Project['roster']),
  project('beta', [{ id: 'code', name: 'Code' }] as Project['roster']),
  project('gamma', [] as Project['roster']),
]

const session = (over: Partial<AgentSession>): AgentSession => ({
  id: 's', agentId: 'claude-code', workingDirectory: '/tmp/alpha', projectName: 'alpha',
  projectId: 'alpha', status: 'active', phase: 'waiting', activity: [],
  ...over,
} as AgentSession)
const sessions = [
  session({ id: 'a-code', roleId: 'code', terminalId: 't1' }),
  session({ id: 'b-code', roleId: 'code', terminalId: 't2', projectId: 'beta', projectName: 'beta', workingDirectory: '/tmp/beta' }),
  // An ad-hoc session (no lane), so gamma is on the rail without a roster.
  session({ id: 'g-adhoc', terminalId: 't3', projectId: 'gamma', projectName: 'gamma', workingDirectory: '/tmp/gamma' }),
]

const added: Array<{ kind: 'menu' | 'roster'; projectId: string }> = []

const render = async (activeProjectId: string | null, collapsed: boolean, closingIds?: Set<string>) => {
  await act(async () => {
    root.render(h(ProjectRail, {
      collapsed, animate: false, closingIds,
      projects,
      activities: Object.fromEntries(projects.map((p) => [p.id, projectActivity(sessions.filter((s) => s.projectId === p.id), p.roster?.length ?? 0)])),
      activeProjectId,
      activeSessionId: activeProjectId === 'beta' ? 'b-code' : 'a-code',
      onOpenProject: () => {}, onOpenProjectHome: () => {}, projectHomeActive: false,
      onShowGallery: () => {}, onOpenFolder: () => {}, onOpenAgents: () => {}, onOpenTuning: () => {},
      onAgentMenu: (projectId: string) => { added.push({ kind: 'menu', projectId }) },
      onAddLane: (projectId: string) => { added.push({ kind: 'roster', projectId }) },
      sessions,
    }))
  })
}

/** The element tree with every attribute and text node dropped: tags and nesting only. Two renders
 *  with the same shape have the same rows in the same order. */
const shape = (el: Element): string =>
  `${el.tagName}(${[...el.children].map(shape).join(',')})`
const railShape = () => {
  const groups = [...host.querySelectorAll('[data-rail-group]')]
  return groups.map(shape)
}

beforeEach(() => {
  const g = globalThis as Record<string, unknown>
  saved.ResizeObserver = g.ResizeObserver
  saved.IS_REACT_ACT_ENVIRONMENT = g.IS_REACT_ACT_ENVIRONMENT
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  added.length = 0
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  const g = globalThis as Record<string, unknown>
  g.ResizeObserver = saved.ResizeObserver
  g.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT
})

describe('the rail add-agent control', () => {
  for (const collapsed of [false, true]) {
    const width = collapsed ? '70' : '264'

    if (collapsed) {
      // At 70 the `+` would take width from the name and push it off the axis, so it is not
      // drawn; the project's ⋯ menu carries "Add an agent…" first instead (Review M3, 2026-12-07).
      it('is not on any title row at 70: the name keeps the whole row', async () => {
        await render('alpha', collapsed)
        expect(host.querySelectorAll('[data-rail-add-lane]')).toHaveLength(0)
        for (const p of projects) {
          const header = host.querySelector(`[data-rail-project-header="${p.id}"]`)!
          expect(header.parentElement!.querySelectorAll('button:not([data-rail-project-menu])')).toHaveLength(1)
        }
      })
    } else {
      it('is on every project\'s title row, open or not, at 264', async () => {
        await render('alpha', collapsed)
        for (const p of projects) {
          const header = host.querySelector(`[data-rail-project-header="${p.id}"]`)
          const add = host.querySelector(`[data-rail-add-lane="${p.id}"]`)
          expect(add).not.toBeNull()
          // Same row as the name, not a row of its own in the group.
          expect(add!.parentElement).toBe(header!.parentElement)
        }
      })
    }

    it(`keeps the rail's rows unchanged when another project is opened, at ${width}`, async () => {
      await render('alpha', collapsed)
      const before = railShape()
      await render('beta', collapsed)
      expect(railShape()).toEqual(before)
      await render(null, collapsed)
      expect(railShape()).toEqual(before)
    })
  }

  it('is not offered on a project that is closing (Review L2)', async () => {
    // Pressed during the teardown, it launched a lane into a project whose lanes were being ended.
    await render('alpha', false, new Set(['beta']))
    expect(host.querySelector('[data-rail-add-lane="beta"]')).toBeNull()
    expect(host.querySelector('[data-rail-add-lane="alpha"]')).not.toBeNull()
  })

  it('opens the menu of its own project when lanes are idle, and the roster when none are', async () => {
    await render('alpha', false)
    // alpha: QA is idle → the menu. beta: its one lane is running → the roster. gamma: no roster.
    for (const id of ['alpha', 'beta', 'gamma']) {
      await act(async () => { (host.querySelector(`[data-rail-add-lane="${id}"]`) as HTMLButtonElement).click() })
    }
    expect(added).toEqual([
      { kind: 'menu', projectId: 'alpha' },
      { kind: 'roster', projectId: 'beta' },
      { kind: 'roster', projectId: 'gamma' },
    ])
    expect(host.querySelector('[data-rail-add-lane="alpha"]')!.getAttribute('aria-label')).toBe('Start an agent in alpha')
    expect(host.querySelector('[data-rail-add-lane="beta"]')!.getAttribute('aria-label')).toBe('Add an agent to beta')
  })
})
