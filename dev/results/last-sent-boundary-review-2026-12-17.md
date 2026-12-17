# Review: last-sent boundary, ended lane after a left-behind tick, monotonic watchdog clock (2026-12-17)

Review lane. Branch `operator/4b8840` @ 079f5a8 against main @ b8f68d0. Commits 5eded35 (L-a), dcea98a (L-b), e1ae7ed (nit). Code's write-up: `dev/results/last-sent-boundary-and-ended-lane-2026-12-17.md` on the branch.

## Verdict: HOLD

dcea98a and e1ae7ed are correct and could merge alone. 5eded35 does what its test says, but it removes the only age limit on directives. After a resume, an OPERATOR-DISPATCH or OPERATOR-REPLY of any age that no run sent is now delivered. Nothing downstream can stop it: a dispatch event carries no timestamp, and both seen-lists only catch ids that were sent before. Two smaller defects also add double-sends that main does not have. All three were reproduced with probe tests (below). M1 needs a decision and a small change before merge. L1 and L2 are cheap to fix in the same pass.

## Checks (at 079f5a8, in a detached scratch worktree)

| Check | Result |
|---|---|
| root `npx tsc --noEmit -p .` | exit 0 |
| `electron: npm run typecheck` | exit 0 |
| `electron: npm run build:main` | done, `out/main/index.cjs` 1.3 MB |
| `electron: npx vitest run` | 75 files, 1245 passed |
| root `npx vitest run` | 156 files, 2604 passed |

Probe tests: three extra cases in a scratch copy of `transcript-follow-process.test.ts`, run on the branch and again with main's `transcript.ts` swapped in. They were not committed. The results are in each finding.

## Findings, most severe first

### M1 (Medium, new): unsent directives fire at the resume however old they are

`electron/src/main/transcript.ts:567`, `:761` (`if (r.byOffset) return offset < r.belowOffset`). With a stored position, every record past it is judged "not replay" whatever its timestamp. That includes directives (`:1270`), replies, deliveries and the last prompt. There is no age limit anywhere on the path:

- `DispatchEvent` has no timestamp (`:1272`), so the renderer cannot age-check it.
- The renderer's dispatch handler (`src/renderer/views/DashboardView.tsx:2703`) only checks the localStorage seen-list. A coordinator's dispatch then goes straight to `deliverDispatchRef` (`:2757`), which puts the task into the target lane.
- The reply handler checks the seen-list and the durable `replyId` record (`:2120`), then `evaluateDelivery` types it into the addressee's pty. The brakes count hops and rate. They do not look at age.

**Probe P2.** Run 1 sends a dispatch, and its position is stored. A prompt, an `OPERATOR-DISPATCH [code]` and an `OPERATOR-REPLY [operator]` are then appended with a timestamp five days old. Run 2 resumes on the launch id and emits `{"dispatch":["five days old"],"reply":["five days old"],"prompt":["<5 days ago>"]}`. On main the same probe emits nothing.

**How unsent records get there (none needs a bug):**
1. The conversation was continued outside Operator. `claude -c` in the repo root continues the most recent conversation in that directory, which is often the coordinator's or Review's. `claude --resume <id>` does the same for any lane. The model keeps writing directive lines because the history shows them. When Operator next resumes the lane, every line from that outside session is delivered.
2. A dev instance with its own `OPERATOR_DIR` resumed the same conversation and delivered its directives. Its `transcript-sent.json` and its localStorage seen-list are both separate from the installed app's. When the installed app resumes the lane, it delivers them a second time.
3. A long reader outage, such as the 8.5 h of 2026-12-17. Recovering those directives is the stated goal, but after hours a coordinator's dispatch may already have been handled by hand.
4. Running an older build (0.31.1 or earlier) for a while and then this one again. The stored positions are stale, and everything since is "unsent".

**Consequence:** for a coordinator lane, a days-old task goes into a worker lane and starts work. For any other lane, the dispatch is held for approval with a toast, and the lane is told its old task was held. A reply is typed into the addressee as if it were new.

**Recommended fix (Code), one of:**
- (a) Bound by time. Treat a record past the position as unsent only if it was written within N minutes before this spawn (10 to 15 min covers the "last seconds before a quit or crash" case). Replay older ones silently and log one line naming what was skipped.
- (b) Bound by the previous run. Store the wall time of the last tick that read the lane (or use last-run.json's heartbeat). Fire only records written no later than that time plus slack. Records written after Operator stopped reading were not written under Operator.

Either way, put older unsent directives in the Comms log as "found unsent after a relaunch, not delivered" so the user can still act on them. Which bound to use is the coordinator's call.

### L1 (Low, new): restart in place sends the gap twice

`transcript.ts:1441` reads the position once, at `register`. `restartLane` (`DashboardView.tsx:4504-4508`) kills the pty and spawns the replacement at once, so the new track is registered before the tick that finds the old track dead. That last tick of the old track reads the records written since the previous tick, emits them, and stores a newer position. The new track still holds the older snapshot, so it emits the same records again.

**Probe P1.** One Transcript. Tick, append a dispatch timestamped 5 s ago, register the resumed track, then tick with the old track dead. Branch: `["one","gap","gap"]`. Main: `["one","gap"]`. Main also sends the gap twice when the gap is within the 1 s slack. The branch extends that to a gap of any length.

**Mitigation in place:** the renderer seen-list (dispatch and reply) and the `replyId` record (reply) catch an exact repeat, so a double delivery needs a seen-list miss. Prompt and delivery events have no such guard, but a repeated one does no harm (`cancelReleasesBefore` with the same `at`, and the renderer consumes each pending delivery once).

**Fix:** read the stored position at the track's first read instead of at `register`. Also give each pending event its record offset, and at emit time drop any event whose offset is below the live `sent.get(followedId())` for the same file. The second part covers any two tracks on one conversation, whatever their order.

### L2 (Low, new): a `continued-in` move re-sends the last chunk of the old file; the moved file's position is written but never read

- `transcript.ts:873`: the read that crosses a `continued-in` record sets `file = null` in the same call. `tickTrack` (`:1645`) requires `t.file`, so the events from that read are emitted with no position stored. The old id keeps the position from before them.
- The key is written as `followedId()`, which after a move is the moved id. A move is not an adoption, so `resumeTarget()` is undefined and a restart resumes the launch id. `register` then reads `resumeInto ?? claudeSessionId`, which is the launch id. The moved id's position is never used.
- On that resume, the old file is judged by the stale launch-id position, so the last chunk before the move fires again. The `continued-in` record then sets the window to `moveAtMs` (`:876`), so every record after the old move in the new file fires again. The second part is **pre-existing** on main.

**Probe P3.** Run 1 sends d0, then d1 and the move, then d2 in the moved file. A resume on the launch id sends `["d1 just before the move","d2 in the moved file"]` on the branch and `["d2 in the moved file"]` on main. The `continued-in` record has been seen once on this machine (2026-11-18), and the seen-lists catch exact repeats, hence Low.

**Fix (Code):** store the old file's position before `read()` drops `file` (keep the file and offset that were read, and store them under the old id). At the move, look up `sent.get(moveTo)` and, if it is for the new file, use it as a `byOffset` boundary there in place of `moveAtMs`. This also fixes the pre-existing re-send of the moved file.

### N1 (Nit): a failed write is safe; an unreadable file wipes every position

`sent-positions.ts:47-59`. A write that throws leaves the in-memory map ahead of the file. It is logged once and retried on the next emit. The next run then re-sends from an older position, which the seen-lists catch. There is no `fsync`, so a power loss can leave an empty or old file. The constructor (`:33`) then starts empty, and the first `set` overwrites the file with one entry. Every other conversation falls back to its spawn time, which is today's behaviour. Acceptable as it is. Worth one log line when the file exists but does not parse.

### N2 (Nit): "sent" means given to the event emitter, not acted on

The window the write-up names, a crash between the synchronous write and the emit, is microseconds: nothing awaits between `:1647` and `:1651`. The real loss window is later. Main hands the event to `routed.send`, and the renderer acts on it asynchronously. A main crash with events still queued in `routed` loses them, and the position says they were sent. On main those events are lost in the same case (spawn-time window), so this is not a regression. The write-up should not claim more than this.

### N3 (Nit, dcea98a): `toSession` for an ended track runs outside the per-lane try

`transcript.ts:1602-1604`. If `toSession` threw for an ended track, `tick` would reject (the timer `void`s it) and every other lane's change in that tick would be lost. The other lanes' `dirty` was already cleared at `:1742`, so those changes would not be sent again until the next change. `dirty = false` is set before the call, so this would happen once, not every tick. `toSession` is pure, so this is unlikely. Moving the push inside the try costs nothing.

## The seven questions

**(1) Twice or dropped across quit, crash, wake, restart in place, `continued-in`, `/clear`, `resumeInto`.**
- **Quit and crash:** checked. Nothing is sent twice. Records past the position fire once, or are lost if the crash falls between the write and the renderer acting (N2).
- **Wake:** no change. Tracks survive a sleep, and e1ae7ed keeps a long read from being called hung.
- **Restart in place:** double-send (L1).
- **`continued-in`:** double-send. The written and read keys do not match (L2).
- **`/clear` and `/resume` adoption** (`poll` sets `adopted = true`): consistent. Positions are written under the adopted id with its file. `resumeTarget()` returns that id, and `register` reads the same key with `resumeInto`. `/resume` back to the launch id sets `continuedIn = null`, so the written key, `resumeTarget()` (undefined) and the read key are all the launch id.
- **Adoption after `ADOPT_DRAIN_POLLS` with the old file still growing:** that tick emits old-file events but stores under the new id. Only a later `/resume` back to the old id would send them again, and the seen-lists catch it. Not ranked.
- **Drops:** none found beyond N2. Records with no events are not stored, and a later run re-reads them and again finds no events.

**(2) Early return before `caughtUp`, and a crash between the write and the emit.** Correct. Events held by `:1639` stay in `pending*`, the offset advances and no position is stored. After a quit, the next run reads from the older position, finds them again and sends them once. A dead lane is not held (`alive &&`). For a crash between the write and the emit, see N2: the documented window is negligible, and the real loss is after the emit.

**(3) Age limit.** There is none (M1). A days-old OPERATOR-DISPATCH from the coordinator is delivered as a new task. From any other lane it is held for approval with a toast. A days-old OPERATOR-REPLY is typed into the addressee's pty, subject only to the hop and rate brakes.

**(4) Cost and write failure.** Measured on this Mac: 500 entries are 101 KB of JSON, and `mkdirSync` + `stringify` + `writeFileSync` + `renameSync` take 0.25 ms per write (200-write average). There is one write per lane per emitting tick, and `set` skips an unchanged position. 15 lanes all emitting in one tick would be about 4 ms of main. Not a concern. For write failure, see N1.

**(5) File check (same path, size >= offset).** Correct for truncation (shorter file, fallback) and for another path (fallback). Rotation to a new path also falls back, which is safe. A file rewritten in place to the same length or longer passes with a stale offset, as Code notes. A line that straddles the offset is judged by its start, so it counts as replay. Nothing breaks, but records may fire or be skipped wrongly. Claude Code is not known to rewrite transcripts. The check is deferred correctly while the file is not found yet. `poll` adoption and the move replace `replay` outright, so the stored `file` cannot leak into another file.

**(6) `isStale` and `usageLimitAt`.** Correct. Without `byOffset` it equals `replaying`, so main's behaviour is unchanged. With `byOffset`, a rate-limit record past the position but older than the spawn minus 1 s does not set `usageLimitAt`, and it still clears an earlier value (`:1207-1208`). `replaying` still gates directives, deliveries and prompts, and nothing else reads `replaying` for state. One edge, the same as main: a rate limit the old process wrote less than 1 s before the spawn counts as the new process's.

**(7) dcea98a.** Correct. In the normal path, the tick that ends a lane sets `dirty` at `:1657` and clears it at `:1742` when it pushes, so the next tick finds `ended && !dirty` and skips. A lane that ended inside a left-behind tick has `dirty` set again by `:1625` and is sent exactly once by `:1603`. The stuck-tick handler does not touch ended tracks (`:1558`), and `sawOwn` and `noteGateRead` are guarded by `!ended`. Nothing else sets `dirty` on an ended track, so it is not re-sent every tick. The new test fails without the change, per Code; I did not re-run that revert. See N3 for the one throw path.

**e1ae7ed.** Correct. Only `start()` uses the default, and every test passes `now` explicitly, so the two clocks are never mixed. `running.startedAt` is read nowhere else.

## Recommendations (for the coordinator to assign)

- Code: M1, an age bound (option a or b) plus a Comms log entry for unsent directives that are skipped. This is the merge blocker.
- Code: L1, read the position at the first read and drop events below the live stored offset. L2, store the old file's position at the move and use `sent.get(moveTo)` for the new file. Add P1 to P3 as tests.
- Optional: split dcea98a and e1ae7ed out and merge them now. Both are independent of 5eded35.

Not verified: no GUI run, no real relaunch or crash, `performance.now()` across a real sleep not measured.
