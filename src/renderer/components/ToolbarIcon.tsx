// TOOLBAR ICONS, on one grid. The Preview toolbar used to draw its controls as Unicode text
// (◀ ▶ ⟳ ↩ ↗ ▾ ▴ ●). Each of those falls back to whichever installed font has it, with that font's
// own metrics, so at one font size they rendered at visibly different optical sizes: the reload
// arrow was the smallest thing on the bar.
//
// THE GRID: a 16-unit viewBox, a 1.5-unit stroke with round caps and joins, `currentColor`, and
// every mark drawn inside 3–13 so they share one optical size. Rendered at 12px by default, which is
// a 1.125px stroke: the weight of the rail foot's glyphs (ProjectRail `FootItem`, 1.2 on 16 at 14px
// ≈ 1.05px).
//
// Two verbs never share a glyph: `back` is a chevron (address history), `root` is a return arrow
// (go to `/`), `reload` is a circular arrow, `camera` is the screenshot, `external` leaves the app
// (browser, system viewer) and `panel` opens in the side panel. `zoom-in` and `zoom-out` are a
// magnifier with a plus or a minus inside: a bare plus is "add" elsewhere in the app (the rail).
// `more` is three dots (the bar's overflow menu), `check` marks the chosen item of a menu group,
// and `window` is one window of an app; `panel` has a column, `window` a title bar. `rotate` is a
// device outline with a quarter turn beside it; `reload` is a circle with no device.

export type ToolbarIconName = 'back' | 'forward' | 'reload' | 'root' | 'external' | 'camera' | 'caret-down' | 'caret-up' | 'panel' | 'zoom-in' | 'zoom-out' | 'more' | 'check' | 'window' | 'rotate'

const PATHS: Record<ToolbarIconName, string[]> = {
  back: ['M10 3.5 5.5 8 10 12.5'],
  forward: ['M6 3.5 10.5 8 6 12.5'],
  // An open circle with its arrowhead at the top right.
  reload: ['M12.5 8A4.5 4.5 0 1 1 11.2 4.8', 'M12.8 2.8V5.3H10.3'],
  // Down from the top right, then left to the arrowhead: "back up to the root".
  root: ['M12.5 3.5V6.5A2.5 2.5 0 0 1 10 9H3.8', 'M6.3 6.5 3.8 9 6.3 11.5'],
  // A box with an arrow leaving its corner.
  external: ['M9 3H13V7', 'M13 3 7.5 8.5', 'M11.5 9.5V12A1 1 0 0 1 10.5 13H4A1 1 0 0 1 3 12V5.5A1 1 0 0 1 4 4.5H6.5'],
  // A camera body with a lens: take a screenshot of the page.
  camera: ['M3 6.5A1 1 0 0 1 4 5.5H5.5L6.5 4H9.5L10.5 5.5H12A1 1 0 0 1 13 6.5V11.5A1 1 0 0 1 12 12.5H4A1 1 0 0 1 3 11.5Z', 'M10 9A2 2 0 1 1 6 9A2 2 0 1 1 10 9'],
  // Disclosure carets, drawn smaller inside the same grid so the stroke stays the same weight.
  // A portrait device with a quarter-turn arrow over its corner: turn the page to its other side.
  rotate: ['M4 6.5H8.5A1 1 0 0 1 9.5 7.5V12A1 1 0 0 1 8.5 13H4A1 1 0 0 1 3 12V7.5A1 1 0 0 1 4 6.5Z', 'M7.5 3.5A4.5 4.5 0 0 1 12 8', 'M10.6 6.8 12 8.2 13.2 6.6'],
  'caret-down': ['M5 6.5 8 9.5 11 6.5'],
  'caret-up': ['M5 9.5 8 6.5 11 9.5'],
  // A window with a column down its right side: show it in the side panel. The session
  // toolbar's panel toggle is the same drawing.
  panel: ['M4 3.5H12A1 1 0 0 1 13 4.5V11.5A1 1 0 0 1 12 12.5H4A1 1 0 0 1 3 11.5V4.5A1 1 0 0 1 4 3.5Z', 'M9.5 3.5V12.5'],
  // A magnifier, its handle to the bottom right, with the sign inside the lens.
  'zoom-in': ['M10.5 7A3.5 3.5 0 1 1 3.5 7A3.5 3.5 0 1 1 10.5 7', 'M9.6 9.6 12.8 12.8', 'M5.4 7H8.6', 'M7 5.4V8.6'],
  'zoom-out': ['M10.5 7A3.5 3.5 0 1 1 3.5 7A3.5 3.5 0 1 1 10.5 7', 'M9.6 9.6 12.8 12.8', 'M5.4 7H8.6'],
  // Three dots in a row: the controls that did not fit on the bar. Each is a zero-length line, which
  // the round caps draw as a dot of the stroke's width.
  more: ['M4 8H4.01', 'M8 8H8.01', 'M12 8H12.01'],
  // The chosen item of a group in a menu.
  check: ['M3.5 8.5 6.5 11.5 12.5 4.5'],
  // A window with a title bar: one window of an Electron app.
  window: ['M4 3.5H12A1 1 0 0 1 13 4.5V11.5A1 1 0 0 1 12 12.5H4A1 1 0 0 1 3 11.5V4.5A1 1 0 0 1 4 3.5Z', 'M3 6.5H13'],
}

export const TOOLBAR_ICON_NAMES = Object.keys(PATHS) as ToolbarIconName[]

export function ToolbarIcon({ name, size = 12 }: { name: ToolbarIconName; size?: number }) {
  return (
    <svg
      data-toolbar-icon={name}
      aria-hidden
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ display: 'block', flexShrink: 0 }}
    >
      {PATHS[name].map((d) => <path key={d} d={d} />)}
    </svg>
  )
}

/** A status dot drawn as a box, not a `●` glyph: a glyph's size depends on the fallback font. A
 *  dynamic background on a round box is cheap; there is no border to re-rasterise. */
export function StatusDot({ color, size = 6 }: { color: string; size?: number }) {
  return <span aria-hidden data-status-dot style={{ width: size, height: size, borderRadius: '50%', background: color, flexShrink: 0, display: 'inline-block' }} />
}
