import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import type { MemorySnapshot } from '../../../shared/types'
import { formatElapsed, formatMb, memoryRows, memoryTotals, type MemoryLaneInfo } from '../../lib/lane-memory-view'

// MEMORY: what the app and each lane hold, and why each lane is still running.
//
// Measured 2026-12-04: the largest part of Operator's process tree was what lanes had started
// under their CLIs, and three idle lanes were kept alive by a rule nobody could see. This shows
// both. It reads while the page is open and not otherwise.

const POLL_MS = 5000
const LABEL: CSSProperties = { fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--fg-muted)' }
const NUM: CSSProperties = { fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', fontSize: 12, color: 'var(--fg)', textAlign: 'right', flexShrink: 0 }
const quiet: CSSProperties = {
  fontFamily: 'var(--font-body)', fontSize: 11, lineHeight: 1, color: 'var(--fg)', cursor: 'pointer', outline: 'none',
  padding: '5px 9px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', background: 'transparent', whiteSpace: 'nowrap',
}

export function MemorySection({ lanes, onSuspend, headerStyle, descStyle, gap }: {
  /** Called at each reading, so names and reasons are as fresh as the numbers. */
  lanes: () => MemoryLaneInfo[]
  onSuspend?: (terminalId: string, name: string) => void
  headerStyle: CSSProperties
  descStyle: CSSProperties
  gap: number
}) {
  const [snap, setSnap] = useState<MemorySnapshot | null>(null)
  const [info, setInfo] = useState<MemoryLaneInfo[]>([])
  const [open, setOpen] = useState<string | null>(null)
  /** The lane whose "End processes" was pressed once; the second press ends them. */
  const [confirming, setConfirming] = useState<string | null>(null)
  const lanesRef = useRef(lanes)
  lanesRef.current = lanes

  const read = useCallback(async () => {
    try {
      const s = await window.operator.laneMemory?.()
      if (s) { setSnap(s); setInfo(lanesRef.current()) }
    } catch { /* a missed reading; the next one replaces it */ }
  }, [])
  useEffect(() => {
    void read()
    const t = window.setInterval(() => { void read() }, POLL_MS)
    return () => window.clearInterval(t)
  }, [read])

  if (!window.operator.laneMemory) return null
  const rows = snap ? memoryRows(snap, info) : []
  const totals = snap ? memoryTotals(snap) : null

  const end = async (terminalId: string, pids: number[]) => {
    if (confirming !== terminalId) { setConfirming(terminalId); return }
    setConfirming(null)
    try { await window.operator.laneProcessesEnd?.(terminalId, pids) } catch { /* the next reading shows what is left */ }
    window.setTimeout(() => { void read() }, 800)
  }

  return (
    <section data-memory-section style={{ marginBottom: gap }}>
      <h3 style={headerStyle}>Memory</h3>
      <p style={descStyle}>
        {'What Operator and each running lane hold right now. '
          + 'A lane’s processes are what it started under its CLI, such as a dev server or a test run; ending them does not end the lane.'}
      </p>
      {totals && snap && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 22px', marginBottom: 12 }}>
          {([
            ['Total', totals.totalMb],
            ['Operator', totals.appMb],
            // The window's own process. It grows with uptime; restarting Operator resets it.
            ['Operator\u2019s window alone', snap.app.rendererMb],
            ['Claude CLIs', totals.cliMb],
            ['Lane processes', totals.processesMb],
            ['MCP servers', totals.serverMb],
          ] as const).map(([label, mb]) => (
            <span key={label} style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
              <span style={LABEL}>{label}</span>
              <span style={NUM}>{formatMb(mb)}</span>
            </span>
          ))}
        </div>
      )}
      {!snap && <p style={descStyle}>Reading…</p>}
      {snap && rows.length === 0 && <p style={descStyle}>No lanes are running.</p>}
      {rows.length > 0 && (
        <div style={{ border: '1px solid var(--border)', borderRadius: 10, background: 'var(--bg-surface)', overflow: 'hidden' }}>
          {rows.map((r, i) => {
            const expanded = open === r.terminalId
            return (
              <div key={r.terminalId} data-memory-lane={r.terminalId} style={{ borderBottom: i < rows.length - 1 ? '1px solid var(--border)' : 'none' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '9px 14px' }}>
                  <span style={{ flex: '1 1 auto', minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: 12, color: 'var(--fg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.name}<span style={{ color: 'var(--fg-muted)' }}>{` · ${r.project}`}</span>
                    </span>
                    <span style={{ display: 'block', marginTop: 3, fontSize: 11, color: 'var(--fg-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`Kept running: ${r.kept}`}>
                      {`Kept running: ${r.kept}`}
                    </span>
                  </span>
                  {r.processes.length > 0 && (
                    <button style={quiet} aria-expanded={expanded} onClick={() => { setOpen(expanded ? null : r.terminalId); setConfirming(null) }}>
                      {`${r.processes.length} ${r.processes.length === 1 ? 'process' : 'processes'}, ${formatMb(r.processesMb)}`}
                    </button>
                  )}
                  {r.canSuspend && onSuspend && (
                    <button style={quiet} onClick={() => onSuspend(r.terminalId, r.name)} title="End this lane's CLI and keep its tab and conversation. It resumes when you open it or a message reaches it.">Suspend</button>
                  )}
                  <span style={{ ...NUM, width: 70 }}>{formatMb(r.totalMb)}</span>
                </div>
                {expanded && (
                  <div style={{ padding: '2px 14px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {r.processes.map((p) => (
                      <div key={p.pid} style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
                        <span style={{ flex: '1 1 auto', minWidth: 0, fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--fg-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={p.command}>{p.command}</span>
                        <span style={{ ...NUM, fontSize: 11, color: 'var(--fg-muted)', width: 52 }}>{formatElapsed(p.elapsedSec)}</span>
                        <span style={{ ...NUM, fontSize: 11, width: 62 }}>{formatMb(p.mb)}</span>
                      </div>
                    ))}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 4 }}>
                      <button
                        style={{ ...quiet, color: 'var(--color-error)' }}
                        onClick={() => { void end(r.terminalId, r.processes.map((p) => p.pid)) }}
                        onBlur={() => setConfirming(null)}
                      >{confirming === r.terminalId ? 'End them now' : 'End these processes'}</button>
                      <span style={{ fontSize: 11, color: 'var(--fg-muted)' }}>
                        {confirming === r.terminalId
                          ? 'A dev server or a test run in this list stops. The lane keeps running.'
                          : `CLI ${formatMb(r.cliMb)}, MCP server ${formatMb(r.serverMb)}`}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
