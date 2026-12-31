import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { click, installPanelGlobals, layOut, mountPanel, press, removePanelGlobals, resizePanel, settle, sourceButton, storeView, wait, type PanelHarness } from './preview-panel-harness'
import { electronTiming } from './PreviewElectron'

// THE ELECTRON SOURCE'S ROW AND STATES, in the real panel held as DashboardView holds it (one panel,
// not mounted again when the lane changes). Main's side is modelled on electron/src/main/preview-cdp.ts:
// a newer attach or a detach ends one that is under way, and a lost app is reported once.
//
// Review #6441 P1: after the app disconnected, a lane with one window had nothing to press.
// Review #6441 N1: while an attach took its time, the page area said no app was answering.

let panel: PanelHarness
let undo: () => void
interface Win { id: string; title: string; url: string }
let main: {
  attached: string | null; latest: number; asked: string[]; detaches: number
  /** What each lane's app has. */
  windows: Record<string, Win[]>
  /** Attaches that answer only when finished by hand. */
  held: boolean
  finish: Record<string, (ok?: boolean, error?: string) => Promise<void>>
  /** `previewInspectSetVisible` calls. */
  visible: boolean[]
  /** `previewCdpReload` calls, as `lane window`. */
  reloads: string[]
  /** How long reading the app's windows takes. */
  targetsMs: number
}
let detachedCb: (reason: string) => void
type Frame = { data: string; cssWidth: number; cssHeight: number }
/** The hook and the canvas both listen. */
let frameCbs: Set<(f: Frame) => void>
/** Each test's run of main: a timer left by the test before does nothing in the next. */
let run = 0
const LANES = { a: { reserved: 1423 }, b: { reserved: 1424 } }
const win = (id: string, title = id): Win => ({ id, title, url: 'app://x' })
const text = () => panel.host.textContent ?? ''
const q = <T extends Element = HTMLElement>(sel: string) => panel.host.querySelector<T>(sel)
const chip = () => q('[data-electron-chip]')!
const empty = () => q('[data-electron-empty]')?.dataset.electronEmpty ?? null
/** The app goes away under an attached window. */
const lose = async (reason = 'target_closed') => { main.attached = null; await act(async () => { detachedCb(reason) }); await settle() }

beforeEach(() => {
  main = { attached: null, latest: 0, asked: [], detaches: 0, windows: {}, held: false, finish: {}, visible: [], reloads: [], targetsMs: 0 }
  frameCbs = new Set()
  const mine = ++run
  const drop = (reason: string) => {
    if (main.attached) setTimeout(() => { if (mine === run) detachedCb(reason) }, 0)
    main.attached = null
  }
  installPanelGlobals({
    previewCdpTargets: async (t: string) => {
      if (main.targetsMs) await new Promise((r) => setTimeout(r, main.targetsMs))
      return { port: t in main.windows ? 9333 : null, targets: main.windows[t] ?? [] }
    },
    previewCdpAttach: (t: string, id: string) => {
      const asked = ++main.latest
      drop('switching')
      main.asked.push(id)
      return new Promise((done) => {
        // Answered by hand, inside the test's own act; or by a timer, which a wait in the test covers
        // (an act of its own there would overlap the test's).
        const answer = (ok = true, error = 'moved on'): boolean => {
          if (mine !== run) return false
          const good = ok && asked === main.latest && (main.windows[t] ?? []).some((w) => w.id === id)
          if (good) main.attached = id
          done(good ? { ok: true } : { ok: false, error: asked === main.latest ? (ok ? 'No such window' : error) : 'moved on' })
          return good
        }
        const frame = () => { for (const cb of frameCbs) cb({ data: '', cssWidth: 900.4, cssHeight: 620 }) }
        if (main.held) {
          main.finish[id] = async (ok, error) => {
            let good = false
            await act(async () => { good = answer(ok, error) })
            if (good) await act(async () => { frame() })
            await settle()
          }
        } else setTimeout(() => { if (answer()) setTimeout(frame, 0) }, 5)
      })
    },
    // As main: only the attached window is reloaded.
    previewCdpReload: async (t: string, id: string) => { main.reloads.push(`${t} ${id}`); return main.attached === id ? { ok: true } : { ok: false, error: 'That window is not the one Preview is attached to.' } },
    previewCdpDetach: () => { main.latest++; main.detaches++; drop('detached') },
    onPreviewCdpDetached: (cb: (reason: string) => void) => { detachedCb = cb; return () => {} },
    onPreviewCdpFrame: (cb: (f: Frame) => void) => { frameCbs.add(cb); return () => { frameCbs.delete(cb) } },
    previewInspectSetVisible: (v: boolean) => { main.visible.push(v) },
    previewInspectOpen: async () => {}, previewInspectClose: () => {}, previewInspectSetBounds: () => {}, previewInspectConfigure: () => {},
  })
  undo = layOut({ w: 426, h: 535 })
  storeView('a', { source: 'electron' })
  electronTiming.slowMs = 8000
})
afterEach(() => { panel.unmount(); run++; undo(); removePanelGlobals() })

describe('the row of the Electron source', () => {
  it('names the attached window and its size, and has none of the web controls', async () => {
    main.windows = { 't-a': [win('w1', 'Grid app')] }
    panel = await mountPanel(LANES, 'a')
    await settle()
    expect(chip().dataset.electronChip).toBe('attached')
    expect(q('[data-electron-chip-name]')!.textContent).toBe('Grid app')
    expect(q('[data-electron-chip-size]')!.textContent).toBe('· 900 × 620')
    // One window: the chip is not a button.
    expect(chip().tagName).toBe('SPAN')
    for (const label of ['Back', 'Forward', 'Open in browser', 'Back to /']) expect(q(`button[aria-label="${label}"]`), label).toBeNull()
    // Its Reload is the app window's, not the web page's.
    expect(panel.host.querySelectorAll('button[aria-label="Reload"]').length).toBe(1)
    expect(q('[data-electron-reload]')!.title).toBe('Reload the app window')
    expect(q('input[placeholder="/"]')).toBeNull()
    expect(q('button[title="Choose which server to preview"]')).toBeNull()
    // The width is the app window's: the View band says so and has no width controls.
    await click(q('[data-preview-view]')!)
    expect(q('[data-view-section="Width"] [data-view-line]')!.textContent).toBe('Set by the app window: 900 × 620')
    expect(panel.host.querySelectorAll('[data-view-section="Width"] button, [data-view-section="Width"] input').length).toBe(0)
    expect(q('[data-preview-readout]')).toBeNull()
    expect(q('button[aria-label="Screenshot"]')).not.toBeNull()
    expect(q('[data-preview-source]')).not.toBeNull()
  })

  it('a window with no title is named by its address', async () => {
    main.windows = { 't-a': [{ id: 'w1', title: ' ', url: 'app://index.html' }] }
    panel = await mountPanel(LANES, 'a')
    await settle()
    expect(q('[data-electron-chip-name]')!.textContent).toBe('app://index.html')
  })

  it('the web source keeps its controls, and the word is lane', async () => {
    main.windows = { 't-a': [win('w1')] }
    storeView('a', { source: 'web' })
    panel = await mountPanel(LANES, 'a')
    // Wide enough for all of them to be on the bar.
    await resizePanel(603)
    for (const label of ['Back', 'Forward', 'Reload', 'Open in browser']) expect(q(`button[aria-label="${label}"]`), label).not.toBeNull()
    expect(q('[data-electron-chip]')).toBeNull()
    expect(panel.host.innerHTML).not.toMatch(/\bsession\b/i)
  })
})

describe('N1: an attach under way is said to be that', () => {
  it('never reads "No Electron app is answering" while attaching, however long it takes', async () => {
    main.windows = { 't-a': [win('w1', 'Grid app')] }
    main.held = true
    panel = await mountPanel(LANES, 'a')
    expect(main.asked).toEqual(['w1'])
    expect(empty()).toBe('attaching')
    expect(chip().textContent).toBe('Attaching to Grid app…')
    expect(text()).not.toContain('No Electron app is answering')
    expect(q('[data-electron-retry]')).toBeNull()
    // Slower than the two-second read of the windows: it is not asked for a second time.
    await wait(2300)
    expect(main.asked).toEqual(['w1'])
    expect(empty()).toBe('attaching')
    expect(text()).not.toContain('No Electron app is answering')
    await main.finish.w1()
    expect(chip().dataset.electronChip).toBe('attached')
    expect(q('canvas')).not.toBeNull()
  }, 15_000)

  it('after a while it offers Retry, which asks for the window again', async () => {
    main.windows = { 't-a': [win('w1', 'Grid app')] }
    main.held = true
    electronTiming.slowMs = 600
    panel = await mountPanel(LANES, 'a')
    expect(q('[data-electron-retry]')).toBeNull()
    await wait(700)
    expect(text()).toContain('This is taking longer than')
    expect(q('[data-electron-retry="bar"]')).not.toBeNull()
    await click(q('[data-electron-retry="page"]')!)
    await settle()
    expect(main.asked).toEqual(['w1', 'w1'])
    // The first one answers late, as refused: no error is shown for it.
    await main.finish.w1()
    expect(chip().dataset.electronChip).toBe('attached')
  })

  it('"no app" is said only when the app has no window and nothing is being attached', async () => {
    main.windows = { 't-a': [] }
    panel = await mountPanel(LANES, 'a')
    expect(empty()).toBe('none')
    expect(text()).toContain('No Electron app is answering on port')
    expect(chip().textContent).toBe('No app on :9333')
    // The app starts: Retry finds it without waiting for the next read.
    main.windows['t-a'] = [win('w1')]
    await click(q('[data-electron-retry="page"]')!)
    await settle()
    expect(chip().dataset.electronChip).toBe('attached')
  })
})

describe('P1: a lost connection can be retried', () => {
  it('with one window: Disconnected, and Retry attaches it again', async () => {
    main.windows = { 't-a': [win('w1', 'Grid app')] }
    panel = await mountPanel(LANES, 'a')
    await settle()
    expect(main.asked).toEqual(['w1'])
    await lose()
    expect(empty()).toBe('error')
    expect(chip().textContent).toBe('Disconnected')
    expect(text()).toContain('Disconnected from Grid app')
    // Retry takes room on the row: at 360 the source control is in More while it is there.
    await resizePanel(360)
    expect([q('[data-preview-source]'), q('[data-preview-more]') !== null]).toEqual([null, true])
    await resizePanel(426)
    expect(q('[data-preview-source]')).not.toBeNull()
    // It stays lost over the next reads of the windows: no attach is asked for behind the user's back.
    await wait(2300)
    expect(main.asked).toEqual(['w1'])
    await click(q('[data-electron-retry="bar"]')!)
    await settle()
    expect(main.asked).toEqual(['w1', 'w1'])
    expect(chip().dataset.electronChip).toBe('attached')
    expect(q('[data-electron-retry]')).toBeNull()
  }, 15_000)

  it('the app was started again and its window has a new id: Retry attaches the new one', async () => {
    main.windows = { 't-a': [win('w1', 'Grid app')] }
    panel = await mountPanel(LANES, 'a')
    await settle()
    await lose()
    main.windows['t-a'] = [win('w9', 'Grid app')]
    await click(q('[data-electron-retry="page"]')!)
    await settle()
    expect(main.asked).toEqual(['w1', 'w9'])
    expect(main.attached).toBe('w9')
    expect(chip().dataset.electronChip).toBe('attached')
  })

  it('the app is gone: Retry says no app is answering', async () => {
    main.windows = { 't-a': [win('w1')] }
    panel = await mountPanel(LANES, 'a')
    await settle()
    await lose()
    main.windows['t-a'] = []
    await click(q('[data-electron-retry="bar"]')!)
    await settle()
    expect(empty()).toBe('none')
  })

  it('a refused attach shows the reason and Retry', async () => {
    main.windows = { 't-a': [win('w1', 'Grid app')] }
    main.held = true
    panel = await mountPanel(LANES, 'a')
    await main.finish.w1(false, 'Another debugger is attached')
    expect(empty()).toBe('error')
    expect(text()).toContain('Another debugger is attached')
    expect(q('[data-electron-retry="bar"]')).not.toBeNull()
  })
})

describe('several windows', () => {
  beforeEach(() => { main.windows = { 't-a': [win('w1', 'Grid app'), win('w2', 'Settings')], 't-b': [win('x1', 'Other app'), win('x2', 'Other settings')] } })

  it('none is attached until one is chosen, in the page area or in the picker', async () => {
    panel = await mountPanel(LANES, 'a')
    expect(main.asked).toEqual([])
    expect(empty()).toBe('choose')
    expect(text()).toContain('This app has 2 windows')
    expect(chip().textContent).toBe('Choose a window')
    await click(q('[data-electron-window="w2"]')!)
    await settle()
    expect(main.attached).toBe('w2')
    // The chip is now a button that opens the picker, with a tick on the attached window.
    expect(chip().tagName).toBe('BUTTON')
    await click(chip())
    const menu = q('[data-preview-menu="Windows"]')!
    expect([...menu.querySelectorAll('[data-menu-item]')].map((b) => [b.textContent, b.getAttribute('aria-checked')])).toEqual([['Grid app', 'false'], ['Settings900 × 620', 'true']])
    await click(menu.querySelector('[data-menu-item="w1"]')!)
    await settle()
    expect(q('[data-preview-menu]')).toBeNull()
    expect(main.attached).toBe('w1')
  })

  it('the picker hides the native view while it is open, and Escape closes it and puts the view back', async () => {
    panel = await mountPanel(LANES, 'a')
    await click(q('[data-electron-window="w1"]')!)
    await settle()
    main.visible.length = 0
    await click(chip())
    await settle()
    expect(main.visible).toEqual([false])
    expect(document.activeElement?.getAttribute('data-menu-item')).toBe('w1')
    await press(document.activeElement!, 'ArrowDown')
    expect(document.activeElement?.getAttribute('data-menu-item')).toBe('w2')
    await press(document.activeElement!, 'Escape')
    await settle()
    expect(q('[data-preview-menu]')).toBeNull()
    expect(document.activeElement).toBe(chip())
    expect(main.visible[main.visible.length - 1]).toBe(true)
    // Nothing was chosen.
    expect(main.attached).toBe('w1')
  })

  it('a lane change closes the picker, and the next lane has its own windows', async () => {
    storeView('b', { source: 'electron' })
    panel = await mountPanel(LANES, 'a')
    await click(q('[data-electron-window="w1"]')!)
    await settle()
    await click(chip())
    expect(q('[data-preview-menu]')).not.toBeNull()
    main.visible.length = 0
    await panel.setLane('b')
    expect(q('[data-preview-menu]')).toBeNull()
    expect(empty()).toBe('choose')
    expect([...panel.host.querySelectorAll('[data-electron-window]')].map((b) => b.textContent)).toEqual(['Other app', 'Other settings'])
    // Lane A's window is not lane B's.
    expect(main.asked).toEqual(['w1'])
  })

  it('a lane comes back to the window it had, if the app still has it', async () => {
    storeView('b', { source: 'web' })
    panel = await mountPanel(LANES, 'a')
    await click(q('[data-electron-window="w2"]')!)
    await settle()
    await panel.setLane('b')
    expect(panel.frameSrc()).toBe('http://localhost:1424')
    await panel.setLane('a')
    await settle()
    expect(main.asked).toEqual(['w2', 'w2'])
    expect(q('[data-electron-chip-name]')!.textContent).toBe('Settings')
    // The window was closed meanwhile: the user chooses again.
    await panel.setLane('b')
    main.windows['t-a'] = [win('w1', 'Grid app'), win('w3', 'About')]
    await panel.setLane('a')
    await settle()
    expect(main.asked).toEqual(['w2', 'w2'])
    expect(empty()).toBe('choose')
  })
})

describe('leaving while a window is being attached', () => {
  it('another lane shows nothing of it', async () => {
    main.windows = { 't-a': [win('w1', 'Grid app')] }
    main.held = true
    panel = await mountPanel(LANES, 'a')
    expect(empty()).toBe('attaching')
    await panel.setLane('b')
    expect(q('[data-electron-chip]')).toBeNull()
    expect(text()).not.toContain('Attaching')
    expect(panel.frameSrc()).toBe('http://localhost:1424')
    await main.finish.w1()
    expect(main.attached).toBeNull()
    expect(text()).not.toContain('Attaching')
  })

  it('choosing the web source ends it, and coming back attaches afresh', async () => {
    main.windows = { 't-a': [win('w1', 'Grid app')] }
    main.held = true
    panel = await mountPanel(LANES, 'a')
    await click(sourceButton(panel.host, 'web'))
    await settle()
    expect(panel.frameSrc()).toBe('http://localhost:1423')
    expect(q('[data-electron-chip]')).toBeNull()
    await main.finish.w1()
    expect(main.attached).toBeNull()
    main.held = false
    await click(sourceButton(panel.host, 'electron'))
    await settle()
    expect(main.asked).toEqual(['w1', 'w1'])
    expect(chip().dataset.electronChip).toBe('attached')
    expect(text()).not.toContain('moved on')
  })
})

// Review #6494 P4: Retry gave the attach up on this side only. Main went on with it, and its late
// success left main attached to a window the panel did not show.
describe('P4: an attach that is given up is ended in main too', () => {
  beforeEach(() => { main.windows = { 't-a': [win('w1', 'Grid app'), win('w2', 'Settings')], 't-b': [win('x1', 'Other app')] }; main.held = true; electronTiming.slowMs = 600 })

  it('Retry during a slow attach, with two windows: the first attach does not succeed later', async () => {
    panel = await mountPanel(LANES, 'a')
    await click(q('[data-electron-window="w1"]')!)
    await wait(700)
    const { detaches } = main
    await click(q('[data-electron-retry="bar"]')!)
    await settle()
    expect([empty(), chip().textContent, main.detaches]).toEqual(['choose', 'Choose a window', detaches + 1])
    await main.finish.w1()
    expect([main.attached, empty(), chip().textContent]).toEqual([null, 'choose', 'Choose a window'])
    // The web source is then the page's own: nothing of the app is attached behind it.
    await click(sourceButton(panel.host, 'web'))
    await settle()
    expect([main.attached, panel.frameSrc(), q('[data-electron-chip]')]).toEqual([null, 'http://localhost:1423', null])
    // And the other window can still be chosen afterwards.
    main.held = false
    await click(sourceButton(panel.host, 'electron'))
    await settle()
    await click(q('[data-electron-window="w2"]')!)
    await settle()
    expect([main.attached, chip().dataset.electronChip]).toEqual(['w2', 'attached'])
  })

  it('choosing the web source while a window is being attached ends the attach at once', async () => {
    panel = await mountPanel(LANES, 'a')
    await click(q('[data-electron-window="w1"]')!)
    await settle()
    const { detaches, latest } = main
    await click(sourceButton(panel.host, 'web'))
    await settle()
    expect([main.detaches, main.latest]).toEqual([detaches + 1, latest + 1])
    await main.finish.w1()
    expect([main.attached, q('[data-electron-chip]')]).toEqual([null, null])
  })

  it('a lane change during a slow attach, with the panel not mounted again: nothing stays attached', async () => {
    panel = await mountPanel(LANES, 'a')
    await click(q('[data-electron-window="w1"]')!)
    await wait(700)
    await click(q('[data-electron-retry="bar"]')!)
    await settle()
    await panel.setLane('b')
    await main.finish.w1()
    expect(main.attached).toBeNull()
  })
})

// Review #6494 P5: Retry reads the app's windows, which takes up to 1.5 s. A window chosen in that
// time is attached, but the reading's answer was then ignored and "Looking for the app…" stayed.
describe('P5: a window chosen while Retry is reading', () => {
  it('is attached and named on the row, also after the reading has answered and after a lane change', async () => {
    main.windows = { 't-a': [win('w1', 'Grid app'), win('w2', 'Settings')], 't-b': [win('x1', 'Other app')] }
    panel = await mountPanel(LANES, 'a')
    await click(q('[data-electron-window="w1"]')!)
    await settle()
    await lose()
    expect(chip().textContent).toBe('Disconnected')
    main.targetsMs = 300
    await click(q('[data-electron-retry="bar"]')!)
    expect(chip().textContent).toBe('Looking for the app…')
    // The chip is the picker while the app has several windows.
    await click(chip())
    await click(q('[data-preview-menu="Windows"] [data-menu-item="w2"]')!)
    await settle()
    expect([main.attached, chip().dataset.electronChip, chip().textContent]).toEqual(['w2', 'attached', 'Settings· 900 × 620'])
    // The reading answers now, and the polls after it: the row still names the window.
    await wait(400)
    expect([main.attached, chip().dataset.electronChip, text().includes('Looking for the app')]).toEqual(['w2', 'attached', false])
    main.targetsMs = 0
    // The panel is not mounted again for the next lane: nothing of the reading is left there, and
    // coming back attaches the window this lane had.
    await panel.setLane('b')
    expect(text().includes('Looking for the app')).toBe(false)
    await panel.setLane('a')
    expect([main.attached, chip().dataset.electronChip, chip().textContent]).toEqual(['w2', 'attached', 'Settings· 900 × 620'])
  })
})

describe('Reload on the Electron source', () => {
  const reload = () => q<HTMLButtonElement>('[data-electron-reload]')!

  it('reloads the attached window, and the window stays attached', async () => {
    main.windows = { 't-a': [win('w1', 'Grid app')] }
    panel = await mountPanel(LANES, 'a')
    await settle()
    expect(reload().getAttribute('aria-disabled')).toBe('false')
    await click(reload())
    await settle()
    expect(main.reloads).toEqual(['t-a w1'])
    expect([main.attached, main.asked, chip().dataset.electronChip]).toEqual(['w1', ['w1'], 'attached'])
    expect(q('canvas')).not.toBeNull()
    // The web page's reload is not what ran: the frame's address was never asked for again.
    expect(panel.frameSrc()).toBeNull()
  })

  it('has no ink and does nothing while a window is being attached', async () => {
    main.windows = { 't-a': [win('w1', 'Grid app')] }
    main.held = true
    panel = await mountPanel(LANES, 'a')
    expect(empty()).toBe('attaching')
    expect([reload().getAttribute('aria-disabled'), reload().style.color, reload().title]).toEqual(['true', 'var(--border)', 'Reload (no window is attached)'])
    await click(reload())
    expect(main.reloads).toEqual([])
    await main.finish.w1()
    expect(reload().getAttribute('aria-disabled')).toBe('false')
  })

  it('has no ink after a lost connection, where Retry is the way back', async () => {
    main.windows = { 't-a': [win('w1', 'Grid app')] }
    panel = await mountPanel(LANES, 'a')
    await settle()
    await lose()
    expect(reload().getAttribute('aria-disabled')).toBe('true')
    await click(reload())
    expect(main.reloads).toEqual([])
    expect(q('[data-electron-retry="bar"]')).not.toBeNull()
    await click(q('[data-electron-retry="bar"]')!)
    await settle()
    await click(reload())
    expect(main.reloads).toEqual(['t-a w1'])
  })

  it('with several windows it names the one that is shown', async () => {
    main.windows = { 't-a': [win('w1', 'Grid app'), win('w2', 'Settings')] }
    panel = await mountPanel(LANES, 'a')
    expect(reload().getAttribute('aria-disabled')).toBe('true')
    await click(q('[data-electron-window="w2"]')!)
    await settle()
    await click(reload())
    expect(main.reloads).toEqual(['t-a w2'])
  })
})
