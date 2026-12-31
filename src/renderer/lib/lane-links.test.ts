// @vitest-environment node
// Nothing here uses a DOM, and jsdom's `URL` is JavaScript: most of the time went there.
import { describe, it, expect } from 'vitest'
import {
  createLaneLinkStore, createOutputScanner, findLaneLinksInText, laneLinkOf, mayPreviewUnasked, resolveAgainst, LANE_LINKS_MAX, type FoundLink,
} from './lane-links'
import { findLinksInText } from './terminal-links'

const ESC = '\x1b'
/** What a found link points at, as one string. */
const at = (f: FoundLink): string => f.kind === 'relative-image' ? `rel:${f.path}` : f.target.kind === 'image' ? `image:${f.target.path}` : `${f.target.kind}:${f.target.url}`
const scanAll = (chunks: string[], cols = 0): string[] => {
  const s = createOutputScanner(cols)
  const out = chunks.flatMap((c) => s.feed(c))
  return [...out, ...s.flush()].map(at)
}

describe('what counts as a link is what the terminal counts', () => {
  const lines = [
    '[image] /Users/me/Screen Shot (2).png (151.2KB)',
    'see https://example.com/a(b)c, then http://localhost:5173/admin.',
    'file:///tmp/out/shot.webp and /tmp/a.txt and /tmp/b.png',
    '<img src="/assets/logo.png"> ](/assets/x.png) url(/assets/y.png)',
  ]
  it.each(lines)('%s', (line) => {
    const terminal = findLinksInText(line).filter((l) => l.target.kind !== 'other').map((l) => l.uri)
    const list = findLaneLinksInText(line).filter((l) => l.found.kind === 'target').map((l) => l.found.uri)
    expect(list).toEqual(terminal)
  })
})

describe('punctuation and names', () => {
  it('ends a URL before trailing punctuation and a closing bracket', () => {
    expect(scanAll(['Open https://example.com/docs. Then (https://example.com/x), or [http://localhost:3000/a]!\n']))
      .toEqual(['url:https://example.com/docs', 'url:https://example.com/x', 'local-url:http://localhost:3000/a'])
  })

  it('reads a path with spaces and parentheses, and stops at a trailing full stop or bracket', () => {
    expect(scanAll(['Saved /tmp/shots/Screen Shot 2026-12-30 at 10.29.08 (2).png.\n', '(see /tmp/shots/a b.jpg)\n', '[/tmp/shots/c.gif]\n']))
      .toEqual(['image:/tmp/shots/Screen Shot 2026-12-30 at 10.29.08 (2).png', 'image:/tmp/shots/a b.jpg', 'image:/tmp/shots/c.gif'])
  })

  it('the same path printed with different size suffixes is one item', () => {
    const store = createLaneLinkStore()
    const s = createOutputScanner()
    store.add(s.feed('[image] /tmp/shots/a.png (77.5KB)\n[image] /tmp/shots/a.png (151.2KB)\n[image] /tmp/shots/a.png\n'), '/w', 1000)
    expect(store.list().map((i) => i.key)).toEqual(['image:/tmp/shots/a.png'])
  })
})

describe('relative image paths', () => {
  it('are found with a directory and resolved against the lane folder', () => {
    const found = createOutputScanner().feed('wrote dev/results/x/01-bar.png and ./shot.png and ../other/y.webp\n')
    expect(found.map(at)).toEqual(['rel:dev/results/x/01-bar.png', 'rel:./shot.png', 'rel:../other/y.webp'])
    expect(found.map((f) => laneLinkOf(f, '/Users/me/proj')?.key)).toEqual([
      'image:/Users/me/proj/dev/results/x/01-bar.png', 'image:/Users/me/proj/shot.png', 'image:/Users/me/other/y.webp',
    ])
  })

  it('are left out when the lane has no folder, and never leave the root', () => {
    expect(laneLinkOf({ kind: 'relative-image', path: 'a/b.png', uri: 'a/b.png' }, null)).toBeNull()
    expect(resolveAgainst('/a', '../../../x.png')).toBe('/x.png')
  })

  it('are not read from a bare file name, a web path, a URL or a diff header', () => {
    expect(scanAll([
      'logo.png\n', '<img src="img/a.png">\n', '![x](img/b.png)\n', 'https://example.com/img/c.png\n',
      '--- a/assets/d.png\n', '+++ b/assets/d.png\n', 'diff --git a/assets/d.png b/assets/d.png\n',
    ])).toEqual(['url:https://example.com/img/c.png'])
  })
})

describe('output that arrives in pieces', () => {
  it('reads a URL cut by a chunk boundary as one address', () => {
    expect(scanAll(['see https://example.com/very/lo', 'ng/path?q=1 now\n'])).toEqual(['url:https://example.com/very/long/path?q=1'])
  })

  it('reads a path cut by a chunk boundary, and an escape sequence cut in two', () => {
    expect(scanAll([`${ESC}[1m[image]${ESC}[`, '0m /tmp/sho', 'ts/a b.png (1KB)\r\n'])).toEqual(['image:/tmp/shots/a b.png'])
  })

  it('every split point of a line gives the same result', () => {
    const text = `${ESC}[2K${ESC}[36mhttp://localhost:5173/x${ESC}[0m and /tmp/a/b (1).png, dev/c.svg.\r\n`
    const whole = scanAll([text])
    expect(whole).toEqual(['local-url:http://localhost:5173/x', 'image:/tmp/a/b (1).png', 'rel:dev/c.svg'])
    for (let i = 1; i < text.length; i++) expect(scanAll([text.slice(0, i), text.slice(i)]), `split at ${i}`).toEqual(whole)
  })

  it('an unfinished line read while quiet is replaced when it ends in a longer address', () => {
    const s = createOutputScanner()
    const store = createLaneLinkStore()
    store.add(s.feed('Local: http://localhost:51'), '/w', 1)
    store.add(s.flush(), '/w', 2)
    expect(store.list().map((i) => i.key)).toEqual(['url:http://localhost:51'])
    store.add(s.feed('73/app\n'), '/w', 3)
    expect(store.list().map((i) => [i.key, i.provisional])).toEqual([['url:http://localhost:5173/app', undefined]])
  })

  it('an unfinished line that ends as it was read stays, and is no longer provisional', () => {
    const s = createOutputScanner()
    const store = createLaneLinkStore()
    store.add(s.feed('Local: http://localhost:5173/'), '/w', 1)
    store.add(s.flush(), '/w', 2)
    expect(store.list()[0].provisional).toBe(true)
    store.add(s.feed('\n'), '/w', 3)
    expect(store.list().map((i) => [i.key, i.provisional])).toEqual([['url:http://localhost:5173/', undefined]])
  })
})

describe('rows wrapped at the terminal width', () => {
  // Review #6449 K2: the address as it stands on its row is always listed. The joined one is
  // added only with evidence that the address continues on the next row.
  it('lists a URL that fills the row to the last column as it stands, and joined to its continuation', () => {
    const row1 = 'x https://example.com/aaaaaaaaaaaaaaaaaa'
    expect(row1.length).toBe(40)
    expect(scanAll([`${row1}\r\n  bbbb/cccc done\r\n`], 40)).toEqual(['url:https://example.com/aaaaaaaaaaaaaaaaaa', 'url:https://example.com/aaaaaaaaaaaaaaaaaabbbb/cccc'])
  })

  it('an address near the right edge followed by a word of prose is listed alone, and right', () => {
    const row1 = 'Fixed, see https://github.com/acme/app/pull/123'
    for (const cols of [row1.length + 1, row1.length + 4]) {
      expect(scanAll([`${row1}\r\nin the next release.\r\n`], cols)).toEqual(['url:https://github.com/acme/app/pull/123'])
      expect(scanAll([`${row1}\r\n  in the next release.\r\n`], cols)).toEqual(['url:https://github.com/acme/app/pull/123'])
    }
    // At exactly the last column the row may be a hard wrap: both readings are listed, and the
    // printed address is one of them.
    expect(scanAll([`${row1}\r\nin the next release.\r\n`], row1.length)).toEqual(['url:https://github.com/acme/app/pull/123', 'url:https://github.com/acme/app/pull/123in'])
  })

  it('short of the last column, a next row that looks like more of an address adds the joined one', () => {
    const row1 = 'x https://example.com/aaaaaaaaaaaaaaaaaa'
    expect(scanAll([`${row1}\r\n/bbbb?c=1 done\r\n`], 42)).toEqual(['url:https://example.com/aaaaaaaaaaaaaaaaaa', 'url:https://example.com/aaaaaaaaaaaaaaaaaa/bbbb?c=1'])
  })

  it('joins an image path over three rows', () => {
    const out = scanAll(['[image] /private/tmp/sess\r\n', 'ion/scratchpad/shots/big\r\n', 'picture (2).png (80KB)\r\n'], 25)
    expect(out).toEqual(['image:/private/tmp/session/scratchpad/shots/bigpicture (2).png'])
  })

  it('does not join a short row, or any row when the width is not known', () => {
    expect(scanAll(['see https://example.com/docs\r\nNext line\r\n'], 80)).toEqual(['url:https://example.com/docs'])
    const row1 = 'x https://example.com/aaaaaaaaaaaaaaaaaa'
    expect(scanAll([`${row1}\r\nbbbb\r\n`], 0)).toEqual(['url:https://example.com/aaaaaaaaaaaaaaaaaa'])
  })

  it('keeps a path that ends the row when the next row is other text', () => {
    const row1 = 'saved to /tmp/shots/picture-one.png'
    expect(scanAll([`${row1}\r\nnext words\r\n`], row1.length)).toEqual(['image:/tmp/shots/picture-one.png'])
  })

  it('does not join across a cursor move', () => {
    const row1 = 'x https://example.com/aaaaaaaaaaaaaaaaaa'
    expect(scanAll([`${row1}${ESC}[5;1Hbbbb\r\n`], 40)).toEqual(['url:https://example.com/aaaaaaaaaaaaaaaaaa'])
  })
})

describe('what Claude Code 2.1.358 was seen to print (2026-12-30)', () => {
  it('joins an image path wrapped at a space in its name, and puts the space back', () => {
    // 82 columns of 89 used: the next word, "2026-12-30", did not fit in the 7 left.
    const rows = ['  [image] /private/tmp/session-0001/s/699164711679/scratchpad/q2/shots/Screen Shot\r\n', '  2026-12-30 at 10.29.08 (2).png (12.7KB)\r\n']
    expect(rows[0].length - 2).toBe(82)
    expect(scanAll(rows, 89)).toEqual(['image:/private/tmp/session-0001/s/699164711679/scratchpad/q2/shots/Screen Shot 2026-12-30 at 10.29.08 (2).png'])
  })

  it('reads the blanks Claude Code writes as set-column sequences, within a row and across a wrap', () => {
    const dir = '/private/tmp/claude-501/s/699164711679/scratchpad/q2/shots'
    // The bytes kept for the lane, with the terminal 89 columns wide.
    const raw = `${ESC}[3G[image]${ESC}[11G${dir}/Screen${ESC}[77GShot\r\r\n${ESC}[3G2026-12-30${ESC}[14Gat${ESC}[17G10.29.08${ESC}[26G(2).png${ESC}[34G(12.7KB)\r\r\n${ESC}[3GIcon:${ESC}[9G${dir}/icon-small.png,${ESC}[80Glogo:\r\r\n`
    expect(scanAll([raw], 89)).toEqual([`image:${dir}/Screen Shot 2026-12-30 at 10.29.08 (2).png`, `image:${dir}/icon-small.png`])
    // And on one row, in a wider terminal.
    const wide = `${ESC}[3G[image]${ESC}[11G${dir}/Screen${ESC}[77GShot${ESC}[82G2026-12-30${ESC}[93Gat${ESC}[96G10.29.08${ESC}[105G(2).png${ESC}[113G(12.7KB)\r\r\n`
    expect(scanAll([wide], 140)).toEqual([`image:${dir}/Screen Shot 2026-12-30 at 10.29.08 (2).png`])
  })

  it('a row that ends after a complete path does not carry that path into the next row', () => {
    const dir = '/private/tmp/claude-501/s/699164711679/scratchpad/q2/shots'
    const raw = `${ESC}[3GIcon:${ESC}[9G${dir}/icon-small.png,${ESC}[84Glogo:\r\r\n${ESC}[3G${dir}/logo.svg.\r\r\n`
    expect(scanAll([raw], 89)).toEqual([`image:${dir}/icon-small.png`, `image:${dir}/logo.svg`])
  })

  it('a column set inside the text already written is a rewrite, not a continuation', () => {
    expect(scanAll([`see https://example.com/abc${ESC}[5Gdef.png\r\n`], 89)).toEqual(['url:https://example.com/abc'])
  })

  it('does not join a row that simply ended: the next row\'s first word would have fitted', () => {
    expect(scanAll(['saved under /tmp/out/dir\r\n', 'shot.png is ready\r\n'], 89)).toEqual([])
  })

  // Claude Code draws an address that does not fit on one row while it is still arriving: the
  // first row is full to the edge, the second holds what has come so far, and the next frame
  // moves the cursor up and writes both again. Modelled on the bytes of the live lane, where
  // `…/because/it/is/long` was listed beside the whole address.
  const LONG = 'https://example.org/a/very/long/address/that/should/wrap/across/two/rows/of/the/terminal/because/it/is/long/enough/to/do/so?with=query&and=more'
  const osc = (uri: string, text: string) => `${ESC}]8;id=yobghi;${uri}\x07${ESC}[94m${text}${ESC}]8;;\x07`
  /** One frame of a streamed reply, 89 columns wide, with `upTo` characters of the address. */
  const frame = (upTo: number, hyperlinks: boolean) => {
    const part = LONG.slice(0, upTo)
    const rows = [part.slice(0, 81), part.slice(81)]
    const draw = (t: string) => (hyperlinks ? osc(part, t) : t)
    // Claude Code ends a row by moving the cursor down. A program that prints plain text ends
    // it with a new line, and only then is the next row read as the rest of the address.
    const down = hyperlinks ? `\r${ESC}[1B` : '\r\n'
    return `${ESC}[3GLong:${ESC}[9G${draw(rows[0])}${down}${ESC}[39m${draw(rows[1])}${ESC}[K${down}──── lane ─\r${ESC}[2A`
  }
  const streamed = (hyperlinks: boolean, add: (store: ReturnType<typeof createLaneLinkStore>, found: FoundLink[], now: number) => void) => {
    const store = createLaneLinkStore()
    const s = createOutputScanner(89)
    let now = 1000
    for (let n = 86; n < LONG.length; n += 7) add(store, s.feed(frame(n, hyperlinks)), now += 60)
    add(store, [...s.feed(frame(LONG.length, hyperlinks)), ...s.flush()], now += 60)
    return store.list().map((i) => i.key)
  }

  it('a hyperlink streamed over two rows, drawn half-written and then longer, is one item', () => {
    expect(streamed(true, (store, found, now) => store.add(found, '/w', now))).toEqual([`url:${LONG}`])
  })

  it('the same address streamed as plain text is the whole address and the first row of it', () => {
    // No half-written one. The first row's piece stays: with no hyperlink, an address that ends
    // at the last column is listed as it stands as well as joined (Review #6449 K2).
    expect(streamed(false, (store, found, now) => store.add(found, '/w', now)).sort()).toEqual([`url:${LONG.slice(0, 81)}`, `url:${LONG}`].sort())
  })

  it('the same holds for kept output read after a reload, which has no times', () => {
    const store = createLaneLinkStore()
    const s = createOutputScanner(89)
    let text = ''
    for (let n = 86; n < LONG.length; n += 7) text += frame(n, true)
    text += frame(LONG.length, true)
    store.addOlder([...s.feed(text), ...s.flush()], '/w')
    expect(store.list().map((i) => i.key)).toEqual([`url:${LONG}`])
  })

  // Review #6460 K1: Claude Code draws a list marker one frame before the address and then skips
  // it with a cursor move, so both rows read as blanks and an address.
  it('a list where one address is the beginning of the next keeps both, with any marker', () => {
    for (const hyperlinks of [true, false]) {
      const store = createLaneLinkStore()
      const s = createOutputScanner(89)
      const a = 'http://localhost:5061', b = 'http://localhost:5061/admin'
      const draw = (u: string) => (hyperlinks ? osc(u, u) : u)
      store.add(s.feed(`${ESC}[3G-${ESC}[5G${draw(a)}\r${ESC}[1B${ESC}[3G-\r${ESC}[1A`), '/w', 1000)
      // The next frame: the marker is skipped, the second address is written after blanks.
      store.add(s.feed(`${ESC}[1B${ESC}[4C${draw(b)}\r${ESC}[1B──── lane ─\r${ESC}[2A`), '/w', 1100)
      store.add(s.feed(`${ESC}[4C${draw(a)}\r${ESC}[1B${ESC}[4C${draw(b)}\r${ESC}[1B`), '/w', 1200)
      expect(store.list().map((i) => i.key).sort()).toEqual([`url:${a}`, `url:${b}`])
    }
  })

  // Review #6469 M1: where the rule for typed text and the list meet. A marker that is read with
  // its address says the two are items of a list, so both are kept whatever the frames are.
  it('a plain-text list read with its markers keeps both addresses, the longer one drawn in a later frame', () => {
    for (const marker of ['- ', '  * ', '1. ', ' 12) ', '• ']) {
      const store = createLaneLinkStore()
      const s = createOutputScanner(89)
      const a = 'http://localhost:5061', b = 'http://localhost:5061/admin'
      store.add(s.feed(`${marker}${a}\r\n`), '/w', 1000)
      store.add(s.feed(`${ESC}[1A${ESC}[1B${marker}${b}\r\n`), '/w', 1100)
      expect(store.list().map((i) => i.key).sort(), marker).toEqual([`url:${a}`, `url:${b}`])
    }
  })

  // The cost of the rule, stated: with the markers skipped by a cursor move both rows read as
  // blanks and an address, which is also what a wrapped row of the prompt box reads as. When the
  // shorter one is not drawn again with the longer one, it is taken as a piece of it.
  it('plain text after blanks only: the shorter one is dropped unless it is drawn again in the later frame', () => {
    const a = 'http://localhost:5061', b = 'http://localhost:5061/admin'
    for (const again of [false, true]) {
      for (const hyperlinks of [false, true]) {
        const store = createLaneLinkStore()
        const s = createOutputScanner(89)
        const draw = (u: string) => (hyperlinks ? osc(u, u) : u)
        store.add(s.feed(`${ESC}[4C${draw(a)}\r${ESC}[1B`), '/w', 1000)
        store.add(s.feed(`${ESC}[1A${again ? `${ESC}[4C${draw(a)}\r` : ''}${ESC}[1B${ESC}[4C${draw(b)}\r${ESC}[1B`), '/w', 1100)
        const kept = store.list().map((i) => i.key).sort()
        expect(kept, `${again} ${hyperlinks}`).toEqual(again || hyperlinks ? [`url:${a}`, `url:${b}`] : [`url:${b}`])
      }
    }
  })

  it('text typed into a prompt that is redrawn: the pieces go, the whole address stays', () => {
    const whole = 'https://example.org/reports/summary.html'
    for (const lead of ['❯ see ', '  ']) {
      const store = createLaneLinkStore()
      const s = createOutputScanner(100)
      let at = 1000
      for (let n = 'https://e'.length; n <= whole.length; n += 3) store.add(s.feed(`${ESC}[1A\r${ESC}[2K${lead}${whole.slice(0, n)}\r\n`), '/w', (at += 100))
      store.add(s.feed(`${ESC}[1A\r${ESC}[2K${lead}${whole}\r\n`), '/w', at + 100)
      expect(store.list().map((i) => i.key), lead).toEqual([`url:${whole}`])
    }
  })

  it('the same label after STREAM_MS, or in the same frame, drops nothing', () => {
    const a = 'http://localhost:5061', b = 'http://localhost:5061/admin'
    const late = createLaneLinkStore(), s1 = createOutputScanner(89)
    late.add(s1.feed(`Local: ${a}\r\n`), '/w', 1000)
    late.add(s1.feed(`${ESC}[1A${ESC}[1BLocal: ${b}\r\n`), '/w', 1000 + 60_000)
    expect(late.list().map((i) => i.key).sort()).toEqual([`url:${a}`, `url:${b}`])
    const together = createLaneLinkStore(), s2 = createOutputScanner(89)
    together.add(s2.feed(`Local: ${a}\r\nLocal: ${b}\r\n`), '/w', 1000)
    expect(together.list().map((i) => i.key).sort()).toEqual([`url:${a}`, `url:${b}`])
  })

  it('two addresses printed together, one the beginning of the other, are both kept', () => {
    const store = createLaneLinkStore()
    const s = createOutputScanner(89)
    const screen = `${ESC}[2Khttp://localhost:5173/\r\n${ESC}[2Khttp://localhost:5173/admin\r\n`
    store.add(s.feed(screen), '/w', 1000)
    // Redrawn, as a TUI does: both are still there.
    for (let i = 1; i <= 5; i++) store.add(s.feed(`${ESC}[2A${screen}`), '/w', 1000 + i * 100)
    expect(store.list().map((i) => i.key).sort()).toEqual(['url:http://localhost:5173/', 'url:http://localhost:5173/admin'])
  })

  // Review #6449 K1. Claude Code moves the cursor up each time it redraws its spinner, so "a
  // later frame" alone says nothing about where the longer address was drawn.
  it('a real address is kept when a longer one starting with it is printed elsewhere after a redraw', () => {
    for (const [first, second] of [
      ['Local: http://localhost:5173/', 'Open http://localhost:5173/admin'],
      ['API https://api.x.dev/v1', 'Users: https://api.x.dev/v1/users'],
    ]) {
      const store = createLaneLinkStore()
      const s = createOutputScanner(89)
      store.add(s.feed(`${first}\r\n`), '/w', 1000)
      // The spinner row is redrawn: cursor up, clear, write, back down.
      store.add(s.feed(`spin\r\n${ESC}[1A${ESC}[2Kspin.\r\n`), '/w', 1500)
      store.add(s.feed(`${second}\r\n`), '/w', 2000)
      expect(store.list().map((i) => i.key)).toEqual([`url:${second.split(' ')[1]}`, `url:${first.split(' ')[1]}`])
    }
  })

  it('the same holds for hyperlinks (OSC 8), which Claude Code writes for every address', () => {
    const osc = (uri: string, text: string) => `${ESC}]8;id=1;${uri}\x07${text}${ESC}]8;;\x07`
    const store = createLaneLinkStore()
    const s = createOutputScanner(89)
    store.add(s.feed(`${ESC}[3GLocal:${ESC}[10G${osc('http://localhost:5173/', 'http://localhost:5173/')}\r\r\n`), '/w', 1000)
    store.add(s.feed(`${ESC}[1A${ESC}[2Kspin\r\n`), '/w', 1500)
    store.add(s.feed(`${ESC}[3GOpen${ESC}[8G${osc('http://localhost:5173/admin', 'http://localhost:5173/admin')}\r\r\n`), '/w', 2000)
    expect(store.list()).toHaveLength(2)
  })

  it('a short address printed long before a longer one is kept', () => {
    const store = createLaneLinkStore()
    const s = createOutputScanner(89)
    store.add(s.feed('http://localhost:5173/\r\n'), '/w', 1000)
    store.add(s.feed(`${ESC}[1A${ESC}[2Khttp://localhost:5173/admin\r\n`), '/w', 1000 + 60_000)
    expect(store.list()).toHaveLength(2)
  })
})

describe('contrived output (Review #6449 K3)', () => {
  // Before the limits, the relative-path rule read a chain of `../` again from every dot in it:
  // 24,000 characters took about 1.4 s, on the thread that draws the app.
  it('a long chain of ../ that ends in an image name is read in time that grows with its length', () => {
    // Timed on the rule itself, since the scanner now cuts a line at LINE_MAX before reading it.
    // The second ending cannot be an image name, which sends the rule back over the chain.
    // CPU time, as in `cost` below: on the clock this failed when other runs held the cores.
    const { process: proc } = globalThis as unknown as { process: { cpuUsage(): { user: number; system: number } } }
    const cpu = () => { const u = proc.cpuUsage(); return (u.user + u.system) / 1000 }
    const time = (n: number) => {
      const t0 = cpu()
      for (const end of ['a.png', 'a.png/', 'a.pngx']) findLaneLinksInText(`see ${'../'.repeat(n / 3)}${end}`)
      return cpu() - t0
    }
    time(3000)
    const small = Math.max(time(6000), 0.5)
    const large = time(48_000)
    // Eight times the text. Quadratic time would be 64 times; allow 24 for noise.
    expect(large).toBeLessThan(small * 24)
    expect(large).toBeLessThan(250)
  })

  it('no line longer than LINE_MAX is read, however long the run of text', () => {
    // One run of 30,000 characters with an address at its end: read as lines of LINE_MAX.
    const s = createOutputScanner(0)
    const found = [...s.feed(`${'x'.repeat(30_000)} https://example.com/end\r\n`), ...s.flush()].map(at)
    expect(found).toEqual(['url:https://example.com/end'])
    // A relative path deeper than the limit is not matched as one path from its start.
    const deep = `${'d/'.repeat(40)}a.png`
    expect(scanAll([`${deep}\r\n`]).every((k) => !k.includes('d/'.repeat(40)))).toBe(true)
  })

  it('still finds ordinary relative paths', () => {
    expect(scanAll(['wrote ../../out/shots/a.png and ./b.png and dev/results/x/01-list.png\r\n']).length).toBe(3)
  })
})

describe('memory (Review #6449 K4)', () => {
  // A listed item was a piece of the output chunk it came from and kept the whole chunk alive:
  // 500 items from 64 K chunks held 65.8 MB for one lane.
  it('500 items read from 64 K chunks keep well under 1 MB', async () => {
    const node = 'node:'
    const v8 = await import(/* @vite-ignore */ `${node}v8`) as { setFlagsFromString(f: string): void }
    const vm = await import(/* @vite-ignore */ `${node}vm`) as { runInNewContext(code: string): () => void }
    v8.setFlagsFromString('--expose-gc')
    const gc = vm.runInNewContext('gc')
    const heap = () => { gc(); gc(); return (globalThis as unknown as { process: { memoryUsage(): { heapUsed: number } } }).process.memoryUsage().heapUsed }
    const store = createLaneLinkStore()
    const s = createOutputScanner(120)
    const filler = Array.from({ length: 800 }, (_, i) => `line ${i} of ordinary build output with no address in it, padded to a usual width ....\r\n`).join('')
    expect(filler.length).toBeGreaterThan(64_000)
    const before = heap()
    for (let i = 0; i < 500; i++) {
      // A new string each time, as each chunk from the lane is.
      const chunk = `${filler}Preview ${i}: https://example.com/builds/${i}/report.html and /tmp/shots/build-${i}/screen.png\r\n`
      store.add(s.feed(chunk), '/w', 1000 + i)
    }
    const kept = heap() - before
    console.log(`500 items from 64 K chunks keep ${(kept / 1024).toFixed(0)} KB`)
    expect(store.list()).toHaveLength(500)
    expect(kept).toBeLessThan(1024 * 1024)
    // 32 MB of text is read: slow when the whole suite runs beside it.
  }, 30_000)
})

describe('which image files are read without asking (Review #6449 K5)', () => {
  const lane = ['/Users/me/proj', '/Users/me/.operator/worktrees/proj-1a2b']
  it('inside the lane\'s folders or a temporary folder: yes', () => {
    for (const p of ['/Users/me/proj/a.png', '/Users/me/proj/dev/shots/a.png', '/Users/me/.operator/worktrees/proj-1a2b/a.png', '/tmp/a.png', '/private/tmp/s/a.png', '/var/folders/ab/cd/T/a.png', '/private/var/folders/ab/cd/T/a.png']) {
      expect(mayPreviewUnasked(p, lane), p).toBe(true)
    }
  })
  it('anywhere else: no, however the path is spelled', () => {
    for (const p of ['/Users/me/Documents/a.png', '/Users/me/.ssh/a.png', '/Users/me/proj-other/a.png', '/Users/me/proj/../.ssh/a.png', '/tmp/../Users/me/Desktop/a.png', '/private/etc/a.png', '/a.png', '/Users/me/projx.png']) {
      expect(mayPreviewUnasked(p, lane), p).toBe(false)
    }
    expect(mayPreviewUnasked('/Users/me/proj/a.png', [null, undefined, '', '/'])).toBe(false)
  })
  it('a lane in a temporary folder spelled either way', () => {
    expect(mayPreviewUnasked('/private/tmp/w/a.png', ['/tmp/w'])).toBe(true)
  })
})

describe('escape sequences', () => {
  it('takes an OSC 8 hyperlink from its address, not from its text', () => {
    const link = (uri: string, text: string) => `${ESC}]8;;${uri}${ESC}\\${text}${ESC}]8;;${ESC}\\`
    expect(scanAll([`a ${link('https://example.com/full/address', 'https://example.com/fu…')} b ${link('file:///tmp/x/y.png', 'y.png')} c\n`]))
      .toEqual(['url:https://example.com/full/address', 'image:/tmp/x/y.png'])
  })

  it('an OSC 8 hyperlink that is never closed does not hide the output after it', () => {
    const rows = Array.from({ length: 12 }, (_, i) => `row ${i}\n`).join('')
    expect(scanAll([`${ESC}]8;;https://example.com/a\x07text\n${rows}then http://localhost:3000/late\n`]))
      .toEqual(['url:https://example.com/a', 'local-url:http://localhost:3000/late'])
  })

  it('cursor-forward is blank space, and colours are nothing', () => {
    expect(scanAll([`[image]${ESC}[2C/tmp/a/b.png${ESC}[3C(1KB)\n`, `${ESC}[38;5;12mhttps://exa${ESC}[0mmple.com/x\n`]))
      .toEqual(['image:/tmp/a/b.png', 'url:https://example.com/x'])
  })

  it('a window title or other string sequence is not scanned', () => {
    expect(scanAll([`${ESC}]0;https://title.example/x\x07${ESC}Phttps://dcs.example/y${ESC}\\real https://example.com/z\n`]))
      .toEqual(['url:https://example.com/z'])
  })
})

describe('the store', () => {
  const url = (u: string): FoundLink => ({ kind: 'target', target: { kind: 'url', url: u }, uri: u })

  it('is newest first, and a repeat moves the item to the top with the latest time', () => {
    const store = createLaneLinkStore()
    store.add([url('https://a.example/'), url('https://b.example/')], null, 1000)
    store.add([url('https://a.example/')], null, 5000)
    expect(store.list().map((i) => [i.key, i.seenAt])).toEqual([['url:https://a.example/', 5000], ['url:https://b.example/', 1000]])
  })

  it('a screen repainted fifty times is the same items, in the same order', () => {
    const store = createLaneLinkStore()
    const s = createOutputScanner()
    const screen = `${ESC}[3A${ESC}[2K[image] /tmp/a/one.png (1KB)\r\n${ESC}[2Khttps://example.com/two\r\n${ESC}[2Khttp://localhost:5173/\r\n`
    for (let i = 0; i < 50; i++) store.add(s.feed(screen), '/w', 1000 + i)
    expect(store.list().map((i) => i.key)).toEqual(['url:http://localhost:5173/', 'url:https://example.com/two', 'image:/tmp/a/one.png'])
  })

  it('says nothing changed when the newest item is printed again within the minute', () => {
    const store = createLaneLinkStore()
    expect(store.add([url('https://a.example/')], null, 60_000)).toBe(true)
    expect(store.add([url('https://a.example/')], null, 60_500)).toBe(false)
    expect(store.add([url('https://a.example/')], null, 120_000)).toBe(true)
  })

  it(`keeps ${LANE_LINKS_MAX} items and drops the ones printed longest ago`, () => {
    const store = createLaneLinkStore()
    store.add(Array.from({ length: LANE_LINKS_MAX + 25 }, (_, i) => url(`https://example.com/${i}`)), null, 1)
    expect(store.list()).toHaveLength(LANE_LINKS_MAX)
    expect(store.dropped()).toBe(25)
    expect(store.list()[0].key).toBe(`url:https://example.com/${LANE_LINKS_MAX + 24}`)
    expect(store.list()[LANE_LINKS_MAX - 1].key).toBe('url:https://example.com/25')
  })

  it('items from kept output go under the live ones, last printed first, with no time', () => {
    const store = createLaneLinkStore()
    store.add([url('https://live.example/')], null, 9000)
    store.addOlder([url('https://old.example/1'), url('https://old.example/2'), url('https://live.example/'), url('https://old.example/1')], null)
    expect(store.list().map((i) => [i.key, i.seenAt])).toEqual([
      ['url:https://live.example/', 9000], ['url:https://old.example/1', null], ['url:https://old.example/2', null],
    ])
  })
})

describe('cost', () => {
  // The collector spreads this over turns of a few milliseconds; the bounds here only catch a
  // rule that has become several times slower. They are on CPU TIME, not on the clock: on a
  // busy machine the clock counts the time this process waited for a core, and the same test
  // with a four second limit on the clock failed at 4.2 and 4.4 s with a load of 50 (Review
  // #6460 S1). vitest runs each test file in a process of its own, so the process's CPU time
  // is this test's. Two bounds, because each misses what the other catches:
  //   - CPU time for 2 MB with an address and an image on every line. Measured here 0.18 to
  //     0.38 s (5 to 11 MB/s), quiet and with 40 busy processes; the limit is 2 s.
  //   - that time against the same lines without the address and the image, read the same way
  //     in the same run, which does not depend on the machine's speed. Measured 10 to 18
  //     times; the limit is 40. A rule for addresses that costs three times more still passes; one that costs
  //     five times more fails (measured by Review #6469: ratio 47.6).
  const cpuMs = (run: () => void): number => {
    const proc = (globalThis as unknown as { process: { cpuUsage(from?: { user: number; system: number }): { user: number; system: number } } }).process
    let best = Infinity
    for (let i = 0; i < 3; i++) {
      const from = proc.cpuUsage()
      run()
      const used = proc.cpuUsage(from)
      best = Math.min(best, (used.user + used.system) / 1000)
    }
    return best
  }
  const twoMegabytes = (line: (i: number) => string) => {
    let text = ''
    for (let i = 0; text.length < 2 * 1024 * 1024; i++) text += line(i)
    return text
  }
  const read = (text: string) => {
    const s = createOutputScanner(120)
    let n = 0
    for (let i = 0; i < text.length; i += 4096) n += s.feed(text.slice(i, i + 4096)).length
    return n
  }

  it('reads 2 MB of output with a link and an image on every line in little CPU time', () => {
    const start = (i: number) => `${ESC}[2K${ESC}[32m✓${ESC}[0m built step ${i} in 12ms, see `
    const withLinks = twoMegabytes((i) => `${start(i)}https://example.com/build/${i} and /tmp/out/shot-${i}.png (12.5KB)${' '.repeat(90)}\r\n`)
    const without = twoMegabytes((i) => `${start(i)}the build log of step ${i} and the shot of step ${i} (12.5KB)${' '.repeat(90)}\r\n`)
    expect(read(withLinks)).toBeGreaterThan(20_000)
    expect(read(without)).toBe(0)
    const base = cpuMs(() => { read(without) })
    const ms = cpuMs(() => { read(withLinks) })
    expect(ms, 'CPU time, ms').toBeLessThan(2000)
    expect(ms / Math.max(base, 1), 'against the same output without addresses').toBeLessThan(40)
  }, 30_000)

  it('a long line with no link costs little', () => {
    const s = createOutputScanner()
    const t0 = performance.now()
    s.feed(`${'(/a'.repeat(8000)}\n${'x'.repeat(200_000)}\n`)
    expect(performance.now() - t0).toBeLessThan(500)
  })
})
