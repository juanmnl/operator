import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { installPanelGlobals, layOut, mountPanel, removePanelGlobals, settle, storeView, type PanelHarness } from './preview-panel-harness'

// L2 of Review #6419: leaving a lane while its Electron window was still attaching left main attached to
// that lane's app, so the next lane's Inspect and redlines went there.

let panel: PanelHarness
let undo: () => void
/** Main's side, by electron/src/main/preview-cdp.ts: a detach before the connection is made drops nothing,
 *  and the connection made last is the one it keeps. */
let main: { attached: string | null; finish: Record<string, () => Promise<void>>; asked: string[] }
let detachedCb: (reason: string) => void
let apps: string[]
const LANES = { a: { reserved: 1423 }, b: { reserved: 1424 } }

beforeEach(() => {
  main = { attached: null, finish: {}, asked: [] }
  const detach = (reason: string) => {
    if (main.attached) setTimeout(() => act(() => detachedCb(reason)), 0)
    main.attached = null
  }
  installPanelGlobals({
    previewCdpTargets: async (t: string) => ({ port: apps.includes(t) ? 9333 : null, targets: apps.includes(t) ? [{ id: `w-${t}`, title: t, url: 'app://x' }] : [] }),
    previewCdpAttach: (t: string) => {
      detach('switching')
      main.asked.push(t)
      return new Promise((done) => {
        main.finish[t] = async () => { main.attached = t; await act(async () => { done({ ok: true }) }); await settle() }
      })
    },
    previewCdpDetach: () => detach('detached'),
    onPreviewCdpDetached: (cb: (reason: string) => void) => { detachedCb = cb; return () => {} },
  })
  undo = layOut({ w: 426, h: 535 })
  storeView('a', { source: 'electron' })
})
afterEach(() => { panel.unmount(); undo(); removePanelGlobals() })

describe('L2: an attach that finishes after its lane was left', () => {
  it('is let go in a lane that shows a web page', async () => {
    apps = ['t-a']
    panel = await mountPanel(LANES, 'a')
    expect(main.asked).toEqual(['t-a'])
    await panel.setLane('b')
    await main.finish['t-a']()
    expect(main.attached).toBeNull()
    expect(panel.frameSrc()).toBe('http://localhost:1424')
  })

  it('is let go when the Preview was closed', async () => {
    apps = ['t-a']
    panel = await mountPanel(LANES, 'a')
    panel.unmount()
    await main.finish['t-a']()
    expect(main.attached).toBeNull()
  })

  for (const first of ['t-a', 't-b']) {
    it(`leaves lane B on its own window, when ${first} finishes first`, async () => {
      apps = ['t-a', 't-b']
      storeView('b', { source: 'electron' })
      panel = await mountPanel(LANES, 'a')
      await panel.setLane('b')
      expect(main.asked).toEqual(['t-a', 't-b'])
      await main.finish[first]()
      await main.finish[first === 't-a' ? 't-b' : 't-a']()
      // B's window is asked for again if A's late one replaced it.
      if (main.asked.length > 2) await main.finish['t-b']()
      expect(main.attached).toBe('t-b')
      expect(panel.host.querySelector('canvas')).not.toBeNull()
      expect(panel.host.textContent).not.toContain('Disconnected')
    })
  }
})
