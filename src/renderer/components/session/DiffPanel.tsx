import { useEffect, useState, useCallback } from 'react'
import type { WorktreeDiff, WorktreeStatus } from '../../../shared/types'
import { changedBackText, newHiddenText } from '../../lib/lane-diff'
import { DiffBody, fileCountText } from './DiffBody'
import { discardConfirmText, discardLane, mergeLane, type LaneMergeCalls } from '../../lib/lane-merge'

// The Review surface: the same diff every other surface shows, plus the verbs that are
// genuinely this panel's own — commit, merge into base, discard the branch.
//
// It used to carry a SECOND `parseDiff` and its own renderer (~90 lines duplicating DiffBody),
// reached from the footer's Review button while the side panel's Diff tab and a task card's
// inline expander both went through DiffBody. Run over real git output the two parsers
// disagreed on four things — see parseDiff's comment in DiffBody. Two of them were bugs here:
// a path containing a space parsed to `?`, and since the file list matched blocks by path, that
// file could be selected but its diff NEVER appeared; and a rename resolved to the OLD path,
// which the file list (built from git status) never holds either. Both are gone with the
// duplicate. The left-hand file list went with it: DiffBody's collapsible per-file sections are
// that list, and its status letter is the one thing the two-pane layout carried that the
// sections didn't.

interface DiffPanelProps {
  worktreePath: string
  branch?: string
  baseBranch?: string
  sourceRoot?: string
  onClose: () => void
  /** Called after a successful merge or discard so the host can drop the session/tab. */
  onSessionEnded?: () => void
  /** The lane this panel reviews. Main refuses to merge or discard while a lane runs in the
   *  worktree; this one is exempt because `onSessionEnded` ends it straight after. Any other lane
   *  still blocks. */
  terminalId?: string
  /** That lane's process is still running: Merge and Discard stop it first (lib/lane-merge). */
  laneRunning?: boolean
}

const laneCalls: LaneMergeCalls = {
  merge: (path, source, branch, base, own, message) => window.operator.worktreeMerge(path, source, branch, base, own, message),
  discard: (path, source, branch, own) => window.operator.worktreeDiscard(path, source, branch, own),
}

export function DiffPanel({ worktreePath, branch, baseBranch, sourceRoot, onClose, onSessionEnded, terminalId, laneRunning = false }: DiffPanelProps) {
  const [data, setData] = useState<WorktreeDiff | null>(null)
  // Uncommitted changes in the worktree, from `git status`. The diff spans committed work too, so
  // its file count cannot say whether there is anything left to commit.
  // Null until git has answered, and 'unknown' when it did not.
  const [status, setStatus] = useState<WorktreeStatus | null | 'unknown'>(null)
  const uncommitted = status === null || status === 'unknown' ? status : status.changes
  const [commitMessage, setCommitMessage] = useState('')
  const [busy, setBusy] = useState<null | 'commit' | 'merge' | 'discard'>(null)
  const [error, setError] = useState<string | null>(null)
  // Why the diff could not be read. Apart from `error`, which is what a commit, merge or discard
  // answered: the read that follows one of those must not clear it.
  const [readError, setReadError] = useState<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)

  const readStatus = useCallback((forDiscard = false) => window.operator.worktreeStatus(worktreePath, forDiscard)
    .then((s) => setStatus(s.valid ? s : 'unknown'), () => setStatus('unknown')), [worktreePath])

  // Against the lane's BASE branch, from their merge-base: lanes commit before they release a
  // worktree, and against HEAD that committed work read as "0 files". Without a base it is the
  // uncommitted diff, as before. A base git cannot find also gives the uncommitted diff, and the
  // panel says so (`baseMissing`).
  const reload = useCallback(async () => {
    // Each shows as soon as it is known: with a git that hangs, a diff that had failed already waited
    // for the status under "Loading diff…" (Review #6495 D2).
    void readStatus()
    const diff = await window.operator.worktreeDiff(worktreePath, baseBranch).catch((e): WorktreeDiff => ({ files: [], diff: '', error: e instanceof Error ? e.message : String(e) }))
    setReadError(diff.error ?? null)
    if (!diff.error) setData(diff)
  }, [worktreePath, baseBranch, readStatus])

  // Another worktree or base: what is on screen is not its diff.
  useEffect(() => { setData(null); setReadError(null); setStatus(null); reload() }, [reload])

  const hasChanges = typeof uncommitted === 'number' && uncommitted > 0
  const canMerge = !!sourceRoot && !!branch && !!baseBranch

  const handleCommit = async () => {
    setBusy('commit')
    setError(null)
    const message = commitMessage.trim() || `Operator session changes on ${branch || 'worktree'}`
    const result = await window.operator.worktreeCommit(worktreePath, message)
    setBusy(null)
    if (!result.ok) {
      setError(result.error || 'Commit failed')
      return
    }
    setCommitMessage('')
    reload()
  }

  // Main checks every refusal first, then stops the lane, commits what the worktree holds at that
  // moment (not what the diff showed when the panel opened) and merges (lib/lane-merge).
  const handleMerge = async () => {
    if (!canMerge || !sourceRoot || !branch || !baseBranch) return
    setBusy('merge')
    setError(null)
    const message = commitMessage.trim() || `Operator session changes on ${branch}`
    const r = await mergeLane(laneCalls, { worktreePath, sourceRoot, branch, terminalId, laneRunning }, baseBranch, message)
    setBusy(null)
    if (!r.ok) {
      setError(r.error)
      reload()
      return
    }
    // Merged, but main kept the worktree because something is still uncommitted there: say so and
    // leave the session open rather than closing it over a folder the user needs to look at.
    if (r.message) {
      setError(r.message)
      reload()
      return
    }
    onSessionEnded?.()
  }

  const handleDiscard = async () => {
    if (!sourceRoot || !branch) return
    setConfirmDiscard(false)
    setBusy('discard')
    setError(null)
    const r = await discardLane(laneCalls, { worktreePath, sourceRoot, branch, terminalId, laneRunning })
    setBusy(null)
    // Discarded, with something left that has to be read before the panel closes, as after a merge.
    if (!r.ok || r.message) {
      setError(r.ok ? r.message! : r.error)
      return
    }
    onSessionEnded?.()
  }

  return (
    <div style={{
      flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0,
      fontFamily: "var(--font-body)",
    }}>
      {/* Header */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 10,
        padding: '8px 14px', borderBottom: '1px solid var(--border)', flexShrink: 0,
      }}>
        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--fg)' }}>Review changes</span>
        {data?.branch && (
          <span style={{ fontSize: 10, color: 'var(--fg-muted)', }}>
            {data.branch}
          </span>
        )}
        <span style={{ fontSize: 10, color: 'var(--fg-muted)', }}>
          {data ? (data.noRepo ? '' : fileCountText(data)) : readError ? '' : 'loading…'}
        </span>
        <div style={{ flex: 1 }} />
        <button
          onClick={onClose}
          style={{
            background: 'none', border: 'none', color: 'var(--fg-muted)',
            cursor: 'pointer', fontSize: 14, padding: '0 6px', fontFamily: 'inherit',
          }}
          title="Back to terminal"
        >
          ×
        </button>
      </div>

      {data?.baseMissing && baseBranch && (
        <div data-base-missing style={{
          padding: '6px 14px', flexShrink: 0, fontSize: 11,
          color: 'var(--color-warning)', borderBottom: '1px solid var(--border)',
        }}>
          {`Base ${baseBranch} not found: showing uncommitted changes only`}
        </div>
      )}

      {!!data?.changedBack && <div data-changed-back style={mutedNote}>{changedBackText(data.changedBack)}</div>}
      {data?.newHidden && <div data-new-hidden style={mutedNote}>{newHiddenText(data.newHidden)} A commit adds them&nbsp;too.</div>}

      {readError && (
        <div data-read-error style={{
          padding: '6px 14px', flexShrink: 0, fontSize: 11, overflowWrap: 'anywhere',
          color: 'var(--color-error)', borderBottom: '1px solid var(--border)',
        }}>
          The changes could not be read: {readError}
        </div>
      )}

      {/* Body — the one diff renderer. After a failed read it shows the last diff, or nothing: an
          empty one would say "No changes". */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {data?.noRepo
          ? <div data-no-repo style={{ padding: 16, color: 'var(--fg-muted)', fontSize: 11 }}>This lane&rsquo;s folder is not in a git&nbsp;repository.</div>
          : data ? <DiffBody diff={data} />
          : !readError && <div style={{ padding: 16, color: 'var(--fg-muted)', fontSize: 11 }}>Loading diff…</div>}
      </div>

      {/* Action bar */}
      {(data || readError) && !data?.noRepo && (sourceRoot && branch) && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8,
          padding: '8px 14px', borderTop: '1px solid var(--border)',
          background: 'var(--bg-surface)', flexShrink: 0,
        }}>
          <input
            type="text"
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            placeholder={hasChanges ? `Commit message — defaults to "Operator session changes on ${branch}"` : uncommitted === null ? 'Reading what is not committed…' : uncommitted === 'unknown' ? 'Git did not say what is not committed' : 'Nothing to commit'}
            disabled={!hasChanges || !!busy}
            style={{
              flex: 1, minWidth: 0,
              padding: '5px 10px', fontSize: 11,
              fontFamily: "'SF Mono', 'Fira Code', Menlo, monospace",
              background: 'var(--bg-terminal)', color: 'var(--fg)',
              border: '1px solid var(--border)', borderRadius: 5,
              outline: 'none', boxSizing: 'border-box',
              opacity: hasChanges ? 1 : 0.5,
            }}
          />
          <button
            onClick={handleCommit}
            disabled={!hasChanges || !!busy}
            style={actionBtn('var(--fg)', false)}
            title="Stage all and commit"
          >
            {busy === 'commit' ? 'Committing…' : 'Commit'}
          </button>
          <button
            onClick={handleMerge}
            disabled={!canMerge || !!busy}
            style={actionBtn('var(--color-success)', true)}
            title={`Merge ${branch} into ${baseBranch || 'base branch'} and close session`}
          >
            {busy === 'merge' ? 'Merging…' : `Merge → ${baseBranch || 'base'}`}
          </button>
          <button
            // The lane may have written files since the panel opened, and other checkouts are looked for now.
            onClick={() => { setConfirmDiscard(true); void readStatus(true) }}
            disabled={!sourceRoot || !branch || !!busy || confirmDiscard}
            style={actionBtn('var(--color-error)', false)}
            title="Delete branch and close session"
          >
            {busy === 'discard' ? 'Discarding…' : 'Discard'}
          </button>
        </div>
      )}
      {confirmDiscard && branch && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', flexShrink: 0,
          padding: '8px 14px', borderTop: '1px solid var(--border)', fontSize: 11, color: 'var(--fg)',
        }}>
          <span style={{ flex: '1 1 240px' }}>{discardConfirmText(branch, laneRunning, status)}</span>
          <button onClick={handleDiscard} disabled={!!busy} style={actionBtn('var(--color-error)', false)}>
            Delete {branch}
          </button>
          <button onClick={() => setConfirmDiscard(false)} style={actionBtn('var(--fg)', false)}>Cancel</button>
        </div>
      )}
      {error && (
        <div style={{
          padding: '6px 14px', flexShrink: 0,
          background: 'var(--bg-surface)',
          color: 'var(--color-error)',
          fontSize: 11, borderTop: '1px solid var(--border)',
        }}>
          {error}
        </div>
      )}
    </div>
  )
}

const mutedNote: React.CSSProperties = {
  padding: '6px 14px', flexShrink: 0, fontSize: 11, color: 'var(--fg-muted)', borderBottom: '1px solid var(--border)',
}

function actionBtn(color: string, filled: boolean): React.CSSProperties {
  return {
    padding: '5px 12px',
    fontSize: 11, fontWeight: 500, fontFamily: 'inherit',
    background: filled ? color : 'transparent',
    color: filled ? 'var(--fg-on-accent)' : color,
    border: filled ? 'none' : `1px solid ${color}`,
    borderRadius: 5,
    cursor: 'pointer',
    flexShrink: 0,
  }
}
