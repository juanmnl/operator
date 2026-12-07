# Scale-back batch 2: Board merged into Team, then deleted (2026-12-07)

Code lane. Branch `operator/c0ce80`, base `main` @ `725d6eb`. Not merged, not pushed, not run in
the real app. Source brief: `dev/results/scale-back-inventory-2026-12-07.md` section 2 and
"Suggested order" steps 5 and 6.

## Commits

| Commit | What | Lines |
|---|---|---|
| `c313b28` | A: the Board's unique actions get a home on Team; projects open on Team | +423 / −155 (15 files + 3 new tests) |
| `6109db3` | B: the Board, diffStat capture and the project check command are deleted | +202 / −3,772 (47 files) |
| both | `git diff --shortstat 725d6eb HEAD` | 57 files, +961 / −3,924 |

## Commit A — what moved where

- **Comms log** (`CommsLog.tsx`): Retry and dismiss on an `undelivered` dispatch; a "route to…"
  lane picker and dismiss on an `unassigned` one; approve/reject on `pending-approval` unchanged.
  Agent-to-agent reply records (`replyId`) get no action, because `retryDispatch` and
  `assignDispatch` would re-deliver them as dispatches. The log now sits **above** the roster,
  opens by itself when any of the three is waiting (and re-opens if one arrives), lists those
  rows first, and its header names each kind ("1 needs approval · 2 not started · 1 no lane").
  Open, its rows scroll in a 360 px box.
- **One predicate** for "waits on a human": `needsHuman` / `waitingCounts` in
  `lib/dispatch-outcome.ts`, used by the log and the rail.
- **Roster** (`RosterPanel.tsx`): the `N queued` chip on a live card, an expanded card and an
  idle row is a button. It opens that lane's queued tasks, oldest first. Click a task to read it in
  full; delete is two presses (`delete` → `delete?`). One lane open at a time.
- **Rail** (`ProjectRail.tsx`): one 5 px dot in `--color-warning` on a project row with a held,
  undelivered or unassigned dispatch. In flow at 264 px, pinned to the row corner at 70 px so the
  centred name does not move. The count is in the row title and the hover card ("2 dispatches
  waiting on you · Team"). Hidden while the project is closing.
- **Landing**: `landingFor` returns `{ kind: 'team' }`; `handleOpenProject` and
  `handleOpenProjectHome` set the Team tab; the default tab is Team. `coerceProjectTab` in
  `lib/workspace.ts` restores anything but `team`/`memory` (a stored `board` or `moodboard`) as Team.
- **Agent-facing text**: "queued on the board for X" → "queued for X on the Team tab"; "on the
  board's Waiting column" → "in the Comms log on the project's Team tab". The Home row title says
  Team.

## Commit B — what was deleted

- `TaskBoard.tsx`, `TaskDiffCard.tsx`, `lib/task-headline.ts`, `lib/task-diff.ts`, their tests
  (`task-board.test.ts`, `task-headline.test.ts`, `task-diff.test.ts`), the `.tb-*` CSS block.
- Dev: `drive-task-board.mjs`, `board-preview.tsx/.html`, `drive-send-stays.mjs`,
  `drive-open-lane.mjs`.
- The Board tab and the `'board'` value of the project-tab types.
- Preview "→ Tasks" in the inspect card, the annotation card and the CSS edit panel.
- diffStat: `attachTaskDiffStats`, the capture in `setTaskStatus('done')` and in
  `completeTerminalTasks`, `TaskDiffStat` and `ProjectTask.diffStat`, and `branchDiff` (main, IPC,
  API table, env types, Tauri bridge, mocks, one test), which only diffStat and TaskDiffCard used.
- Check command: the Team settings input, `runTaskChecks`/`stampTaskCheck`, `runCheck` (main, IPC,
  API table, env types, Tauri bridge, mocks, five tests), `Project.checkCommand`, `ProjectTask.check`.
- Board-only code: `sendProjectTask`, `openLaneTerminal`, `reportsForTask` (and its tests).

Kept as the brief says: `lib/task-lifecycle.ts`, `session-task.ts`, `Project.tasks`, dispatch
creating tasks, abandoned-on-failed-send, lane auto-close refusing while a task runs, the rail
hover-card fallback, Team's running/queued display and `Launch N →`, `task_status`. "Done" is
unchanged. Stored tasks are not pruned; stored `diffStat`, `check` and `checkCommand` fields stay
in `projects.json` and are now ignored.

## Left in place, and why

- **`lib/task-staleness.ts`** was on the delete list. The palette's "Start N queued tasks"
  (`startProjectTasks`) still gates stale tasks with `splitStale`/`describeSkipped`; deleting it
  would remove that gate. Kept whole.
- **`worktreeDiff`** (`worktree.ts:354`): the inventory listed it as diffStat-only, but the footer
  Review panel (`DiffPanel`) calls it. Only `branchDiff` was diffStat-only.
- **`DiffBody.tsx`**: `DiffPanel` uses it.
- **Rust `run_check`/`branch_diff`** in `src-tauri`: Tauri-era code, step 7 removes it.
- **`fmtDuration`** (`lib/format.ts`) and **`isClosed`** (`lib/task-lifecycle.ts`) now have only
  test callers. Left; the second is in a file the brief says to keep.
- **Comments** in the dispatch code that describe "the board" historically, or mean the roster
  ("the roster board"), are left. Comments naming deleted symbols or false facts were fixed.

## Added beyond the list, and why

- **"Queued for no lane" on Team.** Queued tasks with no `roleId`, or one not in the roster, had
  the Board's backlog as their only surface. `startProjectTasks` still moves tasks of a lane with
  no template to unassigned. Without a surface they would be invisible. One row with the same chip
  and list (read, delete). The toast now names that row.
- **Hop-limit note** (`agent-delivery.ts`): it told the user to "press Send → on a board task" to
  release a lane; that control is gone, so it says to type into the lane's terminal.
- **`dispatch` tool description** (`mcp-serve.ts`): "creates the task and its board entry" →
  "records the task".

## Tests

New: `comms-log-actions.test.ts` (9), `roster-queued.test.ts` (12), `project-rail-stopped.test.ts`
(4); `needsHuman`/`waitingCounts` in `dispatch-outcome.test.ts` (3); landing coercion in
`workspace.test.ts` (2 new; the moodboard case now expects Team); `project-landing.test.ts` now expects
`team`.

Results, each commit (`electron && npm run typecheck`, root `npx tsc --noEmit -p .`, root
`npx vitest run`, `electron && npx vitest run`):

| | electron typecheck | root tsc | renderer vitest | electron vitest |
|---|---|---|---|---|
| A `c313b28` | exit 0 | clean | 142 files, 2250 passed | 64 files, 1059 passed |
| B `6109db3` | exit 0 | clean | 139 files, 2222 passed | 64 files, 1053 passed |

The electron drop of 6 is the removed `branchDiff` (1) and `runCheck` (5) tests. The renderer
count at B is 2250 − deleted Board/headline/diff/reportsForTask tests − 2 leak-wiring cases for the
deleted callbacks + 3 new no-lane cases.

One flaky run at A: `electron/src/main/last-run.test.ts` "the pty list carries each lane's start
time (review N6)" failed once in three runs and passed on the other two. Commit A touched no main
process code; the test compares `Date.now()` with a stamped start time.

## Dev drivers

Updated, **not run** (Playwright 1.61.1 wants WebKit build 2311; 2287 is installed, see the hub
note): `drive-project-landing.mjs`, `drive-navigation.mjs`, `drive-restore-workspace.mjs` expect
Team; `drive-dispatch-hygiene.mjs` drives the Comms log's route and dismiss instead of the Waiting
cards, and its stale-task steps (Board `Send →`) are gone. `node --check` passes on all four.

## Needs the GUI (the user's look)

1. Team with a held, an undelivered and an unassigned dispatch: the log open above the roster, the
   header wording, the row tint, Retry / route-to / dismiss in a dense row, the 360 px scroll box.
2. Team with nothing waiting: the collapsed one-line log above the roster header.
3. The queued list inside a live card (grid width) and under an idle row; the chip as a button.
4. The rail dot at 264 px (next to `+` and the ⋯ that appears on hover) and at 70 px (corner of
   the row; check it does not sit on a long name's ink).
5. The Team settings row without the check input: dev server at the left, the agent↔agent switch
   at the right.
6. Opening a project lands on Team; the Home row and the back chevron reach Team. The Home row's
   glyph is still a framed column board (Design may want a new one).
7. Preview inspect card, annotation card and CSS edit panel with only `→ Console`.
8. A real `undelivered` Retry and an `unassigned` route through the Comms log, end to end.
