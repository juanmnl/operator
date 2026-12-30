// The renderer's half of "Capture lane output…", against a real xterm.
import { describe, it, expect } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { readPane } from './lane-capture'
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
