// The Design view (the board of live frames of the project's app) is parked behind one setting,
// off by default (user decision, 2026-12-07). Off means no Design tab in the toolbar or the side
// panel and no palette entry; a layout stored on Design shows the Console instead. The boards
// themselves (`Project.design`) are kept untouched, so turning it back on finds them.

const KEY = 'operator.designView'

export function designViewEnabled(): boolean {
  try { return localStorage.getItem(KEY) === '1' } catch { return false }
}

export function setDesignViewEnabled(on: boolean): void {
  try { localStorage.setItem(KEY, on ? '1' : '0') } catch { /* quota */ }
}
