import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { WorktreeDiff, FileChange } from '../../../shared/types'

// Shared diff renderer: summary bar + per-file collapsible sections with tinted +/− rows.
// Used by DiffPanel (the footer's Review) and LaneDiffPanel (the side panel's Diff tab). The raw
// unified diff is parsed into per-file bodies; noise headers are stripped.
//
// A LARGE DIFF. Only open files have rows. An open file draws PAGE_LINES lines and a button for the
// next ones, a very long line is cut, and "Expand all" is off when it would draw too many rows at
// once. Main limits the text itself (electron/src/main/worktree.ts, `worktreeDiff`).

export interface DiffFile {
  path: string
  lines: string[] // hunk + content lines (preamble headers stripped)
  /** What the stripped preamble said happened, when the hunks can't say it themselves:
   *  a rename, a mode change. Without this a chmod-only or rename-only change parses to a
   *  file section with an empty body. */
  note?: string
}

/** Preamble headers worth nothing on screen — the section header already names the file.
 *  `rename`/`old mode`/`new mode` are handled before this and become a `note` instead. */
const PREAMBLE_NOISE = /^(index |--- |\+\+\+ |new file|deleted file|similarity |dissimilarity )/

/** Split a unified diff into per-file bodies. A file starts at `diff --git`; the **b/** path is
 *  the file name, i.e. what the file is called NOW.
 *
 *  Two things here are load-bearing, and both were found by running this and DiffPanel's
 *  now-deleted second parser over real `git diff` output rather than by reading them:
 *
 *  1. HEADERS ARE ONLY STRIPPED BEFORE THE FIRST HUNK. `---`/`+++` are preamble markers, but
 *     they are also what a removed `-- dashes` and an added `++ pluses` look like once git has
 *     prefixed them. Stripping by prefix anywhere in the file silently deleted those content
 *     lines; the old DiffPanel parser kept them but painted them as muted headers. Neither
 *     showed the change. Past the first `@@`, every line is content.
 *  2. THE PATH IS PARSED WITH `.+`, NOT `\S+`. `a/(\S+) b/\S+` cannot match a path containing a
 *     space — on a real diff of `my file.ts` it fell through to a placeholder, which in
 *     DiffPanel meant the file could be selected but its diff never appeared, permanently. */
export function parseDiff(diff: string): DiffFile[] {
  const out: DiffFile[] = []
  let cur: DiffFile | null = null
  let inHunk = false
  let notes: string[] = []
  let renameFrom = ''
  let oldMode = ''

  const note = (s: string) => { notes.push(s); if (cur) cur.note = notes.join(' · ') }

  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git')) {
      // The same name twice, unless the file was renamed. Cut in the middle, so a name with ` b/`
      // inside it is whole; main writes a renamed one of those as its new name twice.
      const names = line.slice('diff --git '.length)
      const name = names.slice(2, (names.length - 1) / 2)
      const m = names === `a/${name} b/${name}` ? [line, name] : line.match(/^diff --git a\/.+ b\/(.+)$/)
      cur = { path: m ? m[1] : names, lines: [] }
      out.push(cur)
      inHunk = false
      notes = []
      renameFrom = ''
      oldMode = ''
      continue
    }
    if (!cur) continue
    if (line.startsWith('@@')) inHunk = true
    if (!inHunk) {
      // Rescued from the preamble rather than dropped: these say the only thing that happened
      // when there are no hunks at all, and they add what the hunks can't when there are.
      if (line.startsWith('rename from ') || line.startsWith('copy from ')) {
        renameFrom = line.slice(line.indexOf('from ') + 5); continue
      }
      if (line.startsWith('rename to ')) { note(`Renamed from ${renameFrom || '?'}`); continue }
      if (line.startsWith('copy to ')) { note(`Copied from ${renameFrom || '?'}`); continue }
      if (line.startsWith('old mode ')) { oldMode = line.slice(9).trim(); continue }
      if (line.startsWith('new mode ')) { note(`Mode ${oldMode} → ${line.slice(9).trim()}`); continue }
      if (PREAMBLE_NOISE.test(line)) continue
    }
    cur.lines.push(line)
  }
  return out
}

export type DiffLineKind = 'hunk' | 'add' | 'del' | 'context' | 'meta'

/** One diff line, split into its one-character `+`/`−`/space marker and the text after it.
 *
 *  The split exists so a WRAPPED line keeps a hanging indent: the marker sits in its own fixed
 *  column and the text wraps inside the column next to it, so continuation lines start under the
 *  text, not under the `+`, and the marker column stays straight down the file.
 *
 *  Hunk headers (`@@ … @@`) and git's other lines (`\ No newline at end of file`, `Binary files …
 *  differ`) have no marker; their whole line is the text. A line that is empty (a blank context
 *  line with its space trimmed) is context with no text. The text is returned unchanged, tabs and
 *  leading spaces included. */
export function splitDiffLine(line: string): { kind: DiffLineKind; marker: string; text: string } {
  if (line.startsWith('@@')) return { kind: 'hunk', marker: '', text: line }
  if (line === '') return { kind: 'context', marker: ' ', text: '' }
  const c = line[0]
  if (c === '+') return { kind: 'add', marker: '+', text: line.slice(1) }
  if (c === '-') return { kind: 'del', marker: '-', text: line.slice(1) }
  if (c === ' ') return { kind: 'context', marker: ' ', text: line.slice(1) }
  return { kind: 'meta', marker: '', text: line }
}

export const PAGE_LINES = 1000
export const EXPAND_ALL_MAX_LINES = 10_000
const LINE_MAX_CHARS = 2000
/** With `openSmall`, a file starts open while the whole diff is within both. */
export const SMALL_DIFF_FILES = 10
export const SMALL_DIFF_LINES = 500

/** What the user did to the list: which files are open, how many lines of each show, and where it
 *  is scrolled to. The owner keeps it when the body goes away and comes back. */
export interface DiffView { open: ReadonlyMap<string, boolean>; lines: ReadonlyMap<string, number>; scrollTop: number }

/** A new folder listed as one entry counts as the files it holds. */
const countFiles = (files: FileChange[]) => files.reduce((n, f) => n + (f.folderFiles ?? 1), 0)
/** "3 files", or "1000 of 30001 files" when not all are listed. */
export function fileCountText(diff: WorktreeDiff): string {
  const n = countFiles(diff.files)
  return `${n}${diff.moreFiles ? ` of ${n + diff.moreFiles}` : ''} file${n + (diff.moreFiles ?? 0) === 1 ? '' : 's'}`
}

/** `openSmall`: files of a small diff start open. Each file's start is decided once, when it is
 *  first listed, so a diff that grows never closes what is being read. Without it all start closed.
 *  `marks`: say which files have uncommitted changes. */
export const DiffBody = memo(function DiffBody({ diff, compact, openSmall, marks, initialView, onViewChange }: {
  diff: WorktreeDiff; compact?: boolean; openSmall?: boolean; marks?: boolean
  initialView?: DiffView; onViewChange?: (view: DiffView) => void
}) {
  const [open, setOpen] = useState<ReadonlyMap<string, boolean>>(initialView?.open ?? new Map())
  const [shown, setShown] = useState<ReadonlyMap<string, number>>(initialView?.lines ?? new Map())

  const files = diff.files
  const totalAdded = files.reduce((n, f) => n + (f.added || 0), 0)
  const totalRemoved = files.reduce((n, f) => n + (f.removed || 0), 0)
  // Per-file counts by path, to annotate each parsed section header.
  const countByPath = useMemo(() => {
    const m = new Map<string, FileChange>()
    for (const f of files) m.set(f.path, f)
    return m
  }, [files])
  const parsed = useMemo(() => parseDiff(diff.diff ?? ''), [diff.diff])

  const unseen = openSmall ? parsed.filter((f) => !open.has(f.path)) : []
  if (unseen.length) {
    const small = parsed.length <= SMALL_DIFF_FILES && parsed.reduce((n, f) => n + f.lines.length, 0) <= SMALL_DIFF_LINES
    setOpen(new Map([...open, ...unseen.map((f) => [f.path, small] as const)]))
  }

  const toggle = useCallback((p: string) => setOpen((m) => new Map(m).set(p, !m.get(p))), [])
  const showMore = useCallback((p: string) => setShown((m) => new Map(m).set(p, (m.get(p) ?? PAGE_LINES) + PAGE_LINES)), [])
  const setAll = (to: boolean) => setOpen(new Map(parsed.map((f) => [f.path, to])))
  const allExpanded = parsed.length > 0 && parsed.every((f) => open.get(f.path))
  const tooMany = !allExpanded && parsed.reduce((n, f) => n + Math.min(f.lines.length, PAGE_LINES), 0) > EXPAND_ALL_MAX_LINES
  const uncommitted = marks ? countFiles(files.filter((f) => f.uncommitted)) : 0

  const scroller = useRef<HTMLDivElement>(null)
  const scrollTop = useRef(initialView?.scrollTop ?? 0)
  useLayoutEffect(() => { if (scroller.current) scroller.current.scrollTop = scrollTop.current }, [])
  useLayoutEffect(() => { onViewChange?.({ open, lines: shown, scrollTop: scrollTop.current }) }, [open, shown, onViewChange])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* Summary bar */}
      <div style={{
        flexShrink: 0, display: 'flex', alignItems: 'center', gap: 10,
        height: compact ? 26 : 30, padding: '0 14px', boxSizing: 'border-box', borderBottom: '1px solid var(--border)', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--fg-muted)',
      }}>
        <span style={{ fontWeight: 700, color: 'var(--fg)', whiteSpace: 'nowrap' }}>{fileCountText(diff)}</span>
        <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--add-fg)' }}>+{totalAdded}</span>
        <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--del-fg)' }}>−{totalRemoved}</span>
        {uncommitted > 0 && (
          <span data-diff-uncommitted title={`${uncommitted} uncommitted`} style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, whiteSpace: 'nowrap' }}>
            <UncommittedDot /><span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{uncommitted} uncommitted</span>
          </span>
        )}
        <button
          onClick={() => setAll(!allExpanded)}
          disabled={tooMany}
          title={allExpanded ? 'Collapse all files' : tooMany ? 'Too many lines to open at once. Open the files one by\u00a0one.' : 'Expand all files'}
          style={{
            marginLeft: 'auto', flexShrink: 0, fontFamily: 'inherit', fontSize: 10, fontWeight: 600,
            cursor: tooMany ? 'default' : 'pointer', outline: 'none', padding: '2px 8px', borderRadius: 5,
            border: `1px solid ${tooMany ? 'transparent' : 'var(--border)'}`, background: 'transparent', color: 'var(--fg-muted)',
          }}
        >
          {allExpanded ? 'Collapse all' : 'Expand all'}
        </button>
      </div>

      {/* NO SIDEWAYS SCROLL. Lines wrap to the panel (see DiffLine), so nothing is wider than
          this box. When rows were `white-space: pre`, a long line pushed the scroll width past the
          panel while every row and file header stayed one panel wide, so text past the first
          screen sat on bare background and the header was cut off. */}
      <div
        ref={scroller}
        data-diff-scroll
        onScroll={(e) => {
          scrollTop.current = e.currentTarget.scrollTop
          onViewChange?.({ open, lines: shown, scrollTop: scrollTop.current })
        }}
        className="scroll-hidden" style={{ flex: 1, minWidth: 0, overflowX: 'hidden', overflowY: 'auto' }}>
        {parsed.length === 0 && (
          <div style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--fg-muted)' }}>
            No changes.
          </div>
        )}
        {parsed.map((file) => (
          <FileSection
            key={file.path} file={file} change={countByPath.get(file.path)} marks={!!marks}
            open={!!open.get(file.path)} shown={shown.get(file.path) ?? PAGE_LINES} onToggle={toggle} onMore={showMore}
          />
        ))}
        {!!diff.moreFiles && (
          <div data-diff-more-files style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--fg-muted)' }}>
            {diff.moreFiles.toLocaleString('en-US')} more changed {diff.moreFiles === 1 ? 'file is' : 'files are'} not listed.
          </div>
        )}
      </div>
    </div>
  )
})

/** One file: its header, which opens and closes it, and while open its lines. Memoised, so opening
 *  a file does not draw the lines of the others again. */
const FileSection = memo(function FileSection({ file, change: fc, marks, open, shown, onToggle, onMore }: {
  file: DiffFile; change?: FileChange; marks: boolean; open: boolean; shown: number
  onToggle: (path: string) => void; onMore: (path: string) => void
}) {
  const status = fc?.status?.trim()
  const left = file.lines.length - shown
  return (
    <section data-file={file.path}>
      {/* Sticky file header — also the collapse toggle + navigation anchor */}
      <button
        onClick={() => onToggle(file.path)}
        title={file.path}
        aria-expanded={open}
        style={{
          position: 'sticky', top: 0, zIndex: 1,
          display: 'flex', alignItems: 'center', gap: 8, width: '100%',
          padding: '6px 12px', border: 'none', borderBottom: '1px solid var(--border)',
          background: 'var(--bg-surface, var(--overlay-subtle))', cursor: 'pointer',
          fontFamily: 'inherit', textAlign: 'left', outline: 'none',
        }}
      >
        <span style={{
          flexShrink: 0, width: 10, color: 'var(--fg-muted)', fontSize: 9,
          transform: open ? 'none' : 'rotate(-90deg)', transition: 'transform 0.12s',
        }}>▾</span>
        <FilePath path={file.path} />
        {marks && fc?.uncommitted && <UncommittedDot title={fc.committed ? 'Has committed and uncommitted changes' : 'Not committed'} />}
        {/* The porcelain status letter, kept when DiffPanel's separate file list was
            folded into this one — `??` (untracked) vs `M` is not derivable from the
            hunks, and dropping it would have been an information regression. */}
        {status && <span data-file-status style={{ flexShrink: 0, fontFamily: 'var(--font-mono)', fontSize: 9, color: 'var(--fg-muted)' }}>{status}</span>}
        {fc?.folderFiles && <span data-folder-files style={{ flexShrink: 0, fontFamily: 'var(--font-mono)', fontSize: 11, fontVariantNumeric: 'tabular-nums', color: 'var(--fg-muted)' }}>{fc.folderFiles.toLocaleString('en-US')} files</span>}
        {fc && fc.added > 0 && <span style={{ flexShrink: 0, fontFamily: 'var(--font-mono)', fontSize: 11, fontVariantNumeric: 'tabular-nums', color: 'var(--add-fg)' }}>+{fc.added}</span>}
        {fc && fc.removed > 0 && <span style={{ flexShrink: 0, fontFamily: 'var(--font-mono)', fontSize: 11, fontVariantNumeric: 'tabular-nums', color: 'var(--del-fg)' }}>−{fc.removed}</span>}
      </button>
      {open && (
        <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, lineHeight: 1.55 }}>
          {/* A rename or a chmod has no hunks at all, so without this the section opens
              onto nothing and reads as a rendering failure rather than as the change. */}
          {file.note && (
            <div data-file-note style={{ padding: '4px 12px', color: 'var(--fg-muted)', fontStyle: 'italic' }}>{file.note}</div>
          )}
          {file.lines.slice(0, shown).map((line, i) => <DiffLine key={i} line={line} />)}
          {left > 0 && (
            <button data-diff-more onClick={() => onMore(file.path)} style={{
              width: '100%', padding: '6px 12px', border: 'none', borderBottom: '1px solid var(--border)', background: 'transparent',
              fontFamily: 'inherit', fontSize: 11, textAlign: 'left', color: 'var(--fg-muted)', cursor: 'pointer', outline: 'none',
            }}>
              Show {Math.min(left, PAGE_LINES).toLocaleString('en-US')} more of {left.toLocaleString('en-US')} lines
            </button>
          )}
          {!file.note && file.lines.length === 0 && (
            <div style={{ padding: '4px 12px', color: 'var(--fg-muted)' }}>No textual change.</div>
          )}
        </div>
      )}
    </section>
  )
})

function UncommittedDot({ title }: { title?: string }) {
  return <span data-file-uncommitted={title ? '' : undefined} title={title} role={title ? 'img' : undefined} aria-label={title} style={{ flexShrink: 0, width: 6, height: 6, borderRadius: '50%', background: 'var(--fg)' }} />
}

// Show the directory muted + the file name in full strength, with the directory
// truncating from the LEFT, before the file name gives up any width (the old single-span
// ellipsis hid the start of the path). Only a name wider than the row on its own is cut.
function FilePath({ path }: { path: string }) {
  const slash = path.lastIndexOf('/', path.length - 2) // a folder keeps its own last slash
  const dir = slash >= 0 ? path.slice(0, slash) : '' // directory WITHOUT the trailing slash
  const name = slash >= 0 ? path.slice(slash + 1) : path
  return (
    <span style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'baseline', fontFamily: 'var(--font-mono)', fontSize: 12 }}>
      {dir && (
        // direction:rtl truncates the path from the LEFT (ellipsis at the start). Keep
        // the separating "/" OUT of this span — as a neutral char, rtl bidi reorders it
        // away from the dir, which glued the dir name onto the filename.
        <span style={{ color: 'var(--fg-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', direction: 'rtl', textAlign: 'left' }}>
          {dir}
        </span>
      )}
      {slash >= 0 && <span style={{ flexShrink: 0, color: 'var(--fg-muted)', }}>/</span>}
      <span style={{ flexShrink: 0, maxWidth: slash >= 0 ? 'calc(100% - 1ch)' : '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--fg)', fontWeight: 500 }}>{name}</span>
    </span>
  )
}

// One diff line: tinted row for +/−, accent-tinted @@ hunk separator, muted context.
// Uses the landing's diff palette (--add-fg/--del-fg + their bg tints).
//
// WRAPS TO THE PANEL. The row is a two-column grid: a 1ch marker column and the text. The text is
// `pre-wrap` (tabs and indentation kept) with `overflow-wrap: anywhere`, so an unbroken run such as
// a URL or a long token also breaks rather than widening the row. Continuation lines start in the
// text column, which is the hanging indent that keeps one logical line reading as one line. The
// background is on the row, which is always exactly the panel's width, so it covers every wrapped
// line.
const INK: Record<DiffLineKind, string> = {
  hunk: 'var(--fg-muted)',
  add: 'var(--add-fg)',
  del: 'var(--del-fg)',
  context: 'color-mix(in srgb, var(--fg) 60%, transparent)',
  meta: 'var(--fg-muted)',
}
const GROUND: Record<DiffLineKind, string | undefined> = {
  hunk: 'color-mix(in srgb, var(--accent) 8%, transparent)',
  add: 'var(--add-bg)',
  del: 'var(--del-bg)',
  context: undefined,
  meta: undefined,
}

function DiffLine({ line }: { line: string }) {
  const { kind, marker, text: whole } = splitDiffLine(line)
  const text = whole.length > LINE_MAX_CHARS ? `${whole.slice(0, LINE_MAX_CHARS)}… (${(whole.length - LINE_MAX_CHARS).toLocaleString('en-US')} more characters)` : whole
  const wrap: React.CSSProperties = { minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }
  if (!marker) {
    return (
      <div data-diff-line={kind} style={{ ...wrap, padding: kind === 'hunk' ? '3px 12px' : '0 12px', minHeight: '1.55em', color: INK[kind], background: GROUND[kind] }}>
        {text}
      </div>
    )
  }
  return (
    <div data-diff-line={kind} style={{
      display: 'grid', gridTemplateColumns: '1ch minmax(0, 1fr)', padding: '0 12px', minHeight: '1.55em',
      color: INK[kind], background: GROUND[kind],
    }}>
      <span aria-hidden={kind === 'context' || undefined} style={{ whiteSpace: 'pre' }}>{marker}</span>
      <span style={wrap}>{text}</span>
    </div>
  )
}
