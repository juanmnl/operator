// The pixel size of a raster image, read from its header. For the terminal's link previews
// (image-preview.ts), which refuse an image whose decoded size would be too large before the
// renderer is handed its bytes: a 30000 x 30000 PNG is about 100 KB on disk and about 3.6 GB once
// decoded (Review #4814 M5).
//
// Pure, over bytes. `null` means the size could not be read: the bytes are not a PNG, GIF, JPEG
// or WebP, or the header is cut short or not laid out the way this file expects. SVG has no pixel
// size and is not handled here.
//
// THE SIZE READ HERE MUST NOT BE SMALLER THAN THE SIZE A DECODER ALLOCATES (Review #4826 M2). The
// caller refuses a raster file with no size, because the renderer picks its decoder from the
// content, whatever the file is called: a BMP or AVIF named `.png` is decoded, and so is a JPEG
// this reader gave up on. So this reader is strict where a decoder is lenient (a stray byte
// between JPEG segments is skipped by libjpeg and is `null` here), and for GIF it reads what the
// decoder uses, which is not only the header (see `gif`).

//
// THE SCANS ARE BOUNDED (Review #4826 L5). A JPEG and a GIF are read block by block up to the
// frame header, on main's thread, over a file of up to 20 MB. A file of 0xff bytes was read as
// 20 million fill bytes and held the thread for 1.7 s. A real file has a handful of blocks before
// its frame header, so past the two limits below the answer is `null`, and the caller refuses
// the file.

export interface PixelSize { width: number; height: number }

/** The most 0xff fill bytes read before one JPEG marker. The format allows any number; encoders
 *  write none, or a few for alignment. */
export const JPEG_MAX_FILL_BYTES = 16
/** The most blocks read before the frame header: JPEG segments, or GIF extension blocks and
 *  their data sub-blocks. A JPEG with a full set of ICC and metadata segments has a few hundred. */
export const HEADER_MAX_BLOCKS = 4096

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

// A GIF states a "logical screen" size in its header, and each frame states its own position and
// size. A decoder makes the image large enough to hold the first frame: a file with a 1 x 1
// screen and a 60000 x 60000 first frame decodes at 60000 x 60000. So the size is the larger of
// the screen and the first frame's right and bottom edges, and a file with no first frame to
// read has no size.
function gif(b: Uint8Array): PixelSize | null {
  if (b.length < 13 || !(ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a'))) return null
  const screenW = u16le(b, 6)
  const screenH = u16le(b, 8)
  // Header (6), logical screen descriptor (7), then the global colour table when its flag is set:
  // 3 bytes for each of 2^(n+1) colours.
  let i = 13
  if (b[10] & 0x80) i += 3 << ((b[10] & 7) + 1)
  // Blocks, up to the first image descriptor. Every step moves forward.
  let blocks = 0
  while (i < b.length) {
    if (++blocks > HEADER_MAX_BLOCKS) return null
    if (b[i] === 0x2c) {
      // Image descriptor: left (2), top (2), width (2), height (2).
      if (i + 9 > b.length) return null
      return {
        width: Math.max(screenW, u16le(b, i + 1) + u16le(b, i + 5)),
        height: Math.max(screenH, u16le(b, i + 3) + u16le(b, i + 7)),
      }
    }
    // Anything else before the first frame must be an extension: 0x21, a label, then data
    // sub-blocks (a length byte and that many bytes) ending with a zero length. The trailer
    // (0x3b) here means the file has no frame.
    if (b[i] !== 0x21) return null
    i += 2
    while (i < b.length && b[i] !== 0) {
      if (++blocks > HEADER_MAX_BLOCKS) return null
      i += 1 + b[i]
    }
    i += 1
  }
  return null
}

function jpeg(b: Uint8Array): PixelSize | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  let i = 2
  let fill = 0
  for (let blocks = 0; i + 3 < b.length; blocks++) {
    if (blocks > HEADER_MAX_BLOCKS) return null
    if (b[i] !== 0xff) return null
    const marker = b[i + 1]
    // Fill bytes before a marker.
    if (marker === 0xff) {
      if (++fill > JPEG_MAX_FILL_BYTES) return null
      i++; blocks--
      continue
    }
    fill = 0
    // FF 00 IS NOT A MARKER (Review #4833 L1). A decoder skips it and looks for the next marker.
    // Read here as a segment with a length, it let a file choose where this reader went next:
    // past the real frame header and onto a false, smaller one. So it has no size.
    if (marker === 0x00) return null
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

/** The pixel size a decoder would give a PNG, GIF, JPEG or WebP, or null when it cannot be read. */
export function pixelSize(bytes: Uint8Array): PixelSize | null {
  const size = png(bytes) ?? gif(bytes) ?? jpeg(bytes) ?? webp(bytes)
  return size && size.width > 0 && size.height > 0 ? size : null
}
