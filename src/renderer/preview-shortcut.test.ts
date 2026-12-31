import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { installMockBridge } from '../../dev/mock-bridge'
import App from './App'
import { settleFor } from '../test-settle'

// Read once per Preview and passed to an Electron app's page, which no test here has. In jsdom the read matches
// every rule of every terminal's stylesheet, a second or more each time.
vi.mock('./lib/overlay-tokens', () => { const tokens = {}; return { useOverlayTokens: () => tokens } })

// L4 of Review #6419: ⌘E, which the palette shows for the Preview's Annotate, did nothing. The whole
// app is mounted, because the key goes through a real terminal to DashboardView's window handler.

let host: HTMLDivElement
let root: Root
let written: string[]
const saved: Record<string, unknown> = {}
const settle = (ms = 100) => settleFor(ms)
/** The mode of the lane on screen, as the Preview panel is given it. */
const mode = () => Object.values(JSON.parse(localStorage.getItem('operator.sessionLayouts') ?? '{}') as Record<string, { preview?: { mode: string } }>).map((l) => l.preview?.mode)
const terminal = () => host.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!
const press = async (key: string, mods: KeyboardEventInit, keyCode: number, on: Element = terminal()) => {
  await act(async () => { on.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true, ...mods })) })
  await settle()
}

beforeEach(async () => {
  const g = globalThis as Record<string, unknown>
  for (const k of ['ResizeObserver', 'fetch', 'matchMedia']) saved[k] = g[k]
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  g.fetch = async () => { throw new Error('refused') }
  localStorage.clear()
  installMockBridge()
  written = []
  const bridge = window.operator as unknown as Record<string, unknown>
  for (const k of Object.keys(bridge)) if (/write/i.test(k)) bridge[k] = async (_id: string, data: string) => { written.push(data) }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(h(App)) })
  await settle(1500)
}, 30000)
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  Object.assign(globalThis, saved)
  delete (window as { operator?: unknown }).operator
  localStorage.clear()
})

describe('L4: ⌘E with a terminal focused', () => {
  it('switches the Preview between Interact and Annotate, and sends the terminal nothing', async () => {
    await act(async () => { host.querySelectorAll<HTMLElement>('[data-rail-session]')[1].click() })
    await settle()
    await act(async () => { host.querySelector<HTMLElement>('[data-main-view="preview"]')!.click() })
    await settle()
    expect(mode()).toEqual(['interact'])
    written = []
    await press('e', { metaKey: true }, 69)
    expect(mode()).toEqual(['annotate'])
    await press('e', { metaKey: true }, 69)
    expect(mode()).toEqual(['interact'])
    expect(written).toEqual([])
  })

  it('leaves Ctrl+E, end of line, to the terminal and to a text field', async () => {
    await act(async () => { host.querySelectorAll<HTMLElement>('[data-rail-session]')[1].click() })
    await settle()
    await act(async () => { host.querySelector<HTMLElement>('[data-main-view="preview"]')!.click() })
    await settle()
    written = []
    await press('e', { ctrlKey: true }, 69)
    expect(mode()).toEqual(['interact'])
    expect(written).toEqual(['\x05'])
    // xterm keeps the key it handled; from a field it does reach the window handler.
    await press('e', { ctrlKey: true }, 69, host.querySelector('input[placeholder="/"]')!)
    expect(mode()).toEqual(['interact'])
  })
})
