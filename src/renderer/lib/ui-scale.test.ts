// The type scale in styles.css (`--text-*`) is the only set of font sizes the app chrome uses.
// This reads the renderer's source and fails on any other size, so a new half-pixel value cannot
// arrive unnoticed. The terminal sets its font through xterm options and is not chrome.
import { describe, it, expect } from 'vitest'

// The same steps as `--text-2xs` to `--text-2xl` in styles.css. Vitest does not load stylesheets,
// so the two lists are kept equal by hand.
const SCALE = new Set([9, 10, 11, 12, 13, 15, 17])
// A size above the scale that one screen uses on purpose.
const ALLOWED_ABOVE = new Set([14])

const sources = import.meta.glob('../**/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const chrome = Object.entries(sources).filter(([f]) => !/\/terminal\/|__fixtures__|\.test\./.test(f))

describe('type scale', () => {
  it('no component sets a font size off the scale', () => {
    const off: string[] = []
    expect(chrome.length).toBeGreaterThan(40)
    for (const [f, src] of chrome) {
      for (const m of src.matchAll(/fontSize: ?([0-9]+(?:\.[0-9]+)?)(?![0-9.])/g)) {
        const v = Number(m[1])
        if (!SCALE.has(v) && !ALLOWED_ABOVE.has(v)) off.push(`${f}: ${v}`)
      }
    }
    expect(off).toEqual([])
  })
})
