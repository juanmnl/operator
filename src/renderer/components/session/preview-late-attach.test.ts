import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { installPanelGlobals, layOut, mountPanel, removePanelGlobals, settle, storeView, type PanelHarness } from './preview-panel-harness'

// L2 of Review #6419: leaving a lane while its Electron window was still attaching left main attached to
// that lane's app, so the next lane's Inspect and redlines went there.

let panel: PanelHarness
let undo: () => void
/** Main's side, by electron/src/main/preview-cdp.ts (tested in preview-cdp-attach.test.ts): a detach or a
 *  newer attach ends one that is still under way, which is then answered as not attached. */
let main: { attached: string | null; latest: number; finish: Record<string, () => Promise<void>>; asked: string[]; detaches: number }
let detachedCb: (reason: string) => void
let apps: string[]
let windows: number
const LANES = { a: { reserved: 1423 }, b: { reserved: 1424 } }

beforeEach(() => {
  main = { attached: null, latest: 0, finish: {}, asked: [], detaches: 0 }
  const detach = (reason: string) => {
    if (main.attached) setTimeout(() => act(() => detachedCb(reason)), 0)
    main.attached = null
  }
  installPanelGlobals({
    previewCdpTargets: async (t: string) => ({
      port: apps.includes(t) ? 9333 : null,
      targets: apps.includes(t) ? Array.from({ length: windows }, (_, i) => ({ id: `w${i}-${t}`, title: t, url: 'app://x' })) : [],
    }),
    previewCdpAttach: (_t: string, id: string) => {
      const mine = ++main.latest
      detach('switching')
      main.asked.push(id)
      return new Promise((done) => {
        main.finish[id] = async () => {
          const ok = mine === main.latest
          if (ok) main.attached = id
          await act(async () => { done(ok ? { ok } : { ok, error: 'moved on' }) })
          await settle()
        }
      })
    },
    previewCdpDetach: () => { main.latest++; main.detaches++; detach('detached') },
    onPreviewCdpDetached: (cb: (reason: string) => void) => { detachedCb = cb; return () => {} },
  })
  undo = layOut({ w: 426, h: 535 })
  storeView('a', { source: 'electron' })
  windows = 1
})
afterEach(() => { panel.unmount(); undo(); removePanelGlobals() })

describe('L2: an attach that finishes after its lane was left', () => {
  it('is let go in a lane that shows a web page', async () => {
    apps = ['t-a']
    panel = await mountPanel(LANES, 'a')
    expect(main.asked).toEqual(['w0-t-a'])
    await panel.setLane('b')
    await main.finish['w0-t-a']()
    expect(main.attached).toBeNull()
    expect(panel.frameSrc()).toBe('http://localhost:1424')
  })

  it('is let go when the Preview was closed', async () => {
    apps = ['t-a']
    panel = await mountPanel(LANES, 'a')
    panel.unmount()
    await main.finish['w0-t-a']()
    expect(main.attached).toBeNull()
  })

  for (const first of ['w0-t-a', 'w0-t-b']) {
    it(`leaves lane B on its own window, when ${first} finishes first`, async () => {
      apps = ['t-a', 't-b']
      storeView('b', { source: 'electron' })
      panel = await mountPanel(LANES, 'a')
      await panel.setLane('b')
      const { detaches } = main
      await main.finish[first]()
      await main.finish[first === 'w0-t-a' ? 'w0-t-b' : 'w0-t-a']()
      // B's window is asked for once, and A's late result makes the panel ask main for nothing.
      expect(main.asked).toEqual(['w0-t-a', 'w0-t-b'])
      expect(main.detaches).toBe(detaches)
      expect(main.attached).toBe('w0-t-b')
      expect(panel.host.querySelector('canvas')).not.toBeNull()
      expect(panel.host.textContent).not.toContain('Disconnected')
    })
  }

  it('shows no error for a window that another choice in the same lane replaced', async () => {
    apps = ['t-a']; windows = 2
    panel = await mountPanel(LANES, 'a')
    // In the page area while none is attached or being attached; after that in the bar's picker.
    const choose = async (id: string) => {
      const inPage = panel.host.querySelector<HTMLButtonElement>(`[data-electron-window="${id}"]`)
      if (inPage) { await act(async () => { inPage.click() }); return }
      await act(async () => { panel.host.querySelector<HTMLButtonElement>('button[data-electron-chip]')!.click() })
      await act(async () => { panel.host.querySelector<HTMLButtonElement>(`[data-menu-item="${id}"]`)!.click() })
    }
    await choose('w0-t-a'); await choose('w1-t-a')
    await main.finish['w0-t-a']()
    expect(panel.host.textContent).not.toContain('moved on')
    await main.finish['w1-t-a']()
    expect(main.attached).toBe('w1-t-a')
    expect(panel.host.querySelector('canvas')).not.toBeNull()
  })
})
