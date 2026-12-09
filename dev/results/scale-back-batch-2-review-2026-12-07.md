# Review: scale-back batch 2 (`operator/c0ce80`), 2026-12-07

Reviewed `git diff main...operator/c0ce80` (base `725d6eb`; commits `c313b28` and `6109db3`,
plus the result file `94fa2ec`; 58 files, +1090/−3924). I compared it with section 2 of
`dev/results/scale-back-inventory-2026-12-07.md` and Code's report on the branch. I also read the
deleted `TaskBoard.tsx` from `main`, action by action. I read the branch in a temporary detached
worktree in the scratchpad and removed it afterwards; the main checkout was not touched.

## Verdict

**Merge after fixes: M1 and M2.** Both are small. M3 can be a follow-up, but it should be
scheduled. Everything else is Low.

## Checks run on the branch

All green, same counts as Code reported for commit B:

```
electron: npm run typecheck   (tsc main + renderer)   no errors
root:     npx tsc --noEmit -p tsconfig.json          no errors
root:     npx vitest run      Test Files 139 passed   Tests 2222 passed
electron: npx vitest run      Test Files 64 passed    Tests 1053 passed
```

**The `last-run.test.ts` N6 flake (item 7).** This branch cannot affect it. The test compares
`Date.now()` taken before `lane()` with `managed.startedAt = new Date().toISOString()`
(`terminals.ts:364`). The branch touches four files in `electron/src/main`: `worktree.ts`,
`worktree.test.ts`, `ipc.ts` and `mcp-serve.ts`. None is on that test's path, and the test passed
in my run. The flake was seen at commit A, which changed no main-process code at all.

## Where each Board action and state went (item 1)

| On the Board (`main:TaskBoard.tsx`) | Now | Status |
|---|---|---|
| Waiting: Approve / Decline a held dispatch | Comms log, unchanged handlers | moved (it was already there) |
| Waiting: Retry an `undelivered` dispatch | Comms log `retry` → `retryDispatch` | moved |
| Waiting: Route an `unassigned` dispatch | Comms log `route to…` → `assignDispatch` | moved |
| Waiting: Dismiss (undelivered / unassigned) | Comms log `dismiss` → `rejectDispatch` (`canDismissDispatch` guard) | moved |
| Waiting: `Open lane →` | none | dropped; minor (L4) |
| Waiting: hide a legacy `unassigned` record that already has a backlog task with the same text | none: the log counts and routes it | dropped (L2; no such pairs in the current store) |
| Backlog: list queued tasks, oldest first | `N queued` chip on each lane, plus a "Queued for no lane" row | moved |
| Backlog: delete a queued task | `delete` → `delete?` in the list | moved |
| Backlog: stale-age marker ("12d old") | relative time only ("12 days ago") | changed; acceptable |
| Backlog: **Send →** one task (live lane: paste it; idle lane: launch) | idle lane: `Launch →`. **Live lane: nothing on Team**, only the ⌘K "Start N queued tasks in P" | **lost for live lanes (M1)** |
| Backlog: assign / reassign a task to a lane | none | **lost (M2)** |
| Backlog: add-task composer, and the empty board's "What do you want done?" | none | dropped on purpose: the inventory calls the backlog a second to-do list, and no project has a queued task |
| Backlog: Start all | ⌘K "Start N queued tasks", same `startProjectTasks` and stale gate | moved (the palette was already there) |
| Running: every running task, longest first, with an activity line, child threads and elapsed time | the live card's "working on" line (the first running task for the role) and its phase | reduced, on purpose (it repeated the rail and the lane) |
| Running: **Done ✓** (close a task by hand) | none | dropped. The way out of a stuck `running` task is now closing the lane, or startup reconciliation. The store has 5 running tasks, all from today, so it is not urgent. |
| Running / Done: the diff toggle (`TaskDiffCard`) | none; the footer Review shows a lane's diff | dropped on purpose (diffStat was removed) |
| Done: column, pagination, "unseen" marker | none | dropped on purpose |
| Done: the report on its task (`reportsForTask`) | every report is still in the Comms log | dropped on purpose (9 of 487 reports named a task) |
| Done: Requeue ↩ | none | dropped on purpose |
| Done: delete one, **Clear done** | none | **lost, with a cost (M3)** |
| Blocked (`blockedAt`) | not shown | not on the Board either: it is written by `setTaskBlocked` and nothing reads it (pre-existing) |
| Preview "→ Tasks" | removed | removed per the brief |

## Findings, most severe first

### M1 (Medium). Queued tasks on a live lane cannot be sent from Team

The only per-lane send on Team is `Launch →`, and `launchTargets` skips live lanes
(`RosterPanel.tsx:188-190`). A live card's `N queued` list offers read and delete only
(`QueuedTasks`, `RosterPanel.tsx:467`). The only remaining way to send is the ⌘K entry
"Start N queued tasks in P" (`DashboardView.tsx:6501`). It sends every queued task in the
project, not the one you mean, and nothing on Team points to it.

How it happens: a dispatch takes the `not-retired` path, because the released lane could not be
ended and is still running. The task is queued for that live lane, and the coordinator is told
"Your task is queued for X on the Team tab; do not dispatch it again" (`DashboardView.tsx:2470`,
`:2496`, `:2532`). The user opens Team and sees `1 queued` on X's live card, with no control that
sends it. On `main`, the Board's `Send →` pasted it into the live lane.

There is a second effect. `lane-lifecycle.ts:48` says any queued or running task assigned to a
lane cancels its automatic close, so that lane also stays open until the task is deleted.

Fix: a `send` in the queued list, or a `Start N →` on the live card. Either can reuse
`startProjectTasks` limited to one role, or the per-task path `sendProjectTask` had (stale gate,
`dispatchToRole`, `markTasksRunning`). Who: Code.

### M2 (Medium-low). Tasks queued for no lane can only be deleted, and the delete-lane confirm promises a reassign that no longer exists

"Queued for no lane" (`RosterPanel.tsx:620-628`) lists tasks with no `roleId`, or with one that is
not in the roster, and offers read and delete. Three paths still create such tasks:

- deleting a lane (`removeRole` → `removeRoleFrom`; see the comment at `RosterPanel.tsx:263`);
- `startProjectTasks` when the lane has no template (`DashboardView.tsx:3679`, whose toast now
  points at this row);
- legacy rows.

The Board's `AssigneePicker` was the way to give such a task a lane, and nothing replaces it.
`assignProjectTask` now has one caller, the `startProjectTasks` fallback, which unassigns.

The RoleCard's delete confirmation still says "…and N queued tasks will need reassigning — they
keep naming this lane" (`RosterPanel.tsx:875`). There is no control to do that reassigning.

Fix: a lane `<select>` on the no-lane rows, calling `assignProjectTask`. Otherwise, reword the
confirm and say in the toast that these tasks can only be deleted. Who: Code.

### M3 (Medium-low, follow-up). Closed tasks can no longer be removed by anyone

The Board's per-card ✕ and **Clear done** were the only paths that removed closed tasks. The
branch removes both and prunes nothing. According to the inventory, 634 of 640 tasks are closed
and take 1.2 MB of the 1.9 MB `projects.json`, which is rewritten on every project change. That
file now grows with every dispatch, with no user path to trim it. It is not a merge blocker,
because the brief deferred pruning, but it should be scheduled. The simplest fix is an automatic
prune of closed tasks older than N days at hydrate. Who: Code.

### L1 (Low). The Comms log opens itself on every visit to a project with old held dispatches

`useState(waiting.total > 0)` on mount and `useEffect([waitingTotal])` (`CommsLog.tsx:59-61`)
open the log each time Team mounts. Projects now land on Team, so that is every project entry.
Real store today:

- `fastrack`: 3 `pending-approval` from 2026-09-28
- `umbra`: 1 from 2026-10-06
- `mantel`: 1 from today

Each visit to fastrack opens a log of up to 360 px above the roster until the user dismisses or
declines those rows. This is the intended behaviour, and dismissing ends it. The user should
expect it on first launch. Approving a two-month-old held dispatch would deliver stale work, so
the right action on those rows is decline.

### L2 (Low). The legacy `unassigned` dedupe is gone

`partitionBoard` hid an `unassigned` record whose text matched an existing task, because routing
it would duplicate the work. `needsHuman` and `waitingCounts` do not dedupe, so the log counts
such a record and offers Route on it, and the rail lights for it. The current store has no such
pairs, so this is theoretical.

### L3 (Low, GUI). At 70 px the rail dot sits on the `+`, not beside the name

The 70 px style is `position: absolute; top: 3; right: 3` (`ProjectRail.tsx:806-813`). The `+`
box is the right-most 14 px of the same row, and its 10 px glyph starts about 7 px from the top.
The 5 px dot therefore covers the top of the `+` box and touches the top of its vertical stroke.
Code's report says the dot is pinned to the corner "so the centred name does not move", which is
true, but the corner it is pinned to belongs to the `+`. Design should look at it.

### L4 (Low). A held dispatch outside the rail shows no mark anywhere but Team

The mark exists only on rail rows. A project that is not on the rail, and the gallery cards, show
nothing. This matches what the inventory asked for; I note it only so the gap is known.

### L5 (Nit). Comments still describe the deleted Board

These comments now describe a surface that no longer exists:

- `dispatch-outcome.ts:79`, `:107`
- `lane-lifecycle.ts:347`
- `idle-suspend.ts:251`
- `shared/types.ts:738`, `:743`
- `dispatch-bus.ts:7`, `:14`, `:36`, `:45`, `:124`, `:186`, `:264`
- `DashboardView.tsx:1930`, `:2281-2283`, `:2483`, `:2676`
- `refocus.ts:13`

Also, the rail's Home glyph is still a framed column board, which Code flagged for Design.

## Areas checked and clean

- **Comms log actions and their guards (item 2).** Retry, route and dismiss call the same
  `retryDispatch`, `assignDispatch` and `rejectDispatch` the Board's `WaitingCard` called. Those
  handlers keep their own guards: `outcome !== 'undelivered'`, `outcome !== 'unassigned'`, and
  `canDismissDispatch`. The log draws actions only where `needsHuman(row)` holds, so `replyId`
  rows get none, and `DispatchRow` now carries `replyId` for that check. Approve and reject are
  now limited to `needsHuman` rows, which drops nothing: by the documented invariant, a
  `replyId` record is never `pending-approval`. Tests cover each case, including a never-started
  reply and a delivered dispatch.
- **Counts and the rail dot (item 3).** The log header and the rail dot both call
  `waitingCounts(p.dispatches)`, so they cannot disagree. The dot is derived from `projects`,
  which every outcome change replaces through `setDispatchOutcome`, and `ProjectRail` is not
  memoised, so the dot clears on the next render after approve, decline, dismiss, a successful
  retry or a route. A retry that fails returns to `undelivered`, and the dot stays, which is
  correct.
- **Tab coercion for a stored `'board'` (item 4).**
  - The workspace snapshot is coerced by `coerceProjectTab` in `planRestore`, so
    `launchLanding` and `applyView` get Team.
  - `DEFAULT_PLAN` and `withLastRun` default to Team.
  - The nav-origin back stack lives only in memory; `nav-origin.ts` uses no storage.
  - `landingFor` returns `team`.
  - `handleOpenProject`, `handleOpenProjectHome` and `handleOpenProjectTeam` all set Team.
  - Outside `src/`, `'board'` appears only in `dev/drive-restore-workspace.mjs`, which seeds it
    on purpose, and in comments in `drive-project-landing.mjs`.
- **Removed IPC (item 5).** No reference to `branchDiff`, `branch_diff`, `runCheck`, `run_check`
  or `checkCommand` remains in `src/`, `electron/src/` or `dev/`. They are gone from `ipc.ts`,
  the `operator-api.ts` SPEC, `env.d.ts`, `operator-bridge.ts` and the mocks; the Rust commands in
  `src-tauri` are out of scope. Stored `diffStat`, `check` and `checkCommand` fields are not read
  anywhere. `worktreeDiff` is kept for Review. `.tb-*` CSS is gone, and no component still uses a
  `tb-` class.
- **The task store with the deleted code gone (item 5).**
  - `completeTerminalTasks` still marks tasks done or abandoned with `reconciledAt` and backfills
    the lane.
  - The close path's `finish()` no longer waits on a diff or a check, which only makes it faster.
  - `setTaskStatus` (used by `task_status`) still stamps `doneAt` and calls
    `worktreeAutoRemovalCheck`. `setTaskBlocked` is unchanged.
  - Abandoned-on-failed-send is untouched.
  - `startProjectTasks` keeps the stale gate (`task-staleness.ts` was kept for that reason) and
    the template fallback.
  - The lane-lifecycle open-work rule is unchanged.
- **Agent-facing text (item 6).** Clean:
  - `mcp-serve.ts` `dispatch` description: "records the task".
  - The dispatch feedback strings: "queued for X on the Team tab", "in the Comms log on the
    project's Team tab".
  - The hop-limit note no longer mentions `Send →`.
  - `announcement()` names `read_report`.
  - The roster charters and `orchestrationNote` mention no board, task card or check command.

  The only stale wording an agent can be told is M1's: it is told the task waits on Team, where
  nothing can send it.

## Not verified (needs the GUI)

- The log above the roster with real old held rows (fastrack).
- The queued list inside a live card at grid width.
- The dot at 70 px next to the `+` and the ⋯.
- An end-to-end Retry and Route through the log.
