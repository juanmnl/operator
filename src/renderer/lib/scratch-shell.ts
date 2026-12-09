// The scratch terminal (ShellSheet) belongs to a session, not to the sheet that shows it.
//
// Main keeps one shell per owner (Terminals.attachShell) with its output. The sheet unmounts when
// another session or view is shown (one mounted sheet at a time: two rendering together overprinted
// each other), and remounting it reattaches to the same terminal, whose history main replays. The
// shell ends when its lane or project is closed (`shellOwnersToKeep` → `shellReleaseExcept`), when
// the app quits, or when it exits by itself; the next open then starts a new one.
//
// These are the decisions, kept apart from React so they can be tested.

/** Whose scratch shell the screen shows: the active lane's key, which stays the same across a
 *  restart, a suspend and a wake (its terminal id does not). The session id when no lane tab is
 *  active. Null when there is neither. */
export function scratchShellOwner(tab: { key: string } | undefined, sessionId: string | null): string | null {
  return tab?.key ?? sessionId ?? null
}

/** The owners whose scratch shells stay: every open lane tab (live, suspended or ended but not
 *  closed), every lane still being restored, and every lane the previous run left to resume. A
 *  shell whose owner is not here belongs to a lane or project that was closed. */
export function shellOwnersToKeep(
  tabs: ReadonlyArray<{ key: string }>,
  pending: Iterable<string> = [],
): string[] {
  return [...new Set([...tabs.map((t) => t.key), ...pending])]
}

/** Shown or hidden, per owner. Absent means never opened in this renderer: no sheet is mounted. */
export type ShellOpenState = Readonly<Record<string, boolean>>

export function withShellOpen(state: ShellOpenState, owner: string | null, open: boolean): ShellOpenState {
  if (!owner || state[owner] === open) return state
  return { ...state, [owner]: open }
}

/** Only the owners still kept: a closed lane's open state goes with its shell. */
export function prunedShellState(state: ShellOpenState, keep: readonly string[]): ShellOpenState {
  const k = new Set(keep)
  const gone = Object.keys(state).filter((o) => !k.has(o))
  if (!gone.length) return state
  const next: Record<string, boolean> = { ...state }
  for (const o of gone) delete next[o]
  return next
}
