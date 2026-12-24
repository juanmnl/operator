import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { ToolbarIcon, type ToolbarIconName } from '../ToolbarIcon'
import {
  closeLinkCard, getOpenLinkCard, openLink, setLinkCardRect, subscribeLinkCard, type LinkCard,
} from '../../lib/terminal-link-card'
import { CARD_GAP, placeCard } from '../../lib/terminal-links'
import { IMAGE_UNDECODABLE_TEXT, imageMetaText, imageRefusalText, isTooLarge, type ImagePreview } from '../../../shared/image-preview'

// The hover card for a link in the lane terminal. Mounted once (DashboardView): there is one card
// in the app at a time, and lib/terminal-link-card says which link it is for and when it closes.
//
//   - a local image: a thumbnail, the file name, its pixel size and file size;
//   - an http(s) URL: the full address. Nothing is fetched from the network for it;
//   - a path main will not read: why, in one line (`imageRefusalText`), and the path;
//   - a file that is not a picture: a line saying so in place of the thumbnail.
//
// Each card lists what a click and a ⌘-click on the link do, as its two actions: the side panel
// (`panel` glyph) and the system default (`external` glyph).

const IMAGE_CARD_W = 272
const THUMB_H = 150

type ImageState = { status: 'loading' } | { status: 'done'; preview: ImagePreview }

/** A path from a link, read through main. `null` while it loads. */
function useImagePreview(path: string | null): ImagePreview | null {
  const [state, setState] = useState<{ path: string | null } & ImageState>({ path, status: 'loading' })
  useEffect(() => {
    if (!path) return
    let cancelled = false
    setState({ path, status: 'loading' })
    const missing: ImagePreview = { ok: false, reason: 'not-found', name: path.split('/').pop() ?? path }
    const read = window.operator?.imagePreview
    Promise.resolve(read ? read(path) : missing)
      .catch(() => missing)
      .then((preview) => { if (!cancelled) setState({ path, status: 'done', preview }) })
    return () => { cancelled = true }
  }, [path])
  return state.path === path && state.status === 'done' ? state.preview : null
}

export function TerminalLinkCard() {
  const card = useSyncExternalStore(subscribeLinkCard, getOpenLinkCard, () => null)
  return card ? <Card key={card.id} card={card} /> : null
}

function Card({ card }: { card: LinkCard }) {
  const { target } = card
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const preview = useImagePreview(target.kind === 'image' ? target.path : null)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  // An action that opened nothing turns the card into the refusal card.
  const [gone, setGone] = useState(false)
  // The <img> could not decode the bytes main returned.
  const [broken, setBroken] = useState(false)

  // Placed after layout and before paint, from the card's real size, and again when its content
  // changes height (the image's state). The box is reported so the pointer can rest on the card.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const next = placeCard(card.anchor, card.pointerX, { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight })
    setPos((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next))
    setLinkCardRect({ left: next.left, top: next.top, right: next.left + el.offsetWidth, bottom: next.top + el.offsetHeight })
  }, [card, preview, gone, broken])
  useEffect(() => () => setLinkCardRect(null), [])

  const run = (system: boolean) => {
    void openLink(target, system).then((r) => {
      if (r === 'not-found') setGone(true)
      else closeLinkCard()
    })
  }

  // Too many bytes or too many pixels: no thumbnail, and the system viewer is still offered.
  const tooLarge = !gone && isTooLarge(preview)
  const missing = gone || (preview !== null && !preview.ok && !tooLarge)
  // Why nothing is shown: main's own reason when it gave one.
  const refusalText = imageRefusalText(preview && !preview.ok ? preview : { ok: false, reason: 'not-found', name: '' })

  return (
    <div
      ref={ref}
      data-link-card={missing ? 'not-found' : target.kind}
      // Focus stays in the terminal: a click here must not make xterm report a focus change.
      onMouseDown={(e) => e.preventDefault()}
      // The element touches the link's row and its padding is the gap (CARD_GAP): the pointer goes
      // from the link onto the card without crossing any terminal row.
      style={{
        position: 'fixed', left: pos?.left ?? 0, top: pos?.top ?? 0, zIndex: 'calc(var(--z-toast) + 1)',
        visibility: pos ? 'visible' : 'hidden', padding: `${CARD_GAP}px 0`,
      }}
    >
    <div
      style={{
        width: target.kind === 'image' ? IMAGE_CARD_W : undefined, minWidth: 200, maxWidth: 380,
        boxSizing: 'border-box', padding: 'var(--sp-4)',
        borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)',
        boxShadow: 'var(--shadow-pop), inset 0 0 0 1px color-mix(in srgb, var(--fg) 12%, transparent)',
        fontFamily: 'var(--font-mono)', lineHeight: 1.4,
      }}
    >
      {target.kind === 'image' && missing && (
        <>
          <div data-link-card-state={preview && !preview.ok ? preview.reason : 'not-found'} style={{ fontSize: 'var(--text-sm)', color: 'var(--fg)' }}>{refusalText}</div>
          <div data-link-card-path style={pathStyle}>{target.path}</div>
        </>
      )}

      {target.kind === 'image' && !missing && (
        <>
          <div style={{
            height: THUMB_H, display: 'grid', placeItems: 'center', overflow: 'hidden',
            borderRadius: 'var(--radius-xs)', background: 'var(--bg-terminal)',
          }}>
            {preview?.ok && !broken && (
              <img
                src={preview.dataUrl}
                alt=""
                draggable={false}
                onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                onError={() => setBroken(true)}
                style={{ maxWidth: '100%', maxHeight: THUMB_H, objectFit: 'contain', display: 'block' }}
              />
            )}
            {tooLarge && (
              <span data-link-card-state={preview.reason} style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', textAlign: 'center', padding: '0 var(--sp-5)' }}>
                {imageRefusalText(preview)}
              </span>
            )}
            {preview?.ok && broken && (
              <span data-link-card-state="undecodable" style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', textAlign: 'center', padding: '0 var(--sp-5)' }}>
                {IMAGE_UNDECODABLE_TEXT}
              </span>
            )}
          </div>
          <div data-link-card-name title={target.path} style={{
            marginTop: 'var(--sp-3)', fontSize: 'var(--text-sm)', color: 'var(--fg)',
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          }}>
            {preview?.name ?? target.path.split('/').pop()}
          </div>
          <div data-link-card-meta style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', minHeight: '1.4em' }}>
            {imageMetaText(preview, natural)}
          </div>
          <Actions>
            <Action icon="panel" label="Side panel" hint="click" onClick={() => run(false)} />
            <Action icon="external" label="System viewer" hint="⌘ click" onClick={() => run(true)} />
          </Actions>
        </>
      )}

      {(target.kind === 'local-url' || target.kind === 'url') && (
        <>
          <div data-link-card-url style={{
            fontSize: 'var(--text-sm)', color: 'var(--fg)', overflowWrap: 'anywhere',
            display: '-webkit-box', WebkitLineClamp: 12, WebkitBoxOrient: 'vertical', overflow: 'hidden',
          }}>
            {target.url}
          </div>
          <Actions>
            {target.kind === 'local-url' && <Action icon="panel" label="Preview" hint="click" onClick={() => run(false)} />}
            <Action icon="external" label="Browser" hint={target.kind === 'local-url' ? '⌘ click' : 'click'} onClick={() => run(true)} />
          </Actions>
        </>
      )}
    </div>
    </div>
  )
}

const pathStyle: CSSProperties = {
  marginTop: 'var(--sp-1)', fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', wordBreak: 'break-all',
  display: '-webkit-box', WebkitLineClamp: 6, WebkitBoxOrient: 'vertical', overflow: 'hidden',
}

function Actions({ children }: { children: React.ReactNode }) {
  return (
    <div style={{
      marginTop: 'var(--sp-4)', paddingTop: 'var(--sp-3)', borderTop: '1px solid var(--border)',
      display: 'flex', flexDirection: 'column', gap: 'var(--sp-1)',
    }}>
      {children}
    </div>
  )
}

/** One action: its glyph, what it opens in, and the gesture on the link that does the same. */
function Action({ icon, label, hint, onClick }: { icon: ToolbarIconName; label: string; hint: string; onClick: () => void }) {
  const [hover, setHover] = useState(false)
  return (
    <button
      data-link-action={icon}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        display: 'flex', alignItems: 'center', gap: 'var(--sp-3)', width: '100%',
        padding: 'var(--sp-2) var(--sp-3)', border: 'none', outline: 'none', cursor: 'pointer',
        borderRadius: 'var(--radius-xs)', background: hover ? 'var(--overlay-subtle)' : 'transparent',
        // A control's label is read to act, so it is not `--fg-muted` (4.5:1 on the light themes).
        color: hover ? 'var(--fg)' : 'color-mix(in srgb, var(--fg) 72%, transparent)',
        fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', lineHeight: 1.2, textAlign: 'left',
      }}
    >
      <ToolbarIcon name={icon} />
      <span style={{ flex: 1 }}>{label}</span>
      <span style={{ fontSize: 'var(--text-2xs)', color: 'var(--fg-muted)' }}>{hint}</span>
    </button>
  )
}
