import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ImagePanel } from './ImagePanel'
import { openPanelImage, closedPanelImage, createPanelImageViews, type PanelImage, type PanelImageViews } from '../../lib/panel-image'
import type { ImagePreview } from '../../../shared/image-preview'

// THE REAL IMAGE TAB, held the way DashboardView holds it: the open image per session in state,
// the zoom per session in a store outside state, the panel keyed by the session and shown only
// while its tab is. What is checked is what the user sees after each step: the percentage, the
// drawn size, and how often the file was read.

let host: HTMLDivElement
let root: Root
let reads: string[]
let files: Record<string, ImagePreview>
let views: PanelImageViews
let open: (sid: string, path: string) => void
let close: (sid: string) => void
let show: (sid: string, tab: 'image' | 'preview') => void
const saved: Record<string, unknown> = {}
const protoSaved: Record<string, PropertyDescriptor | undefined> = {}
let boxSize = { w: 600, h: 400 }
let observers: Array<() => void> = []

const png = (name: string, width: number, height: number, body = name): ImagePreview => ({ ok: true, name, bytes: 1234, dataUrl: `data:image/png;base64,${body}`, width, height })

function Harness() {
  const [images, setImages] = useState<Record<string, PanelImage>>({})
  const [shown, setShown] = useState<{ sid: string; tab: 'image' | 'preview' }>({ sid: 's1', tab: 'image' })
  open = (sid, path) => { views.opened(sid, path); setImages((prev) => openPanelImage(prev, sid, path)); setShown({ sid, tab: 'image' }) }
  close = (sid) => { views.forget(sid); setImages((prev) => closedPanelImage(prev, sid)) }
  show = (sid, tab) => setShown({ sid, tab })
  const image = images[shown.sid]
  if (shown.tab !== 'image' || !image) return h('div', { 'data-other-tab': '' })
  return h(ImagePanel, {
    key: shown.sid,
    path: image.path,
    seq: image.seq,
    onClose: () => close(shown.sid),
    initialView: views.get(shown.sid, image.path),
    onViewChange: (path, view) => views.set(shown.sid, path, view),
  })
}

beforeEach(async () => {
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
      get(this: HTMLElement) { return this.hasAttribute('data-zoom-box') ? (k === 'clientWidth' ? boxSize.w : boxSize.h) : 0 },
    })
  }
  boxSize = { w: 600, h: 400 }
  reads = []
  files = {
    '/tmp/shot.png': png('shot.png', 2000, 1000),
    '/tmp/other.png': png('other.png', 1200, 1200),
  }
  saved.operator = (window as { operator?: unknown }).operator
  ;(window as { operator?: unknown }).operator = {
    imagePreview: async (path: string) => { reads.push(path); return files[path] ?? { ok: false, reason: 'not-found', name: path } },
  }
  views = createPanelImageViews()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(h(Harness)) })
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  ;(globalThis as Record<string, unknown>).ResizeObserver = saved.ResizeObserver
  ;(window as { operator?: unknown }).operator = saved.operator
  for (const k of ['clientWidth', 'clientHeight'] as const) {
    if (protoSaved[k]) Object.defineProperty(HTMLElement.prototype, k, protoSaved[k]!)
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k]
  }
})

/** Let the file read resolve and the viewer draw. */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)) })
const percent = () => host.querySelector('[data-zoom-percent]')?.textContent ?? null
const img = () => host.querySelector<HTMLImageElement>('[data-zoom-box] img')
const button = (name: string) => host.querySelector<HTMLButtonElement>(`[data-zoom="${name}"]`)!
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) }); await settle() }
const openAt = async (sid: string, path: string) => { await act(async () => { open(sid, path) }); await settle() }
const zoomIn = async (times: number) => { for (let i = 0; i < times; i++) await click(button('in')) }

describe('the Image tab', () => {
  it('opens fitted, with the zoom bar under the header', async () => {
    await openAt('s1', '/tmp/shot.png')
    expect(percent()).toBe('29%')
    expect(host.querySelector('[data-zoom-box]')!.getAttribute('data-zoom-mode')).toBe('fit')
    expect(host.querySelector('[data-image-panel-meta]')!.textContent).toBe('2000 × 1000 · 1.2 KB')
    const order = [...host.querySelector('[data-image-panel]')!.children].map((c) => (c as HTMLElement).dataset.zoomable !== undefined ? 'viewer' : 'header')
    expect(order).toEqual(['header', 'viewer'])
  })

  it('the header buttons draw their focus ring at their own size (Review #6061 M2)', async () => {
    await openAt('s1', '/tmp/shot.png')
    const header = [...host.querySelectorAll<HTMLButtonElement>('[data-image-panel] button')].filter((b) => !b.dataset.zoom)
    expect(header.map((b) => b.title)).toEqual(['Open in the system viewer', 'Close the image'])
    for (const b of header) {
      expect(b.className).toBe('media-focusable')
      expect(b.style.position).toBe('relative')
    }
  })

  it('the same image clicked twice reads the file again and keeps the zoom', async () => {
    await openAt('s1', '/tmp/shot.png')
    await zoomIn(3)
    expect(percent()).toBe('67%')
    files['/tmp/shot.png'] = png('shot.png', 2000, 1000, 'second')
    await openAt('s1', '/tmp/shot.png')
    expect(reads).toEqual(['/tmp/shot.png', '/tmp/shot.png'])
    expect(img()!.getAttribute('src')).toBe('data:image/png;base64,second')
    expect(percent()).toBe('67%')
  })

  it('the same path now holding a smaller image keeps the zoom inside that image\'s limits', async () => {
    await openAt('s1', '/tmp/shot.png')
    await click(button('actual'))
    files['/tmp/shot.png'] = png('shot.png', 300, 200)
    await openAt('s1', '/tmp/shot.png')
    expect(percent()).toBe('100%')
    // 300 x 200 at 100% is smaller than the box: centred, and nothing to move.
    expect(img()!.style.transform).toBe('translate(150px, 100px)')
  })

  it('a different image opens fitted', async () => {
    await openAt('s1', '/tmp/shot.png')
    await zoomIn(4)
    await openAt('s1', '/tmp/other.png')
    expect(percent()).toBe('31%')
    expect(host.querySelector('[data-zoom-box]')!.getAttribute('data-zoom-mode')).toBe('fit')
    // And the first one, opened again after it, is fitted too.
    await openAt('s1', '/tmp/shot.png')
    expect(percent()).toBe('29%')
  })

  it('the zoom survives a switch to another tab and back', async () => {
    await openAt('s1', '/tmp/shot.png')
    await click(button('actual'))
    await act(async () => { show('s1', 'preview') })
    expect(host.querySelector('[data-other-tab]')).not.toBeNull()
    await act(async () => { show('s1', 'image') })
    await settle()
    expect(percent()).toBe('100%')
  })

  it('each lane has its own zoom', async () => {
    await openAt('s1', '/tmp/shot.png')
    await click(button('actual'))
    await openAt('s2', '/tmp/shot.png')
    expect(percent()).toBe('29%')
    await act(async () => { show('s1', 'image') })
    await settle()
    expect(percent()).toBe('100%')
  })

  it('closing the image forgets its zoom', async () => {
    await openAt('s1', '/tmp/shot.png')
    await click(button('actual'))
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Close')!)
    expect(host.querySelector('[data-image-panel]')).toBeNull()
    await openAt('s1', '/tmp/shot.png')
    expect(percent()).toBe('29%')
  })

  it('a resize of the panel keeps a zoomed image at its scale and refits a fitted one', async () => {
    await openAt('s1', '/tmp/shot.png')
    await act(async () => { boxSize = { w: 300, h: 400 }; for (const cb of observers) cb() })
    await settle()
    expect(percent()).toBe('14%')
    await click(button('actual'))
    await act(async () => { boxSize = { w: 800, h: 500 }; for (const cb of observers) cb() })
    await settle()
    expect(percent()).toBe('100%')
  })

  it('a file that cannot be shown has no zoom bar', async () => {
    await openAt('s1', '/tmp/missing.png')
    expect(host.querySelector('[data-image-panel-state]')!.getAttribute('data-image-panel-state')).toBe('not-found')
    expect(host.querySelector('[data-zoom-bar]')).toBeNull()
    files['/tmp/big.png'] = { ok: false, reason: 'too-many-pixels', name: 'big.png', bytes: 100, width: 20000, height: 20000 }
    await openAt('s1', '/tmp/big.png')
    expect(host.querySelector('[data-zoom-bar]')).toBeNull()
    expect(host.querySelector('[data-image-panel-state]')!.textContent).toContain('Too large to preview')
  })
})
