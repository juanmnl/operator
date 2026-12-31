import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { click, chooseWidth, shownWidth, shownSource, sourceButton, installPanelGlobals, layOut, mountPanel, removePanelGlobals, settle, storedView, storeView, type PanelHarness } from './preview-panel-harness'

// D8 of the Preview audit (2026-12-29): the device width, the pointer mode and the source went back to
// Fit, Interact and Web after a window reload, and when the Preview moved to the other slot.

let panel: PanelHarness
let undo: () => void
/** Lanes whose project is an Electron app, by terminal: its windows. */
let apps: Record<string, string[]>
let attached: string[]
let detachedCb: (reason: string) => void

const LANES = { a: { reserved: 1423 }, b: { reserved: 1424 } }
const lit = (label: string) => [...panel.host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)?.style.color === 'var(--accent)'
const width = () => [shownWidth(panel.host)]
const mode = () => ['Interact', 'Annotate', 'Inspect'].filter(lit)
const source = () => { const on = shownSource(panel.host); return on === 'electron' ? ['App'] : on === 'web' ? ['Web'] : [] }
const frame = () => panel.host.querySelector('iframe')
const mount = async (first = 'a') => { panel = await mountPanel(LANES, first) }
/** The window reloads: the page's state is gone and localStorage is not. */
const reload = async (first = 'a') => { panel.unmount(); await mount(first) }

beforeEach(() => {
  apps = {}
  attached = []
  let connected = false
  installPanelGlobals({
    previewCdpTargets: async (t: string) => ({ port: apps[t] ? 9333 : null, targets: (apps[t] ?? []).map((id) => ({ id, title: id, url: 'app://x' })) }),
    previewCdpAttach: async (t: string, id: string) => { attached.push(`${t} ${id}`); connected = true; return { ok: true } },
    // Main says so when it lets go of a window, whoever asked (electron/src/main/preview-cdp.ts).
    previewCdpDetach: () => { if (connected) { connected = false; setTimeout(() => act(() => detachedCb('detached')), 0) } },
    onPreviewCdpDetached: (cb: (reason: string) => void) => { detachedCb = cb; return () => {} },
  })
  undo = layOut({ w: 426, h: 535 })
})
afterEach(() => { panel.unmount(); undo(); removePanelGlobals() })

describe('D8: width, mode and source are remembered per lane', () => {
  it('after a window reload', async () => {
    apps['t-a'] = []
    await mount()
    await chooseWidth(panel.host, '768')
    await click(panel.button('Annotate'))
    await reload()
    expect([width(), mode(), source()]).toEqual([['768'], ['Annotate'], ['Web']])
    expect(frame()!.style.width).toBe('768px')
    expect(panel.host.querySelector('[data-annotate-overlay]')).not.toBeNull()
    await click(panel.button('Inspect'))
    await reload()
    expect(mode()).toEqual(['Inspect'])
    await click(sourceButton(panel.host, 'electron'))
    await settle()
    await reload()
    expect(source()).toEqual(['App'])
    expect(frame()).toBeNull()
  })

  it('when the Preview moves between the side panel and the main view', async () => {
    await mount()
    await chooseWidth(panel.host, '1280')
    await click(panel.button('Annotate'))
    for (let i = 0; i < 2; i++) {
      await panel.moveSlot()
      expect([width(), mode()]).toEqual([['1280'], ['Annotate']])
      expect(frame()!.style.width).toBe('1280px')
    }
  })

  it('and never shown in another lane, which the panel is not mounted again for', async () => {
    apps['t-a'] = []
    apps['t-b'] = []
    storeView('b', { width: 375, mode: 'inspect' })
    await mount()
    await chooseWidth(panel.host, '768')
    await click(panel.button('Annotate'))
    await click(sourceButton(panel.host, 'electron'))
    await panel.setLane('b')
    expect([width(), mode(), source()]).toEqual([['375'], ['Inspect'], ['Web']])
    expect(frame()!.style.width).toBe('375px')
    await click(panel.button('Interact'))
    await panel.setLane('a')
    // The width has no controls on the Electron source, where the app window sets its own size; the
    // lane's width is kept all the same and is back with the web source.
    expect([width(), source()]).toEqual([['768'], ['App']])
    expect(storedView('a')).toEqual({ width: 768, mode: 'annotate', source: 'electron' })
    expect(storedView('b')).toEqual({ width: 375, mode: 'interact', source: 'web' })
  })
})

describe('D8: the remembered Electron source', () => {
  it('shows the web page in a lane that no longer has a debugging port', async () => {
    apps['t-a'] = []
    storeView('a', { source: 'electron' })
    await mount()
    expect(source()).toEqual(['App'])
    delete apps['t-a']
    await reload()
    expect(frame()?.getAttribute('src')).toBe('http://localhost:1423')
    expect(panel.host.textContent).not.toContain('No Electron app')
  })

  it('attaches the lane\'s window again after a visit to another lane', async () => {
    apps['t-a'] = ['main']
    apps['t-b'] = ['other']
    storeView('a', { source: 'electron' })
    storeView('b', { source: 'electron' })
    await mount()
    await panel.setLane('b')
    await panel.setLane('a')
    expect(attached).toEqual(['t-a main', 't-b other', 't-a main'])
    expect(panel.host.querySelector('canvas')).not.toBeNull()
    expect(panel.host.textContent).not.toContain('Disconnected')
  })

  it('is not changed by a link opened from the terminal, which shows the web page', async () => {
    apps['t-a'] = []
    storeView('a', { source: 'electron' })
    await mount()
    await panel.visit('http://localhost:4000/x')
    expect(panel.frameSrc()).toBe('http://localhost:4000/x')
    expect(storedView('a')!.source).toBe('electron')
    await reload()
    expect(source()).toEqual(['App'])
  })

  it('gives way to the web page when the link\'s address is kept', async () => {
    apps['t-a'] = []
    storeView('a', { source: 'electron' })
    await mount()
    expect(frame()).toBeNull()
    await panel.visit('http://localhost:4000/x')
    await click(panel.host.querySelector('[data-preview-visit-keep]')!)
    await settle()
    expect(panel.frameSrc()).toBe('http://localhost:4000/x')
    await reload()
    expect(panel.frameSrc()).toBe('http://localhost:4000/x')
  })

  it('and when the link is the address the lane has anyway', async () => {
    apps['t-a'] = []
    storeView('a', { source: 'electron' })
    await mount()
    await panel.visit('http://localhost:1423/')
    expect(panel.host.querySelector('[data-preview-visit]')).toBeNull()
    expect(panel.frameSrc()).toBe('http://localhost:1423')
    expect(storedView('a')!.source).toBe('web')
  })
})
