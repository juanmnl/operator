// The pixel size of a raster image, read from its header. For the terminal's link previews
// (image-preview.ts), which refuse an image whose decoded size would be too large before the
// renderer is handed its bytes: a 30000 x 30000 PNG is about 100 KB on disk and about 3.6 GB once
// decoded (Review #4814 M5).
//
// Pure, over bytes. `null` means the bytes are not a header this file knows: not a PNG, GIF, JPEG
// or WebP, or cut short. SVG has no pixel size and is not handled here.

export interface PixelSize { width: number; height: number }

const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1]
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8)
const u24le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)
const u32be = (b: Uint8Array, i: number) => b[i] * 0x1000000 + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3])
const ascii = (b: Uint8Array, i: number, s: string) => {
  for (let k = 0; k < s.length; k++) if (b[i + k] !== s.charCodeAt(k)) return false
  return true
}

function png(b: Uint8Array): PixelSize | null {
  // Signature (8), then the IHDR chunk: length (4), "IHDR" (4), width (4), height (4).
  if (b.length < 24 || b[0] !== 0x89 || !ascii(b, 1, 'PNG\r\n\x1a\n') || !ascii(b, 12, 'IHDR')) return null
  return { width: u32be(b, 16), height: u32be(b, 20) }
}

function gif(b: Uint8Array): PixelSize | null {
  if (b.length < 10 || !(ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a'))) return null
  return { width: u16le(b, 6), height: u16le(b, 8) }
}

function jpeg(b: Uint8Array): PixelSize | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  let i = 2
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return null
    const marker = b[i + 1]
    // Fill bytes before a marker.
    if (marker === 0xff) { i++; continue }
    // Markers with no length: restarts, start and end of image, TEM.
    if ((marker >= 0xd0 && marker <= 0xd9) || marker === 0x01) { i += 2; continue }
    const len = u16be(b, i + 2)
    if (len < 2) return null
    // A start-of-frame segment: precision (1), height (2), width (2). C4, C8 and CC share the
    // range and are not frames.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 8 >= b.length) return null
      return { width: u16be(b, i + 7), height: u16be(b, i + 5) }
    }
    // Start of scan: the frame header would have come first.
    if (marker === 0xda) return null
    i += 2 + len
  }
  return null
}

function webp(b: Uint8Array): PixelSize | null {
  if (b.length < 30 || !ascii(b, 0, 'RIFF') || !ascii(b, 8, 'WEBP')) return null
  if (ascii(b, 12, 'VP8X')) return { width: 1 + u24le(b, 24), height: 1 + u24le(b, 27) }
  if (ascii(b, 12, 'VP8L')) {
    if (b[20] !== 0x2f) return null
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] * 0x1000000)
    return { width: 1 + (bits & 0x3fff), height: 1 + (Math.floor(bits / 0x4000) & 0x3fff) }
  }
  if (ascii(b, 12, 'VP8 ')) {
    // Frame tag (3), start code 9d 01 2a (3), then width and height, 14 bits each.
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null
    return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff }
  }
  return null
}

/** The pixel size in a PNG, GIF, JPEG or WebP header, or null when the bytes are none of those. */
export function pixelSize(bytes: Uint8Array): PixelSize | null {
  const size = png(bytes) ?? gif(bytes) ?? jpeg(bytes) ?? webp(bytes)
  return size && size.width > 0 && size.height > 0 ? size : null
}
