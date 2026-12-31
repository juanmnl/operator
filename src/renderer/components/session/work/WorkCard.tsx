import { forwardRef, type KeyboardEvent } from 'react'
import { laneTextColor } from '../../../lib/lane-color'
import { cameOf, clock, reportKey, stateWord, type WorkGraph, type WorkNode } from '../../../lib/work-graph'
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
  // The task a report answers, when the lane named one. Reports from before that was recorded
  // name none and keep the "Cited by" row alone.
  const forTask = node.taskKey ? graph.byKey.get(node.taskKey) : undefined
  const base = node.base ? (node.base.startsWith('origin/') ? node.base : `local ${node.base}`) : 'local main'
  const reportId = node.reportId
  // The lane the node names, when it names one; else an open lane of the role.
  const terminalId = node.terminalId ?? (node.laneClosed ? null : lane?.terminalId) ?? null
  const noLane = !terminalId
  const sameLane = node.guess ? graph.nodes.filter((n) => n.kind === 'task' && n.open && n.lane === node.lane && n.terminalId === node.terminalId).length : 0
  // What the card cannot know from today's records, said on the card.
  const note = node.abandoned ? <>Its lane was closed before the task was&nbsp;finished.</>
    : node.laneClosed && (lane?.open ?? 0) > 0 ? <>Its lane is not open. The {laneName(node.lane)} lane that is open is another&nbsp;one.</>
    : node.laneClosed ? <>Its lane is not&nbsp;open.</>
    : node.laneUnknown ? <><span style={MONO}>{lane?.open}</span> {laneName(node.lane)} lanes are open and the task names none of them, so its state is not&nbsp;known.</>
    : node.guess ? <>Its lane holds <span style={MONO}>{sameLane}</span> open tasks. Which one it is on is not recorded: the newest is drawn as the one in&nbsp;progress.</>
    : null
  const noReport = reportId === undefined
  return (
    <div ref={ref} data-work-card={node.key} role="region" aria-label="Selected work" tabIndex={-1} onKeyDown={onKeyDown}
      style={{ flexShrink: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--sp-3)', padding: 'var(--sp-4) var(--sp-5) var(--sp-5)', background: 'var(--bg-surface)', borderTop: '1px solid var(--border)', outline: 'none' }}>
      <div style={row}>
        <WorkMark kind={node.kind} state={node.state} ground="var(--bg-surface)" />
        <span data-work-card-state style={{ fontSize: 'var(--text-sm)', fontWeight: 500, color: 'var(--fg)', whiteSpace: 'nowrap' }}>{stateWord(node)}</span>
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
          ) : <span style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)', paddingTop: 'var(--sp-1)' }}>{node.from ? `the ${laneName(node.from)} lane` : 'sender not recorded'}; no report cited as&nbsp;#N</span>}
        </div>
      )}
      {forTask && (
        <div style={row}>
          {/* "For task", not "Report for": the label column fits eight letters, and the longer one
              broke over two lines at every panel width. */}
          <span style={labelStyle}>For task</span>
          <button className="work-chip" data-work-chip={forTask.key} data-work-card-for title={forTask.title} onClick={() => onSelect(forTask.key)} style={chipStyle}>{clock(forTask.ms)} <span style={{ color: laneTextColor(laneOf(forTask.lane)?.accent) }}>{laneName(forTask.lane)}</span></button>
        </div>
      )}
      {node.kind === 'report' && (
        <div style={{ ...row, alignItems: 'flex-start' }}>
          <span style={{ ...labelStyle, paddingTop: 'var(--sp-2)' }}>Cited by</span>
          {citedBy.length ? (
            <span data-work-card-from style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--sp-2)', minWidth: 0, maxHeight: 44, overflowY: 'auto' }}>
              {citedBy.map((t) => <button key={t.key} className="work-chip" data-work-chip={t.key} title={t.title} onClick={() => onSelect(t.key)} style={chipStyle}>{clock(t.ms)} <span style={{ color: laneTextColor(laneOf(t.lane)?.accent) }}>{laneName(t.lane)}</span></button>)}
            </span>
          ) : <span style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)', paddingTop: 'var(--sp-1)' }}>no task cites it as&nbsp;#{reportId}</span>}
        </div>
      )}
      {(node.kind === 'held' || node.kind === 'stopped') && (
        <div style={row}>
          <span style={labelStyle}>Sent by</span>
          <span style={{ fontSize: 'var(--text-sm)', color: node.from ? 'var(--fg)' : 'var(--fg-muted)', whiteSpace: 'nowrap' }}>{node.from ? `the ${laneName(node.from)} lane` : 'not recorded'}</span>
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
          {node.verdict && <span data-work-card-verdict style={{ fontSize: 'var(--text-xs)', color: 'var(--fg)', whiteSpace: 'nowrap' }}>{node.verdict === 'pass' ? 'Verdict: pass' : 'Verdict: changes'}</span>}
        </div>
      )}
      {/* The branch is the one of the lane's own folder when it reported: a lane that worked in
          another folder is stamped with its own, so it is not worded as the work's branch. The
          commit check says where the commit is, never "merged": see lib/work-graph `inBase`. */}
      {node.kind === 'report' && (node.branch || node.head) && (
        // Two parts that wrap as wholes: the branch, which is cut with an ellipsis when it is
        // longer than the line, and the commit with its check, which are never cut. On one line
        // the branch took the cut for all three and the commit was not shown at 360 px.
        <div style={{ ...row, flexWrap: 'wrap', rowGap: 'var(--sp-1)' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-3)', minWidth: 0, maxWidth: '100%' }}>
            <span style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', whiteSpace: 'nowrap' }}>{node.branch ? <>lane folder&rsquo;s&nbsp;branch</> : <>lane folder&rsquo;s&nbsp;commit</>}</span>
            {node.branch && <span data-work-card-branch title={node.branch} style={{ ...MONO, fontSize: 'var(--text-xs)', color: 'var(--fg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{node.branch}</span>}
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-3)', flexShrink: 0, whiteSpace: 'nowrap' }}>
            {node.head && <span data-work-card-commit title={node.head} style={{ ...MONO, fontSize: 'var(--text-xs)', color: 'var(--fg)' }}>{node.head.slice(0, 7)}</span>}
            {node.inBase === 'in' && <span data-work-card-base style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>commit in {base}</span>}
            {node.inBase === 'out' && <span data-work-card-base title="A squash or rebase merge also reads this way" style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>commit not in {base}</span>}
          </span>
        </div>
      )}
      {note && <div data-work-card-note style={{ fontSize: 'var(--text-sm)', lineHeight: 1.4, color: 'var(--fg-muted)' }}>{note}</div>}
      <div style={{ ...row, gap: 'var(--sp-4)', marginTop: 'var(--sp-1)' }}>
        <button className="work-btn" data-work-open-lane aria-disabled={noLane || undefined} title={node.laneClosed ? `This task's ${laneName(node.lane)} lane is not open` : noLane ? `No ${laneName(node.lane)} lane is open` : node.laneUnknown ? `Show a ${laneName(node.lane)} lane. Which one has this task is not known` : `Show the ${laneName(node.lane)} lane`} onClick={() => { if (terminalId) onOpenLane(terminalId) }} style={btnStyle(noLane)}>Open lane</button>
        <button className="work-btn" data-work-open-report aria-disabled={noReport || undefined} title={noReport ? (node.kind === 'task' ? 'The report this task led to is not recorded' : 'A dispatch that did not arrive has no report') : `Read report #${reportId}`} onClick={() => { if (reportId !== undefined) onOpenReport(reportId) }} style={btnStyle(noReport)}>Open report</button>
      </div>
    </div>
  )
})
