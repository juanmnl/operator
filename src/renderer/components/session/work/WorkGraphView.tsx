import type { KeyboardEvent } from 'react'
import { laneTextColor } from '../../../lib/lane-color'
import { dayLabel, isLive, needsYou, nodeName, type WorkGraph, type WorkLink } from '../../../lib/work-graph'
import { chainPaths, roundedPath, WORK_EARLIER_H, WORK_GUTTER, WORK_HEAD_H, WORK_ROW_H, WORK_SEP_H, type WorkLayout } from '../../../lib/work-graph-layout'
import type { WorkLaneRow } from '../../../lib/work-lanes'
import { WorkMarkShape } from './WorkMark'
import { MONO, btnStyle } from './styles'

// THE GRAPH: lane columns, one node a row, time running down. One SVG holds the guides, the lines
// and the marks; the times, the titles and the nodes' buttons are HTML placed over it. Where each
// thing goes is lib/work-graph-layout's; nothing here computes a position.

export type WorkFilter = 'all' | 'needs'

export function WorkGraphView({ layout, graph, lanes, selected, chain, filter, focusRing, tabKey, earlier, onShowEarlier, olderOpen, onShowOlderOpen, onSelect, onNodeKey, onNodeFocus }: {
  layout: WorkLayout
  graph: WorkGraph
  lanes: readonly WorkLaneRow[]
  selected: string | null
  chain: { keys: Set<string>; links: WorkLink[] } | null
  filter: WorkFilter
  /** The node the keyboard is on, when it got there by keyboard. */
  focusRing: string | null
  /** The one node that is in the tab order. */
  tabKey: string | null
  earlier: { day: string; count: number } | null
  onShowEarlier: () => void
  /** Open tasks of earlier days that are folded away, and the button that draws them. */
  olderOpen: number
  onShowOlderOpen: () => void
  onSelect: (key: string) => void
  onNodeKey: (e: KeyboardEvent, key: string) => void
  /** A node took the focus, or (null) lost it. */
  onNodeFocus: (key: string | null) => void
}) {
  const first = lanes[0]?.roleId ?? ''
  const laneName = (id: string) => lanes.find((l) => l.roleId === id)?.name ?? id
  const quiet = !!selected || filter === 'needs'
  const dim = (key: string) => {
    const n = graph.byKey.get(key)
    if (!n) return false
    return filter === 'needs' ? !needsYou(n) : selected ? !chain?.keys.has(key) : false
  }
  const lineInk = quiet ? 'var(--border)' : 'var(--fg-muted)'
  const paths = selected && chain ? chainPaths(layout, graph, chain.links, first) : []
  const bottom = layout.height

  return (
    <>
      <div data-work-heads style={{ position: 'sticky', top: 0, zIndex: 4, display: 'flex', width: layout.contentW, height: WORK_HEAD_H, boxSizing: 'border-box', alignItems: 'center', background: 'var(--bg-terminal)', borderBottom: '1px solid var(--border)' }}>
        <span style={{ width: WORK_GUTTER, flexShrink: 0 }} />
        {lanes.map((l) => (
          <span key={l.roleId} data-work-head={l.roleId} title={`${l.name} lane`} style={{ ...MONO, width: layout.colW, flexShrink: 0, boxSizing: 'border-box', fontSize: 'var(--text-2xs)', fontWeight: 500, letterSpacing: '0.02em', textTransform: 'uppercase', textAlign: 'center', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: laneTextColor(l.accent) }}>{l.name}</span>
        ))}
      </div>
      <div data-work-body style={{ position: 'relative', width: layout.contentW, height: bottom }}>
        <svg width={layout.contentW} height={bottom} aria-hidden="true" style={{ position: 'absolute', left: 0, top: 0 }}>
          {lanes.map((l) => <line key={l.roleId} x1={layout.colX[l.roleId]} x2={layout.colX[l.roleId]} y1={layout.guidesTop} y2={bottom} stroke="var(--border)" strokeWidth={1} />)}
          {layout.lines.map((s) => (
            <g key={s.key} data-work-line={s.key}>
              <line x1={s.x1} x2={s.x2} y1={s.y} y2={s.y} stroke={lineInk} strokeWidth={1} strokeDasharray={s.dashed ? '3 3' : undefined} />
              <circle cx={s.x1} cy={s.y} r={1.6} fill={lineInk} />
            </g>
          ))}
          {layout.runs.map((r) => <path key={r.key} data-work-run={r.key} d={roundedPath(r.points)} fill="none" stroke={lineInk} strokeWidth={quiet ? 1 : 1.6} />)}
          {paths.map((p, k) => (
            <g key={k} data-work-chain>
              <path d={roundedPath(p.points)} fill="none" stroke="var(--work-chain)" strokeWidth={1.6} />
              {p.arrow && <path d={`M${p.arrow.map((q) => q.join(' ')).join('L')}`} fill="none" stroke="var(--work-chain)" strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />}
            </g>
          ))}
          {layout.rows.map((r) => (
            <g key={r.key} transform={`translate(${r.x} ${r.y})`}>
              <circle r={7.5} fill="var(--bg-terminal)" />
              {r.key === selected && <circle data-work-ring r={10} fill="none" stroke="var(--work-chain)" strokeWidth={1.5} />}
              {r.key === focusRing && <rect data-work-focus x={-12.5} y={-12.5} width={25} height={25} rx={4} fill="none" stroke="var(--fg)" strokeWidth={1} />}
              <WorkMarkShape kind={r.node.kind} state={r.node.state} faint={dim(r.key)} />
            </g>
          ))}
        </svg>

        {/* The gutter stays when the columns are wider than the panel and scroll sideways. */}
        <div style={{ position: 'sticky', left: 0, zIndex: 2, width: WORK_GUTTER, height: bottom, background: 'var(--bg-terminal)' }}>
          {layout.rows.map((r) => r.time && (
            <span key={r.key} data-work-time={r.key} style={{ ...MONO, position: 'absolute', left: 'var(--sp-4)', top: r.top, height: WORK_ROW_H, lineHeight: `${WORK_ROW_H}px`, fontSize: 'var(--text-2xs)', color: r.key === selected ? 'var(--fg)' : 'var(--fg-muted)' }}>{r.time}</span>
          ))}
        </div>

        {(earlier || olderOpen > 0) && (
          <div style={{ position: 'absolute', left: 0, top: 0, zIndex: 3, width: '100%', height: WORK_EARLIER_H, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--sp-3)' }}>
            {earlier && <button className="work-btn" data-work-earlier onClick={onShowEarlier} style={btnStyle(false)}>Show {dayLabel(earlier.day, true)}{' '}{earlier.count > 0 && <span style={{ ...MONO, marginLeft: 'var(--sp-2)', color: 'var(--fg-muted)' }}>{earlier.count}</span>}</button>}
            {olderOpen > 0 && <button className="work-btn" data-work-older-open title="Open tasks of earlier days that are not drawn" onClick={onShowOlderOpen} style={btnStyle(false)}><span style={{ ...MONO, marginRight: 'var(--sp-2)' }}>{olderOpen}</span>older open {olderOpen === 1 ? 'task' : 'tasks'}</button>}
          </div>
        )}
        {layout.seps.map((s) => (
          <div key={s.day} data-work-day={s.day} style={{ position: 'absolute', left: 0, top: s.top, zIndex: 3, width: '100%', height: WORK_SEP_H, display: 'flex', alignItems: 'center', gap: 'var(--sp-4)', padding: '0 var(--sp-4)', boxSizing: 'border-box', background: 'var(--bg-terminal)' }}>
            <span style={{ ...MONO, fontSize: 'var(--text-2xs)', letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--fg-muted)', whiteSpace: 'nowrap' }}>{dayLabel(s.day)}</span>
            <i style={{ flex: 1, height: 1, background: 'var(--border)' }} />
          </div>
        ))}

        {layout.rows.map((r) => {
          const faint = dim(r.key)
          const strong = !faint && (isLive(r.node) || r.node.state === 'unseen' || r.node.state === 'report-unseen' || r.key === selected || !!chain?.keys.has(r.key))
          const ink = strong ? 'var(--fg)' : 'var(--fg-muted)'
          if (layout.beside) return (
            <span key={r.key} data-work-title={r.key} style={{ position: 'absolute', left: layout.titlesLeft, right: 'var(--sp-5)', top: r.top, height: WORK_ROW_H, lineHeight: `${WORK_ROW_H}px`, fontSize: 'var(--text-sm)', color: ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {r.node.kind === 'report' && <span style={{ ...MONO, fontSize: 'var(--text-xs)', marginRight: 'var(--sp-3)', color: 'var(--fg-muted)' }}>#{r.node.reportId}</span>}{r.node.title}
            </span>
          )
          if (!r.under) return null
          return (
            <span key={r.key} data-work-title={r.key} style={{ position: 'absolute', top: r.top + WORK_ROW_H - 1, ...('left' in r.under ? { left: r.under.left } : { right: r.under.right }), maxWidth: r.under.maxWidth, boxSizing: 'border-box', height: 18, lineHeight: '18px', padding: '0 var(--sp-2)', fontSize: 'var(--text-sm)', color: faint ? 'var(--fg-muted)' : ink, background: 'var(--bg-terminal)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', zIndex: 1 }}>{r.node.title}</span>
          )
        })}

        {layout.rows.map((r) => (
          <button
            key={r.key}
            className="work-node"
            data-work-node={r.key}
            data-work-state={r.node.state}
            data-work-faint={dim(r.key) ? 'true' : undefined}
            aria-label={nodeName(r.node, laneName(r.node.lane))}
            aria-pressed={r.key === selected}
            title={r.node.title}
            tabIndex={r.key === tabKey ? 0 : -1}
            onClick={() => onSelect(r.key)}
            onKeyDown={(e) => onNodeKey(e, r.key)}
            onFocus={() => onNodeFocus(r.key)}
            onBlur={() => onNodeFocus(null)}
            style={{ position: 'absolute', left: r.x - WORK_ROW_H / 2, top: r.top, width: WORK_ROW_H, height: WORK_ROW_H, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer', zIndex: 2 }}
          />
        ))}
      </div>
    </>
  )
}
