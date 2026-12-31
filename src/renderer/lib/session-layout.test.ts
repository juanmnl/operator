import { describe, it, expect } from 'vitest'
import {
  applyLayout, coerceLayouts, withoutDesign, shownLayout, panelOpenPatch, panelTabsFor, afterImageClosed, afterVisitLeft, previewInBothSlots, surfaceInBothSlots, panelDragBounds, clampPanelW, halfPanelW,
  DEFAULT_LAYOUT, PREVIEW_PANEL_MIN_W, MIN_CONSOLE_W,
  type SessionLayout, type MainView, type PanelTab, workTabOffered, defaultPanelTab } from './session-layout'

const layout = (over: Partial<SessionLayout>): SessionLayout => ({ ...DEFAULT_LAYOUT, ...over })

// Every state the enums and the open flag can spell, INCLUDING the ones that break the rule
// (a stored layout can hold one), so the invariant test covers recovery as well as prevention.
const ALL_STATES: SessionLayout[] = (() => {
  const out: SessionLayout[] = []
  for (const mainView of ['terminal', 'design', 'preview'] as MainView[])
    for (const panelOpen of [false, true])
      for (const panelTab of ['design', 'preview', 'diff'] as PanelTab[])
        out.push(layout({ mainView, panelOpen, panelTab }))
  return out
})()

/** The user actions of the design's §1 table, as the patches DashboardView sends. */
const ACTIONS: Record<string, (prev: SessionLayout) => Partial<SessionLayout>> = {
  'toolbar Preview': () => ({ mainView: 'preview' }),
  'toolbar Design': () => ({ mainView: 'design' }),
  'toolbar Console': () => ({ mainView: 'terminal' }),
  'panel tab PREVIEW': () => ({ panelTab: 'preview' }),
  'panel tab DESIGN': () => ({ panelTab: 'design' }),
  'panel tab DIFF': () => ({ panelTab: 'diff' }),
  'panel toggle': (prev) => ({ panelOpen: !prev.panelOpen }),
  '⌘K Side panel: Preview': () => ({ panelTab: 'preview', panelOpen: true }),
}

describe('applyLayout — one surface per session', () => {
  it('never leaves an app surface in both slots, from any state, after any action', () => {
    for (const prev of ALL_STATES) {
      for (const [name, patchOf] of Object.entries(ACTIONS)) {
        const next = applyLayout(prev, patchOf(prev))
        expect(previewInBothSlots(next), `${name} from ${JSON.stringify(prev)}`).toBe(false)
        expect(surfaceInBothSlots(next), `${name} from ${JSON.stringify(prev)}`).toBe(false)
      }
    }
  })

  it('toolbar Preview moves the preview out of the panel, which closes: it has nothing else to show', () => {
    const prev = layout({ mainView: 'terminal', panelOpen: true, panelTab: 'preview' })
    expect(applyLayout(prev, { mainView: 'preview' })).toMatchObject({ mainView: 'preview', panelOpen: false, panelTab: 'preview' })
  })

  it('toolbar Preview leaves a panel on Design alone', () => {
    const prev = layout({ mainView: 'terminal', panelOpen: true, panelTab: 'design' })
    expect(applyLayout(prev, { mainView: 'preview' })).toMatchObject({ mainView: 'preview', panelOpen: true, panelTab: 'design' })
  })

  it('toolbar Console touches nothing in the panel', () => {
    const prev = layout({ mainView: 'preview', panelOpen: true, panelTab: 'design' })
    expect(applyLayout(prev, { mainView: 'terminal' })).toEqual({ ...prev, mainView: 'terminal' })
  })

  it('panel tab PREVIEW moves the preview out of the main view: Console and Preview side by side', () => {
    const prev = layout({ mainView: 'preview', panelOpen: true, panelTab: 'design' })
    expect(applyLayout(prev, { panelTab: 'preview' })).toMatchObject({ mainView: 'terminal', panelOpen: true, panelTab: 'preview' })
  })

  it('⌘K Side panel: Preview opens a closed panel and moves the preview', () => {
    const prev = layout({ mainView: 'preview', panelOpen: false, panelTab: 'design' })
    expect(applyLayout(prev, { panelTab: 'preview', panelOpen: true })).toMatchObject({ mainView: 'terminal', panelOpen: true, panelTab: 'preview' })
  })

  it('panel toggle only toggles', () => {
    const prev = layout({ mainView: 'terminal', panelOpen: true, panelTab: 'preview' })
    expect(applyLayout(prev, { panelOpen: false })).toEqual({ ...prev, panelOpen: false })
    expect(applyLayout({ ...prev, panelOpen: false }, { panelOpen: true })).toEqual(prev)
  })

  it('opening a panel that holds the main view\'s surface keeps the panel and shows the Console', () => {
    const prev = layout({ mainView: 'preview', panelOpen: false, panelTab: 'preview' })
    expect(applyLayout(prev, { panelOpen: true })).toMatchObject({ mainView: 'terminal', panelOpen: true, panelTab: 'preview' })
  })

  it('merges a tools patch field by field', () => {
    const prev = layout({ tools: { grid: false, redlines: true } })
    expect(applyLayout(prev, { tools: { grid: true } }).tools).toEqual({ grid: true, redlines: true })
  })

  it('carries tools through untouched', () => {
    const prev = layout({ tools: { grid: true, redlines: false } })
    expect(applyLayout(prev, { panelTab: 'preview', panelOpen: true }).tools).toEqual({ grid: true, redlines: false })
  })
})

describe('applyLayout — the Design board follows the same one-surface rule', () => {
  it('choosing Design in the panel while it is the main view returns the main view to the Console', () => {
    const next = applyLayout(layout({ mainView: 'design', panelOpen: true, panelTab: 'preview' }), { panelTab: 'design' })
    expect(next).toMatchObject({ mainView: 'terminal', panelTab: 'design' })
  })

  it('choosing Design as the main view while the panel shows it closes the panel', () => {
    const next = applyLayout(layout({ mainView: 'terminal', panelOpen: true, panelTab: 'design' }), { mainView: 'design' })
    expect(next).toMatchObject({ mainView: 'design', panelTab: 'design', panelOpen: false })
  })

  it('Design in the panel and Preview in the main view can be shown together', () => {
    const next = applyLayout(layout({ mainView: 'preview', panelOpen: true, panelTab: 'preview' }), { panelTab: 'design' })
    expect(next).toMatchObject({ mainView: 'preview', panelTab: 'design' })
    expect(surfaceInBothSlots(next)).toBe(false)
  })

  it('a stored layout with Design in both slots is resolved to the Console', () => {
    const got = coerceLayouts({ a: { mainView: 'design', panelOpen: true, panelTab: 'design' } })
    expect(got.a).toMatchObject({ mainView: 'terminal', panelTab: 'design', panelOpen: true })
  })
})

describe('coerceLayouts', () => {
  it('fills tools on a layout written before they existed, and drops a stored readingTab', () => {
    expect(coerceLayouts({ s1: { mainView: 'terminal', panelOpen: true, panelTab: 'preview', readingTab: 'diff' } })).toEqual({
      s1: { mainView: 'terminal', panelOpen: true, panelTab: 'preview', tools: { grid: false, redlines: false }, preview: DEFAULT_LAYOUT.preview },
    })
  })

  it('keeps stored tools', () => {
    expect(coerceLayouts({ s1: { mainView: 'terminal', panelOpen: true, panelTab: 'preview', tools: { grid: true, redlines: true } } }).s1)
      .toEqual({ mainView: 'terminal', panelOpen: true, panelTab: 'preview', tools: { grid: true, redlines: true }, preview: DEFAULT_LAYOUT.preview })
  })

  it('keeps a stored preview setup, and gives each value it does not know its default', () => {
    const stored = { width: 768, mode: 'inspect', source: 'electron' }
    expect(coerceLayouts({ s1: { preview: stored } }).s1.preview).toEqual(stored)
    // A width outside 240 to 3840 is Fit; inside it, any whole number is a custom width.
    expect(coerceLayouts({ s1: { preview: { width: 9000, mode: 'annotate', source: 'tv' } } }).s1.preview)
      .toEqual({ width: 'fit', mode: 'annotate', source: 'web' })
    expect(coerceLayouts({ s1: { preview: { width: 900 } } }).s1.preview.width).toBe(900)
    expect(coerceLayouts({ s1: { preview: 'x' } }).s1.preview).toEqual(DEFAULT_LAYOUT.preview)
  })

  it('a preview patch changes only the fields it names', () => {
    const next = applyLayout(applyLayout(DEFAULT_LAYOUT, { preview: { width: 768 } }), { preview: { mode: 'annotate' } })
    expect(next.preview).toEqual({ width: 768, mode: 'annotate', source: 'web' })
    expect(next.tools).toEqual(DEFAULT_LAYOUT.tools)
  })

  it('resolves a stored layout with the preview in both slots to the Console beside the panel', () => {
    expect(coerceLayouts({ s1: { mainView: 'preview', panelOpen: true, panelTab: 'preview' } }).s1)
      .toMatchObject({ mainView: 'terminal', panelOpen: true, panelTab: 'preview' })
  })

  it('keeps the preview in the main view when the panel holding the Preview tab is closed', () => {
    expect(coerceLayouts({ s1: { mainView: 'preview', panelOpen: false, panelTab: 'preview' } }).s1)
      .toMatchObject({ mainView: 'preview', panelOpen: false, panelTab: 'preview' })
  })

  it('closes a panel stored on a removed tab (Plan) and keeps the main view', () => {
    expect(coerceLayouts({ s1: { mainView: 'preview', panelOpen: true, panelTab: 'plan', readingTab: 'plan' } }).s1)
      .toEqual({ ...DEFAULT_LAYOUT, mainView: 'preview', panelOpen: false, panelTab: 'preview' })
  })

  it('keeps a panel stored on Diff, also in a layout from before that tab was removed', () => {
    expect(coerceLayouts({ s1: { mainView: 'preview', panelOpen: true, panelTab: 'diff', readingTab: 'diff' } }).s1)
      .toEqual({ ...DEFAULT_LAYOUT, mainView: 'preview', panelOpen: true, panelTab: 'diff' })
  })

  it('coerces removed and junk values to defaults', () => {
    expect(coerceLayouts({ s1: { mainView: 'chat', panelOpen: 'yes', panelTab: 'files', readingTab: 'preview', tools: { grid: 1 } } }).s1)
      .toEqual(DEFAULT_LAYOUT)
  })

  it('drops non-object entries and non-object input', () => {
    expect(coerceLayouts({ s1: null, s2: 'x', s3: {} })).toEqual({ s3: DEFAULT_LAYOUT })
    expect(coerceLayouts(null)).toEqual({})
    expect(coerceLayouts('nope')).toEqual({})
  })
})

describe('the Design view turned off (lib/design-view)', () => {
  it('coerces a stored Design main view to the Console and a Design panel tab to Preview', () => {
    const raw = { s1: { mainView: 'design', panelOpen: true, panelTab: 'preview' }, s2: { mainView: 'terminal', panelOpen: true, panelTab: 'design' } }
    expect(coerceLayouts(raw, { design: false })).toMatchObject({
      s1: { mainView: 'terminal', panelTab: 'preview', panelOpen: true },
      s2: { mainView: 'terminal', panelTab: 'preview', panelOpen: true },
    })
  })

  it('closes a panel on Design when the main view already shows Preview', () => {
    expect(withoutDesign(layout({ mainView: 'preview', panelOpen: true, panelTab: 'design' })))
      .toMatchObject({ mainView: 'preview', panelOpen: false, panelTab: 'preview' })
  })

  it('keeps Design when the view is on, and by default', () => {
    const raw = { s1: { mainView: 'design', panelOpen: false, panelTab: 'preview' } }
    expect(coerceLayouts(raw).s1.mainView).toBe('design')
    expect(coerceLayouts(raw, { design: true }).s1.mainView).toBe('design')
  })

  it('returns a layout without Design unchanged', () => {
    const l = layout({ mainView: 'preview', panelTab: 'preview' })
    expect(withoutDesign(l)).toBe(l)
  })
})

describe('shownLayout: controls read the layout on screen (Review M2, 2026-12-07)', () => {
  // Stored: main view Preview, panel open on Design. The Design view is then turned off, and the
  // screen shows the panel closed. Read raw, the panel counted as open: the panel toggle's first
  // press "closed" it (no change on screen), and ⌘K Side panel: Preview started no panel move.
  const stored = layout({ mainView: 'preview', panelOpen: true, panelTab: 'design' })

  it('shows the panel closed while the stored layout says open', () => {
    expect(stored.panelOpen).toBe(true)
    expect(shownLayout(stored, false)).toMatchObject({ mainView: 'preview', panelOpen: false, panelTab: 'preview' })
  })

  it('opening the panel from the shown layout is a change: Preview moves to the panel', () => {
    const shown = shownLayout(stored, false)
    expect(applyLayout(shown, { panelOpen: true, panelTab: 'preview' })).toMatchObject({ mainView: 'terminal', panelOpen: true, panelTab: 'preview' })
  })

  it('is the stored layout with defaults while Design is on', () => {
    expect(shownLayout(stored, true)).toEqual(stored)
    expect(shownLayout(undefined, true)).toEqual(DEFAULT_LAYOUT)
    expect(shownLayout(undefined, false)).toEqual(DEFAULT_LAYOUT)
  })

  it('agrees with the screen on every state', () => {
    for (const prev of ALL_STATES) {
      expect(shownLayout(prev, false), JSON.stringify(prev)).toEqual(withoutDesign(prev))
      expect(shownLayout(prev, true), JSON.stringify(prev)).toEqual(prev)
    }
  })
})

describe('the panel toggle beside main-view Preview (Review M1, 2026-12-07)', () => {
  // With the Design view off the panel's only tab was Preview. On main-view Preview, opening it
  // moved Preview into the panel and sent the main view to the Console; a second press closed the
  // panel and left the Console. The toggle is disabled there instead.
  // Since the Artifacts tab (2026-12-30) the panel always has a tab that is not the main view's
  // surface, so the toggle is no longer blocked there: it opens on Artifacts.
  it('is not blocked on main-view Preview with Design off: the panel opens on Artifacts', () => {
    const l = layout({ mainView: 'preview', panelOpen: false, panelTab: 'preview' })
    expect(panelOpenPatch(l, false)).toEqual({ panelTab: 'artifacts' })
    expect(applyLayout(l, { ...panelOpenPatch(l, false), panelOpen: true })).toMatchObject({ mainView: 'preview', panelOpen: true, panelTab: 'artifacts' })
  })

  it('opens on Artifacts whatever tab is stored, when Preview is in the main view and Design is off', () => {
    const shown = shownLayout(layout({ mainView: 'preview', panelOpen: false, panelTab: 'design' }), false)
    expect(panelOpenPatch(shown, false)).toEqual({ panelTab: 'artifacts' })
  })

  it('opening the panel prefers an app surface or the open image to Artifacts', () => {
    expect(panelOpenPatch(layout({ mainView: 'preview', panelTab: 'preview' }), true)).toEqual({ panelTab: 'design' })
    expect(panelOpenPatch(layout({ mainView: 'terminal', panelTab: 'artifacts' }), false)).toEqual({})
  })

  // The rule that disabled the toggle (`panelToggleBlocked`) was removed with Review #6449. What
  // it guarded is checked directly: in every state the panel has a tab that is not the main
  // view's surface, so opening it never has to take that surface.
  it('in every state the panel offers a tab that is not the main view\'s surface', () => {
    for (const prev of ALL_STATES) {
      for (const design of [false, true]) {
        for (const image of [false, true]) {
          const shown = shownLayout(prev, design)
          expect(panelTabsFor(design, image).some((t) => t !== shown.mainView), JSON.stringify(prev)).toBe(true)
        }
      }
    }
  })

  it('opening the panel keeps the stored tab when it is free to show', () => {
    expect(panelOpenPatch(layout({ mainView: 'preview', panelTab: 'image' }), false, true)).toEqual({})
    expect(panelOpenPatch(layout({ mainView: 'terminal', panelTab: 'preview' }), false, true)).toEqual({})
    expect(panelOpenPatch(layout({ mainView: 'terminal', panelTab: 'design' }), true)).toEqual({})
  })

  it('opening the panel moves to the Image tab when the stored tab is the main view\'s surface', () => {
    const l = layout({ mainView: 'preview', panelOpen: false, panelTab: 'preview' })
    expect(panelOpenPatch(l, false, true)).toEqual({ panelTab: 'image' })
    // And the main view keeps Preview.
    expect(applyLayout(l, { ...panelOpenPatch(l, false, true), panelOpen: true })).toMatchObject({ mainView: 'preview', panelOpen: true, panelTab: 'image' })
  })

  it('opening the panel leaves a stored Image tab once the image is closed', () => {
    expect(panelOpenPatch(layout({ mainView: 'terminal', panelTab: 'image' }), false, false)).toEqual({ panelTab: 'preview' })
  })

  it('with an image open, no open moves Preview out of the main view', () => {
    for (const prev of ALL_STATES) {
      for (const design of [false, true]) {
        const shown = shownLayout(prev, design)
        if (shown.panelOpen) continue
        const next = applyLayout(shown, { ...panelOpenPatch(shown, design, true), panelOpen: true })
        expect(next.mainView, JSON.stringify(prev)).toBe(shown.mainView)
        expect(next.panelOpen).toBe(true)
      }
    }
  })

  it('every toggle with Design off keeps Preview where it was', () => {
    for (const prev of ALL_STATES) {
      const shown = shownLayout(prev, false)
      // As the toggle does it: opening goes through `panelOpenPatch`.
      const next = applyLayout(shown, shown.panelOpen ? { panelOpen: false } : { ...panelOpenPatch(shown, false), panelOpen: true })
      const previewWas = shown.mainView === 'preview' ? 'main' : shown.panelOpen ? 'panel' : 'none'
      const previewIs = next.mainView === 'preview' ? 'main' : next.panelOpen ? 'panel' : 'none'
      if (previewWas === 'main') expect(previewIs, JSON.stringify(prev)).toBe('main')
    }
  })
})

describe('side panel width', () => {
  it('the panel may grow until the card is MIN_CONSOLE_W wide', () => {
    expect(panelDragBounds(2000)).toEqual({ min: PREVIEW_PANEL_MIN_W, max: 2000 - MIN_CONSOLE_W })
  })

  it('the panel minimum wins in a row too narrow for both', () => {
    expect(panelDragBounds(700)).toEqual({ min: 360, max: 360 })
  })

  it('clamps and rounds', () => {
    expect(clampPanelW(250.4, { min: 300, max: 1000 })).toBe(300)
    expect(clampPanelW(1200, { min: 300, max: 1000 })).toBe(1000)
    expect(clampPanelW(512.6, { min: 300, max: 1000 })).toBe(513)
  })

  it('double-click splits the row in half, within the bounds', () => {
    expect(halfPanelW(1400)).toBe(700)
    expect(halfPanelW(2600)).toBe(1300)
    expect(halfPanelW(700)).toBe(360)
  })
})

describe('the Image tab (an image opened from a terminal link)', () => {
  const on = (over: Partial<SessionLayout>): SessionLayout => ({ ...DEFAULT_LAYOUT, ...over })

  it('is offered only while the session has an image open, after the other tabs', () => {
    expect(panelTabsFor(false)).toEqual(['preview', 'artifacts', 'diff'])
    expect(panelTabsFor(false, true)).toEqual(['preview', 'artifacts', 'diff', 'image'])
    expect(panelTabsFor(true, true)).toEqual(['design', 'preview', 'artifacts', 'diff', 'image'])
  })

  it('opening it moves no app surface: the main view and the other slot stay as they are', () => {
    const l = applyLayout(on({ mainView: 'terminal', panelTab: 'preview' }), { panelOpen: true, panelTab: 'image' })
    expect(l).toMatchObject({ mainView: 'terminal', panelOpen: true, panelTab: 'image' })
    const p = applyLayout(on({ mainView: 'preview', panelTab: 'preview' }), { panelOpen: true, panelTab: 'image' })
    expect(p).toMatchObject({ mainView: 'preview', panelOpen: true, panelTab: 'image' })
  })

  it('is not restored from storage: the image itself is kept in memory only', () => {
    const out = coerceLayouts({ s1: { mainView: 'terminal', panelOpen: true, panelTab: 'image' } })
    expect(out.s1).toMatchObject({ panelOpen: false, panelTab: 'preview' })
  })

  it('closing the image on another tab changes nothing', () => {
    expect(afterImageClosed(on({ panelOpen: true, panelTab: 'preview' }), false)).toEqual({})
  })

  it('closing the image on its tab goes back to Preview', () => {
    expect(afterImageClosed(on({ panelOpen: true, panelTab: 'image' }), false)).toEqual({ panelTab: 'preview' })
    expect(afterImageClosed(on({ panelOpen: true, panelTab: 'image' }), true)).toEqual({ panelTab: 'preview' })
  })

  it('goes to Design when the main view holds the Preview', () => {
    expect(afterImageClosed(on({ mainView: 'preview', panelOpen: true, panelTab: 'image' }), true)).toEqual({ panelTab: 'design' })
  })

  it('closes the panel when the main view holds the only other surface, and does not pull it out', () => {
    const l = on({ mainView: 'preview', panelOpen: true, panelTab: 'image' })
    const patch = afterImageClosed(l, false)
    expect(patch).toEqual({ panelOpen: false })
    expect(applyLayout(l, patch)).toMatchObject({ mainView: 'preview', panelOpen: false })
  })
})

describe('the Diff tab', () => {
  it('moves no app surface: the main view stays as it is, from any state', () => {
    for (const prev of ALL_STATES) {
      if (surfaceInBothSlots(prev)) continue
      expect(applyLayout(prev, { panelOpen: true, panelTab: 'diff' })).toEqual({ ...prev, panelOpen: true, panelTab: 'diff' })
    }
  })

  it('stays open beside the Preview when the main view turns to it', () => {
    expect(applyLayout(layout({ mainView: 'terminal', panelOpen: true, panelTab: 'diff' }), { mainView: 'preview' }))
      .toMatchObject({ mainView: 'preview', panelOpen: true, panelTab: 'diff' })
  })

  it('is kept when the Design view is turned off', () => {
    expect(withoutDesign(layout({ mainView: 'design', panelOpen: true, panelTab: 'preview' }))).toMatchObject({ panelTab: 'preview' })
    expect(withoutDesign(layout({ mainView: 'terminal', panelOpen: true, panelTab: 'diff' }))).toMatchObject({ panelOpen: true, panelTab: 'diff' })
    expect(withoutDesign(layout({ mainView: 'design', panelOpen: true, panelTab: 'diff' }))).toMatchObject({ mainView: 'terminal', panelOpen: true, panelTab: 'diff' })
  })
})

describe('the Artifacts tab (links and images the lane printed)', () => {
  it('closing an image opened from the list goes back to the list, whatever else is free', () => {
    for (const mainView of ['terminal', 'preview', 'design'] as const) {
      expect(afterImageClosed({ ...DEFAULT_LAYOUT, mainView, panelOpen: true, panelTab: 'image' }, true, true)).toEqual({ panelTab: 'artifacts' })
      expect(afterImageClosed({ ...DEFAULT_LAYOUT, mainView, panelOpen: true, panelTab: 'image' }, false, true)).toEqual({ panelTab: 'artifacts' })
    }
    // Opened from the terminal: as before.
    expect(afterImageClosed({ ...DEFAULT_LAYOUT, panelOpen: true, panelTab: 'image' }, false, false)).toEqual({ panelTab: 'preview' })
  })

  it('leaving a Preview visit started from the list goes back to the list', () => {
    const onPreview = { ...DEFAULT_LAYOUT, panelOpen: true, panelTab: 'preview' as const }
    expect(afterVisitLeft(onPreview, true)).toEqual({ panelTab: 'artifacts' })
    // Started from the terminal, or the user has moved to another tab or closed the panel.
    expect(afterVisitLeft(onPreview, false)).toEqual({})
    expect(afterVisitLeft({ ...onPreview, panelTab: 'image' }, true)).toEqual({})
    expect(afterVisitLeft({ ...onPreview, panelOpen: false }, true)).toEqual({})
  })

  const on = (over: Partial<SessionLayout>): SessionLayout => ({ ...DEFAULT_LAYOUT, ...over })

  it('is not an app surface: it shows beside any main view', () => {
    for (const mainView of ['terminal', 'preview', 'design'] as const) {
      expect(applyLayout(on({ mainView }), { panelOpen: true, panelTab: 'artifacts' })).toMatchObject({ mainView, panelOpen: true, panelTab: 'artifacts' })
    }
  })

  it('is restored after a restart, open or closed', () => {
    const out = coerceLayouts({ s1: { mainView: 'terminal', panelOpen: true, panelTab: 'artifacts' }, s2: { mainView: 'preview', panelOpen: false, panelTab: 'artifacts' } })
    expect(out.s1).toMatchObject({ mainView: 'terminal', panelOpen: true, panelTab: 'artifacts' })
    expect(out.s2).toMatchObject({ mainView: 'preview', panelOpen: false, panelTab: 'artifacts' })
  })

  it('closing the image does not move to Artifacts: the panel closes when no app surface is free', () => {
    expect(afterImageClosed(on({ mainView: 'preview', panelOpen: true, panelTab: 'image' }), false)).toEqual({ panelOpen: false })
  })
})

// The Work tab (dev/results/process-graph-spec-2026-12-30.md): offered only in a project's
// Operator lane, and the tab that lane's panel is on until the user chooses one.
describe('the Work tab', () => {
  it('is offered to a project\'s Operator lane and to no other lane', () => {
    expect(workTabOffered({ projectId: 'p1', coordinator: true })).toBe(true)
    expect(workTabOffered({ projectId: 'p1', coordinator: false })).toBe(false)
    expect(workTabOffered({ projectId: undefined, coordinator: true })).toBe(false)
    expect(workTabOffered(null)).toBe(false)
  })

  it('is the first tab where it is offered, and absent elsewhere', () => {
    expect(panelTabsFor(false, false, true)).toEqual(['work', 'preview', 'artifacts', 'diff'])
    expect(panelTabsFor(true, true, true)).toEqual(['work', 'design', 'preview', 'artifacts', 'diff', 'image'])
    expect(panelTabsFor(false)).toEqual(['preview', 'artifacts', 'diff'])
  })

  it('the default rule: Work for an Operator lane with no stored layout, the stored tab for one that has it', () => {
    expect([defaultPanelTab(true), defaultPanelTab(false)]).toEqual(['work', 'preview'])
    expect(shownLayout(undefined, false, true).panelTab).toBe('work')
    expect(shownLayout(undefined, false).panelTab).toBe('preview')
    expect(shownLayout({ ...DEFAULT_LAYOUT, panelTab: 'diff' }, false, true).panelTab).toBe('diff')
    // The first change to the lane's layout keeps the default it was shown with.
    expect(applyLayout(shownLayout(undefined, false, true), { panelOpen: true })).toMatchObject({ panelOpen: true, panelTab: 'work' })
  })

  it('a stored Work tab is restored, and a lane that is not offered it shows Preview', () => {
    const stored = coerceLayouts({ a: { mainView: 'terminal', panelOpen: true, panelTab: 'work' } })
    expect(stored.a).toMatchObject({ panelOpen: true, panelTab: 'work' })
    const offered = (work: boolean) => { const tabs = panelTabsFor(false, false, work); return tabs.includes(stored.a.panelTab) ? stored.a.panelTab : 'preview' }
    expect([offered(false), offered(true)]).toEqual(['preview', 'work'])
  })

  it('opening the panel keeps a stored Work tab where it is offered, and never falls back to it', () => {
    const onWork = { ...DEFAULT_LAYOUT, panelTab: 'work' as const }
    expect(panelOpenPatch(onWork, false, false, true)).toEqual({})
    expect(panelOpenPatch(onWork, false, false, false)).toEqual({ panelTab: 'preview' })
    // Preview is in the main view, so it is not free: the panel opens on Artifacts, not on Work.
    expect(panelOpenPatch({ ...DEFAULT_LAYOUT, mainView: 'preview', panelTab: 'preview' }, false, false, true)).toEqual({ panelTab: 'artifacts' })
  })
})
