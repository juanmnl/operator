import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { holdEscape } from '../../lib/preview-picker-escape'
import { ToolbarIcon, type ToolbarIconName } from '../ToolbarIcon'

// A MENU DROPPED FROM THE PREVIEW'S BAR: the More menu and the Electron source's window picker.
//
// It lies over the page area. The native Inspect view is drawn above everything the renderer
// draws, so AppPreviewPanel hides that view for as long as a menu is open (`hideInspect`), as it
// does for the server picker; this component only reports closing.
//
// Keys: Up and Down move between the items, Home and End go to the ends, Enter or Space chooses,
// Escape closes and gives the focus back to the button that opened the menu. Escape goes through
// lib/preview-picker-escape, because a terminal or an attached app window would take the key first.

export type PreviewMenuItem =
  | { kind: 'heading'; label: string }
  | { kind: 'rule' }
  | {
      kind: 'item'
      id: string
      label: string
      icon?: ToolbarIconName
      /** A tick in the leading column: the chosen one of a group. Items of a group all set it. */
      checked?: boolean
      /** Shown at the right, in the mono face: a window's size. */
      detail?: string
      disabled?: boolean
      title?: string
      onChoose: () => void
    }

export function PreviewMenu({ name, items, onClose, anchor, style }: {
  /** For `data-preview-menu` and the accessible name. */
  name: string
  items: PreviewMenuItem[]
  /** `chosen`: an item was chosen, so the focus is not taken back to the opener. */
  onClose: () => void
  /** The button that opened it: Escape returns the focus there. */
  anchor: React.RefObject<HTMLElement | null>
  /** Where it sits in the bar's positioned box. */
  style: React.CSSProperties
}) {
  const box = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => holdEscape(() => { closeRef.current(); anchor.current?.focus() }), [anchor])
  const buttons = () => [...(box.current?.querySelectorAll<HTMLButtonElement>('button[data-menu-item]:not([aria-disabled="true"])') ?? [])]
  useLayoutEffect(() => { buttons()[0]?.focus() }, [])
  const move = (e: React.KeyboardEvent) => {
    const all = buttons()
    if (all.length === 0) return
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    const to = e.key === 'ArrowDown' ? (at + 1) % all.length
      : e.key === 'ArrowUp' ? (at - 1 + all.length) % all.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : -1
    if (to < 0) return
    e.preventDefault()
    all[to].focus()
  }
  return (
    <>
      {/* Click-away. Marked no-drag: it sits inside the panel's DragRegion band. */}
      <div data-no-drag data-preview-menu-away onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 99 }} />
      <div
        ref={box}
        role="menu"
        aria-label={name}
        data-no-drag
        data-preview-menu={name}
        onKeyDown={move}
        style={{
          position: 'absolute', zIndex: 100, minWidth: 190, maxWidth: 'calc(100% - var(--sp-6))',
          padding: 'var(--sp-2)', boxSizing: 'border-box',
          background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)',
          boxShadow: 'var(--shadow-pop)', fontFamily: 'var(--font-body)', fontSize: 'var(--text-sm)',
          ...style,
        }}
      >
        {items.map((it, i): ReactNode => {
          if (it.kind === 'rule') return <div key={i} role="separator" style={{ height: 1, background: 'var(--border)', margin: 'var(--sp-2) 0' }} />
          if (it.kind === 'heading') {
            return (
              <div key={i} style={{
                padding: 'var(--sp-3) var(--sp-4) var(--sp-2)', fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)',
                textTransform: 'uppercase', letterSpacing: '0.12em', color: 'var(--fg-muted)',
              }}>{it.label}</div>
            )
          }
          const grouped = it.checked !== undefined
          return (
            <button
              key={it.id}
              role={grouped ? 'menuitemradio' : 'menuitem'}
              aria-checked={grouped ? !!it.checked : undefined}
              aria-disabled={it.disabled || undefined}
              data-menu-item={it.id}
              title={it.title}
              onClick={() => { if (it.disabled) return; onClose(); it.onChoose() }}
              className="preview-menu-item"
              style={{
                display: 'flex', alignItems: 'center', gap: 'var(--sp-4)', width: '100%', height: 26, boxSizing: 'border-box',
                padding: '0 var(--sp-4)', border: '1px solid transparent', borderRadius: 'var(--sp-2)', background: 'transparent',
                font: 'inherit', textAlign: 'left', whiteSpace: 'nowrap', outline: 'none',
                color: it.disabled ? 'var(--fg-muted)' : 'var(--fg)', cursor: it.disabled ? 'default' : 'pointer',
              }}
            >
              {grouped && (
                <span data-menu-check={it.checked ? 'true' : undefined} style={{ width: 12, flexShrink: 0, display: 'flex', color: 'var(--accent)' }}>
                  {it.checked && <ToolbarIcon name="check" />}
                </span>
              )}
              {it.icon && <span style={{ display: 'flex', flexShrink: 0, color: 'var(--fg-muted)' }}><ToolbarIcon name={it.icon} /></span>}
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{it.label}</span>
              {it.detail && (
                <span style={{ marginLeft: 'auto', paddingLeft: 'var(--sp-6)', flexShrink: 0, fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', fontVariantNumeric: 'tabular-nums' }}>{it.detail}</span>
              )}
            </button>
          )
        })}
      </div>
    </>
  )
}
