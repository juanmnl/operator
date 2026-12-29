import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MediaButton, ZoomableImage } from './ZoomableImage'
import type { ImageView, Size } from '../lib/image-zoom'

// THE REAL VIEWER, rendered and driven with wheel, pointer and key events. jsdom lays nothing out,
// so the box's size and the image's pixel size are supplied here: `boxSize` is what the box's
// clientWidth, clientHeight and bounding rect report, and `load()` gives the <img> its natural
// size and fires `load`, as the browser does.

let host: HTMLDivElement
let root: Root
let boxSize = { w: 600, h: 400 }
let observers: Array<() => void> = []
const saved: Record<string, unknown> = {}
const protoSaved: Record<string, PropertyDescriptor | undefined> = {}

const PNG = 'data:image/png;base64,AAAA'
const GIF = 'data:image/gif;base64,R0lGODlh'
const SVG = 'data:image/svg+xml;base64,PHN2Zy8+'

const isBox = (el: Element) => el.hasAttribute('data-zoom-box')

beforeEach(() => {
  const g = globalThis as Record<string, unknown>
  g.IS_REACT_ACT_ENVIRONMENT = true
  saved.ResizeObserver = g.ResizeObserver
  observers = []
  g.ResizeObserver = class {
    private cb: () => void
    constructor(cb: () => void) { this.cb = cb }
    observe() { observers.push(this.cb) }
    unobserve() {}
    disconnect() { observers = observers.filter((c) => c !== this.cb) }
  }
  for (const k of ['clientWidth', 'clientHeight'] as const) {
    protoSaved[k] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)
    Object.defineProperty(HTMLElement.prototype, k, {
      configurable: true,
      get(this: HTMLElement) { return isBox(this) ? Math.round(k === 'clientWidth' ? boxSize.w : boxSize.h) : 0 },
    })
  }
  protoSaved.rect = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'getBoundingClientRect')
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const drawn = (this as HTMLElement & { __drawn?: Size }).__drawn
    const s = isBox(this) ? boxSize : drawn ?? { w: 0, h: 0 }
    return { left: 0, top: 0, x: 0, y: 0, right: s.w, bottom: s.h, width: s.w, height: s.h, toJSON() {} } as DOMRect
  }
  boxSize = { w: 600, h: 400 }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  ;(globalThis as Record<string, unknown>).ResizeObserver = saved.ResizeObserver
  for (const k of ['clientWidth', 'clientHeight'] as const) {
    if (protoSaved[k]) Object.defineProperty(HTMLElement.prototype, k, protoSaved[k]!)
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k]
  }
  if (protoSaved.rect) Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', protoSaved.rect)
})

type Props = Parameters<typeof ZoomableImage>[0]
const mount = (props: Partial<Props> = {}) => act(async () => { root.render(h(ZoomableImage, { src: PNG, alt: 'shot.png', ...props })) })
/** Wait for the frame in which the viewer draws the events it received. */
const frame = () => act(async () => { await new Promise((r) => setTimeout(r, 40)) })
const box = () => host.querySelector<HTMLDivElement>('[data-zoom-box]')!
const img = () => host.querySelector<HTMLImageElement>('img')!
const percent = () => host.querySelector('[data-zoom-percent]')!.textContent
const button = (name: string) => host.querySelector<HTMLButtonElement>(`[data-zoom="${name}"]`)!

/** The <img> finished loading with this pixel size. `drawn` is its laid-out box, for an image
 *  that reports no size of its own. */
const load = (natural: Size, drawn?: Size) => act(async () => {
  const el = img() as HTMLImageElement & { __drawn?: Size }
  Object.defineProperty(el, 'naturalWidth', { configurable: true, value: natural.w })
  Object.defineProperty(el, 'naturalHeight', { configurable: true, value: natural.h })
  el.__drawn = drawn
  el.dispatchEvent(new Event('load'))
})

/** Where the image is drawn, read from the element's own style. */
const drawn = () => {
  const s = img().style
  const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(s.transform)
  return { x: m ? Number(m[1]) : NaN, y: m ? Number(m[2]) : NaN, w: parseFloat(s.width), h: parseFloat(s.height) }
}

const wheel = (init: WheelEventInit) => {
  const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init })
  box().dispatchEvent(e)
  return e
}
const pointer = (type: string, x: number, y: number, target: Element = box()) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperty(e, 'pointerId', { value: 1 })
  target.dispatchEvent(e)
}
const drag = async (dx: number, dy: number) => {
  await act(async () => { pointer('pointerdown', 300, 200) })
  await act(async () => { pointer('pointermove', 300 + dx, 200 + dy) })
  await act(async () => { pointer('pointerup', 300 + dx, 200 + dy) })
  await frame()
}
const key = (init: KeyboardEventInit, target: Element = box()) => {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(e)
  return e
}
const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
const resize = (w: number, h: number) => act(async () => { boxSize = { w, h }; for (const cb of observers) cb() })

const WIDE = { w: 2000, h: 1000 }

describe('the default view', () => {
  it('fits the image to the box with a margin and shows the percentage', async () => {
    await mount()
    await load(WIDE)
    expect(box().getAttribute('data-zoom-mode')).toBe('fit')
    expect(drawn()).toEqual({ x: 12, y: 56, w: 576, h: 288 })
    expect(percent()).toBe('29%')
    expect(button('fit').getAttribute('aria-pressed')).toBe('true')
  })

  it('is drawn from the size main read from the header before the image loads', async () => {
    await mount({ sizeHint: WIDE })
    expect(drawn()).toEqual({ x: 12, y: 56, w: 576, h: 288 })
  })

  it('the loaded image has the last word on its size: a rotated photograph', async () => {
    await mount({ sizeHint: { w: 4000, h: 3000 } })
    await load({ w: 3000, h: 4000 })
    expect(drawn().w / drawn().h).toBeCloseTo(0.75)
  })

  // Review #6061 L1: on a tab switch the viewer is mounted again with the saved view and the
  // header's size, which for a rotated photograph is the unrotated one.
  it('a saved view of a rotated photograph is not moved before the image has loaded', async () => {
    const seen: ImageView[] = []
    const saved: ImageView = { mode: 'free', scale: 0.12, cx: 0.5, cy: 0.55 }
    await mount({ sizeHint: { w: 4000, h: 3000 }, initialView: saved, onViewChange: (v) => seen.push(v) })
    await frame()
    await frame()
    expect(seen).toEqual([])
    await load({ w: 3000, h: 4000 })
    await frame()
    // 360 x 480 in a 600 x 400 box: centred across, and the saved point 55% down at the middle.
    expect(drawn()).toEqual({ x: 120, y: -64, w: 360, h: 480 })
    expect(seen).toEqual([])
  })

  it('before any size is known the image is fitted by CSS and the controls are off', async () => {
    await mount()
    expect(img().style.maxWidth).toBe('100%')
    expect(percent()).toBe('')
    for (const b of ['in', 'out', 'fit', 'actual']) expect(button(b).getAttribute('aria-disabled')).toBe('true')
  })
})

describe('the wheel', () => {
  it('with Cmd it zooms toward the pointer and is not passed on', async () => {
    await mount()
    await load(WIDE)
    // From 100%, where the image is larger than the box on both axes, so no edge limit moves it.
    await click(button('actual'))
    await frame()
    const before = drawn()
    const at = { x: 450, y: 120 }
    const ux = (at.x - before.x) / before.w
    const uy = (at.y - before.y) / before.h
    let e!: WheelEvent
    await act(async () => { e = wheel({ deltaY: -300, metaKey: true, clientX: at.x, clientY: at.y }) })
    await frame()
    expect(e.defaultPrevented).toBe(true)
    const after = drawn()
    expect(after.w).toBeGreaterThan(before.w)
    // Positions are drawn on whole pixels, so the point may be off by half a pixel.
    expect(Math.abs((at.x - after.x) / after.w - ux) * after.w).toBeLessThanOrEqual(0.5)
    expect(Math.abs((at.y - after.y) / after.h - uy) * after.h).toBeLessThanOrEqual(0.5)
    expect(box().getAttribute('data-zoom-mode')).toBe('free')
  })

  it('a pinch (a wheel event with ctrlKey) zooms too', async () => {
    await mount()
    await load(WIDE)
    let e!: WheelEvent
    await act(async () => { e = wheel({ deltaY: -40, ctrlKey: true, clientX: 300, clientY: 200 }) })
    await frame()
    expect(e.defaultPrevented).toBe(true)
    expect(drawn().w).toBeCloseTo(576 * Math.exp(0.4), 3)
  })

  it('without Cmd it never zooms: on a fitted image it is left alone', async () => {
    await mount()
    await load(WIDE)
    let e!: WheelEvent
    await act(async () => { e = wheel({ deltaY: -300, clientX: 300, clientY: 200 }) })
    await frame()
    expect(e.defaultPrevented).toBe(false)
    expect(drawn()).toEqual({ x: 12, y: 56, w: 576, h: 288 })
    expect(percent()).toBe('29%')
  })

  it('without Cmd on an image larger than the box it moves the image and keeps the scale', async () => {
    await mount()
    await load(WIDE)
    await click(button('actual'))
    await frame()
    const before = drawn()
    let e!: WheelEvent
    await act(async () => { e = wheel({ deltaX: 30, deltaY: 50, clientX: 300, clientY: 200 }) })
    await frame()
    expect(e.defaultPrevented).toBe(true)
    expect(drawn()).toEqual({ x: before.x - 30, y: before.y - 50, w: 2000, h: 1000 })
    expect(percent()).toBe('100%')
  })
})

describe('dragging', () => {
  it('moves an image larger than the box, and shows the grab cursor only then', async () => {
    await mount()
    await load(WIDE)
    expect(box().style.cursor).toBe('default')
    await click(button('actual'))
    await frame()
    expect(box().style.cursor).toBe('grab')
    const before = drawn()
    await drag(-80, 35)
    expect(drawn()).toEqual({ x: before.x - 80, y: before.y + 35, w: 2000, h: 1000 })
  })

  it('cannot take the image out of view: each edge stops at the edge of the box', async () => {
    await mount()
    await load(WIDE)
    await click(button('actual'))
    await frame()
    for (const [dx, dy] of [[1e5, 1e5], [-1e5, -1e5]]) {
      await drag(dx, dy)
      const d = drawn()
      expect(d.x).toBeLessThanOrEqual(0)
      expect(d.y).toBeLessThanOrEqual(0)
      expect(d.x + d.w).toBeGreaterThanOrEqual(600)
      expect(d.y + d.h).toBeGreaterThanOrEqual(400)
    }
  })

  it('at a scale that gives a fractional size, the far edge still reaches the edge of the box', async () => {
    // Seen in the running app: 1600 x 1000 at 112.6% is 1801.6 px wide, and a position rounded
    // to a whole pixel left 0.4 px of background at the right edge.
    await mount()
    await load({ w: 1601, h: 1001 })
    await click(button('actual'))
    await frame()
    wheel({ deltaY: -59, metaKey: true, clientX: 300, clientY: 200 })
    await frame()
    await drag(-1e5, -1e5)
    const d = drawn()
    expect(Number.isInteger(d.w) && Number.isInteger(d.h)).toBe(false)
    expect(d.x + d.w).toBeGreaterThanOrEqual(600)
    expect(d.y + d.h).toBeGreaterThanOrEqual(400)
    await drag(1e5, 1e5)
    expect(drawn()).toMatchObject({ x: 0, y: 0 })
  })

  // Review #6061 L2: a press on a fitted image released outside the box ended in a click on the
  // element both were inside. With the pointer captured, the release and its click stay here.
  it('captures the pointer on every press, also when the image cannot move', async () => {
    const proto = HTMLElement.prototype as unknown as { setPointerCapture?: (id: number) => void }
    const had = Object.getOwnPropertyDescriptor(proto, 'setPointerCapture')
    const captured: Array<[Element, number]> = []
    proto.setPointerCapture = function (this: Element, id: number) { captured.push([this, id]) }
    try {
      await mount()
      await load(WIDE)
      expect(box().getAttribute('data-zoom-mode')).toBe('fit')
      await act(async () => { pointer('pointerdown', 300, 200) })
      expect(captured).toEqual([[box(), 1]])
      await act(async () => { pointer('pointerup', 900, 900) })
      await click(button('actual'))
      await frame()
      await act(async () => { pointer('pointerdown', 300, 200) })
      expect(captured.length).toBe(2)
      await act(async () => { pointer('pointerup', 300, 200) })
    } finally {
      if (had) Object.defineProperty(proto, 'setPointerCapture', had)
      else delete proto.setPointerCapture
    }
  })

  // Review #6061, nit: clientWidth and clientHeight are whole numbers, the box need not be.
  it('in a box a fraction of a pixel larger than its whole-number size, the far edge is still covered', async () => {
    boxSize = { w: 426.4, h: 552.4 }
    await mount()
    await load(WIDE)
    await click(button('actual'))
    await frame()
    await drag(-1e5, -1e5)
    const d = drawn()
    expect(d.x + d.w).toBeGreaterThanOrEqual(426.4)
    expect(d.y + d.h).toBeGreaterThanOrEqual(552.4)
  })

  it('a fitted image does not move', async () => {
    await mount()
    await load(WIDE)
    await drag(200, 200)
    expect(drawn()).toEqual({ x: 12, y: 56, w: 576, h: 288 })
  })
})

describe('the controls', () => {
  it('zoom in and out move through the steps and show the percentage', async () => {
    await mount()
    await load(WIDE)
    await click(button('in'))
    await frame()
    expect(percent()).toBe('33%')
    await click(button('in'))
    await frame()
    expect(percent()).toBe('50%')
    await click(button('out'))
    await frame()
    expect(percent()).toBe('33%')
  })

  it('1:1 shows 100%, Fit returns to the fit, and each says when it is in effect', async () => {
    await mount()
    await load(WIDE)
    await click(button('actual'))
    await frame()
    expect(percent()).toBe('100%')
    expect(button('actual').getAttribute('aria-pressed')).toBe('true')
    expect(button('fit').getAttribute('aria-pressed')).toBe('false')
    await click(button('fit'))
    await frame()
    expect(percent()).toBe('29%')
    expect(box().getAttribute('data-zoom-mode')).toBe('fit')
  })

  // Review #6061 M1. A browser moves focus to the page when the focused button becomes `disabled`;
  // jsdom does not, so what is checked is the cause (the attribute) and what depends on it: the
  // button is still the focused element, the keys still act from it, and its click does nothing.
  it('a button that reaches its limit keeps focus, and the keys still work from it', async () => {
    await mount()
    await load(WIDE)
    button('in').focus()
    for (let i = 0; i < 20; i++) { await click(button('in')); await frame() }
    expect(percent()).toBe('800%')
    expect(button('in').disabled).toBe(false)
    expect(button('in').getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(button('in'))
    await click(button('in'))
    await frame()
    expect(percent()).toBe('800%')
    const minus = key({ key: '-', metaKey: true }, document.activeElement!)
    await frame()
    expect(minus.defaultPrevented).toBe(true)
    expect(percent()).toBe('600%')
    expect(button('in').getAttribute('aria-disabled')).toBeNull()

    button('out').focus()
    for (let i = 0; i < 20; i++) { await click(button('out')); await frame() }
    expect(percent()).toBe('10%')
    expect(button('out').disabled).toBe(false)
    expect(document.activeElement).toBe(button('out'))
    const plus = key({ key: '=', metaKey: true }, document.activeElement!)
    await frame()
    expect(plus.defaultPrevented).toBe(true)
    expect(percent()).toBe('25%')
  })

  // Review #6061 M2: the ring is an absolutely placed layer, so an unpositioned button drew it
  // around the nearest positioned ancestor (the whole panel).
  it('every element that draws the focus ring is positioned, so the ring is its own size', async () => {
    await mount({ extra: h(MediaButton, { title: 'Close the screenshot', text: true, onClick: () => {}, children: 'Close' }) })
    await load(WIDE)
    const ringed = [...host.querySelectorAll<HTMLElement>('.media-focusable')]
    expect(ringed.length).toBe(6)
    for (const el of ringed) expect(el.style.position, el.title || 'the image box').toBe('relative')
  })

  it('the buttons stop at the limits', async () => {
    await mount()
    await load(WIDE)
    for (let i = 0; i < 20; i++) { await click(button('in')); await frame() }
    expect(percent()).toBe('800%')
    expect(button('in').getAttribute('aria-disabled')).toBe('true')
    for (let i = 0; i < 20; i++) { await click(button('out')); await frame() }
    expect(percent()).toBe('10%')
    expect(button('out').getAttribute('aria-disabled')).toBe('true')
  })

  it('no two controls share a drawing or a word', async () => {
    await mount({ extra: h('button', { 'data-extra': '' }, 'Close') })
    await load(WIDE)
    const marks = [...host.querySelectorAll('[data-zoom-bar] button')].map((b) => b.querySelector('svg')?.getAttribute('data-toolbar-icon') ?? b.textContent)
    expect(marks).toEqual(['zoom-out', 'zoom-in', 'Fit', '1:1', 'Close'])
    expect(new Set(marks).size).toBe(marks.length)
  })
})

describe('a double-click', () => {
  it('goes from the fit to 100% and back', async () => {
    await mount()
    await load(WIDE)
    const dbl = () => act(async () => { box().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 400, clientY: 150 })) })
    await dbl()
    await frame()
    expect(percent()).toBe('100%')
    await dbl()
    await frame()
    expect(percent()).toBe('29%')
    expect(box().getAttribute('data-zoom-mode')).toBe('fit')
  })

  it('on a button it does not reach the image', async () => {
    await mount()
    await load(WIDE)
    await act(async () => { button('in').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    await frame()
    expect(percent()).toBe('29%')
  })
})

describe('the keyboard', () => {
  /** Whether a keydown got past the viewer to the rest of the app. */
  const escapes = async (init: KeyboardEventInit, target?: Element) => {
    let seen = false
    const onKey = () => { seen = true }
    document.body.addEventListener('keydown', onKey)
    let e!: KeyboardEvent
    await act(async () => { e = key(init, target) })
    await frame()
    document.body.removeEventListener('keydown', onKey)
    return { seen, prevented: e.defaultPrevented }
  }

  it('Cmd-plus, Cmd-minus and Cmd-0 zoom while focus is in the viewer, and go no further', async () => {
    await mount()
    await load(WIDE)
    expect(await escapes({ key: '=', metaKey: true })).toEqual({ seen: false, prevented: true })
    expect(percent()).toBe('33%')
    expect(await escapes({ key: '+', metaKey: true, shiftKey: true })).toEqual({ seen: false, prevented: true })
    expect(percent()).toBe('50%')
    expect(await escapes({ key: '-', metaKey: true })).toEqual({ seen: false, prevented: true })
    expect(percent()).toBe('33%')
    expect(await escapes({ key: '0', metaKey: true })).toEqual({ seen: false, prevented: true })
    expect(box().getAttribute('data-zoom-mode')).toBe('fit')
  })

  it('they count with focus on one of the viewer\'s buttons too', async () => {
    await mount()
    await load(WIDE)
    expect(await escapes({ key: '=', metaKey: true }, button('fit'))).toEqual({ seen: false, prevented: true })
    expect(percent()).toBe('33%')
  })

  it('pressed anywhere else they are not handled here', async () => {
    await mount()
    await load(WIDE)
    const terminal = document.createElement('textarea')
    document.body.appendChild(terminal)
    expect(await escapes({ key: '=', metaKey: true }, terminal)).toEqual({ seen: true, prevented: false })
    expect(percent()).toBe('29%')
    terminal.remove()
  })

  it('the same keys without Cmd, and other Cmd keys, pass through', async () => {
    await mount()
    await load(WIDE)
    expect(await escapes({ key: '=' })).toEqual({ seen: true, prevented: false })
    expect(await escapes({ key: 'j', metaKey: true })).toEqual({ seen: true, prevented: false })
    expect(await escapes({ key: 'w', metaKey: true })).toEqual({ seen: true, prevented: false })
    expect(percent()).toBe('29%')
  })

  it('the arrow keys move an image larger than the box and pass through otherwise', async () => {
    await mount()
    await load(WIDE)
    expect(await escapes({ key: 'ArrowRight' })).toEqual({ seen: true, prevented: false })
    await click(button('actual'))
    await frame()
    const before = drawn()
    expect(await escapes({ key: 'ArrowRight' })).toEqual({ seen: false, prevented: true })
    expect(drawn().x).toBe(before.x - 48)
  })

  it('a pointer press on the image gives it focus', async () => {
    await mount()
    await load(WIDE)
    await act(async () => { pointer('pointerdown', 300, 200) })
    expect(document.activeElement).toBe(box())
  })
})

describe('a resize of the panel', () => {
  it('the fit follows the new size', async () => {
    await mount()
    await load(WIDE)
    await resize(300, 400)
    await frame()
    expect(drawn()).toEqual({ x: 12, y: 131, w: 276, h: 138 })
    expect(box().getAttribute('data-zoom-mode')).toBe('fit')
  })

  it('a zoomed image keeps its scale and the same point at the middle', async () => {
    await mount()
    await load(WIDE)
    await click(button('actual'))
    await frame()
    await drag(-200, -100)
    const before = drawn()
    const midX = (300 - before.x) / before.w
    await resize(400, 300)
    await frame()
    const after = drawn()
    expect(after.w).toBe(2000)
    expect(percent()).toBe('100%')
    expect((200 - after.x) / after.w).toBeCloseTo(midX, 3)
  })

  it('a box that grew past the image centres it again', async () => {
    await mount()
    await load({ w: 800, h: 500 })
    await click(button('actual'))
    await frame()
    await drag(-1e5, -1e5)
    await resize(1200, 900)
    await frame()
    expect(drawn()).toEqual({ x: 200, y: 200, w: 800, h: 500 })
  })
})

describe('a very large image (main allows 100 million pixels)', () => {
  const HUGE = { w: 10000, h: 10000 }

  it('is drawn by its size and a translate: no scale transform and no layer of its own', async () => {
    await mount()
    await load(HUGE)
    for (let i = 0; i < 6; i++) { await click(button('in')); await frame() }
    const s = img().style
    expect(s.transform).toMatch(/^translate\(-?[\d.]+px, -?[\d.]+px\)$/)
    expect(s.willChange).toBe('')
    expect(parseFloat(s.width)).toBeCloseTo(10000 * parseFloat(percent()!) / 100, 0)
  })

  it('three hundred wheel events in one frame are drawn once, with every one of them applied', async () => {
    const views: ImageView[] = []
    await mount({ onViewChange: (v) => views.push(v) })
    await load(HUGE)
    await act(async () => {
      for (let i = 0; i < 300; i++) wheel({ deltaY: -2, ctrlKey: true, clientX: 300, clientY: 200 })
    })
    await frame()
    expect(views).toHaveLength(1)
    // 300 steps of exp(0.02) from the fit, stopped at the 800% limit.
    expect(percent()).toBe('800%')
    expect(drawn().w).toBe(80000)
  })

  it('stops at 800% and at its fit', async () => {
    await mount()
    await load(HUGE)
    expect(percent()).toBe('3.8%')
    expect(button('out').getAttribute('aria-disabled')).toBe('true')
    for (let i = 0; i < 20; i++) { await click(button('in')); await frame() }
    expect(percent()).toBe('800%')
  })
})

describe('a small image at high zoom', () => {
  it('goes to 3200% and is drawn with hard pixels above 100%, smoothed at or below it', async () => {
    await mount()
    await load({ w: 16, h: 16 })
    expect(percent()).toBe('100%')
    expect(img().style.imageRendering).toBe('auto')
    expect(button('actual').getAttribute('aria-disabled')).toBe('true')
    await click(button('in'))
    await frame()
    expect(percent()).toBe('150%')
    expect(img().style.imageRendering).toBe('pixelated')
    for (let i = 0; i < 20; i++) { await click(button('in')); await frame() }
    expect(percent()).toBe('3200%')
    expect(drawn()).toEqual({ x: 44, y: -56, w: 512, h: 512 })
    await click(button('out'))
    for (let i = 0; i < 20; i++) { await click(button('out')); await frame() }
    expect(img().style.imageRendering).toBe('auto')
  })
})

describe('an SVG', () => {
  it('is never drawn with hard pixels: it is drawn again at the zoomed size', async () => {
    await mount({ src: SVG })
    await load({ w: 200, h: 100 })
    for (let i = 0; i < 4; i++) { await click(button('in')); await frame() }
    expect(percent()).toBe('400%')
    expect(img().style.imageRendering).toBe('auto')
    expect(drawn().w).toBe(800)
  })

  it('with no size of its own takes the size it was laid out at', async () => {
    await mount({ src: SVG })
    await load({ w: 0, h: 0 }, { w: 576, h: 376 })
    expect(percent()).toBe('100%')
    expect(drawn()).toEqual({ x: 12, y: 12, w: 576, h: 376 })
    await click(button('in'))
    await frame()
    expect(percent()).toBe('150%')
  })
})

describe('an animated GIF', () => {
  it('keeps the same <img> element and source through zoom, move and resize, so it keeps playing', async () => {
    await mount({ src: GIF })
    const first = img()
    await load({ w: 800, h: 600 })
    await click(button('actual'))
    await frame()
    await drag(-50, -50)
    await act(async () => { wheel({ deltaY: -100, metaKey: true, clientX: 100, clientY: 100 }) })
    await frame()
    await resize(500, 300)
    await frame()
    await click(button('fit'))
    await frame()
    expect(img()).toBe(first)
    expect(img().getAttribute('src')).toBe(GIF)
  })
})

describe('the view and its owner', () => {
  it('starts from the view it is given', async () => {
    await mount({ initialView: { mode: 'free', scale: 2, cx: 0.25, cy: 0.5 } })
    await load(WIDE)
    expect(percent()).toBe('200%')
    expect(drawn().x).toBe(300 - 0.25 * 4000)
  })

  it('hands back each view it arrives at, and the last one when it goes away', async () => {
    const views: ImageView[] = []
    await mount({ onViewChange: (v) => views.push(v) })
    await load(WIDE)
    await click(button('actual'))
    await frame()
    expect(views).toHaveLength(1)
    expect(views[0]).toMatchObject({ mode: 'free', scale: 1 })
    // A zoom in the same tick as the unmount: no frame has drawn it yet.
    await act(async () => {
      wheel({ deltaY: -100, metaKey: true, clientX: 300, clientY: 200 })
      root.render(null)
    })
    expect(views).toHaveLength(2)
    expect((views[1] as { scale: number }).scale).toBeCloseTo(Math.exp(0.2))
  })

  it('reports the size the image loaded with, and a failure to load', async () => {
    const sizes: Size[] = []
    let failed = 0
    await mount({ onNatural: (s) => sizes.push(s), onError: () => { failed++ } })
    await load({ w: 640, h: 480 })
    expect(sizes).toEqual([{ w: 640, h: 480 }])
    await act(async () => { img().dispatchEvent(new Event('error')) })
    expect(failed).toBe(1)
  })
})
