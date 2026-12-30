import { describe, it, expect } from 'vitest'
import { createWheelRows, type WheelInput, type WheelView } from './terminal-wheel'

const view: WheelView = { rowPx: 18, rows: 30, atBottom: false, fast: 5 }
/** A trackpad event: `px` down, with the `wheelDeltaY` Chromium adds. */
const pad = (px: number, extra: Partial<WheelInput> = {}): WheelInput => ({ deltaX: 0, deltaY: px, deltaMode: 0, altKey: false, wheelDeltaY: -3 * px, ...extra })
const run = (events: WheelInput[], v: Partial<WheelView> = {}) => {
  const rows = createWheelRows()
  return events.map((e) => rows(e, { ...view, ...v }))
}
const sum = (n: number[]) => n.reduce((a, b) => a + b, 0)

describe('createWheelRows', () => {
  it('adds small steps up to whole rows, both ways', () => {
    // 2 px is 2.5, which xterm rounds to 3: six events to a row.
    expect(run(Array(12).fill(pad(-2)))).toEqual([0, 0, 0, 0, 0, -1, 0, 0, 0, 0, 0, -1])
    expect(sum(run(Array(12).fill(pad(2))))).toBe(2)
  })

  it('leaves the bottom on the first upward event, and only from the bottom', () => {
    expect(run([pad(-1)], { atBottom: true })).toEqual([-1])
    expect(run([pad(-1)])).toEqual([0])
    expect(run([pad(1)], { atBottom: true })).toEqual([0])
  })

  it('a change of direction starts from zero', () => {
    expect(run([pad(-12), pad(1), pad(-12)])).toEqual([0, 0, 0])
  })

  it('keeps what is left of a row after a large step', () => {
    // 40 px is 50: two rows and 14 px; 4 px more is the next row.
    expect(run([pad(-40), pad(-3)])).toEqual([-2, -1])
  })

  it('a mouse wheel notch scrolls as far as xterm did: 50 px', () => {
    expect(run([pad(-4, { wheelDeltaY: 120 })])).toEqual([-2])
    // Without the old field, 1.25 px per px.
    expect(run([pad(-40, { wheelDeltaY: undefined })])).toEqual([-2])
  })

  it('Option multiplies by the fast factor', () => {
    expect(run([pad(-40, { altKey: true })])).toEqual([-13]) // 250 px
  })

  it('line deltas are rows and page deltas are screens less one row', () => {
    expect(run([pad(3, { deltaMode: 1 }), pad(-1, { deltaMode: 2 })])).toEqual([3, -29])
  })

  it('ignores a sideways scroll, also at the bottom', () => {
    expect(run([pad(0, { deltaX: 30 }), pad(-2, { deltaX: 30 })], { atBottom: true })).toEqual([0, 0])
  })
})
