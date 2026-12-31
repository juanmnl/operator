import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ToolbarIcon } from '../ToolbarIcon'
import { MediaButton } from '../ZoomableImage'
import { tildePath } from '../../lib/format'
import { openLink } from '../../lib/terminal-link-card'
import { LANE_LINKS_MAX, mayPreviewUnasked, type LaneLink } from '../../lib/lane-links'
import { laneLinks, type LaneLinksCollector } from '../../lib/lane-links-collector'
import { IMAGE_OUTSIDE_TEXT, IMAGE_UNDECODABLE_TEXT, imageMetaText, imageRefusalText, type ImagePreview } from '../../../shared/image-preview'

// The side panel's Artifacts tab: every image path and web address the shown lane's terminal has
// printed, newest first (lib/lane-links, fed by lib/lane-links-collector).
//
// A CLICK DOES WHAT THE SAME CLICK DOES IN THE TERMINAL (lib/terminal-link-card `openLink`): an
// image opens in the Image tab, a localhost address opens in the Preview as a visit, any other
// address opens in the browser, and ⌘-click hands it to the system. The request carries
// `from: 'list'`, and DashboardView returns to this tab when the image is closed or the visit is
// left. A link that opened in the browser leaves the panel on this list: there is nothing to close.
//
// THIS COMPONENT IS NOT REMOUNTED WHEN THE SHOWN LANE CHANGES. Nothing about a lane is component
// state: the items come from the collector by the lane's key, and the filter and scroll position
// are kept in `laneUi` by the same key.
//
// NOTHING IS LOADED FROM THE NETWORK. A web address is shown as text, with no icon of its site
// and no preview of its page. An image file is read through main (`imagePreview`, with its byte
// and pixel limits) only while its row is in view, at most two files at a time, and what is kept
// is a small thumbnail made from it, not the file.
//
// A FILE OUTSIDE THE LANE'S FOLDERS IS NOT READ UNTIL THE USER ASKS (Review #6449 K5). Its row
// has a "Show preview" control in place of the thumbnail. Two checks decide, and either can say
// no: `lib/lane-links` `mayPreviewUnasked` on the path's text, before anything is sent to main,
// and main on what the path resolves to through symlinks (`within`, Review #6460 S2), which
// answers `outside` without opening the file.
//
// WHAT WAS READ IS KEPT PER LANE. The same file can be inside one lane's folders and outside
// another's, so a thumbnail read for one lane is not shown in another, and neither is a "Show
// preview" press.

export type ArtifactsFilter = 'all' | 'image' | 'link'

/** Per lane: the chosen filter and where the list was scrolled to. */
const laneUi = new Map<string, { filter: ArtifactsFilter; scrollTop: number }>()
const uiOf = (laneKey: string) => {
  let ui = laneUi.get(laneKey)
  if (!ui) { ui = { filter: 'all', scrollTop: 0 }; laneUi.set(laneKey, ui) }
  return ui
}
/** For tests. */
export function resetArtifactsPanelState(): void { laneUi.clear(); thumbs.clear(); asked.clear(); reading = 0; waiting.length = 0 }

/** Image files outside the lane's folders whose preview the user asked for, by `cacheKey`. */
const asked = new Set<string>()
/** One lane's entry for one file, in `thumbs` and `asked`. */
const cacheKey = (laneKey: string | null, path: string) => `${laneKey ?? ''}\n${path}`

// --- image rows: what main says about the file, and a thumbnail ---------------------------------

/** The thumbnail's side in the row, in CSS pixels. */
const THUMB = 40
/** What is kept of one image file. `thumb` is a small data URL, or null when there is no picture. */
interface ThumbEntry {
  preview: ImagePreview
  thumb: string | null
  /** The <img> could not draw what main returned. */
  broken: boolean
  /** The item's `seenAt` this was read for: printed again later, the file is read again. */
  readFor: number | null
}
const THUMBS_MAX = 300
const thumbs = new Map<string, ThumbEntry>()
const remember = (key: string, e: ThumbEntry) => {
  thumbs.delete(key)
  thumbs.set(key, e)
  if (thumbs.size > THUMBS_MAX) thumbs.delete(thumbs.keys().next().value as string)
}

/** At most this many files are being read at once: one can be 20 MB. */
const READS_MAX = 2
let reading = 0
const waiting: (() => void)[] = []
function withReadSlot<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<void>((go) => { if (reading < READS_MAX) { reading++; go() } else waiting.push(() => { reading++; go() }) })
    .then(fn)
    .finally(() => { reading--; waiting.shift()?.() })
}

/** A small copy of an image, as a data URL. Falls back to the image itself where there is no
 *  canvas to draw on. */
export async function shrinkImage(dataUrl: string, side = THUMB * 2): Promise<string> {
  if (typeof document === 'undefined') return dataUrl
  const img = new Image()
  img.decoding = 'async'
  const loaded = new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error('undecodable')) })
  img.src = dataUrl
  await loaded
  const w = img.naturalWidth || side, h = img.naturalHeight || side
  const scale = Math.min(1, side / Math.min(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w * scale))
  canvas.height = Math.max(1, Math.round(h * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) return dataUrl
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  try { return canvas.toDataURL('image/png') } catch { return dataUrl }
}

type PanelApi = Partial<Pick<Window['operator'], 'imagePreview' | 'imageInfo' | 'imageOpenSystem' | 'openExternal' | 'revealPath'>>

/** `within`: the folders the file has to be in, for a read nobody asked for. Undefined once the
 *  user asked for this file's preview. */
function useThumb(path: string | null, key: string, within: readonly (string | null | undefined)[] | undefined, seenAt: number | null, inView: boolean, api: PanelApi | undefined, shrink: typeof shrinkImage): ThumbEntry | null {
  const [, bump] = useState(0)
  const entry = path ? thumbs.get(key) ?? null : null
  // Printed again at least five seconds after the last look: the file may have been written since.
  const stale = !!entry && seenAt !== null && (entry.readFor === null || seenAt > entry.readFor + 5000)
  useEffect(() => {
    if (!path || !inView || (entry && !stale)) return
    let cancelled = false
    const missing: ImagePreview = { ok: false, reason: 'not-found', name: path.split('/').pop() ?? path }
    void withReadSlot(async () => {
      if (cancelled) return
      // A file read before is read again only when its size or modified time has changed. Claude
      // Code prints a path again at every repaint, and one file can be 20 MB.
      const had = entry?.preview
      if (had?.ok && had.mtimeMs !== undefined && api?.imageInfo) {
        const info = await api.imageInfo(path, within).catch(() => null)
        if (info?.ok && info.bytes === had.bytes && info.mtimeMs === had.mtimeMs) {
          remember(key, { ...entry!, readFor: seenAt })
          if (!cancelled) bump((n) => n + 1)
          return
        }
      }
      const preview = await Promise.resolve(api?.imagePreview ? api.imagePreview(path, within) : missing).catch(() => missing)
      let thumb: string | null = null
      let broken = false
      if (preview.ok) {
        try { thumb = await shrink(preview.dataUrl) } catch { broken = true }
      }
      // The file's bytes are not kept: only the thumbnail and what main said about the file.
      const kept: ImagePreview = preview.ok ? { ...preview, dataUrl: '' } : preview
      remember(key, { preview: kept, thumb, broken, readFor: seenAt })
      if (!cancelled) bump((n) => n + 1)
    })
    return () => { cancelled = true }
    // `entry` is read from the cache each render; `stale` says when it must be read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, key, inView, stale, !!entry])
  return entry
}

// --- rows -----------------------------------------------------------------------------------------

/** "14:32" for today, "Dec 29" for another day, and "earlier" for an item that has no time. */
export function seenText(seenAt: number | null, now = Date.now()): string {
  if (seenAt === null) return 'earlier'
  const d = new Date(seenAt)
  const sameDay = new Date(now).toDateString() === d.toDateString()
  return sameDay
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

/** The folder of a path and its file name. */
function splitPath(path: string): { dir: string; name: string } {
  const i = path.lastIndexOf('/')
  return { dir: i > 0 ? path.slice(0, i) : '/', name: path.slice(i + 1) }
}

/** An address as two lines: where it is, and the rest. */
function splitUrl(url: string): { host: string; rest: string } {
  try {
    const u = new URL(url)
    return { host: u.host, rest: `${u.pathname}${u.search}${u.hash}` }
  } catch {
    return { host: url, rest: '' }
  }
}

const line = (size: string, color: string): React.CSSProperties => ({
  fontSize: size, color, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
})

const Row = memo(function Row({ item, laneKey, folders, api, shrink, observe }: {
  item: LaneLink
  laneKey: string | null
  /** The lane's folders: an image inside them is read without asking. */
  folders: readonly (string | null | undefined)[]
  api: PanelApi | undefined
  shrink: typeof shrinkImage
  /** Watch an element and say when it is in view. Returns how to stop. */
  observe: (el: Element, cb: (inView: boolean) => void) => () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [inView, setInView] = useState(false)
  const [copied, setCopied] = useState(false)
  // A click found no readable file: say so, whatever was read before.
  const [gone, setGone] = useState(false)
  useEffect(() => (ref.current ? observe(ref.current, setInView) : undefined), [observe])

  const isImage = item.target.kind === 'image'
  const path = item.target.kind === 'image' ? item.target.path : null
  const url = item.target.kind === 'image' ? null : item.target.url
  const [, askedNow] = useState(0)
  const key = path ? cacheKey(laneKey, path) : ''
  const wasAsked = asked.has(key)
  // By the path's text. Main checks again what the path resolves to, and may answer `outside`.
  const mayRead = !path || wasAsked || mayPreviewUnasked(path, folders)
  const read = useThumb(path, key, wasAsked ? undefined : folders, item.seenAt, inView && mayRead, api, shrink)
  const refusedOutside = !!read && !read.preview.ok && read.preview.reason === 'outside'
  /** Not read, and not to be until the user asks. */
  const mustAsk = !!path && !wasAsked && (!mayRead || refusedOutside)
  const entry = mustAsk ? null : read
  const showPreview = () => { if (path) { asked.add(key); thumbs.delete(key); askedNow((n) => n + 1) } }

  const open = (system: boolean) => {
    void openLink(item.target, system, api, 'list').then((r) => { if (isImage) setGone(r === 'not-found') })
  }
  const copy = () => {
    void navigator.clipboard?.writeText(path ?? url ?? '').then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    }).catch(() => {})
  }

  let first: string, second: string, third: string
  let state: string | null = null
  if (path) {
    const { dir, name } = splitPath(path)
    first = name
    second = tildePath(dir)
    const p = entry?.preview ?? null
    if (gone && (!p || p.ok)) state = 'File not found'
    else if (p && !p.ok) state = imageRefusalText(p)
    else if (entry?.broken) state = IMAGE_UNDECODABLE_TEXT
    third = [state ?? (p ? imageMetaText(p, null) : mustAsk ? IMAGE_OUTSIDE_TEXT : ''), seenText(item.seenAt)].filter(Boolean).join(' · ')
  } else {
    const { host, rest } = splitUrl(url!)
    first = host
    second = rest || '/'
    third = [item.target.kind === 'local-url' ? 'Opens in the Preview' : 'Opens in the browser', seenText(item.seenAt)].join(' · ')
  }

  return (
    <div
      ref={ref}
      role="listitem"
      data-link-row={item.kind}
      data-link-key={item.key}
      data-link-state={state ? 'unavailable' : undefined}
      style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-2)', padding: '0 var(--sp-3) 0 var(--sp-4)', borderBottom: '1px solid var(--border)' }}
    >
      {mustAsk && (
        <button
          className="media-focusable"
          data-link-show-preview
          aria-label="Show preview"
          title={'Show preview\nReads this file, which is outside this lane’s folder'}
          onClick={showPreview}
          style={{
            flexShrink: 0, width: THUMB, height: THUMB, marginLeft: 'var(--sp-2)', padding: 0, border: '1px solid var(--border)',
            borderRadius: 'var(--radius-xs)', background: 'transparent', color: 'var(--fg)', cursor: 'pointer',
            fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)',
          }}
        >
          Show
        </button>
      )}
      <button
        className="media-focusable"
        data-link-open
        title={`${path ? tildePath(path) : url}\n${isImage ? 'Open in the Image tab' : item.target.kind === 'local-url' ? 'Open in the Preview' : 'Open in the browser'} · ⌘-click for the system default`}
        onClick={(e) => open(e.metaKey)}
        style={{
          flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 'var(--sp-4)', textAlign: 'left',
          padding: 'var(--sp-3) var(--sp-2)', border: 'none', background: 'transparent', cursor: 'pointer',
          borderRadius: 'var(--radius-xs)', color: 'var(--fg)', fontFamily: 'var(--font-mono)', lineHeight: 1.4,
        }}
      >
        <span
          aria-hidden
          data-link-thumb={entry?.thumb ? 'image' : isImage ? 'none' : 'link'}
          style={{
            // The "Show preview" control stands where the thumbnail would be.
            flexShrink: 0, width: THUMB, height: THUMB, display: mustAsk ? 'none' : 'grid', placeItems: 'center', overflow: 'hidden',
            borderRadius: 'var(--radius-xs)', background: 'var(--overlay-subtle)', color: 'var(--fg-muted)',
          }}
        >
          {entry?.thumb && !state
            ? <img src={entry.thumb} alt="" draggable={false} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            : !isImage ? <ToolbarIcon name={item.target.kind === 'local-url' ? 'panel' : 'external'} /> : null}
        </span>
        <span style={{ flex: 1, minWidth: 0, display: 'block' }}>
          <span data-link-first style={{ display: 'block', ...line('var(--text-sm)', 'var(--fg)') }}>{first}</span>
          <span data-link-second style={{ display: 'block', ...line('var(--text-xs)', 'var(--fg-muted)') }}>{second}</span>
          <span data-link-third style={{ display: 'block', ...line('var(--text-xs)', 'var(--fg-muted)') }}>{third}</span>
        </span>
      </button>
      <MediaButton title={path ? 'Copy the path' : 'Copy the address'} onClick={copy} text data-link-copy="">{copied ? 'Copied' : 'Copy'}</MediaButton>
      {path && (
        <MediaButton title="Reveal in Finder" onClick={() => { void api?.revealPath?.(path) }} text data-link-reveal="">Reveal</MediaButton>
      )}
    </div>
  )
})

// --- the panel ------------------------------------------------------------------------------------

const EMPTY_TEXT: Record<ArtifactsFilter, string> = {
  all: 'Image paths and web addresses that this lane’s terminal prints are listed\u00a0here.',
  image: 'Image paths that this lane’s terminal prints are listed\u00a0here.',
  link: 'Web addresses that this lane’s terminal prints are listed\u00a0here.',
}

const NO_FOLDERS: readonly string[] = []

export function ArtifactsPanel({ laneKey, folders = NO_FOLDERS, collector = laneLinks, api = typeof window !== 'undefined' ? window.operator : undefined, shrink = shrinkImage }: {
  /** The shown lane's stable key. */
  laneKey: string | null
  /** The shown lane's folders (its worktree and its project). An image file inside them, or
   *  under the system's temporary folders, is read for its thumbnail without asking. */
  folders?: readonly (string | null | undefined)[]
  collector?: LaneLinksCollector
  api?: PanelApi
  shrink?: typeof shrinkImage
}) {
  const view = useSyncExternalStore(collector.subscribe, () => collector.view(laneKey))
  const [, rerender] = useState(0)
  const ui = laneKey ? uiOf(laneKey) : { filter: 'all' as ArtifactsFilter, scrollTop: 0 }
  const filter = ui.filter
  const setFilter = (f: ArtifactsFilter) => { if (laneKey) { uiOf(laneKey).filter = f; uiOf(laneKey).scrollTop = 0 } rerender((n) => n + 1) }

  const scroller = useRef<HTMLDivElement>(null)
  // Put the list where this lane left it.
  useEffect(() => { if (scroller.current) scroller.current.scrollTop = laneKey ? uiOf(laneKey).scrollTop : 0 }, [laneKey, filter])

  // One observer for the rows, rooted at the list.
  const callbacks = useRef(new Map<Element, (inView: boolean) => void>())
  const observer = useRef<IntersectionObserver | null>(null)
  const observe = useCallback((el: Element, cb: (inView: boolean) => void) => {
    if (typeof IntersectionObserver === 'undefined') { cb(true); return () => {} }
    observer.current ??= new IntersectionObserver((entries) => {
      for (const e of entries) callbacks.current.get(e.target)?.(e.isIntersecting)
    }, { root: scroller.current, rootMargin: '80px 0px' })
    callbacks.current.set(el, cb)
    observer.current.observe(el)
    return () => { callbacks.current.delete(el); observer.current?.unobserve(el) }
  }, [])
  useEffect(() => () => { observer.current?.disconnect(); observer.current = null }, [])

  const images = view.items.filter((i) => i.kind === 'image').length
  const counts: Record<ArtifactsFilter, number> = { all: view.items.length, image: images, link: view.items.length - images }
  const shown = filter === 'all' ? view.items : view.items.filter((i) => i.kind === filter)

  // Up and Down move between rows; Tab reaches each row's buttons.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const rows = [...(scroller.current?.querySelectorAll<HTMLElement>('[data-link-open]') ?? [])]
    const at = rows.indexOf(document.activeElement as HTMLElement)
    const next = rows[at + (e.key === 'ArrowDown' ? 1 : -1)]
    if (at >= 0 && next) { e.preventDefault(); next.focus() }
  }

  const notes: string[] = []
  if (view.rebuilding) notes.push('Reading this lane’s earlier output…')
  if (view.mayMissOlder) notes.push('Older artifacts may be missing: Operator keeps about the last 2 MB of a lane’s\u00a0output.')
  if (view.dropped > 0) notes.push(`Showing the latest ${LANE_LINKS_MAX}. ${view.dropped} older ${view.dropped === 1 ? 'artifact was' : 'artifacts were'}\u00a0dropped.`)

  return (
    <div data-artifacts-panel style={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
      <div
        role="group"
        aria-label="Show"
        style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 'var(--sp-1)', padding: 'var(--sp-3) var(--sp-4)', borderBottom: '1px solid var(--border)' }}
      >
        {([['all', 'All'], ['image', 'Images'], ['link', 'Links']] as const).map(([id, label]) => (
          <MediaButton key={id} title={`Show ${id === 'all' ? 'images and links' : label.toLowerCase()}`} onClick={() => setFilter(id)} pressed={filter === id} text data-artifacts-filter={id}>
            {label} {counts[id]}
          </MediaButton>
        ))}
      </div>

      {notes.length > 0 && (
        <div data-artifacts-notes style={{ flexShrink: 0, padding: 'var(--sp-3) var(--sp-5)', borderBottom: '1px solid var(--border)', fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', lineHeight: 1.5, color: 'var(--fg-muted)' }}>
          {notes.map((n) => <div key={n}>{n}</div>)}
        </div>
      )}

      <div
        ref={scroller}
        role="list"
        aria-label="Artifacts: the images and links this lane printed"
        onKeyDown={onKeyDown}
        onScroll={(e) => { if (laneKey) uiOf(laneKey).scrollTop = e.currentTarget.scrollTop }}
        style={{ flex: 1, minHeight: 0, minWidth: 0, overflowY: 'auto', overflowX: 'hidden' }}
      >
        {shown.length === 0 && (
          <div data-artifacts-empty style={{ padding: 'var(--sp-6) var(--sp-5)', fontFamily: 'var(--font-mono)', lineHeight: 1.5, textAlign: 'center' }}>
            <div style={{ fontSize: 'var(--text-sm)', color: 'var(--fg)' }}>
              {filter === 'image' ? 'No images\u00a0yet' : filter === 'link' ? 'No links\u00a0yet' : 'No artifacts\u00a0yet'}
            </div>
            <div style={{ marginTop: 'var(--sp-2)', fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>{EMPTY_TEXT[filter]}</div>
          </div>
        )}
        {shown.map((item) => <Row key={`${laneKey}:${item.key}`} item={item} laneKey={laneKey} folders={folders} api={api} shrink={shrink} observe={observe} />)}
      </div>
    </div>
  )
}
