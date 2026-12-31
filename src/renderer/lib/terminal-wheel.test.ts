import { describe, it, expect } from 'vitest'
import { createWheelRows, GESTURE_GAP_MS, type WheelInput, type WheelView } from './terminal-wheel'

const view: WheelView = { rowPx: 18, rows: 30, atBottom: false, fast: 5 }
/** A trackpad event: `px` down, with the `wheelDeltaY` Chromium adds. */
const pad = (px: number, extra: Partial<WheelInput> = {}): WheelInput => ({ deltaX: 0, deltaY: px, deltaMode: 0, altKey: false, timeStamp: 0, wheelDeltaY: -3 * px, ...extra })
/** `gap` ms between the events. */
const run = (events: WheelInput[], gap = 16) => {
  const rows = createWheelRows()
  return events.map((e, i) => rows({ ...e, timeStamp: 1000 + i * gap }, view))
}
const sum = (n: number[]) => n.reduce((a, b) => a + b, 0)

describe('createWheelRows', () => {
  it('adds small steps up to whole rows, both ways', () => {
    // 2 px is 2.5, which xterm rounds to 3: six events to a row.
    expect(run(Array(12).fill(pad(-2)))).toEqual([0, 0, 0, 0, 0, -1, 0, 0, 0, 0, 0, -1])
    expect(sum(run(Array(12).fill(pad(2))))).toBe(2)
  })

  it('a 1 px touch is not a row, also right after a scroll the other way', () => {
    expect(run([pad(-1)])).toEqual([0])
    expect(run([pad(40), pad(-1)])).toEqual([2, 0])
  })

  it('a pause starts from zero, and events closer together still add up', () => {
    expect(sum(run(Array(12).fill(pad(-2)), GESTURE_GAP_MS))).toBe(-2)
    expect(sum(run(Array(12).fill(pad(-2)), GESTURE_GAP_MS + 1))).toBe(0)
  })

  it('starts from zero when something else brought the view back to the bottom, and only then', () => {
    const rows = createWheelRows()
    // 28 px is 35: one row and 17 px.
    expect(rows(pad(-28), { ...view, atBottom: true })).toBe(-1)
    expect(rows(pad(-1), { ...view, atBottom: true })).toBe(0)
    // Without that, the same touch completes the row. Being at the bottom before the scroll is not it.
    expect(rows(pad(-10), { ...view, atBottom: true })).toBe(0) // 2 + 13 px
    expect(rows(pad(-2), { ...view, atBottom: true })).toBe(-1)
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

  it('ignores a sideways scroll', () => {
    expect(run([pad(0, { deltaX: 300 }), pad(-40, { deltaX: 300 })])).toEqual([0, 0])
  })
})
