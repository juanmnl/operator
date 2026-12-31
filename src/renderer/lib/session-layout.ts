// Per-session layout of the session view: what the main area shows, and whether the right side
// panel is open and on which tab. Pure, so the rules below are tested without mounting
// DashboardView, which owns the state and persists it under `operator.sessionLayouts`.

import type { PointerMode } from './preview-toolbar'

/** The main content area. Console = the raw terminal, always mounted underneath. */
export type MainView = 'terminal' | 'design' | 'preview'
/** The right side panel's tabs: the two that show the project's app (Preview, and the Design
 *  board's frames of it). Each exists once per session: in the main view or in the side panel. */
/** `diff` is what the lane changed against its base branch (LaneDiffPanel). It shows no app surface,
 *  so the main view never holds it and it is always free to show. It was removed on 2026-12-07 with
 *  the Plan tab, and came back on 2026-12-30. */
/** `image` is a third tab that exists only while the session has an image open from a terminal
 *  link (lib/terminal-links). It is not an app surface: the rules below about one surface per
 *  session do not apply to it, and it is not restored after a restart (`coerceLayouts`). */
/** `artifacts` lists the links and images the lane's terminal has printed (lib/lane-links). Every
 *  session has it, it is not an app surface, and it is restored after a restart. */
/** `work` is the project's process graph (WorkPanel, lib/work-graph). It is offered only in the
 *  project's Operator lane (`workTabOffered`), it is not an app surface, and it is restored after
 *  a restart. */
export type PanelTab = 'work' | 'preview' | 'design' | 'artifacts' | 'diff' | 'image'
const APP_SURFACES: PanelTab[] = ['preview', 'design']
const isAppSurface = (t: string): t is PanelTab => (APP_SURFACES as string[]).includes(t)
/** The tabs a stored layout may open on. Not `image`: the image itself is not stored. */
const STORED_TABS: PanelTab[] = [...APP_SURFACES, 'artifacts', 'diff', 'work']

/** How the session's Preview is set up. `source` is the one the user chose: a localhost link
 *  opened from the terminal shows the web page without changing it. */
export type PreviewView = {
  /** `'fit'`, a device preset (375, 768, 1280) or a custom width in whole px. */
  width: 'fit' | number
  /** A preset turned to its other side (768 × 1024 shown 1024 wide). Only ever true for a preset. */
  rotated?: boolean
  mode: PointerMode
  source: 'web' | 'electron'
}
/** The device presets, with the height that names them and that Rotate swaps in as the width. */
export const PREVIEW_PRESETS: Record<number, number> = { 375: 667, 768: 1024, 1280: 800 }
export const PREVIEW_WIDTH_MIN = 240
export const PREVIEW_WIDTH_MAX = 3840
/** A stored or typed width: `'fit'`, or a whole number of px in range. Anything else is Fit, so a
 *  value from an older or a damaged store never sizes the page. */
export function coercePreviewWidth(raw: unknown): PreviewView['width'] {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= PREVIEW_WIDTH_MIN && raw <= PREVIEW_WIDTH_MAX ? raw : 'fit'
}
export const DEFAULT_PREVIEW_VIEW: PreviewView = { width: 'fit', mode: 'interact', source: 'web' }

export type SessionLayout = {
  mainView: MainView
  panelOpen: boolean
  panelTab: PanelTab
  /** Design overlays over the preview (layout grid, redlines). Persisted per session; nothing
   *  draws them yet. */
  tools: { grid: boolean; redlines: boolean }
  preview: PreviewView
}

export const DEFAULT_LAYOUT: SessionLayout = {
  mainView: 'terminal',
  panelOpen: false,
  panelTab: 'preview',
  tools: { grid: false, redlines: false },
  preview: DEFAULT_PREVIEW_VIEW,
}

/** THE PREVIEW IS ONE SURFACE PER SESSION: in the main view or in the side panel, never both.
 *  The native inspect view is a singleton in the main process, two iframes of one dev server are
 *  two running copies of the app, and the pin, path and annotations are one set per session. */
export function previewInBothSlots(l: SessionLayout): boolean {
  return l.mainView === 'preview' && l.panelOpen && l.panelTab === 'preview'
}

/** The same rule for either app surface. The Design board follows it for the second reason above:
 *  its frames are running copies of the app, and two boards would double them. */
export function surfaceInBothSlots(l: SessionLayout): boolean {
  return isAppSurface(l.mainView) && l.panelOpen && l.panelTab === l.mainView
}

/** Apply a layout patch and keep the one-surface rule. Choosing the preview in one slot moves it
 *  out of the other:
 *
 *  - main view → Preview while the panel's tab is Preview: the panel closes. It does not turn to
 *    Diff, which the user did not ask for.
 *  - panel tab → Preview while the main view is Preview: the main view goes back to the Console.
 *  - any other patch that would leave both (opening a panel that holds the main view's surface,
 *    or a stored layout): the panel keeps its placement and the main view shows the Console,
 *    because that is the state with both surfaces visible. `coerceLayouts` resolves it the same
 *    way. */
/** A layout change. `tools` and `preview` merge field by field, so turning the grid on leaves
 *  redlines alone. */
export type LayoutPatch = Partial<Omit<SessionLayout, 'tools' | 'preview'>> & { tools?: Partial<SessionLayout['tools']>; preview?: Partial<PreviewView> }

export function applyLayout(prev: SessionLayout, patch: LayoutPatch): SessionLayout {
  const next: SessionLayout = { ...prev, ...patch, tools: { ...prev.tools, ...patch.tools }, preview: { ...prev.preview, ...patch.preview } }
  for (const surface of APP_SURFACES) {
    if (patch.mainView === surface && next.panelTab === surface) {
      next.panelOpen = false
    } else if (next.mainView === surface && next.panelTab === surface && (next.panelOpen || patch.panelTab === surface)) {
      next.mainView = 'terminal'
    }
  }
  return next
}

const MAIN_VIEWS: MainView[] = ['terminal', 'design', 'preview']
const POINTER_MODES: PointerMode[] = ['interact', 'annotate', 'inspect']

/** A layout as it shows while the Design view is turned off (lib/design-view): Design in the main
 *  view shows the Console; the panel on Design shows Preview, and closes if the main view already
 *  shows Preview. */
export function withoutDesign(l: SessionLayout): SessionLayout {
  if (l.mainView !== 'design' && l.panelTab !== 'design') return l
  const mainView: MainView = l.mainView === 'design' ? 'terminal' : l.mainView
  const panelOpen = l.panelTab === 'design' && mainView === 'preview' ? false : l.panelOpen
  return { ...l, mainView, panelTab: l.panelTab === 'design' ? 'preview' : l.panelTab, panelOpen }
}

/** The layout on screen for a stored one: the defaults filled in, and through `withoutDesign`
 *  while the Design view is off. Anything that reads the stored map to decide what a control does
 *  reads it through here. Read raw, a panel stored open on Design counted as open while the screen
 *  showed it closed, so the first press of the panel toggle closed nothing (Review M2, 2026-12-07). */
export function shownLayout(stored: SessionLayout | undefined, design: boolean, work = false): SessionLayout {
  const l = { ...DEFAULT_LAYOUT, panelTab: defaultPanelTab(work), ...stored }
  return design ? l : withoutDesign(l)
}

/** IS THE WORK TAB OFFERED TO THIS LANE? Only to a project's Operator lane. One rule, in one
 *  place; `coordinator` is `isCoordinatorRole` of the lane's role. */
export function workTabOffered(lane: { projectId?: string | null; coordinator: boolean } | null | undefined): boolean {
  return !!lane && lane.coordinator && !!lane.projectId
}

/** THE TAB A LANE'S PANEL IS ON BEFORE THE USER HAS CHOSEN ONE: Work where it is offered, Preview
 *  everywhere else. A lane with a stored layout keeps its stored tab. One rule, in one place. */
export function defaultPanelTab(work: boolean): PanelTab {
  return work ? 'work' : DEFAULT_LAYOUT.panelTab
}

/** The side panel's tabs: Work in the Operator lane, Preview, Design while that view is on,
 *  Artifacts, Diff, and Image while the session has an image open. */
export function panelTabsFor(design: boolean, image = false, work = false): PanelTab[] {
  const tabs: PanelTab[] = design ? ['design', 'preview', 'artifacts', 'diff'] : ['preview', 'artifacts', 'diff']
  if (work) tabs.unshift('work')
  return image ? [...tabs, 'image'] : tabs
}

/** The layout change that goes with closing the session's image. On another tab nothing changes.
 *  On the Image tab the panel moves to a tab that is free to show (Preview first), and when the
 *  main view already holds every other surface the panel closes: selecting that surface's tab
 *  would pull it out of the main view (`applyLayout`). `l` is the layout on screen. */
export function afterImageClosed(l: SessionLayout, design: boolean, fromList = false): LayoutPatch {
  if (l.panelTab !== 'image') return {}
  // An image opened from the Artifacts list goes back to the list.
  if (fromList) return { panelTab: 'artifacts' }
  // One opened from the terminal does not ask for the list or the diff.
  const free = panelTabsFor(design).filter((t) => t !== l.mainView && isAppSurface(t))
  if (!free.length) return { panelOpen: false }
  return { panelTab: free.includes('preview') ? 'preview' : free[0] }
}

/** The user left a Preview visit (its "Back" control). One started from the Artifacts list goes
 *  back to the list, when the panel is still showing the Preview. A visit that ends because the
 *  user typed an address, kept the page or moved in history stays on the Preview. */
export function afterVisitLeft(l: SessionLayout, fromList: boolean): LayoutPatch {
  return fromList && l.panelOpen && l.panelTab === 'preview' ? { panelTab: 'artifacts' } : {}
}

// THE PANEL TOGGLE IS NEVER DISABLED. Until 2026-12-30 it was, when every tab the panel offered
// was the surface the main view already showed (`panelToggleBlocked`, Review M1, 2026-12-07):
// with the Design view off and Preview in the main view, opening the panel would have moved
// Preview into it. The Artifacts tab is offered to every session and is never the main view's
// surface, so the panel always has a tab to open on, and `panelOpenPatch` picks it when it is
// the only free one.

/** What goes with opening the panel from its toggle: the tab to open on, when the stored one
 *  cannot be it. The stored tab is kept while the panel offers it and the main view does not
 *  already show it. Otherwise the panel opens on the first tab that is free. Opening on the main
 *  view's own surface would pull that surface out of the main view (`applyLayout`). */
export function panelOpenPatch(l: SessionLayout, design: boolean, image = false, work = false): LayoutPatch {
  const free = panelTabsFor(design, image, work).filter((t) => t !== l.mainView)
  if (!free.length || free.includes(l.panelTab)) return {}
  // An app surface or the open image first; the Artifacts tab when neither is free.
  // The Work tab is never opened on by this rule: it is the default of a lane with no stored
  // layout (`defaultPanelTab`), not a fallback.
  return { panelTab: free.find((t) => isAppSurface(t) || t === 'image') ?? free.find((t) => t !== 'work') ?? free[0] }
}

/** Persisted layouts, COERCED to values this build still has.
 *
 *  `mainView` used to include `'chat'` and `'files'`, and every install that ever opened one has
 *  that string on disk. After the removal those values match no render branch, so the main pane
 *  was blank — with no way back, because the toolbar segment that used to set `terminal` is only
 *  reachable when a view is showing. A parse that trusts whatever localStorage holds ages badly
 *  by construction; this is the guard, and it is why the unions live here as arrays.
 *
 *  A panel stored on a tab this build no longer has (Plan, removed 2026-12-07) is
 *  closed, on the Preview tab, so the main view stays what the user left. Layouts written before
 *  the preview could sit in the panel have no `tools`, and those from before 2026-12-30 have no
 *  `preview`; they get the defaults. A stored
 *  `readingTab` is dropped. A layout that shows the preview in both slots is resolved the way
 *  `applyLayout` resolves it.
 *
 *  `design: false` (the Design view is turned off) treats Design like a retired value. */
export function coerceLayouts(raw: unknown, opts: { design?: boolean } = {}): Record<string, SessionLayout> {
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, SessionLayout> = {}
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue
    const l = v as Record<string, unknown>
    const tools = l.tools && typeof l.tools === 'object' ? l.tools as Record<string, unknown> : {}
    const preview = l.preview && typeof l.preview === 'object' ? l.preview as Record<string, unknown> : {}
    const tabKnown = STORED_TABS.includes(l.panelTab as PanelTab)
    const layout: SessionLayout = {
      mainView: MAIN_VIEWS.includes(l.mainView as MainView) ? l.mainView as MainView : DEFAULT_LAYOUT.mainView,
      panelTab: tabKnown ? l.panelTab as PanelTab : DEFAULT_LAYOUT.panelTab,
      panelOpen: tabKnown && typeof l.panelOpen === 'boolean' ? l.panelOpen : DEFAULT_LAYOUT.panelOpen,
      tools: { grid: tools.grid === true, redlines: tools.redlines === true },
      preview: {
        width: coercePreviewWidth(preview.width),
        ...(preview.rotated === true && typeof preview.width === 'number' && preview.width in PREVIEW_PRESETS ? { rotated: true } : {}),
        mode: POINTER_MODES.find((m) => m === preview.mode) ?? DEFAULT_PREVIEW_VIEW.mode,
        source: preview.source === 'electron' ? 'electron' : DEFAULT_PREVIEW_VIEW.source,
      },
    }
    if (surfaceInBothSlots(layout)) layout.mainView = 'terminal'
    out[id] = opts.design === false ? withoutDesign(layout) : layout
  }
  return out
}

// --- Side panel width -------------------------------------------------------------------------
// ONE width for every tab (the user's call, 2026-09-14): switching Design ⇄ Preview never
// resizes the panel, so the Console never refits on a tab switch. The one thing that changes the width the
// panel is DRAWN at is the console's minimum (`placePanel` below); the stored width is left alone,
// so a wider window gives it back. The preview scales to whatever width it gets.

/** Narrowest stored panel width accepted when it is read back. It was the reading tabs' drag
 *  minimum until Plan and Diff were removed (2026-12-07). */
export const PANEL_MIN_W = 300
/** Narrowest a drag may make the panel: a 375 layout plus gutter. */
export const PREVIEW_PANEL_MIN_W = 360
/** What a panel drag must leave the content card beside it. To be checked against Claude
 *  Code's composer in a real window. */
export const MIN_CONSOLE_W = 480

/** Drag bounds for the panel, where `rowW` is the width the content card and the panel share. The
 *  panel may grow until the card is `MIN_CONSOLE_W` wide, but never below its own minimum, which
 *  wins in a window too narrow for both. */
export function panelDragBounds(rowW: number): { min: number; max: number } {
  return { min: PREVIEW_PANEL_MIN_W, max: Math.max(PREVIEW_PANEL_MIN_W, Math.round(rowW - MIN_CONSOLE_W)) }
}

export function clampPanelW(w: number, bounds: { min: number; max: number }): number {
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(w)))
}

/** Double-click on the resize handle: split the row in half, within the drag bounds. */
export function halfPanelW(rowW: number): number {
  return clampPanelW(rowW / 2, panelDragBounds(rowW))
}

// --- The console's minimum, and where the panel goes when it cannot be met -------------------

/** Fewest terminal columns the side panel may leave the Console.
 *
 *  Claude Code's own number. Its session header draws the Clawd mascot only at `columns >= 70` and
 *  drops it below; the cwd beside it is truncated to `columns - 11 - <model label>`. Its other
 *  width rules apply only to wider layouts (key hints shorten below 90, a launcher layout changes
 *  at 120), so 70 is where Claude Code stops removing things from its main screen. Read from the
 *  installed 2.1.283 binary on 2026-09-25. Before this rule, a 460px panel beside an expanded rail
 *  left a 1000px window's terminal 29 columns wide. */
export const MIN_CONSOLE_COLS = 70

/** The card's horizontal width that is not terminal cells: the pane's 6px padding on each side
 *  plus xterm's scrollbar gutter, rounded up. Measured in the Electron shell: an 812px card fits a
 *  790px screen (101 columns). */
export const CONSOLE_CHROME_W = 24

/** The narrowest card that still gives the terminal `MIN_CONSOLE_COLS` columns. */
export function consoleMinWidth(cellW: number): number {
  return Math.ceil(MIN_CONSOLE_COLS * cellW) + CONSOLE_CHROME_W
}

export type PanelPlacement = { mode: 'dock' | 'overlay'; width: number }

/** How the side panel sits in a row `rowW` wide (card + gap + panel), for a panel the user sized
 *  to `wantW`:
 *   - DOCKED at `wantW` when the card beside it keeps `minConsoleW`;
 *   - DOCKED NARROWER, down to `minPanelW`, when only that fits;
 *   - OVER THE CONSOLE (a drawer at `wantW`, never wider than the row) when not even the panel's
 *     minimum fits. The terminal keeps its full width, so opening and closing it never refits
 *     the pty, and it narrows no further than the console's minimum by construction. */
export function placePanel(o: { wantW: number; rowW: number; gap: number; minPanelW: number; minConsoleW: number }): PanelPlacement {
  const room = Math.floor(o.rowW - o.gap - o.minConsoleW)
  if (room >= o.wantW) return { mode: 'dock', width: o.wantW }
  if (room >= o.minPanelW) return { mode: 'dock', width: room }
  return { mode: 'overlay', width: Math.max(0, Math.min(o.wantW, Math.floor(o.rowW))) }
}
