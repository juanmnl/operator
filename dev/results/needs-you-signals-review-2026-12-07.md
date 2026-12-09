# Review: needs-you signals, branch operator/242000 (2026-12-07)

Review lane. Branch `operator/242000` against main @ 8195970 (merge base 8195970). Commits ea0065c (A),
39b20d0 (B), 43aa797 (C), ba3f187 (result file). Read in a temporary worktree, since removed; the
main checkout was not touched.

## Verdict: MERGE AFTER FIXES (M1, M2, M3)

A and C are sound. B can tell a coordinator that a lane "ended without reporting" when the lane did
report (M1, M2). A coordinator that takes that line at its word re-dispatches finished work. M3 is a
gap, not a wrong line: B is silent for the most common relaunch path.

## Checks (on the branch)

| Check | Result |
|---|---|
| `electron: npm run typecheck` | exit 0 |
| root `npx tsc --noEmit` | exit 0 |
| renderer `npx vitest run` | 142 files, 2271 passed |
| `electron: npx vitest run` | 65 files, 1063 passed |

Two probe tests of `owedTask` (written in the throwaway worktree, deleted with it) confirmed M1 and
M2.

## Medium

### M1. A lane that reported is treated as owing a report after a resume or a restart

`src/renderer/lib/lane-alerts.ts:72-75` (`owedTask`) counts a report only if
`r.terminalId === lane.terminalId`, using the lane's current terminal id. A lane gets a new terminal
id every time it is resumed in place (`spawnInPlace`, `DashboardView.tsx:4157-4212`): after idle
suspension, and on a restart onto a new Claude Code. `spawnInPlace` moves the lane's tasks
(`rekeyTasks`) and its done stamp to the new id. Reports in artifacts.db keep the id the lane had
when it reported.

Focus alone resumes a suspended lane (`wakesOnFocus`, `DashboardView.tsx:4739`), so this is the
normal path:

1. The coordinator dispatches to Code (task T1, `fromRoleId: 'operator'`). Code works as `t7` and
   files report #N with `terminalId: 't7'`.
2. Code sits idle and is suspended.
3. The user clicks Code to read its output. It resumes as `t12`, and T1 moves to `t12`.
4. The user closes Code. `prepareGone` → `owedTask`: T1 is newest and from a coordinator, and no
   report has `terminalId === 't12'`, so T1 is owed.
5. The coordinator receives: `[Operator] Code ended without reporting; its task is closed by
   Operator when the lane stopped working, not marked done by the lane (task T1: …)`. The probe
   printed that exact line.

If the moved done stamp (`doneReportsRef`, which is fed by reports) is still there, `saidDone` is
true. The state then reads "marked done by the lane with task_status, with no report", which is
wrong twice: the lane reported, and it never called `task_status`.

The same thing happens with no resume when the lane's report has dropped out of `reports`. That
list holds the newest 200 reports across all projects (`DashboardView.tsx:5388`). In the real store,
200 reports cover 2026-12-03 01:07 to 2026-12-07 20:35, under five days, and renderers have stayed
up 7.8 days. An asking lane hits the same rule: a resumed lane that reported and then asks a
question produces a line to its coordinator.

**Fix direction:** match reports by every terminal id the lane has had, or by lane key or Claude
session id, not by the current terminal id alone. Or treat the done stamp that `spawnInPlace` already
moves as "reported". Ask the store (`artifactReports` for this terminal and project) rather than the
200-row cache. Keep "marked done with task_status" for an actual `task_status` event.

### M2. A recycled terminal id inherits an earlier run's coordinator task

`owedTask` (`lane-alerts.ts:65-67`) matches a task by session id only when both the lane and the task
have one. Otherwise it falls back to `t.terminalId === lane.terminalId`, with no role check and no
bound on the run. Of the 451 tasks with a terminal id created since 2026-11-20, 306 (68%) have no
`claudeSessionId`. A lane launched for a dispatch is not tracked yet when the task is written
(`claudeIdOf`, `DashboardView.tsx:1184`).

Terminal ids restart at every app launch ("three different sessions in the real store hold `t5`",
`types.ts`). The probe:

1. Yesterday, the coordinator dispatched to Research, which launched as `t3`. The task has no
   session id and Research was closed without a report.
2. Today, the user starts Design from Team and it gets `t3`. Design has no task of its own in this
   run.
3. Design asks a question for 2 minutes, or is closed. `owedTask` returns yesterday's Research task.
4. The coordinator is told Design is waiting on a question, or "Design ended without reporting; its
   task is … (task …: <Research's task text>)".

The reverse also happens: another run's `t3` report satisfies the check for this run's `t3`.

**Fix direction:** require `t.roleId === lane.roleId`, and a task start at or after this lane's
spawn (`spawnedAtRef`). Or backfill `claudeSessionId` onto the lane's tasks once its session is known.

### M3. Tasks that go through the queue never get `fromRoleId`, so B is silent for them

`addTask` takes no `fromRoleId`, and every path that records the task as queued first and starts it
later loses it:

- **Retire and relaunch** (`DashboardView.tsx:2488` `addTask`, then `:2535` `markTasksRunning`).
  This is the route for a dispatch to a role whose idle lane called `worktree_done`, which is how a
  coordinator's second task to a role normally arrives. The fresh lane's task has no `fromRoleId`.
- The same route's "took new work" branch (`:2522`), a failed launch (`:2448`, `:2550`),
  `not-retired`, and anything later started with "Start N queued tasks".
- Approving a held dispatch while its coordinator's tab is suspended or ended. `approveDispatch`
  (`:2662`) looks for a live source tab, so `srcTab` is undefined.

Code's report says `fromRoleId` is "set on the bus path and the directive path". It is not set on the
retire branch of the directive path. No wrong line results, but the coordinator hears nothing about
these lanes.

**Fix direction:** give `addTask` a `fromRoleId` and pass it on these paths. `markTasksRunning`
spreads the task, so the field survives. In `approveDispatch`, use `rec.fromRoleId` rather than the
live tab's role.

## Low

- **L1. A newer notification drops the older one without closing it**
  (`electron/src/main/needs-you-notify.ts:58-63`). `live.set(id, note)` replaces the old object but
  never calls `.close()`. The old banner stays in Notification Center with nothing holding it, so
  its click does nothing (the GC case the header says this map prevents). A coordinator that ends 20
  turns while you are away leaves 20 "Finished its turn…" entries. `live` also keeps one object per
  terminal id that was never clicked or dismissed; macOS does not reliably emit `close`. The leak is
  small and bounded by the number of lanes.
- **L2. One question while away produces two notifications.** The asking lane notifies at once. At
  2 minutes, B types the alert into the coordinator, which takes a turn. Four seconds after that turn
  ends, A sends "<project> · <coordinator> · Finished its turn and is waiting on you". Every report
  announcement causes the same coordinator turn and notification. This matches the brief ("the
  coordinator finishing its turn"), but turns started by Operator's own lines could be left out.
- **L3. The badge can count a notification that was never shown.** `notifyStep` marks a stall
  `notified` from the renderer's `document.hasFocus()`. Main can still refuse: the window is focused
  while focus is in a native view, or `Notification.isSupported()` is false, as on an unsigned dev
  build. After the next blur the badge shows that stall although no banner appeared.
- **L4. Badge and click when the window is closed.** On macOS, closing the window keeps the app
  running (`index.ts:557`). With no renderer, the badge keeps its last value until a window opens.
  Clicking a banner then calls `showWindow()`, which creates a window and broadcasts
  `onNeedsYouOpen` at once, before the new renderer has subscribed. The lane is not opened.
- **L5. A click on a notification for a lane resumed since then opens nothing.** The notice is keyed
  by terminal id. Idle coordinators (the coordinator kind) are the lanes most likely to be suspended
  and resumed under a new id. `openLane` finds no tab and returns, and only the window comes
  forward. Keying by `tab.key` fixes it.
- **L6. A failed kill leaves the lane marked handled** (`DashboardView.tsx:3965-3985`).
  `prepareGone` adds the lane to `goneHandledRef` before `terminalKill`. If the kill rejects, nothing
  is queued and `forgetGone` is not called, so the lane's later exit sends no line.
- **L7. A "gone" line can arrive before the lane's own report.** `owedTask` reads `reportsRef` (a 4 s
  poll), while the announce pass reads the store. A close by hand within 4 s of the report queues the
  gone line, which alerts send first, and the report goes out on the next pass. Auto-close waits a
  10-minute grace window, so only closes by hand hit this.
- **L8. Notification text: only `\n` is handled.** `\r`, tabs, bidi overrides (U+202E) and zero-width
  characters in a lane's question reach Notification Center. The title is fixed to project and lane,
  which limits spoofing. The coordinator path is safe: `submitQueue` writes a bracketed paste through
  `stripControlChars`, and report announcements already carry agent-written text the same way. The
  question also shows on the lock screen if macOS "Show previews" allows it.

## Nits

- Ctrl+J also triggers the jump when focus is in a text input, because `isAppChord` accepts Ctrl.
  ^K, ^N, ^B and ^W already behave this way. In the terminal it does not: xterm cancels Ctrl keys
  with `stopPropagation` (`CoreBrowserTerminal._keyDown` → `cancel(event, true)`), so Claude Code's
  Ctrl+J newline still reaches the pty.
- Every idle coordinator in every project counts as needing you, so ⌘J almost never shows "No lane
  needs you right now". That follows the brief's order.
- Comments: `owedTask`'s header says tasks from Team "carry no `fromRoleId`". So do the queued
  coordinator tasks in M3.

## Checked and clean

- **B, never mid-turn, over a draft, or past the cap.** `announcePass` serves every idle coordinator
  whether or not it has reports (`coordinatorsToAnnounce`), so queued alerts get served.
  `announceSkip` refuses a busy or ended lane, one in flight, and one with a draft. The write uses
  `onlyIf: stillIdle`, which covers the draft hold. Unconfirmed writes follow the same
  `announceUnconfirmed` / `ANNOUNCE_MAX_UNCONFIRMED` rule as report lines (keep once, then drop).
  `chatterPaused`, the delivery kill switch, holds alerts.
- **B, hop limit and budget.** Alerts bypass `evaluateDelivery`, as report announcements do. They
  don't spend the shared per-role budget. They don't reset a chain either: `resetChainFor` is called
  only from user actions. Volume is bounded at one asking line per stall and one gone line per lane
  end, and `enqueueAlert` dedupes.
- **B, the queue.** A queue is dropped when its coordinator's tab key is gone, and asking lines are
  dropped once the question is answered (`alertStillTrue`). Growth is bounded by lane ends while the
  coordinator lives.
- **B, self and cross-project.** A coordinator lane never owes a report. `coordinatorTabFor` excludes
  the lane itself and is scoped by project and role, so two coordinators in different projects don't
  cross.
- **B, suspension and restart are not ends.** The exit handler returns on `restartedFromRef` before
  `prepareGone`; `runSuspend`'s `guardExit` and `handleRestartLane` add the id. A close of a released
  lane that is called off calls `forgetGone`.
- **B, retire ordering.** The new task is `queued` while the old lane closes. `owedTask` skips queued
  tasks, so the old lane's line cannot be about the new task.
- **A, focus.** The renderer checks `document.hasFocus()` and main checks `isFocused()`. The badge is
  forced to 0 while focused and deduped (`lastBadge`). The 1 s pass is not throttled in the background
  (`backgroundThrottling: false`, `index.ts:193`).
- **A, no storm at launch, reload or wake.** `fresh()` never treats a lane's first sighting as news.
  An idle compaction or TUI redraw on an idle coordinator doesn't read as a turn: the transcript's
  `turnEnded` and `betweenTurns` rules keep it `waiting`.
- **A, the permission prompt.** `Notification` is constructed only inside `notify()`, which cannot
  run on the first pass. `isSupported()` doesn't prompt. Tests inject fakes.
- **A, listeners.** The renderer effects are mounted once and clean up their interval and the
  focus/blur listeners. `onNeedsYouOpen` returns its unsubscribe, and `openLaneRef` avoids a stale
  closure.
- **transcript.ts.** `openQuestions` is now a Map with the same add, delete and clear points: set at
  the tool_use, deleted by that tool's result (answered, declined or interrupted), cleared on re-read.
  The renderer replaces each changed session whole (`mergeSessionUpdate`), so `question` clears with
  the phase. The cost is one small array spread per changed session.
- **C.** `TerminalPane.tsx:248` declines ⌘J (meta plus `isAppChord`), so the window handler gets it.
  The keydown effect re-subscribes when `handleSelectSession` and `sessions` change. `nextNeedsYou`
  handles an empty list, wrap-around, and a current lane not in the list. In the Preview iframe ⌘J
  does nothing (documented).
- **`fromRoleId` storage.** The field is optional and projects.json is written whole. Task updates
  (`rekeyTasks`, `markTasksRunning`, completion) spread the old fields. Rows stored before the field
  have none and are never alerted on.

## Recommended

These are Code's fixes on this branch:

- M1 and M2 together in `owedTask`: match reports by lane identity across resumes, check the role,
  and bound tasks to this run. Add tests for a report under a pre-resume id and a recycled id with
  another role.
- M3: pass `fromRoleId` through `addTask` on the queue paths, and take it from `rec.fromRoleId` in
  `approveDispatch`.
- L1, L5 and L6 are each a line or two and could go in the same pass.
