import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { GridSpec } from '../../../shared/layout-grid'
import { CONTROL_OFF_INK } from '../../lib/preview-toolbar'
import { NO_PAGE_LINE, WIDTH_PRESETS, customStart, isPreset, parseCustomWidth, widthChoice, widthLine, type RedlineUnit } from '../../lib/preview-view'
import { PREVIEW_WIDTH_MAX, PREVIEW_WIDTH_MIN, type PreviewView } from '../../lib/session-layout'
import { ToolbarIcon } from '../ToolbarIcon'
import { GridSettings } from './GridSettingsBand'

// THE VIEW BAND: how the page is shown. Width, Grid and Redlines, each a label, its controls, and one
// line that states the result and where the setting is saved.
//
// A band under the toolbar that pushes the page down, not a menu over it: these are changed while
// looking at the page, and in Inspect the page is a native view that covers anything drawn over it.
// It is closed by its button, by Escape while the focus is inside it, and by a lane change (the panel
// unmounts it, which also drops a width that was being typed). A click in the page leaves it open.
//
// NOTHING IS APPLIED ONCE IT IS GONE. Its fields apply on blur, and a field loses the focus when the
// band is taken away: every change it sends goes through `alive`, which is turned off before its
// elements are removed, so a field of one lane's band can never write to the lane shown next.
// It takes at most 60% of the Preview's height and scrolls inside past that.

/** The label column. */
const LABEL_W = 58

export interface ViewBandProps {
  view: Pick<PreviewView, 'width' | 'rotated'>
  onViewChange: (patch: Partial<PreviewView>) => void
  /** The Electron source's window size, or null on the web source. */
  appWindow: { w: number; h: number } | null
  /** What a width wider than the panel is scaled down by; 1 otherwise. */
  scale: number
  /** The page area's width, which Custom starts from on Fit. */
  stageW: number
  /** The page's own width, which the grid's Auto resolves against. */
  pageW: number
  pageUp: boolean
  grid?: { on: boolean; spec: GridSpec; savedTo: string | null }
  onGridToggle?: () => void
  onGridSpecChange?: (spec: GridSpec) => void
  redlines?: { on: boolean; unit?: RedlineUnit; savedTo?: string | null }
  onRedlinesToggle?: () => void
  onRedlineUnitChange?: (unit: RedlineUnit) => void
  redlinesPaused?: boolean
  onClose: () => void
}

export function PreviewViewBand(props: ViewBandProps) {
  const alive = useRef(true)
  // A layout effect's cleanup runs before the band's elements are removed, so before any blur that
  // the removal or the next lane's focus causes.
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const guard = <A extends unknown[]>(fn: ((...a: A) => void) | undefined) => fn && ((...a: A) => { if (alive.current) fn(...a) })
  const p: ViewBandProps = {
    ...props,
    onViewChange: guard(props.onViewChange)!,
    onGridSpecChange: guard(props.onGridSpecChange),
    onRedlineUnitChange: guard(props.onRedlineUnitChange),
  }
  const choice = widthChoice(p.view)
  // Custom is on when the stored width is not a preset, or was pressed and nothing is applied yet.
  const [typing, setTyping] = useState<string | null>(null)
  const [bad, setBad] = useState(false)
  const customOn = choice === 'custom' || typing !== null
  const fieldRef = useRef<HTMLInputElement>(null)
  // A width applied from elsewhere (a preset, another lane's value) ends what was being typed.
  useEffect(() => { setTyping(null); setBad(false) }, [p.view.width, p.view.rotated])

  const choose = (id: 'fit' | 375 | 768 | 1280 | 'custom') => {
    if (id === 'custom') {
      if (!customOn) setTyping(String(customStart(p.view, p.stageW)))
      setBad(false)
      // The field takes the focus, with its number selected to type over.
      setTimeout(() => { fieldRef.current?.focus(); fieldRef.current?.select() }, 0)
      return
    }
    setTyping(null); setBad(false)
    // Another preset is never rotated.
    p.onViewChange({ width: id, rotated: false })
  }
  const fieldText = typing ?? (choice === 'custom' ? String(p.view.width) : '')
  // Escape drops what was typed. Closing moves the focus to the View button, and the field applies
  // its text when it loses the focus: this is set first, so that blur applies nothing.
  const dropped = useRef(false)
  const apply = () => {
    if (typing === null || dropped.current) return
    const n = parseCustomWidth(typing)
    if (n === null) {
      // Put back, and marked until the next edit.
      setTyping(choice === 'custom' ? null : String(customStart(p.view, p.stageW)))
      setBad(true)
      return
    }
    setBad(false)
    if (n === p.view.width && !p.view.rotated) { setTyping(null); return }
    p.onViewChange({ width: n, rotated: false })
  }
  const canRotate = isPreset(p.view.width)

  return (
    <div
      data-no-drag data-preview-view-band role="region" aria-label="View"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        // In the width field Escape first abandons what was typed.
        if (e.target === fieldRef.current && typing !== null && choice === 'custom') { setTyping(null); setBad(false); e.stopPropagation(); return }
        e.stopPropagation()
        dropped.current = true
        setTyping(null); setBad(false)
        p.onClose()
      }}
      style={{
        flexShrink: 0, maxHeight: '60%', overflowY: 'auto', overflowX: 'hidden', boxSizing: 'border-box',
        display: 'flex', flexDirection: 'column', gap: 'var(--sp-4)',
        padding: 'var(--sp-4) var(--sp-4) var(--sp-4) var(--sp-5)',
        borderBottom: '1px solid var(--border)',
        fontFamily: 'var(--font-body)', fontSize: 'var(--text-sm)', color: 'var(--fg)',
      }}
    >
      <Section name="Width" line={widthLine({ view: p.view, scale: p.scale, pageUp: p.pageUp, appWindow: p.appWindow })}>
        {!p.appWindow && (
          <>
            <Segmented
              label="Width"
              value={customOn ? 'custom' : choice}
              options={[
                { id: 'fit', label: 'Fit', title: 'Fit to the panel' },
                ...WIDTH_PRESETS.map((w) => ({ id: w, label: String(w), title: `${w} px wide` })),
                { id: 'custom', label: 'Custom', title: `Your own width, ${PREVIEW_WIDTH_MIN} to ${PREVIEW_WIDTH_MAX} px` },
              ]}
              onChange={choose}
              ownFocus="custom"
            />
            {customOn && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--sp-2)' }}>
                <input
                  ref={fieldRef}
                  data-preview-custom-width
                  aria-label="Custom width in px" aria-invalid={bad}
                  inputMode="numeric" spellCheck={false}
                  value={fieldText}
                  onChange={(e) => { setTyping(e.target.value); setBad(false) }}
                  onKeyDown={(e) => { if (e.key === 'Enter') apply() }}
                  onBlur={apply}
                  style={{
                    width: 52, height: 20, boxSizing: 'border-box', padding: '0 var(--sp-3)',
                    fontFamily: 'var(--font-mono)', fontSize: 'var(--text-sm)', fontVariantNumeric: 'tabular-nums',
                    color: 'var(--fg)', background: 'var(--overlay-subtle)', outline: 'none',
                    border: `1px solid ${bad ? 'var(--color-error)' : 'transparent'}`, borderRadius: 'var(--radius-sm)',
                  }}
                />
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>px</span>
              </span>
            )}
            <button
              className="preview-ctl" data-preview-rotate
              aria-label="Rotate" aria-disabled={!canRotate} aria-pressed={canRotate && !!p.view.rotated}
              title={canRotate ? 'Rotate' : 'Rotate (choose 375, 768 or 1280 first)'}
              onClick={() => { if (canRotate) p.onViewChange({ rotated: !p.view.rotated }) }}
              style={{
                width: 22, height: 22, padding: 0, display: 'grid', placeItems: 'center', flexShrink: 0,
                background: 'transparent', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', outline: 'none',
                cursor: canRotate ? 'pointer' : 'default',
                color: !canRotate ? 'var(--border)' : p.view.rotated ? 'var(--accent)' : 'var(--fg-muted)',
              }}
            ><ToolbarIcon name="rotate" /></button>
          </>
        )}
      </Section>

      {p.grid && p.onGridToggle && (
        <Section name="Grid" line={p.pageUp ? null : NO_PAGE_LINE}>
          <Switch label="Grid" on={p.grid.on} onToggle={p.onGridToggle} title="Show the layout grid (⌘')" />
          {p.grid.on && p.onGridSpecChange && (
            <GridSettings spec={p.grid.spec} pageW={p.pageW} savedTo={p.grid.savedTo} pageUp={p.pageUp} onChange={p.onGridSpecChange} />
          )}
        </Section>
      )}

      {p.redlines && p.onRedlinesToggle && (
        <Section
          name="Redlines"
          line={!p.pageUp ? NO_PAGE_LINE
            : p.redlinesPaused ? 'Paused while annotating'
            : `Saved for this\u00a0lane${p.redlines.on && p.onRedlineUnitChange ? (p.redlines.savedTo ? ` · unit saved to\u00a0${p.redlines.savedTo}` : ' · unit not saved: this lane has no\u00a0project') : ''}`}
        >
          <Switch label="Redlines" on={p.redlines.on} onToggle={p.onRedlinesToggle} title="Measure the page: hover, or ⌥-click an element to measure from it (⌘⇧')" />
          {p.redlines.on && p.onRedlineUnitChange && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--sp-3)' }}>
              <span style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>Unit</span>
              <Segmented
                label="Redline unit"
                value={p.redlines.unit ?? 'px'}
                options={[
                  { id: 'px', label: 'px', title: 'CSS px' },
                  { id: 'rem', label: 'rem', title: 'px divided by the page\u2019s root font size, to two decimals' },
                ]}
                onChange={p.onRedlineUnitChange}
              />
            </span>
          )}
        </Section>
      )}
    </div>
  )
}

function Section({ name, line, children }: { name: string; line: string | null; children: React.ReactNode }) {
  return (
    <div data-view-section={name} style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--sp-4)', minWidth: 0 }}>
      <span style={{ width: LABEL_W, flexShrink: 0, lineHeight: '22px', fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--fg-muted)' }}>{name}</span>
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)' }}>
        <span style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 'var(--sp-4)', rowGap: 'var(--sp-2)', minHeight: 22 }}>{children}</span>
        {line && <span data-view-line style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', lineHeight: 1.5 }}>{line}</span>}
      </span>
    </div>
  )
}

/** One of several, as one tab stop: Left and Right move the choice. `ownFocus`: a choice that moves
 *  the focus itself (Custom, to its field). The focus is not then put on its segment: that took it
 *  from the field at once, the field applied its unchanged number, and the choice went back to
 *  where it came from, so Right from 1280 never reached Custom (Review #6494 P6). */
function Segmented<T extends string | number>({ label, value, options, onChange, ownFocus }: {
  label: string
  value: T
  options: { id: T; label: string; title: string }[]
  onChange: (id: T) => void
  ownFocus?: T
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const step = (by: number) => {
    const i = options.findIndex((o) => o.id === value)
    const next = options[(i + by + options.length) % options.length]
    onChange(next.id)
    if (next.id === ownFocus) return
    setTimeout(() => ref.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus(), 0)
  }
  return (
    <span
      ref={ref} role="radiogroup" aria-label={label}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); step(1) }
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); step(-1) }
      }}
      style={{ display: 'inline-flex', flexShrink: 0, border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: 1 }}
    >
      {options.map((o) => {
        const on = o.id === value
        return (
          <button
            key={String(o.id)} className="preview-ctl" role="radio" aria-checked={on} tabIndex={on ? 0 : -1}
            data-segment={String(o.id)} title={o.title}
            onClick={() => onChange(o.id)}
            style={{
              height: 20, padding: '0 var(--sp-4)', border: 'none', borderRadius: 5, cursor: 'pointer', outline: 'none',
              fontFamily: 'var(--font-body)', fontSize: 'var(--text-xs)', fontWeight: 600,
              background: on ? 'var(--overlay-subtle)' : 'transparent',
              color: on ? 'var(--accent)' : CONTROL_OFF_INK,
            }}
          >{o.label}</button>
        )
      })}
    </span>
  )
}

function Switch({ label, on, onToggle, title }: { label: string; on: boolean; onToggle: () => void; title: string }) {
  return (
    <button
      className="preview-ctl" role="switch" aria-checked={on} aria-label={label} title={title} data-view-switch={label}
      onClick={onToggle}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 'var(--sp-3)', height: 22, padding: '0 var(--sp-3) 0 var(--sp-1)',
        background: 'transparent', border: 'none', borderRadius: 'var(--radius-sm)', cursor: 'pointer', outline: 'none',
        fontFamily: 'var(--font-body)', fontSize: 'var(--text-xs)', fontWeight: 600,
        color: on ? 'var(--accent)' : CONTROL_OFF_INK,
      }}
    >
      <span aria-hidden style={{
        width: 22, height: 12, borderRadius: 'var(--radius-sm)', boxSizing: 'border-box', padding: 1, display: 'flex',
        justifyContent: on ? 'flex-end' : 'flex-start',
        background: on ? 'color-mix(in srgb, var(--accent) 35%, transparent)' : 'var(--overlay-medium)',
      }}>
        <span style={{ width: 10, height: 10, borderRadius: 5, background: on ? 'var(--accent)' : 'var(--fg-muted)' }} />
      </span>
      {on ? 'On' : 'Off'}
    </button>
  )
}
