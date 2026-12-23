import { useEffect, useState } from 'react'
import { ToolbarIcon } from '../ToolbarIcon'
import { tildePath } from '../../lib/format'
import { IMAGE_UNDECODABLE_TEXT, imageMetaText, imageRefusalText, isTooLarge, type ImagePreview } from '../../../shared/image-preview'

// The side panel's Image tab: a local image opened from a link in the lane's terminal
// (lib/terminal-links). The file is read through main (`imagePreview`), which answers only for a
// regular file with an image extension, up to IMAGE_PREVIEW_MAX_BYTES. The image is drawn from
// that data URL in an <img>, so an SVG runs no script and loads nothing from the network.
//
// The header says what the file is and holds the two things to do with it: open it in the system
// viewer (the `external` glyph, as everywhere the app hands something to the system) and close
// the tab (a word, so it shares a glyph with nothing).

// `seq` goes up each time a link to an image is clicked (lib/panel-image). The file is read again
// on every change of it, so a path the agent wrote again shows the new picture.

export function ImagePanel({ path, seq, onClose }: { path: string; seq: number; onClose: () => void }) {
  const [preview, setPreview] = useState<ImagePreview | null>(null)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  // The <img> could not decode the bytes main returned (a text file named `.png`).
  const [broken, setBroken] = useState(false)

  useEffect(() => {
    let cancelled = false
    setPreview(null)
    setNatural(null)
    setBroken(false)
    const missing: ImagePreview = { ok: false, reason: 'not-found', name: path.split('/').pop() ?? path }
    const read = window.operator?.imagePreview
    Promise.resolve(read ? read(path) : missing)
      .catch(() => missing)
      .then((p) => { if (!cancelled) setPreview(p) })
    return () => { cancelled = true }
  }, [path, seq])

  const name = preview?.name || path.split('/').pop() || path
  // Too many bytes or too many pixels: no picture, and the system viewer is still offered.
  const tooLarge = isTooLarge(preview)
  const missing = preview !== null && !preview.ok && !tooLarge
  const meta = imageMetaText(preview, natural)

  return (
    <div data-image-panel style={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{
        flexShrink: 0, display: 'flex', alignItems: 'center', gap: 'var(--sp-4)',
        padding: 'var(--sp-3) var(--sp-4) var(--sp-3) var(--sp-5)', borderBottom: '1px solid var(--border)',
      }}>
        <div style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)', lineHeight: 1.4 }}>
          <div data-image-panel-name title={path} style={{
            fontSize: 'var(--text-sm)', color: 'var(--fg)',
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          }}>
            {name}
          </div>
          <div data-image-panel-meta style={{
            fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', minHeight: '1.4em',
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          }}>
            {meta}
          </div>
        </div>
        {!missing && (
          <HeaderButton title="Open in the system viewer" onClick={() => { void window.operator?.imageOpenSystem?.(path) }}>
            <ToolbarIcon name="external" />
          </HeaderButton>
        )}
        <HeaderButton title="Close the image" onClick={onClose} text>Close</HeaderButton>
      </div>

      <div style={{
        flex: 1, minHeight: 0, minWidth: 0, display: 'grid', placeItems: 'center',
        padding: 'var(--sp-5)', overflow: 'hidden',
      }}>
        {preview?.ok && !broken && (
          <img
            src={preview.dataUrl}
            alt={name}
            draggable={false}
            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onError={() => setBroken(true)}
            style={{ maxWidth: '100%', maxHeight: '100%', minWidth: 0, minHeight: 0, objectFit: 'contain', display: 'block' }}
          />
        )}
        {(missing || tooLarge || broken) && (
          <div data-image-panel-state={preview && !preview.ok ? preview.reason : 'undecodable'} style={{ maxWidth: 320, textAlign: 'center', fontFamily: 'var(--font-mono)', lineHeight: 1.5 }}>
            <div style={{ fontSize: 'var(--text-sm)', color: 'var(--fg)' }}>
              {preview && !preview.ok ? imageRefusalText(preview) : IMAGE_UNDECODABLE_TEXT}
            </div>
            <div style={{ marginTop: 'var(--sp-2)', fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', wordBreak: 'break-all' }}>
              {tildePath(path)}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function HeaderButton({ title, onClick, text = false, children }: { title: string; onClick: () => void; text?: boolean; children: React.ReactNode }) {
  const [hover, setHover] = useState(false)
  return (
    <button
      title={title}
      aria-label={title}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        flexShrink: 0, height: 22, minWidth: 22, padding: text ? '0 var(--sp-4)' : 0,
        display: 'grid', placeItems: 'center', border: 'none', outline: 'none', cursor: 'pointer',
        borderRadius: 'var(--radius-xs)', background: hover ? 'var(--overlay-subtle)' : 'transparent',
        color: hover ? 'var(--fg)' : text ? 'color-mix(in srgb, var(--fg) 72%, transparent)' : 'var(--fg-muted)',
        fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', lineHeight: 1,
      }}
    >
      {children}
    </button>
  )
}
