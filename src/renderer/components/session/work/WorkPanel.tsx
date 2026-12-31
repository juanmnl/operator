import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { ArtifactReport, ReportHeadline } from '../../../../shared/types'
import { PANEL_SUBHEAD_H } from '../../../lib/chrome'
import { buildWorkGraph, cameFrom, cameOf, chainOf, dayKey, dayLabel, daysOf, needsYou, shownDays, type WorkDispatch, type WorkTask } from '../../../lib/work-graph'
import { alongColumn, layoutWork, WORK_HEAD_H, WORK_ROW_H } from '../../../lib/work-graph-layout'
import type { WorkLaneRow } from '../../../lib/work-lanes'
import { ToolbarTabs } from '../../ToolbarTabs'
import { WorkCard } from './WorkCard'
import { WorkGraphView, type WorkFilter } from './WorkGraphView'
import { WorkList } from './WorkList'
import { WorkReportView } from './WorkReportView'
import { MONO, btnStyle } from './styles'

// THE WORK TAB: what every lane of the project is doing, as a graph and as a list of the same
// records. Offered only in the project's Operator lane (lib/session-layout `workTabOffered`).
// Spec: dev/results/process-graph-spec-2026-12-30.md.
//
// WHAT IS HELD WHERE
//   - Graph or List, and the filter: per PROJECT, in localStorage.
//   - The selection, the open card, the days added, the report being read: per LANE SHOWN. They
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
}

type View = 'graph' | 'list'
interface Prefs { view: View; filter: WorkFilter }
const PREFS_KEY = (projectId: string) => `operator.work.${projectId}`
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

interface Ui { scope: string; selected: string | null; card: boolean; extra: number; reading: number | null; limit: number }
const freshUi = (scope: string): Ui => ({ scope, selected: null, card: false, extra: 0, reading: null, limit: REPORTS_STEP })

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
  // look is read once per showing and written when the showing ends.
  const seen = useRef(new Map<string, number | null>())
  if (!seen.current.has(scope)) seen.current.set(scope, loadSeen(projectId))
  const seenThrough = seen.current.get(scope) ?? null
  const tall = useRef(new Map<string, Set<string>>())
  if (!tall.current.has(scope)) tall.current.set(scope, new Set())
  useEffect(() => {
    const seenMap = seen.current, tallMap = tall.current
    return () => {
      try { localStorage.setItem(SEEN_KEY(projectId), String(now())) } catch { /* quota */ }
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

  // --- the graph --------------------------------------------------------------------------------
  const graph = useMemo(() => buildWorkGraph({ tasks, dispatches, reports: reports.rows, lanes, coordinator, seenThrough }), [tasks, dispatches, reports.rows, lanes, coordinator, seenThrough])
  const days = useMemo(() => shownDays(graph.nodes, ui.extra), [graph, ui.extra])
  const nodes = useMemo(() => { const shown = new Set(days.shown); return graph.nodes.filter((n) => shown.has(n.day)) }, [graph, days])
  // An earlier day was asked for and the reports fetched do not reach it: fetch more.
  useEffect(() => {
    if (reports.status !== 'ok' || reports.rows.length < ui.limit || !days.shown.length) return
    const oldest = reports.rows[reports.rows.length - 1]
    if (oldest && dayKey(Date.parse(oldest.at)) >= days.shown[0]) patch({ limit: ui.limit + REPORTS_STEP })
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
  const layout = useMemo(() => layoutWork({ nodes, lanes: laneIds, width: Math.max(width, 1), earlier: !!days.earlier, tall: tallRows, selected }), [nodes, laneIds, width, days.earlier, tallRows, selected])
  for (const r of layout.rows) if (r.under) tallRows.add(r.key)
  const chain = useMemo(() => (selected ? chainOf(graph, selected) : null), [graph, selected])
  const needing = useMemo(() => nodes.filter(needsYou), [nodes])
  const listNodes = prefs.filter === 'needs' ? needing : nodes
  const tabKey = selected ?? nodes[nodes.length - 1]?.key ?? null

  // --- selection --------------------------------------------------------------------------------
  const focusNode = useRef(false)
  const focusCard = useRef(false)
  const select = useCallback((key: string, o: { card?: boolean; focus?: boolean } = {}) => {
    const node = graph.byKey.get(key)
    if (!node) return
    const all = daysOf(graph.nodes)
    // A node of a day that is not shown: show days back to it.
    const back = all.length - 1 - all.indexOf(node.day)
    if (o.focus) focusNode.current = true
    patch({ selected: key, extra: Math.max(ui.extra, back), ...(o.card === undefined ? {} : { card: o.card }) })
  }, [graph, patch, ui.extra])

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
    if (prefs.view === 'list') { find('data-work-row', key)?.scrollIntoView?.({ block: 'nearest' }); return }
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
  const count = useRef(0)
  const [newBelow, setNewBelow] = useState(false)
  const cardOpen = ui.card && !!selected
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const first = `${scope}:${prefs.view}`
    if (placed.current !== first) {
      placed.current = first
      count.current = nodes.length
      el.scrollTop = el.scrollHeight
      atBottom.current = true
      if (selected) { reveal(selected); atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24 }
      return
    }
    if (prepend.current !== null) {
      el.scrollTop += el.scrollHeight - prepend.current
      prepend.current = null
    } else if (atBottom.current) {
      el.scrollTop = el.scrollHeight
    } else if (nodes.length > count.current) {
      setNewBelow(true)
    }
    count.current = nodes.length
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, prefs.view, layout.height, nodes.length, cardOpen, width])
  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
    if (atBottom.current && newBelow) setNewBelow(false)
  }
  const toLatest = () => { const el = scroller.current; if (el) { el.scrollTop = el.scrollHeight; atBottom.current = true } setNewBelow(false) }
  const showEarlier = () => { prepend.current = scroller.current?.scrollHeight ?? null; patch({ extra: ui.extra + 1 }) }

  // After a selection made by keyboard or by a chip: the node has the focus and is on screen.
  useEffect(() => {
    if (focusCard.current && cardOpen) { focusCard.current = false; card.current?.focus() }
    if (!focusNode.current || !selected) return
    focusNode.current = false
    reveal(selected)
    const attr = prefs.view === 'list' ? 'data-work-row' : 'data-work-node'
    find(attr, selected)?.focus({ preventScroll: true })
  })
  // The Needs you filter in the graph removes nothing; it shows the newest match.
  const setFilter = (filter: WorkFilter) => {
    setPrefs({ filter })
    if (filter === 'needs' && prefs.view === 'graph' && needing.length) reveal(needing[needing.length - 1].key)
  }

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
  const onNodeFocus = (key: string | null) => {
    setFocusRing(key && byKeyboard.current ? key : null)
    if (key && byKeyboard.current && key !== selected) patch({ selected: key })
  }

  const readReport = useCallback((id: number) => (bridge.workReport ? bridge.workReport(projectId, id) : Promise.reject(new Error('no report read'))), [bridge, projectId])
  const readingNode = ui.reading !== null ? graph.byKey.get(`r:${ui.reading}`) : undefined
  const laneName = (id: string | undefined) => lanes.find((l) => l.roleId === id)?.name ?? id ?? ''
  const newestDay = days.shown[days.shown.length - 1]
  const empty = graph.nodes.length === 0
  const reading = ui.reading !== null

  return (
    <div ref={root} data-work-panel={projectId} style={{ position: 'relative', flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg-terminal)', color: 'var(--fg)', fontFamily: 'var(--font-body)' }}>
      <div style={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', visibility: reading ? 'hidden' : undefined }} aria-hidden={reading || undefined}>
        <div data-work-bar style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 'var(--sp-3)', height: PANEL_SUBHEAD_H, boxSizing: 'border-box', padding: '0 var(--sp-3)', borderBottom: '1px solid var(--border)', minWidth: 0, overflow: 'hidden' }}>
          <ToolbarTabs<View> tabs={[{ id: 'graph', label: 'Graph' }, { id: 'list', label: 'List' }]} active={prefs.view} onSelect={(view) => setPrefs({ view })} dataAttr="data-work-view" />
          <i style={{ width: 1, height: 12, background: 'var(--border)', flexShrink: 0 }} />
          <ToolbarTabs<WorkFilter>
            tabs={[
              { id: 'all', label: 'All', suffix: <span data-work-count="all" style={{ marginLeft: 'var(--sp-3)' }}>{nodes.length}</span>, title: 'Everything of the days shown' },
              { id: 'needs', label: 'Needs you', suffix: <span data-work-count="needs" style={{ marginLeft: 'var(--sp-3)' }}>{needing.length}</span>, title: 'A lane that asks, a blocked task, a dispatch held for approval' },
            ]}
            active={prefs.filter} onSelect={setFilter} dataAttr="data-work-filter"
          />
          <span style={{ flex: 1 }} />
          {newestDay && <span data-work-today style={{ ...MONO, fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', whiteSpace: 'nowrap', paddingRight: 'var(--sp-3)' }}>{dayLabel(newestDay, width < 400)}</span>}
        </div>

        {reports.status === 'failed' && (
          <div data-work-failed role="status" style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 'var(--sp-4)', padding: 'var(--sp-3) var(--sp-5)', borderBottom: '1px solid var(--border)', background: 'var(--bg-surface)' }}>
            <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--text-sm)', lineHeight: 1.4, color: 'var(--fg)' }}>The reports could not be read. Tasks&nbsp;are shown without&nbsp;them.</span>
            <button className="work-btn" data-work-retry onClick={() => setAgain((n) => n + 1)} style={btnStyle(false)}>Read again</button>
          </div>
        )}
        {reports.status === 'loading' && !empty && (
          <div data-work-loading role="status" style={{ flexShrink: 0, padding: 'var(--sp-2) var(--sp-5)', fontSize: 'var(--text-sm)', color: 'var(--fg-muted)', borderBottom: '1px solid var(--border)' }}>Reading the&nbsp;reports…</div>
        )}
        {lanes.length === 1 && !empty && (
          <div data-work-one-lane style={{ flexShrink: 0, padding: 'var(--sp-3) var(--sp-5)', fontSize: 'var(--text-sm)', lineHeight: 1.4, color: 'var(--fg-muted)', borderBottom: '1px solid var(--border)' }}>This project has one lane. The&nbsp;graph shows work handed from lane to&nbsp;lane.</div>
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
                ? width > 0 && <WorkGraphView layout={layout} graph={graph} lanes={lanes} selected={selected} chain={chain} filter={prefs.filter} focusRing={focusRing} tabKey={tabKey} earlier={days.earlier} onShowEarlier={showEarlier} onSelect={(key) => select(key, { card: true })} onNodeKey={onNodeKey} onNodeFocus={onNodeFocus} />
                : listNodes.length
                  ? <WorkList nodes={listNodes} lanes={lanes} selected={selected} tabKey={listNodes.some((n) => n.key === tabKey) ? tabKey : listNodes[listNodes.length - 1].key} earlier={days.earlier} onShowEarlier={showEarlier} onSelect={(key) => select(key, { card: true })} onRowKey={onRowKey} />
                  : <div data-work-none style={{ padding: 'var(--sp-7)', textAlign: 'center', fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}>No lane needs you in the days&nbsp;shown.</div>}
            </div>
            {newBelow && (
              <button className="work-btn" data-work-latest onClick={toLatest} style={{ ...btnStyle(false), position: 'absolute', right: 'var(--sp-5)', bottom: 'var(--sp-4)', background: 'var(--bg-surface)', zIndex: 5 }}>Latest</button>
            )}
          </div>
        )}

        {cardOpen && selectedNode && (
          <WorkCard
            ref={card} node={selectedNode} graph={graph} lanes={lanes}
            onSelect={(key) => select(key, { card: true })}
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
