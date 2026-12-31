// A link that is swapped in while a capture is written (C3 of the review of the capture fixes). The swap
// happens before each file system call in turn, so the test does not depend on how the writer is built.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/tmp', getPath: () => '/tmp' } }))

const state = vi.hoisted(() => ({ calls: 0, before: null as null | ((n: number) => void) }))
/** The module with `before` run ahead of every call. */
const watched = vi.hoisted(() => (real: Record<string, unknown>) => Object.fromEntries(Object.entries(real).map(([k, f]) => [k,
  typeof f === 'function' && /^[a-z]/.test(k) ? (...a: unknown[]) => { if (state.before) state.before(++state.calls); return (f as (...x: unknown[]) => unknown)(...a) } : f])))
vi.mock('node:fs', async (real) => watched(await real()))
vi.mock('node:fs/promises', async (real) => watched(await real()))

const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
const { writeLaneCapture } = await import('./lane-capture')

const savedDir = process.env.OPERATOR_DIR
let home: string
beforeEach(() => { home = fs.mkdtempSync(join(tmpdir(), 'lane-swap-')); process.env.OPERATOR_DIR = home })
afterEach(() => {
  state.before = null
  if (savedDir === undefined) delete process.env.OPERATOR_DIR
  else process.env.OPERATOR_DIR = savedDir
  fs.rmSync(home, { recursive: true, force: true })
})

const AT = new Date('2026-12-30T18:00:00Z')
const STEM = 'Code-2026-12-30T18-00-00-000Z'
const buffer = (text: string) => ({ length: 1, ybase: 0, ydisp: 0, text })
const capture = () => writeLaneCapture(
  { terminalId: 't1', lane: 'Code', pane: { readAt: AT.toISOString(), unparsedChars: 0, cols: 80, rows: 24, scrollback: 10, bufferType: 'normal', atBottom: true, mouseTracking: 'none', sizePx: null, active: true, heldOutput: 'held', buffers: { normal: buffer('rows'), alternate: buffer('alt') } } },
  { bytes: Buffer.from('raw'), trimmed: false, sizes: [], lastOutputAt: null, claudeVersion: null }, '0', AT)
const filesIn = (dir: string) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name))

/** Replace `path` with a link to a folder of someone else, before call `n`. Whether there was one to replace. */
async function swapAt(n: number, path: string, prepare: (target: string) => void = () => {}) {
  const captures = join(home, 'captures'); const target = join(home, 'elsewhere')
  for (const d of [captures, target, `${path}-moved`]) fs.rmSync(d, { recursive: true, force: true })
  fs.mkdirSync(captures); fs.mkdirSync(target); fs.chmodSync(target, 0o755); prepare(target)
  let swapped = false
  state.calls = 0
  state.before = (i) => { if (i === n && fs.existsSync(path)) { fs.renameSync(path, `${path}-moved`); fs.symlinkSync(target, path); swapped = true } }
  const error = await capture().then(() => null, (e: Error) => e)
  state.before = null
  return { swapped, error, calls: state.calls, target, mode: (fs.statSync(target).mode & 0o777).toString(8) }
}

describe('a link swapped in during a capture', () => {
  for (const [name, path, prepare] of [
    ['the captures folder', () => join(home, 'captures'), undefined],
    ['the captures folder, with a folder of the same name in the target', () => join(home, 'captures'), (t: string) => fs.mkdirSync(join(t, STEM))],
    ['the capture\'s own folder', () => join(home, 'captures', STEM), undefined],
  ] as const) {
    it(`in place of ${name}: the target gets no output and keeps its mode, at every point`, async () => {
      const { calls } = await swapAt(-1, path(), prepare)
      expect(calls).toBeGreaterThan(5)
      let swaps = 0; let stopped = 0
      for (let n = 1; n <= calls; n++) {
        const r = await swapAt(n, path(), prepare)
        if (r.swapped) swaps++
        if (r.error) stopped++
        expect(r.mode, `call ${n}`).toBe('755')
        for (const f of filesIn(r.target)) expect(fs.readFileSync(f, 'utf8'), `call ${n}: ${f}`).toBe('')
      }
      expect(swaps).toBeGreaterThan(3)
      expect(stopped).toBeGreaterThan(3)
    })
  }
})
