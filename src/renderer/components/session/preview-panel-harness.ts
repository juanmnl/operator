import { act, createElement as h, Fragment, useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AppPreviewPanel } from './AppPreviewPanel'
import type { SessionPort } from '../../../shared/types'
import { settleFor } from '../../../test-settle'
import { forgetHeld } from '../../lib/preview-held'
import { forgetElectronWindows } from './PreviewElectron'
import { endedVisit, startedVisit, type PreviewVisit } from '../../lib/preview-port'
import { applyLayout, coerceLayouts, shownLayout, type PreviewView, type SessionLayout } from '../../lib/session-layout'

// Test support for the real Preview panel, held the way DashboardView holds it: one panel that is not
// remounted when the lane changes, is remounted when the Preview moves to the other slot, and has its
// width, mode and source kept in the session layouts under the app's own key. Not a test file, so that several can import it.

/** `suspended`: showing this lane moves the focus to a cover beside the panel, in the same commit,
 *  as a suspended lane's cover does in the app. */
export interface HarnessLane { reserved: number; servers?: SessionPort[]; suspended?: boolean }
type PanelProps = ComponentProps<typeof AppPreviewPanel>

export interface PanelHarness {
  host: HTMLDivElement
  /** What was sent to a lane's agent. */
  sent: { lane: string; text: string; images?: string[] }[]
  /** Click a point of the page, in stage px, while annotating. */
  clickPage: (x: number, y: number) => Promise<void>
  setLane: (sid: string) => Promise<void>
  /** Move the Preview between the side panel and the main view. */
  moveSlot: () => Promise<void>
  /** Click a localhost link in the shown lane's terminal. */
  visit: (url: string) => Promise<void>
  frameSrc: () => string | null
  button: (text: string) => HTMLButtonElement
  byTitle: (title: string) => HTMLButtonElement
  stored: (what: 'port' | 'path', sid?: string) => string | null
  /** Open the server picker, choose "Other port or URL…", type and press Enter. */
  setPort: (text: string) => Promise<void>
  /** Type in the path field and press Enter. */
  setPath: (path: string) => Promise<void>
  unmount: () => void
}

export const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
export const settle = () => settleFor(60)
export const click = (el: Element) => act(async () => { (el as HTMLElement).click() })
export const press = (el: Element, key: string) => act(async () => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
})
/** Type into a field React does or does not control. */
export const type = (el: HTMLInputElement | HTMLTextAreaElement, text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, text)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})

/** Give the page area a size: jsdom lays nothing out. `card` is a note card's natural height. The stage
 *  is as wide as the device width chosen, or as the page area when that is narrower. */
/** The source control's button for a source. Its second label is `App` or `Electron app` by the
 *  bar's width, so tests find it by place. */
export function sourceButton(host: Element, source: 'web' | 'electron'): HTMLButtonElement {
  const b = host.querySelectorAll<HTMLButtonElement>('[data-preview-source] button')[source === 'web' ? 0 : 1]
  if (!b) throw new Error(`no source control (${source})`)
  return b
}
/** The source the control shows as chosen, or null when the lane has no source control on the bar. */
export function shownSource(host: Element): 'web' | 'electron' | null {
  const b = [...host.querySelectorAll<HTMLButtonElement>('[data-preview-source] button')]
  const on = b.findIndex((x) => x.getAttribute('aria-pressed') === 'true')
  return on < 0 ? null : on === 0 ? 'web' : 'electron'
}

/** Choose a width in the View band, opening the band for it and closing it again after. */
export async function chooseWidth(host: Element, label: 'Fit' | '375' | '768' | '1280'): Promise<void> {
  const view = host.querySelector<HTMLButtonElement>('[data-preview-view]')!
  const wasOpen = host.querySelector('[data-preview-view-band]') !== null
  if (!wasOpen) await click(view)
  const seg = [...host.querySelectorAll<HTMLButtonElement>('[data-view-section="Width"] [role="radio"]')].find((b) => b.textContent === label)
  if (!seg) throw new Error(`no width "${label}" in the View band`)
  await click(seg)
  if (!wasOpen) await click(view)
}
/** The lane's width as the panel holds it: `Fit`, `768`, `768 rotated`, `900`. */
export function shownWidth(host: Element): string {
  const w = host.querySelector('[data-preview-panel]')?.getAttribute('data-preview-width') ?? ''
  return w === 'fit' ? 'Fit' : w
}

/** The panel's own width, which the bar's rows are decided from. Null: the page area's width. */
let panelWidth: number | null = null
const resizeWatchers = new Set<() => void>()
/** Give the panel another width, as a drag of the side panel's edge does. */
export async function resizePanel(w: number): Promise<void> {
  panelWidth = w
  await act(async () => { for (const cb of [...resizeWatchers]) cb() })
}

export function layOut(area: { w: number; h: number }, card = 0): () => void {
  panelWidth = null
  const inWrap = (el: Element) => !!el.querySelector(':scope > [data-preview-stage]')
  const props: Array<[keyof HTMLElement, object, (el: HTMLElement) => number]> = [
    ['clientWidth', Element.prototype, (el) => (el.hasAttribute('data-preview-panel') ? panelWidth ?? area.w : inWrap(el) ? area.w : 0)],
    ['clientHeight', Element.prototype, (el) => (inWrap(el) ? area.h : 0)],
    ['offsetHeight', HTMLElement.prototype, (el) => (el.matches('[data-annotation-card]') ? Math.min(card, parseFloat(el.style.maxHeight) || card) : 0)],
  ]
  const before = props.map(([name, proto]) => Object.getOwnPropertyDescriptor(proto, name)!)
  for (const [name, proto, get] of props) Object.defineProperty(proto, name, { configurable: true, get() { return get(this as HTMLElement) } })
  const rect = Element.prototype.getBoundingClientRect
  Element.prototype.getBoundingClientRect = function () {
    const stage = this.closest<HTMLElement>('[data-preview-stage]')
    const w = stage ? parseFloat(stage.style.width) : 0
    return new DOMRect(0, 0, stage ? (stage.style.width.endsWith('%') ? area.w : w) : 0, stage ? area.h : 0)
  }
  return () => {
    props.forEach(([name, proto], i) => Object.defineProperty(proto, name, before[i]))
    Element.prototype.getBoundingClientRect = rect
  }
}

const savedGlobals: Record<string, unknown> = {}
/** `answers`: whether an address answers. All of them do by default. */
export function installPanelGlobals(operator: Record<string, unknown> = {}, answers: (url: string) => boolean = () => true): void {
  const g = globalThis as Record<string, unknown>
  for (const k of ['ResizeObserver', 'fetch']) savedGlobals[k] = g[k]
  // Nothing is laid out here, so an observer fires only when a test calls `resizePanel`.
  g.ResizeObserver = class {
    constructor(private cb: () => void) {}
    observe() { resizeWatchers.add(this.cb) }
    unobserve() {}
    disconnect() { resizeWatchers.delete(this.cb) }
  }
  g.fetch = async (url: string) => { if (!answers(String(url))) throw new Error('refused'); return new Response('') }
  ;(window as { operator?: unknown }).operator = operator
  localStorage.clear()
}
export function removePanelGlobals(): void {
  const g = globalThis as Record<string, unknown>
  for (const k of Object.keys(savedGlobals)) g[k] = savedGlobals[k]
  delete (window as { operator?: unknown }).operator
  localStorage.clear()
  forgetHeld()
  forgetElectronWindows()
}

const LAYOUT_KEY = 'operator.sessionLayouts'
const loadLayouts = () => coerceLayouts(JSON.parse(localStorage.getItem(LAYOUT_KEY) || '{}'))
export const storedView = (sid: string): PreviewView | undefined => loadLayouts()[sid]?.preview
/** What a lane's Preview was left on, before the panel is mounted. */
export const storeView = (sid: string, preview: Partial<PreviewView>): void =>
  localStorage.setItem(LAYOUT_KEY, JSON.stringify({ ...loadLayouts(), [sid]: applyLayout(shownLayout(loadLayouts()[sid], false), { preview }) }))

/** What a suspended lane shows over its terminal: it takes the focus as soon as the lane is shown. */
function Cover({ on, sid }: { on: boolean; sid: string }) {
  const ref = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { if (on) ref.current?.focus() }, [on, sid])
  return on ? h('button', { ref, 'data-lane-cover': sid }, 'Suspended') : null
}

export async function mountPanel(lanes: Record<string, HarnessLane>, first: string, props: Partial<PanelProps> = {}): Promise<PanelHarness> {
  const operator = window.operator as unknown as Record<string, unknown>
  // Never in the same tick as the render that asked, as in the app.
  operator.sessionPorts ??= async (terminalId: string) => {
    await new Promise((r) => setTimeout(r, 5))
    return lanes[terminalId.slice(2)]?.servers ?? []
  }
  const sent: PanelHarness['sent'] = []
  let choose: (sid: string) => void = () => {}
  let move = () => {}
  let open: (url: string) => void = () => {}
  function Harness() {
    const [sid, setSid] = useState(first)
    const [slot, setSlot] = useState(0)
    const [layouts, setLayouts] = useState<Record<string, SessionLayout>>(loadLayouts)
    const [visits, setVisits] = useState<Record<string, PreviewVisit>>({})
    choose = setSid
    move = () => setSlot((n) => n + 1)
    open = (url) => setVisits((v) => startedVisit(v, sid, url))
    return h(Fragment, null, h(Cover, { on: !!lanes[sid].suspended, sid }), h(AppPreviewPanel, {
      key: slot,
      view: shownLayout(layouts[sid], false).preview,
      onViewChange: (preview: Partial<PreviewView>) => setLayouts((prev) => {
        const next = { ...prev, [sid]: applyLayout(shownLayout(prev[sid], false), { preview }) }
        localStorage.setItem(LAYOUT_KEY, JSON.stringify(next))
        return next
      }),
      visit: visits[sid] ?? null,
      onVisitEnd: () => setVisits((v) => endedVisit(v, sid)),
      url: `http://localhost:${lanes[sid].reserved}`, terminalId: `t-${sid}`, storageKey: `main-${sid}`,
      // To the shown lane's agent, as DashboardView sends it.
      onDispatch: (text: string, images?: string[]) => { sent.push({ lane: sid, text, images }) }, ...props,
    }))
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root: Root = createRoot(host)
  await act(async () => { root.render(h(Harness)) })
  await settle()
  const find = (what: string, ok: (b: HTMLButtonElement) => boolean) => {
    const b = [...host.querySelectorAll('button')].find(ok)
    if (!b) throw new Error(`no button ${what}`)
    return b
  }
  const button = (text: string) => find(`"${text}"`, (b) => b.textContent?.trim() === text)
  const byTitle = (title: string) => find(`titled "${title}"`, (b) => b.title === title)
  return {
    host, button, byTitle, sent,
    setLane: async (sid) => { await act(async () => { choose(sid) }); await settle() },
    clickPage: async (x, y) => {
      const overlay = host.querySelector('[data-annotate-overlay]')!
      for (const type of ['mousedown', 'mouseup']) await act(async () => { overlay.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y })) })
      await settle()
    },
    moveSlot: async () => { await act(async () => { move() }); await settle() },
    visit: async (url) => { await act(async () => { open(url) }); await settle() },
    frameSrc: () => host.querySelector('iframe')?.getAttribute('src') ?? null,
    stored: (what, sid = first) => localStorage.getItem(`operator.preview.${what}.main-${sid}`),
    setPort: async (text) => {
      await click(byTitle('Choose which server to preview'))
      await click(button('Other port or URL…'))
      const field = host.querySelector<HTMLInputElement>('input[placeholder="port, /path, or URL"]')!
      await type(field, text)
      await press(field, 'Enter')
      await settle()
    },
    setPath: async (path) => {
      const field = host.querySelector<HTMLInputElement>('input[placeholder="/"]')!
      await type(field, path)
      await press(field, 'Enter')
      await settle()
    },
    unmount: () => { act(() => root.unmount()); host.remove() },
  }
}
