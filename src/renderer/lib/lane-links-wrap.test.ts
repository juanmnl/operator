// @vitest-environment node
// Nothing here uses a DOM, and jsdom's `URL` is JavaScript: most of the time went there.
import { describe, it, expect } from 'vitest'
import { createLaneLinkStore, createOutputScanner } from './lane-links'

// HOW OFTEN A WRAP JOIN IS WRONG (Review #6449 K2), measured the way Review did: word-wrapped
// prose with one address in each text, at 80, 120 and 160 columns. An address that ends near
// the right edge is followed by the first word of the next row, and a join adds that word to it.
//
// With 20,000 texts per width (2026-12-30):
//   before (join within 4 columns, joined address only): the printed address missing and a
//     wrong one listed in 5.12% / 2.46% / 1.32% of texts at 80 / 120 / 160 columns;
//   now: the printed address missing in 0 texts; a second, wrong address listed beside it in
//     1.34% / 0.75% / 0.36%.
// `WRAP_TEXTS=20000 npx vitest run src/renderer/lib/lane-links-wrap.test.ts` runs Review's count
// and prints the rates.

const N = Number((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.WRAP_TEXTS) || 3000

/** A small fixed-seed generator, so a run can be repeated. */
function rng(seed: number) {
  let s = seed >>> 0
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296 }
}

const WORDS = ['a', 'I', 'in', 'is', 'it', 'to', 'of', 'the', 'and', 'see', 'for', 'run', 'now', 'open', 'this', 'that', 'with', 'from', 'page', 'pull', 'fixed', 'check', 'build', 'branch', 'merged', 'server', 'request', 'running', 'details', 'deployed', 'available', 'the.', 'done.', 'here,', 'Then', 'Also', 'It']
/** Words of prose that hold characters an address can hold. */
const ODD = ['and/or', 'v2.1', '#123', 'a_b', '50%', 'x=1', '3', '2026-12-30', 'index.html', 'on/off']
const URLS = ['https://github.com/acme/app/pull/123', 'http://localhost:5173/admin', 'https://example.com/docs/guide', 'https://api.example.dev/v1/users?page=2', 'http://127.0.0.1:8080/', 'https://example.org/a/b/c/d/e/f/g/h/i/j.html']

function text(rand: () => number): { words: string[]; url: string } {
  const url = URLS[Math.floor(rand() * URLS.length)]
  const n = 12 + Math.floor(rand() * 28)
  const at = Math.floor(rand() * n)
  const words: string[] = []
  for (let i = 0; i < n; i++) {
    if (i === at) words.push(url)
    else words.push(rand() < 0.06 ? ODD[Math.floor(rand() * ODD.length)] : WORDS[Math.floor(rand() * WORDS.length)])
  }
  return { words, url }
}

/** Greedy word wrap, as a TUI or a formatter does it. No word here is longer than a row. */
function wrap(words: string[], cols: number, indent: string): string[] {
  const rows: string[] = []
  let row = ''
  for (const w of words) {
    if (!row) row = (rows.length ? indent : '') + w
    else if (row.length + 1 + w.length <= cols) row += ` ${w}`
    else { rows.push(row); row = indent + w }
  }
  if (row) rows.push(row)
  return rows
}

function measure(cols: number): { missing: number; wrong: number } {
  const rand = rng(cols * 7919)
  let missing = 0, wrong = 0
  for (let i = 0; i < N; i++) {
    const { words, url } = text(rand)
    const rows = wrap(words, cols, rand() < 0.5 ? '  ' : '')
    const s = createOutputScanner(cols)
    const store = createLaneLinkStore()
    store.add([...s.feed(rows.join('\r\n') + '\r\n'), ...s.flush()], '/w', 1)
    const keys = store.list().map((l) => l.key)
    if (!keys.includes(`url:${url}`)) missing++
    if (keys.some((k) => k !== `url:${url}`)) wrong++
  }
  return { missing: missing / N, wrong: wrong / N }
}

describe('wrapped prose with one address in each text', () => {
  for (const cols of [80, 120, 160]) {
    it(`at ${cols} columns the printed address is always listed, and a wrong one beside it is rare`, () => {
      const r = measure(cols)
      console.log(`wrap ${cols} cols, ${N} texts: right address missing ${(r.missing * 100).toFixed(2)}%, wrong address listed ${(r.wrong * 100).toFixed(2)}%`)
      // The address the lane printed is never lost to a guess.
      expect(r.missing).toBe(0)
      expect(r.wrong).toBeLessThan(cols === 80 ? 0.02 : 0.012)
    })
  }

  it('an address that is hard-wrapped at the last column is still read whole', () => {
    const url = 'https://example.org/a/very/long/address/that/should/wrap/across/two/rows/of/the/terminal/because/it/is/long/enough?with=query&and=more'
    for (const cols of [60, 80, 100]) {
      const line = `Long: ${url}`
      const rows: string[] = []
      for (let i = 0; i < line.length; i += cols) rows.push(line.slice(i, i + cols))
      const s = createOutputScanner(cols)
      const store = createLaneLinkStore()
      store.add([...s.feed(rows.join('\r\n') + '\r\n'), ...s.flush()], '/w', 1)
      expect(store.list().map((l) => l.key)).toContain(`url:${url}`)
    }
  })
})
