import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { SessionPhase } from '../../../shared/types'
import { isBetweenTurns } from '../../lib/comms'
import { tildePath } from '../../lib/format'
import { newHiddenText, sameDiff, type LaneDiff, type LaneDiffs } from '../../lib/lane-diff'
import { localTime } from '../../lib/local-time'
import { DiffBody, type DiffView } from './DiffBody'

// The side panel's Diff tab: what the shown lane changed against its base branch, committed or not.
// A lane without a worktree works in a folder that other lanes and the user may change too. For it the
// tab lists what is not committed in that folder, and says whose changes those can be.
//
// Read-only. Commit, merge and discard are in the footer's Review (DiffPanel), which draws the same
// diff through the same DiffBody.
//
// WHEN IT READS THE DIFF: when the tab is shown, when the lane finishes a turn, on Refresh, and
// POLL_MS after the last read while the window has focus. Never while the tab is hidden, and never
// two reads of one lane at once. The tab it replaces polled every 3 s and compared with HEAD (7c92bf9).
//
// The owner mounts one per lane, path and base (`key`), so a read never answers for another. What
// must outlive the tab is in `store` (lib/lane-diff).

export const POLL_MS = 15_000
/** A read that takes longer than this says so. A shorter one would only flicker. */
const SLOW_MS = 1000

export function LaneDiffPanel({ lane, path, branch, base: laneBase, phase, visible, store }: {
  /** The lane's key in `store`. */
  lane: string
  path: string
  /** The worktree's branch. Absent for a lane that works in the project folder. */
  branch?: string
  base?: string
  phase: SessionPhase
  /** False while the panel slides out: still drawn, but closed. */
  visible: boolean
  store: LaneDiffs
}) {
  const [last, setLast] = useState<LaneDiff | undefined>(() => store.last(lane))
  const [error, setError] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const base = branch ? laneBase : undefined
  const shownRef = useRef(visible)
  shownRef.current = visible
  const lastRef = useRef(last)
  const busy = useRef(false)
  /** Read once more after this one, which may have missed the last edits: a turn ended during it, or
   *  it had started before this panel was shown. */
  const again = useRef(false)
  const endedAt = useRef(0)
  const timer = useRef(0)
  const slowTimer = useRef(0)

  const refresh = useCallback(async (asked = false) => {
    if (!shownRef.current || document.hidden) return
    if (asked) setReading(true)
    if (busy.current) { again.current = true; return }
    busy.current = true
    clearTimeout(timer.current)
    slowTimer.current = window.setTimeout(() => setReading(true), SLOW_MS)
    let failed: string | null = null
    try {
      const read = store.read(lane, JSON.stringify([path, base]), () => window.operator.worktreeDiff(path, base))
      if (read.joined) again.current = true
      const diff = await read.diff
      if (diff.error) failed = diff.error
      else {
        const before = lastRef.current
        lastRef.current = { diff: before && sameDiff(before.diff, diff) ? before.diff : diff, at: Date.now() }
      }
    } catch (e) {
      failed = e instanceof Error ? e.message : String(e)
    }
    clearTimeout(slowTimer.current)
    busy.current = false
    endedAt.current = Date.now()
    if (!shownRef.current) return
    setError(failed)
    setReading(false)
    if (!failed && lastRef.current) { store.setLast(lane, lastRef.current); setLast(lastRef.current) }
    if (again.current) { again.current = false; void refresh(); return }
    timer.current = window.setTimeout(() => { if (document.hasFocus()) void refresh() }, POLL_MS)
  }, [path, base, lane, store])

  useEffect(() => {
    if (!visible) return
    shownRef.current = true
    void refresh()
    // Back at the window: the reads skipped meanwhile are made up for with one.
    const back = () => { if (document.hasFocus() && Date.now() - endedAt.current >= POLL_MS) void refresh() }
    window.addEventListener('focus', back)
    document.addEventListener('visibilitychange', back)
    return () => {
      shownRef.current = false
      again.current = false
      clearTimeout(timer.current)
      clearTimeout(slowTimer.current)
      setReading(false)
      window.removeEventListener('focus', back)
      document.removeEventListener('visibilitychange', back)
    }
  }, [visible, refresh])

  const atRest = isBetweenTurns(phase)
  const wasAtRest = useRef(atRest)
  useEffect(() => {
    if (atRest && !wasAtRest.current) void refresh()
    wasAtRest.current = atRest
  }, [atRest, refresh])

  const onViewChange = useCallback((view: DiffView) => store.setView(lane, view), [store, lane])

  const diff = last?.diff
  if (diff?.noRepo) return <Empty title="No git repository">This lane&rsquo;s folder is not in a git&nbsp;repository.</Empty>

  const uncommittedOnly = !base || !!diff?.baseMissing
  const folder = tildePath(diff?.root ?? path)
  return (
    <div data-lane-diff={lane} style={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', fontFamily: 'var(--font-body)' }}>
      <div style={{
        flexShrink: 0, display: 'flex', alignItems: 'center', gap: 'var(--sp-4)', padding: 'var(--sp-3) var(--sp-4) var(--sp-3) var(--sp-5)',
        borderBottom: '1px solid var(--border)', fontSize: 'var(--text-sm)', color: 'var(--fg-muted)', whiteSpace: 'nowrap',
      }}>
        <span data-diff-base title={!branch ? folder : uncommittedOnly ? undefined : base} style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--fg)' }}>
          {!branch ? `Uncommitted changes in ${folder.split('/').pop() || folder}` : uncommittedOnly ? 'Uncommitted changes' : `Compared with ${base}`}
        </span>
        <span data-diff-time>{reading ? 'Reading…' : last ? `Updated ${localTime(new Date(last.at).toISOString())}` : ''}</span>
        <button data-diff-refresh onClick={() => void refresh(true)} disabled={reading} style={{
          fontFamily: 'inherit', fontSize: 'var(--text-xs)', fontWeight: 600, padding: '2px var(--sp-4)', borderRadius: 'var(--radius-sm)',
          border: '1px solid var(--border)', background: 'transparent', color: 'var(--fg-muted)', cursor: reading ? 'default' : 'pointer', outline: 'none',
        }}>Refresh</button>
      </div>
      {!branch && (
        <Note tone="muted" hook="shared-folder">
          This lane has no worktree. {diff?.newHidden ? 'Every changed file that git tracks' : 'Everything not committed'} in this folder is listed, also what other lanes or you&nbsp;changed.
        </Note>
      )}
      {branch && uncommittedOnly && (diff || !base) && (
        <Note tone="warning" hook="base-missing">
          {base ? `Base ${base} not found: showing uncommitted changes\u00a0only` : 'No base branch on record: showing uncommitted changes\u00a0only'}
        </Note>
      )}
      {diff?.newHidden && <Note tone="muted" hook="new-hidden">{newHiddenText(diff.newHidden)}</Note>}
      {!!diff?.changedBack && (
        <Note tone="muted" hook="changed-back">
          {diff.changedBack === 1 ? 'A committed change to 1 file was' : `Committed changes to ${diff.changedBack} files were`}{' taken back, and that is not committed\u00a0yet.'}
        </Note>
      )}
      {error && <Note tone="error" hook="error">The changes could not be read: {error}</Note>}
      {!diff && !error && <Empty title="Reading the changes…" />}
      {diff && diff.files.length === 0 && (
        <Empty title="No changes">{diff.newHidden ? 'No file that git tracks has uncommitted\u00a0changes.' : !branch ? 'Everything in this folder is\u00a0committed.' : uncommittedOnly ? 'Everything in this lane’s worktree is\u00a0committed.' : `This lane has changed nothing against\u00a0${base}.`}</Empty>
      )}
      {diff && diff.files.length > 0 && (
        <div style={{ flex: 1, minHeight: 0 }}>
          <DiffBody diff={diff} openSmall marks={!uncommittedOnly} initialView={store.view(lane)} onViewChange={onViewChange} />
        </div>
      )}
    </div>
  )
}

function Note({ tone, hook, children }: { tone: 'warning' | 'error' | 'muted'; hook: string; children: ReactNode }) {
  const style: CSSProperties = {
    flexShrink: 0, padding: 'var(--sp-3) var(--sp-5)', fontSize: 'var(--text-sm)', lineHeight: 1.45, overflowWrap: 'anywhere',
    color: tone === 'muted' ? 'var(--fg-muted)' : `var(--color-${tone})`, borderBottom: '1px solid var(--border)',
  }
  return <div data-diff-note={hook} style={style}>{children}</div>
}

function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div data-diff-empty style={{
      flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      gap: 'var(--sp-3)', padding: 'var(--sp-7)', textAlign: 'center', fontFamily: 'var(--font-body)',
    }}>
      <span style={{ fontSize: 'var(--text-xl)', fontWeight: 600, color: 'var(--fg)' }}>{title}</span>
      {children && <span style={{ maxWidth: 280, fontSize: 'var(--text-sm)', lineHeight: 1.5, color: 'var(--fg-muted)' }}>{children}</span>}
    </div>
  )
}
