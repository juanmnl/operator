// Reads a transcript in bounded pieces that end at a line end. Used by the tailer (`transcript.ts`)
// and by the usage scan (`usage.ts`). Neither may read a whole file into one string: a string cannot
// be longer than 536,870,888 characters, and transcripts pass 1 GB.
import type { FileHandle } from 'node:fs/promises'

/** How much of a transcript one read takes in a piece. Doubled for a line longer than this, up to
 *  `LINE_MAX_BYTES`. */
export const READ_CHUNK_BYTES = 8 * 1024 * 1024
/** A line longer than this is skipped. Under the longest string V8 can hold (536,870,888
 *  characters), so a line that is read can always be decoded. */
export const LINE_MAX_BYTES = 256 * 1024 * 1024

export interface LineChunk {
  /** Holds whole lines up to and including `lastNl`. REUSED for the next chunk: decode what you need
   *  before asking for it. A newline byte never occurs inside a multi-byte character, so each line
   *  can be decoded on its own. */
  buf: Buffer
  /** Index in `buf` of the last newline, or -1 when this chunk only steps over a skipped line. */
  lastNl: number
  /** File offset of `buf[0]`, and of the first byte after this chunk. */
  at: number
  end: number
}

/** The offset of the first newline at or after `from`, or -1 when the file has none before `size`. */
async function nextLineEnd(fh: FileHandle, from: number, size: number): Promise<number> {
  const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, Math.max(1, size - from)))
  for (let pos = from; pos < size;) {
    const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, size - pos), pos)
    if (bytesRead === 0) return -1
    const nl = buf.subarray(0, bytesRead).indexOf(0x0a)
    if (nl >= 0) return pos + nl
    pos += bytesRead
  }
  return -1
}

/** The whole lines between `from` and `size`, a chunk at a time, stopping after the chunk that uses
 *  up `budget`. A last line with no newline is never returned: it begins at the `end` of the last
 *  chunk (or at `from`), and the caller knows whether it may still be being written. */
export async function* lineChunks(fh: FileHandle, from: number, size: number, budget = Infinity): AsyncGenerator<LineChunk, void, undefined> {
  let offset = from
  let chunk = READ_CHUNK_BYTES
  let buf = Buffer.alloc(0)
  while (offset < size && budget > 0) {
    const want = Math.min(size - offset, chunk)
    if (buf.length < want) buf = Buffer.allocUnsafe(want)
    const { bytesRead } = await fh.read(buf, 0, want, offset)
    if (bytesRead === 0) return
    let end: number
    const lastNl = buf.subarray(0, bytesRead).lastIndexOf(0x0a)
    if (lastNl < 0) {
      // No line ends in this chunk. At the end of the file that is a line still being written.
      if (offset + bytesRead >= size) return
      // Otherwise the line is longer than the chunk: read more of it, up to `LINE_MAX_BYTES`.
      if (chunk < LINE_MAX_BYTES) { chunk = Math.min(chunk * 2, LINE_MAX_BYTES); continue }
      // Longer still: no record that size is one this app reads. Skip to the next line end.
      const nl = await nextLineEnd(fh, offset + bytesRead, size)
      if (nl < 0) return
      end = nl + 1
    } else end = offset + lastNl + 1
    yield { buf, lastNl, at: offset, end }
    budget -= end - offset
    offset = end
    // Back to the usual size, and let go of a buffer that grew for one long line.
    chunk = READ_CHUNK_BYTES
    if (buf.length > READ_CHUNK_BYTES) buf = Buffer.alloc(0)
  }
}
