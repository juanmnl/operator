import type { WorkKind, WorkState } from '../../../lib/work-graph'

// THE WORK TAB'S MARKS. Each state has its own outline, so none is told apart by colour alone:
// ring with a dot (running), empty ring (waiting), disc (turn ended), disc with a dot beside it
// (ended, not seen), triangle (needs you), cross (blocked), hollow square (report), hollow square
// with a dot (report, not seen), solid square (merged), dashed ring (held), upright bar (not
// delivered). A solid diamond is kept for a merge with a recorded time; nothing draws it yet.
//
// Colours are the `--work-*` tokens, which clear 3:1 on the panel and on the card in every theme
// (themes/index.test.ts). `faint` draws the same outline in `--fg-muted`: a node outside the
// selected chain keeps its shape and loses its colour. No opacity.

export type WorkGround = 'var(--bg-terminal)' | 'var(--bg-surface)'

export function WorkMarkShape({ kind, state, faint = false, ground = 'var(--bg-terminal)' }: { kind: WorkKind; state: WorkState; faint?: boolean; ground?: WorkGround }) {
  const muted = 'var(--fg-muted)'
  const c = (token: string) => (faint ? muted : token)
  const fg = c('var(--fg)')
  const dot = <circle cx={5.2} cy={-5.2} r={2.6} fill={c('var(--work-chain)')} stroke={ground} strokeWidth={1.2} />
  switch (state) {
    case 'running': return <><circle r={4.8} fill={ground} stroke={c('var(--work-run)')} strokeWidth={1.5} /><circle className={faint ? undefined : 'work-run-dot'} r={1.9} fill={c('var(--work-run)')} /></>
    case 'waiting': return <circle r={4.3} fill={ground} stroke={muted} strokeWidth={1.5} />
    case 'ended': return <circle r={4} fill={muted} />
    case 'unseen': return <><circle r={4} fill={fg} />{dot}</>
    case 'needs-you': return <path d="M0 -5.6 6 4.6 -6 4.6Z" fill={c('var(--work-warn)')} stroke={c('var(--work-warn)')} strokeWidth={1} strokeLinejoin="round" />
    case 'blocked': return <path d="M-4 -4 4 4M4 -4 -4 4" stroke={c('var(--work-error)')} strokeWidth={2.2} strokeLinecap="round" fill="none" />
    case 'filed': return <rect x={-4} y={-4} width={8} height={8} rx={2} fill={ground} stroke={muted} strokeWidth={1.5} />
    case 'report-unseen': return <><rect x={-4} y={-4} width={8} height={8} rx={2} fill={ground} stroke={fg} strokeWidth={1.5} />{dot}</>
    case 'merged': return <rect x={-4.5} y={-4.5} width={9} height={9} rx={2} fill={c('var(--work-chain)')} />
    case 'held': return <circle r={4.6} fill={ground} stroke={c('var(--work-warn)')} strokeWidth={1.5} strokeDasharray="2.4 2.2" />
    case 'stopped': return <rect x={-1.25} y={-6} width={2.5} height={12} rx={1} fill={muted} />
  }
  return kind === 'report' ? <rect x={-4} y={-4} width={8} height={8} rx={2} fill={ground} stroke={muted} strokeWidth={1.5} /> : <circle r={4} fill={muted} />
}

/** A mark by itself, for the card and the list. */
export function WorkMark({ kind, state, ground = 'var(--bg-terminal)' }: { kind: WorkKind; state: WorkState; ground?: WorkGround }) {
  return (
    <svg width={16} height={16} viewBox="-8 -8 16 16" aria-hidden="true" data-work-mark={state} style={{ flexShrink: 0, display: 'block' }}>
      <WorkMarkShape kind={kind} state={state} ground={ground} />
    </svg>
  )
}
