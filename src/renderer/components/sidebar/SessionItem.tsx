import { useState, useRef, useEffect, useSyncExternalStore } from 'react'
import { onStrandedChange, strandedSubmission } from '../../lib/lane-keystrokes'
import { useHoverCard } from '../../lib/use-hover-card'
import { AgentSession } from '../../../shared/types'
import { StatusWave } from './StatusWave'
import { sessionWaveStatus } from '../../lib/session-status'
import { laneTextColor } from '../../lib/lane-color'
import { ROW_INSET_L } from './rail-metrics'
import { effortCode } from '../../lib/effort'
import { LaneMeta, LaneMetaSeam } from './LaneMeta'
import { laneMetaRows } from '../../lib/lane-meta'
import { isKeyboardFocus } from '../../lib/keyboard-focus'

interface SessionItemProps {
  session: AgentSession
  label: string
  active: boolean
  effortLevel?: string | null
  /** When the default label IS the role name (an orchestration lane, no custom name), render it
   *  in the role's colour + the tracked-uppercase "running / your turn" treatment. */
  labelIsRole?: boolean
  roleColor?: string
  /** Fan-out membership: this agent's position within a parallel launch. */
  fanInfo?: { index: number; total: number }
  /** What this lane is working on now (or last did) — shown on hover, same as the
   *  collapsed rail, so the info doesn't disappear when the sidebar is expanded. */
  currentTask?: string
  closable: boolean
  /** 1-based Cmd+N hint for the first nine local sessions. */
  shortcutIndex?: number | null
  onClick: () => void
  onRename: (newName: string) => void
  onClose: () => void
  /** Right-click on the status dot or the row → open the lane menu anchored under the dot. */
  onLaneMenu?: (anchor: { top: number; left: number }) => void
}

export function SessionItem({ session, label, active, effortLevel, labelIsRole, roleColor, fanInfo, currentTask, closable, shortcutIndex, onClick, onRename, onClose, onLaneMenu }: SessionItemProps) {
  const [editing, setEditing] = useState(false)
  const [editValue, setEditValue] = useState(label)
  const [confirmingClose, setConfirmingClose] = useState(false)
  // Keyboard focus anywhere in the row reveals the close control, as hover does: the row is a
  // tab stop, and a control only the mouse can find is not one the keyboard can reach.
  const [focusWithin, setFocusWithin] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const status = sessionWaveStatus(session)
  // A message of Operator's may be stuck in this lane's composer (lib/lane-keystrokes `markStranded`):
  // nothing else reaches the lane until the person sends or clears it, so the rail says so (review F4).
  const stranded = useSyncExternalStore(onStrandedChange, () => !!session.terminalId && !!strandedSubmission(session.terminalId))

  // Landing-style uppercase phase word shown on the right of each row (rendered
  // uppercase via CSS). Mirrors the `.sess-phase` label in ../Operator-landing.
  const PHASE_LABEL: Record<string, string> = {
    running: 'running', compacting: 'compacting', waiting: 'your turn', asking: 'asking you',
    approval: 'waiting for approval',
    idle: 'idle', ended: 'ended', error: 'error',
  }
  // A lane suspended while idle (lib/idle-suspend) draws as ended, the dimmed orb, and says which
  // kind of ended it is: it comes back when you open it.
  const suspended = status === 'ended' && !!session.suspended
  // A question or a prompt is read first; the unsent message after it.
  const unsent = stranded && status !== 'ended' && status !== 'asking' && status !== 'approval'
  const phaseLabel = suspended ? 'suspended' : unsent ? 'unsent message' : PHASE_LABEL[status] ?? status
  // The status logo animates ONLY for busy work now (running/compacting), so the phase WORD
  // carries the states the motionless logo can't: a QUIET "your turn" for waiting (its orb no
  // longer pulses), plus muted active-work words and red for error. Idle alone shows no word —
  // a resting orb needs no label. Keeping the words muted avoids the loud "YOUR TURN" of old.
  const isRunning = status === 'running'
  const needsYou = status === 'asking' || status === 'approval' || unsent
  const showPhase = status === 'running' || status === 'compacting' || status === 'waiting' || needsYou || status === 'error' || suspended
  // `asking you` and `waiting for approval` are the phase words that must be read to act, so they
  // are warning ink mixed into --fg (the plan meter's TONE_INK construction) and carry NO opacity.
  const phaseColor = status === 'error' ? 'var(--color-error, #f85149)'
    : needsYou ? 'color-mix(in srgb, var(--color-warning) 50%, var(--fg))'
    : 'var(--fg-muted)'

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  useEffect(() => () => {
    if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current)
  }, [])

  // Shared with SidebarRail (lib/use-hover-card): row-moves-under-cursor AND
  // cursor-leaves-the-window, plus the one-card-app-wide guarantee.
  const hover = useHoverCard(session.id)
  const { card, hovered } = hover
  // Whether the card has anything BESIDES the task line to show. Computed here (not inside
  // `LaneMeta`) because it also decides whether the card renders at all: a lane with no task and
  // no known model would otherwise open an empty box.
  const meta = laneMetaRows(session, effortLevel)
  const endHover = () => { hover.dismiss(); setConfirmingClose(false) }
  /** The close control takes the place of the phase word, effort and shortcut hint. */
  const revealClose = closable && (hovered || focusWithin)

  const commitRename = () => {
    const trimmed = editValue.trim()
    if (trimmed && trimmed !== label) {
      onRename(trimmed)
    } else {
      setEditValue(label)
    }
    setEditing(false)
  }

  const handleCloseClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (confirmingClose) {
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current)
      setConfirmingClose(false)
      onClose()
      return
    }
    setConfirmingClose(true)
    confirmTimerRef.current = setTimeout(() => setConfirmingClose(false), 2500)
  }

  return (
    <div
      ref={hover.ref as React.RefObject<HTMLDivElement>}
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick() } }}
      onDoubleClick={(e) => {
        e.stopPropagation()
        setEditValue(label)
        setEditing(true)
      }}
      // Right-click anywhere on the row opens the lane menu where the orb's does, so both routes
      // open one menu in one place (lifecycle audit B1, entry 2).
      onContextMenu={onLaneMenu && ((e) => {
        if (editing) return
        e.preventDefault()
        hover.dismiss()
        const orb = e.currentTarget.querySelector('[data-accent-orb]') ?? e.currentTarget
        const r = orb.getBoundingClientRect()
        onLaneMenu({ top: r.bottom + 6, left: r.left })
      })}
      onMouseEnter={hover.onMouseEnter}
      onMouseLeave={endHover}
      // Keyboard focus only (review R7): a click focuses the row too, and the ■ stayed after the
      // pointer left when the click did not move focus into the terminal.
      onFocus={(e) => setFocusWithin(isKeyboardFocus(e.target))}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusWithin(false) }}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        width: '100%',
        // Fixed height (not padding-driven) so every row is identical regardless of
        // its content — tool suffix, badges, shortcut hint all sit within the same box.
        // 36, not 32, and 8px of left inset: THE CONSTANT-X INVARIANT. This row's orb has to sit
        // at the same absolute x and the same size as the collapsed strip's, so expanding reveals
        // a label and moves nothing. See ProjectRail's MEMBER_BOX / MEMBER_INSET_L, which are the
        // same two numbers from the other side.
        height: 36,
        // The SELECTED (open) session must clearly dominate: a solid surface fill + a subtle
        // NEUTRAL inset ring (not an accent stripe — see the global no-left-marker rule), so it
        // reads as a distinct card, unmistakable next to a merely-RUNNING row (faint accent
        // wash). Running is a secondary tint; selected always wins.
        // LEFT = `ROW_INSET_L`, the one left edge the expanded strip starts everything on: this
        // row's orb, the project header's text and the `+` of "Start an agent". It is IMPORTED,
        // not retyped — it was a literal `8` here beside a comment naming the constant, which is
        // how two numbers that must agree stop agreeing. See `rail-metrics.ts` for why 12.
        padding: `0 8px 0 ${ROW_INSET_L}px`,
        // NO transparent left border. It was a leftover reservation from a marker stripe this app
        // no longer draws (selected is a surface + inset ring), and 2px of it pushed this row's
        // orb to x=28 while the collapsed strip's sat at 26 — a 2px slide on every ⌘B, which is
        // exactly what the constant-x invariant forbids. Measured by drive-rail-invariant.
        background: active
          ? 'var(--bg-surface)'
          : isRunning ? 'color-mix(in srgb, var(--accent) 6%, transparent)' : 'transparent',
        boxShadow: active ? 'inset 0 0 0 1px color-mix(in srgb, var(--fg) 16%, transparent)' : 'none',
        borderTop: 'none', borderRight: 'none', borderBottom: 'none',
        borderRadius: active ? 6 : 0,
        cursor: 'pointer',
        textAlign: 'left',
        // Mono, matching the landing's session panel rows.
        fontFamily: 'var(--font-mono)',
        color: 'var(--fg)',
        fontSize: 12,
        // Tight line-box so the text centres exactly in the fixed 32px row — an inherited
        // tall line-height leaves descent space below the glyph, reading as "sits high".
        lineHeight: 1,
        boxSizing: 'border-box',
        outline: 'none',
      }}
    >
      <span
        data-accent-orb={session.id}
        // The SAME hook the collapsed strip's orb carries, so a driver can assert the one across
        // both states: `dev/drive-rail-invariant.mjs` measures this element's painted centre at
        // 70 and at 264 and fails if it moved. Two selectors would have measured two elements.
        data-rail-orb={session.id}
        onContextMenu={onLaneMenu && ((e) => {
          // Right-click the orb for the lane menu (colour is in it); left-click falls through to
          // row select.
          e.preventDefault()
          e.stopPropagation()
          const r = e.currentTarget.getBoundingClientRect()
          onLaneMenu({ top: r.bottom + 6, left: r.left })
        })}
        // The disc's OWN box, 24px — not a 36px box with the disc centred in it, which is what
        // put the disc 6px further right than the row's left edge. The disc now starts where the
        // row does.
        style={{ width: 24, height: 24, display: 'grid', placeItems: 'center', flexShrink: 0 }}
      >
        {/* NO LETTER HERE. The orb carries its lane's initial in the COLLAPSED strip, where
            nothing else can say which lane it is; this row spells the name out 8px to its right,
            so a letter would be repeating it. The disc itself is unchanged — same size, same x —
            which is why the mark can differ between the states without anything moving. */}
        <StatusWave status={status} seed={session.id} size={24} accent={roleColor} />
      </span>
      {/* Left group: the session name with its lane badge sitting immediately after it, so the
          lane reads as part of the session — not a tag floating in the right cluster. */}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
      <span
        style={{
          // Size to the name so the lane badge hugs it; grow only while editing (wide input).
          flex: editing ? 1 : '0 1 auto',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          minWidth: 0,
          // The row's line-height is 1, and with `overflow: hidden` a box that tall cuts the
          // descenders of a lowercase name. This box is taller; the row still centres it.
          lineHeight: 1.4,
        }}
      >
        {editing ? (
          <input
            ref={inputRef}
            value={editValue}
            onChange={(e) => setEditValue(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename()
              if (e.key === 'Escape') { setEditValue(label); setEditing(false) }
              e.stopPropagation()
            }}
            onClick={(e) => e.stopPropagation()}
            style={{
              background: 'transparent',
              color: 'var(--fg)',
              border: '1px solid var(--border)',
              borderRadius: 3,
              fontSize: 12,
              fontFamily: 'inherit',
              padding: '0 4px',
              width: '100%',
              outline: 'none',
            }}
          />
        ) : (
          <>
            {/* A role-named session (orchestration lane) reads as the role: the role's colour +
                the tracked-uppercase treatment shared with the phase words. A plain session name
                reads full-strength when running, a touch dimmer when quiet. */}
            {labelIsRole ? (
              <span style={{
                // The lane name reads in its accent ONLY when this session is the
                // selected/focused row; otherwise it takes the same neutral ink as a
                // regular session title, so an unselected lane doesn't shout its colour
                // down the rail. "Which lane" still lives in the orb at rest (StatusWave
                // now carries a dimmed lane tint). Weight/tracking are unchanged.
                color: active
                  ? laneTextColor(roleColor)
                  : (isRunning ? 'var(--fg)' : 'color-mix(in srgb, var(--fg) 80%, transparent)'),
                textTransform: 'uppercase', letterSpacing: '0.1em', fontWeight: 600,
              }}>
                {label}
              </span>
            ) : (
              <span style={{ color: (isRunning || active) ? 'var(--fg)' : 'color-mix(in srgb, var(--fg) 80%, transparent)' }}>
                {label}
              </span>
            )}
          </>
        )}
      </span>
      </div>
      {/* Right group: status word + meta, right-aligned; yields to the close button on hover or focus. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
      {!editing && fanInfo && (
        <span
          title={`Agent ${fanInfo.index} of ${fanInfo.total} in a parallel fan-out`}
          style={{
            fontSize: 9,
            fontWeight: 600,
            color: 'var(--accent)',
            background: 'var(--overlay-subtle)',
            borderRadius: 8,
            padding: '1px 5px',
            flexShrink: 0,
            fontVariantNumeric: 'tabular-nums',
            letterSpacing: 0.2,
          }}
        >
          ⑂{fanInfo.index}/{fanInfo.total}
        </span>
      )}
      {!editing && session.activeSubagents > 0 && (
        <span
          title={`${session.activeSubagents} active subagent${session.activeSubagents > 1 ? 's' : ''}`}
          style={{
            fontSize: 10,
            color: 'var(--accent)',
            flexShrink: 0,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          ⤷{session.activeSubagents}
        </span>
      )}
      {/* Quiet phase word — only for active work / error (see showPhase above); waiting +
          idle rely on the animated logo. Hidden on hover or focus so the close affordance can
          take its place (same gate as effort/shortcut). */}
      {!editing && showPhase && !revealClose && (
        <span
          style={{
            flexShrink: 0,
            fontSize: 10,
            textTransform: 'uppercase',
            letterSpacing: '0.1em',
            color: phaseColor,
            // No alpha on `suspended`: it is `--fg-muted` already, and the token is the recede.
            opacity: status === 'error' ? 0.95 : needsYou || suspended ? undefined : 0.65,
          }}
        >
          {phaseLabel}
        </span>
      )}
      {/* Effort only when it DEVIATES from the default (high) — an "H" on every row was noise;
          a lone "L"/"M"/"XH" flags the exception worth noticing. Also in the composer + roster.
          `effortCode`, not `effortLevel[0]`: the ladder has both `medium` and `max` on it, so the
          first letter stopped identifying a level. */}
      {!editing && effortLevel && effortLevel !== 'high' && !revealClose && (
        <span
          title={`Effort: ${effortLevel}`}
          style={{
            fontSize: 9,
            fontWeight: 600,
            color: 'var(--fg-muted)',
            
            flexShrink: 0,
            textTransform: 'uppercase',
          }}
        >
          {effortCode(effortLevel)}
        </span>
      )}
      {!editing && shortcutIndex != null && !revealClose && (
        <span
          style={{
            fontSize: 9, color: 'var(--fg-muted)',
            flexShrink: 0,
            fontFamily: "'SF Mono', 'Fira Code', Menlo, monospace",
          }}
          title={`Switch with ⌘${shortcutIndex}`}
        >
          ⌘{shortcutIndex}
        </span>
      )}
      {/* CLOSE SESSION: ■, the glyph the Team card uses for the same verb, and its armed look
          ("stop?" in --fg on --overlay-medium). It was ×, which at this size cannot be told from
          the Team card's ✕, and that one deletes the lane. */}
      {!editing && closable && (revealClose || confirmingClose) && (
        <button
          onClick={handleCloseClick}
          // The row answers Enter and Space by opening the lane. Without this, pressing either on
          // the focused button opened the lane instead of closing it.
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation() }}
          onFocus={(e) => { e.currentTarget.style.boxShadow = 'inset 0 0 0 1px var(--accent)' }}
          onBlur={(e) => { e.currentTarget.style.boxShadow = 'none' }}
          title={confirmingClose ? 'Click again to close the session — the lane and its config stay' : 'Close session (⌘W)'}
          aria-label={confirmingClose ? `Confirm closing ${label}` : `Close ${label}`}
          data-close-session={confirmingClose ? 'confirm' : 'idle'}
          style={{
            flexShrink: 0, height: 20, padding: confirmingClose ? '0 6px' : 0,
            width: confirmingClose ? undefined : 20,
            display: 'grid', placeItems: 'center', border: 'none', borderRadius: 4,
            background: confirmingClose ? 'var(--overlay-medium)' : 'transparent',
            color: confirmingClose ? 'var(--fg)' : 'var(--fg-muted)',
            cursor: 'pointer', outline: 'none',
            fontFamily: 'var(--font-mono)', fontSize: confirmingClose ? 9 : 10,
            letterSpacing: confirmingClose ? '0.06em' : undefined,
            textTransform: confirmingClose ? 'uppercase' : undefined,
          }}
        >
          {confirmingClose ? 'stop?' : '■'}
        </button>
      )}
      </div>
      {/* Hover card — the lane's current/last task, and what it is running on. Suppressed while
          renaming (the input owns the row) and when there's nothing to say at all.
          THE TRIGGER IS THE ROW, not the orb alone. The user asked for the blob, and the blob is
          inside the row: hovering it opens this card, so the ask is met. Narrowing the trigger to
          the 24px disc would have BOUGHT nothing and COST the task line, which has been a
          row-wide hover since it shipped — and a 24px target on a 36px row is a worse one. The
          collapsed strip, where the orb IS the row, gets the same card from the same data. */}
      {card && !editing && (currentTask || meta.length > 0) && (
        <div style={{
          position: 'fixed', top: card.top, left: card.left, zIndex: 60, maxWidth: 260,
          padding: '7px 10px', borderRadius: 'var(--radius-sm)', background: 'var(--bg-surface)',
          boxShadow: '0 4px 16px rgba(0,0,0,0.35), inset 0 0 0 1px color-mix(in srgb, var(--fg) 12%, transparent)',
          pointerEvents: 'none', fontFamily: 'var(--font-mono)', lineHeight: 1.35,
        }}>
          {currentTask && (
            <div style={{
              fontSize: 11, color: 'var(--fg-muted)',
              display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden',
            }}>
              {currentTask}
            </div>
          )}
          {/* The seam only exists when it has something on both sides of it. */}
          {currentTask && meta.length > 0 && <LaneMetaSeam />}
          <LaneMeta session={session} effortLevel={effortLevel} />
        </div>
      )}
    </div>
  )
}
