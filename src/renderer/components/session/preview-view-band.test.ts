import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { DEFAULT_GRID_SPEC, type GridSpec } from '../../../shared/layout-grid'
import { click, installPanelGlobals, layOut, mountPanel, press, removePanelGlobals, resizePanel, settle, shownWidth, storeView, storedView, type, type PanelHarness } from './preview-panel-harness'

// THE VIEW BAND in the real panel, held as DashboardView holds it: one panel, not mounted again when
// the lane changes. The band's open state and a width being typed are the panel's own, so a lane
// change has to close the one and drop the other.

let panel: PanelHarness
let undo: () => void
let calls: string[]
let specs: GridSpec[]
let apps: Record<string, { id: string; title: string; url: string }[]>
const LANES = { a: { reserved: 1423 }, b: { reserved: 1424 } }
const q = <T extends Element = HTMLElement>(sel: string) => panel.host.querySelector<T>(sel)
const all = (sel: string) => [...panel.host.querySelectorAll<HTMLElement>(sel)]
const band = () => q('[data-preview-view-band]')
const viewBtn = () => q<HTMLButtonElement>('[data-preview-view]')!
const seg = (section: string, label: string) => all(`[data-view-section="${section}"] [role="radio"]`).find((b) => b.textContent === label)!
const on = (section: string) => all(`[data-view-section="${section}"] [role="radio"][aria-checked="true"]`).map((b) => b.textContent)
const line = (section: string) => q(`[data-view-section="${section}"] [data-view-line]`)?.textContent ?? null
const field = () => q<HTMLInputElement>('[data-preview-custom-width]')
const rotate = () => q<HTMLButtonElement>('[data-preview-rotate]')!
const frameW = () => q<HTMLIFrameElement>('iframe')!.style.width
const OVERLAYS = (over: { gridOn?: boolean; redOn?: boolean; savedTo?: string | null; unit?: 'px' | 'rem' } = {}) => ({
  grid: { on: over.gridOn ?? false, spec: DEFAULT_GRID_SPEC, savedTo: over.savedTo ?? null }, onGridToggle: () => { calls.push('grid') }, onGridSpecChange: (s: GridSpec) => { specs.push(s) },
  redlines: { on: over.redOn ?? false, unit: over.unit ?? 'px' as const, savedTo: over.savedTo ?? null }, onRedlinesToggle: () => { calls.push('redlines') }, onRedlineUnitChange: (u: 'px' | 'rem') => { calls.push(`unit ${u}`) },
})

beforeEach(() => {
  calls = []; specs = []; apps = {}
  installPanelGlobals({
    previewCdpTargets: async (t: string) => ({ port: t in apps ? 9333 : null, targets: apps[t] ?? [] }),
    previewCdpAttach: async () => ({ ok: true }), previewCdpDetach: () => {},
    onPreviewCdpDetached: () => () => {}, onPreviewCdpFrame: (cb: (f: { data: string; cssWidth: number; cssHeight: number }) => void) => { setTimeout(() => cb({ data: '', cssWidth: 900, cssHeight: 620 }), 30); return () => {} },
    previewInspectSetVisible: () => {}, previewInspectOpen: async () => {}, previewInspectClose: () => {}, previewInspectSetBounds: () => {}, previewInspectConfigure: () => {},
  })
  undo = layOut({ w: 426, h: 535 })
})
afterEach(() => { panel.unmount(); undo(); removePanelGlobals() })

describe('opening and closing', () => {
  it('the button opens and closes it, and says so', async () => {
    panel = await mountPanel(LANES, 'a')
    expect(band()).toBeNull()
    expect(viewBtn().getAttribute('aria-expanded')).toBe('false')
    await click(viewBtn())
    expect(band()).not.toBeNull()
    expect([viewBtn().getAttribute('aria-expanded'), viewBtn().querySelector('svg')!.getAttribute('data-toolbar-icon')]).toEqual(['true', 'caret-up'])
    await click(viewBtn())
    expect(band()).toBeNull()
  })

  it('Escape inside it closes it and gives the focus back to the button', async () => {
    panel = await mountPanel(LANES, 'a')
    await click(viewBtn())
    seg('Width', '768').focus()
    await press(document.activeElement!, 'Escape')
    expect(band()).toBeNull()
    expect(document.activeElement).toBe(viewBtn())
  })

  // Review #6494 P2: closing moves the focus to the View button, and the width field applied its
  // text when it lost the focus.
  it('Escape drops a width that was typed, or that Custom started from, and applies nothing', async () => {
    storeView('b', { width: 900 })
    panel = await mountPanel(LANES, 'a')
    for (const typed of ['500', null]) {
      await click(viewBtn())
      await click(seg('Width', 'Custom'))
      field()!.focus()
      if (typed) await type(field()!, typed)
      await press(field()!, 'Escape')
      expect([band(), document.activeElement === viewBtn(), storedView('a')?.width ?? 'fit', frameW()], String(typed)).toEqual([null, true, 'fit', '100%'])
    }
    // On a stored custom width the first Escape puts the number back, and the second closes.
    await panel.setLane('b')
    await click(viewBtn())
    field()!.focus()
    await type(field()!, '500')
    await press(field()!, 'Escape')
    expect([band() !== null, field()!.value, storedView('b')!.width]).toEqual([true, '900', 900])
    await press(field()!, 'Escape')
    expect([band(), storedView('b')!.width]).toEqual([null, 900])
  })

  it('a click in the page leaves it open', async () => {
    panel = await mountPanel(LANES, 'a')
    await click(viewBtn())
    await click(q('[data-preview-stage]')!)
    for (const t of ['mousedown', 'mouseup']) q('iframe')!.dispatchEvent(new MouseEvent(t, { bubbles: true }))
    await settle()
    expect(band()).not.toBeNull()
    // Escape outside it is not its own either.
    await press(viewBtn(), 'Escape')
    expect(band()).not.toBeNull()
  })

  it('a lane change closes it, and the next lane opens on its own values', async () => {
    storeView('a', { width: 768 })
    storeView('b', { width: 375 })
    panel = await mountPanel(LANES, 'a')
    await click(viewBtn())
    expect(on('Width')).toEqual(['768'])
    await panel.setLane('b')
    expect(band()).toBeNull()
    await click(viewBtn())
    expect(on('Width')).toEqual(['375'])
    expect(line('Width')).toBe('375 × 667 · saved for this\u00a0lane')
    await panel.setLane('a')
    expect(band()).toBeNull()
  })

  it('takes at most 60% of the Preview and scrolls inside, at 360 px in a 400 px tall panel', async () => {
    undo(); undo = layOut({ w: 360, h: 400 })
    panel = await mountPanel(LANES, 'a', OVERLAYS({ gridOn: true, redOn: true }))
    await resizePanel(360)
    await click(viewBtn())
    expect([band()!.style.maxHeight, band()!.style.overflowY, band()!.style.flexShrink]).toEqual(['60%', 'auto', '0'])
    // A child of the panel's root, whose height is the Preview's: the 60% is of that.
    expect(band()!.parentElement!.style.display).toBe('contents')
    expect(band()!.parentElement!.parentElement).toBe(q('[data-preview-panel]'))
    expect(q<HTMLElement>('[data-preview-panel]')!.style.height).toBe('100%')
    // The page keeps the rest and may shrink.
    expect(all('[data-view-section]').map((s) => s.dataset.viewSection)).toEqual(['Width', 'Grid', 'Redlines'])
  })
})

describe('Width', () => {
  it('a preset sets the page\'s width and is saved for the lane', async () => {
    panel = await mountPanel(LANES, 'a')
    await click(viewBtn())
    expect(on('Width')).toEqual(['Fit'])
    expect(line('Width')).toBe('Fit to the panel · saved for this\u00a0lane')
    await click(seg('Width', '768'))
    expect([on('Width'), frameW(), storedView('a')!.width]).toEqual([['768'], '768px', 768])
    // 768 in a 426 px page area is scaled down, and the bar's readout says the same.
    expect(line('Width')).toBe('768 × 1024 at 55% · saved for this\u00a0lane')
  })

  it('Left and Right move the choice, as one tab stop', async () => {
    panel = await mountPanel(LANES, 'a')
    await click(viewBtn())
    expect(all('[data-view-section="Width"] [role="radio"]').map((b) => b.tabIndex)).toEqual([0, -1, -1, -1, -1])
    await press(seg('Width', 'Fit'), 'ArrowRight')
    expect(on('Width')).toEqual(['375'])
    await press(seg('Width', '375'), 'ArrowLeft')
    expect(on('Width')).toEqual(['Fit'])
  })

  // Review #6494 P6: the focus went to the field and then to the Custom segment, the field applied
  // its unchanged 1280 on losing it, and the choice was 1280 again.
  it('Right from 1280 reaches Custom with the focus in its field, and Left from Fit too', async () => {
    panel = await mountPanel(LANES, 'a')
    await click(viewBtn())
    await click(seg('Width', '1280'))
    seg('Width', '1280').focus()
    await press(seg('Width', '1280'), 'ArrowRight')
    await settle()
    expect([on('Width'), document.activeElement === field(), field()!.value, storedView('a')!.width]).toEqual([['Custom'], true, '1280', 1280])
    // Typed over and applied from there.
    await type(field()!, '1000')
    await press(field()!, 'Enter')
    expect([on('Width'), storedView('a')!.width]).toEqual([['Custom'], 1000])
    // Right from Custom goes round to Fit, and Left from Fit back to Custom.
    seg('Width', 'Custom').focus()
    await press(seg('Width', 'Custom'), 'ArrowRight')
    await settle()
    expect([on('Width'), document.activeElement === seg('Width', 'Fit')]).toEqual([['Fit'], true])
    await press(seg('Width', 'Fit'), 'ArrowLeft')
    await settle()
    expect([on('Width'), document.activeElement === field(), storedView('a')!.width]).toEqual([['Custom'], true, 'fit'])
  })

  it('Custom takes a width from 240 to 3840 on Enter or on leaving the field', async () => {
    panel = await mountPanel(LANES, 'a')
    await click(viewBtn())
    expect(field()).toBeNull()
    await click(seg('Width', 'Custom'))
    // It starts from the width the page has, and nothing is applied yet.
    expect([field()!.value, on('Width'), storedView('a')?.width ?? 'fit']).toEqual(['426', ['Custom'], 'fit'])
    await type(field()!, '900')
    await press(field()!, 'Enter')
    expect([frameW(), storedView('a')!.width, shownWidth(panel.host)]).toEqual(['900px', 900, '900'])
    expect(line('Width')).toBe('900 px wide at 47% · saved for this\u00a0lane')
    await type(field()!, '1000')
    await click(seg('Width', 'Custom'))
    field()!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    await settle()
    expect(storedView('a')!.width).toBe(1000)
  })

  it('an invalid width is put back and marked until the next edit', async () => {
    storeView('a', { width: 900 })
    panel = await mountPanel(LANES, 'a')
    await click(viewBtn())
    expect([on('Width'), field()!.value]).toEqual([['Custom'], '900'])
    for (const bad of ['abc', '100', '99999', '768.5', '']) {
      await type(field()!, bad)
      await press(field()!, 'Enter')
      expect([field()!.value, field()!.getAttribute('aria-invalid'), field()!.style.border.includes('var(--color-error)'), storedView('a')!.width], bad).toEqual(['900', 'true', true, 900])
    }
    await type(field()!, '9')
    expect(field()!.getAttribute('aria-invalid')).toBe('false')
  })

  it('a width being typed is not carried to another lane', async () => {
    panel = await mountPanel(LANES, 'a')
    await click(viewBtn())
    await click(seg('Width', 'Custom'))
    await type(field()!, '1111')
    await panel.setLane('b')
    await click(viewBtn())
    expect([field(), on('Width'), storedView('b')?.width ?? 'fit', storedView('a')?.width ?? 'fit']).toEqual([null, ['Fit'], 'fit', 'fit'])
  })

  // Review #6494 P1: a suspended lane's cover takes the focus in the same commit that shows the lane.
  // The width field lost the focus while the band still stood open, and applied its text to that lane.
  it('a width typed without Enter is not stored for a suspended lane whose cover takes the focus', async () => {
    storeView('b', { width: 375 })
    panel = await mountPanel({ ...LANES, b: { ...LANES.b, suspended: true } }, 'a')
    await click(viewBtn())
    await click(seg('Width', 'Custom'))
    field()!.focus()
    await type(field()!, '500')
    expect(document.activeElement).toBe(field())
    await panel.setLane('b')
    expect((document.activeElement as HTMLElement).dataset.laneCover).toBe('b')
    expect([band(), storedView('b')!.width, storedView('a')?.width ?? 'fit', frameW()]).toEqual([null, 375, 'fit', '375px'])
    // And lane A has not kept it either: it was never applied.
    await panel.setLane('a')
    await click(viewBtn())
    expect([field(), on('Width')]).toEqual([null, ['Fit']])
  })

  it('nor is a grid field\'s typed value, or anything else in the band', async () => {
    panel = await mountPanel({ ...LANES, b: { ...LANES.b, suspended: true } }, 'a', OVERLAYS({ gridOn: true, redOn: true, savedTo: 'gridapp' }))
    await click(viewBtn())
    const input = q<HTMLInputElement>('[data-grid-settings] input')!
    input.focus()
    await type(input, '7')
    await panel.setLane('b')
    expect((document.activeElement as HTMLElement).dataset.laneCover).toBe('b')
    expect([band(), specs, calls]).toEqual([null, [], []])
  })

  it('a custom width survives a window reload, and a preset stored before this change still loads', async () => {
    panel = await mountPanel(LANES, 'a')
    await click(viewBtn())
    await click(seg('Width', 'Custom'))
    await type(field()!, '1440')
    await press(field()!, 'Enter')
    const stored = localStorage.getItem('operator.sessionLayouts')!
    panel.unmount()
    // The store as a reload finds it, with lane B as an older release wrote it.
    const layouts = JSON.parse(stored)
    layouts.b = { ...layouts.a, preview: { width: 375, mode: 'interact', source: 'web' } }
    localStorage.setItem('operator.sessionLayouts', JSON.stringify(layouts))
    panel = await mountPanel(LANES, 'a')
    expect([frameW(), shownWidth(panel.host)]).toEqual(['1440px', '1440'])
    await panel.setLane('b')
    expect([frameW(), shownWidth(panel.host)]).toEqual(['375px', '375'])
  })

  it('a stored width that is out of range or not a number is Fit', async () => {
    for (const bad of [99999, 12, 'wide', 768.5, null]) {
      localStorage.setItem('operator.sessionLayouts', JSON.stringify({ a: { mainView: 'terminal', panelTab: 'app-preview', panelOpen: true, preview: { width: bad, mode: 'interact', source: 'web' } } }))
      panel = await mountPanel(LANES, 'a')
      expect([shownWidth(panel.host), frameW()], String(bad)).toEqual(['Fit', '100%'])
      panel.unmount()
    }
    panel = await mountPanel(LANES, 'a')
  })
})

describe('Rotate', () => {
  it('turns a preset to its other side, and another preset is never rotated', async () => {
    panel = await mountPanel(LANES, 'a')
    await click(viewBtn())
    await click(seg('Width', '768'))
    expect(rotate().getAttribute('aria-disabled')).toBe('false')
    await click(rotate())
    expect([frameW(), shownWidth(panel.host), rotate().getAttribute('aria-pressed')]).toEqual(['1024px', '768 rotated', 'true'])
    expect(line('Width')).toBe('1024 × 768 at 42% · saved for this\u00a0lane')
    expect(on('Width')).toEqual(['768'])
    await click(seg('Width', '1280'))
    expect([frameW(), shownWidth(panel.host), storedView('a')!.rotated ?? false]).toEqual(['1280px', '1280', false])
    await click(rotate()); await click(rotate())
    expect(frameW()).toBe('1280px')
  })

  it('is disabled for Fit and for Custom, and says why', async () => {
    panel = await mountPanel(LANES, 'a')
    await click(viewBtn())
    const off = () => [rotate().getAttribute('aria-disabled'), rotate().title, rotate().style.color]
    expect(off()).toEqual(['true', 'Rotate (choose 375, 768 or 1280 first)', 'var(--border)'])
    await click(rotate())
    expect(storedView('a')?.rotated).toBeFalsy()
    await click(seg('Width', '375')); await click(rotate())
    expect(frameW()).toBe('667px')
    // Custom after a rotated preset: the rotation is dropped with the preset.
    await click(seg('Width', 'Custom'))
    await type(field()!, '900')
    await press(field()!, 'Enter')
    expect([frameW(), storedView('a')!.rotated ?? false, off()[0]]).toEqual(['900px', false, 'true'])
    await click(seg('Width', 'Fit'))
    expect([frameW(), off()[0]]).toEqual(['100%', 'true'])
  })

  it('a rotated preset is the lane\'s, not the next lane\'s', async () => {
    storeView('b', { width: 768 })
    panel = await mountPanel(LANES, 'a')
    await click(viewBtn())
    await click(seg('Width', '768')); await click(rotate())
    await panel.setLane('b')
    expect([frameW(), shownWidth(panel.host)]).toEqual(['768px', '768'])
    await panel.setLane('a')
    expect([frameW(), shownWidth(panel.host)]).toEqual(['1024px', '768 rotated'])
  })
})

describe('Grid and Redlines', () => {
  it('the switches are the toolbar\'s Grid and Redlines', async () => {
    panel = await mountPanel(LANES, 'a', OVERLAYS())
    await resizePanel(603)
    await click(viewBtn())
    const sw = (name: string) => q<HTMLButtonElement>(`[data-view-switch="${name}"]`)!
    expect([sw('Grid').getAttribute('aria-checked'), sw('Redlines').getAttribute('aria-checked')]).toEqual(['false', 'false'])
    await click(sw('Grid')); await click(sw('Redlines'))
    await click(all('[data-preview-row="tools"] button').find((b) => b.textContent === 'Grid')!)
    expect(calls).toEqual(['grid', 'redlines', 'grid'])
    // Off: no settings and no unit.
    expect([q('[data-grid-settings]'), seg('Redlines', 'rem')]).toEqual([null, undefined])
  })

  it('the grid\'s settings are in the band while the grid is on, and there is no settings caret or band of their own', async () => {
    panel = await mountPanel(LANES, 'a', OVERLAYS({ gridOn: true, savedTo: 'gridapp' }))
    await resizePanel(603)
    expect(q('[data-grid-settings]')).toBeNull()
    expect(q('button[aria-label="Grid settings"]')).toBeNull()
    await click(viewBtn())
    const settings = q('[data-grid-settings]')!
    expect(settings.closest('[data-view-section]')!.getAttribute('data-view-section')).toBe('Grid')
    expect(q('[data-grid-saved]')!.textContent).toBe('· saved to\u00a0gridapp')
    expect([...settings.querySelectorAll('button')].some((b) => b.textContent === 'Done')).toBe(false)
    await click([...settings.querySelectorAll('button')].find((b) => b.textContent === '8')!)
    expect(specs.map((s) => s.preset)).toEqual(['8'])
  })

  it('with no project the settings are edited all the same, and the line says they are not saved', async () => {
    panel = await mountPanel(LANES, 'a', OVERLAYS({ gridOn: true, redOn: true, savedTo: null }))
    await click(viewBtn())
    expect(q('[data-grid-saved]')!.textContent).toBe('· not saved: this lane has no\u00a0project')
    expect(line('Redlines')).toBe('Saved for this\u00a0lane · unit not saved: this lane has no\u00a0project')
    await click([...q('[data-grid-settings]')!.querySelectorAll('button')].find((b) => b.textContent === '12')!)
    await click(seg('Redlines', 'rem'))
    expect([specs.map((s) => s.preset), calls]).toEqual([['12'], ['unit rem']])
    expect(panel.host.textContent).not.toMatch(/\bsession\b/i)
  })

  it('the redline unit is px or rem, saved with the project', async () => {
    panel = await mountPanel(LANES, 'a', OVERLAYS({ redOn: true, savedTo: 'gridapp', unit: 'rem' }))
    await click(viewBtn())
    expect(on('Redlines')).toEqual(['rem'])
    expect(line('Redlines')).toBe('Saved for this\u00a0lane · unit saved to\u00a0gridapp')
    await click(seg('Redlines', 'px'))
    expect(calls).toEqual(['unit px'])
  })
})

describe('with no page, and on the Electron source', () => {
  it('with no page everything works and the lines say when it applies', async () => {
    removePanelGlobals()
    installPanelGlobals({ previewCdpTargets: async () => ({ port: null, targets: [] }), onPreviewCdpDetached: () => () => {}, onPreviewCdpFrame: () => () => {}, previewInspectSetVisible: () => {}, previewInspectClose: () => {} }, () => false)
    panel = await mountPanel(LANES, 'a', OVERLAYS({ gridOn: true, redOn: true }))
    await settle()
    expect(viewBtn().getAttribute('aria-disabled')).toBeNull()
    await click(viewBtn())
    expect([line('Width'), line('Grid'), line('Redlines')]).toEqual(Array(3).fill('Applies when a page is loaded'))
    expect(q('[data-grid-saved]')!.textContent).toBe('· applies when a page is\u00a0loaded')
    await click(seg('Width', '768')); await click(rotate())
    await click(q('[data-view-switch="Grid"]')!); await click(seg('Redlines', 'rem'))
    await click([...q('[data-grid-settings]')!.querySelectorAll('button')].find((b) => b.textContent === '4')!)
    expect([storedView('a')!.width, storedView('a')!.rotated, calls, specs.length]).toEqual([768, true, ['grid', 'unit rem'], 1])
  })

  it('on the Electron source the Width line reads the window\'s size and has no controls', async () => {
    apps = { 't-a': [{ id: 'w1', title: 'Grid app', url: 'app://x' }] }
    storeView('a', { source: 'electron', width: 768 })
    panel = await mountPanel(LANES, 'a', OVERLAYS())
    await new Promise((r) => setTimeout(r, 60)); await settle()
    await click(viewBtn())
    expect(line('Width')).toBe('Set by the app window: 900 × 620')
    expect(all('[data-view-section="Width"] button, [data-view-section="Width"] input')).toEqual([])
    // The lane's own width is kept for the web source.
    expect(storedView('a')!.width).toBe(768)
    expect(all('[data-view-switch]').length).toBe(2)
  })
})
