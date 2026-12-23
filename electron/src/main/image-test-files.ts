// Image files for the tests of image-dimensions.ts and image-preview.ts: headers only, built in
// memory. Kept out of the test files, because a test file imported by another one has its tests
// collected and run a second time.

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const le16 = (n: number) => [n & 255, (n >> 8) & 255]
const str = (s: string) => [...s].map((c) => c.charCodeAt(0))

/** A GIF up to and including its first image descriptor: `screen` is the logical screen size,
 *  `frame` the first frame's left, top, width and height. Optionally a global colour table of
 *  `colours` entries and some extension blocks before the frame. */
export function gifFile({ version = 'GIF89a', screen, frame, colours = 0, extensions = 0 }: {
  version?: 'GIF87a' | 'GIF89a'; screen: [number, number]; frame: [number, number, number, number]; colours?: number; extensions?: number
}): Uint8Array {
  const bits = colours ? Math.log2(colours) - 1 : 0
  const out = [...str(version), ...le16(screen[0]), ...le16(screen[1]), colours ? 0x80 | bits : 0, 0, 0]
  for (let i = 0; i < colours * 3; i++) out.push(i & 255)
  // A comment extension: two data sub-blocks, then the zero length that ends it.
  for (let i = 0; i < extensions; i++) out.push(0x21, 0xfe, 3, 0x2c, 0x2c, 0x2c, 2, 0x21, 0x2c, 0)
  out.push(0x2c, ...le16(frame[0]), ...le16(frame[1]), ...le16(frame[2]), ...le16(frame[3]), 0)
  return Uint8Array.from(out)
}

/** A BMP file header and BITMAPINFOHEADER claiming this size. */
export function bmpHeader(w: number, h: number): Uint8Array {
  const le32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]
  return Uint8Array.from([...str('BM'), ...le32(54), 0, 0, 0, 0, ...le32(54), ...le32(40), ...le32(w), ...le32(h), 1, 0, 24, 0, ...new Array(24).fill(0)])
}

/** A PNG signature and IHDR chunk claiming this size. Enough for the header reader. */
export const pngHeader = (w: number, h: number) =>
  Uint8Array.from([0x89, ...str('PNG\r\n\x1a\n'), ...be32(13), ...str('IHDR'), ...be32(w), ...be32(h), 8, 6, 0, 0, 0, 0, 0, 0, 0])
