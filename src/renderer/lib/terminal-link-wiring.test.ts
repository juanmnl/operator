import { describe, it, expect } from 'vitest'

// The terminal link previews in the components that have no unit tests of their own
// (DashboardView, ImagePanel, TerminalLinkCard, AppPreviewPanel). The rules are tested where they
// live (panel-image, session-layout, preview-port, image-preview); this pins that the components
// use them, against their source, as panel-toggle-wiring.test.ts does.

const SOURCES = import.meta.glob([
  '../views/DashboardView.tsx',
  '../components/session/ImagePanel.tsx',
  '../components/session/AppPreviewPanel.tsx',
  '../components/terminal/TerminalLinkCard.tsx',
], { query: '?raw', import: 'default', eager: true }) as Record<string, string>

/** A file's source with comments blanked, so the checks read code and not the prose about it. */
function source(name: string): string {
  const key = Object.keys(SOURCES).find((k) => k.endsWith(`/${name}`))
  expect(key, `${name} is loaded`).toBeDefined()
  return SOURCES[key!]
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(Math.max(0, m.length - p1.length)))
}

describe('M4: an image link clicked again is read again', () => {
  it('DashboardView records every image click through openPanelImage', () => {
    const src = source('DashboardView.tsx')
    expect(src).toMatch(/setPanelImages\(\(prev\) => openPanelImage\(prev, sid, r\.path\)\)/)
    expect(src).not.toMatch(/prev\[sid\] === r\.path \? prev/)
  })

  it('DashboardView hands the sequence number to ImagePanel', () => {
    expect(source('DashboardView.tsx')).toMatch(/<ImagePanel path=\{panelImage\.path\} seq=\{panelImage\.seq\}/)
  })

  it('ImagePanel reads the file when the path or the sequence number changes', () => {
    const src = source('ImagePanel.tsx')
    const effect = src.slice(src.indexOf('useEffect(() => {'))
    expect(effect.slice(0, effect.indexOf('\n  }, [') + 40)).toMatch(/\}, \[path, seq\]\)/)
  })
})

describe('M5: the card and the panel show main\'s refusal for size, and draw nothing for it', () => {
  for (const name of ['TerminalLinkCard.tsx', 'ImagePanel.tsx']) {
    it(`${name} takes the message from imageRefusalText and treats both size refusals alike`, () => {
      const src = source(name)
      expect(src).toMatch(/isTooLarge\(preview\)/)
      expect(src).toMatch(/imageRefusalText\(preview\)/)
      expect(src).not.toMatch(/reason === 'too-large'/)
      // The picture is drawn only from an accepted preview.
      expect(src).toMatch(/\{preview\?\.ok && [^<]*\(\s*<img/)
    })
  }
})
