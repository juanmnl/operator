# "Needs you" signals: notification and badge, coordinator stall lines, ⌘J (2026-12-07)

Code lane. Items 2, 4 and 6 of `dev/results/t3-code-review-2026-12-07.md` (main checkout, untracked).
Base: main @ 8195970. Branch `operator/242000`. Not merged, not pushed, not GUI-verified.

| Commit | What |
|---|---|
| `ea0065c` | (A) macOS notification and Dock badge when a lane needs the user, only while the window is unfocused |
| `39b20d0` | (B) `[Operator]` line to the coordinator when a lane it dispatched to sits on a question or ends without reporting |
| `43aa797` | (C) ⌘J and a palette entry: go to the next lane that needs you, across all projects |

## Checks

Run after each commit, from the worktree root. All three states passed all five.

| Check | A | B | C |
|---|---|---|---|
| `electron: npm run typecheck` | exit 0 | exit 0 | exit 0 |
| root `npx tsc` | exit 0 | exit 0 | exit 0 |
| renderer `npx vitest run` | 141 files, 2246 tests | 142 files, 2266 tests | 142 files, 2271 tests |
| `electron: npx vitest run` | 65 files, 1063 tests | 65 files, 1063 tests | 65 files, 1063 tests |
| `electron: npm run build:main` | exit 0 | exit 0 | exit 0 |

Before this branch: renderer 2230, electron 1053 (hub note, 8195970). New tests: `src/renderer/lib/needs-you.test.ts` (20),
`src/renderer/lib/lane-alerts.test.ts` (20), `electron/src/main/needs-you-notify.test.ts` (7),
`transcript-asking.test.ts` (3), `key-routing.test.ts` (1).

## (A) Notification and Dock badge

Files: `src/renderer/lib/needs-you.ts` (decisions, pure), `electron/src/main/needs-you-notify.ts` (shows them),
the effect beside the chime in `DashboardView.tsx`, a switch in `PrefsView.tsx`.

Rules:

- **Who.** Any lane in `asking`. A coordinator lane (`operator`/`orchestrator` role) that ends a turn
  (`running`/`compacting` → `waiting`). Never a worker's turn ending.
- **When.** Only while the window is unfocused, read with `document.hasFocus()` (counts the Preview iframe as
  the app). Main also refuses to show one while `BrowserWindow.isFocused()`. A question notifies at once. A
  coordinator notifies after it has stayed between turns for 4 s (`COORDINATOR_SETTLE_MS`), so a turn that
  continues at once does not.
- **Once.** One notification per lane per stall. A stall ends when the lane leaves that state. A stall that
  began while the window had focus is treated as seen and is not notified on a later blur. A lane already
  asking or waiting when Operator first sees it (launch, reload) is not announced.
- **Badge.** Counts lanes that were notified while unfocused and still need the user. It drops as each is
  answered, starts a turn, or ends, and goes to 0 when the window gets focus. A stall seen that way is not
  counted again on the next blur. Main keeps it at 0 while the window has focus. With notifications off it is 0.
- **Content.** Title `<project> · <lane>`; body the first line of the question (160 characters at most), or a
  fixed "Has a question for you" / "Finished its turn and is waiting on you". Main clips again to one line.
- **Click.** Main shows and focuses the window and sends `onNeedsYouOpen(terminalId)`; the renderer opens that
  lane in its project (`openLane`, the ⌘1-9 path with the project taken from the tab).
- **Setting.** Preferences › Notifications, "Notify when a lane needs you", on by default
  (`operator.notificationsEnabled`, `'0'` only after the switch is turned off).
- **Question text.** The tailer now carries `AgentSession.question`: the first line of the newest open
  `AskUserQuestion`'s first question (`questionLine` in `transcript.ts`).
- **Tests and the permission prompt.** `Notification` is injected into `createNeedsYouNotifier`; tests use fakes
  and never construct a real one.
- The boot-time `app.setBadgeCount(0)` stays (it clears a badge a previewed page set); its comment now says
  Operator has a badge of its own.

## (B) Coordinator stall lines

Files: `src/renderer/lib/lane-alerts.ts` (pure), `ProjectTask.fromRoleId` in `src/shared/types.ts`, wiring in
`DashboardView.tsx` (task creation, exit path, `closeLane`, a timer, `serveCoordinator`).

Rules:

- **Which lanes.** Tasks now record the role of the lane that dispatched them (`fromRoleId`, set on the bus path
  and the directive path). A lane owes a coordinator a report when its newest task (matched by Claude session id,
  falling back to terminal id) came from that coordinator and no report from the lane has arrived since the task
  started. The task's status is not the test: a question ends the turn, and the turn end already closes the task
  (`finishedTurn`). Tasks the user started, or a worker dispatched, are not alerted on. Never about a coordinator's
  own lane; never sent to the lane itself.
- **Asking.** After 2 minutes in `asking` (`ASKING_ALERT_AFTER_MS`):
  `[Operator] <lane> is waiting on a question only the user can answer: <first line>`. Once per stall; a new
  question after an answer is a new stall. A line still queued when the question is answered is dropped unsent.
- **Gone.** When such a lane ends (exit event) or is closed (`closeLane`, including a close by the user):
  `[Operator] <lane> ended without reporting; its task is <state> (task <id>: <headline>)`. Worked out before the
  lane's tasks are closed. `<state>` is one of: `blocked`; `abandoned`; `unfinished: it was still running when
  the lane ended`; `marked done by the lane with task_status, with no report`; `closed by Operator when the lane
  stopped working, not marked done by the lane`. Idle suspension and a restart onto a new CLI are not an end. A
  released lane whose close is called off (it took new work) is not reported.
- **Delivery.** Lines wait in a queue per coordinator, keyed by the tab's `key`, so a suspended coordinator gets
  them after it wakes; a closed coordinator's queue is dropped. The announce pass writes them first, at most one
  per pass, with the report gates: coordinator between turns, nothing in flight, no unsent draft
  (`announceSkip`), the draft hold at write time (`onlyIf`), and the unconfirmed-write cap
  (`ANNOUNCE_MAX_UNCONFIRMED`). Held while agent-to-agent delivery is paused. The announce log records
  `alert=<kind> lane=<id> written|kept|dropped`.
- **Brakes.** These are Operator's lines, not agent-to-agent messages, so they do not go through
  `evaluateDelivery` (hop limit, pair brake, send budget), the same as report announcements. The kill switch is
  respected.
- **Permission prompts: not covered.** No phase exists. Extension points: `LaneAlertKind` / `stallKindOf` /
  `alertLine` in `lib/lane-alerts.ts`, and `NeedsYouKind` / `needsYouKind` / `NEEDS_YOU_ORDER` in
  `lib/needs-you.ts`. Both headers say what to add.

## (C) Jump to the next lane that needs you

- **Shortcut: ⌘J.** Free: it was the Chat/Console toggle, removed with Chat in 0.21.0 (`b9ba7ab`), and
  `isAppChord` still claims it, so the terminal already lets it through. Not used by the app menu or Electron's
  default menus. Not a menu accelerator, so like ⌘K it does not fire while focus is inside the Preview iframe.
- **Palette:** "Go to the next lane that needs you" (Session group, hint ⌘J).
- **Order:** every project; lanes in `asking` first, then coordinators between turns; within a kind by project
  order, then tab order. From the current lane to the next one; wraps; from a lane not in the list, the first.
  None: a toast "No lane needs you right now" (auto-dismisses after 3.5 s) and nothing else.

## Needs the GUI (not verified)

1. A notification appears at all from the packaged, signed app; the first one triggers the macOS permission
   prompt. An unsigned dev build may show none.
2. Clicking it brings the window forward and opens the right lane, including one in another project.
3. The Dock badge number, its drop as questions are answered, and clearing on focus.
4. That `document.hasFocus()` reads true while the user is in the Preview iframe and in the native inspect view
   (main's focus check covers the notification and the badge either way).
5. A coordinator receiving each line in a real lane: the asking line after 2 minutes, the gone line on a close
   by hand and on a went-quiet close, and nothing while its composer has a draft.
6. ⌘J from the terminal, from Project Home, and across projects; the palette entry.
7. The Preferences switch.

## Left out on purpose

- Permission prompts (needs the "waiting for approval" phase; Research is checking the hook).
- Alert state lives in renderer memory, like the retire watch: a renderer reload forgets queued lines and open
  stalls. The asking clock restarts from the reload.
- The notification uses the macOS default sound (`silent: false`). With the your-turn chime also on, a question
  while unfocused plays both.
- No tray change; the tray already shows `asking`.
