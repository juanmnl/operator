# Review: "waiting for approval" state and the typing hold, branch operator/dd39c0 (2026-12-07)

Review lane. Branch `operator/dd39c0` against main @ f0e28a4 (merge base f0e28a4). Commits 8f80167,
e82f4d6, 24de397, plus the result file 2c8a532. Read in a temporary worktree, since removed; the main
checkout was not touched.

## Verdict: MERGE AFTER FIXES (H1, H2)

The question was whether any byte Operator writes can reach a lane's pty while a permission prompt
or dialog is open. **Yes, in two ways that this branch can close cheaply (H1, H2), and in one
residual window that only a check at write time closes (M1).**

The branch is still a large improvement on main. Code's safety finding is correct: main types
dispatches into permission prompts with no check, so the paste's Return selects "Yes". Every
renderer path Operator uses to type into a lane now goes through one hold. Merging as is would not
be worse than main. The two High items are holes in the new guard itself, each a few lines to fix,
so they should go in before the merge.

## Checks (on the branch)

| Check | Result |
|---|---|
| `electron: npm run typecheck` | exit 0 |
| root `npx tsc --noEmit -p tsconfig.json` | exit 0 |
| renderer `npx vitest run` | 145 files, 2360 passed |
| `electron: npx vitest run` | 67 files, 1107 passed |

## Write paths to a lane's pty

Main has one path to a pty: IPC `terminalWrite` (`ipc.ts:506`) → `TerminalManager.write`
(`terminals.ts:446`). No main code types into a lane: no `/exit`, no MCP-driven write, and the bench
writes files only. Every Operator write therefore originates in the renderer.

| Path | Route | Held while a prompt or dialog is open |
|---|---|---|
| Dispatch (directive path, `submitWhenReady`), approved held dispatch | `submitQueue.submit` | **Held** |
| Reply (`OPERATOR-REPLY`) | `submitQueue.submit` | **Held** |
| Report announcement, stale summary, lane-alert line | `submitQueue.submit` (`onlyIf`); `canAnnounceTo` also refuses `dialogOpen` | **Held** |
| Queued tasks started (⌘K "Start N queued tasks", Team launch to a live lane) | `submitQueue.submit` | **Held** |
| Message to a suspended lane (`LaneWaker.submit`, diverted submissions) | resume (CLI argument) or `submitQueue.submit` | Resume: n/a, new process. Submit: **held** |
| Keys typed at a suspended pane, replayed after resume (`typeHeldKeys`) | `submitQueue.draft` | **Held** |
| Image attachments with a submit (`opts.images`) | inside `submit` | **Held** |
| `attachImages` | `submitQueue.attachImages` | **Held** |
| `clearComposer` | `submitQueue.clearComposer` | **Held** |
| Rescue CR after an unconfirmed paste | `submit`'s confirmation loop | **Held** (waits; no await between its last check and the write) |
| `/model`, `/effort` chips, lane tuning | `submitQueue.submitTyped` | **Refused**; chips also off while `dialogOpen` |
| Launch with an opening brief; resume with a message; restart | CLI argument to a new process | n/a: a new process has no prompt open |
| Restart on CLI update, retire, auto-close, suspend | kill only, no write; all refuse `approval` and `dialogOpen` | n/a |
| Interrupt Esc (`lib/interrupt.ts`) | direct `terminalWrite` | Not held. **No callers** today: `interruptSession` is not imported anywhere |
| Person's keys, paste, xterm replies (`TerminalPane.tsx:329`) | direct | Not held, by design (the person's input) |
| Image paste and drop on the pane (`TerminalPane.tsx:281`, `:719`) | direct, bracketed paste, no CR | Not held, by design (the person's gesture) |
| File dropped on the window → active lane (`DashboardView.tsx:832`) | direct, no CR | Not held; the person's gesture, into the lane on screen |
| CLI-native bus messages (`SendMessage` between lanes) | Claude Code's socket, not the pty | n/a for this hold; Claude Code decides |
| Dev drivers (`dev/drive-*.mjs` over CDP) | `window.operator.terminalWrite` | Not held; development only |

Every Operator-initiated path goes through the queue. The defects below are in **when** the queue
believes the lane is safe, not in a path that skips it.

## High

### H1. After a renderer reload, a lane already at a prompt is not held

`submitQueue.blocked` is set in one place: the `onSessionUpdate` handler
(`DashboardView.tsx:710`). Session updates carry only sessions that changed (`transcript.ts` tick:
`t.dirty || t.lastPhase !== phase || …`), and nothing re-sends all sessions when a renderer
reloads. The startup snapshot (`getSessions()`, `:673`) carries `phase: 'approval'` and `dialogOpen`
(`sessions()` uses `lastPhase`), but it only goes to `setSessions`, never to `submitQueue.blocked`.
The new renderer's queue starts with an empty `dialogs` set.

Failure:

1. Code is at a permission prompt. The renderer reloads: a crash, the OOM recovery, or a dev
   reload. Code's state doesn't change while the prompt waits, so no update is sent.
2. The rail shows "waiting for approval", taken from the snapshot.
3. Main's renderer gate releases the dispatches it held during the reload (`routed.release()` at
   `rendererReady`), or the coordinator dispatches again. `submit` sees `dialogs` without Code's id
   and writes paste plus `\r`. The Return answers the prompt with its highlighted option, "Yes".

The hold stays off for the rest of that prompt, however long it stays open. `busy` has the same gap
(pre-existing), which only affects the delivery verdict.

**Fix:** apply `submitQueue.busy` and `submitQueue.blocked` to every session in the snapshot when it
resolves, and treat a lane as held until its first session state is known. Better still, H1, H2 and
M1 all go away with a check in main at write time (see M1).

### H2. The hold lifts on a single "not waiting" read, which can fall between two prompts

Research probed two queued prompts as `waiting → busy → waiting → busy`, with the descriptor leaving
`waiting` within about 80 ms of an answer. The tailer reads the descriptor once per tick (1 s). If
that read lands in the short `busy` gap between prompt 1 being approved and prompt 2 opening, the
lane's phase is today's derived phase. `holdsTyping` turns false and the update clears `blocked`.
The held `submit` notices within `DIALOG_POLL_MS` (250 ms) and writes paste plus `\r`. By then
prompt 2 is open, and nothing re-blocks until the next tick about a second later.

The trigger is ordinary: a turn with two tool calls that both need approval (two Bash calls, Edit
then Bash) and a message held behind the first prompt. The probability is roughly the gap divided by
the tick, per prompt pair. Its exact size isn't known because the gap wasn't measured beyond "about
80 ms" to busy.

**Fix:** release only after the lane has read typeable for a settle period, for example two
consecutive ticks or 1 to 1.5 s since it last read `approval` or `dialogOpen`, and check again just
before the write. The check in main at write time (M1) closes this directly.

## Medium

### M1. Remaining window: a prompt that opens shortly before the write

The renderer learns a prompt is open up to about one tick later. The tailer reads the descriptors
once at the start of the tick, before polling every transcript, so a slow tick adds to that, plus
the IPC hop. A paste plus Return, or a rescue CR, written in that window goes into the prompt. Before
this branch every write had this exposure; now only writes within about a second of a prompt opening
do. Dispatches to running lanes are normal, and prompts open mid-turn, so it can happen.

**Fix direction:** add the gate where the byte goes out. Give Operator's own writes a separate IPC
method or flag (the person's keys keep plain `terminalWrite`). In main, before writing, read that
lane's descriptor synchronously; it is one file of about 600 bytes. If it says `waiting`, refuse the
write so the renderer keeps it queued. The window shrinks to Claude Code's own latency (about 20 ms
measured). This also covers any future renderer path, which the source test cannot.

### M2. The descriptor read fails open, silently

`waitingState` returns null, meaning no hold, for:

- `status: 'waiting'` with no `waitingFor`, or with a value it doesn't know;
- no descriptor matched: not written yet, socket missing, `continuedIn` not yet followed, or a
  session id that differs from the one the track follows;
- a failed directory read.

Code's fail-closed claim covers unknown **phases** in the renderer, not unknown or missing
**descriptor** states in main. If a CLI update renames a `waitingFor` value (for example to
`permission_prompt`), the hold turns off with no error and nothing in the log.

Today all 9 live descriptors on this Mac match a tracked transcript, so it works now. Three
coordinators read `status: "shell"`, which the docs don't list. It doesn't affect the hold, because
only `waiting` is read, but it shows the format moves.

**Fix:** treat `status: 'waiting'` with a missing or unknown `waitingFor` as `dialogOpen`, which holds
typing and clears when the status leaves `waiting`. Log once per lane when a live lane has no
matching descriptor. Optionally match on either `continuedIn` or `sessionId`.

### M3. Messages held on a prompt are invisible, read `sent`, and are lost on a reload

- **Invisible.** `heldForDialog` is never shown anywhere. A lane with `dialogOpen` (for example the
  person left `/model` or `/config` open on an idle coordinator) shows its normal phase on the rail,
  and only the announce log says "dialog open".
- **Reads `sent`.** The dispatch record says `sent`, and the coordinator was told "Dispatched".
  Nothing produces an undelivered verdict, because the watch starts only after the write.
- **Lost on a reload.** The held text lives only in the renderer's submit chain. Main's gate has
  already handed it over, and the dispatch id is marked seen in `localStorage`, so a reload drops it
  with no record. A prompt left open overnight plus one renderer reload loses every message held
  behind it, with the records still reading `sent`.
- **No way out.** If a descriptor ever stuck at `waiting` (a Claude Code bug), the person would see
  "waiting for approval" with no prompt in the pane. Restart is refused (`canRestartLane` requires
  `canAnnounceTo`), so the only way out is closing the lane.

**Fix direction:** show held messages on the lane (the draft-hold notice already exists). Mark the
dispatch record `held` while it waits. On reload, report held messages as undelivered, using the
existing Comms log retry rather than silence.

### M4. `asking` lanes are still typed into (Code's first omission). My view: hold them in this branch

The AskUserQuestion dialog takes Return the same way a permission prompt does. A paste plus Return
selects the highlighted option, so Operator answers the lane's question for the person. That is the
same class of harm as approving a prompt, though usually smaller.

The descriptor's `input needed` (which MCP elicitation may also produce) maps to `asking`, so Claude
Code is saying outright that it waits for the person's input, and Operator still types. Holding
costs only delay: the message waits until the question is answered, and the coordinator already gets
the stall line after 2 minutes. Holding is the safe default whatever a probe later shows.

Drop `asking` from `TYPEABLE_PHASES` and update the test that pins it. Research can still probe what
a paste does to the dialog, but the hold doesn't need to wait for that.

## Low

- **L1. The source test misses some bypasses.** `approval-gates.test.ts` counts the literal
  `terminalWrite(` per renderer file. It would not catch:
  - a new `deps.write` inside `submit-queue.ts` that skips `untilTypeable` (the count there stays 1);
  - an alias such as `const w = window.operator.terminalWrite; w(…)`;
  - any write added in main.

  The behaviour tests (11 fail when the holds are removed) cover the existing queue methods only.
  The check in main at write time (M1) would be the stronger guard. Short of that, also assert in
  the test that every `deps.write` in `submit-queue.ts` follows an `untilTypeable` or `dialogHolds`
  check.
- **L2. Which `waitingFor` value AskUserQuestion produces wasn't probed.** Research saw the
  `PermissionRequest` hook fire for AskUserQuestion and ExitPlanMode. If the descriptor reports
  `permission prompt` for them, the lane reads `approval` (held, which is good). But the
  notification and the coordinator line then say "approve AskUserQuestion" and lose the question
  text. Worth one probe.
- **L3. A dialog left open blocks memory-pressure suspension.** `suspendDecision` keeps a
  `dialogOpen` lane even under `'now'`. That is defensible, since ending the lane closes the dialog
  under the person, but it means a `/config` left open on an idle lane exempts it from memory
  pressure indefinitely.
- **L4. Possible log spam.** `readBusSessions` logs `[bus] two descriptors for session …` on every
  call, and it now runs every second. This needs a live duplicate: a crashed process whose pid was
  reused and whose socket file remained, so it should be rare. Logging once per pair is enough.
- **L5. `busy` now covers `compacting` and unknown phases.** As Code says, this only defers the
  undelivered verdict, and a stuck `compacting` has its ceiling. No regression found.

## CLI offers on an idle screen (Code's second omission)

The descriptor read `idle` while the offer Research hit was on screen, so neither `approval` nor
`dialogOpen` can see it. The riskiest Operator byte here is the **rescue CR**: a bare Return sent to
a lane whose paste did not confirm. If the paste was swallowed or the composer is empty, that Return
is exactly what accepts an offer. A paste plus CR into a non-empty composer probably submits the text
instead, but that is unproven.

This is not a blocker for this branch. I'd have Research probe two things on 2.1.337:

1. whether a bracketed paste plus CR, and a bare CR, accept such an offer;
2. whether anything (descriptor, transcript, or a stable screen string) marks an offer as shown.

## Clean

- **Identity and staleness.** Descriptors are matched by `continuedIn ?? sessionId`.
  `readBusSessions` drops dead pids and missing sockets and prefers the newest `startedAt`, so a
  crashed leftover doesn't beat a resumed lane. The 60 s rule only rejects a process that started
  well before this pty. Two sessions in one cwd can't collide (matched by session id, not cwd). A
  reused pid only matters with a leftover socket file, and then the newest-start rule applies.
- **Order of the pty override.** The descriptor is applied after the pty-activity rule, so a prompt's
  redraws can't relabel it `running`.
- **Gates and lifecycle.**
  - Auto-close keeps every phase other than `waiting` and `idle`. The phases that existed before were
    already in that set, and suspended lanes are decided before the phase checks.
  - Idle suspend and memory-pressure suspend keep `approval` (not between turns) and `dialogOpen`.
  - Retire treats `dialogOpen` as settling.
  - Restart refuses both.
- **Task lifecycle.** `running → approval → running` keeps the task open. `approval → waiting`
  (denied) closes it at the turn end, as `running → waiting` did.
- **Delivery verdicts.** No false "undelivered" while held, since the watch starts at the write. A
  lane that ends while a message is held unblocks (`holdsTyping` is false for `ended`). The write
  then goes to a dead pty and is reported undelivered.
- **Needs-you and lane alerts.** `approval` joins `asking` with the same identity rules (all
  terminal ids, the store check through `stillOwed`), the same 2 minutes, and `alertStillTrue` by
  kind. A change of kind restarts the stall. A coordinator whose prompt is denied isn't
  notified as having finished a turn.
- **Cost.** One directory read plus one small file read per descriptor per second. Measured at
  0.1 ms per read for 9 descriptors on this Mac; it scales linearly.

## Recommended

Code, on this branch:

1. **H1:** set `busy` and `blocked` from the startup snapshot, and hold a lane until its state is
   known.
2. **H2:** require a settle period before lifting a hold, and check again at the write.
3. **M4:** hold `asking`.
4. **M2:** treat an unknown or missing `waitingFor` as held, and log a lane with no matching
   descriptor.

As a follow-up, possibly the same branch:

- **M1:** a check in main at write time for Operator's writes, which also covers H1, H2 and L1.
- **M3:** a visible held mark, a `held` record outcome, and undelivered on reload.

Research:

- what a paste plus Return and a bare Return do to an AskUserQuestion dialog and to a CLI offer on
  an idle screen;
- which `waitingFor` value AskUserQuestion and ExitPlanMode produce.
