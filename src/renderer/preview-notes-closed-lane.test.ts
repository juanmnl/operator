import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { installMockBridge } from '../../dev/mock-bridge'
import { forgetHeld, heldDrafts } from './lib/preview-held'
import App from './App'
import { settleFor } from '../test-settle'

// Read once per Preview and passed to an Electron app's page, which no test here has. In jsdom the read matches
// every rule of every terminal's stylesheet, a second or more each time.
vi.mock('./lib/overlay-tokens', () => { const tokens = {}; return { useOverlayTokens: () => tokens } })

// F2 of Review #6427: a note left open in the Preview outlived its lane. The whole app is mounted,
// because lanes are closed in several places in DashboardView. The mock's lanes: s-code and s-res in one
// project, s-enc in another.

let host: HTMLDivElement
let root: Root
let deleted: string[]
let killed: string[]
let everyHalfMinute: Array<() => void>
const saved: Record<string, unknown> = {}
const realSetInterval = window.setInterval
const settle = (ms = 100) => settleFor(ms)
const held = () => ['main-s-code', 'main-s-res', 'main-s-enc', 'main-local-t2'].filter((l) => heldDrafts.get(l))
const hold = (lane: string) => act(() => heldDrafts.set(lane, { id: `note-${lane}`, xPct: 1, yPct: 1, note: 'text', route: '/', shotProject: 'p', isNew: true, shot: { path: '/s.png', w: 1, h: 1 } }))
const phase = (id: string, patch: object) => act(async () => { (window as unknown as { __mockPhase: (id: string, patch: object) => void }).__mockPhase(id, patch) })
const row = (id: string) => [...document.querySelectorAll<HTMLElement>('[data-rail-session]')].find((e) => e.dataset.railSession === id)!
const menuItem = async (on: HTMLElement, item: string) => {
  await act(async () => { on.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })) })
  await settle()
  const find = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((e) => e.textContent?.toLowerCase().includes(item))
  await act(async () => { find()!.click() })
  await settle()
  // An item that asks once more stays in the menu.
  if (find()) await act(async () => { find()!.click() })
  await settle(400)
}

beforeEach(async () => {
  const g = globalThis as Record<string, unknown>
  for (const k of ['ResizeObserver', 'fetch', 'matchMedia']) saved[k] = g[k]
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  g.fetch = async () => { throw new Error('refused') }
  everyHalfMinute = []
  window.setInterval = ((fn: () => void, ms: number) => {
    if (ms === 30_000) everyHalfMinute.push(fn)
    return realSetInterval(fn, ms)
  }) as typeof window.setInterval
  localStorage.clear()
  installMockBridge()
  deleted = []; killed = []
  const bridge = window.operator as unknown as Record<string, unknown>
  bridge.previewShotDelete = async (_project: string, id: string) => { deleted.push(id) }
  bridge.pendingReleases = async () => [] // unmocked it answers undefined, and no lane can be closed
  bridge.terminalKill = async (id: string) => { killed.push(id) }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(h(App)) })
  await settle(1500)
}, 30000)
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  forgetHeld()
  window.setInterval = realSetInterval
  Object.assign(globalThis, saved)
  delete (window as { operator?: unknown }).operator
  localStorage.clear()
})

describe('a note open in the Preview of a lane', () => {
  it('goes with its screenshot when the lane is closed, under either id, and no other lane loses its own', async () => {
    hold('main-s-res'); hold('main-local-t2'); hold('main-s-code')
    await menuItem(row('s-res'), 'close')
    expect(killed).toEqual(['t2'])
    expect(held()).toEqual(['main-s-code'])
    expect(deleted.sort()).toEqual(['note-main-local-t2', 'note-main-s-res'])
  })

  it('goes with every lane of a project that is closed', async () => {
    hold('main-s-code'); hold('main-s-res'); hold('main-s-enc')
    const project = [...document.querySelectorAll<HTMLElement>('[data-rail-accent]')].find((e) => e.textContent?.includes('operator'))!
    await menuItem(project, 'close project')
    await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="dialog"] button, [role="alertdialog"] button')].find((e) => /^(close|end)/i.test(e.textContent ?? ''))!.click() })
    await settle(600)
    expect(killed.sort()).toEqual(['t0', 't1', 't2'])
    expect(held()).toEqual(['main-s-enc'])
    expect(deleted.sort()).toEqual(['note-main-s-code', 'note-main-s-res'])
  })

  it('stays when the lane is only suspended by the automatic close, or left for another', async () => {
    hold('main-s-res')
    await act(async () => { row('s-code').click() })
    await settle()
    await phase('s-res', { phase: 'idle', lastActivityAt: '2026-01-01T00:00:00.000Z' })
    await act(async () => { for (const tick of everyHalfMinute) tick() })
    await settle(400)
    expect(killed).toEqual(['t2'])
    expect(held()).toEqual(['main-s-res'])
    expect(deleted).toEqual([])
  })
})
