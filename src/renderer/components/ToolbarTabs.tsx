import type { ReactNode } from 'react'

/** The tabs of a toolbar band: Console / Design / Preview, Board / Team / Moodboard, Plan / Diff /
 *  Preview. One component so the three bands cannot drift apart; they had three paddings, two
 *  letter-spacings and one of them a border box. Pages inside a `PageShell` use its underlined
 *  tabs instead, which are a different level (a page's sections, not a band's views). */
export function ToolbarTabs<T extends string>({ tabs, active, onSelect, dataAttr }: {
  tabs: ReadonlyArray<{ id: T; label: string; suffix?: ReactNode; title?: string }>
  active: T
  onSelect: (id: T) => void
  /** Attribute name for test hooks, e.g. `data-project-tab`; the active one also gets `<name>-active`. */
  dataAttr?: string
}) {
  return (
    <span
      role="tablist"
      style={{
        display: 'flex', alignItems: 'center', gap: 'var(--sp-1)', flexShrink: 0,
        // @ts-expect-error Electron-specific CSS property
        WebkitAppRegion: 'no-drag',
      }}
    >
      {tabs.map((t) => {
        const on = t.id === active
        const hooks = dataAttr ? { [dataAttr]: t.id, [`${dataAttr}-active`]: on ? 'true' : undefined } : {}
        return (
          <button
            key={t.id}
            role="tab"
            aria-selected={on}
            title={t.title}
            onClick={() => onSelect(t.id)}
            {...hooks}
            style={{
              fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 500, lineHeight: 1,
              textTransform: 'uppercase', letterSpacing: '0.12em', whiteSpace: 'nowrap',
              cursor: 'pointer', outline: 'none', border: 'none',
              padding: '6px 10px', borderRadius: 'var(--radius-sm)',
              background: on ? 'var(--overlay-subtle)' : 'transparent',
              color: on ? 'var(--accent)' : 'var(--fg-muted)',
            }}
          >
            {t.label}{t.suffix}
          </button>
        )
      })}
    </span>
  )
}
