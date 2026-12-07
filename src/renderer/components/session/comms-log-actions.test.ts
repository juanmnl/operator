import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { CommsLog } from './CommsLog'
import type { DispatchRecord, Project } from '../../../shared/types'

// THE BOARD'S WAITING ACTIONS, MOVED TO THE COMMS LOG (scale-back batch 2, 2026-12-07). Retry an
// undelivered dispatch, route or dismiss an unassigned one, approve or decline a held one. The log
// opens by itself when one of them is waiting and lists those rows first.

let host: HTMLDivElement
let root: Root
let savedAct: unknown

const rec = (id: string, outcome: DispatchRecord['outcome'], at: string, over: Partial<DispatchRecord> = {}): DispatchRecord =>
  ({ id, at, task: `task ${id}`, fromRoleId: 'operator', toRoleId: 'code', outcome, ...over }) as DispatchRecord

const project = (dispatches: DispatchRecord[]): Project => ({
  id: 'p1', path: '/tmp/p1', name: 'p1',
  createdAt: '2026-10-01T00:00:00Z', lastActiveAt: '2026-12-07T00:00:00Z',
  roster: [{ id: 'operator', name: 'Operator' }, { id: 'code', name: 'Code' }, { id: 'qa', name: 'QA' }] as Project['roster'],
  dispatches,
})

const calls: string[] = []
const render = async (p: Project, handlers = true) => {
  await act(async () => {
    root.render(h(CommsLog, {
      project: p, reports: [],
      ...(handlers ? {
        onApprove: (id: string) => { calls.push(`approve:${id}`) },
        onReject: (id: string) => { calls.push(`reject:${id}`) },
        onRetry: (id: string) => { calls.push(`retry:${id}`) },
        onRoute: (id: string, roleId: string) => { calls.push(`route:${id}:${roleId}`) },
      } : {}),
    }))
  })
}
const q = (sel: string) => host.querySelector(sel) as HTMLElement | null
const click = async (sel: string) => { await act(async () => { q(sel)!.click() }) }

beforeEach(() => {
  const g = globalThis as Record<string, unknown>
  savedAct = g.IS_REACT_ACT_ENVIRONMENT
  g.IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  calls.length = 0
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = savedAct
})

describe('the Comms log with dispatches waiting on you', () => {
  const waiting = [
    rec('d-old-sent', 'sent', '2026-12-07T12:00:00Z'),
    rec('d-held', 'pending-approval', '2026-12-01T10:00:00Z'),
    rec('d-undel', 'undelivered', '2026-12-02T10:00:00Z'),
    rec('d-unrouted', 'unassigned', '2026-12-03T10:00:00Z', { toRoleId: undefined }),
    rec('d-reply', 'undelivered', '2026-12-04T10:00:00Z', { replyId: 'r1' }),
  ]

  it('opens by itself and names each kind in its header', async () => {
    await render(project(waiting))
    expect(q('[data-dispatch-row]')).not.toBeNull()
    const count = q('[data-dispatch-pending-count]')!
    expect(count.getAttribute('data-dispatch-pending-count')).toBe('3')
    expect(count.textContent).toContain('1 needs approval')
    expect(count.textContent).toContain('1 not started')
    expect(count.textContent).toContain('1 no lane')
  })

  it('lists the rows waiting on you first, newest first, then the timeline', async () => {
    await render(project(waiting))
    const order = [...host.querySelectorAll('[data-dispatch-row]')].map((e) => e.getAttribute('data-dispatch-row'))
    expect(order).toEqual(['d-unrouted', 'd-undel', 'd-held', 'd-old-sent', 'd-reply'])
  })

  it('retries and dismisses an undelivered dispatch', async () => {
    await render(project(waiting))
    await click('[data-dispatch-retry="d-undel"]')
    await click('[data-dispatch-dismiss="d-undel"]')
    expect(calls).toEqual(['retry:d-undel', 'reject:d-undel'])
  })

  it('routes an unassigned dispatch to a lane, and dismisses it', async () => {
    await render(project(waiting))
    const select = q('[data-dispatch-route="d-unrouted"]') as HTMLSelectElement
    expect([...select.options].map((o) => o.value)).toEqual(['', 'operator', 'code', 'qa'])
    await act(async () => {
      select.value = 'qa'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await click('[data-dispatch-dismiss="d-unrouted"]')
    expect(calls).toEqual(['route:d-unrouted:qa', 'reject:d-unrouted'])
  })

  it('keeps approve and reject on a held dispatch', async () => {
    await render(project(waiting))
    await click('[data-dispatch-approve="d-held"]')
    await click('[data-dispatch-reject="d-held"]')
    expect(calls).toEqual(['approve:d-held', 'reject:d-held'])
  })

  it('offers no action on an agent-to-agent reply that never started, or on a delivered dispatch', async () => {
    await render(project(waiting))
    for (const id of ['d-reply', 'd-old-sent']) {
      const row = q(`[data-dispatch-row="${id}"]`)!
      expect(row.querySelectorAll('button, select')).toHaveLength(0)
    }
  })

  it('draws no controls without handlers', async () => {
    await render(project(waiting), false)
    expect(host.querySelectorAll('[data-dispatch-retry], [data-dispatch-route], [data-dispatch-dismiss], [data-dispatch-approve]')).toHaveLength(0)
  })
})

describe('the Comms log with nothing waiting', () => {
  it('stays collapsed and its header carries no count', async () => {
    await render(project([rec('d1', 'sent', '2026-12-07T10:00:00Z'), rec('d2', 'rejected', '2026-12-06T10:00:00Z')]))
    expect(q('[data-dispatch-row]')).toBeNull()
    expect(q('[data-dispatch-pending-count]')).toBeNull()
  })

  it('opens when a dispatch starts waiting while it is mounted', async () => {
    await render(project([rec('d1', 'sent', '2026-12-07T10:00:00Z')]))
    expect(q('[data-dispatch-row]')).toBeNull()
    await render(project([rec('d1', 'undelivered', '2026-12-07T10:00:00Z')]))
    expect(q('[data-dispatch-retry="d1"]')).not.toBeNull()
  })
})
