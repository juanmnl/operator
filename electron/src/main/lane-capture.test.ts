// "Capture lane output": the folder main writes, and the output it keeps for it. TerminalManager is the
// real one, with node-pty faked.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { LaneCaptureRequest } from '../../../src/shared/types'
import { safeLaneName, writeLaneCapture } from './lane-capture'
import { FLUSH_MS } from './pty-batch'

let mayResize = false
const ptys: Array<{ data: (s: string) => void; exit: (code: number) => void }> = []
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/tmp', getPath: () => '/tmp' } }))
vi.mock('node-pty', () => ({
  spawn: () => {
    let onData: (s: string) => void = () => {}
    let onExit: (e: { exitCode: number }) => void = () => {}
    ptys.push({ data: (s) => onData(s), exit: (exitCode) => onExit({ exitCode }) })
    return {
      pid: 0, onData: (cb: typeof onData) => { onData = cb }, onExit: (cb: typeof onExit) => { onExit = cb },
      kill: () => { throw new Error('a capture must not kill') }, write: () => { throw new Error('a capture must not write') }, resize: () => { if (!mayResize) throw new Error('a capture must not resize') },
    }
  },
}))
vi.mock('./login-shell', () => ({ loginShell: () => '/bin/sh' }))

const savedDir = process.env.OPERATOR_DIR
let home: string
beforeEach(() => { ptys.length = 0; mayResize = false; home = mkdtempSync(join(tmpdir(), 'lane-capture-')); process.env.OPERATOR_DIR = home })
afterEach(() => {
  vi.useRealTimers()
  if (savedDir === undefined) delete process.env.OPERATOR_DIR
  else process.env.OPERATOR_DIR = savedDir
  rmSync(home, { recursive: true, force: true })
})

const buffer = (text: string) => ({ length: 1, ybase: 0, ydisp: 0, text })
const request = (over: Partial<LaneCaptureRequest> = {}): LaneCaptureRequest => ({
  terminalId: 't1', lane: 'Code',
  pane: { readAt: '2026-12-30T18:00:01.000Z', unparsedChars: 0, cols: 80, rows: 24, scrollback: 10000, bufferType: 'normal', atBottom: true, mouseTracking: 'any', sizePx: { width: 800, height: 560 }, active: true, heldOutput: '', buffers: { normal: buffer('  hello\n'), alternate: buffer('') } },
  ...over,
})
const kept = (bytes: Buffer | null, trimmed = false) => ({ bytes, trimmed, sizes: [{ at: '2026-12-30T17:00:00.000Z', cols: 80, rows: 24, fromByte: 0 }], lastOutputAt: '2026-12-30T18:00:00.500Z', claudeVersion: '2.1.358' })
const mode = (p: string) => (statSync(p).mode & 0o777).toString(8)

describe('the capture folder', () => {
  it('is under OPERATOR_DIR, readable by this user only, with the lane, the versions and the pane in the JSON', async () => {
    // A captures folder that was already there, open to everyone.
    mkdirSync(join(home, 'captures')); chmodSync(join(home, 'captures'), 0o755)
    const at = new Date('2026-12-30T18:00:01.234Z')
    const { dir } = await writeLaneCapture(request(), kept(Buffer.from('out'), true), '0.33.0', at)
    expect(dir).toBe(join(home, 'captures', 'Code-2026-12-30T18-00-01-234Z'))
    expect([mode(join(home, 'captures')), mode(dir)]).toEqual(['700', '700'])
    expect(readdirSync(dir).sort()).toEqual(['README.txt', 'buffer-alternate.txt', 'buffer-normal.txt', 'capture.json', 'history.bin'])
    const readme = readFileSync(join(dir, 'README.txt'), 'utf8')
    for (const part of ['PRIVATE', 'agents in your other\nlanes', ...Object.keys(JSON.parse(readFileSync(join(dir, 'capture.json'), 'utf8')).files).filter((f) => f !== 'README.txt')]) expect(readme).toContain(part)
    for (const f of readdirSync(dir)) expect(mode(join(dir, f)), f).toBe('600')
    const info = JSON.parse(readFileSync(join(dir, 'capture.json'), 'utf8'))
    expect(info).toMatchObject({
      lane: 'Code', terminalId: 't1', capturedAt: at.toISOString(), operatorVersion: '0.33.0', claudeCodeVersion: '2.1.358',
      pane: { cols: 80, rows: 24, scrollback: 10000, bufferType: 'normal', atBottom: true, mouseTracking: 'any', sizePx: { width: 800, height: 560 }, active: true, heldOutputChars: 0, readAt: '2026-12-30T18:00:01.000Z', unparsedChars: 0, normal: { length: 1, ybase: 0, ydisp: 0 } },
      history: { bytes: 3, olderOutputDropped: true, sizes: [{ cols: 80, rows: 24, fromByte: 0 }], lastOutputAt: '2026-12-30T18:00:00.500Z' },
    })
    // The rows are in the text files, not repeated here.
    expect(JSON.stringify(info)).not.toContain('hello')
  })

  it('writes the bytes exactly, when they start inside an escape sequence and inside a UTF-8 character', async () => {
    const bytes = Buffer.concat([Buffer.from([0x9f, 0x91, 0x80]), Buffer.from(';5;239mconst\r\n\x1b[2K\0'), Buffer.from([0xff, 0xfe, 0xc3])])
    const { dir } = await writeLaneCapture(request(), kept(bytes, true), '0')
    expect(readFileSync(join(dir, 'history.bin')).equals(bytes)).toBe(true)
  })

  it('writes the output a hidden pane is holding as its own file', async () => {
    const req = request()
    req.pane = { ...req.pane!, active: false, heldOutput: '\x1b[38;5;239mnot in the buffer ✳' }
    const { dir } = await writeLaneCapture(req, kept(Buffer.from('x')), '0')
    expect(readFileSync(join(dir, 'held-output.txt'), 'utf8')).toBe(req.pane.heldOutput)
    expect(JSON.parse(readFileSync(join(dir, 'capture.json'), 'utf8')).pane).toMatchObject({ active: false, heldOutputChars: req.pane.heldOutput.length })
  })

  it('writes what there is when only one side has something', async () => {
    const { dir: noPane } = await writeLaneCapture(request({ pane: null }), kept(Buffer.from('x')), '0')
    expect(readdirSync(noPane).sort()).toEqual(['README.txt', 'capture.json', 'history.bin'])
    const gone = await writeLaneCapture(request(), kept(null), '0')
    const noBytes = gone.dir
    expect(readdirSync(noBytes).sort()).toEqual(['README.txt', 'buffer-alternate.txt', 'buffer-normal.txt', 'capture.json'])
    // A reader of the folder must not take the missing history.bin for a lane that printed nothing.
    expect(gone.rawOutputGone).toBe(true)
    const info = JSON.parse(readFileSync(join(noBytes, 'capture.json'), 'utf8'))
    expect(info.history.gone).toContain('Only what its pane held was written')
    expect(Object.keys(info.files)).not.toContain('history.bin')
  })

  it('gives two captures of the same moment their own folders', async () => {
    const at = new Date('2026-12-30T18:00:00Z')
    const dirs = [await writeLaneCapture(request(), kept(Buffer.from('1')), '0', at), await writeLaneCapture(request(), kept(Buffer.from('2')), '0', at)]
    expect(dirs.map(({ dir: d }) => readFileSync(join(d, 'history.bin'), 'utf8'))).toEqual(['1', '2'])
  })

  it('refuses a captures folder that is a link, and leaves its target alone', async () => {
    const target = join(home, 'elsewhere'); mkdirSync(target); chmodSync(target, 0o755)
    for (const to of [target, join(home, 'nothing-there')]) {
      symlinkSync(to, join(home, 'captures'))
      await expect(writeLaneCapture(request(), kept(Buffer.from('x')), '0')).rejects.toThrow(`${join(home, 'captures')} is a link. Nothing was written.`)
      rmSync(join(home, 'captures'))
    }
    expect([readdirSync(target), mode(target), existsSync(join(home, 'nothing-there'))]).toEqual([[], '755', false])
  })

  it('refuses a malformed or enormous pane before it makes a folder', async () => {
    const pane = request().pane!
    const bad = [
      { lane: 5 }, { pane: {} }, { pane: { ...pane, heldOutput: undefined } }, { pane: { ...pane, buffers: { normal: buffer('') } } },
      { pane: { ...pane, buffers: { ...pane.buffers, alternate: { ...buffer(''), text: 5 } } } },
    ] as unknown as Array<Partial<LaneCaptureRequest>>
    for (const b of bad) await expect(writeLaneCapture(request(b), kept(Buffer.from('x')), '0'), JSON.stringify(b)).rejects.toThrow('malformed')
    const huge = 'x'.repeat(33 * 1024 * 1024)
    await expect(writeLaneCapture(request({ pane: { ...pane, buffers: { normal: buffer(huge), alternate: buffer(huge) } } }), kept(null), '0')).rejects.toThrow('too large')
    expect(existsSync(join(home, 'captures'))).toBe(false)
  })

  it('leaves nothing behind when it cannot be written', async () => {
    const bytes = 5 as unknown as Buffer // writeFile refuses a number, after the folder was made
    await expect(writeLaneCapture(request(), kept(bytes), '0')).rejects.toThrow()
    expect(readdirSync(join(home, 'captures'))).toEqual([])
    // And with no folder to write in.
    rmSync(join(home, 'captures'), { recursive: true }); writeFileSync(join(home, 'captures'), '')
    await expect(writeLaneCapture(request(), kept(Buffer.from('x')), '0')).rejects.toThrow()
  })
})

describe('the lane name in the folder name', () => {
  it('is safe for any name', async () => {
    const names = ['../../etc/passwd', '..', '.hidden', '/abs/olute', 'a\0b\nc', 'Diseño · móvil', '設計', '👀', '', ' ', '-rf', 'x'.repeat(400), 'con:aux*?"<>|\\', '$(touch x) `y` ; z']
    for (const name of names) {
      expect(safeLaneName(name), JSON.stringify(name)).toMatch(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,59}$/)
      const { dir } = await writeLaneCapture(request({ lane: name }), kept(Buffer.from('x')), '0')
      expect(dirname(dir)).toBe(join(home, 'captures'))
      expect(existsSync(join(home, 'captures', basename(dir), 'history.bin'))).toBe(true)
    }
    expect(safeLaneName('Diseño · móvil')).toBe('Diseno-movil')
  })
})

describe('what main keeps for a lane', () => {
  async function manager() {
    const { TerminalManager } = await import('./terminals')
    const sent: string[] = []
    const tm = new TerminalManager((_id, b64) => { sent.push(b64) }, () => {})
    const id = tm.spawnShell('/tmp')
    return { tm, id, sent, pty: ptys[ptys.length - 1] }
  }
  const all = (sent: string[]) => Buffer.concat(sent.map((b) => Buffer.from(b, 'base64')))
  /** The replay as it was before the capture: 256KB, trimmed when it passes twice that. */
  const replayBefore = (sent: string[]) => {
    const kept: Buffer[] = []
    let bytes = 0
    for (const s of sent) {
      const b = Buffer.from(s, 'base64'); kept.push(b); bytes += b.length
      if (bytes <= 512 * 1024) continue
      while (bytes > 256 * 1024 && kept.length > 1) bytes -= kept.shift()!.length
    }
    return Buffer.concat(kept).toString('base64')
  }

  it('is the newest 2MB or more, while a reload replays exactly what it did before', async () => {
    vi.useFakeTimers()
    const { tm, id, sent, pty } = await manager()
    const MB = 1024 * 1024
    // Uneven sizes, one of them larger than the replay window, with characters of 1 to 4 bytes.
    const sizes = [7, 900, 40_000, 3, 65_000, 120_000, 700_000, 12, 30_000]
    let n = 0, checked = 0
    while (n < 400) {
      pty.data(`${n}:` + 'aé✳👀'.repeat(Math.ceil(sizes[n % sizes.length] / 10)))
      vi.advanceTimersByTime(FLUSH_MS)
      n++
      if (n % 7) continue
      checked++
      const got = tm.keptOutput(id)
      const total = all(sent)
      expect(tm.history(id)).toBe(replayBefore(sent))
      expect(got.bytes!.equals(total.subarray(total.length - got.bytes!.length))).toBe(true)
      expect(got.trimmed).toBe(got.bytes!.length < total.length)
      if (got.trimmed) expect(got.bytes!.length).toBeGreaterThanOrEqual(2 * MB)
      else expect(got.bytes!.length).toBe(total.length)
      // The largest message here is 700KB; two of those over the cap is the most it can hold.
      expect(got.bytes!.length).toBeLessThan(2 * MB + 2 * 1.2 * MB)
    }
    expect(checked).toBeGreaterThan(50)
  }, 30_000)

  it('a capture during heavy output neither flushes, delays nor reorders what the pane is sent', async () => {
    vi.useFakeTimers()
    const run = async (capture: boolean) => {
      const { tm, id, sent, pty } = await manager()
      const writes: Promise<string>[] = []
      for (let i = 0; i < 3000; i++) {
        pty.data(`line ${i} \x1b[38;5;239m✳\x1b[0m`.repeat(20))
        if (capture && i % 500 === 250) {
          const before = sent.length
          const got = tm.keptOutput(id)
          // Exactly what was sent: the reads that wait in the batcher stay there.
          expect(got.bytes!.equals(all(sent).subarray(-got.bytes!.length))).toBe(true)
          expect(sent.length).toBe(before)
          writes.push(writeLaneCapture(request(), got, '0').then((c) => c.dir))
        }
        vi.advanceTimersByTime(3)
      }
      vi.advanceTimersByTime(FLUSH_MS)
      return { sent, writes }
    }
    const plain = await run(false)
    const captured = await run(true)
    expect(captured.sent).toEqual(plain.sent) // same messages, same boundaries, same order
    vi.useRealTimers()
    expect(new Set(await Promise.all(captured.writes)).size).toBe(6)
  }, 30_000)

  it('comes with the sizes it was printed at, by offset in the bytes', async () => {
    vi.useFakeTimers()
    const { tm, id, pty } = await manager()
    mayResize = true
    const first = tm.keptOutput(id).sizes
    expect(first).toMatchObject([{ fromByte: 0 }])
    pty.data('at the first size '); pty.data('still ✳') // the second read waits in the batcher
    tm.resize(id, 72, 30); tm.resize(id, 72, 30)
    pty.data('narrow'); vi.advanceTimersByTime(FLUSH_MS)
    const { bytes, sizes } = tm.keptOutput(id)
    expect(sizes).toMatchObject([{ cols: first[0].cols }, { cols: 72, rows: 30 }])
    expect(bytes!.subarray(sizes[1].fromByte).toString()).toBe('narrow')
    // Once the older output is dropped, only the sizes of what is kept are left, also without a new size.
    for (let i = 0; i < 80; i++) { pty.data('x'.repeat(64 * 1024)); vi.advanceTimersByTime(FLUSH_MS) }
    expect(tm.keptOutput(id).sizes).toMatchObject([{ cols: 72, fromByte: 0 }])
    tm.resize(id, 130, 30)
    pty.data('wide'); vi.advanceTimersByTime(FLUSH_MS)
    const late = tm.keptOutput(id)
    expect(late.trimmed).toBe(true)
    expect(late.sizes).toMatchObject([{ cols: 72, fromByte: 0 }, { cols: 130 }])
    expect(late.bytes!.subarray(late.sizes[1].fromByte).toString()).toBe('wide')
  })

  it('keeps one size for any number of resizes with no output between them', async () => {
    vi.useFakeTimers()
    const { tm, id, pty } = await manager()
    mayResize = true
    const [{ cols, rows }] = tm.keptOutput(id).sizes
    for (let i = 0; i < 5000; i++) tm.resize(id, 40 + (i % 100), 30)
    expect(tm.keptOutput(id).sizes).toMatchObject([{ cols: 139, rows: 30, fromByte: 0 }])
    pty.data('abc'); vi.advanceTimersByTime(FLUSH_MS)
    for (let i = 0; i < 5000; i++) tm.resize(id, 40 + (i % 60), 30)
    expect(tm.keptOutput(id).sizes).toMatchObject([{ cols: 139, fromByte: 0 }, { cols: 59, fromByte: 3 }])
    // Back to the size the last output was printed at: no change to record.
    tm.resize(id, 139, 30)
    expect(tm.keptOutput(id).sizes).toMatchObject([{ cols: 139, fromByte: 0 }])
    pty.data('def'); vi.advanceTimersByTime(FLUSH_MS)
    tm.resize(id, cols, rows)
    expect(tm.keptOutput(id).sizes).toMatchObject([{ cols: 139, fromByte: 0 }, { cols, rows, fromByte: 6 }])
  })

  it('is still there after the process exits, and is nothing for a terminal it does not know', async () => {
    const { tm, id, pty } = await manager()
    expect(tm.keptOutput(id).lastOutputAt).toBeNull()
    pty.data('last words'); pty.exit(0)
    expect(Math.abs(Date.now() - Date.parse(tm.keptOutput(id).lastOutputAt!))).toBeLessThan(5000)
    expect(tm.keptOutput(id).bytes!.toString()).toBe('last words')
    expect(tm.keptOutput('suspended:lane-1')).toEqual({ bytes: null, sizes: [], trimmed: false, lastOutputAt: null, claudeVersion: null })
  })
})
