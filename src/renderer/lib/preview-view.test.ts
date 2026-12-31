import { describe, it, expect } from 'vitest'
import { coerceRedlineUnit, customStart, pageWidth, parseCustomWidth, widthChoice, widthLine, NO_PAGE_LINE } from './preview-view'
import { coerceLayouts, coercePreviewWidth } from './session-layout'

describe('the stored width', () => {
  it('is Fit, or a whole number from 240 to 3840', () => {
    expect([375, 768, 1280, 240, 3840, 900].map(coercePreviewWidth)).toEqual([375, 768, 1280, 240, 3840, 900])
    expect(['fit', 239, 3841, 0, -768, 768.5, '768', 'wide', null, undefined, NaN, Infinity, {}].map(coercePreviewWidth)).toEqual(Array(13).fill('fit'))
  })

  it('an older store with 375 loads, a custom width loads, and a bad one becomes Fit', () => {
    const load = (preview: unknown) => coerceLayouts({ s: { mainView: 'terminal', panelTab: 'app-preview', panelOpen: true, preview } }).s.preview
    expect(load({ width: 375, mode: 'interact', source: 'web' })).toEqual({ width: 375, mode: 'interact', source: 'web' })
    expect(load({ width: 900 }).width).toBe(900)
    expect(load({ width: 99999 }).width).toBe('fit')
    expect(load({ width: 'big' }).width).toBe('fit')
    // Rotated is kept for a preset only.
    expect(load({ width: 768, rotated: true })).toMatchObject({ width: 768, rotated: true })
    expect(load({ width: 900, rotated: true }).rotated).toBeUndefined()
    expect(load({ width: 'fit', rotated: true }).rotated).toBeUndefined()
    expect(load({ width: 768, rotated: 'yes' }).rotated).toBeUndefined()
  })
})

describe('the width of the page', () => {
  it('is the chosen width, or a rotated preset\'s other side', () => {
    expect(pageWidth({ width: 'fit' })).toBe('fit')
    expect(pageWidth({ width: 768 })).toBe(768)
    expect(pageWidth({ width: 768, rotated: true })).toBe(1024)
    expect(pageWidth({ width: 375, rotated: true })).toBe(667)
    expect(pageWidth({ width: 1280, rotated: true })).toBe(800)
    // Not a preset: nothing to rotate to.
    expect(pageWidth({ width: 900, rotated: true })).toBe(900)
  })

  it('names the segment that is on', () => {
    expect([{ width: 'fit' as const }, { width: 375 }, { width: 1280 }, { width: 900 }].map(widthChoice)).toEqual(['fit', 375, 1280, 'custom'])
  })

  it('a typed width is whole px from 240 to 3840', () => {
    expect(['240', ' 900 ', '3840'].map(parseCustomWidth)).toEqual([240, 900, 3840])
    expect(['239', '3841', '', 'abc', '768.5', '1e3', '-500', '900px', '0900000'].map(parseCustomWidth)).toEqual(Array(9).fill(null))
  })

  it('Custom starts from the width the page has', () => {
    expect(customStart({ width: 768 }, 400)).toBe(768)
    expect(customStart({ width: 768, rotated: true }, 400)).toBe(1024)
    expect(customStart({ width: 'fit' }, 412.4)).toBe(412)
    expect(customStart({ width: 'fit' }, 100)).toBe(240)
    expect(customStart({ width: 'fit' }, 0)).toBe(1024)
  })
})

describe('the line under Width', () => {
  const line = (over: Partial<Parameters<typeof widthLine>[0]>) => widthLine({ view: { width: 'fit' }, scale: 1, pageUp: true, appWindow: null, ...over })
  it('says the result and where it is saved', () => {
    expect(line({})).toBe('Fit to the panel · saved for this\u00a0lane')
    expect(line({ view: { width: 768 }, scale: 0.553 })).toBe('768 × 1024 at 55% · saved for this\u00a0lane')
    expect(line({ view: { width: 768, rotated: true }, scale: 0.4 })).toBe('1024 × 768 at 40% · saved for this\u00a0lane')
    expect(line({ view: { width: 375 } })).toBe('375 × 667 · saved for this\u00a0lane')
    expect(line({ view: { width: 900 }, scale: 0.47 })).toBe('900 px wide at 47% · saved for this\u00a0lane')
  })
  it('with no page, and on the Electron source', () => {
    expect(line({ pageUp: false, view: { width: 768 } })).toBe(NO_PAGE_LINE)
    expect(line({ appWindow: { w: 900.4, h: 620 } })).toBe('Set by the app window: 900 × 620')
    expect(line({ appWindow: { w: 0, h: 0 }, pageUp: false })).toBe('Set by the app window')
  })
})

describe('the redline unit', () => {
  it('is px unless rem was stored', () => {
    expect(['rem', 'px', 'em', undefined, 3].map(coerceRedlineUnit)).toEqual(['rem', 'px', 'px', 'px', 'px'])
  })
})
