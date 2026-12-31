// The renderer's half of "Capture lane output", against a real xterm.
import { describe, it, expect, afterEach } from 'vitest'
import { Terminal } from '@xterm/xterm'
import type { LaneCaptureRequest, LaneCaptureResult } from '../../shared/types'
import { captureLane, readPane, unparsedChars } from './lane-capture'
import { registerTerminal, unregisterTerminal } from './terminal-registry'
import { createHiddenOutputBuffer } from './hidden-output'

const make = (cols = 20, rows = 5, scrollback = 100) => new Terminal({ cols, rows, scrollback, allowProposedApi: true })
const write = (t: Terminal, s: string) => new Promise<void>((r) => t.write(s, r))
const state = { active: true, heldOutput: '' }

describe('reading a pane', () => {
  it('gives one line per row, marks the wrapped ones, and keeps blank rows', async () => {
    const t = make()
    await write(t, 'short\r\n\r\n' + 'x'.repeat(45) + '\r\n~ typed by the CLI\r\nwide ✳ é')
    const { buffers } = readPane(t, state)
    expect(buffers.normal.text.split('\n').slice(0, -1)).toEqual([
      '  short', '  ', '  ' + 'x'.repeat(20), '~ ' + 'x'.repeat(20), '~ xxxxx', '  ~ typed by the CLI', '  wide ✳ é',
    ])
    expect(buffers.normal).toMatchObject({ length: 7, ybase: 2, ydisp: 2 })
  })

  it('gives both buffers while an alternate screen is up', async () => {
    const t = make()
    await write(t, 'normal row\x1b[?1049h\x1b[Halternate row')
    const p = readPane(t, state)
    expect(p.bufferType).toBe('alternate')
    expect(p.buffers.normal.text).toContain('  normal row\n')
    expect(p.buffers.alternate.text).toMatch(/^ {2}alternate row\n/)
    expect(p.buffers.alternate.text).not.toContain('normal')
  })

  it('records the mouse mode, and whether the view was at the bottom', async () => {
    const t = make()
    await write(t, 'row\r\n'.repeat(30))
    expect(readPane(t, state)).toMatchObject({ mouseTracking: 'none', atBottom: true, sizePx: null })
    await write(t, '\x1b[?1003h')
    t.scrollLines(-3)
    expect(readPane(t, state)).toMatchObject({ mouseTracking: 'any', atBottom: false })
  })

  it('records the size of the box the pane is in', () => {
    const t = make()
    const box = document.createElement('div')
    Object.defineProperties(box, { offsetWidth: { value: 812 }, offsetHeight: { value: 561 } })
    Object.defineProperty(t, 'element', { value: box.appendChild(document.createElement('div')) })
    expect(readPane(t, state).sizePx).toEqual({ width: 812, height: 561 })
  })

  it('changes nothing: size, scroll position, and output a hidden pane holds', async () => {
    const t = make()
    const events: string[] = []
    t.onData(() => events.push('data')); t.onResize(() => events.push('resize')); t.onScroll(() => events.push('scroll'))
    await write(t, Array.from({ length: 60 }, (_, i) => `row ${i}`).join('\r\n'))
    t.scrollLines(-30)
    events.length = 0
    const written: string[] = []
    const hidden = createHiddenOutputBuffer(100, (d) => written.push(d))
    hidden.push('\x1b[38;5'); hidden.push(';239mheld')
    const p = readPane(t, { active: false, heldOutput: hidden.peek() })
    expect(p).toMatchObject({ cols: 20, rows: 5, scrollback: 100, active: false, heldOutput: '\x1b[38;5;239mheld' })
    expect(p.buffers.normal).toMatchObject({ length: 60, ybase: 55, ydisp: 25 })
    expect(p.buffers.normal.text).not.toContain('held')
    expect([t.cols, t.rows, t.buffer.active.viewportY]).toEqual([20, 5, 25])
    expect([events, written]).toEqual([[], []])
    expect(hidden.take()).toBe('\x1b[38;5;239mheld') // all still there, once, in order
  })
})

describe('a lane that is printing', () => {
  const sent: LaneCaptureRequest[] = []
  const register = (t: Terminal) => {
    registerTerminal('t1', t, { isActive: () => true, heldOutput: () => '' })
    ;(window as { operator?: unknown }).operator = { captureLaneOutput: async (r: LaneCaptureRequest) => { sent.push(r); return { dir: '/d', rawOutputGone: false } } }
  }
  afterEach(() => { unregisterTerminal('t1'); sent.length = 0; delete (window as { operator?: unknown }).operator })

  it('CANARY: xterm says how much it has not parsed', async () => {
    const t = make()
    expect(unparsedChars(t), 'Terminal._core._writeBuffer._pendingData is gone: a capture no longer waits, or knows').toBe(0)
    t.write('12345')
    expect(unparsedChars(t)).toBe(5)
    await write(t, '')
    expect(unparsedChars(t)).toBe(0)
  })

  it('is read once xterm has parsed what it already had', async () => {
    const t = make(20, 5, 10_000)
    register(t)
    for (let i = 0; i < 5000; i++) t.write(`row ${i}\r\n`)
    expect(readPane(t, state).buffers.normal.text).not.toContain('row 0') // what a capture gave before
    const r = await captureLane('t1', 'Code')
    expect(sent[0].pane!.buffers.normal.text).toContain('  row 4999\n')
    expect(sent[0].pane!.unparsedChars).toBe(0)
    expect(r).toEqual({ dir: '/d', rawOutputGone: false, unparsed: 0 })
  })

  it('that never lets xterm catch up is read after the limit, and says how much is not in the buffers', async () => {
    const t = make(20, 5, 100)
    register(t)
    let on = true
    const more = () => { if (on) t.write('x'.repeat(50) + '\r\n', more); t.write('y') }
    more()
    const r = await captureLane('t1', 'Code', 60)
    on = false
    expect(sent[0].pane!.unparsedChars).toBeGreaterThan(0)
    expect(r).toMatchObject({ unparsed: sent[0].pane!.unparsedChars })
  })

  it('and is closed during the wait: says so, unless main still had something', async () => {
    const run = async (result: LaneCaptureResult | null) => {
      const t = make()
      register(t)
      ;(window.operator as { captureLaneOutput: unknown }).captureLaneOutput = async () => result
      t.write('x')
      const r = captureLane('t1', 'Code', 50)
      unregisterTerminal('t1'); t.dispose()
      return r
    }
    expect(await run(null)).toBe('closed')
    expect(await run({ dir: '/d', rawOutputGone: false })).toEqual({ dir: '/d', rawOutputGone: false, unparsed: 0 })
    // A lane that had no pane to begin with is another case.
    ;(window.operator as { captureLaneOutput: unknown }).captureLaneOutput = async () => null
    expect(await captureLane('suspended:1', 'Code')).toBeNull()
  })
})
