import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { installMockBridge } from '../../dev/mock-bridge'
import type { LaneCaptureRequest, LaneCaptureResult } from '../shared/types'
import App from './App'
import { PARSE_WAIT_MS } from './lib/lane-capture'
import { getPane, getTerminal, registerTerminal, unregisterTerminal } from './lib/terminal-registry'
import { settleFor } from '../test-settle'

// Read once per Preview and passed to an Electron app's page, which no test here has. In jsdom the read matches
// every rule of every terminal's stylesheet, a second or more each time.
vi.mock('./lib/overlay-tokens', () => { const tokens = {}; return { useOverlayTokens: () => tokens } })

// "Capture lane output" in the whole app, over the mock bridge: the command must read the focused
// lane and change nothing about it. Every bridge call made meanwhile is recorded.

let host: HTMLDivElement
let root: Root
let menu: (command: 'capture-lane-output') => void
let data: (id: string, d: string) => void
let calls: Array<[string, unknown[]]>
let result: () => Promise<LaneCaptureResult | null>
const saved: Record<string, unknown> = {}
const settle = (ms = 100) => settleFor(ms)
const named = (...fns: string[]) => calls.filter(([fn]) => fns.includes(fn))
const captures = () => named('captureLaneOutput').map(([, a]) => a[0] as LaneCaptureRequest)
const openLane = async (n: number) => { await act(async () => { host.querySelectorAll<HTMLElement>('[data-rail-session]')[n].click() }); await settle(200) }

beforeEach(async () => {
  const g = globalThis as Record<string, unknown>
  for (const k of ['ResizeObserver', 'fetch', 'matchMedia']) saved[k] = g[k]
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  g.fetch = async () => { throw new Error('refused') }
  localStorage.clear()
  installMockBridge()
  calls = []
  result = async () => ({ dir: '/tmp/captures/Code-x', rawOutputGone: false })
  const real = window.operator as unknown as Record<string, unknown>
  const own: Record<string, unknown> = {
    onMenuCommand: (cb: typeof menu) => { menu = cb; return () => {} },
    onTerminalData: (cb: typeof data) => { const prev = data; data = (id, d) => { prev?.(id, d); cb(id, d) }; return () => {} },
    captureLaneOutput: () => result(),
  }
  ;(window as { operator?: unknown }).operator = new Proxy(real, {
    get: (t, k: string) => {
      const f = own[k] ?? t[k]
      return typeof f === 'function' ? (...a: unknown[]) => { calls.push([k, a]); return (f as (...x: unknown[]) => unknown)(...a) } : f
    },
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(h(App)) })
  await settle(1200)
  await openLane(1)
}, 30_000)
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  data = undefined as never
  Object.assign(globalThis, saved)
  delete (window as { operator?: unknown }).operator
  localStorage.clear()
})
const run = async () => { calls.length = 0; await act(async () => { menu('capture-lane-output') }); await settle() }
/** Bridge calls that would change the lane: input, size, a restart, or another lane. */
const TOUCHES = ['terminalWrite', 'terminalSubmitWrite', 'terminalResize', 'terminalKill', 'terminalSpawn', 'terminalStart', 'setActiveSession', 'terminalHistory']

const toasts = () => [...host.querySelectorAll('[data-toast]')].map((t) => t.textContent!.replace(/\u00a0/g, ' '))

describe('Capture lane output', () => {
  it('reads the focused lane, touches nothing, and reveals the folder after it is written', async () => {
    const focused = document.activeElement
    expect(focused?.className).toContain('xterm-helper-textarea')
    let written = false
    result = async () => { await new Promise((r) => setTimeout(r, 20)); written = true; calls.push(['written', []]); return { dir: '/tmp/captures/Code-x', rawOutputGone: false } }
    await run()
    expect(written).toBe(true)
    expect(captures()).toHaveLength(1)
    expect(captures()[0].lane).toMatch(/\S/)
    expect(captures()[0].pane).toMatchObject({ active: true, bufferType: 'normal', atBottom: true, sizePx: { width: expect.any(Number), height: expect.any(Number) } })
    expect(named(...TOUCHES)).toEqual([])
    expect(document.activeElement).toBe(focused)
    expect(calls.map(([fn]) => fn).filter((fn) => ['written', 'revealPath'].includes(fn))).toEqual(['written', 'revealPath'])
    expect(named('revealPath')[0][1]).toEqual(['/tmp/captures/Code-x'])
    const toast = toasts().find((t) => t.includes('Lane output captured'))
    expect(toast).toContain('treat it as private')
    expect(toast).toContain('not sent anywhere')
  }, 30_000)

  it('a lane hidden behind the Preview: says so, and leaves its held output held', async () => {
    const id = () => captures()[0].terminalId
    await run()
    const tid = id()
    await act(async () => { host.querySelector<HTMLElement>('[data-main-view="preview"]')!.click() })
    await settle()
    await act(async () => { data(tid, '\x1b[38;5;239mprinted while hidden') })
    await run()
    await run()
    for (const c of captures()) {
      expect(c.terminalId).toBe(tid)
      expect(c.pane).toMatchObject({ active: false, heldOutput: '\x1b[38;5;239mprinted while hidden' })
      expect(c.pane!.buffers.normal.text).not.toContain('printed while hidden')
    }
    expect(named(...TOUCHES)).toEqual([])
  }, 30_000)

  it('a lane suspended in this run: says that the raw output is gone and only the buffers were written', async () => {
    result = async () => ({ dir: '/tmp/captures/Code-x', rawOutputGone: true })
    await run()
    expect(captures()[0].pane).not.toBeNull()
    const [toast] = toasts().filter((t) => t.includes('captured'))
    expect(toast).toContain('Only the terminal buffers were captured')
    expect(toast).toContain('The raw output is gone')
    expect(toast).not.toContain('Lane output captured')
    expect(named('revealPath')[0][1]).toEqual(['/tmp/captures/Code-x'])
  }, 30_000)

  it('a lane that is printing: the message says which file has the newest rows', async () => {
    await run()
    const tid = captures()[0].terminalId
    let on = true
    const t = getTerminal(tid)!
    const more = () => { if (on) t.write('x', more); t.write('y') }
    // Printing without a pause leaves timers little time, so a fixed wait here ended seconds late, after the
    // message had closed itself (3.5 s). The lane stops when the capture has been read, and that is waited for.
    result = async () => { on = false; return { dir: '/tmp/captures/Code-x', rawOutputGone: false } }
    more()
    await run()
    for (let i = 0; i < 100 && !captures().length; i++) await settle(PARSE_WAIT_MS / 100)
    await settle()
    expect(captures()[0].pane!.unparsedChars).toBeGreaterThan(0)
    expect(toasts().some((t) => t.includes('still printing, so its newest rows are only in history.bin'))).toBe(true)
    expect(named(...TOUCHES)).toEqual([])
  }, 30_000)

  it('a lane closed while the capture waits: says that, and not that it never had a terminal', async () => {
    await run()
    const tid = captures()[0].terminalId
    result = async () => null
    const pane = getPane(tid)!
    pane.term.write('x')
    calls.length = 0
    await act(async () => { menu('capture-lane-output'); unregisterTerminal(tid) })
    await settle()
    registerTerminal(tid, pane.term, pane)
    const all = toasts().join('\n')
    expect(all).toContain('The lane was closed during the capture')
    expect(all).not.toContain('Nothing to capture')
    expect(named('revealPath')).toEqual([])
  }, 30_000)

  it('says so when there is nothing to capture, or it failed, and reveals nothing', async () => {
    result = async () => null
    await run()
    expect(host.textContent!.replace(/\u00a0/g, ' ')).toContain('Nothing to capture')
    result = async () => { throw new Error('ENOSPC') }
    await run()
    expect(host.textContent!.replace(/\u00a0/g, ' ')).toContain('The lane output was not captured')
    expect(named('revealPath')).toEqual([])
  }, 30_000)
})
