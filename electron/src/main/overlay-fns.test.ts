import { describe, it, expect } from 'vitest'
import { OVERLAY_FNS_JS } from './overlay-fns'
import { layoutGrid, gridInk, DEFAULT_GRID_SPEC } from '../../../src/shared/layout-grid'
import { measureBetween, formatPx, formatMeasure, placeChip, describeRelation } from '../../../src/shared/redlines'

type Fns = {
  layoutGrid: typeof layoutGrid; gridInk: typeof gridInk; measureBetween: typeof measureBetween; formatPx: typeof formatPx; formatMeasure: typeof formatMeasure; placeChip: typeof placeChip
  describeRelation: typeof describeRelation
}

// The page gets these functions as SOURCE. A function that reached for an import or a module
// constant would compile here and throw inside the page, where nobody would see it.
describe('OVERLAY_FNS_JS', () => {
  it('defines working copies of the renderer\'s functions in a page that has nothing else', () => {
    const page: { __operatorOverlayFns?: Fns } = {}
    new Function('window', OVERLAY_FNS_JS)(page)
    const fns = page.__operatorOverlayFns!
    const spec = { ...DEFAULT_GRID_SPEC, preset: 'custom' as const, maxWidth: 1200 }
    expect(fns.layoutGrid(spec, 1280)).toEqual(layoutGrid(spec, 1280))
    const colored = { ...spec, color: '#3e63dd', fill: 30 as const }
    expect(fns.gridInk(colored, '#ff5f56')).toEqual(gridInk(colored, '#ff5f56'))
    expect(fns.gridInk(DEFAULT_GRID_SPEC, '#ff5f56')).toEqual(gridInk(DEFAULT_GRID_SPEC, '#ff5f56'))
    const a = { left: 0, top: 0, right: 100, bottom: 50 }
    const b = { left: 130, top: 80, right: 200, bottom: 120 }
    expect(fns.measureBetween(a, b)).toEqual(measureBetween(a, b))
    expect(fns.formatPx(12.5)).toBe(formatPx(12.5))
    expect([fns.formatMeasure(24, 'rem', 16), fns.formatMeasure(12.5, 'px', 16)]).toEqual(['1.50 rem', '12.5'])
    const seg = { x1: 0, y1: 2, x2: 40, y2: 2, value: 40 }
    expect(fns.placeChip(seg, 30, 14, 800, 600)).toEqual(placeChip(seg, 30, 14, 800, 600))
    expect(fns.describeRelation(b, a, 'Header')).toBe(describeRelation(b, a, 'Header'))
  })
})
