import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type { Annotation } from '../../lib/annotations'
import { click, installPanelGlobals, layOut, mountPanel, removePanelGlobals, settle, storeView, type PanelHarness } from './preview-panel-harness'

// D6 of the Preview audit (2026-12-29): a note's pin was drawn on every page, at the same place.

let panel: PanelHarness
let undo: () => void
const KEY = 'operator.preview.annotations.main-main-a'
/** As a version before this change stored them. */
const note = (id: string, route: string | undefined, more: Partial<Annotation> = {}) =>
  ({ id, xPct: 10, yPct: 10, note: `note ${id}`, route, v: 2, createdAt: '2026-12-01T00:00:00.000Z', ...more })
const store = (...notes: unknown[]) => localStorage.setItem(KEY, JSON.stringify(notes))
const pins = () => [...panel.host.querySelectorAll('[data-annotation-pin]')].map((p) => `${p.getAttribute('data-annotation-pin')}:${p.textContent}`)
const annotate = () => [...panel.host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Annotate'))!
const mount = async () => { storeView('a', { mode: 'annotate' }); panel = await mountPanel({ a: { reserved: 1423 } }, 'a') }

beforeEach(() => { installPanelGlobals(); undo = layOut({ w: 426, h: 535 }, 190) })
afterEach(() => { panel.unmount(); undo(); removePanelGlobals() })

describe('D6: pins are drawn only on the page they were made on', () => {
  it('follows the path, numbers the pins of the page, and counts the others', async () => {
    store(note('r1', '/'), note('a1', '/admin'), note('a2', '/admin'))
    await mount()
    expect(pins()).toEqual(['r1:1'])
    expect(annotate().textContent).toBe('Annotate 1 +2')
    expect(annotate().title).toMatch(/1 note on this page, 2 on other pages$/)
    await panel.setPath('/admin')
    expect(pins()).toEqual(['a1:1', 'a2:2'])
    expect(annotate().textContent).toBe('Annotate 2 +1')
    await panel.setPath('/empty')
    expect(pins()).toEqual([])
    expect(annotate().textContent).toBe('Annotate +3')
  })

  it('ignores the query, the hash and a trailing slash, and shows a note with no route everywhere', async () => {
    store(note('a1', '/admin'), note('old', undefined), note('r1', '/'))
    await mount()
    await panel.setPath('/admin/?tab=2#top')
    expect(pins()).toEqual(['a1:1', 'old:2'])
    expect(annotate().textContent).toBe('Annotate 2 +1')
  })

  it('an open note leaves with its page and saving on another page keeps every note', async () => {
    store(note('r1', '/'), note('a1', '/admin'))
    await mount()
    await click(panel.host.querySelector('[data-annotation-pin="r1"]')!)
    expect(panel.host.querySelector('[data-annotation-card]')).not.toBeNull()
    await panel.setPath('/admin')
    expect(panel.host.querySelector('[data-annotation-card]')).toBeNull()
    await click(panel.host.querySelector('[data-annotation-pin="a1"]')!)
    await click(panel.button('Save'))
    await settle()
    expect(JSON.parse(localStorage.getItem(KEY)!).map((a: Annotation) => `${a.id} ${a.route}`)).toEqual(['r1 /', 'a1 /admin'])
  })
})
