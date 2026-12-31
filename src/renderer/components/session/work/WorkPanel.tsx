import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { ArtifactReport, ReportHeadline } from '../../../../shared/types'
import { PANEL_SUBHEAD_H } from '../../../lib/chrome'
import { buildWorkGraph, cameFrom, cameOf, chainOf, dayKey, dayLabel, daysOf, needsYou, shownWork, type WorkDispatch, type WorkTask } from '../../../lib/work-graph'
import { alongColumn, layoutWork, WORK_HEAD_H, WORK_ROW_H } from '../../../lib/work-graph-layout'
import { ASK_WORDS, type WorkLaneRow } from '../../../lib/work-lanes'
import { ToolbarTabs } from '../../ToolbarTabs'
import { WorkCard } from './WorkCard'
import { WorkGraphView, type WorkFilter } from './WorkGraphView'
import { WorkList } from './WorkList'
import { WorkMark } from './WorkMark'
import { WorkReportView } from './WorkReportView'
import { MONO, btnStyle } from './styles'

// THE WORK TAB: what every lane of the project is doing, as a graph and as a list of the same
// records. Offered only in the project's Operator lane (lib/session-layout `workTabOffered`).
// Spec: dev/results/process-graph-spec-2026-12-30.md.
//
// WHAT IS HELD WHERE
//   - Graph or List, and the filter: per PROJECT, in localStorage.
//   - The selection, the open card, the days added, the older open tasks unfolded and the report
//     being read: per LANE SHOWN. They
//     are state tagged with the lane, so a change of lane starts them empty without this
//     component being mounted again.
//
// WHEN THE REPORTS ARE READ. Tasks and dispatch records come from the renderer's own state and
// need no read. Report headlines are read from main: when the tab is shown for a project, when
// `reportsRev` changes (the app's one report poll saw a new report of this project), when an
// earlier day is asked for past what was fetched, and on "Read again". Never on a timer of its
// own, and not while the window is hidden: a read that falls due then runs when it is shown.

export interface WorkApi {
  workReportHeadlines?: (projectId: string, limit?: number) => Promise<ReportHeadline[]>
  workReport?: (projectId: string, id: number) => Promise<ArtifactReport | null>
  workMergedHeads?: (projectId: string, heads: string[]) => Promise<{ base?: string; merged: Record<string, boolean>; error?: string }>
}

type View = 'graph' | 'list'
interface Prefs { view: View; filter: WorkFilter }
const PREFS_KEY = (projectId: string) => `operator.work.${projectId}`
/** Commits per `workMergedHeads` call: main's own limit (worktree.ts `MERGED_MAX_HEADS`). */
export const MERGED_STEP = 1000
const SEEN_KEY = (projectId: string) => `operator.work.seen.${projectId}`
const DEFAULT_PREFS: Prefs = { view: 'graph', filter: 'all' }
function loadPrefs(projectId: string): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY(projectId)) || '{}') as Partial<Prefs>
    return { view: raw.view === 'list' ? 'list' : 'graph', filter: raw.filter === 'needs' ? 'needs' : 'all' }
  } catch { return DEFAULT_PREFS }
}
function loadSeen(projectId: string): number | null {
  try { const n = Number(localStorage.getItem(SEEN_KEY(projectId))); return Number.isFinite(n) && n > 0 ? n : null } catch { return null }
}

/** How many report headlines one read asks for, and by how many more when an earlier day needs them. */
const REPORTS_STEP = 600

interface Ui { scope: string; selected: string | null; card: boolean; extra: number; allOpen: boolean; reading: number | null; limit: number }
const freshUi = (scope: string): Ui => ({ scope, selected: null, card: false, extra: 0, allOpen: false, reading: null, limit: REPORTS_STEP })

export function WorkPanel({ projectId, laneKey, coordinator, lanes, tasks, dispatches, reportsRev, onOpenLane, api, now = Date.now, width: widthProp }: {
  projectId: string
  /** The Operator lane that is shown. */
  laneKey: string | null
  /** That lane's role: the first column. */
  coordinator: string
  lanes: readonly WorkLaneRow[]
  tasks: readonly WorkTask[]
  dispatches: readonly WorkDispatch[]
  /** Changes when a report of this project may have been filed: the newest report number seen. */
  reportsRev: number
  onOpenLane: (terminalId: string) => void
  api?: WorkApi
  now?: () => number
  /** The panel's width, when the caller knows it. Measured otherwise. */
  width?: number
}) {
  const bridge: WorkApi = api ?? window.operator
  const scope = `${projectId}:${laneKey ?? ''}`
  const root = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)

  // --- per project: Graph or List, and the filter ------------------------------------------------
  const [allPrefs, setAllPrefs] = useState<Record<string, Prefs>>({})
  const prefs = allPrefs[projectId] ?? loadPrefs(projectId)
  const setPrefs = (p: Partial<Prefs>) => {
    const next = { ...prefs, ...p }
    setAllPrefs((prev) => ({ ...prev, [projectId]: next }))
    try { localStorage.setItem(PREFS_KEY(projectId), JSON.stringify(next)) } catch { /* quota */ }
  }

  // --- per lane shown ---------------------------------------------------------------------------
  const [uiState, setUi] = useState<Ui>(() => freshUi(scope))
  const ui = uiState.scope === scope ? uiState : freshUi(scope)
  // Another lane is shown: what was held for the last one is dropped now, so that coming back to
  // it does not find it (a state that is only ignored would be found again).
  if (uiState.scope !== scope) setUi(ui)
  const patch = useCallback((p: Partial<Ui>) => setUi((prev) => ({ ...(prev.scope === scope ? prev : freshUi(scope)), ...p })), [scope])

  // What ended or was filed since the tab was last looked at is "not seen". The time of the last
  // look is read once per showing. It is written when the showing ends, and also when the window
  // is hidden or the page goes away, because a quit or a reload with the tab open ends the showing
  // without any of this running.
  const seen = useRef(new Map<string, number | null>())
  if (!seen.current.has(scope)) seen.current.set(scope, loadSeen(projectId))
  const seenThrough = seen.current.get(scope) ?? null
  const tall = useRef(new Map<string, Set<string>>())
  if (!tall.current.has(scope)) tall.current.set(scope, new Set())
  useEffect(() => {
    const seenMap = seen.current, tallMap = tall.current
    const write = () => { try { localStorage.setItem(SEEN_KEY(projectId), String(now())) } catch { /* quota */ } }
    // The moment the window is hidden is the last look. Nothing is written after that while it
    // stays hidden: a quit, a reload or a change of lane then would mark as seen what arrived
    // with nobody looking.
    const onHidden = () => { if (document.hidden) write() }
    const unlessHidden = () => { if (!document.hidden) write() }
    window.addEventListener('pagehide', unlessHidden)
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      window.removeEventListener('pagehide', unlessHidden)
      document.removeEventListener('visibilitychange', onHidden)
      unlessHidden()
      seenMap.delete(scope)
      tallMap.delete(scope)
    }
  }, [scope, projectId, now])

  // --- the reports ------------------------------------------------------------------------------
  const [rep, setRep] = useState<{ projectId: string; status: 'loading' | 'ok' | 'failed'; rows: ReportHeadline[] }>({ projectId, status: 'loading', rows: [] })
  const reports = rep.projectId === projectId ? rep : { projectId, status: 'loading' as const, rows: [] }
  const [again, setAgain] = useState(0)
  useEffect(() => {
    let alive = true
    const failed = () => { if (alive) setRep((prev) => ({ projectId, status: 'failed', rows: prev.projectId === projectId ? prev.rows : [] })) }
    const run = () => {
      if (!bridge.workReportHeadlines) { failed(); return }
      bridge.workReportHeadlines(projectId, ui.limit).then((rows) => { if (alive) setRep({ projectId, status: 'ok', rows: rows ?? [] }) }, failed)
    }
    if (typeof document !== 'undefined' && document.hidden) {
      const onShow = () => { if (!document.hidden) { document.removeEventListener('visibilitychange', onShow); run() } }
      document.addEventListener('visibilitychange', onShow)
      return () => { alive = false; document.removeEventListener('visibilitychange', onShow) }
    }
    run()
    return () => { alive = false }
  }, [projectId, reportsRev, ui.limit, again, bridge])

  // WHICH REPORTS' COMMITS ARE IN THE PROJECT'S MAIN BRANCH. Asked of main (one git call there
  // per 1,000 commits) after each read of the reports, so only while the tab is shown, and not
  // while the window is hidden. Main drops ids past 1,000 without a sign, so they are sent 1,000
  // at a time. A commit the repository does not have is left out of the answer, and a call that
  // fails or answers `error` adds nothing: those reports say nothing about main.
  //
  // A MERGE FILES NO REPORT, and the tab is shown beside the lane that merges, so the answer is
  // also asked for again when the window is shown again (all commits) and when a report's card
  // opens (that report's commit). Never per render, never while the window is hidden.
  const [shownAgain, setShownAgain] = useState(0)
  useEffect(() => {
    const onShow = () => { if (!document.hidden) setShownAgain((n) => n + 1) }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [])
  const [inMain, setInMain] = useState<{ projectId: string; base?: string; of: Record<string, boolean> }>({ projectId, of: {} })
  useEffect(() => {
    const ask = bridge.workMergedHeads
    const ids = [...new Set(reports.rows.map((r) => r.head).filter((h): h is string => !!h))]
    if (!ask || reports.status !== 'ok' || !ids.length) return
    let alive = true
    const run = async () => {
      const of: Record<string, boolean> = {}
      let base: string | undefined
      for (let k = 0; k < ids.length && alive; k += MERGED_STEP) {
        const r = await ask(projectId, ids.slice(k, k + MERGED_STEP)).catch(() => null)
        if (!r || r.error) continue
        base = base ?? r.base
        for (const [id, v] of Object.entries(r.merged ?? {})) if (typeof v === 'boolean') of[id] = v
      }
      if (alive) setInMain({ projectId, base, of })
    }
    // Hidden: nothing is asked. `shownAgain` runs this when the window is shown.
    if (typeof document !== 'undefined' && document.hidden) return
    void run()
    return () => { alive = false }
  }, [projectId, reports.rows, reports.status, bridge, shownAgain])
  // The commit of the report whose card is open. Its id is the dependency, so the card asks once
  // when it opens and not again while it stays open.
  const cardReport = ui.card && ui.selected?.startsWith('r:') ? Number(ui.selected.slice(2)) : null
  const cardHead = cardReport !== null ? reports.rows.find((r) => r.id === cardReport)?.head ?? null : null
  useEffect(() => {
    const ask = bridge.workMergedHeads
    if (!ask || !cardHead || (typeof document !== 'undefined' && document.hidden)) return
    let alive = true
    ask(projectId, [cardHead]).then((r) => {
      const v = r && !r.error ? r.merged?.[cardHead] : undefined
      if (!alive || typeof v !== 'boolean') return
      setInMain((prev) => (prev.projectId !== projectId ? { projectId, base: r.base, of: { [cardHead]: v } } : prev.of[cardHead] === v ? prev : { ...prev, base: prev.base ?? r.base, of: { ...prev.of, [cardHead]: v } }))
    }, () => {})
    return () => { alive = false }
  }, [projectId, cardHead, bridge])
  const checked = inMain.projectId === projectId ? inMain : null
  const reportRows = useMemo(() => (checked ? reports.rows.map((r) => (r.head && r.head in checked.of ? { ...r, merged: checked.of[r.head] } : r)) : reports.rows), [reports.rows, checked])

  // --- the graph --------------------------------------------------------------------------------
  const graph = useMemo(() => buildWorkGraph({ tasks, dispatches, reports: reportRows, lanes, coordinator, seenThrough, base: checked?.base }), [tasks, dispatches, reportRows, lanes, coordinator, seenThrough, checked])
  const days = useMemo(() => shownWork(graph.nodes, { extra: ui.extra, selected: ui.selected, allOpen: ui.allOpen }), [graph, ui.extra, ui.selected, ui.allOpen])
  const nodes = days.nodes
  // An earlier day was asked for and the reports fetched do not reach it: fetch more.
  useEffect(() => {
    if (reports.status !== 'ok' || reports.rows.length < ui.limit || !days.days.length) return
    const oldest = reports.rows[reports.rows.length - 1]
    if (oldest && dayKey(Date.parse(oldest.at)) >= days.days[0]) patch({ limit: ui.limit + REPORTS_STEP })
  }, [reports, ui.limit, days, patch])

  const [measured, setMeasured] = useState(0)
  useLayoutEffect(() => {
    const el = root.current
    if (!el || widthProp !== undefined) return
    setMeasured(el.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setMeasured(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [widthProp])
  const width = widthProp ?? measured

  const selectedNode = ui.selected ? graph.byKey.get(ui.selected) ?? null : null
  const selected = selectedNode && nodes.includes(selectedNode) ? selectedNode.key : null
  const laneIds = useMemo(() => lanes.map((l) => l.roleId), [lanes])
  const tallRows = tall.current.get(scope)!
  /** A `Show <day>` or an `N older open tasks` button is drawn above the first day. */
  const above = !!days.earlier || days.olderOpen > 0
  const layout = useMemo(() => layoutWork({ nodes, lanes: laneIds, width: Math.max(width, 1), earlier: above, tall: tallRows, selected }), [nodes, laneIds, width, above, tallRows, selected])
  for (const r of layout.rows) if (r.under) tallRows.add(r.key)
  const chain = useMemo(() => (selected ? chainOf(graph, selected) : null), [graph, selected])
  const needing = useMemo(() => nodes.filter(needsYou), [nodes])
  // Lanes that wait on the user and hold no open task have no node; they are counted with them.
  const asking = graph.asking
  const needCount = needing.length + asking.length
  const listNodes = prefs.filter === 'needs' ? needing : nodes
  const tabKey = selected ?? nodes[nodes.length - 1]?.key ?? null

  // --- selection --------------------------------------------------------------------------------
  const focusNode = useRef(false)
  const focusCard = useRef(false)
  const select = useCallback((key: string, o: { card?: boolean; focus?: boolean } = {}) => {
    const node = graph.byKey.get(key)
    if (!node) return
    const all = daysOf(graph.nodes)
    // A node that is not drawn (a chip names a report of a day that is not shown): show days back
    // to it. A node that is drawn already adds nothing: an old open task is drawn without its
    // day, and selecting it must not show every day since.
    const back = nodes.some((n) => n.key === key) ? 0 : all.length - 1 - all.indexOf(node.day)
    if (o.focus) focusNode.current = true
    patch({ selected: key, extra: Math.max(ui.extra, back), ...(o.card === undefined ? {} : { card: o.card }) })
  }, [graph, nodes, patch, ui.extra])

  /** The element of a node or a list row. By comparison, not by a selector built from the key: a
   *  dispatch record's id is not ours to escape. */
  const find = useCallback((attr: string, key: string): HTMLElement | null => {
    for (const el of root.current?.querySelectorAll<HTMLElement>(`[${attr}]`) ?? []) if (el.getAttribute(attr) === key) return el
    return null
  }, [])

  /** Bring a row into the part of the scroller that is not under the lane headers. */
  const reveal = useCallback((key: string) => {
    const el = scroller.current
    if (!el) return
    if (prefs.view === 'list') {
      // The scroller's own scrollTop, never `scrollIntoView`: that scrolls every ancestor as well.
      const row = find('data-work-row', key)
      if (!row) return
      const v = el.getBoundingClientRect(), r = row.getBoundingClientRect()
      if (r.top < v.top) el.scrollTop -= v.top - r.top
      else if (r.bottom > v.bottom) el.scrollTop += r.bottom - v.bottom
      return
    }
    const r = layout.byKey.get(key)
    if (!r) return
    const top = WORK_HEAD_H + r.top, bottom = top + r.h
    if (top < el.scrollTop + WORK_HEAD_H) el.scrollTop = top - WORK_HEAD_H - WORK_ROW_H
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight + WORK_ROW_H
  }, [layout, prefs.view, find])

  // --- scrolling --------------------------------------------------------------------------------
  // The tab opens at the newest row and follows new rows while it is there. Scrolled up, nothing
  // on screen moves: rows are added below, and an earlier day added above pushes the scroll
  // position down by its own height.
  const atBottom = useRef(true)
  const placed = useRef('')
  const prepend = useRef<number | null>(null)
  const newest = useRef<string | null>(null)
  const [newBelow, setNewBelow] = useState(false)
  const cardOpen = ui.card && !!selected
  // THE ROW THAT STAYS PUT while the view is scrolled up: the first row on screen, and how far it
  // is from the top. Whatever is added above it (an earlier day, a report read a few seconds
  // after it was filed, an older open task) moves the scroll position by its own height.
  const anchor = useRef<{ key: string; off: number } | null>(null)
  const layoutNow = useRef(layout)
  layoutNow.current = layout
  const viewNow = useRef(prefs.view)
  viewNow.current = prefs.view
  const setAnchor = useCallback(() => {
    const el = scroller.current
    if (!el || viewNow.current !== 'graph') { anchor.current = null; return }
    const top = el.scrollTop
    const row = layoutNow.current.rows.find((r) => r.top + r.h > top)
    anchor.current = row ? { key: row.key, off: row.top - top } : null
  }, [])
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const first = `${scope}:${prefs.view}`
    const last = nodes[nodes.length - 1]?.key ?? null
    if (placed.current !== first) {
      placed.current = first
      el.scrollTop = el.scrollHeight
      atBottom.current = true
      if (selected) { reveal(selected); atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24 }
    } else if (atBottom.current) {
      el.scrollTop = el.scrollHeight
    } else {
      const kept = anchor.current ? layout.byKey.get(anchor.current.key) : undefined
      if (anchor.current && kept) el.scrollTop = kept.top - anchor.current.off
      else if (prepend.current !== null) el.scrollTop += el.scrollHeight - prepend.current
      if (last !== newest.current && last !== null) setNewBelow(true)
    }
    prepend.current = null
    newest.current = last
    setAnchor()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, prefs.view, layout, nodes.length, cardOpen, width])
  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
    setAnchor()
    if (atBottom.current && newBelow) setNewBelow(false)
  }
  const toLatest = () => { const el = scroller.current; if (el) { el.scrollTop = el.scrollHeight; atBottom.current = true } setNewBelow(false) }
  const showEarlier = () => {
    if (!days.earlier) return
    prepend.current = scroller.current?.scrollHeight ?? null
    // Days back to the one the button names: a day between that has nothing left to draw is passed.
    const all = daysOf(graph.nodes)
    patch({ extra: Math.max(ui.extra + 1, all.length - 1 - all.indexOf(days.earlier.day)) })
  }
  const showOlderOpen = () => { prepend.current = scroller.current?.scrollHeight ?? null; patch({ allOpen: true }) }

  // THE FOCUS IS NEVER LEFT ON NOTHING. Several controls remove themselves when pressed (a chip
  // of the card, `Show <day>`, `N older open tasks`, Latest, Read again). The focus then falls to
  // the page, and Escape and the arrow keys reach nothing in the tab. `held` says the focus was
  // inside the tab; when it is found on the page after a render, it is put on the card, else on
  // the graph's node, else on the tab itself.
  const held = useRef(false)
  useEffect(() => {
    const outside = (e: Event) => { if (!(e.target instanceof Node) || !root.current?.contains(e.target)) held.current = false }
    window.addEventListener('focusin', outside)
    window.addEventListener('pointerdown', outside, true)
    return () => { window.removeEventListener('focusin', outside); window.removeEventListener('pointerdown', outside, true) }
  }, [])
  // After a selection made by keyboard or by a chip: the node, or the card, has the focus.
  useEffect(() => {
    if (focusCard.current && cardOpen) { focusCard.current = false; focusNode.current = false; card.current?.focus({ preventScroll: true }); return }
    if (focusNode.current && selected) {
      focusNode.current = false
      reveal(selected)
      const attr = prefs.view === 'list' ? 'data-work-row' : 'data-work-node'
      find(attr, selected)?.focus({ preventScroll: true })
      return
    }
    const active = document.activeElement
    if (!held.current || ui.reading !== null || (active && active !== document.body)) return
    const attr = prefs.view === 'list' ? 'data-work-row' : 'data-work-node'
    const to = (cardOpen ? card.current : null) ?? (tabKey ? find(attr, tabKey) : null) ?? root.current
    to?.focus({ preventScroll: true })
  })
  // The Needs you filter in the graph removes nothing; it shows the newest match.
  const setFilter = (filter: WorkFilter) => {
    setPrefs({ filter })
    if (filter === 'needs' && prefs.view === 'graph' && needing.length) reveal(needing[needing.length - 1].key)
  }
  /** A chip of the card selects another node. The chip is gone with the card's old content, so
   *  the card takes the focus. */
  const selectFromCard = (key: string) => { focusCard.current = true; select(key, { card: true }) }

  // --- keyboard ---------------------------------------------------------------------------------
  const [focusRing, setFocusRing] = useState<string | null>(null)
  /** Escape closes the card, then clears the selection. It is taken here whenever it did either,
   *  so that it reaches nothing outside the tab. */
  const escape = (e: KeyboardEvent, returnFocus: boolean): boolean => {
    if (e.key !== 'Escape' || (!cardOpen && !selected)) return false
    e.preventDefault(); e.stopPropagation()
    if (cardOpen) { if (returnFocus) focusNode.current = true; patch({ card: false }) }
    else patch({ selected: null })
    return true
  }
  const openCard = (key: string) => { focusCard.current = true; select(key, { card: true }) }
  const onNodeKey = (e: KeyboardEvent, key: string) => {
    if (escape(e, false)) return
    const node = graph.byKey.get(key)
    if (!node) return
    const go = (next: string | null | undefined) => { e.preventDefault(); if (next) select(next, { focus: true }) }
    switch (e.key) {
      case 'ArrowUp': return go(alongColumn(layout, key, -1))
      case 'ArrowDown': return go(alongColumn(layout, key, 1))
      case 'ArrowLeft': return go(cameFrom(graph, node)[0]?.key)
      case 'ArrowRight': return go(cameOf(graph, node)[0]?.key)
      case 'Home': return go(layout.rows[0]?.key)
      case 'End': return go(layout.rows[layout.rows.length - 1]?.key)
      case 'Enter': case ' ': e.preventDefault(); return openCard(key)
    }
  }
  const onRowKey = (e: KeyboardEvent, key: string) => {
    if (escape(e, false)) return
    const at = listNodes.findIndex((n) => n.key === key)
    const go = (k: number) => { e.preventDefault(); const n = listNodes[k]; if (n) select(n.key, { focus: true }) }
    switch (e.key) {
      case 'ArrowUp': return go(at - 1)
      case 'ArrowDown': return go(at + 1)
      case 'Home': return go(0)
      case 'End': return go(listNodes.length - 1)
      case 'Enter': case ' ': e.preventDefault(); return openCard(key)
    }
  }
  // Was the last input a key or the pointer? A node that takes the focus after a key gets the
  // focus frame and is selected; one that was clicked gets neither from the focus (the click
  // selects it). Tracked here because the frame is drawn in the SVG, where `:focus-visible` of
  // the node's button cannot style it.
  const byKeyboard = useRef(false)
  useEffect(() => {
    const onKey = () => { byKeyboard.current = true }
    const onPointer = () => { byKeyboard.current = false; setFocusRing(null) }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointer, true)
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('pointerdown', onPointer, true) }
  }, [])
  /** Keys while the focus is on the tab itself, which is where a click on its text leaves it. */
  const onRootKey = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || ui.reading !== null) return
    if (escape(e, true)) return
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) || !tabKey) return
    e.preventDefault()
    find(prefs.view === 'list' ? 'data-work-row' : 'data-work-node', tabKey)?.focus({ preventScroll: true })
  }
  const onNodeFocus = (key: string | null) => {
    setFocusRing(key && byKeyboard.current ? key : null)
    if (key && byKeyboard.current && key !== selected) patch({ selected: key })
  }

  const readReport = useCallback((id: number) => (bridge.workReport ? bridge.workReport(projectId, id) : Promise.reject(new Error('no report read'))), [bridge, projectId])
  const readingNode = ui.reading !== null ? graph.byKey.get(`r:${ui.reading}`) : undefined
  const laneName = (id: string | undefined) => lanes.find((l) => l.roleId === id)?.name ?? id ?? ''
  const newestDay = days.days[days.days.length - 1]
  const empty = graph.nodes.length === 0
  const reading = ui.reading !== null

  return (
    <div ref={root} data-work-panel={projectId} tabIndex={-1} onFocusCapture={() => { held.current = true }} onKeyDown={onRootKey} style={{ outline: 'none', position: 'relative', flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg-terminal)', color: 'var(--fg)', fontFamily: 'var(--font-body)' }}>
      <div style={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', visibility: reading ? 'hidden' : undefined }} aria-hidden={reading || undefined}>
        <div data-work-bar style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 'var(--sp-3)', height: PANEL_SUBHEAD_H, boxSizing: 'border-box', padding: '0 var(--sp-3)', borderBottom: '1px solid var(--border)', minWidth: 0, overflow: 'hidden' }}>
          <ToolbarTabs<View> tabs={[{ id: 'graph', label: 'Graph' }, { id: 'list', label: 'List' }]} active={prefs.view} onSelect={(view) => setPrefs({ view })} dataAttr="data-work-view" />
          <i style={{ width: 1, height: 12, background: 'var(--border)', flexShrink: 0 }} />
          <ToolbarTabs<WorkFilter>
            tabs={[
              { id: 'all', label: 'All', suffix: <span data-work-count="all" style={{ marginLeft: 'var(--sp-3)' }}>{nodes.length}</span>, title: 'Everything of the days shown, and the open work of earlier days' },
              { id: 'needs', label: 'Needs you', suffix: <span data-work-count="needs" style={{ marginLeft: 'var(--sp-3)' }}>{needCount}</span>, title: 'A lane that waits on you, a blocked task, a dispatch held for approval' },
            ]}
            active={prefs.filter} onSelect={setFilter} dataAttr="data-work-filter"
          />
          <span style={{ flex: 1 }} />
          {newestDay && <span data-work-today style={{ ...MONO, fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', whiteSpace: 'nowrap', paddingRight: 'var(--sp-3)' }}>{dayLabel(newestDay, width < 400)}</span>}
        </div>

        {reports.status === 'failed' && (
          <div data-work-failed role="status" style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 'var(--sp-4)', padding: 'var(--sp-3) var(--sp-5)', borderBottom: '1px solid var(--border)', background: 'var(--bg-surface)' }}>
            <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--text-sm)', lineHeight: 1.4, color: 'var(--fg)' }}>{reports.rows.length ? <>The reports could not be read again. Those&nbsp;read before are&nbsp;shown.</> : <>The reports could not be read. Tasks&nbsp;are shown without&nbsp;them.</>}</span>
            <button className="work-btn" data-work-retry onClick={() => setAgain((n) => n + 1)} style={btnStyle(false)}>Read again</button>
          </div>
        )}
        {reports.status === 'loading' && !empty && (
          <div data-work-loading role="status" style={{ flexShrink: 0, padding: 'var(--sp-2) var(--sp-5)', fontSize: 'var(--text-sm)', color: 'var(--fg-muted)', borderBottom: '1px solid var(--border)' }}>Reading the&nbsp;reports…</div>
        )}
        {lanes.length === 1 && !empty && (
          <div data-work-one-lane style={{ flexShrink: 0, padding: 'var(--sp-3) var(--sp-5)', fontSize: 'var(--text-sm)', lineHeight: 1.4, color: 'var(--fg-muted)', borderBottom: '1px solid var(--border)' }}>This project has one lane. The&nbsp;graph shows work handed from lane to&nbsp;lane.</div>
        )}

        {asking.length > 0 && (
          <div data-work-asking-lanes style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', borderBottom: '1px solid var(--border)', maxHeight: 88, overflowY: 'auto' }}>
            {asking.map((a) => (
              <button key={a.terminalId} className="work-btn" data-work-asking={a.terminalId} title={`Show the ${laneName(a.roleId)} lane`} onClick={() => onOpenLane(a.terminalId)}
                style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-3)', minWidth: 0, padding: 'var(--sp-2) var(--sp-5)', border: 'none', background: 'transparent', color: 'var(--fg)', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', fontSize: 'var(--text-sm)' }}>
                <WorkMark kind="task" state="needs-you" />
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{laneName(a.roleId)} lane {ASK_WORDS[a.asks]}</span>
              </button>
            ))}
          </div>
        )}

        {empty ? (
          <div data-work-empty style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 'var(--sp-3)', padding: 'var(--sp-7)', textAlign: 'center' }}>
            {reports.status === 'loading'
              ? <span style={{ fontSize: 'var(--text-md)', color: 'var(--fg-muted)' }}>Reading the project's&nbsp;work…</span>
              : <>
                <span style={{ fontSize: 'var(--text-lg)', color: 'var(--fg)' }}>No work has been handed out&nbsp;yet</span>
                <span style={{ fontSize: 'var(--text-sm)', lineHeight: 1.45, color: 'var(--fg-muted)', maxWidth: 280 }}>{lanes.length === 1 ? <>This project has one lane. A&nbsp;task handed to another lane appears&nbsp;here.</> : <>A task handed to a lane appears here, with the report that lane&nbsp;files.</>}</span>
              </>}
          </div>
        ) : (
          <div style={{ position: 'relative', flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
            <div ref={scroller} data-work-scroll onScroll={onScroll} style={{ flex: 1, minHeight: 0, minWidth: 0, overflow: 'auto', overscrollBehavior: 'contain' }}>
              {prefs.view === 'graph'
                ? width > 0 && <WorkGraphView layout={layout} graph={graph} lanes={lanes} selected={selected} chain={chain} filter={prefs.filter} focusRing={focusRing} tabKey={tabKey} earlier={days.earlier} onShowEarlier={showEarlier} olderOpen={days.olderOpen} onShowOlderOpen={showOlderOpen} onSelect={(key) => select(key, { card: true })} onNodeKey={onNodeKey} onNodeFocus={onNodeFocus} />
                : listNodes.length
                  ? <WorkList nodes={listNodes} lanes={lanes} selected={selected} tabKey={listNodes.some((n) => n.key === tabKey) ? tabKey : listNodes[listNodes.length - 1].key} earlier={days.earlier} onShowEarlier={showEarlier} olderOpen={days.olderOpen} onShowOlderOpen={showOlderOpen} onSelect={(key) => select(key, { card: true })} onRowKey={onRowKey} />
                  : asking.length ? null : <div data-work-none style={{ padding: 'var(--sp-7)', textAlign: 'center', fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}>No work needs you right&nbsp;now.</div>}
            </div>
            {newBelow && (
              <button className="work-btn" data-work-latest onClick={toLatest} style={{ ...btnStyle(false), position: 'absolute', right: 'var(--sp-5)', bottom: 'var(--sp-4)', background: 'var(--bg-surface)', zIndex: 5 }}>Latest</button>
            )}
          </div>
        )}

        {cardOpen && selectedNode && (
          <WorkCard
            ref={card} node={selectedNode} graph={graph} lanes={lanes}
            onSelect={selectFromCard}
            onClose={() => { focusNode.current = true; patch({ card: false }) }}
            onOpenLane={onOpenLane}
            onOpenReport={(id) => patch({ reading: id })}
            onKeyDown={(e) => { escape(e, true) }}
          />
        )}
      </div>

      {reading && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 10, display: 'flex', flexDirection: 'column' }}>
          <WorkReportView id={ui.reading!} laneName={laneName(readingNode?.lane)} read={readReport} onBack={() => { focusCard.current = true; patch({ reading: null }) }} />
        </div>
      )}
    </div>
  )
}
