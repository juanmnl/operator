import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { ArtifactReport } from '../../../../shared/types'
import { clock, dayLabel, dayKey } from '../../../lib/work-graph'
import { PANEL_SUBHEAD_H } from '../../../lib/chrome'
import { MONO, btnStyle } from './styles'

// ONE REPORT, READ INSIDE THE WORK TAB. Back returns to the graph or the list as it was left: the
// panel keeps the selection, the card and the scroll position while this is shown over them.

type State = { status: 'loading' } | { status: 'failed' } | { status: 'missing' } | { status: 'ok'; report: ArtifactReport }

function artifactsOf(report: ArtifactReport): Array<{ name: string; content: string }> {
  try {
    const raw: unknown = JSON.parse(report.artifacts || '[]')
    if (!Array.isArray(raw)) return []
    return raw.flatMap((a) => (a && typeof a === 'object' && typeof (a as { content?: unknown }).content === 'string' ? [{ name: String((a as { name?: unknown }).name ?? 'artifact'), content: (a as { content: string }).content }] : []))
  } catch { return [] }
}

export function WorkReportView({ id, laneName, read, onBack }: {
  id: number
  laneName: string
  read: (id: number) => Promise<ArtifactReport | null>
  onBack: () => void
}) {
  const [state, setState] = useState<State>({ status: 'loading' })
  const [again, setAgain] = useState(0)
  const back = useRef<HTMLButtonElement>(null)
  const view = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let alive = true
    setState({ status: 'loading' })
    read(id).then((r) => { if (alive) setState(r ? { status: 'ok', report: r } : { status: 'missing' }) }, () => { if (alive) setState({ status: 'failed' }) })
    return () => { alive = false }
  }, [id, read, again])
  useEffect(() => { back.current?.focus({ preventScroll: true }) }, [id])
  // "Read it again" removes itself when the read answers. The focus then falls to the page, and
  // Escape reaches nothing here: the view takes it. A click on the text leaves the focus on the
  // view for the same reason (it is focusable, and the nearest thing to the text that is).
  useEffect(() => {
    const active = document.activeElement
    if (!active || active === document.body) view.current?.focus({ preventScroll: true })
  }, [state.status])
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onBack() } }
  const report = state.status === 'ok' ? state.report : null
  const ms = report ? Date.parse(report.at) : NaN
  return (
    <div ref={view} data-work-report={id} tabIndex={-1} onKeyDown={onKey} style={{ outline: 'none', flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg-terminal)' }}>
      <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 'var(--sp-4)', height: PANEL_SUBHEAD_H, boxSizing: 'border-box', padding: '0 var(--sp-4)', borderBottom: '1px solid var(--border)' }}>
        <button ref={back} className="work-btn" data-work-report-back onClick={onBack} title="Back to the work (Esc)" style={{ ...btnStyle(false), padding: 'var(--sp-2) var(--sp-4)' }}>Back</button>
        <span style={{ ...MONO, fontSize: 'var(--text-sm)', color: 'var(--fg)' }}>#{id}</span>
        <span style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Report from the {laneName}&nbsp;lane</span>
        <span style={{ flex: 1 }} />
        {Number.isFinite(ms) && <span style={{ ...MONO, fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', whiteSpace: 'nowrap' }}>{dayLabel(dayKey(ms), true)} {clock(ms)}</span>}
      </div>
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 'var(--sp-5) var(--sp-6)' }}>
        {state.status === 'loading' && <p data-work-report-state style={{ margin: 0, fontSize: 'var(--text-md)', color: 'var(--fg-muted)' }}>Reading the&nbsp;report…</p>}
        {state.status === 'missing' && <p data-work-report-state style={{ margin: 0, fontSize: 'var(--text-md)', color: 'var(--fg-muted)' }}>This report is not in this project's&nbsp;store.</p>}
        {state.status === 'failed' && (
          <div data-work-report-state style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-4)', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 'var(--text-md)', color: 'var(--fg)' }}>The report could not be&nbsp;read.</span>
            <button className="work-btn" data-work-report-retry onClick={() => setAgain((n) => n + 1)} style={btnStyle(false)}>Read it again</button>
          </div>
        )}
        {report && (
          <>
            <div data-work-report-summary style={{ fontSize: 'var(--text-md)', lineHeight: 1.5, color: 'var(--fg)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{report.summary}</div>
            {artifactsOf(report).map((a, k) => (
              <section key={k} style={{ marginTop: 'var(--sp-6)', paddingTop: 'var(--sp-5)', borderTop: '1px solid var(--border)' }}>
                <div style={{ ...MONO, fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', marginBottom: 'var(--sp-4)', overflowWrap: 'anywhere' }}>{a.name}</div>
                <div data-work-report-artifact style={{ fontSize: 'var(--text-md)', lineHeight: 1.5, color: 'var(--fg)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{a.content}</div>
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  )
}
