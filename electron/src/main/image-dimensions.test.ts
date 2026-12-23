import { describe, it, expect } from 'vitest'
import { pixelSize } from './image-dimensions'

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const be16 = (n: number) => [(n >> 8) & 255, n & 255]
const le16 = (n: number) => [n & 255, (n >> 8) & 255]
const le24 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255]
const str = (s: string) => [...s].map((c) => c.charCodeAt(0))

/** A PNG signature and IHDR chunk claiming this size. Enough for the header reader. */
export const pngHeader = (w: number, h: number) =>
  Uint8Array.from([0x89, ...str('PNG\r\n\x1a\n'), ...be32(13), ...str('IHDR'), ...be32(w), ...be32(h), 8, 6, 0, 0, 0, 0, 0, 0, 0])

describe('pixelSize: width and height from an image header', () => {
  it('reads a PNG', () => {
    expect(pixelSize(pngHeader(1280, 800))).toEqual({ width: 1280, height: 800 })
    expect(pixelSize(pngHeader(30000, 30000))).toEqual({ width: 30000, height: 30000 })
  })

  it('reads a GIF, both versions', () => {
    expect(pixelSize(Uint8Array.from([...str('GIF89a'), ...le16(640), ...le16(400), 0, 0, 0]))).toEqual({ width: 640, height: 400 })
    expect(pixelSize(Uint8Array.from([...str('GIF87a'), ...le16(2), ...le16(3), 0, 0, 0]))).toEqual({ width: 2, height: 3 })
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
