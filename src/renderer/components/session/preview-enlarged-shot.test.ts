import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { forgetHeld } from '../../lib/preview-held'
import { AppPreviewPanel } from './AppPreviewPanel'
import { DEFAULT_PREVIEW_VIEW } from '../../lib/session-layout'

// A NOTE'S SCREENSHOT AT FULL SIZE, in the real Preview panel. The dialog holds the zoomable viewer,
// where a press on the picture starts a drag, so a click on the picture no longer closes it. This
// renders the panel with Annotate on (its owner holds that switch), starts a draft note the way
// the user does (a click on the page), opens its screenshot, and checks each way of closing and
// that the draft is left as it was (Review #6061).

let host: HTMLDivElement
let root: Root
let dispatched: unknown[]
let deleted: string[]
let imageReads: number
const saved: Record<string, unknown> = {}
let rectSaved: PropertyDescriptor | undefined

const SHOT = 'data:image/png;base64,iVBORw0KGgo='
const settle = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const dialog = () => document.querySelector<HTMLElement>('[data-shot-enlarged]')
const card = () => dialog()!.querySelector<HTMLElement>('[data-shot-enlarged-card]')!
const viewerBox = () => dialog()!.querySelector<HTMLElement>('[data-zoom-box]')!
const thumb = () => host.querySelector<HTMLButtonElement>('[data-annotation-thumb]')
const mouse = (type: string, target: Element) => act(async () => {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 50, clientY: 40, button: 0 }))
})
/** A whole click: press, release and the click, all on one element. */
const clickOn = async (el: Element) => { await mouse('mousedown', el); await mouse('mouseup', el); await mouse('click', el) }
const open = async () => { await clickOn(thumb()!); await settle() }

beforeEach(async () => {
  const g = globalThis as Record<string, unknown>
  for (const k of ['ResizeObserver', 'fetch']) saved[k] = g[k]
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  // The panel pings the URL to decide the server is up; the pointer modes only render then.
  g.fetch = async () => new Response('')
  // jsdom lays nothing out. The stage needs a size for a note to get a screenshot.
  rectSaved = Object.getOwnPropertyDescriptor(Element.prototype, 'getBoundingClientRect')
  Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300, toJSON: () => ({}) })
  dispatched = []
  deleted = []
  imageReads = 0
  ;(window as { operator?: unknown }).operator = {
    onPreviewPick: () => () => {},
    previewShotCapture: async () => ({ path: '/tmp/shot.png', width: 324, height: 324, thumb: SHOT }),
    previewShotImage: async () => { imageReads++; return SHOT },
    previewShotDelete: async (_project: string, id: string) => { deleted.push(id) },
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root.render(h(AppPreviewPanel, { url: 'http://localhost:5173/', storageKey: 'test-enlarged-shot', view: { ...DEFAULT_PREVIEW_VIEW, mode: 'annotate' }, onDispatch: (...a: unknown[]) => { dispatched.push(a) } }))
  })
  await settle()
  const overlay = host.querySelector('[data-annotate-overlay]')
  expect(overlay, 'the Annotate overlay rendered').not.toBeNull()
  await mouse('mousedown', overlay!)
  await mouse('mouseup', overlay!)
  await settle(150)
  expect(thumb(), 'the draft note carries a screenshot').not.toBeNull()
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  const g = globalThis as Record<string, unknown>
  for (const k of Object.keys(saved)) g[k] = saved[k]
  if (rectSaved) Object.defineProperty(Element.prototype, 'getBoundingClientRect', rectSaved)
  delete (window as { operator?: unknown }).operator
  forgetHeld()
  localStorage.clear()
})

/** The draft note is as it was: still open with its screenshot, nothing sent, nothing deleted. */
const draftUntouched = () => {
  expect(thumb()).not.toBeNull()
  expect(dispatched).toEqual([])
  expect(deleted).toEqual([])
}

describe('the enlarged note screenshot', () => {
  it('opens with the zoomable viewer, its Close button, and focus in the viewer', async () => {
    await open()
    expect(dialog()).not.toBeNull()
    expect(imageReads).toBe(1)
    expect(dialog()!.querySelector('[data-zoom-bar]')).not.toBeNull()
    expect(viewerBox().querySelector('img')!.getAttribute('src')).toBe(SHOT)
    expect(document.activeElement).toBe(viewerBox())
    expect([...dialog()!.querySelectorAll('button')].map((b) => b.title)).toContain('Close the screenshot')
  })

  it('a click on the picture, the bar or the card does not close it', async () => {
    await open()
    for (const el of [viewerBox(), viewerBox().querySelector('img')!, dialog()!.querySelector('[data-zoom-bar]')!, card()]) {
      await clickOn(el)
      expect(dialog(), el.tagName).not.toBeNull()
    }
    draftUntouched()
  })

  it('a press on the picture released on the backdrop does not close it', async () => {
    await open()
    await mouse('mousedown', viewerBox())
    await mouse('mouseup', dialog()!)
    // The browser sends the click to the element both ends were inside: the backdrop.
    await mouse('click', dialog()!)
    expect(dialog()).not.toBeNull()
    // And the next whole click on the backdrop still closes.
    await clickOn(dialog()!)
    expect(dialog()).toBeNull()
    draftUntouched()
  })

  it('a click on the backdrop closes it', async () => {
    await open()
    await clickOn(dialog()!)
    expect(dialog()).toBeNull()
    draftUntouched()
  })

  it('Escape closes it, from the viewer and from a button in its bar', async () => {
    await open()
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(dialog()).toBeNull()
    draftUntouched()
    await open()
    const zoomIn = dialog()!.querySelector<HTMLButtonElement>('[data-zoom="in"]')!
    zoomIn.focus()
    await act(async () => { zoomIn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(dialog()).toBeNull()
    draftUntouched()
  })

  it('the Close button closes it', async () => {
    await open()
    await clickOn([...dialog()!.querySelectorAll('button')].find((b) => b.title === 'Close the screenshot')!)
    expect(dialog()).toBeNull()
    draftUntouched()
  })

  it('opens again after being closed', async () => {
    await open()
    await clickOn(dialog()!)
    await open()
    expect(dialog()).not.toBeNull()
    expect(imageReads).toBe(2)
  })
})
