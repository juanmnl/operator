import { describe, it, expect, afterEach } from 'vitest'
import { DEFAULT_GRID_SPEC } from '../../../shared/layout-grid'
import { installPanelGlobals, mountPanel, removePanelGlobals, type PanelHarness, click } from './preview-panel-harness'

// D14 of the Preview audit (2026-12-29): the Preview said "session" where the rest of the app says "lane".

let panel: PanelHarness
afterEach(() => { panel.unmount(); removePanelGlobals() })
/** Everything the user can read: the text and the tooltips. */
const copy = () => [panel.host.textContent, ...[...panel.host.querySelectorAll('[title]')].map((e) => e.getAttribute('title'))].join('\n').replace(/\u00a0/g, ' ')

describe('D14: the Preview says "lane"', () => {
  it('while it looks for the app', async () => {
    installPanelGlobals()
    globalThis.fetch = () => new Promise(() => {})
    panel = await mountPanel({ a: { reserved: 1423 } }, 'a')
    expect(copy()).toContain('Looking for this lane’s app…')
    expect(copy()).not.toMatch(/session/i)
  })

  it('when nothing answers, with and without a reserved port', async () => {
    installPanelGlobals({}, () => false)
    panel = await mountPanel({ a: { reserved: 1423 } }, 'a')
    expect(copy()).toContain('No app running for this lane')
    expect(copy()).toContain('This lane hasn’t started a server on localhost:1423.')
    expect(copy()).not.toMatch(/session/i)
    panel.unmount()
    panel = await mountPanel({ a: { reserved: 1423 } }, 'a', { url: null })
    expect(copy()).toContain('This lane hasn’t started a dev server.')
    expect(copy()).not.toMatch(/session/i)
  })

  it('in the grid settings of a lane with no project', async () => {
    installPanelGlobals()
    panel = await mountPanel({ a: { reserved: 1423 } }, 'a', {
      grid: { on: true, spec: DEFAULT_GRID_SPEC, savedTo: null }, onGridToggle: () => {}, onGridSpecChange: () => {},
      redlines: { on: true, unit: 'px', savedTo: null }, onRedlinesToggle: () => {}, onRedlineUnitChange: () => {},
    })
    await click(panel.host.querySelector('[data-preview-view]')!)
    expect(copy()).toContain('not saved: this lane has no project')
    expect(copy()).toContain('unit not saved: this lane has no project')
    expect(copy()).not.toMatch(/session/i)
  })
})
