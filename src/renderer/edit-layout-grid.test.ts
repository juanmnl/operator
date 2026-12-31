import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MOCK_SESSIONS, installMockBridge } from '../../dev/mock-bridge'
import type { SavedSession } from '../shared/types'
import App from './App'
import { deriveProjectId } from './lib/project-id'
import { settleFor } from '../test-settle'

// Read once per Preview and passed to an Electron app's page, which no test here has. In jsdom the read matches
// every rule of every terminal's stylesheet, a second or more each time.
vi.mock('./lib/overlay-tokens', () => { const tokens = {}; return { useOverlayTokens: () => tokens } })

// ⌘K "Preview: Edit layout grid…" in the whole app: DashboardView turns the grid on for the lane and
// asks the Preview, which may be in the main view or in the side panel, for its View band. The band's
// own rules are in components/session/preview-view-band.test.ts.

const EDIT_GRID = 'Preview: Edit layout grid…'

let host: HTMLDivElement
let root: Root
/** Puts back a session of the mock bridge that a test changed. */
let restore = () => {}
const saved: Record<string, unknown> = {}
const settle = (ms = 100) => settleFor(ms)
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click() }); await settle() }
const one = (sel: string) => host.querySelector<HTMLElement>(sel)
const showLane = (id: string) => click(one(`[data-rail-session="${id}"]`)!)
/** The panel's tab, opening the panel first when it is closed. */
const showTab = async (tab: string) => {
  if (!one('[data-panel-tab]')) await click([...host.querySelectorAll('button')].find((b) => b.title.startsWith('Show side panel'))!)
  await click(one(`[data-panel-tab="${tab}"]`)!)
}
const hidePanel = () => click([...host.querySelectorAll('button')].find((b) => b.title.startsWith('Hide side panel'))!)

const openPalette = async () => {
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })) })
  await settle()
}
const rows = () => [...host.querySelectorAll<HTMLElement>('[data-command-palette] [data-row]')]
const row = (label: string) => rows().find((r) => r.textContent!.startsWith(label))
/** Whether the open palette has the action; closes it again. */
const offered = async () => {
  await openPalette()
  expect(rows().length).toBeGreaterThan(5)
  const has = !!row(EDIT_GRID)
  await click(one('[data-command-palette]')!)
  return has
}
const editGrid = async () => {
  await openPalette()
  await click(row(EDIT_GRID)!)
  expect(one('[data-command-palette]')).toBeNull()
}

/** Whether the View band is open, and its Grid switch: null while the band is closed. */
const bandGrid = () => one('[data-view-section="Grid"] [role="switch"]')?.getAttribute('aria-checked') ?? null
const gridSettings = () => one('[data-view-section="Grid"]')?.textContent ?? ''
/** The lane's layout as stored, which is what comes back after a restart. */
const stored = (id: string) => (JSON.parse(localStorage.getItem('operator.sessionLayouts') ?? '{}') as Record<string, { tools?: { grid?: boolean }; mainView?: string; panelTab?: string }>)[id]
const storedGrid = (id: string) => stored(id)?.tools?.grid ?? false

beforeEach(async () => {
  const g = globalThis as Record<string, unknown>
  for (const k of ['ResizeObserver', 'fetch', 'matchMedia']) saved[k] = g[k]
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  // The lane's app answers, so the band shows what it shows over a page.
  g.fetch = async () => new Response('')
  saved.scrollIntoView = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = () => {}
  localStorage.clear()
  installMockBridge()
  const bridge = window.operator as unknown as Record<string, unknown>
  bridge.sessionPorts = async () => [{ port: 5173, attributed: 'sniffed' }]
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
const start = async () => {
  await act(async () => { root.render(h(App)) })
  await settle(1500)
}
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  restore()
  restore = () => {}
  const { scrollIntoView, ...globals } = saved
  Object.assign(globalThis, globals)
  Element.prototype.scrollIntoView = scrollIntoView as typeof Element.prototype.scrollIntoView
  delete (window as { operator?: unknown }).operator
  localStorage.clear()
})

describe('⌘K "Preview: Edit layout grid…"', () => {
  it('turns the grid on and opens the View band, with the Preview in the side panel', async () => {
    await start()
    await showLane('s-code')
    await showTab('preview')
    expect([bandGrid(), storedGrid('s-code')]).toEqual([null, false])
    await editGrid()
    expect([bandGrid(), storedGrid('s-code')]).toEqual(['true', true])
    expect(gridSettings()).toContain('saved to\u00a0operator')

    // Closed by its button, it opens again; the grid is not switched off by asking twice.
    await click(one('[data-preview-view]')!)
    expect(bandGrid()).toBeNull()
    await editGrid()
    expect([bandGrid(), storedGrid('s-code')]).toEqual(['true', true])
    // Asked for while it is open, it stays open.
    await editGrid()
    expect(bandGrid()).toBe('true')
  }, 30_000)

  it('does the same with the Preview in the main view, and a move to the panel does not ask again', async () => {
    await start()
    await showLane('s-code')
    await click(one('[data-main-view="preview"]')!)
    expect(bandGrid()).toBeNull()
    await editGrid()
    expect([bandGrid(), storedGrid('s-code')]).toEqual(['true', true])
    await click(one('[data-preview-view]')!)
    await showTab('preview')
    expect(one('[data-preview-view]')).not.toBeNull()
    expect([bandGrid(), storedGrid('s-code')]).toEqual([null, true])
  }, 30_000)

  it('is offered only while the Preview is on screen: not with the panel closed or on Artifacts or Diff', async () => {
    await start()
    await showLane('s-code')
    const seen: Record<string, boolean> = {}
    for (const tab of ['preview', 'artifacts', 'diff']) { await showTab(tab); seen[tab] = await offered() }
    await showTab('preview')
    await hidePanel()
    seen.closed = await offered()
    // In the main view it does not depend on the panel.
    await click(one('[data-main-view="preview"]')!)
    seen.main = await offered()
    await showTab('diff')
    seen.mainWithDiff = await offered()
    expect(seen).toEqual({ preview: true, artifacts: false, diff: false, closed: false, main: true, mainWithDiff: true })
    await editGrid()
    expect([bandGrid(), stored('s-code').mainView, stored('s-code').panelTab]).toEqual(['true', 'preview', 'diff'])
  }, 30_000)

  it('works in a lane with no project, whose grid settings say they are not saved', async () => {
    // A lane has no project when the project was forgotten while the lane ran. It is not on the rail,
    // and the palette still lists it.
    const cwd = '/tmp/forgotten'
    localStorage.setItem('operator.forgottenProjects', JSON.stringify([deriveProjectId(cwd)]))
    const bridge = window.operator as unknown as Record<string, unknown>
    const { loadSessions, terminalList } = window.operator
    bridge.loadSessions = async () => (await loadSessions() as SavedSession[]).map((s) => (s.terminalId === 't1' ? { ...s, cwd, projectId: undefined } : s))
    bridge.terminalList = async () => (await terminalList()).map((t) => (t.id === 't1' ? { ...t, cwd, projectId: undefined } : t))
    bridge.inspectRepo = async () => ({ isRepo: false })
    const s = MOCK_SESSIONS.find((x) => x.id === 's-code')!
    const before = { ...s }
    restore = () => Object.assign(s, before)
    Object.assign(s, { workingDirectory: cwd, projectId: undefined, projectName: 'forgotten' })
    await start()
    expect(one('[data-rail-session="s-code"]')).toBeNull()
    await openPalette()
    await click(rows().find((r) => r.textContent!.includes(cwd))!)
    await showTab('preview')
    await editGrid()
    expect([bandGrid(), storedGrid('s-code')]).toEqual(['true', true])
    expect(gridSettings()).toContain('not saved: this lane has no\u00a0project')
    // A preset still applies, in memory.
    await openPalette()
    await click(row('Preview: Grid — 8 columns')!)
    await openPalette()
    expect(row('Preview: Grid — 8 columns ✓')).toBeDefined()
  }, 30_000)

  it('is for the lane it was used in: another lane keeps its grid off and its band closed', async () => {
    await start()
    await showLane('s-res')
    await showTab('preview')
    await showLane('s-code')
    await showTab('preview')
    await editGrid()
    await showLane('s-res')
    expect(one('[data-preview-view]')).not.toBeNull()
    expect([bandGrid(), storedGrid('s-res')]).toEqual([null, false])
    // Back: the grid is still on, and the band, closed by the change, does not open by itself.
    await showLane('s-code')
    expect([bandGrid(), storedGrid('s-code')]).toEqual([null, true])
    // Nor in a lane whose Preview is drawn for the first time after the action.
    await editGrid()
    await showLane('s-op')
    await showTab('artifacts')
    await showTab('preview')
    expect([bandGrid(), storedGrid('s-op')]).toEqual([null, false])
  }, 30_000)
})
