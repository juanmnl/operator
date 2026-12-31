// For src/renderer/components/terminal/terminal-scroll.browser.test.ts: find a Chromium, and build the
// harness into one script. Plain JS because the root project has no Node types.
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { build } from 'vite'

const ROOT = resolve(import.meta.dirname, '../..')

/** `CHROME`, else the browser Playwright would use, else any headless shell it downloaded before, else, on
 *  CI only, the installed Chrome. Null when there is none; nothing is ever downloaded. */
export function findChromium() {
  if (process.env.CHROME) return process.env.CHROME
  if (existsSync(chromium.executablePath())) return chromium.executablePath()
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  for (const d of existsSync(cache) ? readdirSync(cache).sort().reverse() : []) {
    if (!d.startsWith('chromium_headless_shell-')) continue
    for (const sub of readdirSync(join(cache, d))) {
      const exe = join(cache, d, sub, 'chrome-headless-shell')
      if (existsSync(exe)) return exe
    }
  }
  const installed = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  return process.env.CI && existsSync(installed) ? installed : null
}

/** Without a browser: an error on CI, where a skipped test shows up nowhere, else null after one line. */
export function noChromium() {
  if (process.env.CI) return 'No Chromium for the terminal scroll cases. The runner should have Google Chrome in /Applications; else set CHROME to a Chromium.'
  console.log('Skipped the terminal scroll cases: no Chromium found. Set CHROME, or run `npx playwright install chromium-headless-shell`.')
  return null
}

/** Start the browser, for as long as this vitest worker lives. `close` ends it.
 *
 *  A run that is interrupted never gets to the test's teardown. Vitest in the worker then reports an error to
 *  the main process, which is gone; that fails, and it reports that failure, without end and with a full core.
 *  No timer or promise gets a turn any more, so the worker ends itself in the event handler: on a signal, and on
 *  `disconnect`, which is what it gets when the main process is gone. SIGKILL, because vitest replaces
 *  `process.exit`. Chromium talks to the worker over a pipe and exits when that closes. */
export function launch() {
  const browser = chromium.launch({ headless: true, executablePath: findChromium(), handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false })
  const quit = () => process.kill(process.pid, 'SIGKILL')
  const events = ['SIGINT', 'SIGTERM', 'SIGHUP', 'disconnect']
  // Only in a process of its own, as vitest's default pool gives each test file.
  if (process.send) for (const e of events) process.once(e, quit)
  return {
    browser,
    /** Also right after a start that timed out: it waits for the browser and closes it. */
    close: async () => {
      await browser.then((b) => b.close(), () => {})
      for (const e of events) process.off(e, quit)
    },
  }
}

/** A harness and all it imports, as `{ js, css }`. Nothing is written to disk. `entry` is the
 *  harness file; the terminal's own when none is given. */
export async function buildHarness(entry = join(import.meta.dirname, 'harness.tsx')) {
  const out = await build({
    root: ROOT, configFile: false, logLevel: 'error', publicDir: false,
    esbuild: { jsx: 'automatic', jsxDev: false },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: { write: false, minify: false, lib: { entry, formats: ['iife'], name: 'harness' } },
  })
  const files = [out].flat().flatMap((o) => o.output)
  return { js: files.find((f) => f.type === 'chunk').code, css: files.filter((f) => f.fileName.endsWith('.css')).map((f) => f.source).join('\n') }
}
