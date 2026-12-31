import { describe, it, expect } from 'vitest'
import { createLaneLinkStore, createOutputScanner } from './lane-links'

// REAL CLAUDE CODE OUTPUT (Review #6460 K1). Two captured sessions of Claude Code 2.1.358, 20
// turns each, read chunk by chunk with the times they arrived, as the collector reads a lane.
// The replies hold lists where one address is the beginning of the next (`- http://localhost:5061`,
// `- http://localhost:5061/admin`) and addresses too long for one row, which Claude Code draws
// half-written while the reply streams. The list must hold every printed address and no
// cut-off one. Where the captures came from: __fixtures__/lane-links/README.md.

interface Capture { columns: number; printed: string[][]; chunks: [number, string][] }
const FILES = import.meta.glob('./__fixtures__/lane-links/*.json', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const captures = Object.entries(FILES).map(([file, raw]) => ({ file: file.split('/').pop()!, ...(JSON.parse(raw) as Capture) }))

function listed(c: Capture, live: boolean): string[] {
  const s = createOutputScanner(c.columns)
  const store = createLaneLinkStore()
  if (live) {
    for (const [ms, text] of c.chunks) store.add(s.feed(text), '/w', ms)
    store.add(s.flush(), '/w', c.chunks[c.chunks.length - 1][0])
  } else {
    // As after a window reload: everything at once, with no times.
    store.addOlder([...s.feed(c.chunks.map((x) => x[1]).join('')), ...s.flush()], '/w')
  }
  // Claude Code's own start screen links to its documentation.
  return store.list().flatMap((l) => (l.target.kind === 'image' ? [] : [l.target.url])).filter((u) => !u.includes('code.claude.com'))
}

describe('captured Claude Code 2.1.358 sessions', () => {
  it('there are two, with 31 printed addresses each', () => {
    expect(captures.map((c) => [c.columns, c.printed.flat().length]).sort()).toEqual([[100, 31], [89, 31]])
  })

  for (const c of captures) {
    for (const live of [true, false]) {
      it(`${c.file}, ${live ? 'read as it arrived' : 'read at once, as after a reload'}: every printed address, and no cut-off one`, () => {
        const printed = c.printed.flat()
        const got = listed(c, live)
        expect(printed.filter((u) => !got.includes(u)), 'missing').toEqual([])
        expect(got.filter((u) => !printed.includes(u)), 'not printed as such').toEqual([])
      })
    }
  }

  it('each list in a reply keeps both of its addresses', () => {
    for (const c of captures) {
      const got = listed(c, true)
      for (const pair of c.printed.filter((p) => p.length === 2)) expect(pair.every((u) => got.includes(u)), pair.join(' + ')).toBe(true)
    }
  })
})
