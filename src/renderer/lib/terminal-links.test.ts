import { describe, it, expect } from 'vitest'
import {
  classifyLink, linkAction, findLinksInText, IMAGE_PATH_MAX, findLinkAtIndex, findLinkInWrappedRows, findLinksInWrappedRows,
  bufferRangeOf, linkRects, cellAtPoint, pointerKeepsCard, pointerOnLink, placeCard, CARD_MARGIN,
  type TerminalMetrics,
} from './terminal-links'
import type { RowCell } from './terminal'

const cells = (s: string): RowCell[] => [...s].map((chars) => ({ chars, width: 1 }))
const uris = (text: string) => findLinksInText(text).map((l) => l.uri)

describe('classifyLink', () => {
  it('an absolute path with an image extension is a local image', () => {
    for (const ext of ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'PNG', 'JpG']) {
      expect(classifyLink(`/tmp/shots/a.${ext}`)).toEqual({ kind: 'image', path: `/tmp/shots/a.${ext}` })
    }
  })

  it('a path with spaces and parentheses is a local image', () => {
    const path = '/Users/me/Desktop/Screen Shot 2026-12-22 at 10.29.08 (2).png'
    expect(classifyLink(path)).toEqual({ kind: 'image', path })
  })

  it('a file: URL to an image is a local image, with its path decoded', () => {
    expect(classifyLink('file:///tmp/a.png')).toEqual({ kind: 'image', path: '/tmp/a.png' })
    expect(classifyLink('file://localhost/tmp/a.svg')).toEqual({ kind: 'image', path: '/tmp/a.svg' })
    expect(classifyLink('file:///Users/me/Screen%20Shot%20(2).png')).toEqual({ kind: 'image', path: '/Users/me/Screen Shot (2).png' })
  })

  it('a file: URL on another host, to another kind of file or badly encoded is not an image', () => {
    expect(classifyLink('file://fileserver/share/a.png').kind).toBe('other')
    expect(classifyLink('file:///etc/passwd').kind).toBe('other')
    expect(classifyLink('file:///tmp/%E0%A4%A.png').kind).toBe('other')
  })

  it('an absolute path to another kind of file, or a relative path, is not an image', () => {
    expect(classifyLink('/tmp/notes.txt').kind).toBe('other')
    expect(classifyLink('/tmp/a.png.bak').kind).toBe('other')
    expect(classifyLink('shots/a.png').kind).toBe('other')
    expect(classifyLink('~/a.png').kind).toBe('other')
  })

  it('an http(s) URL on localhost or 127.0.0.1 is a local URL', () => {
    for (const url of ['http://localhost:5173/', 'http://localhost:5173/admin?tab=2#x', 'https://localhost/', 'http://127.0.0.1:8080/a.png']) {
      expect(classifyLink(url)).toEqual({ kind: 'local-url', url })
    }
  })

  it('any other http(s) URL is a plain URL, an image address included: nothing remote is previewed', () => {
    for (const url of ['https://example.com/a', 'https://example.com/shot.png', 'http://localhost.example.com/', 'http://192.168.1.4:3000/', 'https://notlocalhost:3000/']) {
      expect(classifyLink(url)).toEqual({ kind: 'url', url })
    }
  })

  it('other schemes are left as they were', () => {
    expect(classifyLink('mailto:a@b.co')).toEqual({ kind: 'other', uri: 'mailto:a@b.co' })
    expect(classifyLink('vscode://file/tmp/a.png').kind).toBe('other')
  })
})

describe('linkAction', () => {
  it('a click opens an image in the side panel and a local URL in the Preview', () => {
    expect(linkAction({ kind: 'image', path: '/a.png' }, false)).toBe('panel-image')
    expect(linkAction({ kind: 'local-url', url: 'http://localhost:1/' }, false)).toBe('preview')
  })

  it('a click on any other URL opens it in the browser, as before', () => {
    expect(linkAction({ kind: 'url', url: 'https://example.com' }, false)).toBe('external')
    expect(linkAction({ kind: 'other', uri: 'mailto:a@b.co' }, false)).toBe('external')
  })

  it('⌘-click always uses the system default', () => {
    expect(linkAction({ kind: 'image', path: '/a.png' }, true)).toBe('system-image')
    expect(linkAction({ kind: 'local-url', url: 'http://localhost:1/' }, true)).toBe('external')
    expect(linkAction({ kind: 'url', url: 'https://example.com' }, true)).toBe('external')
  })
})

describe('findLinksInText', () => {
  it("finds the path in Claude Code's image line, without the size after it", () => {
    expect(uris('[image] /Users/me/shots/login.png (151.2KB)')).toEqual(['/Users/me/shots/login.png'])
  })

  it('keeps spaces and parentheses that are part of the file name', () => {
    expect(uris('[image] /Users/me/Desktop/Screen Shot 2026-12-22 (2).png (1.2MB)')).toEqual(['/Users/me/Desktop/Screen Shot 2026-12-22 (2).png'])
  })

  it('ends at the extension before closing punctuation', () => {
    expect(uris('(see /tmp/a.png)')).toEqual(['/tmp/a.png'])
    expect(uris('saved "/tmp/a b.jpeg".')).toEqual(['/tmp/a b.jpeg'])
    expect(uris('wrote /tmp/a.webp, then stopped')).toEqual(['/tmp/a.webp'])
  })

  it('does not join two paths: a space before a slash starts the next one', () => {
    expect(uris('compare /tmp/a.txt and /tmp/b.png')).toEqual(['/tmp/b.png'])
    expect(uris('/tmp/a.png /tmp/b.gif')).toEqual(['/tmp/a.png', '/tmp/b.gif'])
  })

  it('ignores a path to another kind of file, a longer extension and a relative path', () => {
    expect(uris('edit /tmp/notes.txt')).toEqual([])
    expect(uris('backup at /tmp/a.png.bak')).toEqual([])
    expect(uris('see shots/a.png and ./b.png')).toEqual([])
  })

  // Review #4814 L6: ordinary text became a link that shows "File not found", and with mouse
  // tracking on took the click away from the CLI.
  it('does not take a web-root reference or a slash command for a path: a path has a directory', () => {
    expect(uris('<img src="/logo.png">')).toEqual([])
    expect(uris('see /logo.png')).toEqual([])
    expect(uris('/review the file shot.png')).toEqual([])
    expect(uris('run /compact then open shot.png')).toEqual([])
  })

  it('does not join a path to a later file name across punctuation or another file\'s extension', () => {
    expect(uris('/tmp/a.txt, then shot.png')).toEqual([])
    expect(uris('wrote /tmp/notes.md; see shot.png')).toEqual([])
    expect(uris('in /tmp/out: shot.png')).toEqual([])
    expect(uris('I updated /src/App.tsx and added logo.png')).toEqual([])
    // The image path itself is still found when it comes second.
    expect(uris('/tmp/a.txt, then /tmp/shot.png')).toEqual(['/tmp/shot.png'])
  })

  it('still finds a screenshot name with dots, spaces and parentheses in it', () => {
    const name = '/Users/me/Desktop/Screen Shot 2026-12-22 at 10.29.08 (2).png'
    expect(uris(`[image] ${name} (4.2KB)`)).toEqual([name])
    expect(uris('[image] /Users/me/My Pictures/v1.2 final cut.JPG')).toEqual(['/Users/me/My Pictures/v1.2 final cut.JPG'])
  })

  it('does not take a web path in markup for a local file', () => {
    expect(uris('<img src="/assets/logo.png" />')).toEqual([])
    expect(uris("icon: href='/static/icons/app.svg'")).toEqual([])
    expect(uris('![logo](/assets/logo.png)')).toEqual([])
    expect(uris('background: url(/img/hero.webp);')).toEqual([])
    expect(uris('background: url("/img/hero.webp");')).toEqual([])
    // A quoted or bracketed local path is still one, and so is a flag's value.
    expect(uris('saved "/tmp/out/shot.png"')).toEqual(['/tmp/out/shot.png'])
    expect(uris('(/tmp/out/shot.png)')).toEqual(['/tmp/out/shot.png'])
    expect(uris('--out=/tmp/out/shot.png')).toEqual(['/tmp/out/shot.png'])
  })

  it('does not offer the text after a URL\'s end as a local path', () => {
    expect(uris('https://h.com/a[/b/x.png')).toEqual(['https://h.com/a'])
    expect(uris('https://h.com/a"/b/c/x.png')).toEqual(['https://h.com/a'])
    // After a space it is a separate thing.
    expect(uris('https://h.com/a [/tmp/b/x.png]')).toEqual(['https://h.com/a', '/tmp/b/x.png'])
  })

  // Review #4814 L7: every `/` after an opening mark scanned to the end of the line. 24,000
  // characters of `(/a` took 1.77 s; this line is four times that long, and unbounded it took
  // far longer than the limit here.
  it('is bounded on a long line of repeated path openings', () => {
    // An extension at the end that is not one (`.pngx`), so there is a stretch to search.
    const line = '(/a'.repeat(32_000) + '.pngx'
    const t0 = performance.now()
    expect(findLinksInText(line)).toEqual([])
    // Only the stretch before the extension is searched. Unbounded, a line half this long took
    // two minutes.
    expect(performance.now() - t0).toBeLessThan(1500)
  })

  it('does not search a line that has no image extension on it', () => {
    const line = '(/a'.repeat(64_000)
    const t0 = performance.now()
    expect(findLinksInText(line)).toEqual([])
    expect(performance.now() - t0).toBeLessThan(250)
  })

  it('finds every path on a long line, wherever its stretch starts', () => {
    const filler = 'word '.repeat(700)
    const line = `${filler}/tmp/a/one.png ${filler}"/tmp/b/two.jpg" and /tmp/c/three.gif ${filler}(/tmp/d/four.webp)`
    expect(uris(line)).toEqual(['/tmp/a/one.png', '/tmp/b/two.jpg', '/tmp/c/three.gif', '/tmp/d/four.webp'])
    for (const l of findLinksInText(line)) expect(line.slice(l.start, l.end)).toBe(l.uri)
    // The rules that read text before the path still apply at the start of a stretch.
    expect(uris(`${'x'.repeat(3000)} <img src="/assets/logo.png">`)).toEqual([])
    expect(uris(`${'x'.repeat(3000)} /tmp/notes.txt, then shot.png`)).toEqual([])
  })

  it('does not match a path longer than the cap, and matches one at it', () => {
    const dir = '/tmp/'
    const at = dir + 'a'.repeat(IMAGE_PATH_MAX) + '.png'
    expect(uris(at)).toEqual([at])
    expect(uris(dir + 'a'.repeat(IMAGE_PATH_MAX + 1) + '.png')).toEqual([])
    expect(uris('/' + 'd'.repeat(256) + '/a.png')).toEqual([])
  })

  it('finds http(s) URLs by the terminal rule, and the path inside one is not a second link', () => {
    expect(uris('open https://example.com/img/a.png now')).toEqual(['https://example.com/img/a.png'])
    expect(uris('dev server: http://localhost:5173/admin.')).toEqual(['http://localhost:5173/admin'])
  })

  it('finds a file: URL to an image and no other file: URL', () => {
    expect(uris('at file:///tmp/My%20Shot.png.')).toEqual(['file:///tmp/My%20Shot.png'])
    expect(uris('at file:///etc/hosts')).toEqual([])
  })

  it('classifies what it finds', () => {
    const links = findLinksInText('a /tmp/a.png b http://127.0.0.1:3000/x c https://example.com/y')
    expect(links.map((l) => l.target.kind)).toEqual(['image', 'local-url', 'url'])
  })

  it('findLinkAtIndex gives the link covering an index, and null between links', () => {
    const text = 'x /tmp/a.png y'
    expect(findLinkAtIndex(text, 2)?.uri).toBe('/tmp/a.png')
    expect(findLinkAtIndex(text, 11)?.uri).toBe('/tmp/a.png')
    expect(findLinkAtIndex(text, 12)).toBeNull()
    expect(findLinkAtIndex(text, 0)).toBeNull()
  })
})

describe('links in wrapped rows', () => {
  it('a path that wraps onto the next row is one link, with the cells it covers', () => {
    const rows = [cells('[image] /tmp/sho'), cells('ts/a.png (9KB)  ')]
    const [link] = findLinksInWrappedRows(rows)
    expect(link.uri).toBe('/tmp/shots/a.png')
    expect(link.from).toEqual({ row: 0, col: 8 })
    expect(link.to).toEqual({ row: 1, col: 7 })
    expect(findLinkInWrappedRows(rows, 1, 3)?.uri).toBe('/tmp/shots/a.png')
    expect(findLinkInWrappedRows(rows, 1, 8)).toBeNull()
    expect(findLinkInWrappedRows(rows, 0, 7)).toBeNull()
    // xterm's range: 1-based, both ends inclusive, y counted from the line's first buffer row.
    expect(bufferRangeOf(link, 40)).toEqual({ start: { x: 9, y: 41 }, end: { x: 8, y: 42 } })
  })
})

describe('geometry', () => {
  const m: TerminalMetrics = { cell: { width: 8, height: 16 }, origin: { left: 100, top: 50 }, cols: 80, rows: 24, viewportY: 40 }

  it('gives one box per visible row of a link', () => {
    expect(linkRects({ start: { x: 9, y: 41 }, end: { x: 8, y: 42 } }, m)).toEqual([
      { left: 164, right: 740, top: 50, bottom: 66 },
      { left: 100, right: 164, top: 66, bottom: 82 },
    ])
  })

  it('gives no box for rows scrolled out of the viewport', () => {
    expect(linkRects({ start: { x: 1, y: 10 }, end: { x: 5, y: 10 } }, m)).toEqual([])
    expect(linkRects({ start: { x: 1, y: 65 }, end: { x: 5, y: 65 } }, m)).toEqual([])
  })

  it('maps a pointer to its cell, and to null outside the screen', () => {
    expect(cellAtPoint(100, 50, m)).toEqual({ row: 0, col: 0 })
    expect(cellAtPoint(171, 67, m)).toEqual({ row: 1, col: 8 })
    expect(cellAtPoint(99, 50, m)).toBeNull()
    expect(cellAtPoint(100 + 80 * 8, 50, m)).toBeNull()
  })

  const link = [{ left: 200, right: 400, top: 100, bottom: 116 }]
  // The card's element touches the link's row: its box starts where the link's ends.
  const below = { left: 220, right: 492, top: 116, bottom: 300 }
  const above = { left: 220, right: 492, top: 0, bottom: 100 }

  it('the pointer keeps the card on the link and on the card', () => {
    expect(pointerKeepsCard(300, 108, link, below)).toBe(true)
    expect(pointerKeepsCard(300, 118, link, below)).toBe(true) // just under the link: the card's own gap
    expect(pointerKeepsCard(480, 200, link, below)).toBe(true)
    expect(pointerKeepsCard(300, 98, link, above)).toBe(true)
    expect(pointerKeepsCard(300, 50, link, above)).toBe(true)
  })

  it('anywhere else the pointer has left', () => {
    expect(pointerKeepsCard(300, 90, link, below)).toBe(false) // the row above the link
    expect(pointerKeepsCard(150, 108, link, below)).toBe(false) // left of the link, same row
    expect(pointerKeepsCard(210, 119, link, below)).toBe(false) // the next terminal row, beside the card
    expect(pointerKeepsCard(300, 310, link, below)).toBe(false) // under the card
    expect(pointerKeepsCard(300, 130, link, above)).toBe(false) // under the link, card above
  })

  it('before the card has laid out, only the link keeps it', () => {
    expect(pointerKeepsCard(300, 108, link, null)).toBe(true)
    expect(pointerKeepsCard(300, 130, link, null)).toBe(false)
    expect(pointerOnLink(300, 108, link)).toBe(true)
    expect(pointerOnLink(300, 130, link)).toBe(false)
  })

  it('places the card touching the link, under it and near the pointer', () => {
    expect(placeCard(link[0], 300, { width: 272, height: 180 }, { width: 1200, height: 800 })).toEqual({ left: 276, top: 116 })
  })

  it('never starts the card left of the link, and keeps it inside the window', () => {
    expect(placeCard(link[0], 205, { width: 272, height: 180 }, { width: 1200, height: 800 }).left).toBe(200)
    expect(placeCard(link[0], 390, { width: 272, height: 180 }, { width: 500, height: 800 }).left).toBe(500 - 272 - CARD_MARGIN)
  })

  it('goes above the link when there is no room below', () => {
    const low = { left: 200, right: 400, top: 700, bottom: 716 }
    expect(placeCard(low, 300, { width: 272, height: 180 }, { width: 1200, height: 800 }).top).toBe(700 - 180)
  })
})
