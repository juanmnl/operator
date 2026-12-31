// node dev/results/terminal-scroll-2026-12-30/repro.cjs
// Runs the repo's xterm 6.0.0, with its real scroll viewport, in headless Chromium.
// Prints what happens to a scrolled-up view (1) on a gentle trackpad scroll while lines arrive and
// (2) when the pane changes size, each as shipped and with a prototype fix that lives only here.
// Needs a Playwright headless shell; set CHROME=/path/to/chrome-headless-shell to choose one.
const path = require('path'), fs = require('fs'), os = require('os')
const nm = path.resolve(__dirname, '../../../node_modules')
const { chromium } = require(nm + '/playwright')

function findShell() {
  if (process.env.CHROME) return process.env.CHROME
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  for (const d of fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse() : []) {
    if (!d.startsWith('chromium_headless_shell-')) continue
    for (const sub of fs.readdirSync(path.join(cache, d))) {
      const exe = path.join(cache, d, sub, 'chrome-headless-shell')
      if (fs.existsSync(exe)) return exe
    }
  }
}

async function pane(browser, cols = 100) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 1100 } })
  await page.setContent('<div id=c style="width:1100px"></div>')
  await page.addStyleTag({ path: nm + '/@xterm/xterm/css/xterm.css' })
  await page.addScriptTag({ path: nm + '/@xterm/xterm/lib/xterm.js' })
  await page.evaluate((cols) => {
    const t = new Terminal({ cols, rows: 30, scrollback: 10000, fontFamily: 'Menlo', fontSize: 13, lineHeight: 1.2, allowProposedApi: true })
    t.open(document.getElementById('c'))
    window.t = t
    window.frames_ = (n = 3) => new Promise((r) => { const f = () => (n-- ? requestAnimationFrame(f) : r()); f() })
    window.fill = (n) => new Promise((r) => t.write(Array.from({ length: n }, (_, i) =>
      `L${String(i).padStart(5, '0')} ` + 'word '.repeat(i % 4 === 0 ? 28 : 6)).join('\r\n') + '\r\n', r))
    window.topRow = () => {
      const b = t.buffer.active
      let y = b.viewportY
      while (y > 0 && !/^L\d{5}/.test(b.getLine(y).translateToString(true))) y--
      return { id: b.getLine(y).translateToString(true).slice(0, 6), row: b.viewportY, up: b.baseY - b.viewportY }
    }
  }, cols)
  return page
}

// PROTOTYPE FIX 1: own the wheel in the normal buffer. Whole rows from accumulated pixels, and the
// first upward event leaves the bottom at once.
const ownWheel = () => {
  let acc = 0
  document.getElementById('c').addEventListener('wheel', (e) => {
    const b = t.buffer.active
    if (b.type !== 'normal') return
    const rowPx = t._core._renderService.dimensions.css.cell.height
    const px = (e.deltaMode === 1 ? e.deltaY * rowPx : e.deltaY) * 1.25
    if (Math.sign(px) !== Math.sign(acc)) acc = 0
    acc += px
    let rows = Math.trunc(acc / rowPx)
    if (!rows && px < 0 && b.viewportY === b.baseY && b.baseY > 0) rows = -1
    if (rows) { t.scrollLines(rows); acc -= rows * rowPx; if (Math.sign(acc) !== Math.sign(px)) acc = 0 }
    e.preventDefault(); e.stopPropagation()
  }, { capture: true, passive: false })
}

async function gesture(browser, px, everyMs, fixed) {
  const page = await pane(browser)
  await page.evaluate(async () => { await fill(500); await frames_(5) })
  if (fixed) await page.evaluate(ownWheel)
  const r = await page.evaluate(async ([px, everyMs]) => {
    const el = document.querySelector('.xterm-screen'), v = t._core._viewport
    const pos = () => v._scrollableElement.getScrollPosition().scrollTop
    let n = 0, thrownBack = 0
    const timer = everyMs ? setInterval(() => t.write(`new ${n++}\r\n`), everyMs) : null
    for (let i = 0; i < 60; i++) {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -px, wheelDeltaY: 3 * px, bubbles: true, cancelable: true }))
      const p = pos()
      await new Promise((res) => setTimeout(res, 16))
      if (pos() > p + 0.5) thrownBack++
    }
    clearInterval(timer)
    return { thrownBack, atBottom: t.buffer.active.viewportY === t.buffer.active.baseY }
  }, [px, everyMs])
  console.log(`  ${fixed ? 'fixed     ' : 'as shipped'} ${px}px steps, new line ${everyMs ? 'every ' + everyMs + ' ms' : 'never      '}: thrown back ${String(r.thrownBack).padStart(2)} times, ${r.atBottom ? 'ENDS AT THE BOTTOM' : 'ends scrolled up'}`)
  await page.close()
}

async function resize(browser, name, fromCols, toCols, toRows, fixed) {
  const page = await pane(browser, fromCols)
  await page.evaluate(async () => { await fill(600); t.scrollLines(-300); await frames_(5) })
  const before = await page.evaluate(() => topRow())
  await page.evaluate(async ([c, r, fixed]) => {
    // PROTOTYPE FIX 2: mark the row being read, resize, then set the viewport to it (absolute).
    const b = t.buffer.active
    let y = b.viewportY
    while (y > 0 && b.getLine(y).isWrapped) y--
    const marker = fixed ? t.registerMarker(y - (b.baseY + b.cursorY)) : null
    t.resize(c, r)
    await frames_(3)
    if (marker && marker.line >= 0) t._core._viewport.scrollToLine(marker.line, true)
    marker?.dispose()
    await frames_(3)
  }, [toCols, toRows, fixed])
  const after = await page.evaluate(() => topRow())
  await page.mouse.move(300, 100)
  await page.mouse.wheel(0, -48)
  await page.evaluate(() => frames_(5))
  const next = await page.evaluate(() => topRow())
  console.log(`  ${fixed ? 'fixed     ' : 'as shipped'} ${name.padEnd(24)} top row ${before.id} -> ${after.id}; one scroll-up step then moves ${next.row - after.row >= 0 ? '+' : ''}${next.row - after.row} rows`)
  await page.close()
}

;(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: findShell() })
  console.log('1. Trackpad scroll up from the bottom, 60 events 16 ms apart')
  for (const fixed of [false, true]) for (const [px, every] of [[2, 0], [2, 25], [2, 40], [2, 100], [6, 40]]) await gesture(browser, px, every, fixed)
  console.log('2. Pane changes size while scrolled 300 rows up (a normal step is -3)')
  for (const fixed of [false, true]) {
    await resize(browser, 'taller: 30 -> 50 rows', 100, 100, 50, fixed)
    await resize(browser, 'shorter: 30 -> 18 rows', 100, 100, 18, fixed)
    await resize(browser, 'wider: 72 -> 130 cols', 72, 130, 30, fixed)
    await resize(browser, 'narrower: 130 -> 72', 130, 72, 30, fixed)
  }
  await browser.close()
})()
