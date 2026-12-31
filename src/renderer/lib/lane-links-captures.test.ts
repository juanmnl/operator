// @vitest-environment node
// Nothing here uses a DOM, and jsdom's `URL` is JavaScript: most of the time went there.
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

// TEXT TYPED INTO A WORKING LANE (Review #6469 M1). Three more sessions of Claude Code 2.1.358 at
// 100 columns, captured by Review: one message with three addresses typed by hand, pasted, or
// sent as Operator's submit queue sends it, each while a reply was streaming. Claude Code redraws
// the prompt box as the text grows, and each drawing reads as an address.
//
// What the list may still hold besides the whole addresses is written out here, so that a change
// in either direction shows:
//   - `http://l`: Claude Code skips the characters already on the screen, so the row is never
//     written whole. Not caused by typing speed, and there before the rule for typed text.
//   - one piece of an address at the moment it moved to the next row of the prompt box: the text
//     before it changed with the row.
// Before the rule these sessions left 13, 13 and 4 pieces.
interface Typed { columns: number; typed: string[][]; chunks: [number, string][] }
const TYPED_FILES = import.meta.glob('./__fixtures__/lane-links-typed/*.json', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const typed = Object.fromEntries(Object.entries(TYPED_FILES).map(([file, raw]) => [file.split('/').pop()!.replace('claude-code-2.1.358-', '').replace('.json', ''), JSON.parse(raw) as Typed]))

/** Read as the collector reads a lane: chunk by chunk, the unfinished line after 1.5 s of quiet. */
function listedTyped(c: Typed): string[] {
  const s = createOutputScanner(c.columns)
  const store = createLaneLinkStore()
  c.chunks.forEach(([ms, text], i) => {
    store.add(s.feed(text), '/w', ms)
    const next = c.chunks[i + 1]
    if (!next || next[0] - ms >= 1500) store.add(s.flush(), '/w', ms + 1500)
  })
  return store.list().flatMap((l) => (l.target.kind === 'image' ? [] : [l.target.url])).filter((u) => !u.includes('claude.com'))
}

describe('captured Claude Code 2.1.358 sessions with addresses typed into a working lane', () => {
  const PIECES: Record<string, string[]> = {
    'typed-100-ms-a-key': ['http://l', 'https://example.org/r40/reports/2026/decembe'],
    'typed-2-5-and-30-ms-a-key': ['http://l', 'https://example.org/r31/reports', 'https://example.org/r32/reports/202'],
    'pasted-and-submitted': ['http://l'],
  }
  // At 2 ms a key the first address was never on the screen whole in any read.
  const NEVER_WHOLE: Record<string, string[]> = { 'typed-2-5-and-30-ms-a-key': ['http://localhost:6030'] }

  it('there are three', () => {
    expect(Object.keys(typed).sort()).toEqual(Object.keys(PIECES).sort())
  })

  for (const name of Object.keys(PIECES)) {
    it(`${name}: the whole addresses are listed, and only the known pieces besides`, () => {
      const c = typed[name]
      const whole = c.typed.flat()
      const got = listedTyped(c)
      expect(whole.filter((u) => !got.includes(u)), 'missing').toEqual(NEVER_WHOLE[name] ?? [])
      expect(got.filter((u) => !whole.includes(u)).sort(), 'pieces').toEqual(PIECES[name])
    })
  }
})
