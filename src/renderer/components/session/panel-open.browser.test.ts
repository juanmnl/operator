// @vitest-environment node
//
// Opening the side panel scrolls nothing but the panel's own tab row. In headless Chromium, because
// jsdom lays nothing out: the real SidePanelSlot and CanvasPanel (scripts/panel-open/harness.tsx).
// Review #6538, V1: a `scrollIntoView` on the selected tab ran while the panel was still outside
// the window and moved the whole app to the left for the length of the slide. Where no Chromium is
// found the cases are skipped, and on CI that is a failure.
import { describe, it as base, expect, beforeAll, afterAll, vi } from 'vitest'
import type { Browser, Page } from 'playwright'
// @ts-expect-error -- plain JS
import { buildHarness, findChromium, launch, noChromium } from '../../../../scripts/terminal-scroll/browser.mjs'
import type { Lab } from '../../../../scripts/panel-open/harness'

declare const lab: Lab
let browser: Browser
let built: { js: string; css: string }

vi.setConfig({ testTimeout: 60_000 })

const it = base.extend<{ page: Page }>({
  page: async ({}, use) => { // eslint-disable-line no-empty-pattern
    const errors: string[] = []
    const page = await browser.newPage({ viewport: { width: 1000, height: 600 } })
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><style>body { margin: 0 } ${built.css}</style><div id="root"></div>` }))
    await page.goto('http://panel.test/')
    await page.addScriptTag({ content: built.js })
    await page.waitForFunction(() => typeof lab !== 'undefined')
    await use(page)
    expect(errors).toEqual([])
    await page.close()
  },
})

const missing = findChromium() ? null : noChromium()
if (missing) base('has a Chromium to run in', () => { expect.fail(missing) })

const SIX = ['work', 'design', 'preview', 'artifacts', 'diff', 'image'] as const

describe.skipIf(!findChromium())('opening the side panel, in Chromium', { concurrent: true }, () => {
  let started: { browser: Promise<Browser>; close: () => Promise<void> }
  beforeAll(async () => {
    started = launch()
    const entry = new URL('../../../../scripts/panel-open/harness.tsx', import.meta.url).pathname
    ;[built, browser] = await Promise.all([buildHarness(entry), started.browser])
  }, 120_000)
  afterAll(() => started?.close(), 120_000)

  for (const overlay of [false, true]) {
    const place = overlay ? 'over the lane' : 'beside the lane'
    for (const [name, tabs, mode, width] of [
      ['the first of three tabs', ['preview', 'artifacts', 'diff'], 'preview', 426],
      ['the last of three tabs', ['preview', 'artifacts', 'diff'], 'diff', 426],
      ['the last of four tabs, with Work', ['work', 'preview', 'artifacts', 'diff'], 'diff', 426],
      ['the first of six tabs at 360 px', SIX, 'work', 360],
      ['the last of six tabs at 360 px', SIX, 'image', 360],
    ] as const) {
      it(`${place}, ${name}: the document and every ancestor of the tab row stay at 0 through the slide`, async ({ page }) => {
        // The placement first, the opening after: only then does the panel slide (see the harness).
        await page.evaluate(([overlay, tabs, mode, width]) => lab.set({ overlay, tabs: [...tabs], mode, width }), [overlay, tabs, mode, width] as const)
        const r = await page.evaluate(() => lab.openAndWatch())
        expect(r.animations).toBe(1)
        expect(r.frames).toBeGreaterThan(5)
        expect(r.most).toBe(0)
        const row = await page.evaluate(() => lab.row())
        // The selected tab is in the row, which is the only thing that scrolled.
        expect(row.activeInside).toBe(true)
        if (mode === 'image') expect(row.left).toBeGreaterThan(0)
      })
    }
  }

  it('six tabs at 360 px: the keyboard focus on each tab brings it whole into the row, and nothing else scrolls', async ({ page }) => {
    await page.evaluate((tabs) => lab.set({ overlay: false, tabs: [...tabs], mode: 'work', width: 360 }), SIX)
    await page.evaluate(() => lab.openAndWatch())
    const first = await page.evaluate(() => lab.row())
    expect(first.scroll).toBeGreaterThan(first.client)
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-panel-tab="work"]')!.focus({ preventScroll: true }))
    const seen: Array<string | null> = ['work']
    for (let k = 0; k < 5; k++) {
      await page.keyboard.press('Tab')
      const row = await page.evaluate(() => lab.row())
      seen.push(row.focused)
      expect(row.focusedInside).toBe(true)
      expect(await page.evaluate(() => lab.scrolled())).toBe(0)
    }
    expect(seen).toEqual([...SIX])
    // And back to the first.
    for (let k = 0; k < 5; k++) await page.keyboard.press('Shift+Tab')
    const back = await page.evaluate(() => lab.row())
    expect([back.focused, back.focusedInside, back.left]).toEqual(['work', true, 0])
    expect(await page.evaluate(() => lab.scrolled())).toBe(0)
  })
})
