import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ArtifactReport, ReportHeadline } from '../../../../shared/types'
import { WorkPanel, type WorkApi } from './WorkPanel'
import { isCoordinatorRole } from '../../../lib/needs-you'
import { DEFAULT_LAYOUT, panelTabsFor, shownLayout, workTabOffered, type SessionLayout } from '../../../lib/session-layout'
import type { WorkAsk, WorkDispatch, WorkLaneOpen, WorkTask } from '../../../lib/work-graph'
import type { WorkLaneRow } from '../../../lib/work-lanes'

// THE REAL WORK TAB, held the way DashboardView and CanvasPanel hold it: one host that is mounted
// once, decides whether the lane shown is offered the tab, and gives the panel the project's tasks
// and lanes. Changing the lane changes the host's state; nothing is mounted again by the test.
// What is checked is what the user sees and what each key and click does.

type LaneId = 'op1' | 'code1' | 'op2'
const LANES: Record<LaneId, { key: string; projectId: string; roleId: string }> = {
  op1: { key: 'lane-op1', projectId: 'p1', roleId: 'operator' },
  code1: { key: 'lane-code1', projectId: 'p1', roleId: 'code' },
  op2: { key: 'lane-op2', projectId: 'p2', roleId: 'operator' },
}
/** A role's column. `open` lanes of the role (one unless said), each `t-<role>` then `t-<role>-2`…,
 *  all in `phase`; `asks` is the first lane's. */
type LaneOver = { open?: number; phase?: string; asks?: WorkAsk; sessions?: string[] }
const lanesOf = (ids: string[], over: Record<string, LaneOver> = {}): WorkLaneRow[] =>
  ids.map((roleId) => {
    const o = over[roleId] ?? {}
    const lanes: WorkLaneOpen[] = Array.from({ length: o.open ?? 1 }, (_, k) => ({ terminalId: k ? `t-${roleId}-${k + 1}` : `t-${roleId}`, claudeSessionId: o.sessions?.[k], phase: o.phase ?? 'waiting', asks: k === 0 ? o.asks ?? null : null }))
    return { roleId, name: roleId[0].toUpperCase() + roleId.slice(1), lanes, terminalId: (lanes.find((l) => l.asks) ?? lanes[0])?.terminalId ?? null, open: lanes.length }
  })
const SIX = ['operator', 'research', 'code', 'review', 'design', 'infra']

const at = (h: number, m = 0, day = 30) => new Date(2026, 11, day, h, m).toISOString()
const task = (id: string, over: Partial<WorkTask>): WorkTask => ({ id, text: id, roleId: 'code', status: 'done', fromRoleId: 'operator', createdAt: at(9), ...over })
const head = (id: number, over: Partial<ReportHeadline> = {}): ReportHeadline => ({ id, at: at(10), roleId: 'code', headline: `Report ${id}`, ...over })

// research t1 → #412 → code t2 → #415 → review t3 (cites both) and code t4, which is open.
const TASKS: WorkTask[] = [
  task('t1', { roleId: 'research', createdAt: at(9, 2), text: 'Find why the list loses its place' }),
  task('t2', { createdAt: at(9, 34), text: 'Key the list by lane (#412)' }),
  task('t3', { roleId: 'review', createdAt: at(10, 50), text: 'Review #415; #412 has the cause' }),
  task('t4', { createdAt: at(11, 42), text: 'Keep the selection across a lane change (#415)', status: 'running' }),
]
const HEADS: ReportHeadline[] = [head(415, { at: at(10, 47), headline: 'The list is keyed by lane' }), head(412, { at: at(9, 31), roleId: 'research', headline: 'The collector drops the key on restart' })]

interface HostState {
  lane: LaneId
  layouts: Partial<Record<LaneId, SessionLayout>>
  tasks: Record<string, WorkTask[]>
  dispatches: Record<string, WorkDispatch[]>
  lanes: Record<string, WorkLaneRow[]>
  rev: Record<string, number>
  width: number
}
let host: HTMLDivElement
let root: Root
let setHost: (fn: (s: HostState) => HostState) => void
let heads: Record<string, ReportHeadline[]>
let full: Record<string, Record<number, ArtifactReport>>
let reads: Array<[string, number | undefined]>
let failing: boolean
let asked: Array<[string, string[]]>
let inMain: { base?: string; merged: Record<string, boolean>; error?: string }
let answer: ((ids: string[]) => { base?: string; merged: Record<string, boolean>; error?: string }) | null
const HEAD_A = `4c1d0aa${'9'.repeat(33)}`, HEAD_B = `91be7f3${'0'.repeat(33)}`
let opened: string[]
let clock: number
let api: WorkApi
const saved: Array<() => void> = []
// CPU time of the test process. The renderer's types do not include Node's, so the one call
// used is typed here.
type Cpu = { user: number; system: number }
const cpuUsage = (since?: Cpu): Cpu => (globalThis as unknown as { process: { cpuUsage(since?: Cpu): Cpu } }).process.cpuUsage(since)

function Host({ initial }: { initial: HostState }) {
  const [s, set] = useState(initial)
  setHost = set
  const lane = LANES[s.lane]
  const work = workTabOffered({ projectId: lane.projectId, coordinator: isCoordinatorRole(lane.roleId) })
  const tabs = panelTabsFor(false, false, work)
  const stored = shownLayout(s.layouts[s.lane], false, work).panelTab
  const tab = tabs.includes(stored) ? stored : 'preview'
  return h('div', { 'data-host-tabs': tabs.join(' '), 'data-host-tab': tab },
    tab === 'work'
      ? h(WorkPanel, { projectId: lane.projectId, laneKey: lane.key, coordinator: lane.roleId, lanes: s.lanes[lane.projectId], tasks: s.tasks[lane.projectId], dispatches: s.dispatches[lane.projectId], reportsRev: s.rev[lane.projectId] ?? 0, onOpenLane: (id: string) => { opened.push(id) }, api, now: () => clock, width: s.width })
      : h('div', { 'data-host-other': tab }))
}

const P1_LANES = lanesOf(SIX, { code: { phase: 'running' } })
const P2_LANES = lanesOf(['operator', 'code'])
const base = (over: Partial<HostState> = {}): HostState => ({
  lane: 'op1', layouts: {}, width: 360,
  tasks: { p1: TASKS, p2: [task('z1', { createdAt: at(8), text: 'A task of the other project' })] },
  dispatches: { p1: [], p2: [] }, lanes: { p1: P1_LANES, p2: P2_LANES }, rev: { p1: 415, p2: 0 }, ...over,
})

const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); await Promise.resolve() }) }
const mount = async (over: Partial<HostState> = {}) => { await act(async () => { root.render(h(Host, { initial: base(over) })) }); await settle() }
const change = async (fn: (s: HostState) => HostState) => { await act(async () => { setHost(fn) }); await settle() }
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector<T>(sel)
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)]
const node = (key: string) => $$('[data-work-node]').find((el) => el.dataset.workNode === key)!
const nodeKeys = () => $$('[data-work-node]').map((el) => el.dataset.workNode)
const tops = () => Object.fromEntries($$('[data-work-node]').map((el) => [el.dataset.workNode, el.style.top]))
const click = async (el: Element | null | undefined) => { await act(async () => { el?.dispatchEvent(new MouseEvent('click', { bubbles: true })) }); await settle() }
const key = async (el: Element | null | undefined, k: string) => {
  const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
  await act(async () => { el?.dispatchEvent(ev) })
  await settle()
  return ev
}
const viewTab = (id: string) => $$('[data-work-view]').find((el) => el.dataset.workView === id)!
const filterTab = (id: string) => $$('[data-work-filter]').find((el) => el.dataset.workFilter === id)!
const count = (id: string) => $(`[data-work-count="${id}"]`)!.textContent
const card = () => $('[data-work-card]')
const scroller = () => $('[data-work-scroll]')!

// jsdom lays nothing out. The scroller's sizes are what the browser would report for the content
// the panel drew: the lane headers and the body's own height, in a view 200 px high.
const VIEW_H = 200
const scrollTops = new WeakMap<Element, number>()
const contentH = (el: Element) => {
  const body = el.querySelector<HTMLElement>('[data-work-body]')
  return body ? 26 + parseFloat(body.style.height) : el.querySelectorAll('[data-work-row]').length * 60
}
function fakeLayout() {
  const proto = HTMLElement.prototype
  const define = (name: string, desc: PropertyDescriptor) => {
    const old = Object.getOwnPropertyDescriptor(proto, name) ?? Object.getOwnPropertyDescriptor(Element.prototype, name)
    Object.defineProperty(proto, name, { configurable: true, ...desc })
    saved.push(() => { if (old) Object.defineProperty(proto, name, old); else delete (proto as unknown as Record<string, unknown>)[name] })
  }
  define('scrollHeight', { get(this: HTMLElement) { return this.hasAttribute('data-work-scroll') ? contentH(this) : 0 } })
  define('clientHeight', { get(this: HTMLElement) { return this.hasAttribute('data-work-scroll') ? VIEW_H : 0 } })
  define('scrollTop', {
    get(this: HTMLElement) { return scrollTops.get(this) ?? 0 },
    set(this: HTMLElement, v: number) { scrollTops.set(this, Math.max(0, Math.min(v, Math.max(0, contentH(this) - VIEW_H)))) },
  })
}
const scrollTo = async (top: number) => { const el = scroller(); el.scrollTop = top; await act(async () => { el.dispatchEvent(new Event('scroll', { bubbles: true })) }) }

beforeEach(() => {
  localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  heads = { p1: HEADS, p2: [] }
  full = { p1: { 415: { id: 415, at: at(10, 47), terminalId: 't9', projectId: 'p1', roleId: 'code', summary: 'The list is keyed by lane\nIt keeps its place across a restart.', artifacts: JSON.stringify([{ name: 'result.md', content: 'Checked in both themes.' }]) } } }
  reads = []; failing = false; opened = []; asked = []; inMain = { merged: {} }; answer = null; clock = Date.parse(at(12))
  api = {
    workReportHeadlines: async (projectId, limit) => { reads.push([projectId, limit]); if (failing) throw new Error('store closed'); return heads[projectId] ?? [] },
    workReport: async (projectId, id) => full[projectId]?.[id] ?? null,
    workMergedHeads: async (projectId, ids) => { asked.push([projectId, ids]); return answer ? answer(ids) : inMain },
  }
  fakeLayout()
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  while (saved.length) saved.pop()!()
})

describe('where the Work tab is', () => {
  it('is offered in the Operator lane only, first, and is the tab that lane opens on with no stored layout', async () => {
    await mount()
    expect(host.firstElementChild!.getAttribute('data-host-tabs')).toBe('work preview artifacts diff')
    expect($('[data-work-panel]')).not.toBeNull()
    await change((s) => ({ ...s, lane: 'code1' }))
    expect(host.firstElementChild!.getAttribute('data-host-tabs')).toBe('preview artifacts diff')
    expect([$('[data-work-panel]'), $('[data-host-other]')?.dataset.hostOther]).toEqual([null, 'preview'])
  })

  it('a stored Work tab shows Preview in a lane that is not offered it, and Work again in the Operator lane', async () => {
    const onWork = { ...DEFAULT_LAYOUT, panelOpen: true, panelTab: 'work' as const }
    await mount({ lane: 'code1', layouts: { code1: onWork, op1: onWork } })
    expect(host.firstElementChild!.getAttribute('data-host-tab')).toBe('preview')
    await change((s) => ({ ...s, lane: 'op1' }))
    expect(host.firstElementChild!.getAttribute('data-host-tab')).toBe('work')
    // An Operator lane whose stored layout names another tab keeps it.
    await change((s) => ({ ...s, layouts: { ...s.layouts, op1: { ...DEFAULT_LAYOUT, panelTab: 'diff' } } }))
    expect(host.firstElementChild!.getAttribute('data-host-tab')).toBe('diff')
  })
})

describe('the graph', () => {
  it('draws one node a row in its lane\'s column, with the lane headers and the counts', async () => {
    await mount()
    expect(nodeKeys()).toEqual(['t:t1', 'r:412', 't:t2', 'r:415', 't:t3', 't:t4'])
    expect($$('[data-work-head]').map((el) => el.textContent)).toEqual(['Operator', 'Research', 'Code', 'Review', 'Design', 'Infra'])
    expect([count('all'), count('needs')]).toEqual(['6', '0'])
    expect(node('t:t4').getAttribute('aria-label')).toBe('Task to Code, running, 11:42: Keep the selection across a lane change (#415)')
    expect(node('r:412').getAttribute('aria-label')).toBe('Report #412 from Research, 09:31: The collector drops the key on restart')
    expect($('[data-work-today]')!.textContent).toBe('30 Dec')
    // At 360 px only the open task is titled; at 603 px every row is.
    expect($$('[data-work-title]').map((el) => el.dataset.workTitle)).toEqual(['t:t4'])
    await change((s) => ({ ...s, width: 603 }))
    expect($$('[data-work-title]')).toHaveLength(6)
    expect($('[data-work-today]')!.textContent).toBe('Wed 30 Dec')
  })

  it('selecting a node draws its chain, leaves every node in place and takes the colour from the rest', async () => {
    await mount()
    const before = tops()
    expect($$('[data-work-chain]')).toHaveLength(0)
    await click(node('t:t3'))
    expect(tops()).toEqual(before)
    expect($$('[data-work-chain]')).toHaveLength(2)
    expect($$('[data-work-ring]')).toHaveLength(1)
    expect($$('[data-work-node]').filter((el) => el.dataset.workFaint).map((el) => el.dataset.workNode)).toEqual(['t:t1', 't:t2', 't:t4'])
    expect(nodeKeys()).toHaveLength(6)
  })

  it('counts and times are in the mono face', async () => {
    await mount()
    await click(node('t:t3'))
    const mono = (el: Element | null) => { for (let e = el as HTMLElement | null; e; e = e.parentElement) if (e.style.fontFamily) return e.style.fontFamily; return '' }
    for (const sel of ['[data-work-count="all"]', '[data-work-count="needs"]', '[data-work-time]', '[data-work-today]', '[data-work-card-time]', '[data-work-chip]'])
      expect(mono($(sel)), sel).toBe('var(--font-mono)')
  })

  it('says "lane", and offers no Approve, Decline, Retry or Route', async () => {
    await mount({ dispatches: { p1: [{ id: 'h1', at: at(11, 50), fromRoleId: 'review', toRoleId: 'infra', task: 'Restart the build runner', outcome: 'pending-approval' }], p2: [] } })
    expect(count('needs')).toBe('1')
    await click(node('d:h1'))
    expect(card()!.textContent).toContain('Held for approval')
    expect(card()!.textContent).toContain('the Review lane')
    expect($('[data-work-card-lane]')!.textContent).toBe('Infra lane')
    expect($('[data-work-head]')!.title).toBe('Operator lane')
    const buttons = $$('button').map((b) => (b.textContent ?? '').trim()).filter(Boolean)
    expect(buttons.filter((t) => /approve|decline|retry|route/i.test(t))).toEqual([])
    expect(host.textContent).not.toMatch(/\b(agent|session|worker)s?\b/i)
  })
})

describe('what is held, and what a change of lane resets', () => {
  it('Graph or List and the filter are the project\'s; the selection, the card and the added days are not kept', async () => {
    const yesterday = [task('y1', { createdAt: at(17, 0, 29), text: 'A task of the day before' })]
    await mount({ tasks: { p1: [...yesterday, ...TASKS], p2: [task('z1', { createdAt: at(8), text: 'A task of the other project' })] } })
    const panel = $('[data-work-panel]')
    await click($('[data-work-earlier]'))
    expect(nodeKeys()).toContain('t:y1')
    await click(node('t:t3'))
    expect(card()).not.toBeNull()
    await click(viewTab('list'))
    await click(filterTab('needs'))
    expect($('[data-work-list]') ?? $('[data-work-none]')).not.toBeNull()

    // The other project's Operator lane: the same panel, its own project's view, nothing selected.
    await change((s) => ({ ...s, lane: 'op2' }))
    expect($('[data-work-panel]')).toBe(panel)
    expect($('[data-work-panel]')!.dataset.workPanel).toBe('p2')
    expect([viewTab('graph').getAttribute('aria-selected'), filterTab('all').getAttribute('aria-selected')]).toEqual(['true', 'true'])
    expect([card(), $$('[data-work-ring]').length, nodeKeys()]).toEqual([null, 0, ['t:z1']])

    // Back: List and Needs you are as they were left; the selection, the card and the day are not.
    await change((s) => ({ ...s, lane: 'op1' }))
    expect($('[data-work-panel]')).toBe(panel)
    expect([viewTab('list').getAttribute('aria-selected'), filterTab('needs').getAttribute('aria-selected')]).toEqual(['true', 'true'])
    expect(card()).toBeNull()
    await click(filterTab('all'))
    expect($$('[data-work-row]').map((el) => el.dataset.workRow)).not.toContain('t:y1')
    expect($$('[data-work-row][aria-pressed="true"]')).toHaveLength(0)
    // And after the tab itself went away and came back (a lane that is not offered it).
    await change((s) => ({ ...s, lane: 'code1' }))
    await change((s) => ({ ...s, lane: 'op1' }))
    expect(viewTab('list').getAttribute('aria-selected')).toBe('true')
  })
})

describe('rows do not move', () => {
  const more = task('t5', { roleId: 'review', createdAt: at(11, 55), text: 'Review the selection fix', status: 'running' })

  it('at the newest row the view follows a node that arrives', async () => {
    await mount()
    const el = scroller()
    expect(el.scrollTop).toBe(el.scrollHeight - VIEW_H)
    await change((s) => ({ ...s, tasks: { ...s.tasks, p1: [...TASKS, more] } }))
    expect(nodeKeys()).toContain('t:t5')
    expect(el.scrollTop).toBe(el.scrollHeight - VIEW_H)
    expect($('[data-work-latest]')).toBeNull()
  })

  it('scrolled up, a node that arrives moves nothing on screen and offers Latest', async () => {
    await mount({ tasks: { p1: [...Array.from({ length: 12 }, (_, k) => task(`old${k}`, { createdAt: at(8, k) })), ...TASKS], p2: [] } })
    const el = scroller()
    await scrollTo(40)
    const before = tops()
    await change((s) => ({ ...s, tasks: { ...s.tasks, p1: [...s.tasks.p1, more] } }))
    expect(el.scrollTop).toBe(40)
    for (const [k, top] of Object.entries(before)) expect(tops()[k]).toBe(top)
    await click($('[data-work-latest]'))
    expect(el.scrollTop).toBe(el.scrollHeight - VIEW_H)
    expect($('[data-work-latest]')).toBeNull()
  })

  it('an earlier day is added above, and the rows on screen stay where they are', async () => {
    await mount({ tasks: { p1: [task('y1', { createdAt: at(17, 0, 29) }), task('y2', { createdAt: at(18, 0, 29) }), ...TASKS], p2: [] } })
    const el = scroller()
    await scrollTo(10)
    const h0 = el.scrollHeight
    expect($('[data-work-earlier]')!.textContent).toBe('Show 29 Dec 2')
    await click($('[data-work-earlier]'))
    expect(nodeKeys().slice(0, 2)).toEqual(['t:y1', 't:y2'])
    expect(el.scrollTop).toBe(10 + el.scrollHeight - h0)
    expect($$('[data-work-day]').map((d) => d.dataset.workDay)).toEqual(['2026-12-29', '2026-12-30'])
    expect($('[data-work-earlier]')).toBeNull()
  })

  it('scrolled up, a report read late that belongs above the rows on screen moves none of them', async () => {
    await mount({ tasks: { p1: [...Array.from({ length: 12 }, (_, k) => task(`old${k}`, { createdAt: at(8, k) })), ...TASKS], p2: [] } })
    const el = scroller()
    await scrollTo(150)
    const before = tops()
    // Filed at 08:00 and read now: its row is the first of the day.
    heads.p1 = [...HEADS, head(400, { at: at(8, 0), roleId: 'research', headline: 'Filed early, read late' })]
    await change((st) => ({ ...st, rev: { ...st.rev, p1: 416 } }))
    expect(nodeKeys()[0]).toBe('r:400')
    // Every row is one row lower in the content, and the view moved down by the same amount.
    const moved = parseFloat(tops()['t:t4']) - parseFloat(before['t:t4'])
    expect(moved).toBe(22)
    expect(el.scrollTop).toBe(150 + moved)
    expect($('[data-work-latest]')).toBeNull()
  })

  it('a task that ends keeps its row, the rows below keep theirs, and the selection stays', async () => {
    const tail = task('t6', { roleId: 'research', createdAt: at(11, 58), text: 'Read the restart path' })
    await mount({ tasks: { p1: [...TASKS, tail], p2: [] } })
    await click(node('t:t4'))
    const before = tops()
    expect(node('t:t4').dataset.workState).toBe('running')
    await change((s) => ({ ...s, tasks: { ...s.tasks, p1: s.tasks.p1.map((t) => (t.id === 't4' ? { ...t, status: 'done' as const, doneAt: at(11, 59) } : t)) } }))
    expect(node('t:t4').dataset.workState).toBe('ended')
    expect(tops()).toEqual(before)
    expect(node('t:t4').getAttribute('aria-pressed')).toBe('true')
    expect(card()!.dataset.workCard).toBe('t:t4')
    expect($('[data-work-card-state]')!.textContent).toBe('Turn ended')
  })
})

describe('a new day', () => {
  const NIGHT: WorkTask[] = [
    task('e1', { createdAt: at(23, 30), text: 'Ended before midnight' }),
    task('r1', { status: 'running', createdAt: at(23, 40), text: 'Still running at midnight' }),
    task('b1', { roleId: 'review', status: 'running', blockedAt: at(23, 52), createdAt: at(23, 50), text: 'Blocked before midnight' }),
  ]
  const HELD: WorkDispatch[] = [{ id: 'h1', at: at(23, 58), fromRoleId: 'review', toRoleId: 'infra', task: 'Restart the build runner', outcome: 'pending-approval' }]

  it('the first record after midnight hides no open work, keeps the open card and keeps Needs you', async () => {
    heads.p1 = []
    await mount({ tasks: { p1: NIGHT, p2: [] }, dispatches: { p1: HELD, p2: [] } })
    await click(node('t:b1'))
    expect([nodeKeys(), count('needs'), card()!.dataset.workCard]).toEqual([['t:e1', 't:r1', 't:b1', 'd:h1'], '2', 't:b1'])
    const first = task('n1', { createdAt: at(0, 2, 31), text: 'The first task of the new day' })
    await change((st) => ({ ...st, tasks: { ...st.tasks, p1: [...NIGHT, first] } }))
    // The task that ended is behind `Show 30 Dec`. Everything open is still drawn, under its day.
    expect(nodeKeys()).toEqual(['t:r1', 't:b1', 'd:h1', 't:n1'])
    expect($$('[data-work-day]').map((d) => d.dataset.workDay)).toEqual(['2026-12-30', '2026-12-31'])
    expect([count('all'), count('needs')]).toEqual(['4', '2'])
    expect([card()!.dataset.workCard, node('t:b1').getAttribute('aria-pressed')]).toEqual(['t:b1', 'true'])
    expect($('[data-work-earlier]')!.textContent).toBe('Show 30 Dec 1')
    await click(viewTab('list'))
    await click(filterTab('needs'))
    expect($$('[data-work-row]').map((el) => el.dataset.workRow)).toEqual(['t:b1', 'd:h1'])
  })

  it('a selected node that has ended stays drawn, with its card, when the day changes', async () => {
    heads.p1 = []
    await mount({ tasks: { p1: NIGHT, p2: [] } })
    await click(node('t:e1'))
    await change((st) => ({ ...st, tasks: { ...st.tasks, p1: [...NIGHT, task('n1', { createdAt: at(0, 2, 31) })] } }))
    expect([nodeKeys(), card()!.dataset.workCard]).toEqual([['t:e1', 't:r1', 't:b1', 't:n1'], 't:e1'])
  })

  it('selecting an old open task, by a click or by a key, shows no other day; a chip for a report that is not drawn still adds its day', async () => {
    heads.p1 = [head(300, { at: at(10, 0, 27), roleId: 'research', headline: 'An old report' })]
    const filler = (day: number) => Array.from({ length: 5 }, (_, k) => task(`f${day}-${k}`, { roleId: SIX[1 + (k % 5)], createdAt: at(9, k, day) }))
    const mine = [
      task('old', { status: 'running', createdAt: at(9, 0, 20), text: 'Open since the 20th' }),
      ...filler(26), ...filler(27),
      task('stuck', { roleId: 'review', status: 'running', blockedAt: at(8, 5, 28), createdAt: at(8, 0, 28), text: 'Blocked on the 28th' }),
      ...filler(28), ...filler(29),
      task('new', { roleId: 'review', createdAt: at(9, 0, 31), text: 'New today, after #300' }),
    ]
    await mount({ tasks: { p1: mine, p2: [] } })
    expect(nodeKeys()).toEqual(['t:old', 't:stuck', 't:new'])
    await click(node('t:old'))
    expect([nodeKeys(), card()!.dataset.workCard]).toEqual([['t:old', 't:stuck', 't:new'], 't:old'])
    // Arrow up from the newest task goes to the blocked one, in the same column.
    node('t:new').focus()
    await key(node('t:new'), 'ArrowUp')
    expect([nodeKeys(), node('t:stuck').getAttribute('aria-pressed')]).toEqual([['t:old', 't:stuck', 't:new'], 'true'])
    expect($('[data-work-earlier]')!.textContent).toBe('Show 29 Dec 5')
    // The report of the 27th is not drawn: its chip shows the days back to it.
    await click(node('t:new'))
    await click($('[data-work-card-from] [data-work-chip]'))
    expect(card()!.dataset.workCard).toBe('r:300')
    expect(nodeKeys()).toHaveLength(3 + 5 + 5 + 5 + 1)
    expect($$('[data-work-day]').map((d) => d.dataset.workDay)).toEqual(['2026-12-20', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-31'])
  })

  it('many old open tasks: the newest eight are drawn and one button draws the rest; the focus stays in the tab', async () => {
    heads.p1 = []
    const old = Array.from({ length: 11 }, (_, k) => task(`o${k}`, { status: 'running', roleId: SIX[1 + (k % 5)], createdAt: at(9, 0, 10 + k), text: `Open since ${10 + k} Dec` }))
    await mount({ tasks: { p1: [...old, task('n1', { createdAt: at(9, 0, 31) })], p2: [] } })
    expect(nodeKeys()).toEqual([...old.slice(3).map((t) => `t:${t.id}`), 't:n1'])
    const more = $('[data-work-older-open]')!
    expect(more.textContent).toBe('3older open tasks')
    more.focus()
    await click(more)
    expect(nodeKeys()).toHaveLength(12)
    expect($('[data-work-older-open]')).toBeNull()
    expect(host.contains(document.activeElement) && document.activeElement !== document.body).toBe(true)
  })
})

describe('a lane that waits on the user', () => {
  it('with no open task it has no node: it is listed above the graph, counted in Needs you, and opens the lane', async () => {
    await mount({ lanes: { p1: lanesOf(SIX, { research: { phase: 'approval', asks: 'approval' } }), p2: P2_LANES } })
    const row = $('[data-work-asking]')!
    expect([row.dataset.workAsking, row.textContent, count('needs')]).toEqual(['t-research', 'Research lane waits for an\u00a0approval', '1'])
    await click(row)
    expect(opened).toEqual(['t-research'])
    await click(viewTab('list'))
    await click(filterTab('needs'))
    expect([$$('[data-work-row]').length, $('[data-work-none]'), $('[data-work-asking]') !== null]).toEqual([0, null, true])
  })
})

describe('which commits are in main', () => {
  it('asks after the reports are read, 1,000 commits a call; false reads "commit not in local main" with the squash note; an error, a rejection and a missing commit say nothing', async () => {
    const id = (n: number) => n.toString(16).padStart(40, '0')
    heads.p1 = Array.from({ length: 2300 }, (_, k) => head(5000 - k, { at: at(10, 0, 29), roleId: 'code', branch: `operator/b${k}`, head: id(k) }))
    heads.p1[0] = { ...heads.p1[0], at: at(11, 0) }; heads.p1[1] = { ...heads.p1[1], at: at(11, 1) }; heads.p1[2] = { ...heads.p1[2], at: at(11, 2) }
    heads.p1.push(head(100, { at: at(11, 3) }), head(101, { at: at(11, 4), branch: 'operator/old', head: id(2) }))
    // First 1,000: #5000 not in main, #4999 missing from the repository. Second 1,000: git did not answer. Third: thrown.
    answer = (ids) => { const k = asked.length; if (k === 3) throw new Error('closed'); return k === 2 ? { merged: { [ids[0]]: true }, error: 'git: timed out' } : { base: 'main', merged: Object.fromEntries(ids.filter((h) => h !== id(1)).map((h) => [h, h !== id(0)])) } }
    await mount()
    await settle(); await settle()
    expect(asked.map(([p, ids]) => [p, ids.length])).toEqual([['p1', 1000], ['p1', 1000], ['p1', 300]])
    expect(new Set(asked.flatMap(([, ids]) => ids)).size).toBe(2300)
    const says = async (n: number) => { await click(node(`r:${n}`)); const el = $('[data-work-card-base]'); return el ? [el.textContent, el.getAttribute('title')] : null }
    expect(await says(5000)).toEqual(['commit not in local main', 'A squash or rebase merge also reads this way'])
    expect(await says(4999)).toBeNull()
    expect(await says(4998)).toEqual(['commit in local main', null])
    expect(await says(101)).toEqual(['commit in local main', null])
    expect(await says(100)).toBeNull()
    expect($('[data-work-card-branch]')).toBeNull()
  })

  it('is not asked while the window is hidden, and is asked when it is shown; old reports with no commit ask nothing', async () => {
    let hidden = true
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    saved.push(() => { delete (document as unknown as Record<string, unknown>).hidden })
    heads.p1 = [head(415, { at: at(10, 47), branch: 'operator/x', head: HEAD_A })]
    await mount()
    expect([reads.length, asked.length]).toEqual([0, 0])
    hidden = false
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) }); await settle()
    expect(asked).toEqual([['p1', [HEAD_A]]])
    // A new report is read: asked again. Reports without a commit: nothing to ask.
    heads.p1 = HEADS
    await change((s) => ({ ...s, rev: { ...s.rev, p1: 416 } }))
    expect(asked).toHaveLength(1)
  })

  it('a merge files no report: the card is right again when a report\'s card opens and when the window is shown, with no call per render and none while hidden', async () => {
    let hidden = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    saved.push(() => { delete (document as unknown as Record<string, unknown>).hidden })
    heads.p1 = [head(415, { at: at(10, 47), branch: 'operator/x', head: HEAD_A }), head(412, { at: at(9, 31), roleId: 'research', branch: 'operator/y', head: HEAD_B })]
    inMain = { base: 'main', merged: { [HEAD_A]: false, [HEAD_B]: false } }
    await mount()
    expect(asked).toEqual([['p1', [HEAD_A, HEAD_B]]])
    const says = () => $('[data-work-card-base]')?.textContent
    await click(node('r:415'))
    expect([says(), asked.slice(1)]).toEqual(['commit not in local main', [['p1', [HEAD_A]]]])
    // Both branches are merged while the tab stays open. New tasks and renders ask nothing.
    inMain = { base: 'main', merged: { [HEAD_A]: true, [HEAD_B]: true } }
    for (let k = 0; k < 5; k++) await change((s) => ({ ...s, tasks: { ...s.tasks, p1: [...s.tasks.p1, task(`n${k}`, { createdAt: at(11, 40 + k) })] } }))
    expect([says(), asked.length]).toEqual(['commit not in local main', 2])
    // Another report's card: its commit is asked for, and only its own.
    await click(node('r:412'))
    expect([says(), asked.slice(2)]).toEqual(['commit in local main', [['p1', [HEAD_B]]]])
    // Back to the first: asked again, and it is right now.
    await click(node('r:415'))
    expect([says(), asked.slice(3)]).toEqual(['commit in local main', [['p1', [HEAD_A]]]])
    // Reverted while the window is hidden: nothing is asked then, all of it when it is shown.
    inMain = { base: 'main', merged: { [HEAD_A]: false, [HEAD_B]: false } }
    hidden = true
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) }); await settle()
    await click(node('r:412'))
    expect(asked).toHaveLength(4)
    hidden = false
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) }); await settle()
    expect([says(), asked.slice(4)]).toEqual(['commit not in local main', [['p1', [HEAD_A, HEAD_B]]]])
    // An error for the card's own question leaves what was known.
    answer = () => ({ merged: {}, error: 'git: timed out' })
    await click(node('r:415'))
    expect(says()).toBe('commit not in local main')
  })
})

describe('the Operator lane\'s own question', () => {
  it('a turn that ended on a question to the user is counted and listed; a lane only between turns is not', async () => {
    await mount({ lanes: { p1: lanesOf(SIX, { operator: { asks: 'decision' } }), p2: P2_LANES } })
    expect([$('[data-work-asking]')!.textContent, count('needs')]).toEqual(['Operator lane ended its turn on a\u00a0question', '1'])
    await change((st) => ({ ...st, lanes: { ...st.lanes, p1: lanesOf(SIX) } }))
    expect([$('[data-work-asking]'), count('needs')]).toEqual([null, '0'])
  })
})

describe('the focus is never lost', () => {
  const inTab = () => host.contains(document.activeElement) && document.activeElement !== document.body

  it('after a From chip the card has the focus, and Escape closes it', async () => {
    await mount()
    await click(node('t:t3'))
    const chip = $<HTMLElement>('[data-work-card-from] [data-work-chip]')!
    chip.focus()
    await click(chip)
    expect(card()!.dataset.workCard).toBe('r:412')
    expect(document.activeElement).toBe(card())
    // A Cited by chip the same.
    const by = $<HTMLElement>('[data-work-card-from] [data-work-chip]')!
    by.focus()
    await click(by)
    expect(document.activeElement).toBe(card())
    const esc = await key(document.activeElement, 'Escape')
    expect([esc.defaultPrevented, card()]).toEqual([true, null])
    expect(inTab()).toBe(true)
  })

  it('a click on the tab\'s own text leaves the focus on the tab, where Escape and the arrows still work', async () => {
    await mount()
    await click(node('t:t3'))
    const panel = $<HTMLElement>('[data-work-panel]')!
    expect(panel.tabIndex).toBe(-1)
    panel.focus()
    const esc = await key(panel, 'Escape')
    expect([esc.defaultPrevented, card()]).toEqual([true, null])
    panel.focus()
    const down = await key(panel, 'ArrowDown')
    expect([down.defaultPrevented, (document.activeElement as HTMLElement).dataset.workNode]).toEqual([true, 't:t3'])
  })

  it('in the report view a click on the text leaves the focus on the view, and Escape goes back', async () => {
    await mount()
    await click(node('r:415'))
    await click($('[data-work-open-report]'))
    const view = $<HTMLElement>('[data-work-report]')!
    expect(view.tabIndex).toBe(-1)
    view.focus()
    const esc = await key($('[data-work-report-summary]'), 'Escape')
    expect([esc.defaultPrevented, $('[data-work-report]')]).toEqual([true, null])
    expect(document.activeElement).toBe(card())
  })

  it('Read it again in the report view, and Show <day>, Read again and Latest in the tab, remove themselves and leave the focus inside', async () => {
    let fail = true
    api.workReport = async (projectId, id) => { if (fail) throw new Error('store closed'); return full[projectId]?.[id] ?? null }
    await mount({ tasks: { p1: [task('y1', { createdAt: at(17, 0, 29) }), ...Array.from({ length: 12 }, (_, k) => task(`old${k}`, { createdAt: at(8, k) })), ...TASKS], p2: [] } })
    await click(node('r:415'))
    await click($('[data-work-open-report]'))
    fail = false
    const again = $<HTMLElement>('[data-work-report-retry]')!
    again.focus()
    await click(again)
    expect([$('[data-work-report-retry]'), document.activeElement]).toEqual([null, $('[data-work-report]')])
    await key(document.activeElement, 'Escape')
    await key(document.activeElement, 'Escape')
    expect(card()).toBeNull()

    const earlier = $<HTMLElement>('[data-work-earlier]')!
    earlier.focus()
    await click(earlier)
    expect([$('[data-work-earlier]'), inTab()]).toEqual([null, true])

    failing = true
    await change((st) => ({ ...st, rev: { ...st.rev, p1: 416 } }))
    failing = false
    const retry = $<HTMLElement>('[data-work-retry]')!
    retry.focus()
    await click(retry)
    expect([$('[data-work-retry]'), inTab()]).toEqual([null, true])

    await scrollTo(40)
    await change((st) => ({ ...st, tasks: { ...st.tasks, p1: [...st.tasks.p1, task('t5', { createdAt: at(11, 59) })] } }))
    const latest = $<HTMLElement>('[data-work-latest]')!
    latest.focus()
    await click(latest)
    expect([$('[data-work-latest]'), inTab()]).toEqual([null, true])
    // The focus that was put back is on a node, so the keys work at once.
    const esc = await key(document.activeElement, 'ArrowUp')
    expect(esc.defaultPrevented).toBe(true)
  })

  it('the focus is not taken when it was outside the tab', async () => {
    const other = document.createElement('button')
    document.body.appendChild(other)
    await mount()
    other.focus()
    await act(async () => { other.dispatchEvent(new FocusEvent('focusin', { bubbles: true })) })
    await change((st) => ({ ...st, rev: { ...st.rev, p1: 416 } }))
    expect(document.activeElement).toBe(other)
    other.blur()
    await change((st) => ({ ...st, rev: { ...st.rev, p1: 417 } }))
    expect(document.activeElement).toBe(document.body)
    other.remove()
  })
})

describe('reading the reports', () => {
  it('reads once when the tab is shown, again when a report is filed, and not on any other render', async () => {
    await mount()
    expect(reads).toEqual([['p1', 600]])
    await change((s) => ({ ...s, width: 426 }))
    await click(node('t:t3'))
    await change((s) => ({ ...s, tasks: { ...s.tasks, p1: [...TASKS] } }))
    expect(reads).toHaveLength(1)
    heads.p1 = [head(417, { at: at(11, 50), roleId: 'review', headline: 'Approve with one change' }), ...HEADS]
    await change((s) => ({ ...s, rev: { ...s.rev, p1: 417 } }))
    expect(reads).toEqual([['p1', 600], ['p1', 600]])
    expect(nodeKeys()).toContain('r:417')
    // Another project's report is not a reason to read this one's.
    await change((s) => ({ ...s, rev: { ...s.rev, p2: 9 } }))
    expect(reads).toHaveLength(2)
  })

  it('does not read while the window is hidden, and reads when it is shown', async () => {
    let hidden = true
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    saved.push(() => { delete (document as unknown as Record<string, unknown>).hidden })
    await mount()
    expect(reads).toEqual([])
    expect(nodeKeys()).toEqual(['t:t1', 't:t2', 't:t3', 't:t4'])
    hidden = false
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await settle()
    expect(reads).toEqual([['p1', 600]])
    expect(nodeKeys()).toContain('r:415')
  })

  it('a read that fails says so and draws the tasks; Read again brings the reports', async () => {
    failing = true
    await mount()
    expect($('[data-work-failed]')!.textContent).toContain('The reports could not be read.')
    expect(nodeKeys()).toEqual(['t:t1', 't:t2', 't:t3', 't:t4'])
    failing = false
    await click($('[data-work-retry]'))
    expect($('[data-work-failed]')).toBeNull()
    expect(nodeKeys()).toEqual(['t:t1', 'r:412', 't:t2', 'r:415', 't:t3', 't:t4'])
    // A later failure keeps the reports that were read.
    failing = true
    await change((s) => ({ ...s, rev: { ...s.rev, p1: 416 } }))
    expect($('[data-work-failed]')!.textContent).toContain('could not be read again. Those\u00a0read before are\u00a0shown.')
    expect(nodeKeys()).toContain('r:415')
  })

  it('while the first read is out the tasks are drawn and the tab says it is reading', async () => {
    let release: (rows: ReportHeadline[]) => void = () => {}
    api = { ...api, workReportHeadlines: () => new Promise<ReportHeadline[]>((res) => { release = res }) }
    await mount()
    expect($('[data-work-loading]')!.textContent).toContain('Reading the')
    expect(nodeKeys()).toEqual(['t:t1', 't:t2', 't:t3', 't:t4'])
    await act(async () => { release(HEADS) })
    await settle()
    expect($('[data-work-loading]')).toBeNull()
    expect(nodeKeys()).toContain('r:412')
  })
})

describe('edge cases', () => {
  it('a project with no work says so', async () => {
    heads.p1 = []
    await mount({ tasks: { p1: [], p2: [] } })
    expect($('[data-work-empty]')!.textContent).toContain('No work has been handed out')
    expect([count('all'), count('needs'), $('[data-work-scroll]')]).toEqual(['0', '0', null])
  })

  it('a project with one lane draws one column and says what the graph is for', async () => {
    heads.p1 = []
    await mount({ lanes: { p1: lanesOf(['operator']), p2: P2_LANES }, tasks: { p1: [task('solo', { roleId: 'operator', fromRoleId: undefined, text: 'Tidy the notes' })], p2: [] } })
    expect($$('[data-work-head]')).toHaveLength(1)
    expect($('[data-work-one-lane]')!.textContent).toContain('This project has one lane.')
    expect(nodeKeys()).toEqual(['t:solo'])
    expect($$('[data-work-line]')).toHaveLength(0)
  })

  it('300 nodes: all drawn, within a CPU budget that a loaded machine still meets', async () => {
    const roles = ['research', 'code', 'review', 'design', 'infra']
    const many = Array.from({ length: 200 }, (_, k) => task(`m${k}`, { roleId: roles[k % 5], createdAt: at(8 + Math.floor(k / 60), k % 60), text: `Task ${k} cites #${1000 + (k % 100)}` }))
    heads.p1 = Array.from({ length: 100 }, (_, k) => head(1000 + k, { roleId: roles[k % 5], at: at(7, k % 60) }))
    const cpu = cpuUsage()
    await mount({ tasks: { p1: many, p2: [] }, width: 603 })
    const used = cpuUsage(cpu)
    expect(nodeKeys()).toHaveLength(300)
    expect(count('all')).toBe('300')
    // CPU time of this process, not wall time: waiting for a busy machine does not count.
    expect((used.user + used.system) / 1000).toBeLessThan(4000)
    const sel = cpuUsage()
    await click(node('t:m150'))
    expect((cpuUsage(sel).user + cpuUsage(sel).system) / 1000).toBeLessThan(4000)
    expect($$('[data-work-ring]')).toHaveLength(1)
  })

  it('several lanes of one role are one column, and the card says how many are open', async () => {
    await mount({ lanes: { p1: lanesOf(SIX, { code: { open: 2, phase: 'running' } }), p2: P2_LANES } })
    expect($$('[data-work-head]')).toHaveLength(6)
    await click(node('t:t4'))
    expect(card()!.textContent).toContain('2 open')
    // The task names neither lane: the card says that its state is not known.
    expect([node('t:t4').dataset.workState, $('[data-work-card-note]')!.textContent]).toEqual(['waiting', '2 Code lanes are open and the task names none of them, so its state is not\u00a0known.'])
  })

  it('two lanes of one role: each task has the state of its own lane, and Open lane shows that lane', async () => {
    const lanes = { p1: lanesOf(SIX, { code: { open: 2, phase: 'running', asks: 'asking', sessions: ['s-1', 's-2'] } }), p2: P2_LANES }
    // The first Code lane asks and the second runs. The task of the second is the newer one.
    const mine = [task('a', { status: 'running', claudeSessionId: 's-1', createdAt: at(11, 0), text: 'For the first Code lane' }), task('b', { status: 'running', claudeSessionId: 's-2', createdAt: at(11, 30), text: 'For the second Code lane' })]
    await mount({ lanes, tasks: { p1: mine, p2: [] } })
    expect([node('t:a').dataset.workState, node('t:b').dataset.workState, count('needs')]).toEqual(['needs-you', 'running', '1'])
    await click(node('t:a')); await click($('[data-work-open-lane]'))
    await click(node('t:b')); await click($('[data-work-open-lane]'))
    expect(opened).toEqual(['t-code', 't-code-2'])
    expect($('[data-work-card-note]')).toBeNull()
    // A restart has numbered the terminals again: each task still names the old number of the
    // other lane. The session id decides.
    await change((st) => ({ ...st, tasks: { ...st.tasks, p1: [{ ...mine[0], terminalId: 't-code-2' }, { ...mine[1], terminalId: 't-code' }] } }))
    expect([node('t:a').dataset.workState, node('t:b').dataset.workState]).toEqual(['needs-you', 'running'])
    opened = []
    await click(node('t:a')); await click($('[data-work-open-lane]'))
    expect(opened).toEqual(['t-code'])
  })

  it('a suspended lane\'s task is not shown on the other lane of its role: the card says its lane is not open, and Open lane opens nothing', async () => {
    // Code lane A (s-a) is suspended, so only B (s-b) is open. A holds the newer task; B asks.
    const lanes = { p1: lanesOf(SIX, { code: { phase: 'asking', asks: 'asking', sessions: ['s-b'] } }), p2: P2_LANES }
    const mine = [task('b', { status: 'running', claudeSessionId: 's-b', createdAt: at(11, 0), text: 'For lane B' }), task('a', { status: 'running', claudeSessionId: 's-a', createdAt: at(11, 30), text: 'For lane A' })]
    await mount({ lanes, tasks: { p1: mine, p2: [] } })
    expect([node('t:a').dataset.workState, node('t:b').dataset.workState, count('needs')]).toEqual(['waiting', 'needs-you', '1'])
    await click(node('t:a'))
    expect($('[data-work-card-note]')!.textContent).toBe('Its lane is not open. The Code lane that is open is another\u00a0one.')
    expect($('[data-work-open-lane]')!.getAttribute('aria-disabled')).toBe('true')
    await click($('[data-work-open-lane]'))
    await click(node('t:b')); await click($('[data-work-open-lane]'))
    expect(opened).toEqual(['t-code'])
  })

  it('a lane with two open tasks: the card says that the state is a guess', async () => {
    await mount({ tasks: { p1: [...TASKS, task('t9', { status: 'running', createdAt: at(11, 50), text: 'A second open task for Code' })], p2: [] } })
    await click(node('t:t4'))
    expect([node('t:t4').dataset.workState, node('t:t9').dataset.workState]).toEqual(['waiting', 'running'])
    expect($('[data-work-card-note]')!.textContent).toBe('Its lane holds 2 open tasks. Which one it is on is not recorded: the newest is drawn as the one in\u00a0progress.')
  })

  it('a task with no recorded sender does not read "From you"; a lane closed early says so; a report with no task that cites it by number says that', async () => {
    await mount({ tasks: { p1: [task('u1', { fromRoleId: undefined, createdAt: at(8), text: 'Tidy the notes' }), task('u2', { status: 'abandoned', createdAt: at(8, 5), text: 'Left when its lane closed' })], p2: [] } })
    await click(node('t:u1'))
    expect(card()!.textContent).toContain('sender not recorded; no report cited as\u00a0#N')
    expect(card()!.textContent).not.toMatch(/\byou\b/)
    await click(node('t:u2'))
    expect([$('[data-work-card-state]')!.textContent, $('[data-work-card-note]')!.textContent]).toEqual(['Lane closed', 'Its lane was closed before the task was\u00a0finished.'])
    await click(node('r:415'))
    expect(card()!.textContent).toContain('no task cites it as\u00a0#415')
  })

  it('what ended or was filed since the tab was last looked at is marked not seen', async () => {
    localStorage.setItem('operator.work.seen.p1', String(Date.parse(at(10, 0))))
    await mount({ tasks: { p1: TASKS.map((t) => (t.id === 't3' ? { ...t, doneAt: at(11, 30) } : t.id === 't1' ? { ...t, doneAt: at(9, 30) } : t)), p2: [] } })
    expect(Object.fromEntries($$('[data-work-node]').map((el) => [el.dataset.workNode, el.dataset.workState]))).toMatchObject({ 't:t1': 'ended', 'r:412': 'filed', 'r:415': 'report-unseen', 't:t3': 'unseen' })
    // Leaving the tab records the look.
    clock = Date.parse(at(12, 30))
    await change((s) => ({ ...s, lane: 'code1' }))
    expect(localStorage.getItem('operator.work.seen.p1')).toBe(String(clock))
  })
})

describe('the time of the last look', () => {
  const seenAt = () => Number(localStorage.getItem('operator.work.seen.p1'))
  const states = () => Object.fromEntries($$('[data-work-node]').map((el) => [el.dataset.workNode, el.dataset.workState]))

  it('is written when the page goes away, so a quit or a reload with the tab open does not mark everything again', async () => {
    localStorage.setItem('operator.work.seen.p1', String(Date.parse(at(10, 0))))
    await mount()
    expect(states()['r:415']).toBe('report-unseen')
    clock = Date.parse(at(12, 30))
    await act(async () => { window.dispatchEvent(new Event('pagehide')) })
    expect(seenAt()).toBe(clock)
    // The reload: the panel is mounted again and reads the time that was written.
    await act(async () => { root.unmount() })
    root = createRoot(host)
    await mount()
    expect(states()['r:415']).toBe('filed')
  })

  it('is written when the window is hidden, and the marks on screen stay until the tab is left', async () => {
    localStorage.setItem('operator.work.seen.p1', String(Date.parse(at(10, 0))))
    let hidden = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    saved.push(() => { delete (document as unknown as Record<string, unknown>).hidden })
    await mount()
    clock = Date.parse(at(12, 45))
    hidden = true
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(seenAt()).toBe(clock)
    hidden = false
    clock = Date.parse(at(13, 0))
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect([seenAt(), states()['r:415']]).toEqual([Date.parse(at(12, 45)), 'report-unseen'])
  })

  it('is not written while the window is hidden: a quit or a change of lane then keeps the moment of hiding', async () => {
    let hidden = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    saved.push(() => { delete (document as unknown as Record<string, unknown>).hidden })
    await mount()
    clock = Date.parse(at(20, 0))
    hidden = true
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(seenAt()).toBe(Date.parse(at(20, 0)))
    // The app is quit the next morning without the window being shown.
    clock = Date.parse(at(8, 0, 31))
    await act(async () => { window.dispatchEvent(new Event('pagehide')) })
    expect(seenAt()).toBe(Date.parse(at(20, 0)))
    // The tab is left while the window is hidden (the app shows another lane).
    await change((st) => ({ ...st, lane: 'code1' }))
    expect(seenAt()).toBe(Date.parse(at(20, 0)))
    // Shown again and then left: that is a look.
    hidden = false
    await change((st) => ({ ...st, lane: 'op1' }))
    await change((st) => ({ ...st, lane: 'code1' }))
    expect(seenAt()).toBe(Date.parse(at(8, 0, 31)))
  })
})

describe('the card', () => {
  const six = Array.from({ length: 6 }, (_, k) => head(500 + k, { at: at(8, k), roleId: SIX[1 + (k % 5)] }))
  const long = task('long', { roleId: 'review', createdAt: at(11, 0), text: `Review the six results ${six.map((r) => `#${r.id}`).join(', ')} and say which of them still stand after the change to how a lane is keyed` })

  it('a task: its state, lane, time, first line, the reports it came from as chips, and no report of its own in version 1', async () => {
    await mount()
    await click(node('t:t3'))
    expect([$('[data-work-card-state]')!.textContent, $('[data-work-card-lane]')!.textContent, $('[data-work-card-time]')!.textContent]).toEqual(['Turn ended', 'Review lane', '10:50'])
    expect($('[data-work-card-title]')!.textContent).toBe('Review #415; #412 has the cause')
    expect($$('[data-work-card-from] [data-work-chip]').map((c) => c.textContent)).toEqual(['#412 Research', '#415 Code'])
    expect($('[data-work-card-noreport]')!.textContent).toBe('not recorded')
    expect($('[data-work-open-report]')!.getAttribute('aria-disabled')).toBe('true')
  })

  it('at 360 px a two-line title and six From chips are held inside the card', async () => {
    heads.p1 = [...six, ...HEADS]
    await mount({ tasks: { p1: [...TASKS, long], p2: [] }, width: 360 })
    await click(node('t:long'))
    const title = $('[data-work-card-title]')!
    expect(title.style.webkitLineClamp ?? title.style.getPropertyValue('-webkit-line-clamp')).toBe('2')
    expect([title.style.overflow, title.style.overflowWrap]).toEqual(['hidden', 'anywhere'])
    const from = $('[data-work-card-from]')!
    expect(from.querySelectorAll('[data-work-chip]')).toHaveLength(6)
    expect([from.style.flexWrap, from.style.minWidth, from.style.maxHeight, from.style.overflowY]).toEqual(['wrap', '0', '44px', 'auto'])
    expect([card()!.style.minWidth, card()!.style.flexShrink]).toEqual(['0', '0'])
  })

  it('a chip selects the node it names; one for a report of a day that is not shown adds that day', async () => {
    const next = task('n1', { roleId: 'review', createdAt: at(9, 0, 31), text: 'Check the fix of #415 on a clean profile' })
    await mount({ tasks: { p1: [...TASKS, next], p2: [] } })
    // The day before is folded away except its open task.
    expect(nodeKeys()).toEqual(['t:t4', 't:n1'])
    expect($('[data-work-earlier]')!.textContent).toBe('Show 30 Dec 5')
    await click(node('t:n1'))
    await click($('[data-work-card-from] [data-work-chip]'))
    expect(nodeKeys()).toEqual(['t:t1', 'r:412', 't:t2', 'r:415', 't:t3', 't:t4', 't:n1'])
    expect(card()!.dataset.workCard).toBe('r:415')
    expect($$('[data-work-card-from] [data-work-chip]').map((c) => c.textContent)).toEqual(['10:50 Review', '11:42 Code', '09:00 Review'])
  })

  it('Open lane shows the lane of the node, and says why it cannot when none is open', async () => {
    await mount({ lanes: { p1: lanesOf(SIX, { review: { open: 0 } }), p2: P2_LANES } })
    await click(node('t:t4'))
    await click($('[data-work-open-lane]'))
    expect(opened).toEqual(['t-code'])
    await click(node('t:t3'))
    expect([$('[data-work-open-lane]')!.getAttribute('aria-disabled'), $('[data-work-open-lane]')!.title]).toEqual(['true', 'No Review lane is open'])
    await click($('[data-work-open-lane]'))
    expect(opened).toEqual(['t-code'])
  })

  it('Open report reads the report inside the tab; Back returns to the same selection and card', async () => {
    await mount()
    await click(node('r:415'))
    await click($('[data-work-open-report]'))
    expect($('[data-work-report]')!.dataset.workReport).toBe('415')
    expect($('[data-work-report-summary]')!.textContent).toContain('It keeps its place across a restart.')
    expect($('[data-work-report-artifact]')!.textContent).toBe('Checked in both themes.')
    expect($('[data-work-report]')!.textContent).toContain('Report from the Code')
    await click($('[data-work-report-back]'))
    expect($('[data-work-report]')).toBeNull()
    expect([card()!.dataset.workCard, node('r:415').getAttribute('aria-pressed')]).toEqual(['r:415', 'true'])
    // A report that is not in this project's store is not shown.
    await click(node('r:412'))
    await click($('[data-work-open-report]'))
    expect($('[data-work-report-state]')!.textContent).toContain('not in this project')
    const esc = await key($('[data-work-report-back]'), 'Escape')
    expect([esc.defaultPrevented, $('[data-work-report]')]).toEqual([true, null])
  })
})

describe('the list and the filter', () => {
  it('the same records in the same order, with "from #N", and the same selection', async () => {
    await mount()
    await click(node('t:t3'))
    await click(viewTab('list'))
    expect($$('[data-work-row]').map((el) => el.dataset.workRow)).toEqual(['t:t1', 'r:412', 't:t2', 'r:415', 't:t3', 't:t4'])
    const row = $$('[data-work-row]').find((el) => el.dataset.workRow === 't:t3')!
    expect(row.getAttribute('aria-pressed')).toBe('true')
    expect(row.querySelector('[data-work-row-from]')!.textContent).toBe('from#412#415')
    expect(card()!.dataset.workCard).toBe('t:t3')
    await click(row.querySelector('[data-work-chip]'))
    expect(card()!.dataset.workCard).toBe('r:412')
  })

  it('Needs you counts a lane that asks, a blocked task and a held dispatch; the graph keeps every node, the list keeps the matches', async () => {
    await mount({
      lanes: { p1: lanesOf(SIX, { code: { phase: 'asking', asks: 'asking' } }), p2: P2_LANES },
      tasks: { p1: [...TASKS, task('b1', { roleId: 'design', createdAt: at(11, 45), status: 'running', blockedAt: at(11, 50), text: 'Draw the empty state' })], p2: [] },
      dispatches: { p1: [{ id: 'h1', at: at(11, 52), fromRoleId: 'review', toRoleId: 'infra', task: 'Restart the build runner', outcome: 'pending-approval' }], p2: [] },
    })
    expect([count('all'), count('needs')]).toEqual(['8', '3'])
    await click(filterTab('needs'))
    expect(nodeKeys()).toHaveLength(8)
    expect($$('[data-work-node]').filter((el) => !el.dataset.workFaint).map((el) => el.dataset.workNode)).toEqual(['t:t4', 't:b1', 'd:h1'])
    await click(viewTab('list'))
    expect($$('[data-work-row]').map((el) => [el.dataset.workRow, el.dataset.workState])).toEqual([['t:t4', 'needs-you'], ['t:b1', 'blocked'], ['d:h1', 'held']])
  })
})

describe('the keyboard', () => {
  it('the graph is one stop in the tab order', async () => {
    await mount()
    expect($$('[data-work-node]').filter((el) => el.tabIndex === 0).map((el) => el.dataset.workNode)).toEqual(['t:t4'])
    await click(node('t:t2'))
    expect($$('[data-work-node]').filter((el) => el.tabIndex === 0).map((el) => el.dataset.workNode)).toEqual(['t:t2'])
  })

  it('Up and Down go along the column, Left and Right along the chain, Home and End to the ends; none scrolls the page', async () => {
    await mount()
    node('t:t4').focus()
    const pressed = () => $$('[data-work-node][aria-pressed="true"]').map((el) => el.dataset.workNode)
    const step = async (k: string) => { const ev = await key(document.activeElement, k); expect(ev.defaultPrevented, k).toBe(true); return pressed()[0] }
    expect(await step('ArrowUp')).toBe('r:415')
    expect(document.activeElement).toBe(node('r:415'))
    expect(await step('ArrowUp')).toBe('t:t2')
    expect(await step('ArrowUp')).toBe('t:t2')
    expect(await step('ArrowLeft')).toBe('r:412')
    expect(await step('ArrowRight')).toBe('t:t2')
    expect(await step('ArrowDown')).toBe('r:415')
    expect(await step('ArrowRight')).toBe('t:t3')
    expect(await step('ArrowLeft')).toBe('r:415')
    expect(await step('Home')).toBe('t:t1')
    expect(await step('End')).toBe('t:t4')
    expect(document.activeElement).toBe(node('t:t4'))
    // Moving does not open the card.
    expect(card()).toBeNull()
  })

  it('Enter opens the card and puts the focus on it; Escape closes it and returns to the node; Escape again clears the selection', async () => {
    const reached: string[] = []
    const onWindow = (e: KeyboardEvent) => { reached.push(e.key) }
    window.addEventListener('keydown', onWindow)
    saved.push(() => window.removeEventListener('keydown', onWindow))
    await mount()
    node('t:t3').focus()
    await key(node('t:t3'), 'Enter')
    expect(card()!.dataset.workCard).toBe('t:t3')
    expect(document.activeElement).toBe(card())
    const first = await key(card(), 'Escape')
    expect([first.defaultPrevented, card()]).toEqual([true, null])
    expect(document.activeElement).toBe(node('t:t3'))
    expect(node('t:t3').getAttribute('aria-pressed')).toBe('true')
    const second = await key(node('t:t3'), 'Escape')
    expect(second.defaultPrevented).toBe(true)
    expect($$('[data-work-node][aria-pressed="true"]')).toHaveLength(0)
    // Neither Escape, nor the arrows before it, went past the tab.
    await key(node('t:t3'), 'ArrowUp')
    expect(reached.filter((k) => k === 'Escape')).toEqual([])
    // With nothing to close, Escape is not the tab's to take.
    await key(node('t:t1'), 'Escape')
    const third = await key(node('t:t1'), 'Escape')
    expect(third.defaultPrevented).toBe(false)
  })

  it('a node reached by a key is selected and framed; one clicked is selected and not framed', async () => {
    await mount()
    await key(document.body, 'Tab')
    await act(async () => { node('t:t2').focus() })
    await settle()
    expect([node('t:t2').getAttribute('aria-pressed'), $$('[data-work-focus]').length, card()]).toEqual(['true', 1, null])
    await act(async () => { window.dispatchEvent(new Event('pointerdown')) })
    await click(node('t:t3'))
    expect([node('t:t3').getAttribute('aria-pressed'), $$('[data-work-focus]').length, card()!.dataset.workCard]).toEqual(['true', 0, 't:t3'])
  })

  it('in the list Up and Down go along the rows and Enter opens the card', async () => {
    await mount()
    await click(viewTab('list'))
    const row = (k: string) => $$('[data-work-row]').find((el) => el.dataset.workRow === k)!
    row('t:t4').focus()
    const up = await key(row('t:t4'), 'ArrowUp')
    expect([up.defaultPrevented, row('t:t3').getAttribute('aria-pressed'), document.activeElement === row('t:t3')]).toEqual([true, 'true', true])
    await key(row('t:t3'), 'Enter')
    expect(card()!.dataset.workCard).toBe('t:t3')
    await key(card(), 'Escape')
    expect([card(), document.activeElement === row('t:t3')]).toEqual([null, true])
  })
})

describe('the data that is not recorded yet', () => {
  it('a report that names its task: the run down the column, the whole chain, the report on the card, the branch and the commit check', async () => {
    heads.p1 = [head(415, { at: at(10, 47), headline: 'The list is keyed by lane', taskId: 't2', branch: 'operator/list-key', head: HEAD_A, verdict: 'pass' }), head(412, { at: at(9, 31), roleId: 'research', headline: 'The collector drops the key on restart', taskId: 't1', branch: 'main', head: HEAD_B })]
    inMain = { base: 'main', merged: { [HEAD_A]: true, [HEAD_B]: true } }
    await mount({ width: 603 })
    const before = tops()
    expect($$('[data-work-run]').map((el) => el.dataset.workRun)).toEqual(['t:t1', 't:t2'])
    // In main is not a state: both are reports, and one filed after the last look would stay "not seen".
    expect([node('r:415').dataset.workState, node('r:412').dataset.workState]).toEqual(['filed', 'filed'])
    await click(node('t:t2'))
    // t1 → #412 → t2 → #415 → t3 and t4.
    expect($$('[data-work-node]').filter((el) => !el.dataset.workFaint)).toHaveLength(6)
    expect($('[data-work-card-noreport]')).toBeNull()
    expect($('[data-work-open-report]')!.getAttribute('aria-disabled')).toBeNull()
    await click($('[data-work-open-report]'))
    expect($('[data-work-report]')!.dataset.workReport).toBe('415')
    await click($('[data-work-report-back]'))
    await click(node('r:415'))
    expect([$('[data-work-card-branch]')!.textContent, $('[data-work-card-commit]')!.textContent]).toEqual(['operator/list-key', '4c1d0aa'])
    expect($('[data-work-card-branch]')!.parentElement!.parentElement!.textContent).toBe('lane folder\u2019s\u00a0branchoperator/list-key4c1d0aacommit in local main')
    expect([$('[data-work-card-state]')!.textContent, $('[data-work-card-verdict]')!.textContent, card()!.textContent!.toLowerCase().includes('merged')]).toEqual(['Report', 'Verdict: pass', false])
    // "For task" is the task the report names; the #N citations stay in "Cited by".
    expect($('[data-work-card-for]')!.dataset.workChip).toBe('t:t2')
    // A report from the main checkout is in main from the start: nothing is said.
    await click(node('r:412'))
    expect([$('[data-work-card-branch]')!.textContent, $('[data-work-card-commit]')!.textContent, $('[data-work-card-base]')]).toEqual(['main', '91be7f3', null])
    await click($('[data-work-card-for]'))
    expect(card()!.dataset.workCard).toBe('t:t1')
    // The rows are where they were without those fields.
    heads.p1 = HEADS
    await change((s) => ({ ...s, rev: { ...s.rev, p1: 416 } }))
    expect(tops()).toEqual(before)
    expect($$('[data-work-run]')).toHaveLength(0)
  })
})
