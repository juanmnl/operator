# Needs-you signals: Review fixes (2026-12-07)

Code lane. Fixes for `dev/results/needs-you-signals-review-2026-12-07.md` (in the main checkout).

**Branch:** `operator/5c5e80`. It starts at `operator/242000` (ba3f187), has main @ 9c35e11 merged
in, and then one commit per finding. Not merged, not pushed.

## Merge with main

`git merge main` into the branch reset to `operator/242000`. `transcript.ts` conflicted in one
place: the snapshot object, where this branch added `question` and main added `usageLimitAt`.
Both were kept. `types.ts`, `DashboardView.tsx`, `idle-suspend.ts` and the rest merged cleanly.
All checks passed on the merge commit 0c142ac (renderer 142 files / 2278 tests, electron 66 files /
1070 tests).

## Commits

| Commit | Finding | What changed |
|---|---|---|
| 0c142ac | merge | main @ 9c35e11 into the branch |
| 9a62de3 | M1 | A report counts when it was filed under any terminal id the lane has had this run, or when it names the task. The check asks the store (`artifactHasReportSince` → `ArtifactStore.hasReportSince`), not the 200-row cache. If the store gives no answer, nothing is sent. "marked done … with task_status" now comes from a stamp fed only by `task_status` events. |
| e388fde | M2 | A task belongs to a lane only if its role is the lane's role and it started at or after the lane's first spawn in this run. If the spawn time is unknown, the lane owes nothing. A task claimed before its lane existed now gets its start time when it gets the lane. |
| 214c2a6 | M3 | `addProjectTask` takes `fromRoleId`, and every task the dispatch delivery writes gets the same value. Approve, retry and assign pass `rec.fromRoleId`. |
| 2b4cdad | L1 | A newer notification for a lane closes the older one. At most 20 are held; the oldest is closed first. |
| 6e61285 | L4 | If a click had to create the window, or came while the renderer was reloading, main holds the open request and sends it on `rendererReady` (dropped after 60 s). The badge goes to 0 when the main window closes. |
| 5ed7ea7 | L5 | Notifications and the click's open request are keyed by the tab key, not the terminal id. |
| cef789f | L6 | The close kills through `killLane`. If the kill rejects, `killLane` calls `forgetGone` and rethrows. |
| f8c38df | L3 | `needsYouNotify` is now an invoke that returns whether main showed the notification. The badge counts only stalls marked shown (`markShown`, `badgeOf`). |
| 06ee17b | L8 | Main's `plainText`: keeps the first line (any line break), removes bidi controls and zero-width characters, turns other control characters into spaces and collapses whitespace. |

## How M1 and M2 decide (the "send nothing when unsure" rule)

- **The lane's ids.** DashboardView keeps `laneIdsRef` (lane key → terminal ids, this renderer's
  life). A resume in place (`spawnInPlace`) adds the new id to the list, but only when the old id
  was spawned in this run. Any other spawn (a launch, a restore) starts a new list, so a reused key
  does not inherit another lane's ids. After a reload the list holds only the current id. The
  lane's first spawn then reads as the current pty's, so tasks from before that are not counted:
  fewer lines, never wrong ones.
- **Task match.** The task is not queued, its role equals the lane's role, it started at or after
  the lane's first spawn in this run (the earliest `spawnedAtRef` stamp among the lane's ids), and
  its terminal id is one of the lane's ids. If both the task and the lane have a Claude session id,
  those must be equal.
- **Report match.** The report was filed at or after the task started, under any of the lane's
  ids or naming the task id, and its project is the lane's project or unrecorded. The cache is
  checked first, then the store. An IPC failure or a missing API means no line.
- **When the check runs.** `prepareGone` still builds the line before the lane's tasks are closed,
  so the line's wording reflects the task's state at the end. `commitGone` asks the store and
  queues the line only if the store says no report came. The asking path asks the same question
  before it queues.

## Not done, and why

- **Backfilling `claudeSessionId` onto the lane's tasks (M2, optional).** `completeTerminalTasks`
  matches tasks by session id first. After a resume or `/clear` that changes the session id,
  backfilled tasks would no longer match the lane at exit and would stay open. The role and run
  bound fixes M2 without this. I did not verify whether `--resume` keeps the session id.
- **L2 (two notifications for one question while away):** no code, as briefed. It is the
  behaviour the brief asked for.
- **L7 (a "gone" line before the lane's own report):** no code, as briefed. The M1 change mostly
  removes it as a side effect. `commitGone` now asks the store after the kill. A report filed
  before the close is in the store, so no gone line is sent. The 4 s cache lag no longer matters.

## Tests and checks

Each commit was followed by electron `npm run typecheck`, root `npx tsc --noEmit`, renderer
`npx vitest run`, electron `npx vitest run` and `npm run build:main`. Final state (06ee17b):

| Check | Result |
|---|---|
| electron `npm run typecheck` | exit 0 |
| root `npx tsc --noEmit` | exit 0 |
| renderer `npx vitest run` | 143 files, 2296 passed |
| electron `npx vitest run` | 66 files, 1078 passed |
| electron `npm run build:main` | exit 0 (`out/main/index.cjs` built) |

After the L3 commit the electron suite failed once:
`last-run.test.ts > the pty list carries each lane's start time` (7 ms). It passed when run alone
and in two full re-runs, and this branch does not touch that file. It is flaky and unrelated to
these changes.

New tests:
- `lane-alerts.test.ts`: report under a pre-resume id (regression M1), report not in the cache
  (regression M1), store failure or no API sends nothing, recycled terminal id with another role
  (regression M2), first-spawn bound, resumed lane's first spawn.
- `chat-store.test.ts`: `hasReportSince` (pre-resume id among 250 newer rows, task id, project, time).
- `lane-alerts-wiring.test.ts` (source-pinned, as `lifecycle-wiring.test.ts` does): M3 queue paths
  and `rec.fromRoleId`, L5 open by key, L6 `killLane`.
- `needs-you-notify.test.ts`: L1 close and cap, L4 held click and badge on close, L5 key, L8 text.
- `needs-you.test.ts`: L3 refused notice never badged, `markShown` scope.

## Needs the GUI

None of this has been run in the app. Checks for the user:

1. **M1:** dispatch to a worker. Let it report, then let it idle-suspend. Click it to resume, then
   close it. The coordinator must get no "ended without reporting" line.
2. **M3:** dispatch to a role whose idle lane called `worktree_done` (retire and relaunch). Close
   the fresh lane without a report. The coordinator should get the "ended without reporting" line.
3. **L4:** close the window (the app keeps running). When a lane asks a question, click the
   banner. The window opens on that lane. The Dock badge is 0 while the window is closed.
4. **L5:** let a coordinator finish a turn while Operator is in the background. Let it
   idle-suspend, then click the old banner. The coordinator opens.
5. **L3:** on an unsigned dev build (`Notification.isSupported()` false), the badge stays 0.
6. **L8:** a question containing a tab or U+202E shows as plain text in the banner.
