// Find in a terminal pane (⌘F). The decisions the find bar makes, kept apart from React and xterm
// so they can be tested: which keys open it and step through matches, what the field does with a
// key, and what the count reads. TerminalPane holds the bar and the search addon.
//
// THE BAR NEVER WRITES TO THE PTY. Its field is a plain input outside xterm's element, so its keys
// do not reach xterm's textarea, and nothing here or in the bar calls `terminalWrite`. The chords
// it takes from the terminal (⌘F, and ⌘G / ⇧⌘G while open) are Cmd chords, which xterm turns into
// no bytes anyway; Ctrl+F and Ctrl+G stay the pty's (the CLI's own keys).

export interface FindKeyEvent {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
}

/** ⌘F, with no other modifier. Ctrl+F is not it: that is a terminal control code. */
export function isFindChord(e: FindKeyEvent): boolean {
  return e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f'
}

/** ⌘G is next and ⇧⌘G previous, as in every macOS find. Null for anything else. */
function stepChord(e: FindKeyEvent): 'next' | 'prev' | null {
  if (!e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== 'g') return null
  return e.shiftKey ? 'prev' : 'next'
}

/** What a keydown in the TERMINAL means to find, given whether the bar is open. Null: the key is
 *  the terminal's, as before. ⌘G with the bar closed stays the terminal's. */
export function paneFindKey(e: FindKeyEvent, open: boolean): 'open' | 'next' | 'prev' | null {
  if (isFindChord(e)) return 'open'
  return open ? stepChord(e) : null
}

/** What a keydown in the FIND FIELD does. Null: the field types it. Every non-null action is
 *  handled by the bar and stopped there, so none reaches the window's handlers or the terminal. */
export function findFieldKey(e: FindKeyEvent): 'next' | 'prev' | 'close' | 'select' | null {
  if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) return 'close'
  if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) return e.shiftKey ? 'prev' : 'next'
  // ⌘F again in the field selects what is in it, ready to be replaced.
  if (isFindChord(e)) return 'select'
  return stepChord(e)
}

export interface FindResults {
  /** The active match, from 0; -1 when there is none or the highlight limit was passed. */
  resultIndex: number
  /** Matches found; capped by the addon's highlight limit. */
  resultCount: number
}

/** The search addon's highlight limit (its own default). Past it the addon stops counting, and
 *  the count reads "1000+". Bounded so a common query in a long scrollback cannot create an
 *  unbounded number of decorations. */
export const FIND_HIGHLIGHT_LIMIT = 1000

/** The count beside the field: empty with no query, "No matches", "3 of 17", or "1000+". */
export function findCountLabel(query: string, r: FindResults | null): string {
  if (!query) return ''
  if (!r || r.resultCount === 0) return 'No matches'
  if (r.resultIndex < 0 || r.resultCount >= FIND_HIGHLIGHT_LIMIT) return `${FIND_HIGHLIGHT_LIMIT}+`
  return `${r.resultIndex + 1} of ${r.resultCount}`
}

/** xterm's decorations take `#RRGGBB` only, and the themes write some colours as `#RRGGBBAA`.
 *  The alpha is dropped; anything that is not hex is refused (undefined). */
export function decorationColor(c: string | undefined): string | undefined {
  if (!c) return undefined
  const m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(c.trim())
  if (m) return `#${m[1]}`
  const s = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(c.trim())
  return s ? `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}` : undefined
}

/** The search decorations for a theme. Every match is outlined in the theme's yellow; the active
 *  match is also outlined in the foreground, and the addon selects it, so it shows in the theme's
 *  selection colour. No match background: a filled cell would change the text's contrast, and the
 *  DOM renderer keeps the text as the CLI drew it. */
export function findDecorations(theme: { yellow?: string; foreground?: string }): {
  matchBorder?: string
  matchOverviewRuler: string
  activeMatchBorder?: string
  activeMatchColorOverviewRuler: string
} {
  const yellow = decorationColor(theme.yellow) ?? '#d7ba7d'
  const fg = decorationColor(theme.foreground) ?? yellow
  return { matchBorder: yellow, matchOverviewRuler: yellow, activeMatchBorder: fg, activeMatchColorOverviewRuler: fg }
}

// ── Opening the bar from outside the pane (the ⌘K palette) ──────────────────────────────────────

const openers = new Map<string, () => void>()

/** A pane registers how to open its bar; the returned function unregisters it. */
export function onFindRequest(terminalId: string, open: () => void): () => void {
  openers.set(terminalId, open)
  return () => { if (openers.get(terminalId) === open) openers.delete(terminalId) }
}

/** Open the find bar of `terminalId`'s pane. False when no pane is mounted for it. */
export function requestFind(terminalId: string): boolean {
  const open = openers.get(terminalId)
  if (!open) return false
  open()
  return true
}
