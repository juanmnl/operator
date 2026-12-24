import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { TuningView } from './TuningView'
import type { PlanLimits } from '../../lib/plan-limits'
import type { TuningData } from '../../../shared/types'

// The Tuning page printed the figures kept after a failed refresh as the present reading, with no
// age and no failure (Review #4934 M1). The real page is rendered here.

let host: HTMLDivElement
let root: Root
const saved: Record<string, unknown> = {}
const g = globalThis as Record<string, unknown>
const w = window as unknown as Record<string, unknown>
const NOW = Date.parse('2026-12-23T18:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()
const NOTE = 'Refresh failed Dec 23, 1:00 PM: no answer'

const kept = (minutes: number, over: Partial<PlanLimits> = {}): PlanLimits => ({
  fetchedAt: iso(NOW - minutes * 60_000), refreshFailedAt: iso(NOW), note: NOTE,
  weekPct: 31, weekResets: 'Dec 29 at 1am (America/Guayaquil)', ...over,
})
const data = {
  days: 7, totalTokens: 1000, totalCost: 1, byEffort: [], byModel: [], toolOutput: [], unreadable: 0, generatedAt: iso(NOW),
  bySession: [{ sessionId: 's1', slug: 'a', name: 'a', tokens: 1000, cost: 1, turns: 3 }],
  byProject: [{ slug: 'a', name: 'a', tokens: 1000, cost: 1 }],
} as unknown as TuningData

beforeEach(() => {
  saved.act = g.IS_REACT_ACT_ENVIRONMENT
  saved.operator = w.operator
  g.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers({ now: NOW })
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

/** The text of the page's "Project share" section once the plan reading has arrived. */
async function share(limits: PlanLimits): Promise<string> {
  w.operator = { planLimits: async () => limits, getTuning: async () => data }
  await act(async () => { root.render(h(TuningView, { projects: [], saved: [] })) })
  await act(async () => { await vi.advanceTimersByTimeAsync(1500) }) // the hook reads after 1.2 s
  const section = [...host.querySelectorAll('section')].find((s) => s.textContent?.includes('Project share of the window'))
  return section?.textContent ?? ''
}

describe('the plan reading on the Tuning page', () => {
  it('shows 12-minute-old kept figures with their age and the failure', async () => {
    const text = await share(kept(12))
    expect(text).toContain('31% used')
    expect(text).toContain(`Last read 12m ago · ${NOTE}`)
  })

  it('shows no percentage from 9-hour-old kept figures, and still their age and the failure', async () => {
    const text = await share(kept(9 * 60))
    expect(text).not.toContain('31%')
    expect(text).toContain('no reading')
    expect(text).toContain(`Last read 9h ago · ${NOTE}`)
  })

  it('gives no age when the failed refresh has no figures behind it', async () => {
    const text = await share(kept(0, { weekPct: null, weekResets: null }))
    expect(text).toContain(NOTE)
    expect(text).not.toContain('Last read')
  })

  it('adds nothing after a refresh that worked', async () => {
    const text = await share(kept(1, { refreshFailedAt: undefined, note: undefined }))
    expect(text).toContain('31% used')
    expect(text).not.toContain('Last read')
  })
})

describe('a model with no price on the Tuning page', () => {
  const row = (model: string, priceKnown: boolean) => ({ model, priceKnown, inputTokens: 1, outputTokens: 1, cacheWriteTokens: 1, cacheReadTokens: 1, cost: 1, messages: 1 })
  const page = async (byModel: unknown[]) => {
    w.operator = { planLimits: async () => kept(1), getTuning: async () => ({ ...data, byModel }) }
    await act(async () => { root.render(h(TuningView, { projects: [], saved: [] })) })
    return host.querySelector('[data-unpriced-models]')?.textContent?.replace(/\u00a0/g, ' ')
  }

  it('is named, with the rates its cost is estimated at', async () => {
    expect(await page([row('claude-opus-5-6', true), row('claude-opus-5-7', false)]))
      .toMatch(/^Operator has no price for claude-opus-5-7\. Costs for it are estimates at Opus 5\.6 rates/)
  })

  it('is not mentioned when every price is known', async () => {
    expect(await page([row('claude-opus-5-6', true)])).toBeUndefined()
  })
})

describe('transcripts that could not be read, on the Tuning page', () => {
  const page = async (unreadable: number) => {
    w.operator = { planLimits: async () => kept(1), getTuning: async () => ({ ...data, unreadable }) }
    await act(async () => { root.render(h(TuningView, { projects: [], saved: [] })) })
    return host.querySelector('[data-unreadable-transcripts]')?.textContent?.replace(/\u00a0/g, ' ')
  }

  it('are counted, and the page says their usage is missing', async () => {
    expect(await page(1)).toBe('Operator could not read 1 transcript file or folder. Usage recorded there is missing from every number on this page.')
  })

  it('takes the plural', async () => {
    expect(await page(3)).toMatch(/^Operator could not read 3 transcript files or folders\./)
  })

  it('are not mentioned when every file was read', async () => {
    expect(await page(0)).toBeUndefined()
  })
})
