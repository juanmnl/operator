// The macOS notification and the Dock badge for a lane that needs the user (needs-you-watch.ts
// decides which lanes and when; this only shows what it is handed).
//
// WHETHER THE USER IS LOOKING IS CHECKED HERE TOO, with the function the watch uses: a notification
// for a window the user is already looking at is the one thing this must never do.
//
// ELECTRON IS INJECTED so the tests never construct a real `Notification`: the first one shown by
// an app asks macOS for permission, and a test run must not put that prompt on screen.

import { bindLastWords } from '../../../src/shared/lane-names'

/** `laneKey` is the renderer's tab key, not its terminal id: a lane resumed in place gets a new
 *  terminal id and keeps its key, so a click after a resume still opens it. */
export interface NeedsYouNotice { laneKey: string; title: string; body: string }

interface NotificationLike {
  on(event: 'click' | 'close', cb: () => void): unknown
  show(): void
  close(): void
}

export interface WindowLike {
  isDestroyed(): boolean
  isFocused(): boolean
  isVisible(): boolean
  isMinimized(): boolean
}

/** Is the user looking at Operator? The one answer the needs-you pass, the notification and the badge
 *  all use. Focus alone is not enough: a hidden or minimized window must never read as looked at. A
 *  closed window is null. `isFocused` is the whole window's, so focus inside the Preview counts. */
export const userIsLooking = (win: WindowLike | null): boolean =>
  !!win && !win.isDestroyed() && win.isFocused() && win.isVisible() && !win.isMinimized()

export interface NotifierDeps {
  isSupported: () => boolean
  create: (opts: { title: string; body: string }) => NotificationLike
  /** Is the user looking at the window? The same answer the watch decides by. */
  looking: () => boolean
  /** Show and focus the main window (index.ts `showWindow`). True when it had to create the window:
   *  its renderer is not listening yet. */
  showWindow: () => boolean | void
  /** Is a renderer up and subscribed? False from a crash or reload until it says it is ready. */
  rendererListening: () => boolean
  /** Tell the renderer which lane was clicked, by its key. */
  opened: (laneKey: string) => void
  setBadge: (count: number) => void
  now?: () => number
}

/** Caps applied here as well as in the renderer, so nothing long reaches Notification Center
 *  whatever the renderer sends. */
const TITLE_MAX = 120
const BODY_MAX = 160
/** Notifications held at once. macOS does not reliably emit `close`, so one never clicked or
 *  dismissed would otherwise stay in the map for the life of the app. The oldest goes first. */
export const LIVE_MAX = 20
/** A click held for a renderer that is starting is dropped after this: opening a lane a minute after
 *  the click is not what was asked. */
export const OPEN_MAX_AGE_MS = 60_000
/** Notification text as plain visible characters (review L8). The question is agent-written, and it
 *  reaches Notification Center and, with previews on, the lock screen. Only the first line is kept.
 *  Bidi overrides and isolates (which can reorder what is shown) and zero-width characters are
 *  removed; other control characters become spaces; runs of whitespace become one space. */
export function plainText(s: unknown): string {
  return String(s ?? '')
    .split(/[\r\n\u2028\u2029]/)[0]
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\u061c\ufeff]/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
const clip = (s: unknown, max: number) => {
  const chars = [...plainText(s)]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('')
}

export function createNeedsYouNotifier(d: NotifierDeps) {
  // HELD UNTIL CLICKED OR CLOSED. A notification object that is garbage-collected loses its click
  // handler on macOS, so the click would do nothing. One per lane: a newer stall CLOSES the old one
  // (an entry left in Notification Center with nothing holding it has a dead click), and past
  // LIVE_MAX the oldest is closed too.
  const live = new Map<string, NotificationLike>()
  const drop = (id: string) => {
    const old = live.get(id)
    if (!old) return
    live.delete(id)
    try { old.close() } catch { /* already gone */ }
  }
  let lastBadge = -1
  const now = d.now ?? Date.now
  // A click whose window had to be created, or whose renderer is reloading: sent when the renderer
  // says it is ready (`rendererReady`). A broadcast before then reaches no listener. The newest wins.
  let pendingOpen: { id: string; at: number } | null = null
  /** Show the app on a lane, by its key: what a notification's click does, and what a row of the
   *  menu bar menu does (tray.ts). Held for the renderer when it is not listening yet. */
  const open = (laneKey: string): void => {
    if (typeof laneKey !== 'string' || !laneKey) return
    const created = d.showWindow() === true
    if (created || !d.rendererListening()) pendingOpen = { id: laneKey, at: now() }
    else d.opened(laneKey)
  }
  return {
    open,
    notify(n: NeedsYouNotice): boolean {
      if (!n || typeof n.laneKey !== 'string' || !n.laneKey) return false
      if (d.looking()) return false
      if (!d.isSupported()) return false
      // The body can wrap in Notification Center: its last two words are kept together, so the
      // last line never holds one word.
      const note = d.create({ title: clip(n.title, TITLE_MAX), body: bindLastWords(clip(n.body, BODY_MAX)) })
      const id = n.laneKey
      note.on('click', () => {
        live.delete(id)
        open(id)
      })
      note.on('close', () => { if (live.get(id) === note) live.delete(id) })
      drop(id)
      live.set(id, note)
      while (live.size > LIVE_MAX) drop(live.keys().next().value as string)
      note.show()
      return true
    },
    /** Zero while the user is looking, whatever was counted: the badge is for an app in the
     *  background. */
    badge(count: number): void {
      const n = !d.looking() && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
      if (n === lastBadge) return
      lastBadge = n
      d.setBadge(n)
    },
    /** The renderer has subscribed (main's `rendererReady`): send a click held for it. */
    rendererReady(): void {
      const p = pendingOpen
      pendingOpen = null
      if (p && now() - p.at <= OPEN_MAX_AGE_MS) d.opened(p.id)
    },
    /** For the tests: notifications still held. */
    held: () => live.size,
  }
}

export type NeedsYouNotifier = ReturnType<typeof createNeedsYouNotifier>
