import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { DEFAULT_GRID_SPEC } from '../../../shared/layout-grid'
import { click, installPanelGlobals, layOut, mountPanel, press, removePanelGlobals, resizePanel, settle, shownSource, storeView, type PanelHarness } from './preview-panel-harness'
import { fitBar, PATH_MIN_W, type BarControl } from '../../lib/preview-toolbar'

// THE BAR AT EVERY WIDTH, in the real panel held as DashboardView holds it (one panel, not mounted
// again when the lane changes). The rule itself is tested in lib/preview-toolbar.test.ts; these
// check that the panel draws what the rule says, from its measured width, and what the More menu
// does to the native Inspect view.

let panel: PanelHarness
let undo: () => void
let main: { visible: boolean[]; opened: string[]; apps: Record<string, { id: string; title: string; url: string }[]> }
let toggled: string[]
const LANES = { a: { reserved: 1423 }, b: { reserved: 1424 } }
const q = <T extends Element = HTMLElement>(sel: string) => panel.host.querySelector<T>(sel)
const all = (sel: string) => [...panel.host.querySelectorAll<HTMLElement>(sel)]
const GRID = { grid: { on: false, spec: DEFAULT_GRID_SPEC, savedTo: null }, onGridToggle: () => { toggled.push('grid') }, onGridSpecChange: () => {}, redlines: { on: false }, onRedlinesToggle: () => { toggled.push('redlines') } }

/** Where each control is drawn: on the bar, or as items of the open More menu. */
const BAR: Record<string, string> = {
  back: 'button[aria-label="Back"]', forward: 'button[aria-label="Forward"]', reload: 'button[aria-label="Reload"]',
  source: '[data-preview-source]', chip: 'button[title="Choose which server to preview"]', path: 'input[placeholder="/"]',
  root: 'button[aria-label="Back to /"]', shot: 'button[aria-label="Screenshot"]', open: 'button[aria-label="Open in browser"]',
  modes: 'button[title^="Interact"], button[title^="Click the page"]', overlays: '[data-preview-row="tools"] button[title*="layout grid"]', view: '[data-preview-view]',
  window: '[data-electron-chip]',
}
const MENU: Record<string, string> = {
  back: 'back', forward: 'forward', source: 'source-web', root: 'root', shot: 'shot', open: 'open',
}
const onBar = (c: string) => (c === 'modes' ? all('[data-preview-row="tools"] button').some((b) => b.textContent === 'Interact') : q(BAR[c]) !== null)
const openMore = async () => { if (!q('[data-preview-menu="More"]')) await click(q('[data-preview-more]')!) }
const inMenu = (c: string) => q(`[data-preview-menu="More"] [data-menu-item="${MENU[c]}"]`) !== null

beforeEach(() => {
  main = { visible: [], opened: [], apps: {} }
  toggled = []
  installPanelGlobals({
    previewCdpTargets: async (t: string) => ({ port: t in main.apps ? 9333 : null, targets: main.apps[t] ?? [] }),
    previewCdpAttach: async () => ({ ok: true }),
    previewCdpDetach: () => {},
    onPreviewCdpDetached: () => () => {},
    onPreviewCdpFrame: () => () => {},
    previewInspectSetVisible: (v: boolean) => { main.visible.push(v) },
    // A lane change closes the view and opens it on the next lane's page: an open view is a shown one.
    previewInspectOpen: async () => { main.visible.push(true) }, previewInspectClose: () => {}, previewInspectSetBounds: () => {}, previewInspectConfigure: () => {},
    openExternal: (url: string) => { main.opened.push(url) },
  })
  undo = layOut({ w: 426, h: 535 })
})
afterEach(() => { panel.unmount(); undo(); removePanelGlobals() })

describe('each control is in exactly one place, decided from the measured width', () => {
  const check = async (width: number, electronProject: boolean) => {
    await resizePanel(width)
    const want = fitBar({
      width, source: 'web', electronProject, chip: { short: ':1423', long: 'localhost:1423' }, root: true,
      modes: { notes: '' }, overlays: { grid: true, redlines: true, paused: false }, readout: null,
    })
    const drawn = (['back', 'forward', 'reload', 'source', 'chip', 'path', 'root', 'shot', 'open', 'modes', 'view', 'overlays'] as BarControl[]).filter(onBar)
    expect([...drawn].sort(), `${width}: on the bar`).toEqual([...want.address, ...want.tools].sort())
    expect(q('[data-preview-more]') !== null, `${width}: More`).toBe(want.more.length > 0)
    if (want.more.length) {
      await openMore()
      const listed = Object.keys(MENU).filter(inMenu)
      expect([...listed].sort(), `${width}: in More`).toEqual([...want.more].sort())
      for (const c of listed) expect(onBar(c), `${width}: ${c} twice`).toBe(false)
      await press(document.activeElement!, 'Escape')
    }
    // Grid and Redlines, off the row, are switches in the View band.
    if (want.band.length) {
      await click(q('[data-preview-view]')!)
      expect(all('[data-view-switch]').map((b) => b.dataset.viewSwitch)).toEqual(['Grid', 'Redlines'])
      await click(q('[data-preview-view]')!)
    }
    // Two rows or one, never a third.
    expect(all('[data-preview-row]').length).toBe(2)
    expect(q('[data-preview-bar]')!.dataset.previewBar).toBe(String(want.rows))
    return want
  }

  it('at 360, 426, 603 and 903, and at each threshold with a pixel either side', async () => {
    panel = await mountPanel(LANES, 'a', GRID)
    await panel.setPath('/pricing')
    const seen = new Set<string>()
    for (const t of [360, 426, 603, 903, 346, 370, 366, 824]) {
      for (const width of [t - 1, t, t + 1]) { const f = await check(width, false); seen.add(`${f.more.join(' ')}|${f.band.join(' ')}`) }
    }
    // The sweep really crossed the thresholds.
    expect([...seen].sort()).toEqual(['shot open root|overlays', 'open root|overlays', 'open root|', '|'].sort())
  }, 30_000)

  it('in an Electron project the source control is in More at 360, with the two sources first', async () => {
    main.apps = { 't-a': [] }
    panel = await mountPanel(LANES, 'a', GRID)
    await panel.setPath('/pricing')
    for (const t of [360, 366, 404, 432, 456]) for (const width of [t - 1, t, t + 1]) await check(width, true)
    await resizePanel(360)
    expect(q('[data-preview-source]')).toBeNull()
    await openMore()
    expect(all('[data-preview-menu="More"] [data-menu-item]').slice(0, 2).map((b) => [b.textContent, b.getAttribute('aria-checked')])).toEqual([['Web server', 'true'], ['Electron app', 'false']])
    // Choosing it there is choosing it on the bar: the lane's source changes, and the menu closes.
    await click(q('[data-menu-item="source-electron"]')!)
    await settle()
    expect(q('[data-preview-menu]')).toBeNull()
    expect(q('[data-electron-chip]')).not.toBeNull()
    // The Electron source's own row has room for the control at 360.
    expect(shownSource(panel.host)).toBe('electron')
    expect(q('[data-preview-more]')).toBeNull()
  }, 30_000)
})

// Review #6494 P3: the chip of a pinned address on another host was 190 px wide at any width, and
// from 360 to 387 px More stood past the panel's edge.
describe('a pinned address on another host', () => {
  it('its chip gives way at 360 px, so that More is on the row with everything else in it', async () => {
    localStorage.setItem('operator.preview.port.main-a', 'https://a-long-preview-name.example-host.com')
    panel = await mountPanel(LANES, 'a', GRID)
    await resizePanel(360)
    const chip = q<HTMLButtonElement>(BAR.chip)!
    expect(chip.textContent).toBe('a-long-preview-name.example-host.com')
    const want = fitBar({
      width: 360, source: 'web', electronProject: false, chip: { short: chip.textContent!, long: chip.textContent! }, root: false,
      modes: { notes: '' }, overlays: { grid: true, redlines: true, paused: false }, readout: null,
    })
    expect([want.chipW, want.addressW <= 360, chip.style.maxWidth]).toEqual([162, true, '162px'])
    expect(['reload', 'chip', 'path', 'back', 'forward', 'shot', 'open'].filter(onBar)).toEqual(['reload', 'chip', 'path'])
    await openMore()
    expect(Object.keys(MENU).filter(inMenu).sort()).toEqual(['back', 'forward', 'open', 'shot'])
    await press(document.activeElement!, 'Escape')
    // Wide enough for the whole label: the chip has its full width again.
    await resizePanel(388)
    expect(q<HTMLButtonElement>(BAR.chip)!.style.maxWidth).toBe('190px')
  })
})

describe('the path field', () => {
  it('is never under 120 px, with a long path', async () => {
    panel = await mountPanel(LANES, 'a')
    await panel.setPath('/a/very/long/path/that/does/not/fit/in/any/panel/at/all/index.html')
    for (const width of [360, 426, 603]) {
      await resizePanel(width)
      const field = q<HTMLInputElement>('input[placeholder="/"]')!
      expect(field.style.minWidth).toBe(`${PATH_MIN_W}px`)
      expect(field.style.flex.startsWith('1')).toBe(true)
      // Its neighbours do not shrink, so the rule's widths hold.
      for (const b of all('[data-preview-row="address"] > button')) expect(b.style.flexShrink, b.title).toBe('0')
    }
  })

  it('and the same for the read-only path of a visit', async () => {
    panel = await mountPanel(LANES, 'a', GRID)
    await resizePanel(330)
    await panel.visit('http://localhost:5199/a/very/long/path/from/a/link/in/the/terminal/index.html')
    const field = q<HTMLInputElement>('input[placeholder="/"]')!
    expect([field.readOnly, field.value, field.style.minWidth]).toEqual([true, '/a/very/long/path/from/a/link/in/the/terminal/index.html', `${PATH_MIN_W}px`])
    // A visit has no Back to /, on the bar or in More.
    expect(q('button[aria-label="Back to /"]')).toBeNull()
    await openMore()
    expect(q('[data-menu-item="root"]')).toBeNull()
  })
})

describe('the More menu', () => {
  it('does what the bar\'s buttons do', async () => {
    panel = await mountPanel(LANES, 'a', GRID)
    await resizePanel(360)
    await panel.setPath('/pricing')
    await openMore()
    await click(q('[data-menu-item="open"]')!)
    expect(main.opened).toEqual(['http://localhost:1423/pricing'])
    expect(q('[data-preview-menu]')).toBeNull()
    await openMore()
    await click(q('[data-menu-item="root"]')!)
    await settle()
    expect(panel.frameSrc()).toBe('http://localhost:1423')
  })

  it('hides the native Inspect view while open, and puts it back on Escape and on a choice', async () => {
    storeView('a', { mode: 'inspect' })
    // With a path there is Back to /, which is in More at 360 with Open in browser.
    panel = await mountPanel(LANES, 'a', GRID)
    await resizePanel(360)
    await panel.setPath('/pricing')
    await settle()
    main.visible.length = 0
    await openMore()
    await settle()
    expect(main.visible).toEqual([false])
    await press(document.activeElement!, 'Escape')
    await settle()
    expect(q('[data-preview-menu]')).toBeNull()
    expect(main.visible[main.visible.length - 1]).toBe(true)
    expect(document.activeElement).toBe(q('[data-preview-more]'))
    // Click-away.
    await openMore()
    await settle()
    expect(main.visible[main.visible.length - 1]).toBe(false)
    await click(document.querySelector('[data-preview-menu-away]')!)
    await settle()
    expect(q('[data-preview-menu]')).toBeNull()
    expect(main.visible[main.visible.length - 1]).toBe(true)
  })

  it('is closed by a lane change, and the next lane does not open with it', async () => {
    storeView('a', { mode: 'inspect' })
    storeView('b', { mode: 'inspect' })
    // With a path there is Back to /, which is in More at 360 with Open in browser.
    panel = await mountPanel(LANES, 'a', GRID)
    await resizePanel(360)
    await panel.setPath('/pricing')
    await openMore()
    expect(q('[data-preview-menu="More"]')).not.toBeNull()
    await panel.setLane('b')
    expect(q('[data-preview-menu]')).toBeNull()
    expect(main.visible[main.visible.length - 1]).toBe(true)
    await panel.setLane('a')
    expect(q('[data-preview-menu]')).toBeNull()
  })

  it('goes away with its last item when the panel is made wider', async () => {
    // With a path there is Back to /, which is in More at 360 with Open in browser.
    panel = await mountPanel(LANES, 'a', GRID)
    await resizePanel(360)
    await panel.setPath('/pricing')
    await openMore()
    await resizePanel(700)
    expect(q('[data-preview-more]')).toBeNull()
    expect(q('[data-preview-menu]')).toBeNull()
    // And is not open again when the panel is narrow again.
    await resizePanel(360)
    expect(q('[data-preview-menu]')).toBeNull()
  })
})

describe('the tools row with no page', () => {
  it('keeps the pointer modes and the overlays in place, without ink, and they do nothing', async () => {
    removePanelGlobals()
    installPanelGlobals({ previewCdpTargets: async () => ({ port: null, targets: [] }), onPreviewCdpDetached: () => () => {}, onPreviewCdpFrame: () => () => {}, previewInspectSetVisible: () => {}, previewInspectClose: () => {} }, () => false)
    storeView('a', { mode: 'annotate' })
    panel = await mountPanel(LANES, 'a', GRID)
    await resizePanel(603)
    await settle()
    const tools = all('[data-preview-row="tools"] button').filter((b) => ['Interact', 'Annotate', 'Inspect', 'Grid', 'Redlines'].includes(b.textContent!.trim()))
    expect(tools.map((b) => b.textContent!.trim())).toEqual(['Interact', 'Annotate', 'Inspect', 'Grid', 'Redlines'])
    for (const b of tools) {
      expect([b.getAttribute('aria-disabled'), b.style.color, b.style.cursor], b.textContent!).toEqual(['true', 'var(--border)', 'default'])
      // Not the `disabled` attribute: the control stays in the tab order with its title.
      expect((b as HTMLButtonElement).disabled).toBe(false)
      expect(b.title).toContain('nothing is loaded')
      await click(b)
    }
    expect(toggled).toEqual([])
    expect(panel.host.querySelector('[data-annotate-overlay]')).toBeNull()
    // The same rows as with a page.
    expect(all('[data-preview-row]').length).toBe(2)
    expect(q('button[aria-label="Screenshot"]')!.getAttribute('aria-disabled')).toBe('true')
  })

  it('with a page they act, and the lit one is the lane\'s mode', async () => {
    panel = await mountPanel(LANES, 'a', GRID)
    await resizePanel(603)
    const b = (t: string) => all('[data-preview-row="tools"] button').find((x) => x.textContent!.trim() === t)!
    expect(['Interact', 'Annotate', 'Inspect'].map((t) => [b(t).getAttribute('aria-disabled'), b(t).getAttribute('aria-pressed')])).toEqual([['false', 'true'], ['false', 'false'], ['false', 'false']])
    await click(b('Grid')); await click(b('Redlines'))
    expect(toggled).toEqual(['grid', 'redlines'])
  })
})
