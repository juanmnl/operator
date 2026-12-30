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

export const launch = () => chromium.launch({ headless: true, executablePath: findChromium() })

/** The harness and all it imports, as `{ js, css }`. Nothing is written to disk. */
export async function buildHarness() {
  const out = await build({
    root: ROOT, configFile: false, logLevel: 'error', publicDir: false,
    esbuild: { jsx: 'automatic', jsxDev: false },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: { write: false, minify: false, lib: { entry: join(ROOT, 'src/renderer/components/terminal/terminal-scroll-harness.tsx'), formats: ['iife'], name: 'harness' } },
  })
  const files = [out].flat().flatMap((o) => o.output)
  return { js: files.find((f) => f.type === 'chunk').code, css: files.filter((f) => f.fileName.endsWith('.css')).map((f) => f.source).join('\n') }
}
