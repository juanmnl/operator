# Review 2: approval state fixes, operator/dd39c0...operator/f160c0 (2026-12-07)

Review lane. Fixes only: 12 commits, 5d3be91..b1b00fc. The merge candidate is f160c0 against main
@ f0e28a4. Read in a temporary worktree, since removed.

## Verdict: MERGE

Every finding from the first review is closed or answered. Nothing below lets Operator type into an
open prompt that a check could have caught. N1 is inherited from main and needs a probe before
anyone changes code. N2 and N3 are small follow-ups.

## Checks (f160c0)

| Check | Result |
|---|---|
| `electron: npm run typecheck` | exit 0 |
| root `npx tsc --noEmit -p tsconfig.json` | exit 0 |
| renderer `npx vitest run` | 147 files, 2416 passed |
| `electron: npx vitest run` | 68 files, 1130 passed |

## The first review's findings

| Finding | Status | Checked |
|---|---|---|
| H1 reload | **Closed** | The snapshot now calls `tellQueue` for every lane no update has described yet. `holdUntilKnown` holds a lane until `blocked` has been called once for it. The exit handler releases a lane that ends before its first update, so its messages reach main, which answers `gone`. |
| H2 flap | **Closed** | Renderer: `blocked(false)` stamps `clearedAt`, and `holds()` stays true for `DIALOG_SETTLE_MS` (1.5 s). Main: `lastWaitingAt` is set by every tick and by every gate read that sees `waiting`; the gate refuses for `WAITING_SETTLE_MS` (1.5 s). A lane that keeps flapping is held for as long as it flaps, which is correct. There is no deadlock: each hold is a 250 ms poll on that lane's own chain. |
| M1 write-time gate | **Closed** | `submitQueue`'s only `deps.write` is inside `put` and goes to `terminalSubmitWrite`. Main reads the lane's descriptor synchronously: the hinted pid's file first, else a folder scan. Remaining plain `terminalWrite` callers: TerminalPane (×3) and the window drop, which are the person's input; `interrupt.ts`, which has no callers; and the dev bench in `electron/src/renderer/bench.tsx`, which writes to its own shells. |
| M2 fail-open | **Closed** | `waiting` with a missing or unknown `waitingFor` now reads as `dialogOpen`. A status the gate doesn't know is held. A descriptor that disappears after being seen is held. Matching tries `continuedIn`, then the launch id. A lane with no descriptor is logged after 30 s. The exception is the never-seen case, N1. |
| M3 visibility | **Closed** | A prompt hold marks the record `held` (reason `prompt`), the pane notice gives the reason, and the dispatcher gets one note. **My "lost on a reload" was wrong:** main's ledger (`lane-holds.ts`, from 2026-10-24) keeps each submission owed from enqueue until it is written, and `take()` hands it to the next renderer, which resubmits it. With H1 in place it is then held until the lane's state is known. |
| M4 `asking` | **Closed** | Dropped from `TYPEABLE_PHASES`. Research's probe shows this was needed: a paste plus Return was submitted as the person's answer. |
| L1 source test | **Closed** for the renderer: exactly one `deps.write`, each `put` follows a hold check, and no write method is aliased. Main writes are now gated in main, so a test of renderer sources no longer has to cover them. |
| L4 log spam | **Closed** (once per pid pair). |

## Questions in the brief

1. **Retries and starvation.**
   - A refused write writes nothing (`gateVerdict` runs before `d.write`).
   - `heldInMain` sleeps 250 ms, then the whole hold loop runs again: draft, dialog, gap, `onlyIf`
     and divert.
   - No tight loop. Each lane has its own chain, so one held lane delays no other.
   - Main logs a refusal once per lane and reason.
   - The synchronous read costs about 0.1 ms. The failure modes are an unreadable folder (held,
     logged once) and a missing folder (treated as "no descriptor").
2. **Order and duplicates.**
   - A held write is retried as the same single write. Images and text are now one write, so the
     gate passes or holds them together.
   - Nothing is reordered: a message waits at the head of its lane's chain.
3. **Rescue Return removed.**
   - The chain still waits up to the old horizon (30 s) for the turn, then moves on, so it can't
     stall.
   - `watchDelivery` reports an unconfirmed message as undelivered. While the lane is busy it waits
     without limit, as before; nothing else depended on the rescue. The side effect is N3.
4. **`pasted_content`.** `normalizeTurn` strips the tags on both sides of the comparison, so two
   messages that differ only by tags compare equal, and nothing else changes.
   - Nested or repeated wrappers are all stripped.
   - User text that contains the tag is stripped in our text too.
   - `looksTruncated` only needs a trailing `…` and half the cap, so the stripped tag length doesn't
     matter.
   - I found no case where this yields a false "delivered".
5. **`asking` and the coordinator.**
   - A worker asks a question. The coordinator's reply to it is held and marked `held`, and the
     coordinator gets one note: "is waiting on a question only the user can answer… Do not send it
     again."
   - The user answers in the pane. The lane reads typeable for 1.5 s, then the reply is written
     once, and the ledger settles it.
   - No deadlock: the note goes into the coordinator's own chain, not the worker's.
6. **Restart while held.** See N2. It never types into the resumed lane before that lane's state is
   known: moved messages go through `submit(next.id)`, which `holdUntilKnown` holds.
7. **Ledger.** Verified as above. The only duplicate window is N4.
8. **The held note.**
   - At most one per hold episode of the target lane (`heldToldRef`, cleared when a held entry is
     written).
   - Sent only when the target's session says `holdsTyping`.
   - Matched to a dispatch record by `text.endsWith(d.task)`. A note held on a dispatcher that is
     itself at a prompt matches no record, so it can't recurse.
   - It can't flood: the number of notes is bounded by the number of dispatches.

## Follow-ups

### N1 (Medium, inherited from main): the gate writes to a lane whose descriptor it has never seen, including one that is only late at launch

`gateVerdict` returns `ok` when there is no descriptor and `descriptorSeen` is false. That rule is
there for older CLIs.

A new lane emits a session on the first tick (its `lastPhase` starts empty), so `holdUntilKnown`
lifts at once. `laneReady` then types a second message 4 s after the session is seen, and in any
case after 15 s. If Claude Code shows a startup dialog before it writes its descriptor, such as
workspace trust or approving a project's `.mcp.json` servers, that message and its Return go into
the dialog. This contradicts the stated rule "when Operator cannot tell, it holds".

**Fix direction:** also hold while `descriptorSeen` is false and the lane is younger than about 60 s.
The tailer already logs a missing descriptor at 30 s; after that, write, for the old-CLI case.

**Research first:** whether 2.1.339 writes the descriptor (with `dialog open`) before or during those
startup dialogs. If it does, N1 is moot.

### N2 (Low): "Restart — resume this conversation" moves less than it says, and can be offered mid-turn

- **Most held messages are not moved.** A message held on a prompt the renderer knows about is
  parked in `untilTypeable`, whose loop checks `holds(id)` and never `diverted`. After the kill, the
  exit handler clears `blocked`, the 1.5 s settle runs, and by then `spawnInPlace` has usually
  returned and `divert` has been cleared. The message then goes to the old id, main answers `gone`,
  and it is reported undelivered after the confirmation window. It is not lost and not duplicated,
  but it is not moved either. Only messages waiting in `heldInMain` (a hold only main saw) are moved.
  **Fix:** end `untilTypeable` early when the id is diverted, or have `divert` wake it.
- **It can be offered while the lane is mid-turn.** The item shows whenever
  `heldForDialog(id) > 0`. That includes the 1.5 s settle right after an approval (the lane is
  running the approved tool) and main-only holds such as `no-descriptor` or `read-failed` while the
  lane works normally. The armed confirm then kills a running turn. **Fix:** offer it only when the
  session itself `holdsTyping`, or say in the confirm that it ends the current turn.
- A moved message keeps its text but drops its `images`. A composer message with attachments would
  arrive without them, with no notice. Rare; worth a line in the undelivered or moved note.

### N3 (Low): with the rescue gone, a stranded paste can merge into the next message

The rescue existed because pastes split under load (2026-10, a 203-character dispatch). Now an
unconfirmed paste that is still sitting in the composer is reported undelivered. The next Operator
message, about 30 s later, is pasted after it, and its Return submits both as one turn. Nothing marks
the composer as holding text, because the draft flag tracks the person's keys only.

**Fix direction:** when a submission ends unconfirmed, mark the lane's composer as possibly holding
text, so the draft hold applies to what follows and the person sees the notice. Research never
observed a stranded paste, so this is low.

### N4 (Low): a short duplicate window around a reload

The ledger is settled by a separate renderer IPC after `terminalSubmitWrite` resolves. If the
renderer dies between main's write and the settle arriving (a few milliseconds), the next renderer
resubmits a message that was already typed. Main could settle the ledger entry itself when the gate
writes, if the write carried the entry's key.

### N5 (Low): a rejected `terminalSubmitWrite` drops the message silently

If the invoke rejects (main throws), the chain's `.catch` calls `written()`, which settles the ledger
and returns false with no undelivered report. Earlier, a synchronous `write` throwing had the same
outcome, but the async IPC now gives it more ways to happen. Report it as undelivered instead.

## Recommended

- Merge f160c0.
- **Research:** whether a descriptor exists during startup dialogs (N1).
- **Code, follow-up:**
  - N1, the age bound, if the probe finds no descriptor during startup dialogs;
  - N2, divert waking `untilTypeable`, and offering Restart only on a visible hold;
  - N3 and N5, small.
