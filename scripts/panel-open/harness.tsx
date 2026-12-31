import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { CanvasPanel } from '../../src/renderer/components/session/CanvasPanel'
import { SidePanelSlot } from '../../src/renderer/components/session/SidePanelSlot'
import type { PanelTab } from '../../src/renderer/lib/session-layout'

// Test support for src/renderer/components/session/panel-open.browser.test.ts: the real
// SidePanelSlot and CanvasPanel in a real browser, laid out as DashboardView lays them out (a row
// that hides its overflow, the lane's card, then the slot). jsdom lays nothing out, so it cannot
// see what opening the panel scrolls.

interface State { open: boolean; overlay: boolean; width: number; tabs: PanelTab[]; mode: PanelTab }
let show: (next: Partial<State>) => void = () => {}
function Lab() {
  const [s, set] = useState<State>({ open: false, overlay: false, width: 426, tabs: ['preview', 'artifacts', 'diff'], mode: 'preview' })
  show = (next) => flushSync(() => set((prev) => ({ ...prev, ...next })))
  const fill = <div style={{ flex: 1, minHeight: 0 }} />
  return (
    <div id="app" style={{ display: 'flex', width: '100vw', height: '100vh', overflow: 'hidden' }}>
      <div id="card" style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>the lane</div>
      <SidePanelSlot open={s.open} width={s.width} gap={8} animate overlay={s.overlay} overlayTop={44}>
        <CanvasPanel tabs={s.tabs} mode={s.mode} onSelectMode={(mode) => show({ mode })} work={fill} preview={fill} design={fill} artifacts={fill} diff={fill} image={fill} />
      </SidePanelSlot>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<Lab />)

/** Every element that could be scrolled by bringing a tab into view: the tab row's ancestors, the
 *  body and the document. */
function scrolled(): number {
  let most = Math.max(Math.abs(window.scrollX), Math.abs(window.scrollY))
  const row = document.querySelector('[data-panel-tab-row]')
  const els: Element[] = [document.documentElement, document.body, document.getElementById('app')!, document.getElementById('card')!]
  for (let el = row?.parentElement ?? null; el; el = el.parentElement) els.push(el)
  for (const el of els) most = Math.max(most, Math.abs(el.scrollLeft), Math.abs(el.scrollTop))
  return most
}

const lab = {
  set: (next: Partial<State>) => show(next),
  /** Open the panel and watch, every frame for `ms`, how far anything but the tab row scrolled.
   *  THE PLACEMENT IS SET BEFORE, with `set`, in a step of its own: SidePanelSlot does not slide
   *  when the placement changes in the step that opens it, and a panel that appears at once
   *  cannot show the fault. `animations` is how many were running right after the opening. */
  openAndWatch: (ms = 700) => new Promise<{ most: number; frames: number; animations: number }>((resolve) => {
    let most = 0, frames = 0
    const until = performance.now() + ms
    show({ open: true })
    const animations = document.getAnimations().length
    most = Math.max(most, scrolled())
    const tick = () => { most = Math.max(most, scrolled()); frames++; if (performance.now() < until) requestAnimationFrame(tick); else resolve({ most, frames, animations }) }
    requestAnimationFrame(tick)
  }),
  scrolled,
  row: () => {
    const row = document.querySelector<HTMLElement>('[data-panel-tab-row]')!
    const r = row.getBoundingClientRect()
    const inside = (el: Element | null) => { if (!el) return null; const t = el.getBoundingClientRect(); return t.left >= r.left - 0.5 && t.right <= r.right + 0.5 }
    return { client: row.clientWidth, scroll: row.scrollWidth, left: row.scrollLeft, activeInside: inside(row.querySelector('[data-panel-tab-active="true"]')), focusedInside: inside(row.contains(document.activeElement) ? document.activeElement : null), focused: (document.activeElement as HTMLElement | null)?.dataset.panelTab ?? null }
  },
}
export type Lab = typeof lab
Object.assign(window, { lab })
