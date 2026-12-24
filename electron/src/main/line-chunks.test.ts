import { describe, it, expect, afterAll } from 'vitest'
import { appendFileSync, closeSync, ftruncateSync, mkdtempSync, openSync, rmSync, statSync, truncateSync, writeFileSync, writeSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LINE_MAX_BYTES, READ_CHUNK_BYTES, lineChunks } from './line-chunks'

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-line-chunks-'))
const path = join(SANDBOX, 'f')
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))

/** Every line returned for the file, and where reading stopped. `between` runs after each chunk. */
async function read(o: { from?: number; budget?: number; between?: (chunks: number) => void } = {}) {
  const fh = await open(path, 'r')
  const lines: string[] = []
  let end = o.from ?? 0, chunks = 0
  try {
    for await (const c of lineChunks(fh, end, statSync(path).size, o.budget)) {
      expect(c.at).toBe(end)
      for (let start = 0; start <= c.lastNl;) {
        const nl = c.buf.indexOf(0x0a, start)
        lines.push(c.buf.toString('utf8', start, nl))
        start = nl + 1
      }
      end = c.end
      chunks += 1
      o.between?.(chunks)
    }
  } finally { await fh.close() }
  return { lines, end, chunks }
}

describe('lineChunks', () => {
  it('returns the same lines as reading the file whole, at any alignment of a 4-byte character', async () => {
    for (let shift = 0; shift < 4; shift++) {
      const text = `${'a'.repeat(READ_CHUNK_BYTES - 6 - shift)}\n${'🙂'.repeat(10)}\n\nend\n`
      writeFileSync(path, text)
      const r = await read()
      expect(r.lines).toEqual(text.split('\n').slice(0, -1))
      expect(r.end).toBe(statSync(path).size)
      expect(r.chunks).toBe(2)
    }
  })

  it('returns a line longer than a chunk whole', async () => {
    const long = 'é'.repeat(READ_CHUNK_BYTES)
    writeFileSync(path, `a\n${long}\nb\n`)
    const r = await read()
    expect(r.lines.map((l) => l.length)).toEqual([1, long.length, 1])
    expect(r.lines[1] === long).toBe(true)
  })

  it('does not return a last line with no newline, and stops where it begins', async () => {
    writeFileSync(path, 'a\nbb\nccc')
    expect(await read()).toMatchObject({ lines: ['a', 'bb'], end: 5 })
    expect(await read({ from: 5 })).toMatchObject({ lines: [], end: 5 })
  })

  it('steps over a line longer than LINE_MAX_BYTES', async () => {
    const fd = openSync(path, 'w')
    writeSync(fd, 'a\n')
    const newline = 2 + LINE_MAX_BYTES + 10
    ftruncateSync(fd, newline) // unwritten bytes read as zeros and take no space on disk
    writeSync(fd, '\nb\n', newline)
    closeSync(fd)
    const r = await read()
    expect(r.lines).toEqual(['a', 'b'])
    expect(r.end).toBe(newline + 3)
  }, 30_000)

  it('stops after the chunk that uses up the budget', async () => {
    writeFileSync(path, `${'x'.repeat(1023)}\n`.repeat(20 * 1024)) // 20 MB
    const r = await read({ budget: READ_CHUNK_BYTES + 1 })
    expect(r.chunks).toBe(2)
    expect(r.end).toBe(2 * READ_CHUNK_BYTES)
  })

  it('reads to the size it was given when the file grows, and ends when it is cut short', async () => {
    const line = `${'x'.repeat(1023)}\n`
    writeFileSync(path, line.repeat(20 * 1024))
    const size = statSync(path).size
    expect((await read({ between: () => appendFileSync(path, line) })).end).toBe(size)
    writeFileSync(path, line.repeat(20 * 1024))
    const cut = await read({ between: (n) => { if (n === 1) truncateSync(path, 1024) } })
    expect(cut).toMatchObject({ chunks: 1, end: READ_CHUNK_BYTES })
  })
})
