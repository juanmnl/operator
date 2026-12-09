# Follow-process review fixes (2026-12-08)

Code lane. Fixes for `dev/results/follow-process-review-2026-12-08.md` (main checkout, untracked).
Branch `operator/a96e00`, continued from 801b686; main is c816465. Not merged, not pushed.

## Commits

| Commit | Item |
|---|---|
| 9f5f0ec | D2: refuse only `kind: "bg"` in the match by id; no `kind` check for the pty's own pid or a pinned pid |
| 532153b | D4: drop a pin once its process is dead or its pid is reused, and apply rules 1 and 2 again |
| 8b2c521 | D1: do not adopt a conversation another live lane follows |
| c3adba3 | D5: a `not-started` hold offers the held Restart only after 12 s |
| 121b03f | Nit: a divert that stops the replay of the person's held keys says so |

## Checks (after each commit; output of the last run)

```
electron typecheck: exit 0
root tsc: exit 0
renderer vitest: exit 0   Test Files 152 passed (152)   Tests 2494 passed (2494)
electron vitest: exit 0   Test Files 70 passed (70)     Tests 1174 passed (1174)
build:main: exit 0
```

`approval-gates.test.ts` is unchanged against main.

## D1: a lane in another live lane's conversation

When the lane's own process (its pty pid or its pinned pid) shows a session id that another live
track follows, as its launch id, the id it reads (`continuedIn`), or an id it is about to adopt, the
tailer does not adopt it (`Transcript.sawOwn`, `Track.share`):

- The lane stays on the transcript it was reading. It cannot emit the other lane's
  `OPERATOR-DISPATCH` or `OPERATOR-REPLY` lines, because it never reads that file.
- `resumeTarget()` is unchanged, so `resumeInto` stays unset (or keeps its earlier value). A wake or
  restart resumes the lane's own conversation, not the other lane's.
- Main logs it once per change (`[transcript] <id>: its CLI is now in session <sid>, which lane
  <other> follows; not followed, and Operator's writes to it are held`).
- The session carries `sharedConversation: true`.

**Write gate decision: hold.** `gateVerdict` refuses with `shared-conversation` while the mark is set.
Operator cannot tell which lane a typed message would reach, and the person's reply would land in a
conversation both lanes read. The gate's own descriptor read runs the same check (`noteGateRead` →
`sawOwn`), and the writer asks `gateLane` again after the read. So the first write after a `/resume`
is held even before the next tick.

**What the person sees:**

- With a message waiting, the pane's held line reads "this lane has opened a conversation another
  lane is using. They are typed in once it leaves it."
- With no message waiting, the pane shows "This lane has opened a conversation another lane is
  using. Operator does not follow it there or type into it. Restart it from its ⋯ menu to take it
  back to its own conversation."
- `holdsTyping`, `heldWhy` and `canAnnounceTo` treat it as a hold.
- The held Restart is offered at once and resumes the lane's own conversation.

**Leaving:**

- If the lane's CLI moves to any other id, the mark clears and the normal rules apply.
- If the other lane ends while this lane is still in its conversation, this lane adopts it. Every
  record dated before that moment counts as a replay, with no clock slack, so nothing the other
  lane wrote is announced again.

**Drain before a switch:** an adoption now waits at most 5 polls for the old file to stop growing
(`ADOPT_DRAIN_POLLS`). After that it switches anyway. Delivery verdicts for a submission made just
before the switch still come from the old file's last read, which is emitted before the switch.

Tests (electron `transcript-follow-process.test.ts`):

- it stays on its own file;
- it emits none of the other lane's dispatches;
- it keeps no resume target;
- the gate holds the first write after the switch, with no tick in between;
- it is free again back on its own id;
- it adopts once the other lane has ended, with nothing re-announced;
- the drain is bounded.

Removing the "another lane follows it" check fails 3 tests. Renderer `main-hold.test.ts` covers the
wording, the hold and the Restart rule.

## D2

- Rule 1 (the pty's own pid) and a pinned pid read no `kind`.
- The match by id rejects only `kind === "bg"`.
- Tests use an unknown `kind` value on each path (`write-gate.test.ts`, and the tailer reading the
  phase in `transcript-follow-process.test.ts`).

## D4

`laneDescriptor` with a pin:

- If the pinned pid and start time are in the folder, the pin holds.
- If the pid is dead, or present with another start time (the pid was reused), it returns `unpin` and
  the result of rules 1 and 2. That may be a new pin.
- If the pid is alive with no descriptor right now, it returns nothing and the pin stays.

`readLaneDescriptorSync` does the same with single-file reads. The writer passes `unpin` to the
tailer through `noteGateRead`, and the tick drops the pin itself.

## D5

- A `not-started` hold offers Restart after `NOT_STARTED_RESTART_MS` (12 s) instead of 10 s.
- The hold starts after the spawn, so this is at least spawn + 12 s. That is past main's
  `startupScreen` mark (spawn + 10 s, on the next tick) plus the session's trip to the renderer, and
  the renderer needs no spawn time.
- Other reasons keep 10 s.
- A test reads `STARTUP_SCREEN_MS` from `transcript.ts` and checks that the margin is at least 1 s.

## Nit

- `submitQueue.divert` takes an optional third callback, `onDraftDropped(text)`, which a stopped
  `draft` calls.
- The held Restart and the suspend pass one that shows "What you typed in <lane> was not carried
  over when it restarted/suspended", with the text's first 60 characters.
- Stopped image pastes and composer clears are not reported.

## Not proved by test

- Whether Claude Code lets two processes hold one conversation at all. If it refuses, D1's path
  never runs.
- The DashboardView wiring for D1's pane notice, D5's timer and the nit's toasts is checked
  against the source text only.

## Needs the GUI

1. Two lanes in one checkout. In one, `/resume` the other's live conversation. The pane should
   show the notice, and a dispatch to it should be held. A dispatch the other lane emits should
   route once. Restart should bring the lane back to its own conversation.
2. A lane at a startup dialog: Restart must not appear before the "waiting at a startup screen"
   line.
3. Keys typed at a suspended pane, then a held Restart before they are replayed: a toast should
   name the text.

## Left open

- D3: `/branch` renames the session, so the lane's bus name is lost. Out of scope.
- After a switch, the chat store keyed by the launch id is overwritten. Unchanged.
