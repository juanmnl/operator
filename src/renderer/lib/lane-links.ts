// The links and images a lane's terminal has printed, for the side panel's Artifacts tab. Pure: the
// scanner reads output text, the store keeps what it found. lib/lane-links-collector feeds them
// from the lane's output as it arrives; components/session/ArtifactsPanel shows the result.
//
// WHY THE OUTPUT AND NOT THE xterm BUFFER. Rows go missing from scrollback: Claude Code repaints
// the screen in place, and a lane's buffer is trimmed to 2,000 lines when it is left
// (dev/results/terminal-rows-replaced-and-scrollback-2026-12-30.md). A link that was printed can
// no longer be in the buffer, so the list is built from the text the lane wrote.
//
// WHAT IS A LINK is decided by lib/terminal-links (`findLinksInText`, `classifyLink`), the rules
// the terminal itself uses for hover and click. Two things are added here, because the output is
// not the screen:
//
//   - an OSC 8 hyperlink carries its address whole, whatever the visible text is and however it
//     is wrapped, so the address is taken from the sequence and the visible text is not scanned;
//   - a RELATIVE image path (`dev/shots/a.png`, `./a.png`) is found and resolved against the
//     lane's folder. The terminal does not link these; the list does, and says when the file is
//     not there.
//
// THE TEXT ARRIVES IN PIECES AND IS REDRAWN. The scanner is fed chunk by chunk and keeps the
// unfinished line and any unfinished escape sequence between chunks, so an address cut by a chunk
// boundary is read whole. A row that a TUI wrapped at a space inside an image path is joined to
// the next row before it is read.
//
// AN ADDRESS AT THE RIGHT EDGE MAY CONTINUE ON THE NEXT ROW, OR MAY NOT (Review #6449 K2). Word
// wrap and a hard wrap look the same from here: `…/pull/123` at the edge, then `in` on the next
// row. So the address as it stands on its row is ALWAYS listed, and the joined one is listed as
// well only when there is evidence for it: the row ended at exactly the last column, or it ended
// within WRAP_SLACK columns of it and the next row's first word looks like more of an address
// (CONTINUES_ADDRESS_RE). A hard-wrapped address therefore gives two items, the cut one and the
// whole one; an address is never replaced by a guess. Measured in lane-links-wrap.test.ts.
//
// A repaint prints the same address again, and the store keys items by what they point at, so
// that is the same item seen again.
//
// TEXT THAT IS STREAMED IS DRAWN HALF-WRITTEN. Claude Code draws a reply as it arrives: one frame
// shows a long address up to `…/because/it/is/long`, and the next moves the cursor up and writes
// the rows again with more of it (seen with Claude Code 2.1.358, 2026-12-30). Each half-written
// address is a complete hyperlink when it is read.
//
// In the captured sessions this happened only to an address that does not fit on one row: one
// that fits is drawn whole or not at all. So an address can have been half-written only when it
// and the text before it REACHED THE RIGHT EDGE of its row (`FoundLink.edge`). The scanner
// numbers the frames (`FoundLink.frame`), and the store drops a new address that reached the
// edge when a later frame, within STREAM_MS, brings one that it is the beginning of. An address
// that fits on its row is never dropped, so `- http://localhost:5061` then
// `- http://localhost:5061/admin` are both kept (Review #6460 K1; an earlier rule compared the
// text before the two, which is blanks for both in a list, because Claude Code draws the list
// marker one frame earlier and then skips it with a cursor move). The captures and the count are
// in lane-links-captures.test.ts.
//
// AN ADDRESS BEING TYPED IS DRAWN HALF-WRITTEN TOO, and it fits on its row. While a lane works,
// Claude Code redraws the prompt box as the person types, so `> see https://e`, then
// `> see https://example.org/r40/rep`, are each read as an address (Review #6469 M1: 13 pieces from
// one message at 100 ms a key). Claude Code writes the addresses of its replies as hyperlinks and
// the prompt box as plain text, so for PLAIN TEXT ONLY the store also drops a new address when a
// later frame brings a longer one with the SAME TEXT BEFORE IT on its row (`FoundLink.before`).
// Blanks count as the same text: a message that wraps in the prompt box has its second row
// indented, and most of the pieces were read there. A list marker alone does not count, since
// every item of a list has the same one: `- http://localhost:5061` then
// `- http://localhost:5061/admin` are both kept as plain text too.
//
// The cost, all of it in plain text and only when the longer address comes in a later frame
// within STREAM_MS and the shorter one is not drawn again in that frame: a program that prints
// `Local: http://localhost:5061` and then `Local: http://localhost:5061/admin` keeps only the
// longer one, and so does a list whose markers were drawn a frame earlier and skipped with a
// cursor move, which leaves blanks before each address. Claude Code draws its replies' addresses
// as hyperlinks, so its own lists are not affected.
import { classifyLink, findLinksInText, type LinkTarget } from './terminal-links'

/** What the scanner found: where it points, and whether it is a relative path still to resolve. */
export type FoundLink = (
  | { kind: 'target'; target: Exclude<LinkTarget, { kind: 'other' }>; uri: string }
  | { kind: 'relative-image'; path: string; uri: string }
) & {
  /** Read from an unfinished line (`flush`). */
  provisional?: boolean
  /** The shorter address, read from the unfinished line, that this one replaces. */
  replaces?: string
  /** Which drawing of the screen it was read in: the count of upward cursor moves before it. A
   *  TUI that streams text redraws its rows, and each redraw is a later frame. */
  frame?: number
  /** It and the text before it reached the right edge of its row, so it may be one drawing of
   *  an address that was still being written. */
  edge?: boolean
  /** The text before it on its row, for an address read as plain text. Not set for a hyperlink,
   *  whose text is not read, nor for a reading of an unfinished line. */
  before?: string
}

/** The longest unfinished line kept. A longer one is read as it stands and started again. */
export const LINE_MAX = 8192
/** How much of the text before a plain-text address is kept to tell its place. */
const BEFORE_MAX = 64
/** Text before an address that is a list marker alone, which every item of a list shares. */
const LIST_MARKER_RE = /^\s*(?:[-*+•·]|\d{1,3}[.)])\s+$/

/** The longest OSC or other string sequence followed before it is given up as not one. */
const SEQUENCE_MAX = 8192
/** Rows an OSC 8 hyperlink may span before it is taken as never closed. */
const LINK_ROWS_MAX = 8
/** How far short of the terminal's width a row may end and still count as filled by a wrap. A
 *  TUI wraps inside its own margins, so the last columns can be empty. */
const WRAP_SLACK = 4
/** A first word of the next row that prose seldom starts a row with and an address often
 *  continues with: it holds a path or query character, or a dot before a letter or digit. */
const CONTINUES_ADDRESS_RE = /[/?&=%#_~]|\.[A-Za-z0-9]/

const NOT_A_WEB_PATH = '(?<!=["\'`])(?<!\\]\\()(?<!url\\(["\']?)'
/** What a relative path's names may hold: no space, quote, bracket or separator. */
const REL_CHAR = '[^\\s"\'`<>|*\\0:/()\\[\\]{},;=]'
/** The most folders a relative path may name, and the longest name. Without these limits a long
 *  chain of `../` is read again from every `.` in it, which takes time that grows with the
 *  square of its length (Review #6449 K3: 1.4 s for 24,000 characters). */
const REL_DEPTH_MAX = 16
const REL_NAME_MAX = 128
/** A relative path to an image, with a directory and no spaces: `dev/shots/a.png`, `./a.png`,
 *  `../out/a.png`. It starts where an absolute path may start (lib/terminal-links) and ends by
 *  the same rule. `~/…` and a bare file name are not matched. */
const RELATIVE_IMAGE_RE = new RegExp(
  `(?<=^|[\\s"'\`(\\[<=])${NOT_A_WEB_PATH}`
  + `(?:\\.{1,2}/(?:\\.\\./){0,${REL_DEPTH_MAX}}(?:${REL_CHAR}{1,${REL_NAME_MAX}}/){0,${REL_DEPTH_MAX}}|(?:[A-Za-z0-9_@+-]${REL_CHAR}{0,${REL_NAME_MAX - 1}}/){1,${REL_DEPTH_MAX}})`
  + `${REL_CHAR}{1,${REL_NAME_MAX}}\\.(?:png|jpe?g|gif|webp|svg)(?![A-Za-z0-9_/-]|\\.[A-Za-z0-9])`,
  'gi',
)
/** A diff header names files as `a/…` and `b/…`, which are not folders of the lane. */
const DIFF_HEADER_RE = /^\s*(?:diff --git |--- a\/|\+\+\+ b\/)/
/** The start of an absolute path that runs to the end of the text with no image extension yet. */
const OPEN_PATH_RE = /(?:^|[\s"'`(\[<=])(\/(?!\/)[^\s"'`<>|*\0/]{1,255}\/[^"'`<>|*\0]{0,1024})$/

/** Columns a string takes in a terminal, near enough to tell a filled row: wide East Asian and
 *  emoji characters count two. */
function cellWidth(s: string): number {
  if (!/[^\x00-\x7f]/.test(s)) return s.length
  let w = 0
  for (const ch of s) {
    const c = ch.codePointAt(0)!
    w += (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3)
      || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60)
      || (c >= 0x1f300 && c <= 0x1faff) ? 2 : 1
  }
  return w
}

/** Every link in one line of text: what lib/terminal-links finds, then relative image paths in
 *  the text those left free. */
export function findLaneLinksInText(text: string): { start: number; end: number; found: FoundLink }[] {
  const out: { start: number; end: number; found: FoundLink }[] = []
  // Most output has neither: nothing more is run on it.
  const imageName = /\.(?:png|jpe?g|gif|webp|svg)/i.test(text)
  if (!imageName && !text.includes('://')) return out
  for (const l of findLinksInText(text)) {
    if (l.target.kind === 'other') continue
    out.push({ start: l.start, end: l.end, found: { kind: 'target', target: l.target, uri: l.uri } })
  }
  if (imageName && !DIFF_HEADER_RE.test(text)) {
    const taken = [...out]
    for (const m of text.matchAll(RELATIVE_IMAGE_RE)) {
      const start = m.index, end = start + m[0].length
      if (taken.some((l) => start < l.end && end > l.start)) continue
      // Text that runs on from a URL is the rest of that address (lib/terminal-links).
      if (taken.some((l) => l.end <= start && !/\s/.test(text.slice(l.end, start)))) continue
      out.push({ start, end, found: { kind: 'relative-image', path: m[0], uri: m[0] } })
    }
  }
  return out.sort((a, b) => a.start - b.start)
}

type Mode = 'text' | 'esc' | 'csi' | 'osc' | 'osc-esc' | 'str' | 'str-esc' | 'skip1'

export interface OutputScanner {
  /** Read the next piece of output. Returns what was found in the lines it completed. */
  feed(text: string): FoundLink[]
  /** Read the unfinished line as it stands, for output that has gone quiet. What it returns is
   *  marked provisional: when the line is finished and an address turns out longer, the longer
   *  one is returned with `replaces` naming the short one. */
  flush(): FoundLink[]
  /** The terminal's width in columns, or 0 when not known (rows are then never joined). */
  setCols(cols: number): void
}

/** Reads a terminal's output as text and returns the links in it. Holds the unfinished line and
 *  escape sequence between calls. It is not a terminal: it does not place text on a screen. Text
 *  is read in the order it was written, and any sequence that moves the cursor to another row
 *  ends the line being read. */
export function createOutputScanner(initialCols = 0): OutputScanner {
  let cols = initialCols
  let mode: Mode = 'text'
  let seq = ''
  let strLen = 0
  let line = ''
  /** A carriage return was read and the character after it is not known yet. */
  let cr = false
  /** Inside an OSC 8 hyperlink: its visible text is not scanned, only measured. `width` is the
   *  columns of it on this row; the address is returned once, when the hyperlink closes or its
   *  row ends, so that it can say whether it reached the right edge. */
  let link: { uri: string; width: number; returned: boolean } | null = null
  /** Rows ended since the hyperlink was opened. */
  let linkRows = 0
  /** The tail of the rows before this one, when the last of them filled the width and ended
   *  inside an address: from the start of that address. The next row is joined to it. */
  let pending: string | null = null
  /** The address `pending` starts with, already returned as it stood on its row. The joined
   *  text is not returned again when it reads the same. */
  let listed: string | null = null
  /** The row before was wrapped at a space: the join puts the space back. */
  let pendingSpace = false
  /** The columns the row before left empty. A row wrapped at a space left less room than the
   *  next row's first word needs; when that word would have fitted, the row simply ended. */
  let pendingRoom = 0
  /** The row that `listed` ended filled the width to the last column. */
  let pendingExact = false
  /** Addresses returned by `flush` for the line still being read, by where they start. */
  let provisional = new Map<number, string>()
  let out: FoundLink[] = []
  let frame = 0

  /** Whether text that ends at `width` columns reached the right edge of the row. */
  const atEdge = (width: number) => cols > 0 && width >= cols - WRAP_SLACK
  /** Return the open hyperlink's address, once. */
  const returnLink = () => {
    if (!link || link.returned) return
    link.returned = true
    const target = classifyLink(link.uri)
    if (target.kind !== 'other') out.push({ kind: 'target', target, uri: link.uri, frame, edge: atEdge(cellWidth(line) + link.width) })
  }

  /** The links of `text`, where `text` is `pending` joined to a row. */
  const scan = (row: string, final: boolean, mayContinue = true): void => {
    const firstWord = /^\s*(\S*)/.exec(row)![1]
    if (pending !== null && pendingSpace && cellWidth(firstWord) + 1 <= pendingRoom) pending = null
    // An address at the end of the row before is read again joined to this row only with evidence
    // that it continues here.
    if (pending !== null && listed !== null && !pendingExact && !CONTINUES_ADDRESS_RE.test(firstWord)) pending = null
    const joined = pending !== null
    const already = joined ? listed : null
    const rest = joined ? row.replace(/^\s+/, '') : row
    const text = joined ? pending + (pendingSpace ? ' ' : '') + rest : row
    const carried = text.length - rest.length
    // Measured once for a row: a row with a character outside ASCII is walked to be measured.
    const rowWidth = cols > 0 ? cellWidth(row) : 0
    const endsInText = rowWidth > 0 && !/\s$/.test(row)
    const rowAtEdge = endsInText && atEdge(rowWidth)
    const links = findLaneLinksInText(text)
    // Reached the right edge: it began on the row before, or it ends this row at the edge.
    for (const l of links) {
      l.found.frame = frame
      l.found.edge = l.start < carried || (rowAtEdge && l.end === text.length)
      l.found.before = text.slice(Math.max(0, l.start - BEFORE_MAX), l.start)
    }
    // Does this row end inside an address that the next row may continue?
    const width = mayContinue ? rowWidth : 0
    const filled = endsInText && width >= cols - WRAP_SLACK && width <= cols
    const last = links[links.length - 1]
    const dangling = filled && last && last.end === text.length ? last : null
    // An image path with no extension yet, at the end of a row that was cut at the width, or
    // that may have been wrapped at a space (decided when the next row is read).
    const cut = filled || (width > 0 && width < cols)
    // Only in what follows the last complete address: a path that already ended is not open.
    const open = cut && !dangling ? OPEN_PATH_RE.exec(last ? text.slice(last.end) : text) : null
    for (const l of links) {
      const was = provisional.get(l.start)
      const found: FoundLink = final ? l.found : { ...l.found, provisional: true, before: undefined }
      if (final && was !== undefined && was !== l.found.uri && l.found.uri.startsWith(was)) found.replaces = was
      // The joined text begins with the address already listed above: not listed twice.
      if (joined && already !== null && l.start === 0 && l.found.uri === already) continue
      out.push(found)
    }
    if (!final) {
      for (const l of links) provisional.set(l.start, l.found.uri)
      return
    }
    provisional = new Map()
    if (dangling) {
      pending = text.slice(dangling.start, dangling.start + LINE_MAX)
      pendingSpace = false
      pendingExact = width === cols
      listed = dangling.found.uri
    } else if (open) {
      pending = open[1].slice(0, LINE_MAX)
      pendingSpace = !filled
      pendingRoom = cols - width
      listed = null
    } else {
      pending = null
      listed = null
    }
  }

  const endLine = () => {
    returnLink()
    if (line || pending !== null) scan(line, true)
    line = ''
    if (link) link.width = 0
    // A hyperlink that was never closed must not hide the rest of the output.
    if (link && ++linkRows > LINK_ROWS_MAX) link = null
  }
  /** End the line where the cursor leaves the row: what is written next does not continue it.
   *  `up`: the cursor went up or to a set place, which is a new drawing of the screen. */
  const breakRow = (up = false) => {
    returnLink()
    if (line || pending !== null) scan(line, true, false)
    line = ''
    if (link) link.width = 0
    pending = null
    listed = null
    if (up) frame++
  }
  const put = (s: string) => {
    if (link) { link.width += cellWidth(s); return }
    // The limit is checked before text is added, so no line longer than LINE_MAX is ever read.
    let rest = s
    while (line.length + rest.length > LINE_MAX) {
      const room = LINE_MAX - line.length
      line += rest.slice(0, room)
      rest = rest.slice(room)
      endLine()
    }
    line += rest
  }

  const csi = (final: string, params: string) => {
    switch (final) {
      // Cursor forward: a TUI writes blanks this way.
      case 'C': put(' '.repeat(Math.min(Math.max(parseInt(params, 10) || 1, 1), 200))); break
      // Anything that puts the cursor on another row or column, clears the screen or scrolls it:
      // the text after it is not the continuation of the text before.
      // Up or down in the same column: the row ends, and the next text starts at that column.
      case 'A': case 'B': {
        const column = Math.min(cellWidth(line) + (link?.width ?? 0), 400)
        breakRow(final === 'A')
        if (column) put(' '.repeat(column))
        break
      }
      case 'F': case 'H': case 'f': case 'd': case 'J': case 'u':
        breakRow(true); break
      // Set the column. Claude Code writes every space between words this way (`ESC[77G`, seen
      // with 2.1.358, 2026-12-30): a column to the right of the text is blanks, and one inside
      // the text is a rewrite of the row.
      case 'G': case '`': {
        const gap = Math.max(parseInt(params, 10) || 1, 1) - 1 - cellWidth(line) - (link?.width ?? 0)
        if (gap >= 0) put(' '.repeat(Math.min(gap, 400)))
        else breakRow()
        break
      }
      case 'D': case 'E': case 'S': case 'T': case 'L': case 'M': case 'r':
        breakRow(); break
      case 'h': case 'l':
        if (/\?(?:1049|1047|47)\b/.test(params)) breakRow(true)
        break
      default: break
    }
  }

  const oscEnd = () => {
    if (seq.startsWith('8;')) {
      const uri = seq.slice(seq.indexOf(';', 2) + 1)
      returnLink()
      // A separator as wide as the hyperlink's text, so the text before it and the text after it
      // are not read as one and the columns after it are still right.
      const width = link?.width ?? 0
      link = null
      put(' '.repeat(Math.min(Math.max(width, 1), 400)))
      if (uri) { link = { uri, width: 0, returned: false }; linkRows = 0 }
    }
    seq = ''
    mode = 'text'
  }

  return {
    setCols(c) { cols = c > 0 ? c : 0 },
    feed(text) {
      out = []
      for (let i = 0; i < text.length; i++) {
        const ch = text[i]
        const code = text.charCodeAt(i)
        switch (mode) {
          case 'text': {
            if (cr) {
              // CR CR LF, which a pty writes for a row that ends in CR LF, is one line end.
              if (ch === '\r') break
              cr = false
              // CR LF is a new line; a lone CR goes back to the row's start to write over it.
              endLine()
              if (ch === '\n') break
            }
            if (ch === '\x1b') { mode = 'esc'; break }
            if (ch === '\n') { endLine(); break }
            if (ch === '\r') { cr = true; break }
            if (ch === '\t') { put(' '); break }
            if (ch === '\b') { if (!link) line = line.slice(0, -1); break }
            if (code < 0x20 || code === 0x7f) break
            // A run of ordinary text is taken in one piece.
            let j = i + 1
            while (j < text.length) {
              const c = text.charCodeAt(j)
              if (c < 0x20 || c === 0x7f) break
              j++
            }
            put(text.slice(i, j))
            i = j - 1
            break
          }
          case 'esc':
            if (ch === '[') { mode = 'csi'; seq = '' }
            else if (ch === ']') { mode = 'osc'; seq = '' }
            else if (ch === 'P' || ch === 'X' || ch === '^' || ch === '_') { mode = 'str'; strLen = 0 }
            else if ('()*+#% '.includes(ch)) mode = 'skip1'
            else {
              // Index, next line, reverse index, restore cursor: the cursor leaves the row.
              if (ch === 'D' || ch === 'E' || ch === 'M' || ch === '8') breakRow(ch === 'M' || ch === '8')
              mode = 'text'
            }
            break
          case 'skip1': mode = 'text'; break
          case 'csi':
            if (code >= 0x40 && code <= 0x7e) { csi(ch, seq); seq = ''; mode = 'text' }
            else if (seq.length > 64 || code < 0x20) { seq = ''; mode = 'text' }
            else seq += ch
            break
          case 'osc':
            if (ch === '\x07') oscEnd()
            else if (ch === '\x1b') mode = 'osc-esc'
            else if (seq.length >= SEQUENCE_MAX) { seq = ''; mode = 'text' }
            else seq += ch
            break
          case 'osc-esc':
            if (ch === '\\') oscEnd()
            else { seq = ''; mode = 'text'; i-- }
            break
          case 'str':
            if (ch === '\x07') mode = 'text'
            else if (ch === '\x1b') mode = 'str-esc'
            else if (++strLen >= SEQUENCE_MAX) mode = 'text'
            break
          case 'str-esc':
            mode = 'text'
            if (ch !== '\\') i--
            break
        }
      }
      return out
    },
    flush() {
      out = []
      if (line) scan(line, false)
      return out
    },
  }
}

// --- the store ------------------------------------------------------------------------------------

/** One row of the list. */
export interface LaneLink {
  /** What it points at: `image:<absolute path>` or `url:<address>`. Repeats share it. */
  key: string
  kind: 'image' | 'link'
  target: Exclude<LinkTarget, { kind: 'other' }>
  /** When it was last printed, in ms. Null for an item rebuilt from the output main kept: that
   *  output has no times. */
  seenAt: number | null
  /** Read from an unfinished line. Replaced if the line ends in a longer address. */
  provisional?: boolean
}

/** The most items kept for one lane. Past it, the item printed longest ago is dropped. */
export const LANE_LINKS_MAX = 500
/** How long after an address is first seen a longer one may still replace it as half-written. */
export const STREAM_MS = 10_000
/** The same window for kept output, which has no times: in frames. */
const STREAM_FRAMES = 600
/** How many newly seen addresses are remembered as candidates. */
const FRESH_MAX = 32

/** `rel` against the folder `cwd`, with `.` and `..` resolved. Never leaves `/`. */
export function resolveAgainst(cwd: string, rel: string): string {
  const parts = cwd.split('/').filter(Boolean)
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return `/${parts.join('/')}`
}

/** Folders any program may write to, where reading a file raises no privacy prompt. */
const TEMP_FOLDERS = ['/tmp', '/var/folders', '/var/tmp']
/** `/private/tmp` and `/tmp` are one folder on macOS, and so are the two spellings of `/var`. */
const plain = (path: string) => resolveAgainst('/', path).replace(/^\/private(?=\/(?:tmp|var)(?:\/|$))/, '')

/** Whether an image file may be read for its thumbnail without the user asking (Review #6449
 *  K5): only inside the lane's folders (its worktree, its project) or under the system's
 *  temporary folders. A path the terminal printed can point anywhere, and a relative one can
 *  climb out of the lane's folder with `..`; reading a file in a protected folder (Documents,
 *  Desktop, another app's data) can raise a macOS privacy prompt that the user did not cause.
 *  Any other file is read when the user asks for its preview or opens it. */
export function mayPreviewUnasked(path: string, laneFolders: readonly (string | null | undefined)[]): boolean {
  const p = plain(path)
  const under = (folder: string) => folder !== '/' && (p === folder || p.startsWith(`${folder}/`))
  return TEMP_FOLDERS.some(under) || laneFolders.some((f) => !!f && f.startsWith('/') && under(plain(f)))
}

/** The key and target of a found link, or null when a relative path has no folder to resolve
 *  against. */
export function laneLinkOf(found: FoundLink, cwd: string | null): Pick<LaneLink, 'key' | 'kind' | 'target'> | null {
  if (found.kind === 'relative-image') {
    if (!cwd || !cwd.startsWith('/')) return null
    const path = resolveAgainst(cwd, found.path)
    return { key: `image:${path}`, kind: 'image', target: { kind: 'image', path } }
  }
  const t = found.target
  return t.kind === 'image'
    ? { key: `image:${t.path}`, kind: 'image', target: t }
    : { key: `url:${t.url}`, kind: 'link', target: t }
}

export interface LaneLinkStore {
  /** Add what the scanner found, at time `now`. A repeat moves its item to the top. Returns
   *  whether the list changed in a way a reader can see. */
  add(found: readonly FoundLink[], cwd: string | null, now: number): boolean
  /** Add what was found in output kept from before this window was loaded. These go under
   *  everything seen live, in the order they were printed, and have no time. */
  addOlder(found: readonly FoundLink[], cwd: string | null): boolean
  /** Newest first. */
  list(): LaneLink[]
  /** How many items were dropped to stay within LANE_LINKS_MAX. */
  dropped(): number
}

/** A copy that shares no memory with the output it was read from. What the scanner returns are
 *  pieces of the output text, and a piece keeps the whole chunk it was cut from alive: 500 items
 *  from 64 K chunks held 65.8 MB (Review #6449 K4). Everything the store keeps goes through this. */
function own<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function createLaneLinkStore(max = LANE_LINKS_MAX): LaneLinkStore {
  // Oldest first: a Map keeps insertion order, so a repeat is deleted and set again to move it
  // to the end, and the item to drop is the first one. No sorting on the way in.
  let items = new Map<string, LaneLink>()
  /** Addresses first seen a moment ago: the candidates for having been read half-written. */
  let fresh: { key: string; url: string; frame: number; at: number | null; edge: boolean; before: string | null }[] = []
  let newest: string | null = null
  let droppedCount = 0
  let cache: LaneLink[] | null = null

  const trim = () => {
    while (items.size > max) {
      items.delete(items.keys().next().value as string)
      droppedCount++
    }
  }
  /** Remove the short address a longer one replaces, if it is still the unfinished reading. */
  const replaced = (found: FoundLink, cwd: string | null): boolean => {
    if (!found.replaces) return false
    let old: FoundLink | null = null
    if (found.kind === 'relative-image') old = { kind: 'relative-image', path: found.replaces, uri: found.replaces }
    else {
      const target = classifyLink(found.replaces)
      if (target.kind !== 'other') old = { kind: 'target', target, uri: found.replaces }
    }
    const key = old && laneLinkOf(old, cwd)?.key
    return !!key && !!items.get(key)?.provisional && items.delete(key)
  }

  /** Drop the addresses that `l` completes: first seen a moment ago in an earlier frame, the
   *  beginning of this one, and either drawn to the right edge of their row or, as plain text,
   *  drawn after the same text on their row as this one. A hyperlink that fits on its row is never one of
   *  them. One that is printed again later comes back. */
  const completes = (l: Pick<LaneLink, 'key' | 'target'>, f: FoundLink, now: number | null): boolean => {
    const { frame } = f
    if (l.target.kind === 'image' || frame === undefined) return false
    const url = l.target.url
    let any = false
    const placed = f.before !== undefined && !LIST_MARKER_RE.test(f.before)
    fresh = fresh.filter((p) => {
      if (now !== null && p.at !== null ? now - p.at > STREAM_MS : frame - p.frame > STREAM_FRAMES) return false
      const samePlace = placed && p.before === f.before
      if (!(p.edge || samePlace) || p.frame >= frame || p.key === l.key || p.url.length >= url.length || !url.startsWith(p.url)) return true
      if (items.delete(p.key)) any = true
      return false
    })
    return any
  }
  /** Remember a newly seen address as a candidate, or note that a known one was drawn again. */
  const noteSeen = (l: Pick<LaneLink, 'key' | 'target'>, f: FoundLink, now: number | null, isNew: boolean) => {
    if (l.target.kind === 'image' || f.frame === undefined) return
    const was = fresh.find((p) => p.key === l.key)
    // Printed again in this frame: it is still on the screen, so it is not a half-written one.
    if (was) { was.frame = f.frame; was.edge ||= !!f.edge; return }
    if (!isNew) return
    fresh.push(own({ key: l.key, url: l.target.url, frame: f.frame, at: now, edge: !!f.edge, before: f.before ?? null }))
    if (fresh.length > FRESH_MAX) fresh.shift()
  }

  return {
    add(found, cwd, now) {
      let changed = false
      for (const f of found) {
        if (replaced(f, cwd)) changed = true
        const l = laneLinkOf(f, cwd)
        if (!l) continue
        if (completes(l, f, now)) changed = true
        noteSeen(l, f, now, !items.has(l.key))
        const prev = items.get(l.key)
        const provisional = f.provisional && (!prev || prev.provisional) ? true : undefined
        // A repeat of the newest item within the same minute shows nothing new.
        if (!prev || newest !== l.key || prev.seenAt === null || Math.floor(prev.seenAt / 60_000) !== Math.floor(now / 60_000) || prev.provisional !== provisional) changed = true
        // A repeat keeps the strings it has; a new item gets its own copies.
        const kept = prev ? { key: prev.key, kind: prev.kind, target: prev.target } : own(l)
        if (newest !== kept.key) items.delete(kept.key)
        items.set(kept.key, { ...kept, seenAt: now, provisional })
        newest = kept.key
        trim()
      }
      if (changed) cache = null
      return changed
    },
    addOlder(found, cwd) {
      // In the order printed, a repeat counting where it was printed last.
      const older = new Map<string, LaneLink>()
      const live = items
      const liveFresh = fresh
      // The same rule for half-written addresses, by frames, since kept output has no times.
      items = older
      fresh = []
      for (const f of found) {
        const l = laneLinkOf(f, cwd)
        if (!l) continue
        completes(l, f, null)
        noteSeen(l, f, null, !older.has(l.key))
        const kept = older.get(l.key) ?? own(l)
        older.delete(kept.key)
        older.set(kept.key, { key: kept.key, kind: kept.kind, target: kept.target, seenAt: null })
      }
      items = live
      fresh = liveFresh
      for (const key of live.keys()) older.delete(key)
      if (!older.size) return false
      items = new Map([...older, ...items])
      trim()
      cache = null
      return true
    },
    list() {
      cache ??= [...items.values()].reverse()
      return cache
    },
    dropped: () => droppedCount,
  }
}
