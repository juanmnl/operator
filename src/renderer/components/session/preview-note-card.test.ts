import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { click, installPanelGlobals, layOut, mountPanel, removePanelGlobals, settle, storeView, type PanelHarness, chooseWidth } from './preview-panel-harness'

// D2 of the Preview audit (2026-12-29): a note made low on the page opened a card whose buttons were
// below the panel's edge. The card's drawn height is stubbed (jsdom has no layout); its place is read
// from the real panel.

let panel: PanelHarness
let undo: () => void
const CARD_H = 190
const CARD_W = 222

const mount = async (area: { w: number; h: number }, card = CARD_H) => {
  undo = layOut(area, card)
  storeView('a', { mode: 'annotate' })
  panel = await mountPanel({ a: { reserved: 1423 } }, 'a')
}
const stage = () => panel.host.querySelector<HTMLElement>('[data-preview-stage]')!
const card = () => panel.host.querySelector<HTMLElement>('[data-annotation-card]')!
const clickPage = async (fx: number, fy: number) => {
  const overlay = panel.host.querySelector('[data-annotate-overlay]')!
  const r = stage().getBoundingClientRect()
  for (const type of ['mousedown', 'mouseup']) {
    await act(async () => { overlay.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: r.width * fx, clientY: r.height * fy })) })
  }
  await settle()
  return { w: r.width, h: r.height, x: r.width * fx, y: r.height * fy }
}
/** The card's box on the stage. */
const box = () => {
  const el = card()
  const left = Number(el.style.left.replace(/px$/, '')), top = Number(el.style.top.replace(/px$/, ''))
  return { left, top, right: left + CARD_W, bottom: top + el.offsetHeight }
}
const inside = (page: { w: number; h: number }, where: string) => {
  const b = box()
  expect(b.left, `${where}: left`).toBeGreaterThanOrEqual(0)
  expect(b.top, `${where}: top`).toBeGreaterThanOrEqual(0)
  expect(b.right, `${where}: right`).toBeLessThanOrEqual(page.w)
  expect(b.bottom, `${where}: bottom`).toBeLessThanOrEqual(page.h)
}

beforeEach(() => installPanelGlobals())
afterEach(() => { panel.unmount(); undo(); removePanelGlobals() })

const EDGES: Array<[string, number, number]> = [
  ['top', 0.5, 0.01], ['bottom', 0.5, 0.99], ['left', 0.01, 0.5], ['right', 0.99, 0.5],
  ['top left', 0, 0], ['top right', 1, 0], ['bottom left', 0, 1], ['bottom right', 1, 1],
]

describe('D2: the note card stays inside the page area', () => {
  // The side panel at 426px, where 768 and 1280 are scaled down, and a main view where they fit.
  for (const area of [{ w: 426, h: 535 }, { w: 1400, h: 800 }]) {
    for (const width of ['Fit', '375', '768', '1280']) {
      it(`at every edge, at ${width} in ${area.w}×${area.h}`, async () => {
        await mount(area)
        await chooseWidth(panel.host, width as 'Fit')
        for (const [where, fx, fy] of EDGES) {
          const page = await clickPage(fx, fy)
          expect(page.w).toBe(width === 'Fit' ? area.w : Math.min(Number(width), area.w))
          inside(page, where)
          await click(panel.button('Cancel'))
        }
      })
    }
  }

  it('opens below the pin when there is room, and above it when there is not', async () => {
    await mount({ w: 426, h: 535 })
    let page = await clickPage(0.2, 0.2)
    expect(box().top).toBeGreaterThan(page.y)
    await click(panel.button('Cancel'))
    page = await clickPage(0.2, 500 / 535)
    expect(box().bottom).toBeLessThan(page.y)
  })

  it('in an area shorter than the card, the text scrolls and the buttons are outside the scroller', async () => {
    await mount({ w: 426, h: 140 })
    const page = await clickPage(0.5, 0.9)
    inside(page, 'short area')
    const scroller = card().querySelector('textarea')!.parentElement!
    expect(scroller.style.overflow).toBe('auto')
    for (const label of ['→ Console', 'Save', 'Cancel']) expect(scroller.contains(panel.button(label)), label).toBe(false)
  })
})
