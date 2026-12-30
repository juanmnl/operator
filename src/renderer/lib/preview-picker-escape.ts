// ESCAPE CLOSES THE PREVIEW'S SERVER MENU, AND ONLY THAT. The scratch shell's sheet closes on Escape
// from a window listener in the capture phase, and a terminal or an attached Electron window takes the key
// for itself, so a listener added when the menu opens would come after theirs. This one is added when
// the module loads (as in lib/terminal-link-card) and stops the key there.

let closeOpenMenu: (() => void) | null = null

/** While the menu is open. Returns how to let go. */
export function holdEscape(close: () => void): () => void {
  closeOpenMenu = close
  return () => { if (closeOpenMenu === close) closeOpenMenu = null }
}

/** Something opened over the menu keeps its own Escape. */
const ABOVE = '[role="dialog"], [role="alertdialog"], [data-command-palette]'

export function escapeClosesPicker(e: Pick<KeyboardEvent, 'key' | 'target' | 'preventDefault' | 'stopImmediatePropagation'>): boolean {
  if (e.key !== 'Escape' || !closeOpenMenu) return false
  if (e.target instanceof Element && e.target.closest(ABOVE)) return false
  e.preventDefault()
  e.stopImmediatePropagation()
  closeOpenMenu()
  return true
}

if (typeof window !== 'undefined') window.addEventListener('keydown', escapeClosesPicker, true)
