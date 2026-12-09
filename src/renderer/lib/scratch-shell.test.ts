// The scratch terminal belongs to the session (2026-12-09). It lost its shell and scrollback on
// every session switch, every view change and every cwd change, because the sheet spawned the pty
// on mount and killed it on unmount. Main now keeps one shell per lane key; the sheet attaches.
import { describe, it, expect } from 'vitest'
import { scratchShellOwner, shellOwnersToKeep, withShellOpen, prunedShellState } from './scratch-shell'

describe('whose shell', () => {
  it('the active lane\'s key, else the session id, else none', () => {
    expect(scratchShellOwner({ key: 'k1' }, 'local-t3')).toBe('k1')
    expect(scratchShellOwner(undefined, 'sess-1')).toBe('sess-1')
    expect(scratchShellOwner(undefined, null)).toBeNull()
  })
})

describe('which shells stay', () => {
  it('every tab, every lane being restored and every lane owed from the last run', () => {
    expect(shellOwnersToKeep([{ key: 'a' }, { key: 'b' }], ['c', 'a']).sort()).toEqual(['a', 'b', 'c'])
    expect(shellOwnersToKeep([])).toEqual([])
  })
})

describe('shown or hidden, per session', () => {
  it('opening one session\'s shell leaves another\'s as it was', () => {
    let s = withShellOpen({}, 'a', true)
    s = withShellOpen(s, 'b', true)
    s = withShellOpen(s, 'a', false)
    expect(s).toEqual({ a: false, b: true })
    expect(withShellOpen(s, null, true)).toBe(s)
    expect(withShellOpen(s, 'b', true)).toBe(s)
  })
  it('a closed lane\'s state goes with its shell', () => {
    const s = { a: true, b: false }
    expect(prunedShellState(s, ['b'])).toEqual({ b: false })
    expect(prunedShellState(s, ['a', 'b'])).toBe(s)
  })
})

describe('wiring', () => {
  const src = import.meta.glob(['../components/terminal/ShellSheet.tsx', '../views/DashboardView.tsx', './idle-suspend.ts'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
  const sheet = src['../components/terminal/ShellSheet.tsx']
  const view = src['../views/DashboardView.tsx']
  const code = (t: string) => t.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')

  it('the sheet attaches to the owner\'s shell and never kills it', () => {
    expect(code(sheet)).toMatch(/window\.operator\.shellAttach\(owner, cwd\)/)
    expect(code(sheet)).not.toMatch(/terminalKill|shellSpawn/)
    // Re-attached on the owner (a remount) or after an exit, not on a cwd change.
    expect(sheet).toMatch(/\}, \[owner, attachSeq\]\)/)
  })

  it('a shell that exited is replaced at the next open, not while shown', () => {
    expect(sheet).toMatch(/if \(id === shellId\) setExited\(true\)/)
    expect(sheet).toMatch(/if \(open && exited\) setAttachSeq\(\(n\) => n \+ 1\)/)
  })

  it('a session switch no longer tears the shell down', () => {
    expect(view).not.toMatch(/setShellStarted/)
    expect(view).not.toMatch(/setShellOpen\(false\)\s+setShellStarted\(false\)\s+\}, \[activeSessionId\]\)/)
    expect(view).toMatch(/const shellOwner = scratchShellOwner\(terminals\.find\(\(t\) => t\.id === activeTerminalId\), activeSessionId\)/)
    expect(view).toMatch(/<ShellSheet\s+key=\{shellOwner\}\s+owner=\{shellOwner\}/)
  })

  it('closed lanes and projects end their shells, once the launch restore has settled', () => {
    expect(view).toMatch(/if \(!suspendedRestored\) return\s+const keep = shellOwnersToKeep\(terminals, \[\.\.\.restoringKeysRef\.current, \.\.\.pendingLanes\.lastRun, \.\.\.pendingLanes\.older\]\)\s+void window\.operator\.shellReleaseExcept\?\.\(keep\)/)
  })

  it('shells stay out of the reattach and the spawn stamps (ids `sh<n>`)', () => {
    expect(view).toMatch(/\.filter\(\(t\) => !t\.id\.startsWith\('sh'\)\)/)
    expect(src['./idle-suspend.ts']).toMatch(/t\.id\.startsWith\('sh'\)/)
  })
})
