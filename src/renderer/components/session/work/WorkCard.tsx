import { forwardRef, type KeyboardEvent } from 'react'
import { laneTextColor } from '../../../lib/lane-color'
import { cameOf, clock, reportKey, STATE_WORD, type WorkGraph, type WorkNode } from '../../../lib/work-graph'
import type { WorkLaneRow } from '../../../lib/work-lanes'
import { WorkMark } from './WorkMark'
import { MONO, btnStyle, chipStyle, labelStyle } from './styles'

// THE CARD OF THE SELECTED NODE, docked at the bottom of the tab. It says what the node is and
// where it came from, and opens the lane or the report. It holds no Approve, Decline, Retry or
// Route: the Comms log keeps those.

const row = { display: 'flex', alignItems: 'center', gap: 'var(--sp-3)', minWidth: 0 } as const

export const WorkCard = forwardRef<HTMLDivElement, {
  node: WorkNode
  graph: WorkGraph
  lanes: readonly WorkLaneRow[]
  onSelect: (key: string) => void
  onClose: () => void
  onOpenLane: (terminalId: string) => void
  onOpenReport: (id: number) => void
  onKeyDown: (e: KeyboardEvent) => void
}>(function WorkCard({ node, graph, lanes, onSelect, onClose, onOpenLane, onOpenReport, onKeyDown }, ref) {
  const laneOf = (id: string | null) => lanes.find((l) => l.roleId === id)
  const lane = laneOf(node.lane)
  const laneName = (id: string | null) => laneOf(id)?.name ?? id ?? ''
  const cited = node.cites.map((n) => graph.byKey.get(reportKey(n))).filter((x): x is WorkNode => !!x)
  const citedBy = node.kind === 'report' ? cameOf(graph, node) : []
  const reportId = node.reportId
  const noLane = !lane?.terminalId
  const noReport = reportId === undefined
  return (
    <div ref={ref} data-work-card={node.key} role="region" aria-label="Selected work" tabIndex={-1} onKeyDown={onKeyDown}
      style={{ flexShrink: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--sp-3)', padding: 'var(--sp-4) var(--sp-5) var(--sp-5)', background: 'var(--bg-surface)', borderTop: '1px solid var(--border)', outline: 'none' }}>
      <div style={row}>
        <WorkMark kind={node.kind} state={node.state} ground="var(--bg-surface)" />
        <span data-work-card-state style={{ fontSize: 'var(--text-sm)', fontWeight: 500, color: 'var(--fg)', whiteSpace: 'nowrap' }}>{STATE_WORD[node.state]}</span>
        <span data-work-card-lane style={{ ...MONO, fontSize: 'var(--text-xs)', letterSpacing: '0.08em', textTransform: 'uppercase', color: laneTextColor(lane?.accent), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{laneName(node.lane)} lane</span>
        {(lane?.open ?? 0) > 1 && <span style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', whiteSpace: 'nowrap' }}><span style={MONO}>{lane!.open}</span> open</span>}
        <span style={{ flex: 1 }} />
        <span data-work-card-time style={{ ...MONO, fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>{clock(node.ms)}</span>
        <button className="work-btn" data-work-card-close aria-label="Close the card" title="Close (Esc)" onClick={onClose} style={{ border: 'none', background: 'transparent', color: 'var(--fg-muted)', cursor: 'pointer', padding: '0 var(--sp-2)', fontSize: 'var(--text-lg)', lineHeight: 1 }}>×</button>
      </div>
      <div data-work-card-title title={node.title} style={{ fontSize: 'var(--text-lg)', lineHeight: 1.35, color: 'var(--fg)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' }}>{node.title}</div>

      {node.kind === 'task' && (
        <div style={{ ...row, alignItems: 'flex-start' }}>
          <span style={{ ...labelStyle, paddingTop: 'var(--sp-2)' }}>From</span>
          {cited.length || node.cites.length ? (
            <span data-work-card-from style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--sp-2)', minWidth: 0, maxHeight: 44, overflowY: 'auto' }}>
              {cited.map((r) => <button key={r.key} className="work-chip" data-work-chip={r.key} title={r.title} onClick={() => onSelect(r.key)} style={chipStyle}>#{r.reportId} <span style={{ color: laneTextColor(laneOf(r.lane)?.accent) }}>{laneName(r.lane)}</span></button>)}
            </span>
          ) : <span style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)', paddingTop: 'var(--sp-1)' }}>{node.from ? `the ${laneName(node.from)} lane, citing no report` : 'you, citing no report'}</span>}
        </div>
      )}
      {node.kind === 'report' && (
        <div style={{ ...row, alignItems: 'flex-start' }}>
          <span style={{ ...labelStyle, paddingTop: 'var(--sp-2)' }}>Cited by</span>
          {citedBy.length ? (
            <span data-work-card-from style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--sp-2)', minWidth: 0, maxHeight: 44, overflowY: 'auto' }}>
              {citedBy.map((t) => <button key={t.key} className="work-chip" data-work-chip={t.key} title={t.title} onClick={() => onSelect(t.key)} style={chipStyle}>{clock(t.ms)} <span style={{ color: laneTextColor(laneOf(t.lane)?.accent) }}>{laneName(t.lane)}</span></button>)}
            </span>
          ) : <span style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)', paddingTop: 'var(--sp-1)' }}>no task yet</span>}
        </div>
      )}
      {(node.kind === 'held' || node.kind === 'stopped') && (
        <div style={row}>
          <span style={labelStyle}>Sent by</span>
          <span style={{ fontSize: 'var(--text-sm)', color: 'var(--fg)' }}>{node.from ? `the ${laneName(node.from)} lane` : 'you'}</span>
          {node.kind === 'held' && <span style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Approve or decline it in the Comms&nbsp;log</span>}
        </div>
      )}
      {node.kind === 'task' && (
        <div style={row}>
          <span style={labelStyle}>Report</span>
          {reportId !== undefined
            ? <button className="work-chip" data-work-chip={reportKey(reportId)} onClick={() => onSelect(reportKey(reportId))} style={chipStyle}>#{reportId}</button>
            : <span data-work-card-noreport style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}>not recorded</span>}
        </div>
      )}
      {node.kind === 'report' && (
        <div style={row}>
          <span style={labelStyle}>Report</span>
          <span style={{ ...MONO, fontSize: 'var(--text-xs)', color: 'var(--fg)' }}>#{reportId}</span>
          {node.branch && <span data-work-card-branch title={node.branch} style={{ ...MONO, fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{node.branch}{node.head ? ` · ${node.head.slice(0, 7)}` : ''}</span>}
          {node.merged !== undefined && <span style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', whiteSpace: 'nowrap' }}>{node.merged ? 'merged' : 'not merged'}</span>}
        </div>
      )}
      <div style={{ ...row, gap: 'var(--sp-4)', marginTop: 'var(--sp-1)' }}>
        <button className="work-btn" data-work-open-lane aria-disabled={noLane || undefined} title={noLane ? `No ${laneName(node.lane)} lane is open` : `Show the ${laneName(node.lane)} lane`} onClick={() => { if (lane?.terminalId) onOpenLane(lane.terminalId) }} style={btnStyle(noLane)}>Open lane</button>
        <button className="work-btn" data-work-open-report aria-disabled={noReport || undefined} title={noReport ? (node.kind === 'task' ? 'The report this task led to is not recorded' : 'A dispatch that did not arrive has no report') : `Read report #${reportId}`} onClick={() => { if (reportId !== undefined) onOpenReport(reportId) }} style={btnStyle(noReport)}>Open report</button>
      </div>
    </div>
  )
})
