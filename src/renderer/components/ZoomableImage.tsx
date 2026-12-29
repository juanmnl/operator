import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ToolbarIcon } from './ToolbarIcon'
import {
  FIT_VIEW, fitScale, maxScale, minScale, normalised, panBy, percentText, placed, scaleOf,
  steppedScale, toggledFit, wheelFactor, zoomAt, zoomBy, type Box, type ImageView, type Size,
} from '../lib/image-zoom'

// AN IMAGE THAT CAN BE ZOOMED AND MOVED, for media shown in the side panel: the Image tab
// (session/ImagePanel) and the Preview tab's enlarged note screenshot (session/AppPreviewPanel).
// The rules are in lib/image-zoom; this file is the pointer, wheel and key handling around them.
//
// THE IMAGE IS SIZED, NOT SCALED. The <img> gets a width and height in CSS px and a `translate`.
// A `scale()` transform would make the compositor keep the picture as one layer at its full
// size, which for a 100-million-pixel image is a texture the GPU may refuse. Sized this way the
// browser draws only the part inside the box, an SVG is drawn again at the new size and stays
// sharp at any zoom, and an animated GIF keeps playing because the element is never replaced.
//
// ABOVE 100% A RASTER IMAGE IS DRAWN WITH `image-rendering: pixelated`: each image pixel is a
// hard-edged square. The other choice, smoothing, blurs a small icon or a screenshot's text at
// 800%, and the reason to zoom that far is to see the pixels.
//
// WHEEL: with Cmd, or as a pinch (which arrives as a wheel event with `ctrlKey`), it zooms
// toward the pointer. Without either it moves the image when the image is larger than the box,
// and is left alone otherwise. It never zooms without Cmd or a pinch.
//
// KEYS, only while focus is inside this component: Cmd-plus, Cmd-minus, Cmd-0 (back to the
// fit), and the arrow keys to move. Each is stopped here, so it does not reach the app menu's
// View > Zoom, which would resize the whole window's contents.

/** The margin the fit leaves around the image, in px: `--sp-5`. */
const FIT_PAD = 12
/** One press of an arrow key moves the image this far. */
const KEY_PAN_PX = 48

const nextFrame: (cb: () => void) => number = (cb) =>
  typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : window.setTimeout(cb, 16)
const dropFrame = (id: number) => {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id)
  else clearTimeout(id)
}

export function ZoomableImage({ src, alt, sizeHint, initialView, onViewChange, onNatural, onError, autoFocus = false, extra }: {
  src: string
  alt: string
  /** The image's pixel size when it is known before the <img> loads (main read it from the
   *  file's header). Without it the size comes from the loaded <img>. */
  sizeHint?: Size | null
  /** The view to start from. Fit when absent. */
  initialView?: ImageView
  /** Called with each view the user arrives at, at most once a frame, and once on unmount. */
  onViewChange?: (view: ImageView) => void
  onNatural?: (size: Size) => void
  onError?: () => void
  /** Take focus when mounted (a dialog). */
  autoFocus?: boolean
  /** Controls the owner adds at the end of the bar. */
  extra?: React.ReactNode
}) {
  const boxRef = useRef<HTMLDivElement | null>(null)
  const [box, setBox] = useState<Box | null>(null)
  const [loaded, setLoaded] = useState<Size | null>(null)
  const [view, setView] = useState<ImageView>(initialView ?? FIT_VIEW)
  const [dragging, setDragging] = useState(false)

  // The loaded <img> has the last word: it reports a rotated photograph the way it is drawn,
  // which the size in the file's header does not. The hint only makes the first frame right.
  const hinted = sizeHint && sizeHint.w > 0 && sizeHint.h > 0 ? sizeHint : null
  const img = loaded ?? hinted
  const ready = !!img && !!box && box.w > 0 && box.h > 0

  // The newest view, which may be ahead of the one React has drawn: several wheel or pointer
  // events can arrive in one frame, and each is applied to the result of the one before.
  const viewRef = useRef(view)
  const frameRef = useRef(0)
  const dirtyRef = useRef(false)
  const onViewChangeRef = useRef(onViewChange)
  onViewChangeRef.current = onViewChange
  const geomRef = useRef<{ img: Size; box: Box } | null>(null)
  geomRef.current = ready ? { img: img!, box: box! } : null

  const flush = useCallback(() => {
    frameRef.current = 0
    if (!dirtyRef.current) return
    dirtyRef.current = false
    setView(viewRef.current)
    onViewChangeRef.current?.(viewRef.current)
  }, [])
  const apply = useCallback((next: ImageView) => {
    if (next === viewRef.current) return
    viewRef.current = next
    dirtyRef.current = true
    if (!frameRef.current) frameRef.current = nextFrame(flush)
  }, [flush])
  useEffect(() => () => {
    if (frameRef.current) dropFrame(frameRef.current)
    // A view reached in the last frame before the tab was left is still handed to the owner.
    if (dirtyRef.current) onViewChangeRef.current?.(viewRef.current)
  }, [])

  // The box's size, kept current. A free view keeps its scale and centre across a resize and is
  // only brought back inside the limits; the fit follows the box by itself.
  useLayoutEffect(() => {
    const el = boxRef.current
    if (!el) return
    const measure = () => setBox((prev) => {
      // clientWidth is a whole number and the box may be a fraction wider (552.6 px in a panel
      // whose height is a share of the window). Rounded up, so an image at its limit covers the
      // whole box instead of leaving up to half a pixel of background at the far edge.
      const r = el.getBoundingClientRect()
      const w = Math.max(el.clientWidth, Math.ceil(r.width))
      const h = Math.max(el.clientHeight, Math.ceil(r.height))
      return prev && prev.w === w && prev.h === h ? prev : { w, h, pad: FIT_PAD }
    })
    measure()
    if (typeof ResizeObserver !== 'function') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // Only once the image has loaded. Until then the size may be the one in the file's header, which
  // for a rotated photograph has width and height the other way round: limiting a saved view
  // against it moved the view, and the moved view replaced the saved one.
  const hasLoaded = !!loaded
  useEffect(() => {
    const g = geomRef.current
    if (!g || !hasLoaded) return
    const next = normalised(viewRef.current, g.img, g.box)
    if (JSON.stringify(next) !== JSON.stringify(viewRef.current)) apply(next)
  }, [hasLoaded, img?.w, img?.h, box?.w, box?.h, apply])

  useEffect(() => { if (autoFocus) boxRef.current?.focus() }, [autoFocus])

  // The wheel listener is added by hand: React's own is passive, and a passive listener cannot
  // stop the page from handling a pinch itself.
  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      const g = geomRef.current
      if (!g) return
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? g.box.h : 1
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        e.stopPropagation()
        const r = el.getBoundingClientRect()
        const at = { x: e.clientX - r.left, y: e.clientY - r.top }
        const from = scaleOf(viewRef.current, g.img, g.box)
        apply(zoomAt(viewRef.current, g.img, g.box, from * wheelFactor(e.deltaY * unit, e.ctrlKey && !e.metaKey), at))
        return
      }
      const next = panBy(viewRef.current, g.img, g.box, -e.deltaX * unit, -e.deltaY * unit)
      const p = placed(viewRef.current, g.img, g.box)
      // An image that can move takes the wheel even at its limit, so the scroll does not pass to
      // whatever is behind the panel halfway through a gesture.
      if (p.panX || p.panY) { e.preventDefault(); e.stopPropagation() }
      apply(next)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [apply])

  const p = ready ? placed(view, img!, box!) : null
  // Drawn on whole pixels so a pixelated image has even squares, but never past a limit: rounding
  // alone could leave a fraction of a pixel of background at the far edge.
  const snap = (at: number, len: number, boxLen: number) => len > boxLen ? Math.max(boxLen - len, Math.min(0, Math.round(at))) : Math.round(at)
  const at = p ? { x: snap(p.x, p.w, box!.w), y: snap(p.y, p.h, box!.h) } : null
  const canPan = !!p && (p.panX || p.panY)
  const svg = /^data:image\/svg\+xml/i.test(src)

  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.currentTarget.focus({ preventScroll: true })
    // Captured whether or not the image can move: the release, and the click that follows it,
    // then belong to this box even when the pointer has left it. Without that, a press on a
    // fitted image released outside ended in a click on whatever both were inside (a dialog's
    // backdrop, which closes it).
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* no capture: the move events still arrive while over the box */ }
    if (!canPan) return
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
    setDragging(true)
  }
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    const g = geomRef.current
    if (!d || d.id !== e.pointerId || !g) return
    apply(panBy(viewRef.current, g.img, g.box, e.clientX - d.x, e.clientY - d.y))
    drag.current = { id: d.id, x: e.clientX, y: e.clientY }
  }
  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current || drag.current.id !== e.pointerId) return
    drag.current = null
    setDragging(false)
  }
  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const g = geomRef.current
    if (!g) return
    const r = e.currentTarget.getBoundingClientRect()
    apply(toggledFit(viewRef.current, g.img, g.box, { x: e.clientX - r.left, y: e.clientY - r.top }))
  }

  const step = (dir: 1 | -1) => {
    const g = geomRef.current
    if (!g) return
    const from = scaleOf(viewRef.current, g.img, g.box)
    apply(zoomBy(viewRef.current, g.img, g.box, steppedScale(from, dir, g.img, g.box) / from))
  }
  const toFit = () => apply(FIT_VIEW)
  const toActual = () => {
    const g = geomRef.current
    if (g) apply(zoomAt(viewRef.current, g.img, g.box, 1, { x: g.box.w / 2, y: g.box.h / 2 }))
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const g = geomRef.current
    let done = false
    if (e.metaKey && !e.altKey && !e.ctrlKey) {
      if (e.key === '=' || e.key === '+') { step(1); done = true }
      else if (e.key === '-' || e.key === '_') { step(-1); done = true }
      else if (e.key === '0') { toFit(); done = true }
    } else if (g && !e.metaKey && !e.altKey && !e.ctrlKey && e.target === boxRef.current) {
      const move: Record<string, [number, number]> = {
        ArrowLeft: [KEY_PAN_PX, 0], ArrowRight: [-KEY_PAN_PX, 0], ArrowUp: [0, KEY_PAN_PX], ArrowDown: [0, -KEY_PAN_PX],
      }
      const by = move[e.key]
      if (by && canPan) { apply(panBy(viewRef.current, g.img, g.box, by[0], by[1])); done = true }
    }
    if (done) { e.preventDefault(); e.stopPropagation() }
  }

  const scale = ready ? p!.scale : null
  const atFit = view.mode === 'fit'
  const lo = ready ? minScale(img!, box!) : 0
  const hi = ready ? maxScale(img!) : 0
  const fit = ready ? fitScale(img!, box!) : 1

  return (
    <div data-zoomable onKeyDown={onKeyDown} style={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
      <div data-zoom-bar style={{
        flexShrink: 0, display: 'flex', alignItems: 'center', gap: 'var(--sp-2)',
        padding: 'var(--sp-2) var(--sp-4) var(--sp-2) var(--sp-5)', borderBottom: '1px solid var(--border)',
      }}>
        <MediaButton title="Zoom out (⌘−)" data-zoom="out" disabled={!ready || scale! <= lo * 1.0001} onClick={() => step(-1)}>
          <ToolbarIcon name="zoom-out" />
        </MediaButton>
        <div data-zoom-percent aria-label="Zoom" style={{
          minWidth: 40, textAlign: 'center', fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)',
          fontVariantNumeric: 'tabular-nums', lineHeight: 1, color: 'var(--fg-muted)',
        }}>
          {scale ? percentText(scale) : ''}
        </div>
        <MediaButton title="Zoom in (⌘+)" data-zoom="in" disabled={!ready || scale! >= hi * 0.9999} onClick={() => step(1)}>
          <ToolbarIcon name="zoom-in" />
        </MediaButton>
        <div style={{ width: 'var(--sp-3)' }} />
        <MediaButton title="Fit to the panel (⌘0)" data-zoom="fit" text pressed={atFit} disabled={!ready} onClick={toFit}>Fit</MediaButton>
        <MediaButton title="Actual size, 100%" data-zoom="actual" text pressed={!atFit && !!scale && Math.abs(scale - 1) < 1e-6} disabled={!ready || (atFit && fit === 1)} onClick={toActual}>1:1</MediaButton>
        {extra && <><div style={{ flex: 1 }} />{extra}</>}
      </div>
      <div
        ref={boxRef}
        data-zoom-box
        className="media-focusable"
        data-zoom-mode={view.mode}
        tabIndex={0}
        role="img"
        aria-label={alt}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={onDoubleClick}
        style={{
          flex: 1, minHeight: 0, minWidth: 0, position: 'relative', overflow: 'hidden',
          // Before the sizes are known the image is fitted by CSS alone, as it was before zoom.
          display: ready ? 'block' : 'grid', placeItems: 'center', padding: ready ? 0 : FIT_PAD,
          cursor: dragging ? 'grabbing' : canPan ? 'grab' : 'default',
          touchAction: 'none', userSelect: 'none',
        }}
      >
        <img
          src={src}
          alt=""
          draggable={false}
          onLoad={(e) => {
            const el = e.currentTarget
            // An SVG with no width and height of its own reports 0: its drawn box is used.
            const r = el.naturalWidth > 0 && el.naturalHeight > 0 ? null : el.getBoundingClientRect()
            const size = r ? { w: r.width, h: r.height } : { w: el.naturalWidth, h: el.naturalHeight }
            if (size.w > 0 && size.h > 0) { setLoaded(size); onNatural?.(size) }
          }}
          onError={onError}
          style={ready ? {
            position: 'absolute', left: 0, top: 0, display: 'block', maxWidth: 'none', maxHeight: 'none',
            width: p!.w, height: p!.h,
            transform: `translate(${at!.x}px, ${at!.y}px)`,
            imageRendering: !svg && p!.scale > 1 ? 'pixelated' : 'auto',
          } : {
            maxWidth: '100%', maxHeight: '100%', minWidth: 0, minHeight: 0, objectFit: 'contain', display: 'block',
          }}
        />
      </div>
    </div>
  )
}

/** A small button for a media surface's header or bar: an icon, or a word with `text`. */
export function MediaButton({ title, onClick, text = false, pressed, disabled = false, children, ...rest }: {
  title: string
  onClick: () => void
  text?: boolean
  /** A choice that is in effect now (Fit while the image is fitted). */
  pressed?: boolean
  disabled?: boolean
  children: React.ReactNode
} & Record<`data-${string}`, string>) {
  const [hover, setHover] = useState(false)
  const lit = hover && !disabled
  return (
    <button
      {...rest}
      className="media-focusable"
      title={title}
      aria-label={title}
      aria-pressed={pressed}
      // Not the `disabled` attribute: a button that reaches its limit while it has focus (zoom in
      // at the maximum) would lose focus to the page, and the keys this viewer handles, and its
      // dialog's Escape, would stop working. It stays focusable and its click does nothing.
      aria-disabled={disabled || undefined}
      onClick={() => { if (!disabled) onClick() }}
      onDoubleClick={(e) => e.stopPropagation()}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        // Positioned, because the focus ring (.media-focusable::after in styles.css) is laid out
        // against the nearest positioned ancestor and must be this button.
        position: 'relative',
        flexShrink: 0, height: 22, minWidth: 22, padding: text ? '0 var(--sp-4)' : 0,
        display: 'grid', placeItems: 'center', border: 'none', outline: 'none',
        cursor: disabled ? 'default' : 'pointer',
        borderRadius: 'var(--radius-xs)', background: lit || pressed ? 'var(--overlay-subtle)' : 'transparent',
        // Disabled is the muted colour itself; nothing is layered on it.
        color: disabled ? 'var(--fg-muted)' : lit || pressed ? 'var(--fg)' : 'color-mix(in srgb, var(--fg) 72%, transparent)',
        fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', lineHeight: 1,
      }}
    >
      {children}
    </button>
  )
}
