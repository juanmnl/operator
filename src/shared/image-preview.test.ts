import { describe, it, expect } from 'vitest'
import {
  IMAGE_PREVIEW_MAX_BYTES, IMAGE_UNDECODABLE_TEXT, SVG_PREVIEW_MAX_BYTES, imageByteCap, imageMetaText, imageRefusalText, isTooLarge,
  type ImageRefusal,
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

  // Review #4814 L5: every refusal read "File not found", including for files that exist.
  it('each refusal has its own line, and only a missing file is not found', () => {
    const text = (reason: ImageRefusal) => imageRefusalText({ ok: false, reason, name: 'a.png' })
    expect(text('not-found')).toBe('File not found')
    expect(text('not-image')).toBe('Not an image file')
    expect(text('no-permission')).toBe('No permission to read this file')
    expect(text('unreadable')).toBe('This file could not be read')
    const all: ImageRefusal[] = ['not-found', 'not-image', 'no-permission', 'unreadable', 'too-large', 'too-many-pixels']
    expect(all.filter((r) => text(r) === 'File not found')).toEqual(['not-found'])
    expect(IMAGE_UNDECODABLE_TEXT).toBe('Not a readable image')
  })

  it('the pixel size comes from main, else from the loaded image', () => {
    expect(imageMetaText(ok, null)).toBe('1280 × 800 · 2.0 KB')
    expect(imageMetaText(ok, { w: 1, h: 1 })).toBe('1280 × 800 · 2.0 KB')
    const svg: ImagePreview = { ok: true, name: 'a.svg', bytes: 259, dataUrl: 'data:image/svg+xml;base64,AA==' }
    expect(imageMetaText(svg, null)).toBe('259 B')
    expect(imageMetaText(svg, { w: 480, h: 240 })).toBe('480 × 240 · 259 B')
    expect(imageMetaText(null, null)).toBe('')
  })

  it('a file whose pixel size could not be read is "Not a readable image"', () => {
    expect(imageRefusalText({ ok: false, reason: 'not-readable', name: 'a.png', bytes: 23 })).toBe('Not a readable image')
    expect(isTooLarge({ ok: false, reason: 'not-readable', name: 'a.png' })).toBe(false)
  })
})
