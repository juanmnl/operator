import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { FooterReading } from './FooterReading'
import { usePlanLimits, type PlanLimits } from '../../lib/plan-limits'
import type { AgentSession } from '../../../shared/types'

// The plan panel and the hook that feeds it, rendered: what a missing session figure looks like,
// what a failed refresh leaves on screen, and how often a failed refresh is retried.

let host: HTMLDivElement
let root: Root
const saved: Record<string, unknown> = {}
const g = globalThis as Record<string, unknown>
const w = window as unknown as Record<string, unknown>
const NOW = Date.parse('2026-12-23T18:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

const weekOnly: PlanLimits = {
  fetchedAt: iso(NOW - 1000),
  weekPct: 31, weekResets: 'Dec 29 at 1am (America/Guayaquil)',
  modelLabel: 'Fable', modelPct: 12, modelResets: 'Dec 29 at 1am (America/Guayaquil)',
}
const session = { id: 's', agentId: 'claude-code', workingDirectory: '/tmp/a', projectName: 'a', status: 'active', phase: 'waiting', activity: [] } as unknown as AgentSession

beforeEach(() => {
  saved.act = g.IS_REACT_ACT_ENVIRONMENT
  saved.operator = w.operator
  g.IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  vi.useRealTimers()
  g.IS_REACT_ACT_ENVIRONMENT = saved.act
  w.operator = saved.operator
})

async function openPanel(limits: PlanLimits): Promise<HTMLElement> {
  await act(async () => { root.render(h(FooterReading, { session, limits, now: NOW })) })
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-plan-cell]')!.click() })
  return document.querySelector<HTMLElement>('[data-plan-panel]')!
}
const row = (panel: HTMLElement, key: string) => panel.querySelector(`[data-plan-row="${key}"]`)?.textContent

describe('the plan panel', () => {
  it('says Claude Code did not report a session figure, with no percentage', async () => {
    const panel = await openPanel(weekOnly)
    expect(row(panel, 'session')).toBe('Current sessionClaude Code did not report a session figure')
    expect(row(panel, 'week')).toContain('31%')
    expect(row(panel, 'model')).toContain('12%')
  })

  it('shows a reported 0% as 0%', async () => {
    const panel = await openPanel({ ...weekOnly, sessionPct: 0 })
    expect(row(panel, 'session')).toBe('Current session0%')
  })

  it('shows the earlier figures with the failure note after a failed refresh', async () => {
    const note = 'Refresh failed Dec 23, 1:00 PM: no answer'
    const panel = await openPanel({ ...weekOnly, fetchedAt: iso(NOW - 12 * 60_000), refreshFailedAt: iso(NOW), note })
    expect(row(panel, 'week')).toContain('31%')
    expect(panel.textContent).toContain('Updated 12m ago')
    expect(panel.textContent).toContain(note)
  })
})

describe('usePlanLimits after a failed refresh', () => {
  it('waits 2 minutes and does not force, though the kept session window has ended', async () => {
    vi.useFakeTimers({ now: NOW })
    const planLimits = vi.fn(async (_force?: boolean): Promise<PlanLimits> => ({
      ...weekOnly, fetchedAt: iso(NOW - 10 * 60_000), sessionPct: 12, sessionResets: 'in 5 min',
      refreshFailedAt: iso(Date.now()), note: 'x',
    }))
    w.operator = { planLimits }
    // One `act` per 10 s, so React renders each answer before the next tick reads it.
    const pass = async (seconds: number) => {
      for (let s = 0; s < seconds; s += 10) await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    }
    const Probe = () => { usePlanLimits(); return null }
    await act(async () => { root.render(h(Probe)) })
    await pass(100)
    expect(planLimits).toHaveBeenCalledTimes(1)
    await pass(60)
    expect(planLimits.mock.calls).toEqual([[false], [false]])
  })
})
