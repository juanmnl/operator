# Typing hold follow-ups: N1 to N5 and ⌘K Start all (2026-12-08)

Code lane. Branch `operator/a96e00`, based on main @ f36efb0 (plus 6dadd6a, the CLAUDE.md note).
Six commits, one per finding, each checked green on its own. Not merged, not pushed, not GUI-verified.

Sources: `dev/results/approval-state-review-2-2026-12-07.md` (N2-N5) and
`dev/results/startup-dialog-probe-2026-12-08.md` (N1), both in the main checkout, untracked.

| Commit | Finding |
|---|---|
| 3c9e430 | N2: the held Restart moves what was parked, and is offered only on a visible hold |
| 3614f97 | N3: an unconfirmed paste holds the next message instead of merging with it |
| 170cf45 | N4: main settles a submission's ledger entry at the write |
| 2df00de | N5: a rejected `terminalSubmitWrite` is reported undelivered |
| 2f20e9d | ⌘K Start all wakes a suspended lane instead of pasting into its stopped CLI |
| b0886ce | N1: hold a lane with no descriptor yet; "waiting at a startup screen" |

## Checks

After every commit: `electron: npm run typecheck`, root `npx tsc --noEmit -p tsconfig.json`, renderer
`npx vitest run`, `electron: npx vitest run`, `electron: npm run build:main`. All exit 0 each time.

| Check | Base (f36efb0) | Head (b0886ce) |
|---|---|---|
| electron typecheck | exit 0 | exit 0 |
| root tsc | exit 0 | exit 0 |
| renderer vitest | 147 files, 2416 passed | 149 files, 2458 passed |
| electron vitest | 68 files, 1130 passed | 69 files, 1143 passed |
| build:main | exit 0 | exit 0 |

`src/renderer/lib/approval-gates.test.ts` is unchanged and passes: one `deps.write`, inside `put`;
five `put(id,` calls, each after a hold check; no alias of either write method; only the queue
calls `terminalSubmitWrite`. Every new or changed write path goes through `submitQueue` and main's
gate. No new `terminalWrite` caller.

## N2: the held Restart

- (a) The lane menu offers "Restart — resume this conversation" only when the lane's session holds
  typing (`holdsTyping(s)`: approval, asking, dialog open, unknown phase). It is no longer offered
  for `heldForDialog > 0` alone, which covered the 1.5 s settle and main-only holds while the lane
  works. `handleRestartLane` applies the same rule at the click.
- (b) Armed, the item reads "Restart ends the turn in progress — click again" when the lane is not
  between turns. New optional `confirmLabel` on CardMenu items.
- (c) `divert` wakes a submission parked in `untilTypeable`, on the draft hold or on main's refusal
  (a `nap` that a divert ends early), and a diverted submission skips the gap. All parked messages
  move at once, before the kill. `attachImages`, `clearComposer` and `draft` are not woken.
- (d) The divert callback now gets the submission's options. `droppedByDivert` names what is lost
  ("its 2 images and its idle-lane check"); the restart and the idle-suspend wake show a toast
  "Moved to the restarted/resumed *Lane* without …". A message reported undelivered loses everything,
  so its note is unchanged.
- The pane's held notice mentions the ⋯ menu's Restart only when the menu offers it.

## N3: a stranded paste

- New `markUnsentInput` dep on the queue; the app wires it to `lib/lane-keystrokes` `markStranded`,
  which flags the lane as holding a draft, so the existing draft hold applies and the pane says
  "an earlier message from Operator may still be in this lane's composer".
- When it is flagged: for an idle lane, when the chain stops waiting for the turn (30 s), so the
  next message in the chain is held; for a working lane, at the verdict, since it may still take
  the message into its queue. Not on a terminal nobody tails, not when main answered `gone`, and not
  over a person's own draft.
- Cleared by Enter, Ctrl+C, a double Esc or Deliver now; a key typed into it makes it the person's
  draft; the session-update watcher clears it when a later transcript record matches the text.
- Not done: a late match does not turn the dispatch record back from `undelivered` to `sent`.

## N4: ledger settle in main

The submit write carries its ledger key (`terminalSubmitWrite(id, data, ledgerKey)`); main's gate
settles the entry in `lane-holds` right after the bytes are written, and not on `held` or `gone`. The
renderer's settle still arrives and is a no-op.

## N5: a rejected write

The chain's `.catch` reports the message through `onUndelivered` when the bytes were not written.
A failure after the write, or after a divert took the message, is still not reported.

## ⌘K "Start N queued tasks"

`startProjectTasks` now reads the lane through the same functions as Team's `send`:
`lib/task-send` `laneStateOfTab` and `laneSendKind` (deliver / wake / launch); `planTaskSend` uses
them too. A suspended lane is resumed with the combined task message as its opening prompt; the tasks
are marked running when it is back, and stay queued with a toast if the wake fails. Tasks in a wake
are skipped by both paths until it settles.

## N1: startup dialogs (added mid-task by the coordinator)

From Research's probe: on 2.1.340 there is no descriptor at all while a startup dialog is open, and
Operator's paste plus Return exits Claude Code at workspace trust and the bypass warning, starts a
turn at a settings error, and continues without the server at an `.mcp.json` approval.

1. `gateVerdict` refuses a lane with no descriptor whether or not one was seen (`not-started`), with
   no age limit.
2. Written through only when the lane is known not to write one: a CLI below 2.1.337
   (`DESCRIPTOR_MIN_CLI`), or a `CLAUDE_CONFIG_DIR` that is not an absolute path. An unknown version
   holds. The spawn registers the CLI version and the lane's descriptor folder with the tailer.
3. **Added beyond the probe's list, needed for rule 1:** a lane whose project sets
   `CLAUDE_CONFIG_DIR` writes its descriptor to `<dir>/sessions`, which neither the tailer nor the
   gate read before. Rule 1 alone would have held such a lane forever. Both now read the lane's own
   folder (`readBusSessions(dir)`, `GateLane.sessionsDir`).
4. No descriptor 10 s after the spawn: the session carries `startupScreen`. The renderer holds on it
   (`holdsTyping`), the pane shows "This lane is waiting at a startup screen" even with no message
   waiting, and it is a needs-you kind `startup` (notification at once, Dock badge, ⌘J, ordered
   after approval). Idle suspend, auto-close, retire, restart-on-update and announcements treat it
   as an open dialog. The held Restart is not offered: a restart shows the same screen.
5. No screen text or transcript is used as the signal.

## Needs the GUI

- N2: a lane at a permission prompt with two queued dispatches; Restart from the ⋯ menu. Check both
  arrive in the resumed lane, once, after its state is known; check the armed label on a lane at a
  prompt mid-turn; check the item is absent during the settle after approving.
- N2(d): a Preview annotation (images) held on a prompt, then the held Restart: the toast names the
  images.
- N3: no known GUI step reproduces a paste that does not commit (Research never saw one). Covered by
  tests only.
- ⌘K: suspend a lane, queue two tasks for it, ⌘K "Start N queued tasks". It should resume with the
  numbered list as its first prompt and the tasks should read running.
- N1: open a lane in a folder that is not trusted (or with an undecided `.mcp.json` server). After
  10 s the pane notice and a needs-you notification (window unfocused) should appear; a second
  dispatch must wait, and go in once the dialog is answered. Also a lane under a project that sets
  `CLAUDE_CONFIG_DIR`: it must not read as a startup screen once it is up.

## Left out

- Restoring the dispatch record from `undelivered` when a stranded paste later shows as sent (N3).
- The coordinator's `[Operator]` stall line (lib/lane-alerts) for a lane at a startup screen; the
  needs-you notification covers the person, not the coordinator.
- `canRestartLane`, idle suspend and auto-close read `startupScreen` through the existing
  `dialogOpen` inputs rather than a field of their own.
