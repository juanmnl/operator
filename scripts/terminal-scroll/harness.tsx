import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { TerminalPane } from '../../src/renderer/components/terminal/TerminalPane'
import { TerminalLinkCard } from '../../src/renderer/components/terminal/TerminalLinkCard'
import { getTerminal } from '../../src/renderer/lib/terminal-registry'
import { requestFind } from '../../src/renderer/lib/terminal-find'

// Test support for src/renderer/components/terminal/terminal-scroll.browser.test.ts: the real TerminalPane
// in a real browser, sized by its container, with `window.operator` standing in for main. Built into one
// script by the test. It is here and not in src/renderer because approval-gates.test.ts allows no other
// mention of `terminalWrite` there.

const ID = 't1'
const dataCbs = new Set<(id: string, data: string) => void>()
const written: string[] = []
const resized: string[] = []
Object.assign(window, {
  operator: {
    onTerminalData: (cb: (id: string, data: string) => void) => { dataCbs.add(cb); return () => { dataCbs.delete(cb) } },
    terminalWrite: (_id: string, data: string) => { written.push(data) },
    terminalResize: (_id: string, cols: number, rows: number) => { resized.push(`${cols}x${rows}`) },
  },
})

let show: (next: Partial<{ w: number; h: number; active: boolean; mounted: boolean }>) => void = () => {}
function Lab() {
  const [s, set] = useState({ w: 800, h: 560, active: true, mounted: true })
  show = (next) => flushSync(() => set((prev) => ({ ...prev, ...next })))
  return (
    <>
      <div id="pane" style={{ position: 'relative', width: s.w, height: s.h, visibility: s.active ? 'visible' : 'hidden' }}>
        {s.mounted && <TerminalPane terminalId={ID} theme={{ background: '#000000', foreground: '#ffffff' }} active={s.active} />}
      </div>
      <TerminalLinkCard />
    </>
  )
}
createRoot(document.getElementById('root')!).render(<Lab />)

const term = () => getTerminal(ID)!
const frames = async (n = 3) => { while (n--) await new Promise((r) => requestAnimationFrame(r)) }
/** Bytes from the lane, as main sends them; resolves once xterm has parsed them. */
const feed = (data: string) => { for (const cb of dataCbs) cb(ID, data); return new Promise<void>((r) => term().write('', r)) }
/** `n` messages, every fourth of 106 characters: two rows in a narrow pane, one in a wide one. */
const fill = (n: number, from = 0) => feed(Array.from({ length: n }, (_, i) => `L${String(from + i).padStart(5, '0')} ` + 'word '.repeat(i % 4 ? 6 : 20) + '\r\n').join(''))
const view = () => {
  const b = term().buffer.active
  let y = b.viewportY
  while (y > 0 && b.getLine(y)!.isWrapped) y--
  // `text` is the message at the top of the view, `row` the row the view starts on, `up` how far from the bottom.
  return { text: b.getLine(y)!.translateToString(true).slice(0, 6), row: b.viewportY, up: b.baseY - b.viewportY }
}
/** The view's position by xterm's own scroll element, in rows: equal to `view().row` when they agree. */
const scrollRow = () => {
  const core = (term() as unknown as { _core: { _viewport: { _scrollableElement: { getScrollPosition(): { scrollTop: number } } }; _renderService: { dimensions: { css: { cell: { height: number } } } } } })._core
  return core._viewport._scrollableElement.getScrollPosition().scrollTop / core._renderService.dimensions.css.cell.height
}
let clock = performance.now()
/** `after`: ms since the event before it, on a simulated clock, so that results do not depend on the machine. */
const wheel = (px: number, init: WheelEventInit = {}, after = 16) => document.querySelector('.xterm-screen')!.dispatchEvent(Object.defineProperty(
  // `wheelDeltaY`, which TypeScript does not know, as Chromium sends it for a trackpad on macOS.
  new WheelEvent('wheel', { deltaY: px, bubbles: true, cancelable: true, wheelDeltaY: -3 * px, ...init } as WheelEventInit),
  'timeStamp', { value: clock += after },
))

/** A trackpad gesture on a simulated clock: `count` events of `px`, 16 ms apart, with a new line every
 *  `every` ms (0 for none). `left` is the event that took the view off the bottom, `returned` counts
 *  the later events after which it was back there. */
const gesture = async (px: number, count: number, every: number) => {
  let printed = 0
  let left = 0
  let returned = 0
  for (let i = 1; i <= count; i++) {
    wheel(px)
    for (; every && (printed + 1) * every <= i * 16; printed++) await feed(`new ${printed}\r\n`)
    await frames(1)
    if (view().up > 0) left ||= i
    else if (left) returned++
  }
  return { left, returned, ...view() }
}

/** Resize the pane and wait for its fit, which holds off for a moment after output. */
const resize = async (w: number, h: number) => {
  const { cols, rows } = term()
  const pane = document.getElementById('pane')!
  if (pane.offsetWidth === w && pane.offsetHeight === h) return
  show({ w, h })
  for (let i = 0; i < 200 && term().cols === cols && term().rows === rows; i++) await new Promise((r) => setTimeout(r, 10))
  await frames(4)
}

const lab = { term, frames, feed, fill, view, scrollRow, wheel, gesture, resize, written, resized, show: (n: Parameters<typeof show>[0]) => show(n), find: () => requestFind(ID) }
export type Lab = typeof lab
Object.assign(window, { lab })
