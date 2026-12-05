import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { DesignBoard, DesignFlow, DesignFrame } from '../../../shared/types'
import {
  VIEWPORTS, MAX_FRAMES, FRAME_GAP, FRAME_HEADER_H,
  addFlow, addFrame, canAddFrame, coerceDesignBoard, fitView, frameCount, frameNotePrompt, frameUrl, layoutBoard,
  moveFrame, normalizeOrigin, patchFrame, removeFlow, removeFrame, renameFlow, starterBoard, zoomAbout,
} from '../../lib/design-board'

// THE DESIGN VIEW: a project's screens on one board, grouped into flows.
//
// Every frame is the project's running app at a route and a viewport, so the board shows what the
// code draws now and cannot go stale. Changing a design is a note on a frame, which is sent to the
// lane as a prompt; the frame shows the result when the dev server reloads.
//
// Each frame is a separate copy of the page, which is why the board has a frame limit and why the
// frames are only mounted while this view is on screen (DashboardView renders it for the Design
// main view only).

/** Screen width of the flow-name column left of the board. */
const LABEL_W = 150
const MONO: CSSProperties = { fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '0.08em', textTransform: 'uppercase' }
const btn: CSSProperties = {
  fontFamily: 'var(--font-body)', fontSize: 11, lineHeight: 1, color: 'var(--fg)', cursor: 'pointer', outline: 'none',
  padding: '6px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', background: 'transparent', whiteSpace: 'nowrap',
}
const ghost: CSSProperties = { ...btn, border: '1px solid transparent', color: 'var(--fg-muted)', padding: '6px 6px' }
const field: CSSProperties = {
  fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--fg)', outline: 'none', minWidth: 0,
  padding: '5px 8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', background: 'var(--bg-surface)',
}

export function DesignCanvas({ board: rawBoard, laneOrigin, onChange, onSendNote, onOpenInPreview }: {
  board: DesignBoard | undefined
  /** The lane's own dev server, used while the board names no origin. */
  laneOrigin: string | null
  onChange: (next: DesignBoard) => void
  /** Sends a note about a frame to the lane. Absent when the lane is not running. */
  onSendNote?: (text: string) => void
  onOpenInPreview?: () => void
}) {
  const board = useMemo(() => coerceDesignBoard(rawBoard), [rawBoard])
  const origin = board.origin ?? normalizeOrigin(laneOrigin)
  const layout = useMemo(() => layoutBoard(board), [board])

  const viewportRef = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ zoom: 0.4, x: 48, y: 48 })
  const [selected, setSelected] = useState<string | null>(null)
  /** The one frame that takes clicks and scrolling. Every other frame is inert, so the board pans. */
  const [live, setLive] = useState<string | null>(null)
  const [originDraft, setOriginDraft] = useState<string | null>(null)
  const [reload, setReload] = useState(0)

  /** The person has panned or zoomed since the last fit; a resize then leaves the view alone. */
  const moved = useRef(false)
  const fit = useCallback(() => {
    const el = viewportRef.current
    if (!el) return
    // The flow names sit left of the board at a constant screen size, so they get their own strip.
    const strip = LABEL_W + 20
    // In the side panel the board is a few hundred pixels wide, so the margin shrinks with it.
    const margin = el.clientWidth < 640 ? 16 : 48
    const v = fitView(layout, { width: Math.max(200, el.clientWidth - strip), height: el.clientHeight }, margin)
    setView({ ...v, x: v.x + strip })
    moved.current = false
  }, [layout])
  // Fit once per board identity (the number of frames), not on every edit: an edit must not move
  // the board under the person's hands.
  const fitKey = `${board.flows.length}:${frameCount(board)}`
  const fittedFor = useRef<string | null>(null)
  useEffect(() => {
    if (fittedFor.current === fitKey) return
    fittedFor.current = fitKey
    fit()
  }, [fitKey, fit])
  // Refit when the board's slot changes size (the side panel dragged, the window resized, the
  // board moved between the main view and the panel), unless the person has placed the view.
  const fitRef = useRef(fit); fitRef.current = fit
  useEffect(() => {
    const el = viewportRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { if (!moved.current) fitRef.current() })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Wheel: pan, or zoom with ⌘/ctrl (a trackpad pinch arrives as ctrl+wheel). Registered by hand
  // because React's wheel listener is passive and cannot stop the page from scrolling.
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      moved.current = true
      const r = el.getBoundingClientRect()
      if (e.ctrlKey || e.metaKey) {
        setView((v) => zoomAbout(v, v.zoom * Math.exp(-e.deltaY * 0.01), { x: e.clientX - r.left, y: e.clientY - r.top }))
      } else {
        setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }))
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null)
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('[data-design-control]')) return
    setLive(null)
    setSelected(null)
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    moved.current = true
    setView((v) => ({ ...v, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y }))
  }
  const onPointerUp = () => { drag.current = null }

  const zoomBy = (factor: number) => {
    const el = viewportRef.current
    if (!el) return
    moved.current = true
    setView((v) => zoomAbout(v, v.zoom * factor, { x: el.clientWidth / 2, y: el.clientHeight / 2 }))
  }

  const commitOrigin = () => {
    if (originDraft === null) return
    const next = normalizeOrigin(originDraft)
    onChange(next ? { ...board, origin: next } : { flows: board.flows })
    setOriginDraft(null)
  }

  const full = !canAddFrame(board)
  const empty = board.flows.length === 0

  return (
    <div data-design-view style={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg-terminal)' }}>
      {/* Bar: where the screens come from, and the view controls. */}
      <div data-design-control style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 'var(--sp-4)', padding: '6px 12px', borderBottom: '1px solid var(--border)' }}>
        <span style={{ ...MONO, color: 'var(--fg-muted)' }}>Server</span>
        <input
          aria-label="Server the screens are loaded from"
          value={originDraft ?? origin ?? ''}
          placeholder={laneOrigin ? laneOrigin : 'port or URL, e.g. 5173'}
          onChange={(e) => setOriginDraft(e.target.value)}
          onBlur={commitOrigin}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setOriginDraft(null) }}
          style={{ ...field, width: 220 }}
        />
        {!board.origin && origin && <span style={{ fontSize: 11, color: 'var(--fg-muted)', whiteSpace: 'nowrap' }}>this lane&rsquo;s dev server</span>}
        <span style={{ flex: 1 }} />
        <span style={{ fontSize: 11, color: full ? 'var(--color-warning)' : 'var(--fg-muted)', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
          {frameCount(board)} of {MAX_FRAMES} screens
        </span>
        <button style={ghost} title="Reload every screen" onClick={() => setReload((n) => n + 1)}>Reload</button>
        <button style={ghost} title="Zoom out" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}>−</button>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--fg-muted)', width: 40, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>{Math.round(view.zoom * 100)}%</span>
        <button style={ghost} title="Zoom in" aria-label="Zoom in" onClick={() => zoomBy(1.25)}>+</button>
        <button style={btn} title="Show the whole board" onClick={fit}>Fit</button>
        <button style={btn} onClick={() => onChange(addFlow(board))}>Add flow</button>
      </div>

      <div
        ref={viewportRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        style={{
          flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden', cursor: drag.current ? 'grabbing' : 'grab',
          // A dot grid that moves and scales with the board, so panning is visible on empty space.
          backgroundImage: 'radial-gradient(circle, var(--border) 1px, transparent 1px)',
          backgroundSize: `${24 * view.zoom}px ${24 * view.zoom}px`,
          backgroundPosition: `${view.x}px ${view.y}px`,
        }}
      >
        {empty ? (
          <div data-design-control style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', cursor: 'default' }}>
            <div style={{ maxWidth: 420, textAlign: 'center' }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--fg)' }}>No screens on this board yet</div>
              <p style={{ marginTop: 8, fontSize: 12, lineHeight: 1.5, color: 'var(--fg-muted)' }}>
                A screen is a route of this project&rsquo;s running app at a fixed size. Put the screens of
                one task side by side as a flow, then send notes on them to the lane.
              </p>
              <button style={{ ...btn, marginTop: 14, borderColor: 'var(--accent)', color: 'var(--accent)' }} onClick={() => onChange({ ...starterBoard(), ...(board.origin ? { origin: board.origin } : {}) })}>
                Start with the home screen
              </button>
              {!origin && <p style={{ marginTop: 10, fontSize: 11, color: 'var(--fg-muted)' }}>No dev server is known for this lane. Type its port in the Server field.</p>}
            </div>
          </div>
        ) : (
          <div style={{ position: 'absolute', left: 0, top: 0, transformOrigin: '0 0', transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
            {layout.flows.map(({ flow, y, height }) => (
              <FlowRow key={flow.id} flow={flow} y={y} zoom={view.zoom} full={full}
                onRename={(name) => onChange(renameFlow(board, flow.id, name))}
                onRemove={() => onChange(removeFlow(board, flow.id))}
                onAddFrame={() => onChange(addFrame(board, flow.id))}
                addX={flow.frames.reduce((x, f) => x + f.width + FRAME_GAP, 0)}
                rowH={height}
              />
            ))}
            {/* Arrows between consecutive screens of a flow. */}
            {layout.frames.filter((p) => p.index > 0).map((p) => (
              <div key={`arrow-${p.frame.id}`} aria-hidden style={{
                position: 'absolute', left: p.x - FRAME_GAP + 12, top: p.y + FRAME_HEADER_H + 120, width: FRAME_GAP - 24, height: 2,
                background: 'var(--fg-muted)',
              }}>
                <span style={{ position: 'absolute', right: -2, top: -5, width: 0, height: 0, borderLeft: '10px solid var(--fg-muted)', borderTop: '6px solid transparent', borderBottom: '6px solid transparent' }} />
              </div>
            ))}
            {layout.frames.map((p) => {
              const flow = board.flows.find((f) => f.id === p.flowId)!
              return (
                <FrameCard key={p.frame.id} frame={p.frame} x={p.x} y={p.y} zoom={view.zoom}
                  src={frameUrl(origin, p.frame)} reload={reload}
                  selected={selected === p.frame.id} live={live === p.frame.id}
                  first={p.index === 0} last={p.index === flow.frames.length - 1}
                  onSelect={() => setSelected(p.frame.id)}
                  onLive={(on) => { setLive(on ? p.frame.id : null); setSelected(p.frame.id) }}
                  onPatch={(patch) => onChange(patchFrame(board, p.frame.id, patch))}
                  onMove={(by) => onChange(moveFrame(board, p.frame.id, by))}
                  onRemove={() => { onChange(removeFrame(board, p.frame.id)); setSelected(null) }}
                  onSendNote={onSendNote && ((note) => onSendNote(frameNotePrompt(origin, flow, p.frame, note)))}
                />
              )
            })}
          </div>
        )}
      </div>

      <div data-design-control style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 12, padding: '5px 12px', borderTop: '1px solid var(--border)', fontSize: 11, color: 'var(--fg-muted)' }}>
        <span>Drag or scroll to move. Hold ⌘ and scroll to zoom. Double-click a screen to use it; click outside to stop.</span>
        <span style={{ flex: 1 }} />
        {onOpenInPreview && <button style={ghost} onClick={onOpenInPreview} title="Open the Preview view for grid, redlines and annotations on one screen">Open Preview</button>}
      </div>
    </div>
  )
}

function FlowRow({ flow, y, zoom, full, onRename, onRemove, onAddFrame, addX, rowH }: {
  flow: DesignFlow; y: number; zoom: number; full: boolean; addX: number; rowH: number
  onRename: (name: string) => void; onRemove: () => void; onAddFrame: () => void
}) {
  // Labels and controls are drawn at a constant screen size: the board is usually at 20–40%, where
  // text scaled with it could not be read.
  const k = 1 / zoom
  return (
    <>
      {/* To the LEFT of the row, right-aligned against it. Above the row it collided with the
          screens' own labels: both are a constant size on screen, and the gap between them is in
          board pixels, which is 13 screen pixels at 30%. */}
      <div data-design-control style={{
        position: 'absolute', left: 0, top: y + 44 + FRAME_HEADER_H, width: LABEL_W,
        transform: `translateX(-100%) translateX(${-20 * k}px) scale(${k})`, transformOrigin: '100% 0',
        display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4, cursor: 'default', whiteSpace: 'nowrap',
      }}>
        <input
          aria-label="Flow name"
          value={flow.name}
          onChange={(e) => onRename(e.target.value)}
          style={{ ...field, border: '1px solid transparent', background: 'transparent', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, width: LABEL_W, textAlign: 'right' }}
        />
        <span style={{ ...MONO, color: 'var(--fg-muted)', paddingRight: 8 }}>{flow.frames.length} {flow.frames.length === 1 ? 'screen' : 'screens'}</span>
        <button style={{ ...ghost, padding: '2px 8px' }} onClick={onRemove} title="Remove this flow and its screens">Remove flow</button>
      </div>
      <button
        data-design-control
        disabled={full}
        onClick={onAddFrame}
        title={full ? `A board holds ${MAX_FRAMES} screens` : 'Add a screen to this flow'}
        style={{
          position: 'absolute', left: addX, top: y + 44 + FRAME_HEADER_H, width: 200 * k, height: Math.min(rowH - 44 - FRAME_HEADER_H, 200 * k),
          border: `${k}px dashed var(--border)`, borderRadius: 8 * k, background: 'transparent', outline: 'none',
          color: 'var(--fg-muted)', fontFamily: 'var(--font-body)', fontSize: 12 * k, cursor: full ? 'default' : 'pointer',
        }}
      >
        + Add screen
      </button>
    </>
  )
}

function FrameCard({ frame, x, y, zoom, src, reload, selected, live, first, last, onSelect, onLive, onPatch, onMove, onRemove, onSendNote }: {
  frame: DesignFrame; x: number; y: number; zoom: number; src: string | null; reload: number
  selected: boolean; live: boolean; first: boolean; last: boolean
  onSelect: () => void; onLive: (on: boolean) => void
  onPatch: (patch: Partial<Omit<DesignFrame, 'id'>>) => void
  onMove: (by: -1 | 1) => void; onRemove: () => void
  onSendNote?: (note: string) => void
}) {
  const k = 1 / zoom
  const [note, setNote] = useState('')
  const [sent, setSent] = useState(false)
  const preset = VIEWPORTS.find((v) => v.width === frame.width && v.height === frame.height)?.id ?? 'custom'
  const send = () => {
    if (!onSendNote || !note.trim()) return
    onSendNote(note)
    setNote('')
    setSent(true)
    window.setTimeout(() => setSent(false), 2500)
  }
  return (
    <div style={{ position: 'absolute', left: x, top: y, width: frame.width }}>
      {/* Header, at a constant screen size. Its box is FRAME_HEADER_H board pixels tall whatever
          the zoom, so the frame below never moves when the zoom changes. */}
      <div style={{ height: FRAME_HEADER_H, position: 'relative' }}>
        <div data-design-control onPointerDown={onSelect} style={{
          position: 'absolute', left: 0, bottom: 6, transform: `scale(${k})`, transformOrigin: '0 100%',
          width: frame.width * zoom, display: 'flex', alignItems: 'center', gap: 8, cursor: 'default', whiteSpace: 'nowrap',
        }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: selected ? 'var(--accent)' : 'var(--fg)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{frame.label || frame.path}</span>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--fg-muted)', fontVariantNumeric: 'tabular-nums' }}>{frame.width}×{frame.height}</span>
        </div>
      </div>

      <div
        onPointerDown={(e) => { if (!live) { e.stopPropagation(); onSelect() } }}
        onDoubleClick={() => onLive(true)}
        data-design-control
        style={{
          position: 'relative', width: frame.width, height: frame.height, overflow: 'hidden', background: '#fff', cursor: live ? 'auto' : 'pointer',
          // An outline in board pixels would vanish at 20% zoom; this one is always 2 screen pixels.
          boxShadow: `0 0 0 ${(selected || live ? 2 : 1) * k}px ${live ? 'var(--accent)' : selected ? 'color-mix(in srgb, var(--accent) 60%, transparent)' : 'var(--border)'}`,
        }}
      >
        {src ? (
          <iframe
            key={reload}
            title={frame.label || frame.path}
            src={src}
            loading="lazy"
            // The page gets scripts and its own origin, which a dev server's app needs to run; it
            // gets no access to the top window, popups or downloads.
            sandbox="allow-scripts allow-same-origin allow-forms"
            style={{ width: frame.width, height: frame.height, border: 'none', display: 'block', pointerEvents: live ? 'auto' : 'none' }}
          />
        ) : (
          <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'var(--bg-surface)', color: 'var(--fg-muted)', fontSize: 14 * k }}>No server set</div>
        )}
      </div>

      {selected && (
        <div data-design-control style={{
          position: 'absolute', left: 0, top: FRAME_HEADER_H + frame.height + 10 * k, transform: `scale(${k})`, transformOrigin: '0 0',
          width: 420, padding: 10, borderRadius: 'var(--radius-md)', border: '1px solid var(--border)', background: 'var(--bg-surface)',
          boxShadow: 'var(--shadow-pop)', display: 'flex', flexDirection: 'column', gap: 8, cursor: 'default', zIndex: 2,
        }}>
          <div style={{ display: 'flex', gap: 6 }}>
            <input aria-label="Screen name" placeholder="Name" value={frame.label} onChange={(e) => onPatch({ label: e.target.value })} style={{ ...field, flex: 1, fontFamily: 'var(--font-body)' }} />
            <input aria-label="Path" placeholder="/path" defaultValue={frame.path} key={frame.path}
              onBlur={(e) => onPatch({ path: e.target.value })}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
              style={{ ...field, flex: 1 }} />
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <select aria-label="Viewport" value={preset}
              onChange={(e) => { const v = VIEWPORTS.find((p) => p.id === e.target.value); if (v) onPatch({ width: v.width, height: v.height }) }}
              style={{ ...field, fontFamily: 'var(--font-body)' }}>
              {VIEWPORTS.map((v) => <option key={v.id} value={v.id}>{v.label} {v.width}×{v.height}</option>)}
              {preset === 'custom' && <option value="custom">Custom {frame.width}×{frame.height}</option>}
            </select>
            <span style={{ flex: 1 }} />
            <button style={ghost} disabled={first} onClick={() => onMove(-1)} title="Move earlier in the flow" aria-label="Move earlier">←</button>
            <button style={ghost} disabled={last} onClick={() => onMove(1)} title="Move later in the flow" aria-label="Move later">→</button>
            <button style={{ ...ghost, color: 'var(--color-error)' }} onClick={onRemove}>Remove</button>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              aria-label="Note for the lane about this screen"
              placeholder={onSendNote ? 'What should change on this screen?' : 'Start this lane to send notes'}
              disabled={!onSendNote}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') send() }}
              style={{ ...field, flex: 1, fontFamily: 'var(--font-body)' }}
            />
            <button style={{ ...btn, borderColor: onSendNote && note.trim() ? 'var(--accent)' : 'var(--border)', color: onSendNote && note.trim() ? 'var(--accent)' : 'var(--fg-muted)' }} disabled={!onSendNote || !note.trim()} onClick={send}>
              {sent ? 'Sent' : 'Send to lane'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
