import { useEffect, useState, type CSSProperties } from 'react'
import type { LaneInstructions } from '../../../shared/types'

// WHAT A LANE WAS GIVEN.
//
// A lane's instructions come from Operator (a note on the command line, a settings file) and from
// files Claude Code loads by itself. This lists each one with its path and size, and shows the
// note's text, so the total and its largest parts can be seen from the app. Connectors on the
// Claude account and Claude Code's built-in skills have no file, so they are named as missing.

const LABEL: CSSProperties = { fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--fg-muted)' }
const quiet: CSSProperties = {
  fontFamily: 'var(--font-body)', fontSize: 11, lineHeight: 1, color: 'var(--fg-muted)', cursor: 'pointer', outline: 'none',
  padding: '6px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', background: 'transparent', whiteSpace: 'nowrap',
}

export const formatBytes = (n: number): string => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`)

/** The home folder as `~`, so a row fits and does not print the account name. */
export const shortPath = (p: string): string => p.replace(/^\/Users\/[^/]+/, '~')

export function LaneInstructionsDialog({ name, claudeSessionId, cwd, onClose }: {
  name: string; claudeSessionId?: string; cwd: string; onClose: () => void
}) {
  const [data, setData] = useState<LaneInstructions | null | 'failed'>(null)
  useEffect(() => {
    let stale = false
    const load = window.operator.laneInstructions
    if (!load) { setData('failed'); return }
    load(claudeSessionId, cwd).then((d) => { if (!stale) setData(d) }, () => { if (!stale) setData('failed') })
    return () => { stale = true }
  }, [claudeSessionId, cwd])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const ok = data && data !== 'failed' ? data : null
  const inContext = ok ? ok.files.filter((f) => f.inContext) : []
  const total = inContext.reduce((n, f) => n + f.bytes, 0)
  const largest = inContext.reduce((m, f) => Math.max(m, f.bytes), 0)

  return (
    <div onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }} style={{
      position: 'fixed', inset: 0, zIndex: 'var(--z-top)' as unknown as number, background: 'rgba(0,0,0,0.4)',
      display: 'flex', alignItems: 'flex-start', justifyContent: 'center', paddingTop: 64, fontFamily: 'var(--font-body)',
    }}>
      <div role="dialog" aria-modal="true" aria-label={`Instructions given to ${name}`} data-lane-instructions style={{
        width: 'min(760px, calc(100vw - 48px))', maxHeight: 'calc(100vh - 128px)', overflowY: 'auto',
        display: 'flex', flexDirection: 'column', gap: 'var(--sp-6)', padding: 'var(--sp-7)',
        borderRadius: 'var(--radius-lg)', border: '1px solid var(--border)', background: 'var(--bg-surface)', boxShadow: 'var(--shadow-modal)',
      }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 'var(--sp-5)' }}>
          <h2 style={{ flex: 1, margin: 0, fontSize: 15, fontWeight: 600, color: 'var(--fg)' }}>Instructions given to {name}</h2>
          <button style={quiet} onClick={onClose}>Close</button>
        </div>

        {data === null && <p style={{ margin: 0, fontSize: 12, color: 'var(--fg-muted)' }}>Reading the files…</p>}
        {data === 'failed' && <p style={{ margin: 0, fontSize: 12, color: 'var(--fg-muted)' }}>The files could not be read.</p>}

        {ok && (
          <>
            <p style={{ margin: 0, fontSize: 12, lineHeight: 1.55, color: 'var(--fg-muted)' }}>
              {formatBytes(total)} of text is added to this lane&rsquo;s context from {inContext.length} {inContext.length === 1 ? 'file' : 'files'}.
              The sizes are the files as they are on disk now; a running lane read them when it&nbsp;started.
            </p>

            <Section title="Files">
              {ok.files.map((f) => (
                <div key={f.path} data-instruction-file={f.source} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 72px 64px', alignItems: 'center', gap: 'var(--sp-5)', padding: '7px 0', borderTop: '1px solid var(--border)' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12, color: 'var(--fg)' }}>
                      {f.label}
                      <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--fg-muted)' }}>{f.source === 'operator' ? 'from Operator' : 'loaded by Claude Code'}{f.inContext ? '' : ', settings'}</span>
                    </div>
                    <div title={f.path} style={{ marginTop: 3, fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--fg-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', direction: 'rtl', textAlign: 'left' }}>
                      <bdi>{shortPath(f.path)}</bdi>
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: f.inContext ? 'var(--fg)' : 'var(--fg-muted)' }}>{formatBytes(f.bytes)}</div>
                    {f.inContext && largest > 0 && (
                      <div aria-hidden style={{ marginTop: 4, height: 2, borderRadius: 1, background: 'var(--overlay-subtle)' }}>
                        <div style={{ width: `${Math.max(4, Math.round((f.bytes / largest) * 100))}%`, height: 2, borderRadius: 1, background: 'var(--accent)' }} />
                      </div>
                    )}
                  </div>
                  <button style={{ ...quiet, padding: '5px 8px' }} onClick={() => void window.operator.revealPath(f.path)} title="Show this file in Finder">Show</button>
                </div>
              ))}
            </Section>

            <Section title="Operator's note">
              {ok.note
                ? <pre data-lane-note style={{ margin: 0, maxHeight: 260, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'var(--font-mono)', fontSize: 11, lineHeight: 1.55, color: 'var(--fg)', background: 'var(--bg-terminal)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '9px 11px' }}>{ok.note}</pre>
                : <p style={{ margin: 0, fontSize: 12, lineHeight: 1.55, color: 'var(--fg-muted)' }}>No copy was kept for this lane. Operator records the note when a lane launches, so it appears here after the lane is next started or&nbsp;restarted.</p>}
            </Section>

            {(ok.folders.length > 0 || ok.plugins.length > 0) && (
              <Section title="Listed by name and description">
                {ok.folders.map((f) => (
                  <div key={f.path} style={{ padding: '7px 0', borderTop: '1px solid var(--border)' }}>
                    <div style={{ fontSize: 12, color: 'var(--fg)' }}>{f.label}<span style={{ marginLeft: 8, fontSize: 11, color: 'var(--fg-muted)' }}>{f.entries.length}</span></div>
                    <div style={{ marginTop: 3, fontSize: 11, lineHeight: 1.5, color: 'var(--fg-muted)' }}>{f.entries.slice(0, 12).join(', ')}{f.entries.length > 12 ? `, and ${f.entries.length - 12} more` : ''}</div>
                  </div>
                ))}
                {ok.plugins.length > 0 && (
                  <div style={{ padding: '7px 0', borderTop: '1px solid var(--border)' }}>
                    <div style={{ fontSize: 12, color: 'var(--fg)' }}>Plugins switched on<span style={{ marginLeft: 8, fontSize: 11, color: 'var(--fg-muted)' }}>{ok.plugins.length}</span></div>
                    <div style={{ marginTop: 3, fontSize: 11, lineHeight: 1.5, color: 'var(--fg-muted)' }}>{ok.plugins.join(', ')}</div>
                  </div>
                )}
              </Section>
            )}

            <p style={{ margin: 0, fontSize: 11, lineHeight: 1.55, color: 'var(--fg-muted)' }}>
              Not listed, because no file holds them: connectors attached to your Claude account, the skills built into Claude Code,
              and the tools Operator adds. Type <span style={{ fontFamily: 'var(--font-mono)' }}>/context</span> in the lane to see those with their&nbsp;sizes.
            </p>
          </>
        )}
      </div>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-3)' }}>
      <span style={LABEL}>{title}</span>
      <div>{children}</div>
    </div>
  )
}
