import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ProjectRail } from './ProjectRail'
import { projectActivity } from '../../lib/project-status'
import type { AgentSession, DispatchRecord, Project } from '../../../shared/types'

// THE RAIL MARKS A PROJECT WITH A DISPATCH WAITING ON YOU (scale-back batch 2, 2026-12-07). Held,
// sent and never started, or naming no lane: nothing on the rail said so, and the Board that
// showed them is gone. One mark per project, at both widths.

let host: HTMLDivElement
let root: Root
const saved: Record<string, unknown> = {}

const rec = (id: string, outcome: DispatchRecord['outcome'], over: Partial<DispatchRecord> = {}): DispatchRecord =>
  ({ id, at: '2026-12-07T10:00:00Z', task: 't', toRoleId: 'code', outcome, ...over }) as DispatchRecord

const project = (id: string, dispatches: DispatchRecord[]): Project => ({
  id, path: `/tmp/${id}`, name: id,
  createdAt: '2026-10-01T00:00:00Z', lastActiveAt: '2026-12-07T00:00:00Z',
  roster: [{ id: 'code', name: 'Code' }] as Project['roster'],
  dispatches,
})
const projects = [
  project('held', [rec('d1', 'pending-approval'), rec('d2', 'undelivered'), rec('d3', 'sent')]),
  project('clear', [rec('d4', 'sent'), rec('d5', 'rejected'), rec('d6', 'undelivered', { replyId: 'r' })]),
  project('unrouted', [rec('d7', 'unassigned', { toRoleId: undefined })]),
]
const session = (projectId: string): AgentSession => ({
  id: `s-${projectId}`, agentId: 'claude-code', workingDirectory: `/tmp/${projectId}`, projectName: projectId,
  projectId, status: 'active', phase: 'waiting', activity: [], roleId: 'code', terminalId: `t-${projectId}`,
} as unknown as AgentSession)
const sessions = projects.map((p) => session(p.id))

const render = async (collapsed: boolean, closingIds?: Set<string>) => {
  await act(async () => {
    root.render(h(ProjectRail, {
      collapsed, animate: false, closingIds,
      projects,
      activities: Object.fromEntries(projects.map((p) => [p.id, projectActivity(sessions.filter((s) => s.projectId === p.id), 1)])),
      activeProjectId: 'held',
      activeSessionId: 's-held',
      onOpenProject: () => {}, onOpenProjectHome: () => {}, projectHomeActive: false,
      onShowGallery: () => {}, onOpenFolder: () => {}, onOpenAgents: () => {}, onOpenTuning: () => {},
      sessions,
    }))
  })
}
const marked = () => [...host.querySelectorAll('[data-rail-stopped]')].map((e) => e.getAttribute('data-rail-stopped'))

beforeEach(() => {
  const g = globalThis as Record<string, unknown>
  saved.ResizeObserver = g.ResizeObserver
  saved.IS_REACT_ACT_ENVIRONMENT = g.IS_REACT_ACT_ENVIRONMENT
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  const g = globalThis as Record<string, unknown>
  g.ResizeObserver = saved.ResizeObserver
  g.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT
})

describe('the rail mark for dispatches waiting on you', () => {
  for (const collapsed of [false, true]) {
    it(`marks only the projects with a held, undelivered or unassigned dispatch, at ${collapsed ? 70 : 264}`, async () => {
      await render(collapsed)
      expect(marked()).toEqual(['held', 'unrouted'])
      // On the title row, one mark each.
      const header = host.querySelector('[data-rail-project-header="held"]')!
      expect(header.parentElement!.querySelectorAll('[data-rail-stopped]')).toHaveLength(1)
      expect(header.getAttribute('title')).toContain('2 dispatches waiting on you')
      expect(host.querySelector('[data-rail-project-header="unrouted"]')!.getAttribute('title')).toContain('1 dispatch waiting on you')
      expect(host.querySelector('[data-rail-project-header="clear"]')!.getAttribute('title')).not.toContain('waiting on you')
    })
  }

  it('takes no layout at 70, so the centred name does not move', async () => {
    await render(true)
    const dot = host.querySelector('[data-rail-stopped="held"]') as HTMLElement
    expect(dot.style.position).toBe('absolute')
  })

  // Review L3: at top 3 right 3 the dot sat on the hovered ⋯ (14px box, right 2, centred on the
  // 24px row). The left corner holds no control, and the dot ends above the name's capitals.
  it('sits in the top-left corner at 70, clear of the ⋯ and above the name', async () => {
    await render(true)
    const dot = host.querySelector('[data-rail-stopped="held"]') as HTMLElement
    expect(dot.style.right).toBe('')
    expect(dot.style.left).toBe('3px')
    const top = parseFloat(dot.style.top), size = parseFloat(dot.style.height)
    expect(top + size).toBeLessThanOrEqual(7) // 9px capitals on a 24px line start near y 8.7
  })

  it('gives way to the closing chip while the project is closing', async () => {
    await render(false, new Set(['held']))
    expect(marked()).toEqual(['unrouted'])
  })
})
