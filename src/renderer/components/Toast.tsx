import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { bindLastWords, sourceLabel } from '../../shared/lane-names'
import { useReducedMotion } from '../lib/layout-motion'

export interface ToastMessage {
  id: string
  /** The project, and the lane of it, this toast is from (lib/toast-source). Shown first, above
   *  the text. Absent for a toast about the app as a whole. */
  source?: { project: string; role?: string }
  text: string
  kind?: 'info' | 'success' | 'error'
  /** Optional small detail line under the main text. */
  detail?: string
  /** Optional action button; while present the toast stays until acted on/dismissed. */
  action?: { label: string; run: () => void }
  /** Clicking the toast body runs this (then dismisses) — e.g. focus the session it's about. */
  onClick?: () => void
  /** The lane this toast is about, by its tab's key (lib/toast-source). A click on the card opens
   *  it, for as long as that lane is open: the key outlives a restart of the lane, and a card whose
   *  lane has closed offers nothing. `onClick`, when given, is used instead. */
  laneKey?: string
}

/**
 * One rendered card, standing for one or more byte-identical toasts. Four copies
 * of the same sentence is a rendering artefact, not four pieces of news, so they
 * collapse into a single card carrying a count.
 */
export interface ToastGroup {
  /** Stable card key — the OLDEST occurrence's id, so a repeat increments in place
   *  instead of re-entering at the bottom of the stack. */
  id: string
  /** Every occurrence this card stands for, oldest first. Dismissing clears them all. */
  ids: string[]
  /** The NEWEST occurrence that offers something to do (`canAct`): its button, click or lane are
   *  the ones the card offers. */
  message: ToastMessage
  count: number
  /** True when 2+ occurrences carried an action, so the card's button reaches only
   *  the newest of them — the label says "latest" rather than quietly dropping the rest. */
  actionIsLatestOnly: boolean
}

/**
 * What the user perceives as "the same toast": same kind, same headline, same
 * detail line. Deliberately NOT keyed on `action`/`onClick` — those are closures,
 * and the undelivered-dispatch burst that motivated this is precisely N identical
 * sentences whose Show buttons each target a different terminal. Grouping on the
 * closure identity would group nothing.
 */
function coalesceKey(m: ToastMessage): string {
  // Separator is the ESCAPE `\u0000`, never a raw NUL byte typed into the source:
  // one NUL in the file makes git classify Toast.tsx as binary, and every future
  // diff of this component turns into "Bin 6957 -> 15839 bytes". A NUL is still
  // the right separator at runtime — no toast text can contain one, so the fields
  // can't collide the way a space or a pipe would let them.
  // The source is part of the key: the same sentence from two projects is two pieces of news.
  return `${m.kind ?? 'info'}\u0000${m.source ? sourceLabel(m.source) : ''}\u0000${m.text}\u0000${m.detail ?? ''}`
}

/** Whether a toast offers anything to do: a button, its own click, or a lane to open. THE ONE
 *  PLACE that lists them, so a new way to act cannot be left out of the grouping again (a lane
 *  toast moved from `onClick` to `laneKey` and the group kept the oldest lane). */
export const canAct = (m: ToastMessage): boolean => !!(m.action || m.onClick || m.laneKey)

/** Collapse identical toasts, preserving first-seen order. Pure — unit tested. */
export function coalesceToasts(messages: ToastMessage[]): ToastGroup[] {
  const byKey = new Map<string, ToastGroup>()
  // How many occurrences of a key carried their own action — if 2+, the single
  // card's button reaches only one of them and has to say so.
  const actionCount = new Map<string, number>()

  for (const m of messages) {
    const key = coalesceKey(m)
    if (m.action) actionCount.set(key, (actionCount.get(key) ?? 0) + 1)

    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, { id: m.id, ids: [m.id], message: m, count: 1, actionIsLatestOnly: false })
      continue
    }
    existing.ids.push(m.id)
    existing.count += 1
    // Newest occurrence wins whenever it carries ANY way to act: a button, its own click, or a
    // lane to open (`laneKey`). The recovery you most likely want is for the thing that just
    // happened, so two identical toasts from two lanes open the newer lane. A later occurrence
    // with no way to act must not blank out an earlier one's.
    if (canAct(m)) existing.message = m
  }

  const groups = [...byKey.values()]
  for (const g of groups) {
    g.actionIsLatestOnly = (actionCount.get(coalesceKey(g.message)) ?? 0) > 1
  }
  return groups
}

interface ToastsProps {
  messages: ToastMessage[]
  /** Pixels between the window's bottom edge and the stack: the footer's height and whatever sits
   *  on it (the memory banner), so the stack never covers the footer's usage cells. */
  bottom?: number
  onDismiss: (id: string) => void
  /** Clears the listed ids in one state update. Optional: falls back to per-id dismiss.
   *  Takes ids rather than clearing wholesale so a toast that arrives during the
   *  clear-all fade is not silently eaten. */
  onDismissAll?: (ids: string[]) => void
  /** Whether the lane with this tab key is open now. A card about a lane that has closed is not
   *  clickable and does not say "Go to this lane". */
  laneOpen?: (laneKey: string) => boolean
  /** Open the lane with this tab key. */
  onOpenLane?: (laneKey: string) => void
}

// Per-kind hue, all semantic theme vars (defined across every theme). Used for
// the status dot and a whisper-faint background wash — never a solid fill or a
// left-border marker stripe.
const COLOR_BY_KIND: Record<NonNullable<ToastMessage['kind']>, string> = {
  info: 'var(--status-running)',
  success: 'var(--color-success)',
  error: 'var(--color-error)',
}

// Enter/leave animation duration; the local exit timer waits this out before the
// parent actually unmounts the toast, so leaving animates instead of popping.
const ANIM_MS = 180
const AUTO_DISMISS_MS = 3500

/** The stack's corner. BOTTOM RIGHT, as a trial (2026-12-24): it was top right, under the toolbar.
 *  `STACK_GAP` is the space kept between the stack and the footer below it, and `STACK_RIGHT` the
 *  space to the window's right edge. */
export const STACK_RIGHT = 16
export const STACK_GAP = 8
/** `bottom` when the caller gives none: the window frame's 8px and the 34px footer. */
export const STACK_BOTTOM_DEFAULT = 42

/** Cards rendered at once, after coalescing. A card is ~56-90px tall plus an 8px
 *  gap and the column ends above the footer, so four cards plus both stack rows still
 *  fit in a small window. Older cards fold into a counted marker. */
export const MAX_VISIBLE = 4
/** Below this the stack control is noise: with one card its ✕ is exactly as fast. */
export const DISMISS_ALL_THRESHOLD = 2

export function Toasts({ messages, onDismiss, onDismissAll, bottom = STACK_BOTTOM_DEFAULT, laneOpen, onOpenLane }: ToastsProps) {
  const reducedMotion = useReducedMotion()
  // The ids caught by a Dismiss all, held for the length of the exit animation.
  // A SET, not a boolean: a toast pushed during the 180ms fade is not in it, so it
  // neither animates out nor gets cleared — it just arrives, as it should.
  const [clearingIds, setClearingIds] = useState<ReadonlySet<string>>(() => new Set())

  // Keep the latest handlers without re-arming the clear timer below.
  const handlersRef = useRef({ onDismiss, onDismissAll })
  handlersRef.current = { onDismiss, onDismissAll }

  const clearRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(clearRef.current), [])
  const dismissAll = useCallback((ids: string[]) => {
    setClearingIds(new Set(ids))
    // Let every card play its exit before the parent unmounts them.
    clearRef.current = setTimeout(() => {
      const h = handlersRef.current
      if (h.onDismissAll) h.onDismissAll(ids)
      else ids.forEach((id) => h.onDismiss(id))
      setClearingIds(new Set())
    }, ANIM_MS)
  }, [])

  const groups = coalesceToasts(messages)
  // Keep the NEWEST cards: the hidden ones are the older news, and they sit above
  // the cards, which is where the marker goes.
  const visible = groups.slice(-MAX_VISIBLE)
  const hiddenCount = groups.length - visible.length

  return (
    // `data-toast-stack`: hidden while the Preview takes a screenshot (styles.css), because the
    // stack sits over the side panel's stage.
    <div data-toast-stack style={{
      // Bottom right, above the footer. The column is anchored by its bottom edge, so the newest
      // card is nearest the corner and the stack grows UPWARD: a new toast does not move the ones
      // already being read down the screen.
      position: 'fixed', bottom: bottom + STACK_GAP, right: STACK_RIGHT, zIndex: 'var(--z-toast)' as unknown as number,
      display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8,
      pointerEvents: 'none',
    }}>
      {hiddenCount > 0 && <StackRow>{`+${hiddenCount} earlier`}</StackRow>}

      {visible.map((g) => (
        <Toast
          key={g.id}
          message={g.message}
          count={g.count}
          actionIsLatestOnly={g.actionIsLatestOnly}
          exiting={g.ids.some((id) => clearingIds.has(id))}
          reducedMotion={reducedMotion}
          // Asked on every render, not when the toast was pushed: the lane may have closed since.
          onOpenLane={g.message.laneKey && onOpenLane && laneOpen?.(g.message.laneKey) ? () => onOpenLane(g.message.laneKey!) : undefined}
          onDismiss={() => g.ids.forEach(onDismiss)}
        />
      ))}

      {groups.length >= DISMISS_ALL_THRESHOLD && (
        <StackRow
          // Worded, never a bare glyph: the card's ✕ already means "dismiss this
          // one" and two verbs must not share a glyph.
          onClick={clearingIds.size ? undefined : () => dismissAll(messages.map((m) => m.id))}
          title="Clear every notice. The dispatch log keeps its own record."
        >
          Dismiss all
        </StackRow>
      )}
    </div>
  )
}

/**
 * The stack's own chrome — the overflow marker and the Dismiss all control. Same
 * surface and radius as a card but one step quieter, so it reads as the column's
 * frame rather than another notice.
 */
function StackRow({ children, onClick, title }: { children: ReactNode; onClick?: () => void; title?: string }) {
  const [hover, setHover] = useState(false)
  const interactive = !!onClick
  const style: CSSProperties = {
    pointerEvents: interactive ? 'auto' : 'none',
    padding: '4px 10px',
    background: interactive && hover ? 'var(--overlay-medium)' : 'var(--bg-surface)',
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius-sm)',
    boxShadow: '0 4px 14px rgba(0,0,0,0.22)',
    fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 700,
    textTransform: 'uppercase', letterSpacing: '0.06em',
    // The token IS the recede — never stack opacity on top of --fg-muted.
    color: interactive && hover ? 'var(--fg)' : 'var(--fg-muted)',
    cursor: interactive ? 'pointer' : 'default',
    outline: 'none',
    transition: `color ${ANIM_MS}ms ease, background ${ANIM_MS}ms ease`,
  }

  // The overflow marker is a statement, not a control — a disabled button would
  // put a dead tab stop in the stack.
  if (!interactive) return <div style={style} title={title}>{children}</div>

  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={style}
    >
      {children}
    </button>
  )
}

/** The text of a toast, and the count of its repeats after it.
 *
 *  The text wraps. Its last two words are kept together, so the last line never holds one word.
 *  The count chip is kept on the line of the last word for the same reason: on its own it is a
 *  single stray item on the last line. The last word and the chip sit in one box that does not
 *  wrap, and the space before that box is a non-breaking one. */
function ToastText({ text, count }: { text: string; count: number }) {
  if (count <= 1) return <span data-toast-text>{bindLastWords(text)}</span>
  const t = text.trimEnd()
  const cut = t.lastIndexOf(' ')
  const head = cut > 0 ? bindLastWords(t.slice(0, cut)) : ''
  const last = cut > 0 ? t.slice(cut + 1) : t
  return (
    <span data-toast-text>
      {head && `${head}\u00a0`}
      <span data-toast-tail style={{ whiteSpace: 'nowrap' }}>
        {last}
        <span
          data-toast-count
          title={`Happened ${count} times`}
          // Transparent chip with a hairline, no fill. An --overlay-subtle wash
          // reads fine on the dark palettes but drags the chip's backdrop toward
          // --fg-muted on the light ones (2.85:1 on Mr Pink light) — measured, so
          // the badge outlines instead of filling and the ink keeps the card's
          // own backdrop.
          // Inline, not a flex sibling: as a sibling it anchors to the right edge
          // and floats away from a headline that wraps. It belongs to the sentence.
          style={{
            display: 'inline-block', marginLeft: 6, verticalAlign: '1px',
            padding: '0 4px', whiteSpace: 'nowrap',
            background: 'transparent',
            border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)',
            fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 700,
            color: 'var(--fg-muted)', letterSpacing: '0.02em',
          }}
        >
          ×{count}
        </span>
      </span>
    </span>
  )
}

function Toast({ message, count, actionIsLatestOnly, exiting, reducedMotion, onDismiss, onOpenLane }: {
  message: ToastMessage
  count: number
  actionIsLatestOnly: boolean
  exiting: boolean
  /** The system's "reduce motion" setting: the card fades and does not slide. */
  reducedMotion: boolean
  onDismiss: () => void
  /** Open the lane this toast is about. Absent when it is about no lane, or the lane has closed. */
  onOpenLane?: () => void
}) {
  const [phase, setPhase] = useState<'enter' | 'in' | 'leaving'>('enter')
  const kind = message.kind || 'info'
  const hue = COLOR_BY_KIND[kind]

  // Keep the latest onDismiss without re-arming the timers below every parent
  // render (the parent hands us a fresh closure each time).
  const onDismissRef = useRef(onDismiss)
  onDismissRef.current = onDismiss
  const leavingRef = useRef(false)
  const exitRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  const beginExit = useCallback(() => {
    if (leavingRef.current) return
    leavingRef.current = true
    setPhase('leaving')
    exitRef.current = setTimeout(() => { exitRef.current = undefined; onDismissRef.current() }, ANIM_MS)
  }, [])
  // Unmounted before the exit ended: newer cards pushed this one out of the stack, or the whole stack
  // went. It is dismissed now, because it would come back later; the timer must not outlive the page.
  useEffect(() => () => {
    if (exitRef.current === undefined) return
    clearTimeout(exitRef.current)
    onDismissRef.current()
  }, [])

  useEffect(() => {
    const enter = requestAnimationFrame(() => setPhase('in'))
    // Actionable toasts stay until the user acts or dismisses. `count` is in the
    // deps so a repeat re-arms the dwell instead of inheriting the first one's.
    const auto = message.action ? undefined : setTimeout(beginExit, AUTO_DISMISS_MS)
    return () => { cancelAnimationFrame(enter); if (auto) clearTimeout(auto) }
  }, [message.action, count, beginExit])

  // Dismiss all: every card plays its exit together.
  useEffect(() => { if (exiting) beginExit() }, [exiting, beginExit])

  const leaving = phase === 'leaving'
  const shown = phase === 'in'
  // What a click on the card does: the caller's own click, else open the lane, else nothing.
  const click = message.onClick ?? onOpenLane

  return (
    <div
      data-toast
      data-toast-opens={click ? '' : undefined}
      onClick={() => { click?.(); beginExit() }}
      title={click ? (message.source?.role ? 'Go to this lane' : 'Go to session') : undefined}
      style={{
        pointerEvents: 'auto',
        display: 'flex', alignItems: 'flex-start', gap: 10,
        padding: '10px 12px 10px 13px',
        // Elevated surface with a whisper of the kind hue mixed in — reads as a
        // tinted panel, not a coloured fill. Border stays neutral (never a
        // colour-changing border on a rounded element → no WKWebView freeze).
        background: `color-mix(in srgb, ${hue} 7%, var(--bg-surface))`,
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-md)',
        boxShadow: '0 6px 20px rgba(0,0,0,0.28), 0 1px 2px rgba(0,0,0,0.22)',
        fontFamily: 'var(--font-body)',
        cursor: click ? 'pointer' : 'default',
        // Capped by the window as well, so a card is never wider than a narrow window.
        minWidth: `min(260px, calc(100vw - ${STACK_RIGHT * 2}px))`, maxWidth: `min(360px, calc(100vw - ${STACK_RIGHT * 2}px))`, boxSizing: 'border-box',
        // Enter rises from below, the edge the stack is anchored to; leave sinks back. With
        // "reduce motion" on there is no movement, only the fade. Never recede via a
        // group opacity that would compound across children — this is a single
        // element fade on the whole card, which is fine.
        transform: shown || reducedMotion ? 'translateY(0)' : `translateY(${leaving ? 8 : 12}px)`,
        opacity: shown ? 1 : 0,
        transition: reducedMotion
          ? `opacity ${ANIM_MS}ms ease`
          : `transform ${ANIM_MS}ms cubic-bezier(0.4, 0, 0.2, 1), opacity ${ANIM_MS}ms ease`,
      }}
    >
      {/* Status dot: solid kind hue with a soft transparent halo. */}
      <span style={{
        flexShrink: 0, marginTop: 5,
        width: 7, height: 7, borderRadius: '50%',
        background: hue,
        boxShadow: `0 0 0 3px color-mix(in srgb, ${hue} 20%, transparent)`,
      }} />

      <div style={{ flex: 1, minWidth: 0 }}>
        {message.source && (
          // Project first, role second, then what happened on the line below. One line: a long
          // project name is cut with an ellipsis instead of wrapping to a line with one word on it.
          <div data-toast-source title={sourceLabel(message.source)} style={{
            // --fg, not --fg-muted: on the tinted card the muted ink measured 3.5:1 in a light
            // theme, and this line is how the person tells which project the toast is from. The
            // smaller mono face sets it apart from the text below.
            fontSize: 11, lineHeight: 1.4, color: 'var(--fg)', marginBottom: 1,
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            fontFamily: 'var(--font-mono)',
          }}>
            {sourceLabel(message.source)}
          </div>
        )}
        <div style={{ fontSize: 13, lineHeight: 1.35, color: 'var(--fg)', fontWeight: 550 }}>
          <ToastText text={message.text} count={count} />
        </div>
        {message.detail && (
          <div style={{
            fontSize: 11, lineHeight: 1.4, color: 'var(--fg-muted)', marginTop: 3,
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            fontFamily: 'var(--font-mono)',
          }}>
            {message.detail}
          </div>
        )}
      </div>

      {message.action && (
        <button
          onClick={(e) => { e.stopPropagation(); message.action!.run(); beginExit() }}
          // When several occurrences each carried their own action (each undelivered
          // dispatch's Show targets a different lane), the button can only reach one.
          // Say which one rather than letting the count imply it covers them all.
          title={actionIsLatestOnly ? 'Applies to the most recent occurrence' : undefined}
          style={{
            flexShrink: 0, alignSelf: 'center', padding: '5px 11px',
            fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 700,
            textTransform: 'uppercase', letterSpacing: '0.06em',
            whiteSpace: 'nowrap',
            cursor: 'pointer', borderRadius: 'var(--radius-sm)', outline: 'none',
            // Surface button, not an accent fill (per UI rules).
            background: 'var(--btn-bg)', color: 'var(--fg)',
            border: '1px solid var(--border)',
          }}
          onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--overlay-medium)' }}
          onMouseLeave={(e) => { e.currentTarget.style.background = 'var(--btn-bg)' }}
        >
          {actionIsLatestOnly ? `${message.action.label} latest` : message.action.label}
        </button>
      )}

      {/* Explicit dismiss affordance. */}
      <button
        // Must not read as "Dismiss all" — that name belongs to the stack control,
        // and the same rule that stops two verbs sharing a glyph applies to the
        // accessible name a screen reader announces.
        aria-label={count > 1 ? `Dismiss these ${count}` : 'Dismiss'}
        onClick={(e) => { e.stopPropagation(); beginExit() }}
        style={{
          flexShrink: 0, alignSelf: 'flex-start', marginTop: -1, marginRight: -2,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: 18, height: 18, padding: 0,
          cursor: 'pointer', borderRadius: 'var(--radius-sm)', outline: 'none',
          background: 'transparent', border: 'none', color: 'var(--fg-muted)',
        }}
        onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--overlay-subtle)'; e.currentTarget.style.color = 'var(--fg)' }}
        onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'var(--fg-muted)' }}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
          <path d="M1.5 1.5 L8.5 8.5 M8.5 1.5 L1.5 8.5" />
        </svg>
      </button>
    </div>
  )
}
