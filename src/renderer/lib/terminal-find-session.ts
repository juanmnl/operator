import type { Terminal, ITheme } from '@xterm/xterm'
import { SearchAddon } from '@xterm/addon-search'
import { FIND_HIGHLIGHT_LIMIT, findDecorations, type FindResults } from './terminal-find'

/** One open find bar's hold on a terminal: the search addon, loaded when the bar opens and
 *  disposed when it closes.
 *
 *  LOADED ONLY WHILE THE BAR IS OPEN. A past renderer leak came from decorations, and the addon's
 *  highlights are decorations (up to `FIND_HIGHLIGHT_LIMIT` per query). With the bar closed no
 *  addon is loaded and no decoration of its exists. `close` clears its decorations and disposes
 *  it; TerminalPane also closes it on unmount, before `term.dispose()`.
 *
 *  It reads the terminal's buffer only. Nothing here writes to the terminal or to the pty. */
export interface FindSession {
  /** Search for `query` from the current match, forward or back. Empty clears the highlights. */
  find(query: string, dir: 'next' | 'prev', caseSensitive: boolean): void
  /** Re-run the current query from where the active match starts (the query or case changed). */
  refresh(query: string, caseSensitive: boolean): void
  close(): void
}

export function openFindSession(term: Terminal, theme: Pick<ITheme, 'yellow' | 'foreground'>, onResults: (r: FindResults) => void): FindSession {
  const addon = new SearchAddon({ highlightLimit: FIND_HIGHLIGHT_LIMIT })
  term.loadAddon(addon)
  const sub = addon.onDidChangeResults((r) => onResults({ resultIndex: r.resultIndex, resultCount: r.resultCount }))
  const decorations = findDecorations(theme)
  let closed = false
  const run = (query: string, dir: 'next' | 'prev', caseSensitive: boolean, incremental: boolean) => {
    if (closed) return
    if (!query) {
      addon.clearDecorations()
      onResults({ resultIndex: -1, resultCount: 0 })
      return
    }
    const opts = { caseSensitive, decorations, incremental }
    const found = dir === 'next' ? addon.findNext(query, opts) : addon.findPrevious(query, opts)
    if (!found) onResults({ resultIndex: -1, resultCount: 0 })
  }
  return {
    find: (query, dir, caseSensitive) => run(query, dir, caseSensitive, false),
    // `incremental` keeps the active match where it is while it still matches, so typing one more
    // letter does not jump to the next match.
    refresh: (query, caseSensitive) => run(query, 'next', caseSensitive, true),
    close() {
      if (closed) return
      closed = true
      try { addon.clearDecorations() } catch { /* terminal already disposed */ }
      sub.dispose()
      try { addon.dispose() } catch { /* terminal already disposed */ }
    },
  }
}
