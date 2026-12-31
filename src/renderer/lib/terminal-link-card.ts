// The hover card for a link in the lane terminal: which link it is for, when it opens, and every
// way it closes. The card's markup is components/terminal/TerminalLinkCard; this file owns WHEN.
//
// It opens and closes through the sidebar cards' store (lib/use-hover-card): one `openFor` field
// for the whole app, the same rest delay, the same close listeners. What it adds is the terminal's
// own ways of moving a link out from under a pointer that did not move.
//
// THE CARD CLOSES ON:
//   - mouse leave: a pointer move outside the link and the card (`pointerKeepsCard`, checked on
//     every `mousemove`), or the pointer leaving the window;
//   - scroll: the terminal's own scroll event (`term.onScroll`), a wheel turn, a DOM scroll;
//   - a terminal redraw that changes the link's lines or moves the viewport (`term.onWriteParsed`
//     against a snapshot of those lines). A redraw elsewhere on the screen leaves it open:
//     Claude Code repaints its status line several times a second while it works, and a card
//     that closed on each of those could not be read in a working lane;
//   - a resize of the terminal;
//   - a lane switch: the pane going inactive, or unmounting;
//   - Escape, and any other key.
//
// ESCAPE WITH A CARD OPEN CLOSES THE CARD AND GOES NO FURTHER. The terminal has focus while a
// card is up, and in Claude Code Escape interrupts the turn: the key that dismissed a card also
// stopped the agent (Review #4814). The listener below takes that Escape before xterm sees it.
// Every other key still reaches the terminal, and so does Escape when no card is open.
//
// NOTHING HERE WRITES TO A PTY. It reads xterm's buffer and the pointer position; the actions go
// to main's `openExternal` / `imageOpenSystem` or to the side panel.
import type { IBuffer, IDisposable } from '@xterm/xterm'
import { HOVER_REST_MS } from './hover-card-machine'
import { hoverCardStore, isPointerGone, setHoverRegion } from './use-hover-card'
import {
  bufferRangeOf, cellAtPoint, classifyLink, findLinkInWrappedRows, linkAction, linkRects, pointerKeepsCard,
  pointerOnLink, rangeSnapshot, readWrappedRows,
  type BufferRange, type CellLink, type LinkTarget, type Rect, type TerminalMetrics,
} from './terminal-links'

/** The link a card is for, and where it is on screen. */
export interface LinkCard {
  id: string
  terminalId: string
  /** The link as written: a URL or a path. */
  uri: string
  target: LinkTarget
  /** One box per visible row of the link, in viewport pixels. */
  rects: Rect[]
  /** The row of the link the pointer was on. The card hangs off it. */
  anchor: Rect
  pointerX: number
  range: BufferRange
  /** The link's lines and the viewport position when the pointer arrived (`rangeSnapshot`). */
  snapshot: string
}

let current: LinkCard | null = null
/** Where the card is drawn, reported by the component once it has laid out. */
let cardRect: Rect | null = null
let restTimer: ReturnType<typeof setTimeout> | null = null
/** A link whose card was closed by something other than the pointer leaving (a key, a scroll, a
 *  redraw). It does not get a card again until the pointer has left it: xterm reports the link
 *  under a resting pointer again after every repaint, and without this the card closed by Escape
 *  would come back by itself. */
let dismissed: { id: string; rects: Rect[] } | null = null
/** Set by the region check when it is the pointer that left, so the close is not a dismissal. */
let pointerLeft = false

const tracked = (): LinkCard | null => {
  if (!current) return null
  const s = hoverCardStore.getState()
  return s.openFor === current.id || s.pendingFor === current.id ? current : null
}

// The store closed the card (any path: a key, a blur, the pointer check). Record whether that
// was a dismissal.
hoverCardStore.subscribe(() => {
  if (!current || tracked()) return
  if (!pointerLeft) dismissed = { id: current.id, rects: current.rects }
  pointerLeft = false
  cardRect = null
  current = null
})

// A dismissal ends when the pointer really leaves the link.
if (typeof document !== 'undefined') {
  document.addEventListener('mousemove', (e) => {
    if (dismissed && !pointerOnLink(e.clientX, e.clientY, dismissed.rects)) dismissed = null
  }, true)
}

/** The card on screen, or null. Stable between store changes, for `useSyncExternalStore`. */
export function getOpenLinkCard(): LinkCard | null {
  return current && hoverCardStore.getState().openFor === current.id ? current : null
}

/** Escape while a card is on screen: close it and stop the key there. Returns whether it did. */
export function escapeClosesLinkCard(e: Pick<KeyboardEvent, 'key' | 'preventDefault' | 'stopImmediatePropagation'>): boolean {
  if (e.key !== 'Escape' || !getOpenLinkCard()) return false
  closeLinkCard()
  e.preventDefault()
  e.stopImmediatePropagation()
  return true
}

// On `window`, in the capture phase: the first listener a key event meets, before the document's
// and before xterm's on its textarea.
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', escapeClosesLinkCard, true)
}

export const subscribeLinkCard = hoverCardStore.subscribe

/** The component reports the card's box, so the pointer can rest on it. */
export function setLinkCardRect(rect: Rect | null): void {
  cardRect = rect
}

/** The pointer is on a link. `immediate` skips the rest delay and any dismissal: a click that
 *  found no file shows its "File not found" card at once. */
export function linkCardEnter(card: LinkCard, immediate = false): void {
  if (!immediate && (isPointerGone() || dismissed?.id === card.id)) return
  const s = hoverCardStore.getState()
  // xterm reports a link again after each repaint. The same link, already open or already
  // waiting out its delay, is not a new arrival.
  if (current?.id === card.id && (s.openFor === card.id || (s.pendingFor === card.id && !immediate))) return
  dismissed = null
  current = card
  cardRect = null
  setHoverRegion(card.id, (e) => {
    const keep = pointerKeepsCard(e.clientX, e.clientY, card.rects, cardRect)
    if (!keep) pointerLeft = true
    return keep
  })
  hoverCardStore.dispatch({ type: 'enter', id: card.id, now: Date.now() })
  if (restTimer) clearTimeout(restTimer)
  restTimer = null
  if (immediate) hoverCardStore.dispatch({ type: 'rest', id: card.id })
  // A stale timer is a no-op in the reducer: `rest` opens only the target still pending.
  else restTimer = setTimeout(() => hoverCardStore.dispatch({ type: 'rest', id: card.id }), HOVER_REST_MS)
}

/** Close the link card: `terminalId`'s, or whichever is open. */
export function closeLinkCard(terminalId?: string): void {
  const c = tracked()
  if (!c || (terminalId !== undefined && c.terminalId !== terminalId)) return
  hoverCardStore.dispatch({ type: 'leave', id: c.id })
}

/** Tests only: forget everything. */
export function resetLinkCardForTest(): void {
  hoverCardStore.dispatch({ type: 'close' })
  if (restTimer) clearTimeout(restTimer)
  restTimer = null
  current = null
  cardRect = null
  dismissed = null
  pointerLeft = false
}

// --- the terminal's side ----------------------------------------------------------------------

/** What this needs of an xterm Terminal. */
export interface LinkCardTerminal {
  buffer: { active: IBuffer }
  onScroll(listener: () => void): IDisposable
  onWriteParsed(listener: () => void): IDisposable
  onResize(listener: () => void): IDisposable
}

export interface LinkCardAttachment {
  /** xterm says the pointer is on a link. `range` is the link's buffer range when xterm gave
   *  one; without it the link is found from the text under the pointer. */
  hover(event: { clientX: number; clientY: number }, uri: string, range?: BufferRange, immediate?: boolean): void
  /** The link under the pointer, read from the buffer's text, or null. For the click path taken
   *  while the CLI has mouse tracking on, where xterm's own link click never fires. */
  linkAt(event: { clientX: number; clientY: number }): (CellLink & { range: BufferRange }) | null
  /** The pane was shown or hidden. A hidden pane's card closes. */
  setActive(active: boolean): void
  dispose(): void
}

/** Wire one terminal pane to the link card. `metrics` is null while the terminal has no size. */
export function attachLinkCard(term: LinkCardTerminal, terminalId: string, metrics: () => TerminalMetrics | null): LinkCardAttachment {
  const close = () => closeLinkCard(terminalId)
  const subs = [
    term.onScroll(close),
    term.onResize(close),
    term.onWriteParsed(() => {
      const c = tracked()
      if (c && c.terminalId === terminalId && rangeSnapshot(term.buffer.active, c.range) !== c.snapshot) close()
    }),
  ]

  const linkAt: LinkCardAttachment['linkAt'] = (event) => {
    const m = metrics()
    const cell = m && cellAtPoint(event.clientX, event.clientY, m)
    if (!m || !cell) return null
    const line = readWrappedRows(term.buffer.active, m.viewportY + cell.row)
    if (!line) return null
    const link = findLinkInWrappedRows(line.rows, m.viewportY + cell.row - line.top, cell.col)
    return link ? { ...link, range: bufferRangeOf(link, line.top) } : null
  }

  return {
    linkAt,
    hover(event, uri, given, immediate = false) {
      const target = classifyLink(uri)
      // Nothing to preview and nothing this app opens differently.
      if (target.kind === 'other') return
      const m = metrics()
      if (!m) return
      const cell = cellAtPoint(event.clientX, event.clientY, m)
      const range = given ?? linkAt(event)?.range
        ?? (cell ? { start: { x: cell.col + 1, y: m.viewportY + cell.row + 1 }, end: { x: cell.col + 1, y: m.viewportY + cell.row + 1 } } : null)
      if (!range) return
      const rects = linkRects(range, m)
      if (!rects.length) return
      const anchor = rects.find((r) => event.clientY >= r.top && event.clientY <= r.bottom) ?? rects[0]
      linkCardEnter({
        id: `link:${terminalId}:${range.start.x},${range.start.y}:${uri}`,
        terminalId, uri, target, rects, anchor,
        pointerX: event.clientX,
        range,
        snapshot: rangeSnapshot(term.buffer.active, range),
      }, immediate)
    },
    setActive(active) { if (!active) close() },
    dispose() {
      for (const s of subs) s.dispose()
      close()
    },
  }
}

// --- what a click does --------------------------------------------------------------------------

/** What the side panel is asked to show. `from: 'list'`: the click was in the panel's Artifacts
 *  list, so closing what it opened goes back to that list. */
export type PanelRequest = ({ kind: 'image'; path: string } | { kind: 'preview'; url: string }) & { from?: 'list' }

let panelHandler: ((r: PanelRequest) => void) | null = null

/** DashboardView registers how the side panel opens an image or a local URL. */
export function onPanelRequest(handler: (r: PanelRequest) => void): () => void {
  panelHandler = handler
  return () => { if (panelHandler === handler) panelHandler = null }
}

/** The parts of `window.operator` a link uses. */
export type LinkApi = Pick<Window['operator'], 'openExternal' | 'imageInfo' | 'imageOpenSystem'>

function openExternal(api: Partial<LinkApi> | undefined, uri: string): void {
  if (api?.openExternal) api.openExternal(uri)
  else window.open(uri, '_blank')
}

/** Activate a link. `system` is ⌘-click or the card's system action: the browser for a URL, the
 *  system viewer for an image. Resolves to `not-found` when an image link names no readable image
 *  file; the caller shows the card for it, and nothing is opened. */
export async function openLink(
  target: LinkTarget,
  system: boolean,
  api: Partial<LinkApi> | undefined = typeof window !== 'undefined' ? window.operator : undefined,
  from?: 'list',
): Promise<'opened' | 'not-found'> {
  const origin = from ? { from } : {}
  switch (linkAction(target, system)) {
    case 'external':
      openExternal(api, target.kind === 'other' ? target.uri : target.kind === 'image' ? target.path : target.url)
      return 'opened'
    case 'preview': {
      const url = (target as { url: string }).url
      if (panelHandler) panelHandler({ kind: 'preview', url, ...origin })
      else openExternal(api, url)
      return 'opened'
    }
    case 'system-image':
      return (await api?.imageOpenSystem?.((target as { path: string }).path).catch(() => false)) ? 'opened' : 'not-found'
    case 'panel-image': {
      const path = (target as { path: string }).path
      const info = await api?.imageInfo?.(path).catch(() => null)
      // A file over the preview cap still opens: the panel says so and offers the system viewer.
      if (!info || !info.ok || !panelHandler) return 'not-found'
      panelHandler({ kind: 'image', path, ...origin })
      return 'opened'
    }
  }
}
