import { describe, it, expect } from 'vitest'

// The side-panel toggle in DashboardView (Review of scale-back batch 1, 2026-12-07). DashboardView
// has no unit tests of its own, so the wiring is pinned against its source, as
// lifecycle-wiring.test.ts does; the rules themselves are tested in session-layout.test.ts.

const SOURCES = import.meta.glob('../views/DashboardView.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const raw = Object.values(SOURCES)[0]

/** Comments stripped, so the checks read code and not the prose about it. */
const src = raw
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(Math.max(0, m.length - p1.length)))

/** The text of `const <name> = …` up to the next top-level `const` of the component. */
function bodyOf(name: string): string {
  const at = src.search(new RegExp(`const ${name}(: [^=]+)? = `))
  expect(at, `${name} is declared`).toBeGreaterThan(-1)
  const next = src.indexOf('\n  const ', at + 1)
  return src.slice(at, next === -1 ? undefined : next)
}

// M1 (2026-12-07) disabled the toggle when the panel had nothing to open. Since the Artifacts tab
// (2026-12-30) the panel always has a tab to open on, and the rule was removed (Review #6449).
describe('the toggle is never disabled', () => {
  it('togglePanel opens through panelOpenPatch, with no blocked state left', () => {
    expect(bodyOf('togglePanel')).toMatch(/else setPanelOpen\(true, panelOpenPatch\(shown, designViewRef\.current, image, workTabRef\.current\)\)/)
    expect(src).not.toMatch(/panelToggleBlocked|panelToggleOff|panelToggleDisabled/)
  })
})

describe('M2: setPanelOpen, togglePanel and patchLayout read the layout on screen', () => {
  for (const name of ['setPanelOpen', 'togglePanel', 'patchLayout']) {
    it(`${name} reads the stored map through shownLayout`, () => {
      const body = bodyOf(name)
      expect(body).toMatch(/shownLayout\((sessionLayoutsRef\.current|prev)\[sid\], designViewRef\.current, workTabRef\.current\)/)
      expect(body).not.toMatch(/(sessionLayoutsRef\.current|prev)\[sid\]\??\.panelOpen/)
    })
  }
})

describe('Review #4814 L4: the toggle counts the Image tab', () => {
  it('togglePanel reads whether the session has an image, and opens on a tab that is free', () => {
    const body = bodyOf('togglePanel')
    expect(body).toMatch(/const image = !!panelImagesRef\.current\[sid\]/)
    expect(body).toMatch(/setPanelOpen\(true, panelOpenPatch\(shown, designViewRef\.current, image, workTabRef\.current\)\)/)
  })
})
