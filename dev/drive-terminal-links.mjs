// Drive a RUNNING Electron dev app over CDP to check terminal link previews
// (dev/results/terminal-link-previews-2026-12-22.md). It attaches to the page on screen and runs
// the JavaScript given as its argument with `p` (the Playwright page), `shot(name)` and
// `linkPos(text)` in scope, so each check is one short call.
//
//   CDP=http://127.0.0.1:9341 SHOTS=<dir> node dev/drive-terminal-links.mjs '<js>'
//
// The app must have been started with an isolated OPERATOR_DIR (electron/scripts/dev.mjs).
import { chromium } from 'playwright'

const CDP = process.env.CDP || 'http://127.0.0.1:9341'
const SHOTS = process.env.SHOTS || '.'
const b = await chromium.connectOverCDP(CDP, { timeout: 10000 })
const p = b.contexts()[0].pages().find((x) => /localhost/.test(x.url()))
if (!p) { console.log('FAIL no app page'); process.exit(1) }
p.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 300)))

const shot = async (name, clip) => { await p.screenshot({ path: `${SHOTS}/${name}.png`, ...(clip ? { clip } : {}) }); console.log('shot', `${SHOTS}/${name}.png`) }

/** Viewport point at the middle of the LAST visible occurrence of `text` in the active terminal,
 *  read from xterm's DOM rows (the DOM renderer draws one div per row). */
const linkPos = (text, frac = 0.5) => p.evaluate(({ text, frac }) => {
  const panes = [...document.querySelectorAll('.xterm')].filter((x) => x.offsetParent)
  const pane = panes.find((x) => getComputedStyle(x.closest('[style*="visibility"]') || x).visibility !== 'hidden') || panes[0]
  if (!pane) return null
  const rows = [...pane.querySelectorAll('.xterm-rows > div')]
  const screen = pane.querySelector('.xterm-screen').getBoundingClientRect()
  const cellW = screen.width / (rows[0]?.textContent.length || 80)
  for (let i = rows.length - 1; i >= 0; i--) {
    const t = rows[i].textContent
    const at = t.indexOf(text)
    if (at < 0) continue
    const r = rows[i].getBoundingClientRect()
    const range = document.createRange()
    // Measure the real glyph run: walk text nodes to the offset.
    let seen = 0, x0 = null, x1 = null
    const walker = document.createTreeWalker(rows[i], NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const len = n.textContent.length
      if (x0 === null && at < seen + len) { range.setStart(n, at - seen); range.setEnd(n, at - seen + 1); x0 = range.getBoundingClientRect().left }
      const end = at + text.length - 1
      if (end < seen + len) { range.setStart(n, end - seen); range.setEnd(n, end - seen + 1); x1 = range.getBoundingClientRect().right; break }
      seen += len
    }
    if (x0 === null || x1 === null) { x0 = screen.left + at * cellW; x1 = x0 + text.length * cellW }
    return { x: x0 + (x1 - x0) * frac, y: r.top + r.height / 2, left: x0, right: x1, top: r.top, bottom: r.bottom, row: i }
  }
  return null
}, { text, frac })

const card = () => p.evaluate(() => {
  const el = document.querySelector('[data-link-card]')
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { kind: el.getAttribute('data-link-card'), text: el.innerText.replace(/\n+/g, ' | '), left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
})
const sleep = (ms) => p.waitForTimeout(ms)

const AsyncFunction = (async () => {}).constructor
try {
  const out = await new AsyncFunction('p', 'shot', 'linkPos', 'card', 'sleep', process.argv[2] || '')(p, shot, linkPos, card, sleep)
  if (out !== undefined) console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 1))
} catch (e) {
  console.log('FAIL', String(e).slice(0, 600))
}
await b.close()
