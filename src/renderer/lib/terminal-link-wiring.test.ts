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
    expect(source('DashboardView.tsx')).toMatch(/<ImagePanel [^>]*?path=\{panelImage\.path\} seq=\{panelImage\.seq\}/)
  })

  it('ImagePanel reads the file when the path or the sequence number changes', () => {
    const src = source('ImagePanel.tsx')
    const effect = src.slice(src.indexOf('useEffect(() => {'))
    expect(effect.slice(0, effect.indexOf('\n  }, [') + 40)).toMatch(/\}, \[path, seq\]\)/)
  })
})

describe('M5: the card and the panel show main\'s refusal for size, and draw nothing for it', () => {
  // The panel draws its picture through ZoomableImage (zoom and pan); the card through an <img>.
  for (const name of ['TerminalLinkCard.tsx', 'ImagePanel.tsx']) {
    it(`${name} takes the message from imageRefusalText and treats both size refusals alike`, () => {
      const src = source(name)
      expect(src).toMatch(/isTooLarge\(preview\)/)
      expect(src).toMatch(/imageRefusalText\(preview\)/)
      expect(src).not.toMatch(/reason === 'too-large'/)
      // The picture is drawn only from an accepted preview.
      expect(src).toMatch(/\{preview\?\.ok && [^<]*\(\s*<(?:img|ZoomableImage)/)
    })
  }
})

describe('L3: a localhost link is a visit, not a new pin', () => {
  it('DashboardView starts a visit and writes nothing to the stored pin or path', () => {
    const src = source('DashboardView.tsx')
    // The fourth argument marks a visit started from the Artifacts list (its Back returns there).
    expect(src).toMatch(/setPreviewVisits\(\(prev\) => startedVisit\(prev, sid, r\.url, list && !inMain\)\)/)
    expect(src).not.toMatch(/localStorage\.setItem\(`operator\.preview\.(port|path)\./)
    expect(src).toMatch(/visit=\{previewVisits\[session\.id\] \?\? null\}/)
    expect(src).toMatch(/onVisitEnd=\{endPreviewVisit\}/)
  })

  it('AppPreviewPanel shows the visit over the stored target and offers the way back', () => {
    const src = source('AppPreviewPanel.tsx')
    expect(src).toMatch(/const target = useMemo\(\(\) => shownTarget\(storedTarget, liveVisit\)/)
    expect(src).toMatch(/data-preview-visit-back onClick=\{leaveVisit\}/)
    // The path field is not the lane's during a visit, and nothing typed there is stored.
    expect(src).toMatch(/readOnly=\{!!liveVisit\}/)
    expect(src).toMatch(/if \(visitingRef\.current\) return/)
  })
})

// The Electron source and a visit (Review #4814 L2, #4826 L2) are tested with the real panel in
// components/session/preview-visit.test.ts.

describe('L5: a file that exists is not "File not found", and a file that is no picture says so', () => {
  for (const name of ['TerminalLinkCard.tsx', 'ImagePanel.tsx']) {
    it(`${name} has no message of its own for a refusal`, () => {
      const src = source(name)
      expect(src).not.toContain('File not found')
      expect(src).toMatch(/imageRefusalText\(preview/)
    })

    it(`${name} replaces a picture that fails to load with a line of text`, () => {
      const src = source(name)
      expect(src).toMatch(/<(?:img|ZoomableImage)\s[^<]*?onError=\{\(\) => setBroken\(true\)\}/)
      expect(src).toMatch(/\{preview\?\.ok && !broken && \(\s*<(?:img|ZoomableImage)/)
      expect(src).toContain('IMAGE_UNDECODABLE_TEXT}')
    })
  }
})

describe('M1: the Preview shows the scheme of an https address', () => {
  it('prints the address through addressText, which keeps https://', () => {
    const src = source('AppPreviewPanel.tsx')
    expect(src).toMatch(/const host = display \? addressText\(display\) : null/)
  })
})
