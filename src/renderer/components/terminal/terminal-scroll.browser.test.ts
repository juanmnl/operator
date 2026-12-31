// @vitest-environment node
//
// A scrolled-up terminal stays where the user put it. In headless Chromium, because jsdom has no scroll
// viewport: the real TerminalPane with the repo's xterm (scripts/terminal-scroll/harness.tsx). The cases are those of
// dev/results/terminal-scroll-bounces-to-bottom-2026-12-30.md. Where no Chromium is found they are skipped,
// and on CI that is a failure (scripts/terminal-scroll/browser.mjs says where it looks).
import { describe, it as base, expect, beforeAll, afterAll, vi } from 'vitest'
import type { Browser, Page } from 'playwright'
// @ts-expect-error -- plain JS
import { buildHarness, findChromium, launch, noChromium } from '../../../../scripts/terminal-scroll/browser.mjs'
import type { Lab } from '../../../../scripts/terminal-scroll/harness'

declare const lab: Lab
let browser: Browser
let built: { js: string; css: string }

// Not as an option of `describe`: cases made with `extend` do not take it from there.
vi.setConfig({ testTimeout: 60_000 })

/** Each case has a page of its own, so that they can run side by side. An error in the page fails the case. */
const it = base.extend<{ page: Page }>({
  page: async ({}, use) => { // eslint-disable-line no-empty-pattern
    const errors: string[] = []
    const page = await browser.newPage({ viewport: { width: 1200, height: 1100 } })
    page.on('pageerror', (e) => errors.push(e.message))
    // An address of its own, answered here: `localStorage` needs one.
    await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><style>body { margin: 0 } ${built.css}</style><div id="root"></div>` }))
    await page.goto('http://terminal.test/')
    await page.addScriptTag({ content: built.js })
    await page.waitForFunction(() => !!lab.term())
    await page.evaluate(() => new Promise((r) => setTimeout(r, 900))) // the pane's own fits after launch
    await use(page)
    expect(errors).toEqual([])
    await page.close()
  },
})

const view = (page: Page) => page.evaluate(() => lab.view())
/** One wheel event worth exactly 5 rows (72 px is 90 px to xterm, at 18 px a row), and how many the view moved. */
const stepUp = (page: Page) => page.evaluate(async () => { const { row } = lab.view(); lab.wheel(-72); await lab.frames(); return lab.view().row - row })
const STEP = -5
const inSync = async (page: Page) => { const s = await page.evaluate(() => [lab.scrollRow(), lab.view().row]); expect(s[0]).toBeCloseTo(s[1], 3) }
/** Bytes sent to the lane since the pane was mounted. */
const written = (page: Page) => page.evaluate(() => lab.written)

const missing = findChromium() ? null : noChromium()
if (missing) base('has a Chromium to run in', () => { expect.fail(missing) })

describe.skipIf(!findChromium())('a scrolled-up terminal, in Chromium', { concurrent: true }, () => {
  let started: { browser: Promise<Browser>; close: () => Promise<void> }
  beforeAll(async () => { started = launch(); [built, browser] = await Promise.all([buildHarness(), started.browser]) }, 120_000)
  // Also ends whatever still runs in a page after a case that timed out.
  afterAll(() => started?.close(), 120_000)

  describe('a gentle trackpad scroll while lines arrive', () => {
    // Research's table: px per event, ms between new lines.
    for (const [px, every] of [[2, 0], [2, 25], [2, 40], [2, 100], [6, 40]]) {
      it(`${px} px steps, ${every ? `a line every ${every} ms` : 'no output'}`, async ({ page }) => {
        const r = await page.evaluate(async ([px, every]) => {
          await lab.fill(500)
          const from = lab.view().row
          return { from, ...(await lab.gesture(-px, 60, every)) }
        }, [px, every])
        // One row's worth takes the view off the bottom, 18 px here at 3 px or 8 px an event, and it stays off.
        expect(r.left).toBe(px === 2 ? 6 : 3)
        expect(r.returned).toBe(0)
        // From then on it follows the finger, whatever is printed. Until then it followed the lane.
        const followed = every ? Math.floor((r.left * 16) / every) : 0
        const rows = r.from - r.row + followed
        expect(rows).toBeGreaterThanOrEqual(px === 2 ? 9 : 25)
        expect(rows).toBeLessThanOrEqual(px === 2 ? 11 : 28)
        expect(await written(page)).toEqual([])
      })
    }

    for (const already of [false, true]) {
      it(`with a full buffer, from ${already ? 'further up' : 'the bottom'}`, async ({ page }) => {
        const r = await page.evaluate(async (already) => {
          lab.term().options.scrollback = 300
          await lab.fill(500)
          if (already) lab.term().scrollLines(-100)
          await lab.frames()
          const mark = lab.term().registerMarker(lab.view().row - lab.term().buffer.active.baseY - lab.term().buffer.active.cursorY)!
          const g = await lab.gesture(-2, 60, 40)
          return { ...g, moved: mark.line - g.row }
        }, already)
        expect(r.returned).toBe(0)
        // From the bottom, two lines arrive before the view leaves it.
        expect(r.moved).toBeGreaterThanOrEqual(already ? 9 : 7)
        expect(r.moved).toBeLessThanOrEqual(11)
      })
    }

    for (const [name, down] of [['at the bottom', false], ['after scrolling down to the bottom', true]] as const) {
      it(`one event of 1 px up ${name}: the lane is still followed`, async ({ page }) => {
        const r = await page.evaluate(async (down) => {
          await lab.fill(500)
          if (down) { await lab.gesture(-12, 20, 0); await lab.gesture(12, 40, 0) }
          const before = lab.view().up
          lab.wheel(-1)
          await lab.feed('later\r\n'.repeat(30)); await lab.frames()
          return [before, lab.view().up]
        }, down)
        expect(r).toEqual([0, 0])
      })
    }

    // Review 2 of the scroll hold, R1: pixels left over from an earlier gesture.
    it('touches of 1 px with 0.4 s and a new line between: the lane is still followed', async ({ page }) => {
      expect(await page.evaluate(async () => {
        await lab.fill(500)
        for (let i = 0; i < 20; i++) { lab.wheel(-1, {}, 400); await lab.feed('later\r\n'); await lab.frames(1) }
        return lab.view().up
      })).toBe(0)
    })

    it('13 px up, a pause of 5 s, then 1 px up: the lane is still followed', async ({ page }) => {
      expect(await page.evaluate(async () => {
        await lab.fill(500)
        lab.wheel(-13); lab.wheel(-1, {}, 5000)
        await lab.feed('later\r\n'.repeat(30)); await lab.frames()
        return lab.view().up
      })).toBe(0)
    })

    for (const px of [27, 28]) {
      for (const back of ['typing', 'returning to the lane'] as const) {
        it(`${px} px up, back at the bottom by ${back}, then 1 px up at once: the lane is still followed`, async ({ page }) => {
          await page.mouse.click(300, 100)
          const up = await page.evaluate(async (px) => { await lab.fill(500); lab.wheel(-px); await lab.frames(); return lab.view().up }, px)
          expect(up).toBe(1)
          if (back === 'typing') await page.keyboard.press('a')
          else await page.evaluate(async () => { lab.show({ active: false }); lab.show({ active: true }); await new Promise((r) => setTimeout(r, 200)) })
          const after = await page.evaluate(async () => {
            await lab.frames()
            const before = lab.view().up
            lab.wheel(-1)
            await lab.feed('later\r\n'.repeat(30)); await lab.frames()
            return [before, lab.view().up]
          })
          expect(after).toEqual([0, 0])
        })
      }
    }

    it('scrolling down reaches the exact bottom, and new output is followed again', async ({ page }) => {
      await page.evaluate(async () => { await lab.fill(500); await lab.gesture(-6, 30, 40); await lab.gesture(12, 100, 40); await lab.feed('one more\r\n'); await lab.frames() })
      expect((await view(page)).up).toBe(0)
      await inSync(page)
      expect(await stepUp(page)).toBeLessThan(0)
      const { row } = await view(page)
      await page.evaluate(() => lab.feed('and more\r\n'.repeat(20)))
      expect((await view(page)).row).toBe(row)
    })
  })

  describe('the wheel and the lane', () => {
    it('sends nothing in the normal buffer, with mouse tracking on too', async ({ page }) => {
      await page.evaluate(async () => { await lab.fill(300); await lab.feed('\x1b[?1003h\x1b[?1006h'); lab.written.length = 0 })
      expect(await stepUp(page)).toBeLessThan(0)
      await page.evaluate(() => { lab.wheel(0, { deltaX: 40 }); lab.wheel(-40, { altKey: true }) })
      expect((await written(page)).filter((d) => /^\x1b\[<6[4-7]/.test(d) || /^\x1b[[O][AB]/.test(d))).toEqual([])
      const { row } = await view(page)
      await page.evaluate(() => lab.wheel(0, { deltaX: 40 }))
      expect((await view(page)).row).toBe(row)
    })

    it('is arrow keys for an app in the alternate buffer, as before', async ({ page }) => {
      await page.evaluate(async () => { await lab.fill(300); await lab.feed('\x1b[?1049h'); lab.written.length = 0; lab.wheel(-100) })
      expect(await written(page)).toEqual(['\x1b[A'])
    })

    it('Option scrolls five times as far', async ({ page }) => {
      const moved = await page.evaluate(async () => {
        await lab.fill(500)
        const at = [lab.view().row]
        for (const altKey of [false, true]) { lab.wheel(-72, { altKey }); await lab.frames(); at.push(lab.view().row) }
        return at.slice(1).map((r, i) => at[i] - r)
      })
      expect(moved).toEqual([5, 25])
    })
  })

  describe('a change of size', () => {
    const NARROW = 600
    const WIDE = 1060
    const sizes: Array<[string, [number, number], [number, number]]> = [
      ['taller', [800, 560], [800, 920]], ['shorter', [800, 560], [800, 340]],
      ['wider', [NARROW, 560], [WIDE, 560]], ['narrower', [WIDE, 560], [NARROW, 560]],
    ]
    for (const [name, from, to] of sizes) {
      it(`${name}: the same text stays at the top, and the next step is a normal one`, async ({ page }) => {
        await page.evaluate(async (from) => { await lab.resize(...from); await lab.fill(600); lab.term().scrollLines(-300); await lab.frames() }, from)
        expect(await stepUp(page)).toBe(STEP)
        const before = await page.evaluate(() => ({ ...lab.view(), markers: lab.term().markers.length, size: `${lab.term().cols}x${lab.term().rows}` }))
        await page.evaluate((to) => lab.resize(...to), to)
        const after = await page.evaluate(() => ({ ...lab.view(), markers: lab.term().markers.length, size: `${lab.term().cols}x${lab.term().rows}` }))
        expect(after.size).not.toBe(before.size)
        expect(after.text).toBe(before.text)
        expect(after.markers).toBe(before.markers)
        await inSync(page)
        expect(await stepUp(page)).toBe(STEP)
      })

      it(`${name}: a view at the bottom stays there and follows`, async ({ page }) => {
        await page.evaluate(async ([from, to]) => { await lab.resize(...from); await lab.fill(600); await lab.resize(...to) }, [from, to])
        expect((await view(page)).up).toBe(0)
        await inSync(page)
        await page.evaluate(async () => { await lab.feed('more\r\n'.repeat(5)); await lab.frames() })
        expect((await view(page)).up).toBe(0)
        expect(await stepUp(page)).toBe(STEP)
      })
    }

    it('wider, with the second row of a wrapped line at the top: that line stays', async ({ page }) => {
      const r = await page.evaluate(async ([from, to]) => {
        await lab.resize(from, 560); await lab.fill(600); lab.term().scrollLines(-300)
        while (!lab.term().buffer.active.getLine(lab.view().row)!.isWrapped) lab.term().scrollLines(-1)
        await lab.frames()
        const before = lab.view()
        await lab.resize(to, 560)
        return { before, after: lab.view() }
      }, [NARROW, WIDE])
      expect(r.after.text).toBe(r.before.text)
      await inSync(page)
    })

    it('a few rows up, a taller pane shows the bottom and follows new output', async ({ page }) => {
      await page.evaluate(async () => { await lab.fill(600); lab.term().scrollLines(-5); await lab.frames(); await lab.resize(800, 920) })
      expect((await view(page)).up).toBe(0)
      await page.evaluate(async () => { await lab.feed('more\r\n'.repeat(5)); await lab.frames() })
      expect((await view(page)).up).toBe(0)
    })

    it('scrolled up, then so tall that all text fits: new output is followed', async ({ page }) => {
      const r = await page.evaluate(async () => {
        await lab.feed('short\r\n'.repeat(45)); lab.term().scrollLines(-10); await lab.frames()
        const before = lab.view().up
        await lab.resize(800, 1000)
        const fits = lab.term().buffer.active.baseY
        await lab.feed('more\r\n'.repeat(60)); await lab.frames()
        return { before, fits, after: lab.view().up }
      })
      expect(r).toEqual({ before: 10, fits: 0, after: 0 })
      await inSync(page)
      expect(await stepUp(page)).toBe(STEP)
    })

    it('during heavy output', async ({ page }) => {
      const r = await page.evaluate(async () => {
        await lab.fill(600); lab.term().scrollLines(-300); await lab.frames()
        const before = lab.view()
        let on = true
        const printing = (async () => { for (let i = 0; on; i++) { await lab.feed(`busy ${i} ${'word '.repeat(30)}\r\n`.repeat(20)); await new Promise((r) => setTimeout(r, 5)) } })()
        await lab.resize(560, 700); await lab.resize(900, 420)
        on = false; await printing; await lab.frames()
        return { before, after: lab.view(), markers: lab.term().markers.length }
      })
      expect(r.after.text).toBe(r.before.text)
      expect(r.after.up).toBeGreaterThan(300)
      expect(r.markers).toBe(0)
      await inSync(page)
    })

    it('that drops the text being read from a full buffer shows the oldest text left', async ({ page }) => {
      const r = await page.evaluate(async () => {
        await lab.resize(1060, 560); lab.term().options.scrollback = 300
        await lab.fill(600); lab.term().scrollLines(-1000); await lab.frames()
        await lab.resize(420, 560)
        return { ...lab.view(), markers: lab.term().markers.length }
      })
      expect(r.row).toBe(0)
      expect(r.markers).toBe(0)
      await inSync(page)
    })

    it('does not reach a hidden pane, and coming back shows the bottom', async ({ page }) => {
      const r = await page.evaluate(async () => {
        await lab.fill(600); lab.term().scrollLines(-300); await lab.frames()
        lab.resized.length = 0
        lab.show({ active: false }); lab.show({ w: 500, h: 300 }); await new Promise((r) => setTimeout(r, 400))
        const hidden = lab.resized.length
        lab.show({ active: true }); await new Promise((r) => setTimeout(r, 300))
        return { hidden, shown: lab.resized.length, up: lab.view().up }
      })
      expect(r).toEqual({ hidden: 0, shown: 1, up: 0 })
      await inSync(page)
      expect(await stepUp(page)).toBe(STEP)
    })

    it('unmounting right after one leaves no error', async ({ page }) => {
      await page.evaluate(async () => { await lab.fill(600); lab.term().scrollLines(-300); lab.show({ h: 900 }); lab.show({ mounted: false }); await new Promise((r) => setTimeout(r, 400)) })
    })
  })

  describe('the other ways to scroll', () => {
    const filled = (page: Page) => page.evaluate(async () => { await lab.fill(600); await lab.frames() })

    it('Shift+PageUp and Shift+End', async ({ page }) => {
      await filled(page)
      await page.mouse.click(300, 100)
      await page.keyboard.press('Shift+PageUp')
      await page.evaluate(() => lab.frames())
      expect((await view(page)).up).toBeGreaterThan(20)
      await page.keyboard.press('Shift+End')
      await page.evaluate(() => lab.frames())
      expect((await view(page)).up).toBe(0)
    })

    it('typing goes to the bottom', async ({ page }) => {
      await filled(page)
      await stepUp(page)
      await page.mouse.click(300, 100)
      await page.keyboard.press('a')
      await page.evaluate(() => lab.frames())
      expect((await view(page)).up).toBe(0)
      expect(await written(page)).toEqual(['a'])
    })

    it('dragging the scrollbar, then a wheel step from there', async ({ page }) => {
      await filled(page)
      const bar = (await page.locator('.xterm-scrollable-element > .scrollbar.vertical > .slider').boundingBox())!
      await page.mouse.move(bar.x + 4, bar.y + 5)
      await page.mouse.down()
      await page.mouse.move(bar.x + 4, 250, { steps: 5 })
      await page.mouse.up()
      await page.evaluate(() => lab.frames())
      expect((await view(page)).up).toBeGreaterThan(100)
      expect(Math.abs((await stepUp(page)) - STEP)).toBeLessThanOrEqual(1)
    })

    it('dragging a selection past the top edge', async ({ page }) => {
      await filled(page)
      await page.mouse.move(300, 200)
      await page.mouse.down()
      await page.mouse.move(300, 100)
      await page.mouse.move(300, -20)
      await page.waitForFunction(() => lab.view().up > 5, undefined, { timeout: 5000 })
      await page.mouse.up()
      expect(await page.evaluate(() => lab.term().hasSelection())).toBe(true)
    })

    it('a find match far up is scrolled to', async ({ page }) => {
      await filled(page)
      await page.evaluate(() => { lab.find() })
      await page.locator('input').fill('L00100')
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => lab.view().up > 300, undefined, { timeout: 5000 })
      await inSync(page)
      expect(await stepUp(page)).toBe(STEP)
    })

    it('a wheel turn closes a link card', async ({ page }) => {
      await filled(page)
      await page.evaluate(() => lab.feed('see https://example.com/some/page here\r\n'))
      const at = await page.evaluate(() => {
        const t = lab.term(); const s = document.querySelector('.xterm-screen')!.getBoundingClientRect()
        return { x: s.left + (s.width / t.cols) * 10, y: s.top + (s.height / t.rows) * (t.buffer.active.cursorY - 0.5) }
      })
      await page.mouse.move(at.x - 3, at.y)
      await page.mouse.move(at.x, at.y, { steps: 3 })
      const card = page.locator('text=https://example.com/some/page').last()
      const cards = (open: boolean) => page.waitForFunction((open) => (document.querySelectorAll('#root > :not(#pane)').length + document.querySelectorAll('body > :not(#root):not(style):not(script)').length > 0) === open, open, { timeout: 3000 })
      await card.waitFor()
      await cards(true)
      await page.mouse.wheel(0, -48)
      await cards(false)
    })
  })
})
