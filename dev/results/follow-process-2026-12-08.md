# Follow a lane's CLI process across session-id changes (review F1), plus F2 and F4

2026-12-08. Code lane, branch `operator/a96e00`, base `main @ c816465`. Not merged, not pushed.

Inputs: `dev/results/in-lane-clear-probe-2026-12-08.md` (Research: "follow the process, not the id",
rules 1-6 and the "Never adopt" list) and `dev/results/typing-hold-followups-review-2026-12-08.md`
(F1, F2, F4).

## Commits (one per item, each green on its own)

| # | Commit | What |
|---|---|---|
| 1 | `c7394dd` | Identity by process: the gate and the tick find a lane's descriptor by its pty's pid |
| 2 | `f3ba53b` | Adoption: the tailer follows the process to its new id; old records do not fire again |
| 3 | `85df9e2` | Resume target: suspend, wake, restart, saved row and last-run open the adopted id |
| 4 | `6b02fe5` | F1 remainder: main returns its refusal reason; notice wording; Restart for a main-only hold |
| 5 | `5ab44d1` | F2: a divert wakes `attachImages`, `clearComposer` and `draft` too |
| 6 | `e2f6c96` | F4: a stranded Operator paste is a needs-you item (rail word, ⌘J, notification) |

## (1) Identity by process, `c7394dd`

- `session-bus.ts` `laneDescriptor(all, lane)` is the one rule, used by the gate
  (`readLaneDescriptorSync`) and the tick:
  1. `<pty pid>.json` is the lane's, whatever session id it carries, if its `kind` is `interactive`
     (or absent) and its `startedAt` is no earlier than the spawn (2 s clock slack).
  2. Otherwise the old match by id (followed id first, newest process within an id). When the pty's
     pid is known and the match is another pid, that `(pid, startedAt)` is pinned; from then on only
     that pid with that start time is the lane.
  3. Never another pid by any other link, never `kind: "bg"`. `forkedFrom`, `session_id`, name and
     cwd are not read at all.
- `parseBusSession` reads `kind`. `readBusDescriptors` returns every live descriptor, one per file,
  because `bySession` (the old `readBusSessions` reduction) can drop the lane's own file.
- `Terminals.ptyPid(id)` feeds `Transcript.ptyPidOf`; `gateLane` carries `ptyPid` and `pinned`.

## (2) Adoption, `f3ba53b`

- The tick calls `Track.follow(sessionId)` when the lane's own process (pty pid or pinned pid)
  carries another id than the one read. A match by id is never adopted from.
- `poll` reads the old file to its end first and switches only on a poll that found nothing new
  there. Reason: a prompt the old file took just before the switch must reach a session update (the
  renderer's delivery proof) before `resetForReread` clears the messages. Then it reads the new id's
  file from the start; a missing file is picked up on a later tick. Works back to the launch id.
- **`resetForReread` did not make a re-read safe.** Found by reading the code, then by test:
  - directive ids hash the lane's launch id, so old `OPERATOR-DISPATCH` / `OPERATOR-REPLY` lines in a
    resumed conversation got fresh ids and would fire again (the renderer's seen-list did not help);
  - a replayed `SendMessage` result emitted a delivery event;
  - an old usage-limit record set `usageLimitAt`;
  - the newest old prompt emitted a `prompt` event, because `emittedPromptAt` is compared for
    inequality, not order.
- Fix: `Track.isReplay(record)`. A record is a replay when it carries `forkedFrom` (a `/branch` copy),
  or its timestamp is before the moment the lane's process was last seen on the previous id (1 s
  slack), or it has no timestamp and sits below the file's size at the switch. A replay rebuilds
  derived state (narration, tasks, phase) and emits none of: dispatch, reply, delivery, prompt,
  usage limit. The `continued-in` move uses the same rule with that record's timestamp.

## (3) Resume target, `85df9e2`

- `AgentSession.resumeId`: the adopted id when it is not the launch id. Not set for a `continued-in`
  move (that is a background session's conversation).
- The renderer keeps the launch id as the key (`claudeIdOf`, tasks, custom names, chat store) and
  carries the target separately as `resumeInto`: on the suspended tab, the saved row, `LastRunLane`
  and `PreviousRunInfo.lanes`. Suspend records it; wake checks `hasConversation` on it and passes it;
  restart passes it (from the live session, or the saved row); the saved-row resume and a re-dispatch
  of a suspended lane pass it; a crash resume takes it from main's record when the row lacks it.
- Main: `terminalSpawn` runs `--resume <resumeInto>` (`launch-args.ts` `resumeIntoOf`: only with a
  resume, only a session-id-shaped value, not the key itself) and registers the track under the launch
  id with `resumeInto`. That track reads the adopted file with the replay rule (records before the
  spawn are replays), so waking a lane does not re-fire its old directives.
- Also in this commit: `ipc.ts` now passes the gate's `pin` to `noteGateRead`; commit 1 dropped it
  there (the tick pinned on its own, so the cost was one extra folder read per write).

## (4) F1 remainder, `6b02fe5`

- `SubmitWriteResult` gains `{ held: GateRefusal }`; main returns it in place of a bare `held`.
  `GateRefusal` moved to `src/shared/types.ts`.
- The queue keeps `mainHold(id) = { since, reason }` from the first refusal until a write goes through.
- `comms.ts` `heldNotice(...)` words the pane's line from the session when it holds typing, else from
  main's reason: `no-descriptor` / `read-failed` give "Operator can't read this lane's state.
  They are typed in once it can." Other reasons have their own wording; none says "has just closed a
  prompt" except `settling`, which is that.
- `heldRestartOffered(session, mainHold, now)`: the held Restart is offered when the session holds
  typing, or main alone has refused for 10 s (`MAIN_HOLD_RESTART_MS`); never at a startup screen.
  The lane menu, `handleRestartLane` and the notice share it. The notice redraws at the 10 s mark.
- Two source tests that pinned the old rule (held-visible "only when the session holds typing",
  startup-screen menu regex) were updated to the new rule, as F1 asks.

## (5) F2, `5ab44d1`

- `untilTypeable` stops waiting on a divert for every caller. A submission is handed over as before;
  `attachImages`, `clearComposer` and `draft` return without writing (their bytes were for the
  composer being replaced), so the submissions queued behind them move at once.
- `approval-gates.test.ts` is unchanged: every `put(id,` is still preceded by `untilTypeable(id)`.

## (6) F4, `e2f6c96`

- New needs-you kind `stranded`, ordered after `startup` and before `coordinator`. ⌘J visits it; the
  notifier sends "A message from Operator may be stuck in its composer" when it starts while the
  window is unfocused; the Dock badge counts it like the others.
- Rail: `SessionItem` shows the phase word "unsent message" in the needs-you ink (a question or a
  prompt is shown first).
- `lane-keystrokes.ts` `onStrandedChange`: a key typed into the paste clears the flag without a draft
  change, which the rail would not have heard.

## Checks (after the last commit; also run after each commit, all green each time)

```
electron typecheck: exit 0
root tsc: exit 0
renderer vitest: exit 0   Test Files 152 passed (152)   Tests 2485 passed (2485)
electron vitest: exit 0   Test Files 70 passed (70)     Tests 1163 passed (1163)
build:main: exit 0
```

Baseline at c816465: renderer 149 files / 2458 tests, electron 70 / 1152.
New test files: `electron/src/main/transcript-follow-process.test.ts`,
`src/renderer/lib/resume-into.test.ts`, `main-hold.test.ts`, `stranded-needs-you.test.ts`.
The replay guard and the "switch only after the old file is drained" rule were each checked by
removing them: 3 and 1 tests fail respectively. The F2 change was checked the same way (2 fail).

## Not proven by test

- That the real CLI's descriptor for `/clear`, `/resume`, `/branch` and plan "clear context" looks as
  the probe recorded (same pid and `startedAt`, new `sessionId`, `kind: "interactive"`). The tests use
  that shape; the probe saw it on 2.1.337 in an isolated lab.
- Whether `/branch` copies keep their original timestamps. The rule does not depend on it: a record
  with `forkedFrom` is always a replay.
- The DashboardView wiring for suspend, wake, restart, saved row and the rail word is checked at the
  source (regexes), not by running the view.
- The crash-resume path with `resumeInto` from last-run is tested in `crashResumeLanes` only; the
  launch that follows it is the same code as the saved-row resume.

## Needs the GUI

1. In a lane, run `/clear`, then dispatch to it: the message is typed in and confirmed (before this,
   it was held for good). The rail and pane keep the lane's name.
2. `/resume` an older conversation in a lane: its old `OPERATOR-DISPATCH` lines do not reappear in the
   Comms log, no toast, no usage-limit state.
3. Suspend that lane (lane menu), then wake it: it comes back in the post-`/clear` conversation.
   Restart from the menu does the same. Quit uncleanly (kill the app) and relaunch: the crash resume
   opens the post-`/clear` conversation.
4. A main-only hold: hard to stage on purpose. If one is seen, the pane should say "Operator can't
   read this lane's state" and, after 10 s, name the lane menu's Restart, and the menu should offer it.
5. A stranded paste on a coordinator (rare: 0 unconfirmed announce lines since 2026-12-01): the rail
   shows "unsent message", ⌘J goes there, a notification arrives when Operator is in the background.

## Open, not in scope

- **`/branch` renames the session**, and with it the lane's bus name (`<slug>--<role>`), so
  cross-session sends by name miss the lane (probe, inferred). Operator now follows the lane's
  process and file, but does not restore the name.
- `CLAUDE_CONFIG_DIR` set in the user's shell profile is still not seen (review F3).
- The chat store (`chat.db`, read now only by the Tuning page's tool-output stats) is keyed by the
  launch id with seqs restarting at 0 after a switch, so rows from before a `/clear` are overwritten by
  the new conversation's. The `continued-in` path already did this. Not changed.
- A `/resume` into a conversation another live process is writing was not considered (probe: not
  tested).
