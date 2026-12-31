// The Preview's toolbar: which layout it takes at a measured width, and the labels that change
// with it. Pure, so the thresholds are tested without mounting AppPreviewPanel.

/** `one`: address and tools share a row. `two`: tools get their own row. `narrow`: the tools row
 *  may wrap to a third line, and the origin chip drops `localhost`. */
export type ToolbarTier = 'one' | 'two' | 'narrow'

/** The one-row bar measures about 840px with a 160px path field. */
export const ONE_ROW_MIN_W = 880
/** The tools row alone measures about 460px. */
export const TWO_ROW_MIN_W = 520

/** Chosen from the preview root's measured width, not from which slot it is in: a narrow main
 *  view (sidebar open, wide side panel) gets the same bar as the panel. */
export function toolbarTier(width: number): ToolbarTier {
  if (width >= ONE_ROW_MIN_W) return 'one'
  if (width >= TWO_ROW_MIN_W) return 'two'
  return 'narrow'
}

/** What the origin chip says. An external target shows its host. Narrow drops `localhost` but
 *  never the port, because the port is what identifies the server. */
export function originChipLabel(url: string | null | undefined, port: number | null | undefined, tier: ToolbarTier): string {
  if (url) {
    try {
      const u = new URL(url)
      // https on this machine is the unusual case, and without the scheme the chip reads the same
      // as the http address on that port. Another host's scheme is left out, as before.
      const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
      return local && u.protocol === 'https:' ? `https://${u.host}` : u.host
    } catch { return url }
  }
  if (port == null) return 'no server'
  return tier === 'narrow' ? `:${port}` : `localhost:${port}`
}

/** An address as the Preview prints it in a sentence: `http://` is implied and left out,
 *  `https://` is shown. */
export function addressText(url: string): string {
  return url.replace(/^http:\/\//, '')
}

/** `768 · 62%` when a device preset is wider than the stage and is scaled down to fit it; null
 *  otherwise (Fit, a preset that fits, or a stage not measured yet). */
export function scaleReadout(preset: 'fit' | number, stageW: number): string | null {
  if (preset === 'fit' || stageW <= 0 || preset <= stageW) return null
  return `${preset} · ${Math.round((stageW / preset) * 100)}%`
}

/** Off-state ink for the Preview's text controls (presets, pointer mode, overlays, the grid
 *  settings band). `--fg-muted` at 9.5–10px is below the 4.5:1 control-label floor on the light
 *  palettes. */
export const CONTROL_OFF_INK = 'color-mix(in srgb, var(--fg) 72%, transparent)'

/** Exactly one pointer mode. Interact: clicks reach the app. Annotate: pin/box notes. Inspect:
 *  click an element to compose a note about it (the native view). */
export type PointerMode = 'interact' | 'annotate' | 'inspect'

/** The mode the two flags spell. If both are briefly true (⌘E turned Annotate on while Inspect
 *  was up, before the component turns Inspect off), Annotate is the one that stays. */
export function pointerMode(annotate: boolean, inspecting: boolean): PointerMode {
  if (annotate) return 'annotate'
  return inspecting ? 'inspect' : 'interact'
}

// ── WHAT FITS ON THE BAR ────────────────────────────────────────────────────────────────────────────
//
// The bar is one row when everything fits beside everything else, and two rows otherwise: the address
// row, then the tools row. Never three. On each row the controls have a fixed PRIORITY; a control is
// drawn only if it and every control before it fit, with the path field at PATH_MIN_W. An address
// control that is not drawn is in the More menu, so each is in exactly one place and the same
// control is always the next to go.
//
// DECIDED FROM THE BAR'S MEASURED WIDTH AND THE WIDTHS BELOW, never from the drawn controls' own
// sizes: a rule that read the result of the last layout could move a control out, find room, and
// move it back. The widths are what the controls measure with the app's fonts, rounded up; the path
// field takes whatever is left, so a control a few pixels narrower than its figure costs nothing.
//
// The tools row: the pointer modes and View never move. Grid and Redlines leave as one unit when
// they do not fit, and are not in More: both are switches in the View band. The scale readout is
// text and is dropped last.

/** The path field is never narrower. */
export const PATH_MIN_W = 120
/** The path's width that the one-row bar is measured with. */
export const PATH_ONE_ROW_W = 160
/** The server chip is never narrower, when a long label has to give room: dot, caret and about
 *  five characters before the ellipsis. */
export const CHIP_MIN_W = 80
/** The Electron source's window chip is never narrower: about `Grid app · 900 × 620`. */
export const WINDOW_CHIP_MIN_W = 150

/** Control widths in px. `gap` is between two controls of a row, `pad` a row's two paddings. */
export const BAR_W = {
  gap: 6, pad: 20,
  /** Back, Forward, Reload: 18 each, 2 apart. A second and third one cost 20 each beside the first. */
  nav: 18, navNext: 20,
  /** Screenshot, Open in browser, More. */
  icon: 22,
  /** Back to /. */
  root: 18,
  sourceShort: 80, sourceLong: 124,
  /** The server chip without its label: dot, caret, padding, border. Plus `chipChar` a character. */
  chipBase: 46, chipChar: 6.7, chipMax: 190,
  /** Interact | Annotate | Inspect, without the note counts. Plus `modesChar` a character of those. */
  modes: 178, modesChar: 6,
  /** The hairline with its margins, before Grid and Redlines. */
  overlayRule: 17,
  grid: 34, redlines: 59, redlinesPaused: 44,
  /** View, with its caret. */
  view: 52,
  /** The scale readout without its text: its margin. Plus `readoutChar` a character. */
  readoutBase: 6, readoutChar: 6.1,
  retry: 50,
} as const

/** Everything the bar can hold. `view` opens the View band; `overlays` is Grid and Redlines as one unit. */
export type BarControl =
  | 'back' | 'forward' | 'reload' | 'source' | 'chip' | 'window' | 'path' | 'root' | 'shot' | 'open' | 'more'
  | 'modes' | 'view' | 'overlays' | 'readout'

export interface BarInput {
  /** The Preview's own measured width. */
  width: number
  source: 'web' | 'electron'
  /** The lane's project is an Electron app, so the source control exists. */
  electronProject: boolean
  /** The server chip's label in its short and its long form (lib `originChipLabel`). */
  chip: { short: string; long: string }
  /** The path is not empty and this is not a visit: Back to / exists. */
  root: boolean
  /** The Electron row shows Retry beside the window chip. */
  retry?: boolean
  /** Pointer modes exist (the panel can send to the lane). `notes`: the count text after Annotate. */
  modes: { notes: string } | null
  /** Grid and Redlines, where the parent offers them. */
  overlays: { grid: boolean; redlines: boolean; paused: boolean } | null
  /** The scale readout's text, when a device width is scaled down. */
  readout: string | null
}

export interface BarFit {
  rows: 1 | 2
  /** Drawn on the address row, in priority order. */
  address: BarControl[]
  /** Drawn on the tools row (or the tools group of a one-row bar), in priority order. */
  tools: BarControl[]
  /** In the More menu, in the menu's order. Empty: no More button. */
  more: BarControl[]
  /** Not on the bar and not in More: reached in the View band (`overlays`, when they do not fit). */
  band: BarControl[]
  /** `Web | Electron app`, not `Web | App`. */
  sourceLong: boolean
  /** `localhost:1431`, not `:1431`. */
  chipLong: boolean
  /** What is left for the path field, or for the window chip on the Electron source. */
  flexW: number
  /** The widest the server chip may be drawn; its label is cut with an ellipsis past that. */
  chipW: number
  /** What the address row needs with the path field (or the window chip) at its minimum. Never
   *  more than the bar's width from the panel's minimum of 360 px. */
  addressW: number
}

const chipW = (label: string) => Math.min(BAR_W.chipMax, Math.ceil(BAR_W.chipBase + BAR_W.chipChar * label.length))
/** The room the server chip has when the row holds only what never leaves it: Reload, the chip, the
 *  path at its minimum, and More. A pinned address on another host has a label of up to `chipMax`,
 *  with which those four need 388 px: under that the chip gives way, down to CHIP_MIN_W, so that
 *  More is never outside the panel (Review #6494 P3). */
const chipRoom = (width: number) => Math.max(CHIP_MIN_W, width - rowW([BAR_W.nav, PATH_MIN_W, BAR_W.icon]) - BAR_W.gap)
const rowW = (widths: number[]) => BAR_W.pad + widths.reduce((n, w) => n + w, 0) + BAR_W.gap * Math.max(0, widths.length - 1)

/** The order of the More menu, top to bottom. */
const MORE_ORDER: BarControl[] = ['source', 'back', 'forward', 'shot', 'open', 'root']

/** The longest prefix of `order` that fits in `width`, never shorter than `keep`. `more`: this row
 *  holds the More button, whose width counts as soon as something is left out here. */
function prefix(order: BarControl[], w: (c: BarControl) => number, width: number, keep: number, more: 'never' | 'if-needed'): BarControl[] {
  const shown = order.slice()
  const total = (list: BarControl[]) => {
    const withMore = more === 'if-needed' && list.length < order.length
    return rowW([...list.map(w), ...(withMore ? [BAR_W.icon] : [])])
  }
  while (shown.length > keep && total(shown) > width) shown.pop()
  return shown
}

export function fitBar(i: BarInput): BarFit {
  const web = i.source === 'web'
  const toolW = (c: BarControl): number => {
    if (c === 'modes') return BAR_W.modes + Math.ceil(BAR_W.modesChar * (i.modes?.notes.length ?? 0))
    if (c === 'overlays') {
      const o = i.overlays!
      return BAR_W.overlayRule + (o.grid ? BAR_W.grid : 0) + (o.redlines ? BAR_W.redlines + (o.paused ? BAR_W.redlinesPaused : 0) : 0) - BAR_W.gap
    }
    if (c === 'readout') return Math.ceil(BAR_W.readoutBase + BAR_W.readoutChar * (i.readout?.length ?? 0))
    return BAR_W.view
  }
  const toolOrder: BarControl[] = [
    ...(i.modes ? ['modes' as const] : []),
    'view',
    ...(i.overlays && (i.overlays.grid || i.overlays.redlines) ? ['overlays' as const] : []),
    ...(web && i.readout ? ['readout' as const] : []),
  ]
  /** The pointer modes and View never move. */
  const toolKeep = toolOrder.filter((c) => c === 'modes' || c === 'view').length
  const addrOrder: BarControl[] = web
    ? ['reload', 'chip', 'path', 'back', 'forward', ...(i.electronProject ? ['source' as const] : []), 'shot', 'open', ...(i.root ? ['root' as const] : [])]
    : ['reload', 'window', 'shot', ...(i.electronProject ? ['source' as const] : [])]
  const addrW = (long: { source: boolean; chip: boolean }, flex: number) => (c: BarControl): number => {
    switch (c) {
      case 'reload': return BAR_W.nav
      // 2px from Reload, where every other control is a gap away.
      case 'back': case 'forward': return BAR_W.navNext - BAR_W.gap
      case 'chip': return Math.min(chipW(long.chip ? i.chip.long : i.chip.short), chipCap)
      case 'path': return flex
      case 'window': return flex + (i.retry ? BAR_W.retry + BAR_W.gap : 0)
      case 'source': return long.source ? BAR_W.sourceLong : BAR_W.sourceShort
      case 'root': return BAR_W.root
      default: return BAR_W.icon
    }
  }
  const flexMin = web ? PATH_MIN_W : WINDOW_CHIP_MIN_W
  const keep = web ? 3 : 2
  const chipCap = chipRoom(i.width)

  // One row: everything, at its long form, beside everything else.
  const allTools = rowW(toolOrder.map(toolW))
  const allAddr = rowW(addrOrder.map(addrW({ source: true, chip: true }, web ? PATH_ONE_ROW_W : WINDOW_CHIP_MIN_W)))
  // The tools group of a one-row bar has no left padding of its own.
  const oneRowW = allAddr + (toolOrder.length ? allTools - 12 : 0)
  if (i.width >= oneRowW) {
    return { rows: 1, address: addrOrder, tools: toolOrder, more: [], band: [], sourceLong: true, chipLong: true, flexW: (web ? PATH_ONE_ROW_W : WINDOW_CHIP_MIN_W) + i.width - oneRowW, chipW: BAR_W.chipMax, addressW: oneRowW }
  }

  const tools = prefix(toolOrder, toolW, i.width, toolKeep, 'never')
  const short = addrW({ source: false, chip: false }, flexMin)
  const address = prefix(addrOrder, short, i.width, keep, 'if-needed')
  const out = addrOrder.filter((c) => !address.includes(c))
  const more = MORE_ORDER.filter((c) => out.includes(c))
  const used = (long: { source: boolean; chip: boolean }) => rowW([...address.map(addrW(long, flexMin)), ...(more.length ? [BAR_W.icon] : [])])
  // The long labels only once every control of the address row is on it (a label that grew sooner
  // would shrink again at the width where the next control comes back): the source's, then the chip's.
  const whole = address.length === addrOrder.length
  const sourceLong = whole && address.includes('source') && used({ source: true, chip: false }) <= i.width
  const chipLong = whole && web && i.chip.long !== i.chip.short && used({ source: sourceLong, chip: true }) <= i.width
  const addressW = used({ source: sourceLong, chip: chipLong })
  return { rows: 2, address, tools, more, band: toolOrder.filter((c) => c === 'overlays' && !tools.includes(c)), sourceLong, chipLong, flexW: flexMin + Math.max(0, i.width - addressW), chipW: Math.min(BAR_W.chipMax, chipCap), addressW }
}

/** The width at which `i` becomes a one-row bar. For the tests and the write-up. */
export function oneRowMinW(i: Omit<BarInput, 'width'>): number {
  let w = 300
  while (fitBar({ ...i, width: w }).rows === 2 && w < 4000) w++
  return w
}
