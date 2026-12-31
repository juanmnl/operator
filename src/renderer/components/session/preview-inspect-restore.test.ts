import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { click, installPanelGlobals, layOut, mountPanel, removePanelGlobals, settle, storeView, type PanelHarness } from './preview-panel-harness'

// M1 of Review #6419: a lane restored in Inspect showed Inspect as on and never opened the inspector,
// because the effect that opens it ran before the page was on the stage and not again. What matters is
// what main was told, so the calls go to a stand-in with main's own rules.

let panel: PanelHarness
let undo: () => void
let main: { opens: string[]; active: boolean; config: { inspect: boolean; redlines: boolean } | null }
let up: boolean
const LANES = { a: { reserved: 1423 }, b: { reserved: 1424 } }
/** The page has the scripts and their settings only when both were sent, in this order or the other. */
const running = () => (main.active && main.config ? { inspect: main.config.inspect, redlines: main.config.redlines } : null)

beforeEach(() => {
  up = true
  main = { opens: [], active: false, config: null }
  installPanelGlobals({
    // As electron/src/main/preview-inspect.ts: `close` drops the configuration.
    previewInspectOpen: async (url: string) => { main.opens.push(url); main.active = true },
    previewInspectClose: () => { main.active = false; main.config = null },
    previewInspectConfigure: (c: { inspect: boolean; redlines: boolean }) => { main.config = c },
  }, () => up)
  undo = layOut({ w: 426, h: 535 })
})
afterEach(() => { panel.unmount(); undo(); removePanelGlobals() })

describe('M1: the inspector starts for a lane that is already in Inspect', () => {
  it('after a window reload, once, and is closed on leaving Inspect', async () => {
    storeView('a', { mode: 'inspect' })
    panel = await mountPanel(LANES, 'a')
    expect(main.opens).toEqual(['http://localhost:1423'])
    expect(running()).toEqual({ inspect: true, redlines: false })
    await click(panel.button('Interact'))
    await settle()
    expect(main.opens).toHaveLength(1)
    expect(main.active).toBe(false)
  })

  it('on a switch to that lane, once and for its own page, and is closed on the way back', async () => {
    storeView('b', { mode: 'inspect' })
    panel = await mountPanel(LANES, 'a')
    expect(main.opens).toEqual([])
    await panel.setLane('b')
    expect(main.opens).toEqual(['http://localhost:1424'])
    expect(running()).toEqual({ inspect: true, redlines: false })
    await panel.setLane('a')
    expect(main.opens).toHaveLength(1)
    expect(main.active).toBe(false)
  })

  it('on a switch between two lanes in Inspect, once for each', async () => {
    storeView('a', { mode: 'inspect' })
    storeView('b', { mode: 'inspect' })
    panel = await mountPanel(LANES, 'a')
    await panel.setLane('b')
    expect(main.opens).toEqual(['http://localhost:1423', 'http://localhost:1424'])
    expect(running()).toEqual({ inspect: true, redlines: false })
  })

  it('for remembered redlines after a reload', async () => {
    panel = await mountPanel(LANES, 'a', { redlines: { on: true }, onRedlinesToggle: () => {} })
    expect(main.opens).toEqual(['http://localhost:1423'])
    expect(running()).toEqual({ inspect: false, redlines: true })
  })

  it('again with its settings when the page is another one, or is reloaded', async () => {
    storeView('a', { mode: 'inspect' })
    panel = await mountPanel(LANES, 'a')
    await panel.setPath('/admin')
    expect(main.opens[main.opens.length - 1]).toBe('http://localhost:1423/admin')
    expect(running()).toEqual({ inspect: true, redlines: false })
    const before = main.opens.length
    await click(panel.byTitle('Reload'))
    await settle()
    expect(main.opens).toHaveLength(before + 1)
    expect(running()).toEqual({ inspect: true, redlines: false })
  })

  it('not while nothing answers, and when the server comes up', async () => {
    up = false
    storeView('a', { mode: 'inspect' })
    panel = await mountPanel(LANES, 'a')
    expect(main.opens).toEqual([])
    up = true
    await click(panel.button('Retry'))
    await settle()
    expect(main.opens).toEqual(['http://localhost:1423'])
    expect(running()).toEqual({ inspect: true, redlines: false })
  })
})

// `pageKey` in the effect that sends the settings: with an Electron app the page changes with the attached
// window, while everything else the effect looks at stays the same.
it('another window of an Electron app gets the settings too', async () => {
  let detached: (reason: string) => void = () => {}
  let answer: () => void = () => {}
  const windows = ['w1', 'w2']
  let app: { window: string | null; config: unknown } = { window: null, config: null }
  Object.assign(window.operator, {
    previewCdpTargets: async () => ({ port: 9333, targets: windows.map((id) => ({ id, title: id, url: 'app://x' })) }),
    // As electron/src/main/preview-cdp.ts: an attach drops the connection before it, with its settings.
    previewCdpAttach: (_t: string, id: string) => new Promise((done) => {
      answer = () => { if (app.window) detached('switching'); app = { window: id, config: null }; done({ ok: true }) }
    }),
    previewCdpDetach: () => { app = { window: null, config: null } },
    onPreviewCdpDetached: (cb: (reason: string) => void) => { detached = cb; return () => {} },
    previewInspectClose: () => {},
    previewInspectConfigure: (c: { inspect: boolean }) => { app.config = c.inspect },
  })
  storeView('a', { mode: 'inspect', source: 'electron' })
  panel = await mountPanel(LANES, 'a')
  const choose = async (id: string) => {
    // In the page area while no window is attached; after that in the bar's window picker.
    const inPage = panel.host.querySelector<HTMLButtonElement>(`[data-electron-window="${id}"]`)
    if (inPage) await act(async () => { inPage.click() })
    else {
      await act(async () => { panel.host.querySelector<HTMLButtonElement>('button[data-electron-chip]')!.click() })
      await act(async () => { panel.host.querySelector<HTMLButtonElement>(`[data-menu-item="${id}"]`)!.click() })
    }
    // Main's two messages, the old window gone and the new one attached, arrive before the next render.
    await act(async () => { answer() })
    await settle()
  }
  for (const id of windows) {
    await choose(id)
    expect(app).toEqual({ window: id, config: true })
  }
})
