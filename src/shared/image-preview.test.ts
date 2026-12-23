import { describe, it, expect } from 'vitest'
import {
  IMAGE_PREVIEW_MAX_BYTES, SVG_PREVIEW_MAX_BYTES, imageByteCap, imageMetaText, imageRefusalText, isTooLarge,
  type ImagePreview,
} from './image-preview'

const ok: ImagePreview = { ok: true, name: 'a.png', bytes: 2048, dataUrl: 'data:image/png;base64,AA==', width: 1280, height: 800 }

describe('what the card and the panel say about an image', () => {
  it('an SVG has a lower byte cap than a raster image', () => {
    expect(imageByteCap('svg')).toBe(SVG_PREVIEW_MAX_BYTES)
    expect(imageByteCap('png')).toBe(IMAGE_PREVIEW_MAX_BYTES)
    expect(SVG_PREVIEW_MAX_BYTES).toBeLessThan(IMAGE_PREVIEW_MAX_BYTES)
  })

  // Review #4814 M5.
  it('too many pixels is a size refusal, with a plain message', () => {
    const r: ImagePreview = { ok: false, reason: 'too-many-pixels', name: 'a.png', bytes: 109445, width: 30000, height: 30000 }
    expect(isTooLarge(r)).toBe(true)
    expect(imageRefusalText(r)).toBe('Too large to preview')
    expect(imageMetaText(r, null)).toBe('30000 × 30000 · 106.9 KB')
  })

  it('too many bytes names the cap that applied', () => {
    expect(imageRefusalText({ ok: false, reason: 'too-large', name: 'a.svg', bytes: 3e6, limit: SVG_PREVIEW_MAX_BYTES })).toBe('Too large to preview (limit 2.0 MB)')
    expect(imageRefusalText({ ok: false, reason: 'too-large', name: 'a.png', bytes: 3e7 })).toBe('Too large to preview (limit 20.0 MB)')
    expect(isTooLarge({ ok: false, reason: 'too-large', name: 'a.png' })).toBe(true)
  })

  it('other answers are not size refusals', () => {
    expect(isTooLarge(ok)).toBe(false)
    expect(isTooLarge(null)).toBe(false)
    expect(isTooLarge({ ok: false, reason: 'not-found', name: 'a.png' })).toBe(false)
  })

  it('the pixel size comes from main, else from the loaded image', () => {
    expect(imageMetaText(ok, null)).toBe('1280 × 800 · 2.0 KB')
    expect(imageMetaText(ok, { w: 1, h: 1 })).toBe('1280 × 800 · 2.0 KB')
    const svg: ImagePreview = { ok: true, name: 'a.svg', bytes: 259, dataUrl: 'data:image/svg+xml;base64,AA==' }
    expect(imageMetaText(svg, null)).toBe('259 B')
    expect(imageMetaText(svg, { w: 480, h: 240 })).toBe('480 × 240 · 259 B')
    expect(imageMetaText(null, null)).toBe('')
  })
})
