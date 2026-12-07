// The macOS notification and the Dock badge for a lane that needs the user (renderer lib/needs-you
// decides which lanes and when; this only shows what it is handed).
//
// WINDOW FOCUS IS CHECKED HERE TOO. The renderer sends a notice only while it reads the window as
// unfocused, but its reading can lag a click by one tick, and a notification for a window the user
// is already looking at is the one thing this must never do.
//
// ELECTRON IS INJECTED so the tests never construct a real `Notification`: the first one shown by
// an app asks macOS for permission, and a test run must not put that prompt on screen.

export interface NeedsYouNotice { terminalId: string; title: string; body: string }

interface NotificationLike {
  on(event: 'click' | 'close', cb: () => void): unknown
  show(): void
}

interface WindowLike {
  isDestroyed(): boolean
  isFocused(): boolean
}

export interface NotifierDeps {
  isSupported: () => boolean
  create: (opts: { title: string; body: string }) => NotificationLike
  getWindow: () => WindowLike | null
  /** Show and focus the main window (index.ts `showWindow`). */
  showWindow: () => void
  /** Tell the renderer which lane was clicked. */
  opened: (terminalId: string) => void
  setBadge: (count: number) => void
}

/** Caps applied here as well as in the renderer, so nothing long reaches Notification Center
 *  whatever the renderer sends. */
const TITLE_MAX = 120
const BODY_MAX = 160
const clip = (s: unknown, max: number) => {
  const chars = [...String(s ?? '').split('\n')[0]]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('')
}

export function createNeedsYouNotifier(d: NotifierDeps) {
  // HELD UNTIL CLICKED OR CLOSED. A notification object that is garbage-collected loses its click
  // handler on macOS, so the click would do nothing. One per lane: a newer stall replaces the old.
  const live = new Map<string, NotificationLike>()
  let lastBadge = -1
  return {
    notify(n: NeedsYouNotice): boolean {
      if (!n || typeof n.terminalId !== 'string' || !n.terminalId) return false
      const win = d.getWindow()
      if (win && !win.isDestroyed() && win.isFocused()) return false
      if (!d.isSupported()) return false
      const note = d.create({ title: clip(n.title, TITLE_MAX), body: clip(n.body, BODY_MAX) })
      const id = n.terminalId
      note.on('click', () => {
        live.delete(id)
        d.showWindow()
        d.opened(id)
      })
      note.on('close', () => { if (live.get(id) === note) live.delete(id) })
      live.set(id, note)
      note.show()
      return true
    },
    /** Zero while the window has focus, whatever the renderer counted: the badge is for an app in
     *  the background, and the renderer cannot see focus inside the Preview's native view. */
    badge(count: number): void {
      const win = d.getWindow()
      const focused = !!win && !win.isDestroyed() && win.isFocused()
      const n = !focused && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
      if (n === lastBadge) return
      lastBadge = n
      d.setBadge(n)
    },
    /** For the tests: notifications still held. */
    held: () => live.size,
  }
}

export type NeedsYouNotifier = ReturnType<typeof createNeedsYouNotifier>
