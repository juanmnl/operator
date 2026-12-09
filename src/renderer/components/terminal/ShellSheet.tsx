import { useEffect, useState } from 'react'
import type { ITheme } from '@xterm/xterm'
import { TerminalSurface } from './TerminalSurface'

// A scratch terminal as a BOTTOM SHEET. Rendered inside the main content card (so
// it spans the main view's width and stays clear of the Canvas panel), it slides up
// from the bottom, above the main actions footer. A plain interactive shell in the
// session's path, for shell work outside the Claude session. `bottom` clears the footer beneath it.
//
// THE SHELL IS THE SESSION'S, NOT THIS SHEET'S (lib/scratch-shell). Main keeps one per `owner` and
// its output; this sheet attaches to it on mount and never kills it, so hiding the sheet, showing
// another session or view (which unmounts it) and coming back all find the same shell with its
// screen and scrollback, replayed from main's history. A shell that exited by itself is replaced
// at the next open.
export function ShellSheet({ owner, cwd, theme, open, bottom = 0, suspendFit, onClose }: {
  /** Whose shell this is: the lane's key (lib/scratch-shell `scratchShellOwner`). */
  owner: string
  /** Where a new shell starts. An existing shell stays where it is. */
  cwd: string
  theme: ITheme
  open: boolean
  bottom?: number
  /** Held during a panel drag or a rail/panel move, like the lane panes: the sheet spans the
   *  card, so without it the shell refit (and resized its pty) on every frame of ⌘B. */
  suspendFit?: boolean
  onClose: () => void
}) {
  const [shell, setShell] = useState<{ id: string; cwd: string } | null>(null)
  const [exited, setExited] = useState(false)
  // Bumped to ask main again: on mount, and on an open after the shell exited.
  const [attachSeq, setAttachSeq] = useState(0)

  useEffect(() => {
    let cancelled = false
    window.operator.shellAttach(owner, cwd)
      .then((s) => {
        if (cancelled) return
        setShell({ id: s.id, cwd: s.cwd })
        setExited(false)
      })
      .catch(() => { /* attach failed; the sheet shows the starting state */ })
    // No kill: the shell outlives this sheet. Only the answer of a superseded attach is dropped.
    return () => { cancelled = true }
    // `cwd` is read for a NEW shell only; a change of it does not replace the one running.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, attachSeq])

  // The shell exited by itself (`exit`, Ctrl+D). Its last screen stays until the sheet is hidden;
  // the next open starts a new one.
  const shellId = shell?.id
  useEffect(() => {
    if (!shellId) return
    return window.operator.onTerminalExit((id) => { if (id === shellId) setExited(true) })
  }, [shellId])
  useEffect(() => {
    if (open && exited) setAttachSeq((n) => n + 1)
    // Only on the open itself, not when it exits while shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // On open: nudge a resize so the fit addon recomputes for the now-shown box, and
  // wire Esc-to-close.
  useEffect(() => {
    if (!open) return
    const t = setTimeout(() => window.dispatchEvent(new Event('resize')), 60)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => { clearTimeout(t); window.removeEventListener('keydown', onKey) }
  }, [open, onClose])

  return (
    <div
      style={{
        position: 'absolute', left: 0, right: 0, bottom,
        height: 'min(58%, calc(100% - 84px))', minHeight: 200,
        display: 'flex', flexDirection: 'column',
        background: 'var(--bg-terminal)',
        borderTop: '1px solid var(--border)',
        transform: open ? 'translateY(0)' : 'translateY(calc(100% + 24px))',
        transition: 'transform 0.24s cubic-bezier(.32,.72,0,1)',
        pointerEvents: open ? 'auto' : 'none',
        overflow: 'hidden', zIndex: 30,
      }}
    >
      <div style={{
        position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        gap: 12, height: 34, padding: '0 8px 0 14px', flexShrink: 0,
        borderBottom: '1px solid var(--border)',
      }}>
        {/* Grab affordance */}
        <span style={{
          position: 'absolute', top: 5, left: '50%', transform: 'translateX(-50%)',
          width: 30, height: 3, borderRadius: 2, background: 'var(--overlay-medium)',
        }} />
        <span style={{
          fontSize: 11, color: 'var(--fg-muted)',
          fontFamily: "'SF Mono', 'Fira Code', Menlo, monospace",
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>
          {shell?.cwd ?? cwd}{exited ? ' · exited, a new shell starts at the next open' : ''}
        </span>
        <button
          onClick={onClose}
          title="Hide terminal (the shell keeps running) · Esc"
          style={{
            flexShrink: 0, border: 'none', background: 'transparent',
            color: 'var(--fg-muted)', cursor: 'pointer', outline: 'none',
            fontSize: 16, lineHeight: 1, padding: '2px 6px', borderRadius: 4,
          }}
        >
          ×
        </button>
      </div>
      <div style={{ flex: 1, position: 'relative', minHeight: 0 }}>
        {shell ? (
          // Tight inset (8px ≈ one cell, which read as a wide leading space). 4px on
          // the sides matches the grid pane; a little top breathing room under the header.
          <div style={{ position: 'absolute', top: 6, left: 4, right: 4, bottom: 4 }}>
            <TerminalSurface key={shell.id} terminalId={shell.id} theme={theme} active={open && !exited} suspendFit={suspendFit} />
          </div>
        ) : (
          <div style={{ padding: 14, fontSize: 12, color: 'var(--fg-muted)' }}>Starting shell…</div>
        )}
      </div>
    </div>
  )
}
