import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import {
  HOVER_REST_MS, emptyHoverCard, hoverCardReducer, isOpen,
  type HoverCardEvent, type HoverCardState,
} from './hover-card-machine'

// ONE CONTROLLER for the sidebar's fixed-position hover cards, shared by SessionItem, the rail's
// project headers and the rail's lane orbs. They are the same widget.
//
// THE REWRITE, and why the previous shape could not be patched. This file used to give every row
// its own `useState` pair plus a module-level "owner" slot that a new card evicted by calling a
// closure back into whoever held it. A screenshot with SEVEN cards open at once
// (`rail-hover-cards-stuck-2026-08-24.png`) is what that guarantee was actually worth: the slot
// only ever reached the holder through that one closure, so any path that left a row's state
// `true` without going through it — a remount under the cursor, a re-render that recreated the
// row, a module re-evaluation — stranded a card nothing afterwards could close.
//
// Now the state lives OUTSIDE the rows, in one store, with a single `openFor` field. At most one
// card is not a lock that can be defeated; it is the shape of the data. A row renders a card iff
// it is that id, so a stranded card has nowhere to exist.
//
// The card's own styling is untouched — this file owns WHEN, never HOW.

// --- the store ------------------------------------------------------------------------------

let state: HoverCardState = emptyHoverCard()
const listeners = new Set<() => void>()

function dispatch(event: HoverCardEvent): void {
  const next = hoverCardReducer(state, event)
  if (next === state) return
  state = next
  for (const l of listeners) l()
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => { listeners.delete(l) }
}

/** Close everything. Exported so a surface that knows it is about to move the world — a menu
 *  opening, a drag starting — can say so without reaching for a row. */
export function closeHoverCards(): void {
  dispatch({ type: 'close' })
}

/** The store itself, for a card that is not a sidebar row: the terminal's link card
 *  (lib/terminal-link-card) opens and closes through the same `openFor` field, so a link card and
 *  a rail card cannot be open together either. */
export const hoverCardStore = {
  dispatch,
  subscribe,
  getState: (): HoverCardState => state,
}

// --- is the pointer still there? --------------------------------------------------------------
//
// THE CAUSE OF THE STUCK CARDS THAT WERE LEFT (2026-12-22). Everything above closes a card when
// an EVENT says the pointer left: the row's `mouseleave`, or one of the listeners below. Nothing
// ever asked where the pointer IS. So a card stayed for as long as no such event arrived, and
// three ordinary things deliver none of them:
//
//   - a `mouseleave` the row never gets (its element was replaced under the pointer, a drag
//     started, a native menu took the mouse);
//   - a wheel turn over something that scrolls without a DOM `scroll` event. xterm 6 draws its
//     own scrollbar and moves its rows itself, so scrolling the terminal fires none;
//   - content redrawn under a pointer that did not move (the terminal again).
//
// The fix is a check instead of one more event: the card being tracked registers the region that
// keeps it, and every real `mousemove` tests the pointer against it. A pointer anywhere else
// closes the card, whichever leave event was or was not delivered. `wheel` joins the close
// listeners for the second case; the third is the terminal's own (lib/terminal-link-card).

/** Does this pointer position keep the card? */
export type HoverRegion = (e: MouseEvent) => boolean
let region: { id: string; keeps: HoverRegion } | null = null

/** Register what keeps `id`'s card. One slot: only one target is ever tracked. */
export function setHoverRegion(id: string, keeps: HoverRegion): void {
  region = { id, keeps }
}

/** True from the moment the pointer left the window (or the window lost focus) until it next
 *  moves inside it. A hover reported in between is stale: xterm re-reports a link from its last
 *  mouse event after a redraw, wherever the pointer has gone since. */
let pointerGone = false
export const isPointerGone = (): boolean => pointerGone

/** Every real pointer move: the pointer is here, and it either keeps the tracked card or not. */
export function verifyPointer(e: MouseEvent): void {
  pointerGone = false
  const id = state.openFor ?? state.pendingFor
  if (!id || !region || region.id !== id) return
  if (!region.keeps(e)) dispatch({ type: 'leave', id })
}

// --- the global close listeners, installed once ----------------------------------------------
//
// EVERY WAY A POINTER STOPS BEING OVER A ROW. The old hook covered three of these; the rest are
// why cards survived ⌘Tab, a scroll that slid the row out from under a stationary cursor, and the
// rail re-rendering mid-hover. They are installed once at module scope rather than per hovered
// row, because "close everything" is not a per-row concern and per-row listeners were themselves
// a way for a stranded card to end up with none.
/** The minimum of a `window`/`document` this needs, so a test can hand it recorders instead of
 *  the real DOM. */
export interface HoverCloseTargets {
  win: Pick<Window, 'addEventListener'>
  doc: Pick<Document, 'addEventListener'> & { documentElement: Pick<HTMLElement, 'addEventListener'> }
}

/** Install every "the pointer is no longer over a row" listener. EXPORTED so the wiring itself is
 *  testable rather than only the reducer it feeds: the stuck-card screenshots were never a reducer
 *  bug, they were a path that reached no listener, and a test that can only see `hoverCardReducer`
 *  cannot tell that a path is missing. `close` is a parameter for the same reason. */
export function installHoverCloseListeners(
  { win, doc }: HoverCloseTargets,
  close: () => void = closeHoverCards,
  move: (e: MouseEvent) => void = verifyPointer,
): void {
  // The pointer is no longer over the window: close, and distrust hovers until it moves again.
  const gone = () => { pointerGone = true; close() }
  win.addEventListener('blur', gone)
  win.addEventListener('resize', close)
  doc.addEventListener('visibilitychange', gone)
  // `mouseout` with a null relatedTarget is the reliable "pointer left the document" signal;
  // `mouseleave` on documentElement covers the browsers that prefer it.
  doc.addEventListener('mouseout', (e) => { if (!(e as MouseEvent).relatedTarget) gone() })
  doc.documentElement.addEventListener('mouseleave', gone)
  // Capture: the sidebar scroller's own scroll does not bubble, and a scroll is precisely the
  // event that moves a row out from under a cursor that never moved.
  doc.addEventListener('scroll', close, true)
  // A wheel turn, whether or not a DOM `scroll` follows it. The terminal scrolls itself and
  // cancels the wheel event, so no `scroll` ever reaches the listener above from there.
  doc.addEventListener('wheel', close, true)
  // Where the pointer is, against the region that keeps the tracked card (see `verifyPointer`).
  doc.addEventListener('mousemove', (e) => move(e as MouseEvent), true)
  // Any keydown. Someone who has started typing is not reading a hover card, and this also
  // catches ⌘Tab-adjacent chords that never produce a blur.
  doc.addEventListener('keydown', close, true)
}

if (typeof window !== 'undefined') {
  installHoverCloseListeners({ win: window, doc: document })
}

export interface HoverCard {
  /** Viewport coordinates for the fixed-position card, or null when this row's card is closed. */
  card: { top: number; left: number } | null
  hovered: boolean
  onMouseEnter: (e: ReactMouseEvent) => void
  onMouseLeave: () => void
  /** Attach to the row so the card can follow it while open. */
  ref: React.RefObject<HTMLElement | null>
  /** Dismiss from outside (a context menu opening over the row, a drag starting). */
  dismiss: () => void
}

export function useHoverCard(id: string, offset = 8): HoverCard {
  const open = useSyncExternalStore(subscribe, () => isOpen(state, id), () => false)
  const ref = useRef<HTMLElement | null>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const timerRef = useRef<number | null>(null)

  const dismiss = useCallback(() => { dispatch({ type: 'leave', id }) }, [id])

  const onMouseEnter = useCallback((e: ReactMouseEvent) => {
    // The element the pointer entered keeps the card. A move over anything outside it closes the
    // card even when that element's `mouseleave` never comes (see `verifyPointer`).
    const el = e.currentTarget as Element | null
    if (el) setHoverRegion(id, (ev) => el.isConnected && ev.target instanceof Node && el.contains(ev.target))
    dispatch({ type: 'enter', id, now: Date.now() })
    if (timerRef.current) window.clearTimeout(timerRef.current)
    // The rest delay: flicking down a column of orbs to find one should show no cards at all.
    // The timer is not cancelled on leave — a stale `rest` for a target that is no longer
    // pending is a no-op in the reducer, which is cheaper than tracking cancellations.
    timerRef.current = window.setTimeout(() => dispatch({ type: 'rest', id }), HOVER_REST_MS)
  }, [id])

  // Position is measured when the card OPENS and re-measured while it stays open, so a row that
  // moves under a resting cursor takes its card with it rather than leaving it behind.
  useEffect(() => {
    if (!open) { setPos(null); return }
    const measure = () => {
      const el = ref.current
      if (!el) { dispatch({ type: 'close' }); return }
      const r = el.getBoundingClientRect()
      setPos((prev) => (prev && prev.top === r.top && prev.left === r.right + offset
        ? prev
        : { top: r.top, left: r.right + offset }))
    }
    measure()
    // Re-measure on the animation frame rather than on every render: the rail re-renders on
    // every transcript tick, and this must not turn that into a layout read per row.
    const raf = window.setInterval(measure, 200)
    return () => window.clearInterval(raf)
  }, [open, offset])

  // A row that unmounts while holding the card must not leave it open — the exact stranding this
  // rewrite exists for, and the one the old owner-slot could not reach.
  useEffect(() => () => {
    if (timerRef.current) window.clearTimeout(timerRef.current)
    if (isOpen(state, id)) dispatch({ type: 'close' })
  }, [id])

  return { card: open ? pos : null, hovered: open, onMouseEnter, onMouseLeave: dismiss, ref, dismiss }
}
