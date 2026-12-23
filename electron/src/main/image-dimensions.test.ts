import { describe, it, expect } from 'vitest'
import { pixelSize, JPEG_MAX_FILL_BYTES, HEADER_MAX_BLOCKS } from './image-dimensions'
import { pngHeader, gifFile, bmpHeader } from './image-test-files'

const be16 = (n: number) => [(n >> 8) & 255, n & 255]
const le16 = (n: number) => [n & 255, (n >> 8) & 255]
const le24 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255]
const str = (s: string) => [...s].map((c) => c.charCodeAt(0))

describe('pixelSize: width and height from an image header', () => {
  it('reads a PNG', () => {
    expect(pixelSize(pngHeader(1280, 800))).toEqual({ width: 1280, height: 800 })
    expect(pixelSize(pngHeader(30000, 30000))).toEqual({ width: 30000, height: 30000 })
  })

  it('reads a GIF, both versions', () => {
    expect(pixelSize(gifFile({ screen: [640, 400], frame: [0, 0, 640, 400] }))).toEqual({ width: 640, height: 400 })
    expect(pixelSize(gifFile({ version: 'GIF87a', screen: [2, 3], frame: [0, 0, 2, 3] }))).toEqual({ width: 2, height: 3 })
  })

  // Review #4826 M2: a decoder enlarges the image to hold the first frame.
  it('gives a GIF the larger of its screen and its first frame\'s right and bottom edges', () => {
    expect(pixelSize(gifFile({ screen: [1, 1], frame: [0, 0, 60000, 60000] }))).toEqual({ width: 60000, height: 60000 })
    expect(pixelSize(gifFile({ screen: [100, 100], frame: [90, 40, 30, 20] }))).toEqual({ width: 120, height: 100 })
    expect(pixelSize(gifFile({ screen: [100, 100], frame: [10, 95, 20, 30] }))).toEqual({ width: 100, height: 125 })
    expect(pixelSize(gifFile({ screen: [0, 0], frame: [0, 0, 8, 9] }))).toEqual({ width: 8, height: 9 })
  })

  it('finds a GIF\'s first frame after a colour table and extension blocks', () => {
    const file = gifFile({ screen: [1, 1], frame: [5, 6, 30000, 20000], colours: 256, extensions: 3 })
    expect(pixelSize(file)).toEqual({ width: 30005, height: 20006 })
  })

  it('gives no size to a GIF with no first frame to read', () => {
    // The header alone, a trailer where the frame would be, a cut descriptor, a block that is
    // neither an extension nor a frame.
    expect(pixelSize(Uint8Array.from([...str('GIF89a'), ...le16(640), ...le16(400), 0, 0, 0]))).toBeNull()
    expect(pixelSize(Uint8Array.from([...str('GIF89a'), ...le16(640), ...le16(400), 0, 0, 0, 0x3b]))).toBeNull()
    expect(pixelSize(gifFile({ screen: [4, 4], frame: [0, 0, 4, 4] }).slice(0, 13 + 6))).toBeNull()
    expect(pixelSize(Uint8Array.from([...str('GIF89a'), ...le16(640), ...le16(400), 0, 0, 0, 0x99, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0]))).toBeNull()
  })

  it('gives no size to a JPEG with a stray byte between segments, which a decoder skips', () => {
    const app0 = [0xff, 0xe0, ...be16(16), ...str('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]
    const sof0 = [0xff, 0xc0, ...be16(11), 8, ...be16(65500), ...be16(65500), 1, 1, 0x11, 0]
    expect(pixelSize(Uint8Array.from([0xff, 0xd8, ...app0, ...sof0]))).toEqual({ width: 65500, height: 65500 })
    expect(pixelSize(Uint8Array.from([0xff, 0xd8, ...app0, 0x00, ...sof0]))).toBeNull()
  })

  // Review #4833 L1. A decoder skips FF 00 and the two bytes after it, and finds the real frame
  // header (640 x 480). Read as a segment of length 15, FF 00 carried this reader over that
  // header and onto a second one (10 x 10).
  it('gives no size to a JPEG that uses FF 00 to step over its real frame header', () => {
    const real = [0xff, 0xc0, ...be16(11), 8, ...be16(480), ...be16(640), 1, 1, 0x11, 0]
    const fake = [0xff, 0xc0, ...be16(11), 8, ...be16(10), ...be16(10), 1, 1, 0x11, 0]
    expect(real.length).toBe(13)
    const crafted = Uint8Array.from([0xff, 0xd8, 0xff, 0x00, ...be16(2 + real.length), ...real, ...fake])
    expect(pixelSize(crafted)).toBeNull()
    // The same bytes without the FF 00 step: the first frame header is the one read.
    expect(pixelSize(Uint8Array.from([0xff, 0xd8, ...real, ...fake]))).toEqual({ width: 640, height: 480 })
  })

  it('gives no size to a format it does not read', () => {
    expect(pixelSize(bmpHeader(30000, 30000))).toBeNull()
  })

  it('reads a JPEG whose frame header comes after other segments and fill bytes', () => {
    const app0 = [0xff, 0xe0, ...be16(16), ...str('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]
    const exif = [0xff, 0xe1, ...be16(2 + 300), ...new Array(300).fill(0xff)]
    const dqt = [0xff, 0xdb, ...be16(2 + 65), ...new Array(65).fill(1)]
    const sof2 = [0xff, 0xff, 0xff, 0xc2, ...be16(17), 8, ...be16(3000), ...be16(4000), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]
    expect(pixelSize(Uint8Array.from([0xff, 0xd8, ...app0, ...exif, ...dqt, ...sof2]))).toEqual({ width: 4000, height: 3000 })
  })

  it('does not take a JPEG Huffman table (C4) for a frame header', () => {
    const dht = [0xff, 0xc4, ...be16(2 + 20), ...new Array(20).fill(9)]
    const sof0 = [0xff, 0xc0, ...be16(11), 8, ...be16(10), ...be16(20), 1, 1, 0x11, 0]
    expect(pixelSize(Uint8Array.from([0xff, 0xd8, ...dht, ...sof0]))).toEqual({ width: 20, height: 10 })
  })

  it('reads the three WebP forms', () => {
    const riff = (chunk: number[]) => Uint8Array.from([...str('RIFF'), 0, 0, 0, 0, ...str('WEBP'), ...chunk, 0, 0, 0, 0, 0, 0, 0, 0])
    expect(pixelSize(riff([...str('VP8X'), 10, 0, 0, 0, 0, 0, 0, 0, ...le24(1919), ...le24(1079)]))).toEqual({ width: 1920, height: 1080 })
    expect(pixelSize(riff([...str('VP8 '), 0, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(550), ...le16(368)]))).toEqual({ width: 550, height: 368 })
    // Lossless: 14 bits of width - 1, then 14 bits of height - 1, after the 0x2f signature.
    const bits = (400 - 1) | ((301 - 1) << 14)
    expect(pixelSize(riff([...str('VP8L'), 0, 0, 0, 0, 0x2f, bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, (bits >>> 24) & 255])))
      .toEqual({ width: 400, height: 301 })
  })

  it('is null for text, an empty file, a cut header and a zero size', () => {
    expect(pixelSize(Uint8Array.from(str('not an image at all, just text')))).toBeNull()
    expect(pixelSize(new Uint8Array(0))).toBeNull()
    expect(pixelSize(pngHeader(10, 10).slice(0, 20))).toBeNull()
    expect(pixelSize(pngHeader(0, 10))).toBeNull()
    expect(pixelSize(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBeNull()
  })
})

// Review #4826 L5: a 20 MB file of 0xff bytes held main's thread for 1.7 s in the JPEG scan.
describe('pixelSize: the scan up to the frame header is bounded', () => {
  const sof0 = [0xff, 0xc0, ...be16(11), 8, ...be16(10), ...be16(20), 1, 1, 0x11, 0]
  const fill = (n: number) => new Array(n).fill(0xff)

  it('reads a JPEG with a few fill bytes before a marker, and gives up past the limit', () => {
    // The marker's own 0xff is not a fill byte.
    expect(pixelSize(Uint8Array.from([0xff, 0xd8, ...fill(JPEG_MAX_FILL_BYTES), ...sof0]))).toEqual({ width: 20, height: 10 })
    expect(pixelSize(Uint8Array.from([0xff, 0xd8, ...fill(JPEG_MAX_FILL_BYTES + 1), ...sof0]))).toBeNull()
  })

  it('counts fill bytes before each marker, not across the file', () => {
    const com = [0xff, 0xfe, ...be16(2)]
    const bytes = [0xff, 0xd8]
    for (let i = 0; i < 10; i++) bytes.push(...fill(JPEG_MAX_FILL_BYTES), ...com)
    expect(pixelSize(Uint8Array.from([...bytes, ...sof0]))).toEqual({ width: 20, height: 10 })
  })

  it('gives up on a JPEG with more segments before its frame header than the limit', () => {
    const many = (n: number) => { const out = [0xff, 0xd8]; for (let i = 0; i < n; i++) out.push(0xff, 0xfe, 0, 2); return out }
    expect(pixelSize(Uint8Array.from([...many(HEADER_MAX_BLOCKS), ...sof0]))).toEqual({ width: 20, height: 10 })
    expect(pixelSize(Uint8Array.from([...many(HEADER_MAX_BLOCKS + 1), ...sof0]))).toBeNull()
  })

  // The GIF scan has two limits on one count: one where it meets a block (an extension, or the
  // frame itself) and one where it steps over an extension's data sub-blocks. Each of the two
  // tests below is decided by one of them alone: with that limit removed and the other left in,
  // the file is read and the test fails. No clock is involved.
  const gifHead = [...str('GIF89a'), ...le16(4), ...le16(4), 0, 0, 0]
  const gifFrame = [0x2c, ...le16(0), ...le16(0), ...le16(4), ...le16(4), 0]

  it('gives up on a GIF with 4097 empty extensions before its first frame', () => {
    // An empty extension is one block: 21, a label, and the zero length that ends it.
    const withEmpty = (n: number) => {
      const out = [...gifHead]
      for (let i = 0; i < n; i++) out.push(0x21, 0xfe, 0x00)
      return Uint8Array.from([...out, ...gifFrame])
    }
    expect(HEADER_MAX_BLOCKS).toBe(4096)
    // The frame is a block too, so 4095 extensions and the frame are exactly the limit.
    expect(pixelSize(withEmpty(4095))).toEqual({ width: 4, height: 4 })
    expect(pixelSize(withEmpty(4096))).toBeNull()
    expect(pixelSize(withEmpty(4097))).toBeNull()
  })

  it('gives up on a GIF whose one extension holds 4097 one-byte sub-blocks', () => {
    // A sub-block here is a length of 1 and one data byte. The extension is one block, each
    // sub-block is one more, and the frame after them is another.
    const withSubBlocks = (n: number) => {
      const out = [...gifHead, 0x21, 0xfe]
      for (let i = 0; i < n; i++) out.push(0x01, 0x7f)
      return Uint8Array.from([...out, 0x00, ...gifFrame])
    }
    // 1 + 4094 + the frame are exactly the limit.
    expect(pixelSize(withSubBlocks(4094))).toEqual({ width: 4, height: 4 })
    // 1 + 4096: the last sub-block is over it, before the frame is reached.
    expect(pixelSize(withSubBlocks(4096))).toBeNull()
    expect(pixelSize(withSubBlocks(4097))).toBeNull()
  })

  it('gives up on a GIF with more blocks before its first frame than the limit', () => {
    // Each extension in the fixture is three blocks: itself and its two data sub-blocks.
    const few = gifFile({ screen: [4, 4], frame: [0, 0, 4, 4], extensions: 100 })
    expect(pixelSize(few)).toEqual({ width: 4, height: 4 })
    expect(pixelSize(gifFile({ screen: [4, 4], frame: [0, 0, 4, 4], extensions: HEADER_MAX_BLOCKS }))).toBeNull()
  })

  // No time limit is asserted: one of 20 ms failed on a busy machine. The two limits above are
  // what bound the work, and these inputs are the ones that used to be read to the end (the
  // first took 91 ms idle and 1.7 s in the review).
  it('gives up on 20 MB of 0xff, and on 20 MB of empty blocks', () => {
    const N = 20 * 1024 * 1024
    const ff = Buffer.alloc(N, 0xff)
    ff[1] = 0xd8
    const gif = Buffer.alloc(N, 0)
    gif.write('GIF89a')
    for (let i = 13; i + 2 < N; i += 3) { gif[i] = 0x21; gif[i + 1] = 0xfe }
    expect(pixelSize(ff)).toBeNull()
    expect(pixelSize(gif)).toBeNull()
  })
})
