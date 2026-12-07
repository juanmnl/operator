# Scale-back batch 2: Review fixes, 2026-12-07

Branch **`operator/db0840`**, started from `operator/c0ce80` (94fa2ec). Not merged, not pushed.
Findings: `dev/results/scale-back-batch-2-review-2026-12-07.md` (main checkout).

| Commit | Finding |
|---|---|
| `7da745c` | M1: `send` per queued task on Team |
| `b3a7229` | M2: lane picker on "Queued for no lane" |
| `d2b8db9` | L3: the 70 px rail dot moved off the hovered ⋯ |
| `a380d83` | L5: comments that described the deleted Board |

Not done, as briefed: M3 (pruning closed tasks deletes stored data; waits on the user), and L1,
L2, L4 (no code).

## M1: send a queued task from Team

Each row in a lane's queued list (live card, idle card, idle row) now has `send`. It goes through
`sendProjectTask(projectId, taskId)` in `DashboardView`, which is the Board's per-task path
restored:

- **Live lane:** stale gate, then `dispatchToRole` (resets the lane's hop chain and pastes the task
  through the submit queue), then `markTasksRunning` on that lane. Toast "Sent to X".
- **Idle lane:** stale gate, chain reset, `handleLaunchRole` with no prompt, which picks up the
  lane's whole queue (this task included) and marks it running. This is the Board's behaviour and
  the same as the lane's `Launch N →`.
- **Stale (7+ days):** held with a "Send anyway" toast that re-enters the same function with
  `force`. Nothing is marked running before the gate.

The check order is a pure function, `planTaskSend` in `src/renderer/lib/task-send.ts`. It reads the
task from the current project (`projectsRef`), so a second press on a task already sent does
nothing.

**One branch the Board did not have: a lane suspended while idle.** Its tab stays in the terminal
list (with `idleSuspendedAt`), so the Board's find-the-tab test, which `startProjectTasks` still
uses, calls it live and pastes into a CLI that is not running. A plain launch would wake it
without the task, because a wake does not fold in the queue. `send` now wakes it with the task as
its opening prompt, marks the task running only once the lane is back, and shows an error toast
and leaves the task queued if the wake fails. A second press is ignored while the wake is in
flight, because it would join the same wake and deliver the task twice.

The rows under "Queued for no lane" get no `send`; they have no lane to send to (see M2).

Tests: `lib/task-send.test.ts` (8: deliver, launch, wake, held on live and idle, forced, not
queued / gone, no lane, absent status), `roster-queued.test.ts` (+3: one press sends only that
task, on an idle and on a live lane; no `send` without a handler; plus a check in an existing test
that the no-lane list has none).

## M2: give a no-lane task a lane

Each row under "Queued for no lane" has an `assign to…` select listing the roster (the same
control as the Comms log's `route to…`). Picking a lane calls `assignProjectTask(projectId,
taskId, roleId)`; the task leaves the row and joins that lane's queue, where `send` or Launch sends
it. The select's tooltip names the lane the task still points at when that lane is gone.

The delete-lane confirmation now reads "…and N queued tasks will need reassigning under 'Queued
for no lane'", which is now possible. Two comments were wrong and are fixed in this commit:
`RosterPanel`'s `removeRole` said deleting a lane unassigns its tasks (it does not), and
`removeRoleFrom` in `lib/roster.ts` pointed at the Board's assignee picker.

Tests (`roster-queued.test.ts`, +3): the picker lists the roster and assigns on pick, a lane's own
list has no picker, and an assigned task leaves the no-lane row and is counted on its lane.

## L3: what is in the 70 px corner, and where the dot went

**What I found.** At 70 px there is no `+`: it renders only when `onAdd && !collapsed`
(`ProjectRail.tsx`, batch 1's fix). At rest nothing else is in the top-right corner. On hover or
focus the ⋯ appears there: `position: absolute; right: 2`, a 14 × 14 box centred on the 24 px row,
so it covers x 54-68 and y 5-19 of the 70 px row. The dot at `top: 3; right: 3` (5 px) covered x
62-67, y 3-8, which is the top 3 px of the ⋯ box. It painted over the ⋯'s background but not over
its glyph (the dots of ⋯ sit near y 12). So Review's finding was right about the overlap, but the
control is the ⋯, not the `+`.

**Where it is now.** `top: 2; left: 3` (x 3-8, y 2-7). Nothing is anchored in the left corner:
the only other absolutely positioned elements in a header row are the ⋯ (right) and the drag drop
line, which exists only while dragging and runs along the row's top or bottom edge. The name is
9 px JetBrains Mono capitals on a 24 px line (the font is bundled in `src/renderer/fonts`); from
its metrics (ascent 1.02, descent 0.30, cap height 0.73) the capitals run from about y 8.7 to 15.2,
so the dot ends about 1.7 px above them even when a long name runs edge to edge. The dot is still
out of flow, so the centred name does not move.

These numbers are computed from the styles and the font metrics, not measured on screen. Design
should look at it at 70 px with a long name, at rest and on hover.

Test (`project-rail-stopped.test.ts`, +1): at 70 the dot is anchored left, not right, and ends at
or above y 7.

## L5: comments

Fixed every location in the review's list: `dispatch-outcome.ts` (2), `lane-lifecycle.ts`,
`idle-suspend.ts`, `shared/types.ts` (2), `dispatch-bus.ts` (7), `DashboardView.tsx` (4), and
`refocus.ts`. Also fixed in the same commit, because they make the same claim:

- `refocus.ts` step (c) and the `DashboardView` activation comment: the "view's primary input" was
  the empty Board's task composer. No element carries `data-primary-input` now, so that step finds
  nothing today; the comments say so. The code is unchanged.
- `refocus.ts` and `use-refocus-on-activate.ts`: "not the board" is now "not Team".
- `dispatch-bus.ts:124` said the sentinel's unassigned path files a backlog task. It has not since
  `unassigned` stopped minting a task; it now says the dispatch is logged for routing.

Comments that describe the Board as history (for example "the board would show work in progress
that was never delivered") were left as they are. The rail's Home glyph (a framed column board)
is still Design's.

## Checks

Run at each of the four commits; all green. At HEAD (`a380d83`):

```
electron: npm run typecheck   (tsc main + renderer)   no errors
root:     npx tsc --noEmit -p tsconfig.json          no errors
root:     npx vitest run      Test Files 140 passed   Tests 2237 passed
electron: npx vitest run      Test Files 64 passed    Tests 1053 passed
```

Per commit, root vitest: 2233 (M1), 2236 (M2), 2237 (L3), 2237 (L5). The base was 139 files /
2222 tests.

## Left out, and what to watch

- `startProjectTasks` (the ⌘K "Start N queued tasks") still uses the find-the-tab test, so on a
  suspended lane it pastes into a stopped CLI. This is the same pre-existing gap `send` now avoids.
  It is a small fix using the same `wake` branch. Who: Code, if the coordinator wants it.
- The idle-lane `send` launches the lane, which picks up its whole queue. Only the pressed task
  passes the stale gate; older tasks queued for the same lane go with it. This matches the Board
  and the lane's own Launch.

## Needs the GUI

- `send` on a live lane's queued task: the task is pasted into the lane, the chip count drops, and
  the lane's "working on" line shows it.
- `send` on an idle lane: the lane launches with its queue and the toast says so.
- `send` on a suspended lane: the lane resumes with the task as its first message.
- A stale task: "Held — N days old" with a working "Send anyway".
- The `assign to…` select on "Queued for no lane" (delete a lane that has a queued task to get
  one), and the row width with `send`, the time and `delete` at grid width.
- The 70 px dot in the top-left corner, with a long name, at rest and with the ⋯ showing.
