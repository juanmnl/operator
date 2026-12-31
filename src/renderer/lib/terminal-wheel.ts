import type { Terminal } from '@xterm/xterm'
import { TERMINAL_FONT_SIZE } from './terminal-options'

// THE WHEEL IN A LANE'S NORMAL BUFFER, turned into whole rows by Operator instead of by xterm.
//
// xterm keeps a pixel scroll position and counts the view as scrolled up only once that position has
// moved half a row. Until then it writes the position back to the bottom on every new line, so a gentle
// trackpad scroll in a printing lane never got anywhere
// (dev/results/terminal-scroll-bounces-to-bottom-2026-12-30.md). Here the pixels are added up outside
// xterm, where a new line cannot reset them, so a slow scroll leaves the bottom after one row's worth.
// Not sooner: leaving it stops the lane from following its output, and a 1 px touch must not do that.

export type WheelInput = Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'altKey' | 'timeStamp'> & {
  /** Not in the standard, and what xterm reads: 120 for a mouse wheel's notch, 3 per trackpad pixel. */
  wheelDeltaY?: number
}

/** A gesture is over after this many ms without an event. One gesture, momentum included, sends them a few
 *  frames apart. */
export const GESTURE_GAP_MS = 300

export interface WheelView {
  /** Height of one row, CSS px. */
  rowPx: number
  /** Rows on screen: what a page delta scrolls, less one. */
  rows: number
  /** The view is on the last row, where it follows the lane. */
  atBottom: boolean
  /** Factor while Option is held. */
  fast: number
}

/** The distance of one pixel-mode event, as xterm computes it (`scrollableElement.ts`, `_onMouseWheel`):
 *  50 px per 120 of `wheelDeltaY`, rounded up to a whole px. Kept, so scrolling is as fast as before. */
function pixels(e: WheelInput, factor: number): number {
  const px = (e.wheelDeltaY ? (-e.wheelDeltaY / 120) * 50 : e.deltaY * 1.25) * factor
  return px < 0 ? Math.floor(px) : Math.ceil(px)
}

/** One pane's wheel. Each call gives the rows to scroll for one event, negative for up. */
export function createWheelRows(): (e: WheelInput, view: WheelView) => number {
  /** Pixels scrolled that do not make a row yet. Of one gesture only: kept any longer, they could turn a
   *  later 1 px touch into a row, and the lane would no longer be followed. */
  let rest = 0
  let lastAt = -Infinity
  /** The wheel took the view up. Seeing it at the bottom after that means that typing, or returning to the
   *  lane, brought it back (or the wheel did, and then nothing is lost). */
  let up = false
  return (e, view) => {
    if (e.timeStamp - lastAt > GESTURE_GAP_MS || (up && view.atBottom)) rest = 0
    lastAt = e.timeStamp
    if (view.atBottom) up = false
    // Mostly sideways is not a scroll of the terminal.
    if (!e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return 0
    const factor = e.altKey ? view.fast : 1
    const px = e.deltaMode === 1 ? e.deltaY * factor * view.rowPx
      : e.deltaMode === 2 ? e.deltaY * factor * (view.rows - 1) * view.rowPx
        : pixels(e, factor)
    if (px < 0 !== rest < 0) rest = 0
    rest += px
    const rows = Math.trunc(rest / view.rowPx)
    rest -= rows * view.rowPx
    if (rows < 0) up = true
    return rows || 0 // never -0
  }
}

/** Scroll `term` for one wheel event. False when the event is not Operator's: in the alternate buffer the
 *  app on screen gets it. Nothing here reaches the pty. */
export function scrollByWheel(term: Terminal, e: WheelInput, wheelRows: ReturnType<typeof createWheelRows>): boolean {
  const b = term.buffer.active
  if (b.type !== 'normal') return false
  const cell = (term as unknown as { _core?: { _renderService?: { dimensions?: { css?: { cell?: { height: number } } } } } })._core?._renderService?.dimensions?.css?.cell
  const rows = wheelRows(e, {
    rowPx: cell?.height || TERMINAL_FONT_SIZE * 1.2,
    rows: term.rows,
    atBottom: b.viewportY === b.baseY,
    fast: term.options.fastScrollSensitivity ?? 5,
  })
  if (rows) term.scrollLines(rows)
  return true
}
