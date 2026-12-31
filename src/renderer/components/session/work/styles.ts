import type { CSSProperties } from 'react'

export const MONO: CSSProperties = { fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }

/** A text button of the Work tab. `off`: it cannot be used now (`aria-disabled`, still focusable
 *  so that its title says why). */
export function btnStyle(off: boolean): CSSProperties {
  return {
    fontFamily: 'var(--font-body)', fontSize: 'var(--text-sm)', lineHeight: 1, whiteSpace: 'nowrap',
    padding: 'var(--sp-3) var(--sp-5)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)',
    background: 'transparent', color: off ? 'var(--fg-muted)' : 'var(--fg)', cursor: off ? 'default' : 'pointer',
  }
}

export const chipStyle: CSSProperties = {
  ...MONO, fontSize: 'var(--text-xs)', lineHeight: 1, whiteSpace: 'nowrap',
  padding: 'var(--sp-2) var(--sp-3)', borderRadius: 'var(--radius-xs)', border: 'none',
  background: 'var(--overlay-subtle)', color: 'var(--fg)', cursor: 'pointer',
}

export const labelStyle: CSSProperties = {
  ...MONO, fontSize: 'var(--text-2xs)', letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--fg-muted)', flexShrink: 0, width: 56,
}
