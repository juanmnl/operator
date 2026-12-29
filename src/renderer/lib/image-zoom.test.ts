import { describe, it, expect } from 'vitest'
import {
  FIT_VIEW, fitScale, maxScale, minScale, normalised, panBy, percentText, placed, scaleOf,
  steppedScale, toggledFit, wheelFactor, zoomAt, zoomBy, type Box, type ImageView, type Size,
} from './image-zoom'

const box: Box = { w: 600, h: 400, pad: 12 }
const wide: Size = { w: 2000, h: 1000 }
const icon: Size = { w: 16, h: 16 }
const huge: Size = { w: 10000, h: 10000 }

/** The image point (in image pixels) drawn at a point of the box. */
const under = (view: ImageView, img: Size, b: Box, at: { x: number; y: number }) => {
  const p = placed(view, img, b)
  return { x: (at.x - p.x) / p.scale, y: (at.y - p.y) / p.scale }
}

describe('the fit', () => {
  it('shows the whole image inside the margin and centres it', () => {
    expect(fitScale(wide, box)).toBeCloseTo(0.288)
    const p = placed(FIT_VIEW, wide, box)
    expect(p).toMatchObject({ x: 12, y: 56, w: 576, h: 288, panX: false, panY: false })
  })

  it('never enlarges a small image', () => {
    expect(fitScale(icon, box)).toBe(1)
    expect(placed(FIT_VIEW, icon, box)).toMatchObject({ x: 292, y: 192, w: 16, h: 16 })
  })

  it('is 1 while a size is unknown', () => {
    expect(fitScale({ w: 0, h: 0 }, box)).toBe(1)
    expect(fitScale(wide, { w: 0, h: 0 })).toBe(1)
  })
})

describe('the limits of the scale', () => {
  it('is 800% at most, and up to 3200% for an image that small', () => {
    expect(maxScale(wide)).toBe(8)
    expect(maxScale(huge)).toBe(8)
    expect(maxScale(icon)).toBe(32)
    expect(maxScale({ w: 256, h: 100 })).toBe(16)
  })

  it('goes down to the fit, or to 10% when the fit is larger', () => {
    expect(minScale(huge, box)).toBeCloseTo(0.0376)
    expect(minScale(icon, box)).toBe(0.1)
  })

  it('a stored scale outside the limits is drawn at the limit', () => {
    expect(scaleOf({ mode: 'free', scale: 99, cx: 0.5, cy: 0.5 }, wide, box)).toBe(8)
    expect(scaleOf({ mode: 'free', scale: 0.0001, cx: 0.5, cy: 0.5 }, wide, box)).toBe(0.1)
  })
})

describe('zooming toward a point', () => {
  it('keeps the image point under the pointer where it is', () => {
    const at = { x: 450, y: 120 }
    const before = under(FIT_VIEW, wide, box, at)
    const next = zoomAt(FIT_VIEW, wide, box, 2, at)
    const after = under(next, wide, box, at)
    expect(after.x).toBeCloseTo(before.x, 6)
    expect(after.y).toBeCloseTo(before.y, 6)
    expect(scaleOf(next, wide, box)).toBe(2)
  })

  it('zooming in and back out about one point returns to the same placement', () => {
    const at = { x: 100, y: 300 }
    const a = zoomAt(FIT_VIEW, wide, box, 1, at)
    const b = zoomAt(a, wide, box, 4, at)
    const c = zoomAt(b, wide, box, 1, at)
    expect(placed(c, wide, box).x).toBeCloseTo(placed(a, wide, box).x, 6)
    expect(placed(c, wide, box).y).toBeCloseTo(placed(a, wide, box).y, 6)
  })

  it('with the pointer beside the image, the nearest edge is the anchor', () => {
    // At the fit the image starts at y 56: a pointer at y 5 is above it.
    const next = zoomAt(FIT_VIEW, wide, box, 1, { x: 300, y: 5 })
    expect(placed(next, wide, box).y).toBe(0)
  })

  it('stops at the limits and returns the same view when nothing changes', () => {
    const top = zoomAt(FIT_VIEW, wide, box, 50, { x: 300, y: 200 })
    expect(scaleOf(top, wide, box)).toBe(8)
    expect(zoomAt(top, wide, box, 50, { x: 300, y: 200 })).toBe(top)
  })

  it('zoomBy works about the middle of the box', () => {
    const next = zoomBy(FIT_VIEW, wide, box, 2)
    const mid = under(next, wide, box, { x: 300, y: 200 })
    expect(mid.x).toBeCloseTo(1000, 6)
    expect(mid.y).toBeCloseTo(500, 6)
  })
})

describe('moving the image', () => {
  const at100 = zoomAt(FIT_VIEW, wide, box, 1, { x: 300, y: 200 })

  it('moves by the pixels dragged', () => {
    const from = placed(at100, wide, box)
    const to = placed(panBy(at100, wide, box, -40, 25), wide, box)
    expect(to.x).toBeCloseTo(from.x - 40, 6)
    expect(to.y).toBeCloseTo(from.y + 25, 6)
  })

  it('an edge of the image stops at the edge of the box: it cannot be dragged out of view', () => {
    for (const [dx, dy] of [[1e6, 1e6], [-1e6, -1e6], [1e6, -1e6], [-1e6, 1e6]] as const) {
      const p = placed(panBy(at100, wide, box, dx, dy), wide, box)
      expect(p.x).toBeLessThanOrEqual(0)
      expect(p.y).toBeLessThanOrEqual(0)
      expect(p.x + p.w).toBeGreaterThanOrEqual(box.w)
      expect(p.y + p.h).toBeGreaterThanOrEqual(box.h)
    }
  })

  it('an axis on which the image is smaller than the box stays centred', () => {
    // 2000 x 1000 at 30% is 600 x 300: as wide as the box, shorter than it.
    const v = zoomAt(FIT_VIEW, wide, box, 0.35, { x: 300, y: 200 })
    const p = placed(panBy(v, wide, box, 500, 500), wide, box)
    expect(p.panY).toBe(false)
    expect(p.y).toBeCloseTo((400 - 350) / 2, 6)
    expect(p.x).toBe(0)
  })

  it('the fitted image does not move, and the view is the same object', () => {
    expect(panBy(FIT_VIEW, wide, box, 50, 50)).toBe(FIT_VIEW)
  })

  it('at a limit, a further move in that direction returns the same view', () => {
    const edge = panBy(at100, wide, box, 1e6, 0)
    expect(panBy(edge, wide, box, 10, 0)).toBe(edge)
  })
})

describe('a resize', () => {
  it('the fit follows the box', () => {
    expect(placed(FIT_VIEW, wide, { w: 300, h: 400, pad: 12 }).w).toBe(276)
  })

  it('a free view keeps its scale and the image point at the middle', () => {
    const v = panBy(zoomAt(FIT_VIEW, wide, box, 2, { x: 300, y: 200 }), wide, box, -300, -100)
    const mid = under(v, wide, box, { x: 300, y: 200 })
    const small: Box = { w: 320, h: 240, pad: 12 }
    const after = normalised(v, wide, small)
    expect(scaleOf(after, wide, small)).toBe(2)
    const mid2 = under(after, wide, small, { x: 160, y: 120 })
    expect(mid2.x).toBeCloseTo(mid.x, 6)
    expect(mid2.y).toBeCloseTo(mid.y, 6)
  })

  it('a box that grew past the image brings it back to the centre of that axis', () => {
    const v = panBy(zoomAt(FIT_VIEW, wide, box, 0.5, { x: 300, y: 200 }), wide, box, -1e6, 0)
    const big: Box = { w: 1600, h: 900, pad: 12 }
    const p = placed(normalised(v, wide, big), wide, big)
    expect(p.x).toBe(300)
    expect(p.panX).toBe(false)
  })

  it('a new image size under the same view keeps the picture covering the box', () => {
    const v = panBy(zoomAt(FIT_VIEW, wide, box, 1, { x: 300, y: 200 }), wide, box, -1e6, -1e6)
    const smaller: Size = { w: 900, h: 700 }
    const p = placed(normalised(v, smaller, box), smaller, box)
    expect(p.x + p.w).toBeGreaterThanOrEqual(box.w)
    expect(p.y + p.h).toBeGreaterThanOrEqual(box.h)
  })
})

describe('steps, the double-click and the readout', () => {
  it('the buttons move through fixed steps inside the limits', () => {
    expect(steppedScale(0.288, 1, wide, box)).toBe(0.33)
    expect(steppedScale(1, 1, wide, box)).toBe(1.5)
    expect(steppedScale(1, -1, wide, box)).toBe(0.75)
    expect(steppedScale(8, 1, wide, box)).toBe(8)
    expect(steppedScale(0.1, -1, wide, box)).toBe(0.1)
    expect(steppedScale(0.05, -1, huge, box)).toBeCloseTo(0.0376)
  })

  it('a double-click goes from the fit to 100% at the pointer, and from anything else to the fit', () => {
    const at = { x: 400, y: 150 }
    const before = under(FIT_VIEW, wide, box, at)
    const v = toggledFit(FIT_VIEW, wide, box, at)
    expect(scaleOf(v, wide, box)).toBe(1)
    expect(under(v, wide, box, at).x).toBeCloseTo(before.x, 6)
    expect(toggledFit(v, wide, box, at)).toBe(FIT_VIEW)
    expect(toggledFit(zoomBy(v, wide, box, 3), wide, box, at)).toBe(FIT_VIEW)
  })

  it('an image shown whole at 100% stays as it is', () => {
    expect(toggledFit(FIT_VIEW, icon, box, { x: 300, y: 200 })).toBe(FIT_VIEW)
  })

  it('the percentage is whole, with one decimal under 10%', () => {
    expect(percentText(0.288)).toBe('29%')
    expect(percentText(1)).toBe('100%')
    expect(percentText(0.0376)).toBe('3.8%')
    expect(percentText(32)).toBe('3200%')
    expect(percentText(0)).toBe('')
  })

  it('a pinch is stronger per unit than a wheel notch, and one event is bounded', () => {
    expect(wheelFactor(-10, true)).toBeCloseTo(Math.exp(0.1))
    expect(wheelFactor(-100, false)).toBeCloseTo(Math.exp(0.2))
    expect(wheelFactor(-1e9, false)).toBeCloseTo(Math.exp(0.4))
    expect(wheelFactor(100, false)).toBeLessThan(1)
  })
})
