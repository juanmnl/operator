// Links in the lane terminal: what a link is, what a click on it does, and the geometry the hover
// card needs. Pure, so the rules are tested without xterm (terminal-links.test.ts). TerminalPane
// wires them to xterm; lib/terminal-link-card holds the card's state.
//
// THREE KINDS OF LINK GET DIFFERENT TREATMENT:
//   - a local image file (absolute path or `file:` URL ending in an image extension): hover shows
//     a thumbnail, a click opens it in the side panel;
//   - an http(s) URL on localhost or 127.0.0.1: a click opens it in the side panel's Preview tab;
//   - any other http(s) URL: a click opens it in the browser, as before.
// ⌘-click always uses the system default: the browser for a URL, the system viewer for an image.
import type { IBuffer } from '@xterm/xterm'
import { imageExtensionOf } from '../../shared/image-preview'
import { LINK_RE, NOT_URL, NOT_LAST, wrappedLineText, type RowCell } from './terminal'

export type LinkTarget =
  /** A local image file, by absolute path. */
  | { kind: 'image'; path: string }
  /** An http(s) URL served from this machine. */
  | { kind: 'local-url'; url: string }
  /** Any other http(s) URL. */
  | { kind: 'url'; url: string }
  /** Anything else an OSC 8 link can carry (mailto:, a `file:` URL that is not an image, …). */
  | { kind: 'other'; uri: string }

/** An absolute path that ends in an image extension. */
export function isImagePath(path: string): boolean {
  return path.startsWith('/') && !path.includes('\0') && imageExtensionOf(path) !== null
}

/** The local path a `file:` URL names, or null: another host, or an encoding that does not decode. */
function fileUrlPath(uri: string): string | null {
  try {
    const u = new URL(uri)
    if (u.protocol !== 'file:' || (u.hostname !== '' && u.hostname !== 'localhost')) return null
    return decodeURIComponent(u.pathname)
  } catch {
    return null
  }
}

/** What a link's text points at. */
export function classifyLink(uri: string): LinkTarget {
  const s = uri.trim()
  if (s.startsWith('/')) return isImagePath(s) ? { kind: 'image', path: s } : { kind: 'other', uri: s }
  if (/^file:/i.test(s)) {
    const path = fileUrlPath(s)
    return path && isImagePath(path) ? { kind: 'image', path } : { kind: 'other', uri: s }
  }
  if (/^https?:\/\//i.test(s)) {
    try {
      const host = new URL(s).hostname
      if (host === 'localhost' || host === '127.0.0.1') return { kind: 'local-url', url: s }
    } catch { /* not parseable: the browser decides, as before */ }
    return { kind: 'url', url: s }
  }
  return { kind: 'other', uri: s }
}

/** What activating a link does. `system` is ⌘-click, or the card's system action. */
export type LinkAction =
  /** Show the image in the side panel's Image tab. */
  | 'panel-image'
  /** Open the image in the system's default viewer. */
  | 'system-image'
  /** Load the URL in the side panel's Preview tab. */
  | 'preview'
  /** Hand the URL to the system (the default browser for http and https). */
  | 'external'

export function linkAction(target: LinkTarget, system: boolean): LinkAction {
  if (target.kind === 'image') return system ? 'system-image' : 'panel-image'
  if (target.kind === 'local-url') return system ? 'external' : 'preview'
  return 'external'
}

// --- Finding links in a line of text --------------------------------------------------------------

const URL_BODY = `(?:[^${NOT_URL}]|\\([^${NOT_URL}]*\\))*(?:[^${NOT_URL}${NOT_LAST}]|\\([^${NOT_URL}]*\\))`
/** A `file:` URL, ended by the rule http(s) URLs use (lib/terminal `LINK_RE`). */
const FILE_URL_RE = new RegExp(`file://${URL_BODY}`, 'gi')

// AN ABSOLUTE PATH TO AN IMAGE, in running text. Claude Code prints these bare, as in
// `[image] /Users/me/Screen Shot (2).png (151.2KB)`, so the rule has to allow what a file name
// allows and still stop at the right place:
//
//   - it starts at a `/` that begins the text or follows whitespace or an opening mark
//     (quote, bracket, parenthesis, `=`), and is not `//`, so the path part of an http URL and
//     a `//host` reference are not paths;
//   - it may contain spaces and parentheses, but a space followed by `/` ends it: that is the
//     next path, so "/tmp/a.txt and /tmp/b.png" yields only the second;
//   - it ends at the FIRST image extension that is not followed by more name (a letter, digit,
//     `_`, `-`, `/`, or `.` and a letter), so `shot.png (151.2KB)` and `shot.png.` end at `png`
//     and `shot.png.bak` is not an image path.
//
// ORDINARY TEXT MUST NOT BECOME A LINK (Review #4814 L6). A false link shows "File not found",
// and while the CLI has mouse tracking on it also takes the click away from the CLI. So:
//
//   - the path has a directory: `/logo.png` and `/review the file shot.png` have none and are a
//     web-root reference and a slash command with words after it. The directory's own name has
//     no space, so the words after a slash command are never its file name;
//   - a space ends the path after `,` `;` `:` and after a file extension that starts with a
//     letter, so "/tmp/a.txt, then shot.png" and "/src/App.tsx and logo.png" are not paths. A
//     name like "Screen Shot 2026-12-22 at 10.29.08 (2).png" is: `.08` is not an extension;
//   - a path that is the value of a quoted attribute (`src="/assets/logo.png"`), a markdown
//     link target (`](/assets/logo.png)`) or a CSS `url(/assets/logo.png)` is a web path;
//   - text that continues straight on from a URL's end is not a path (`findLinksInText`).
//
// What this still gets wrong: a sentence with no punctuation and no extension before the image
// name ("/tmp/output folder shot.png" when the file is "/tmp/output") reads as one path.
//
// THE LENGTHS ARE CAPPED (Review #4814 L7). Unbounded, every `/` after an opening mark scanned to
// the end of the line for an extension: 24,000 characters of `(/a` took 1.77 s. A directory name
// is at most 255 characters and the rest of the path at most IMAGE_PATH_MAX. And the rule is run
// only where a path could end: on the stretch of text before each image extension on the line
// (`imagePathMatches`). A line with no image extension is not searched at all, and a long line
// with one costs what that one stretch costs.
const PATH_CHAR = '[^\\s"\'`<>|*\\0]'
const SEGMENT_CHAR = '[^\\s"\'`<>|*\\0/]'
/** The most characters an image path may have after its first directory. macOS's PATH_MAX. */
export const IMAGE_PATH_MAX = 1024
const NOT_A_WEB_PATH = '(?<!=["\'`])(?<!\\]\\()(?<!url\\(["\']?)'
const SPACE_IN_NAME = '(?<![,;:])(?<!\\.[A-Za-z][A-Za-z0-9]{0,5})[^\\S\\r\\n](?![/\\s])'
const IMAGE_PATH_RE = new RegExp(
  `(?<=^|[\\s"'\`(\\[<=])${NOT_A_WEB_PATH}/(?!/)${SEGMENT_CHAR}{1,255}/`
  + `(?:${PATH_CHAR}|${SPACE_IN_NAME}){0,${IMAGE_PATH_MAX}}?`
  + '\\.(?:png|jpe?g|gif|webp|svg)(?![A-Za-z0-9_/-]|\\.[A-Za-z0-9])',
  'gi',
)

/** The longest text an image path can cover: `/`, a directory name, `/`, the rest, the extension. */
const IMAGE_PATH_SPAN = 1 + 255 + 1 + IMAGE_PATH_MAX + 5
/** The most text any lookbehind of IMAGE_PATH_RE reads before the path. */
const LOOKBEHIND = 8

/** Every match of IMAGE_PATH_RE in `text`, found by searching only the stretch before each image
 *  extension. Stretches that touch are searched as one, so no character is searched twice. */
function imagePathMatches(text: string): { index: number; uri: string }[] {
  const out: { index: number; uri: string }[] = []
  // [from, to) ranges a path could lie in, merged where they overlap.
  const ranges: [number, number][] = []
  for (const m of text.matchAll(/\.(?:png|jpe?g|gif|webp|svg)/gi)) {
    const from = Math.max(0, m.index + m[0].length - IMAGE_PATH_SPAN)
    // Two characters past the extension, for the rule about what may follow it.
    const to = Math.min(text.length, m.index + m[0].length + 2)
    const last = ranges[ranges.length - 1]
    if (last && from <= last[1]) last[1] = Math.max(last[1], to)
    else ranges.push([from, to])
  }
  for (const [from, to] of ranges) {
    // With the few characters before the stretch that the lookbehinds read. A match that starts
    // in them is not in this stretch: no path that long ends at this extension.
    const lead = Math.min(from, LOOKBEHIND)
    const piece = text.slice(from - lead, to)
    for (const m of piece.matchAll(IMAGE_PATH_RE)) {
      if (m.index < lead) continue
      out.push({ index: from - lead + m.index, uri: m[0] })
    }
  }
  return out
}

/** A link found in text: the string indices it covers (end exclusive) and what opens. */
export interface TextLink {
  start: number
  end: number
  /** The link's text as written: the URL, or the path. */
  uri: string
  target: LinkTarget
}

/** Every link in a line of text, in order: http(s) URLs, `file:` URLs to images and absolute
 *  image paths. Spans never overlap; a URL wins over a path found inside it. */
export function findLinksInText(text: string): TextLink[] {
  const out: TextLink[] = []
  const free = (start: number, end: number) => out.every((l) => end <= l.start || start >= l.end)
  const take = (start: number, uri: string, keep: (t: LinkTarget) => boolean) => {
    const end = start + uri.length
    if (!free(start, end)) return
    const target = classifyLink(uri)
    if (keep(target)) out.push({ start, end, uri, target })
  }
  const add = (re: RegExp, keep: (t: LinkTarget) => boolean) => {
    for (const m of text.matchAll(re)) take(m.index, m[0], keep)
  }
  add(new RegExp(LINK_RE.source, 'g'), () => true)
  add(FILE_URL_RE, (t) => t.kind === 'image')
  // Text that runs on from the end of a URL with no space is the rest of that address as the
  // writer meant it, not a local path: in `https://h.com/a[/b/x.png` the URL rule stops at `[`,
  // and `/b/x.png` was then offered as a file.
  const urls = [...out]
  const afterUrl = (start: number) => urls.some((l) => l.end <= start && !/\s/.test(text.slice(l.end, start)))
  for (const m of imagePathMatches(text)) {
    if (!afterUrl(m.index)) take(m.index, m.uri, (t) => t.kind === 'image')
  }
  return out.sort((a, b) => a.start - b.start)
}

/** The link whose text covers string index `i`, or null. */
export function findLinkAtIndex(text: string, i: number): TextLink | null {
  return findLinksInText(text).find((l) => i >= l.start && i < l.end) ?? null
}

/** A cell in a wrapped line's rows: 0-based row within the line and 0-based column. */
export interface CellPos { row: number; col: number }
export interface CellLink extends TextLink {
  /** First and last cell of the link, both inclusive. */
  from: CellPos
  to: CellPos
}

/** The links of ONE wrapped line with the cells each covers. `rows` are the line's rows of cells,
 *  top first (see lib/terminal `wrappedLineText` for why a column is not a string index). */
export function findLinksInWrappedRows(rows: readonly (readonly RowCell[])[]): CellLink[] {
  const { text, at } = wrappedLineText(rows)
  const links = findLinksInText(text)
  if (!links.length) return []
  return links.flatMap((l) => {
    let from: CellPos | null = null
    let to: CellPos | null = null
    rows.forEach((cells, row) => {
      cells.forEach((_c, col) => {
        const i = at(row, col)
        if (i < l.start || i >= l.end) return
        if (!from) from = { row, col }
        to = { row, col }
      })
    })
    return from && to ? [{ ...l, from, to }] : []
  })
}

/** The link under the cell (`row`, `col`) of one wrapped line, or null. */
export function findLinkInWrappedRows(rows: readonly (readonly RowCell[])[], row: number, col: number): CellLink | null {
  const before = (a: CellPos, b: CellPos) => a.row < b.row || (a.row === b.row && a.col <= b.col)
  const p = { row, col }
  return findLinksInWrappedRows(rows).find((l) => before(l.from, p) && before(p, l.to)) ?? null
}

// --- xterm's cached row links ---------------------------------------------------------------------

/** xterm caches a row's links while the pointer stays on that row, and drops the cache only when
 *  the pointer reaches another row or the hovered link's own row repaints. A row rewritten under a
 *  resting pointer (a TUI repaints in place) kept its old links: a link in the new text got no
 *  hover and no click until the pointer visited another row (seen in the running app, 2026-12-22).
 *  This forgets the cached row, so the next pointer move asks the link providers again.
 *
 *  IT WRITES TWO PRIVATE FIELDS of xterm's Linkifier, `_activeLine` and `_lastBufferCell`, and
 *  returns false without touching anything when the linkifier is not the shape it expects, so a
 *  pane never breaks over it. A renamed field would bring the defect back silently; the canary in
 *  terminal-activation.test.ts is where that fails. */
export function forgetCachedRowLinks(term: unknown): boolean {
  const linkifier = (term as { _core?: { linkifier?: { _activeLine?: number; _lastBufferCell?: unknown } } })._core?.linkifier
  if (!linkifier || typeof linkifier._activeLine !== 'number') return false
  linkifier._activeLine = -1
  linkifier._lastBufferCell = undefined
  return true
}

// --- Reading xterm's buffer -----------------------------------------------------------------------

/** The rows of the wrapped line that contains buffer line `y` (0-based), top first, and the buffer
 *  line its first row is. Capped like the link addon's 2048-character window. */
export function readWrappedRows(buf: IBuffer, y: number): { rows: RowCell[][]; top: number } | null {
  if (!buf.getLine(y)) return null
  let top = y
  while (top > 0 && y - top < 64 && buf.getLine(top)?.isWrapped) top--
  const rows: RowCell[][] = []
  const cell0 = buf.getNullCell()
  for (let i = top; rows.length < 128; i++) {
    const line = buf.getLine(i)
    if (!line || (i > top && !line.isWrapped)) break
    const cells: RowCell[] = []
    for (let x = 0; x < line.length; x++) {
      const c = line.getCell(x, cell0)
      cells.push({ chars: c?.getChars() ?? '', width: c?.getWidth() ?? 1 })
    }
    rows.push(cells)
  }
  return { rows, top }
}

/** A range in xterm's buffer coordinates: x and y are 1-based, both ends inclusive. */
export interface BufferRange { start: { x: number; y: number }; end: { x: number; y: number } }

/** A link's cells as xterm's buffer range, for a line whose first row is buffer line `top`. */
export function bufferRangeOf(link: CellLink, top: number): BufferRange {
  return {
    start: { x: link.from.col + 1, y: top + link.from.row + 1 },
    end: { x: link.to.col + 1, y: top + link.to.row + 1 },
  }
}

/** The text of the buffer lines a range covers, and where the viewport is. Two readings that
 *  differ mean a redraw changed the link or moved it: the card closes (lib/terminal-link-card). */
export function rangeSnapshot(buf: IBuffer, range: BufferRange): string {
  const lines: string[] = []
  for (let y = range.start.y; y <= range.end.y && lines.length < 128; y++) {
    lines.push(buf.getLine(y - 1)?.translateToString(true) ?? '\0')
  }
  return `${buf.viewportY}|${range.start.x},${range.start.y}-${range.end.x},${range.end.y}|${lines.join('\n')}`
}

// --- Geometry -------------------------------------------------------------------------------------

/** A box in viewport pixels. */
export interface Rect { left: number; top: number; right: number; bottom: number }

/** What turns cells into pixels: the terminal's measured cell box, the screen element's origin,
 *  its size in cells and the buffer line at the top of the viewport. */
export interface TerminalMetrics {
  cell: { width: number; height: number }
  origin: { left: number; top: number }
  cols: number
  rows: number
  viewportY: number
}

/** One box per visible row of a link. Rows scrolled out of the viewport give none. */
export function linkRects(range: BufferRange, m: TerminalMetrics): Rect[] {
  const out: Rect[] = []
  for (let y = range.start.y; y <= range.end.y; y++) {
    const row = y - 1 - m.viewportY
    if (row < 0 || row >= m.rows) continue
    const x0 = y === range.start.y ? range.start.x : 1
    const x1 = y === range.end.y ? range.end.x : m.cols
    out.push({
      left: m.origin.left + (x0 - 1) * m.cell.width,
      right: m.origin.left + x1 * m.cell.width,
      top: m.origin.top + row * m.cell.height,
      bottom: m.origin.top + (row + 1) * m.cell.height,
    })
  }
  return out
}

/** The 0-based viewport cell under a pointer position, or null when it is outside the screen. */
export function cellAtPoint(x: number, y: number, m: TerminalMetrics): { row: number; col: number } | null {
  if (!m.cell.width || !m.cell.height) return null
  const col = Math.floor((x - m.origin.left) / m.cell.width)
  const row = Math.floor((y - m.origin.top) / m.cell.height)
  return col < 0 || row < 0 || col >= m.cols || row >= m.rows ? null : { row, col }
}

const inside = (x: number, y: number, r: Rect, slop: number) =>
  x >= r.left - slop && x <= r.right + slop && y >= r.top - slop && y <= r.bottom + slop

/** Is the pointer still on the link? */
export function pointerOnLink(x: number, y: number, links: readonly Rect[], slop = 1): boolean {
  return links.some((r) => inside(x, y, r, slop))
}

/** Does a pointer at (x, y) keep the card open? It does on the link and on the card's box.
 *  Anywhere else it has left, and the card closes. `card` is the box of the card's ELEMENT, which
 *  starts at the link's row (see CARD_GAP): the pointer goes from the link straight onto it. */
export function pointerKeepsCard(x: number, y: number, links: readonly Rect[], card: Rect | null, slop = 1): boolean {
  return pointerOnLink(x, y, links, slop) || (!!card && inside(x, y, card, slop))
}

/** The space between the link's row and the card's painted surface. It is PART OF THE CARD'S
 *  ELEMENT (transparent padding above and below the surface), not a strip of terminal: that strip
 *  would be the top of the next terminal row, and a link on that row took the hover and closed
 *  this card before the pointer could reach it (seen in the running app, 2026-12-22). */
export const CARD_GAP = 4
/** The least distance the card keeps from the window's edges. */
export const CARD_MARGIN = 8

/** Where the card's element goes: touching the hovered row of the link, under it, starting near
 *  the pointer and kept inside the window; above the row when there is no room below. `card` is
 *  the element's size, its padding included. */
export function placeCard(
  anchor: Rect,
  pointerX: number,
  card: { width: number; height: number },
  viewport: { width: number; height: number },
): { left: number; top: number } {
  const maxLeft = Math.max(CARD_MARGIN, viewport.width - card.width - CARD_MARGIN)
  const left = Math.min(maxLeft, Math.max(CARD_MARGIN, Math.max(anchor.left, pointerX - 24)))
  const below = anchor.bottom
  const fitsBelow = below + card.height <= viewport.height - CARD_MARGIN
  const above = anchor.top - card.height
  const top = fitsBelow || above < CARD_MARGIN ? below : above
  return { left: Math.round(left), top: Math.round(top) }
}
