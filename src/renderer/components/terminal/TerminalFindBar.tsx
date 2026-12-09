import { useEffect, useRef } from 'react'
import { findCountLabel, findFieldKey, type FindResults } from '../../lib/terminal-find'

// The find bar inside a terminal pane (⌘F). TerminalPane owns its state and the search addon
// (lib/terminal-find-session); this draws the field and turns its keys into actions.
//
// It sits beside xterm's element, not inside it, so its keys never reach xterm's textarea, and it
// writes nothing anywhere. Every key it acts on is stopped here, so Esc does not also close the
// scratch shell and Enter does not reach a window handler. `data-terminal-find` lets the shell's
// Esc listener (which runs first, in the capture phase) leave Esc to the bar.
export function TerminalFindBar({
  query, caseSensitive, results, focusSeq,
  onQuery, onCase, onStep, onClose,
}: {
  query: string
  caseSensitive: boolean
  results: FindResults | null
  /** Bumped on every open request: focus the field and select its text. */
  focusSeq: number
  onQuery: (q: string) => void
  onCase: (on: boolean) => void
  onStep: (dir: 'next' | 'prev') => void
  onClose: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.focus()
    el.select()
  }, [focusSeq])

  const count = findCountLabel(query, results)
  const none = !!query && count === 'No matches'
  const button = {
    background: 'transparent', border: 'none', padding: '2px 6px', borderRadius: 4,
    fontSize: 12, lineHeight: '16px', cursor: 'pointer', fontFamily: 'inherit', outline: 'none',
  } as const

  return (
    <div
      data-terminal-find=""
      role="search"
      // A click on a button keeps the focus in the field, so Enter and Esc still work after it.
      onMouseDown={(e) => { if (e.target !== inputRef.current) e.preventDefault() }}
      style={{
        position: 'absolute', top: 8, right: 14, zIndex: 3,
        display: 'flex', alignItems: 'center', gap: 2,
        padding: '3px 4px 3px 10px',
        background: 'var(--bg-surface)',
        border: '1px solid var(--border)',
        borderRadius: 8,
        boxShadow: 'var(--shadow-panel)',
        fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--fg)',
      }}
    >
      <input
        ref={inputRef}
        value={query}
        placeholder="Find in this lane"
        aria-label="Find in this lane"
        spellCheck={false}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          const a = findFieldKey(e)
          if (!a) return
          e.preventDefault()
          e.stopPropagation()
          if (a === 'close') onClose()
          else if (a === 'select') e.currentTarget.select()
          else onStep(a)
        }}
        style={{
          width: 180, background: 'transparent', border: 'none', outline: 'none',
          color: 'var(--fg)', fontFamily: 'inherit', fontSize: 12, padding: '2px 0',
        }}
      />
      <span
        aria-live="polite"
        style={{ minWidth: 64, textAlign: 'right', paddingRight: 4, color: none ? 'var(--red)' : 'var(--fg-muted)', fontVariantNumeric: 'tabular-nums' }}
      >
        {count}
      </span>
      <button
        type="button"
        title="Match case"
        aria-label="Match case"
        aria-pressed={caseSensitive}
        onClick={() => onCase(!caseSensitive)}
        style={{ ...button, color: caseSensitive ? 'var(--accent)' : 'var(--fg-muted)', fontWeight: 600 }}
      >
        Aa
      </button>
      <button type="button" title="Previous match (⇧↩ or ⇧⌘G)" aria-label="Previous match" disabled={!query} onClick={() => onStep('prev')} style={{ ...button, color: 'var(--fg-muted)' }}>↑</button>
      <button type="button" title="Next match (↩ or ⌘G)" aria-label="Next match" disabled={!query} onClick={() => onStep('next')} style={{ ...button, color: 'var(--fg-muted)' }}>↓</button>
      <button type="button" title="Close (Esc)" aria-label="Close find" onClick={onClose} style={{ ...button, color: 'var(--fg-muted)' }}>×</button>
    </div>
  )
}
