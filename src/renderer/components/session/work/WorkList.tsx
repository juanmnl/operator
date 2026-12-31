import type { KeyboardEvent } from 'react'
import { laneTextColor } from '../../../lib/lane-color'
import { clock, dayLabel, reportKey, stateWord, type WorkNode } from '../../../lib/work-graph'
import type { WorkLaneRow } from '../../../lib/work-lanes'
import { WorkMark } from './WorkMark'
import { MONO, btnStyle, chipStyle } from './styles'

// THE LIST: the graph's records in the graph's order, oldest at the top, so that switching views
// keeps the place. A task that cites reports says "from" and a chip for each.

export function WorkList({ nodes, lanes, selected, tabKey, earlier, onShowEarlier, olderOpen, onShowOlderOpen, onSelect, onRowKey }: {
  nodes: readonly WorkNode[]
  lanes: readonly WorkLaneRow[]
  selected: string | null
  tabKey: string | null
  earlier: { day: string; count: number } | null
  onShowEarlier: () => void
  olderOpen: number
  onShowOlderOpen: () => void
  onSelect: (key: string) => void
  onRowKey: (e: KeyboardEvent, key: string) => void
}) {
  const laneOf = (id: string) => lanes.find((l) => l.roleId === id)
  let day = ''
  return (
    <div data-work-list style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      {(earlier || olderOpen > 0) && (
        <div style={{ display: 'flex', justifyContent: 'center', gap: 'var(--sp-3)', padding: 'var(--sp-3) 0' }}>
          {earlier && <button className="work-btn" data-work-earlier onClick={onShowEarlier} style={btnStyle(false)}>Show {dayLabel(earlier.day, true)}{' '}{earlier.count > 0 && <span style={{ ...MONO, marginLeft: 'var(--sp-2)', color: 'var(--fg-muted)' }}>{earlier.count}</span>}</button>}
            {olderOpen > 0 && <button className="work-btn" data-work-older-open title="Open tasks of earlier days that are not drawn" onClick={onShowOlderOpen} style={btnStyle(false)}><span style={{ ...MONO, marginRight: 'var(--sp-2)' }}>{olderOpen}</span>older open {olderOpen === 1 ? 'task' : 'tasks'}</button>}
        </div>
      )}
      {nodes.map((n) => {
        const sep = n.day !== day
        day = n.day
        const lane = laneOf(n.lane)
        const on = n.key === selected
        return (
          <div key={n.key}>
            {sep && (
              <div data-work-day={n.day} style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-4)', padding: 'var(--sp-3) var(--sp-4)' }}>
                <span style={{ ...MONO, fontSize: 'var(--text-2xs)', letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--fg-muted)', whiteSpace: 'nowrap' }}>{dayLabel(n.day)}</span>
                <i style={{ flex: 1, height: 1, background: 'var(--border)' }} />
              </div>
            )}
            <div
              className="work-row" data-work-row={n.key} data-work-state={n.state} role="button" aria-pressed={on} tabIndex={n.key === tabKey ? 0 : -1}
              onClick={() => onSelect(n.key)} onKeyDown={(e) => onRowKey(e, n.key)}
              style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)', padding: 'var(--sp-3) var(--sp-5)', cursor: 'pointer', minWidth: 0, background: on ? 'var(--overlay-subtle)' : 'transparent', boxShadow: on ? 'inset 2px 0 0 var(--work-chain)' : undefined }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-3)', minWidth: 0 }}>
                <WorkMark kind={n.kind} state={n.state} />
                <span style={{ ...MONO, fontSize: 'var(--text-xs)', letterSpacing: '0.08em', textTransform: 'uppercase', color: laneTextColor(lane?.accent), whiteSpace: 'nowrap' }}>{lane?.name ?? n.lane}</span>
                <span style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{stateWord(n)}</span>
                {n.kind === 'report' && <span style={{ ...MONO, fontSize: 'var(--text-xs)', color: 'var(--fg)' }}>#{n.reportId}</span>}
                <span style={{ flex: 1 }} />
                <span style={{ ...MONO, fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>{clock(n.ms)}</span>
              </div>
              <div data-work-row-title style={{ fontSize: 'var(--text-md)', lineHeight: 1.35, color: 'var(--fg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{n.title}</div>
              {n.kind === 'task' && n.cites.length > 0 && (
                <div data-work-row-from style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--sp-2)', minWidth: 0 }}>
                  <span style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}>from</span>
                  {n.cites.map((id) => <button key={id} className="work-chip" data-work-chip={reportKey(id)} tabIndex={-1} onClick={(e) => { e.stopPropagation(); onSelect(reportKey(id)) }} style={chipStyle}>#{id}</button>)}
                </div>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
