# Scratch shell kept per session (2026-12-09)

Code lane. Branch `operator/a96e00`, fast-forwarded to main @ 7fd2f83, then commit 2683877. Not
merged, not pushed. Not tried in the running app.

## Result

The scratch terminal now belongs to the session, not to the sheet that shows it.

- Each session's shell keeps running, with its output, across hiding the sheet, switching session,
  switching view and a change of the session's cwd.
- It ends in three cases:
  - its lane or project is closed;
  - the app quits;
  - it exits by itself (`exit`, Ctrl+D). The next open then starts a new one.

## Causes, and what changed

The three causes in the brief were confirmed in the source:

1. `ShellSheet` spawned the pty in a mount effect keyed on `cwd` and killed it in that effect's
   cleanup.
2. DashboardView set `shellStarted` to false on every `activeSessionId` change.
3. DashboardView rendered the sheet only when `contentMode === 'localTerminal'`.

So a session switch, a view change or a cwd change unmounted the sheet, which killed the pty.

**Main** (`electron/src/main/terminals.ts`):
- `attachShell(owner, cwd)` returns the owner's live shell, or starts one in `cwd` and returns
  `{ id, cwd, fresh }`. A shell that exited by itself is replaced, and its old entry is killed so
  its retained output goes too.
- `releaseShell(owner)` and `releaseShellsExcept(owners)` end shells.
- `kill()` drops a shell from the owner map.
- The IPC methods are `shellAttach`, `shellRelease` and `shellReleaseExcept`, added to
  `operator-api.ts`, `env.d.ts`, `ipc.ts` and `dev/mock-bridge.ts`. `shellSpawn` stays for the
  bench.

**Renderer:**
- **The owner** is the active lane's key (`lib/scratch-shell` `scratchShellOwner`). The key stays
  the same across a restart, a suspend and a wake; the terminal id does not.
- **The sheet** (`ShellSheet`) attaches on mount and never kills. A `cwd` change no longer replaces
  the shell; the header shows where the shell was started. The sheet is keyed by owner, so a session
  switch remounts it on that session's shell.
- **Reattach:** remounting reattaches to the same terminal id, and `TerminalSurface`'s
  `replayHistory` replays main's retained history (256 KB per pty), so earlier output is shown.
- **One sheet at a time:** it still unmounts when another session or view is shown. The overprint
  reason for having only one mounted sheet stands.
- **Shown or hidden is per session:** `shellOpenBy` is a record keyed by owner. A session whose
  shell was opened once has its sheet mounted, shown or hidden as you left it.
- **Releasing:** a reconcile in DashboardView calls `shellReleaseExcept`.
  - It keeps every tab (live, suspended, or ended but not closed), every lane still being restored,
    and every lane owed from the last run.
  - It runs only after `suspendedRestored`, so a renderer reload cannot end shells before the tab
    list is back.
  - A closed lane, and every lane of a closed or removed project, leaves the tab list, so its shell
    is ended in main and its open state dropped.
- **After it exits:** if the shell exits by itself, its last screen stays and the header says
  "exited, a new shell starts at the next open". Opening the sheet again starts a new shell.

**A bug this exposed, fixed:**
- The renderer leaves `sh` ids out of the reload reattach (`DashboardView`) and the spawn stamps
  (`lib/idle-suspend` `spawnStampsFromList`).
- The Electron backend gave shells `t<n>` ids from the lane counter, so those filters never matched.
- With shells now surviving more often, a shell alive at a renderer reload would have come back as
  an unlabelled lane tab.
- Shells are now `sh<n>`.

## The plain case (open, run, hide, reopen, no switch)

The sheet was never unmounted by hiding: ×, Esc and the footer button only set `open` to false. So
the shell and its screen were already kept in this case. Checked by reading the code:

- **Hiding:** `active` becomes false. As for every hidden lane pane, `applyPaneActivation` lowers the
  scrollback to 2,000 lines and output is held in the hidden-output buffer. Showing flushes the
  buffer, fits and scrolls to the bottom. The screen is kept; scrollback past 2,000 lines is trimmed
  while hidden. This is the same trade lanes make, and it is unchanged.
- **Window resize while hidden:** a hidden pane does not fit (`shouldFitOnResize`). On show, the
  activation fits once after the held output is written, and the sheet's 60 ms resize nudge follows.
- **Find:** the find bar closes when the pane is hidden. Esc in the bar closes only the bar, not the
  sheet (from the find work).

I found no defect in this path, so nothing was changed there.

## Exclusions checked

- **Lane lists, needs-you and idle suspension:** these read the renderer's tab list. Shells are never
  tabs, and with `sh` ids they stay out of the reload reattach and the spawn stamps.
- **last-run:** `liveLanes()` lists only ptys with a lane key. The existing test "a scratch shell is
  not a lane" still passes, and the new test checks it again.
- **Write gate:** shells are not registered with the transcript tailer, so the gate has no lane for
  them. Only the person's own keys reach a shell.
- **Reap:**
  - the abandoned-process sweep reads processes tagged with a lane's terminal id, and a shell's
    environment carries no tag;
  - `cwds()` still lists a live shell's cwd, which protects a worktree a shell is in from removal.
    That is intended.
- **Leaks:**
  - closing a lane or project ends its shell through the reconcile;
  - quitting ends every pty (`killAll`);
  - an exited shell's entry is removed when it is replaced, or when its owner is released.

## Tests

- **`electron/src/main/scratch-shell.test.ts`** (6 tests, the real TerminalManager with node-pty
  faked):
  - attach reuses one shell per owner, and its output;
  - owners are separate;
  - an exited shell is replaced and its old entry dropped;
  - release, and releasing all but a list, kill and remove;
  - a kill by id leaves the owner map;
  - `killAll` ends them all;
  - shell ids are `sh<n>` and stay out of `spawnStampsFromList` and `liveLanes`.
- **`src/renderer/lib/scratch-shell.test.ts`** (9 tests):
  - the owner;
  - the owners kept;
  - open state per session, and pruning it;
  - from the source:
    - the sheet attaches and never kills;
    - it re-attaches on the owner, not on cwd;
    - it is replaced on the open after an exit;
    - the session-switch teardown is gone;
    - the reconcile is gated on `suspendedRestored`;
    - the `sh` filters are present.

## Checks

```
electron typecheck: exit 0
root tsc: exit 0
renderer vitest: exit 0   Test Files 154 passed (154)   Tests 2521 passed (2521)
electron vitest: exit 0   Test Files 71 passed (71)     Tests 1180 passed (1180)
build:main: exit 0
```

## Needs the GUI

1. **Plain case:** open the scratch terminal, run a few commands, hide it with ×, reopen; then with
   Esc; then with the footer Terminal button. The screen and scrollback should be as left.
2. **Resize while hidden:** hide the sheet, resize the window, reopen. The prompt is redrawn at the
   new width and earlier output is still there.
3. **Find:** ⌘F in the shell, then hide and reopen. The bar is closed and the shell is intact.
4. **Session switch:** open a shell in lane A and run something. Switch to lane B: its sheet is
   closed, or as you left it. Back to A: A's shell and output are back, shown or hidden as left.
5. **View switch:** open Preview or Design with the shell open, then come back to the console. The
   same shell, with its output.
6. **Lane close:** with a shell open in lane A, close lane A, then check that the shell process is
   gone (`ps`, or the Dev servers list).
7. **Project close and remove:** the same check for every lane's shell.
8. **Exit:** type `exit` in the shell. The header says it exited. Hide and reopen: a new shell.
9. **Renderer reload (⌘R):** the shell survives, does not appear as a lane on the rail, and reopening
   the sheet shows it again.
10. **Restart or suspend-and-wake of lane A:** A keeps its shell.

## Left as is

- While a shell is hidden its scrollback is trimmed to 2,000 lines, as for lanes. After a remount it
  shows what main retained (256 KB).
- A shell keyed by a session id rather than a lane key (no lane tab active) is ended by the next
  reconcile. The sheet is shown only with a local terminal active, so this should not happen.
