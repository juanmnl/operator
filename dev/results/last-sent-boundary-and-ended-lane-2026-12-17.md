# Last-sent boundary, ended lane after a left-behind tick, monotonic watchdog clock (2026-12-17)

Code lane. Branch `operator/4b8840`, from main @ b8f68d0. This fixes the three open items from Review #4211 (`dev/results/replay-window-and-tick-watchdog-review-2026-12-17.md`). Not merged and not pushed.

## Commits

| Commit | Item | Change |
|---|---|---|
| 5eded35 | L-a | A resumed lane's replay boundary is the conversation's stored last-sent position. |
| dcea98a | L-b | An ended track that is still dirty is sent once. |
| e1ae7ed | nit | The watchdog measures a tick's age with `performance.now()`. |

### 5eded35: L-a, the stored last-sent position

- New `electron/src/main/sent-positions.ts`. It maps each conversation id to `{ file, offset }`, where `offset` is the byte position past the last record whose events were sent. Main keeps the map in `~/.operator/transcript-sent.json` (`index.ts` passes the store to `new Transcript(...)`). The map holds at most 500 conversations; the oldest written is dropped first.
- `Transcript.tickTrack` records the position (`followedId()`, `t.file`, `t.offset`) before it emits any dispatch, reply, delivery or prompt event. The write is synchronous (temp file and rename). If the app crashes between the write and the emit, those events are lost. They are never sent twice, which is the property the brief asked for.
- `Transcript.register` passes the stored position for `resumeInto ?? claudeSessionId` to a resumed track only. With a position, the replay window judges records by offset alone (`byOffset`): records before the offset are replayed without events, and records after it fire once, whenever they were written.
- Fallback to the spawn-time window happens in three cases: no position is stored, the found file is a different path, or the file is shorter than the stored offset. The file check runs on the track's first read.
- A usage limit from a record before the spawn still does not set `usageLimitAt`, even when that record is past the stored offset. Ending the old process cancelled that wait (review, clean list (a)). This uses a separate `stale` flag; the other replay-muted events use `replaying`.
- No position is stored after a `continued-in` move until the new file is found. A resume at that moment falls back to the spawn time.

### dcea98a: L-b

In `tick`, a track with `inTick` set is skipped first. After that, an ended track is sent once if it is dirty and skipped otherwise. In the normal path, the tick that ends a lane also clears `dirty`, so that path does not change.

### e1ae7ed: nit

`nextTick(opts, now = performance.now())`. Tests still pass `now` explicitly.

## Tests (each fails without its fix; checked by reverting only `transcript.ts`)

- `transcript-follow-process.test.ts`, "a relaunch sends once what the last run read and never sent, and nothing it sent (review #4211 L-a)". Run 1 sends a directive. A directive, a reply and a usage limit are appended afterwards and never read. Run 2 builds a new store from the same file, resumes, and sends exactly the unsent directive and reply. `usageLimitAt` stays unset. Run 3 sends nothing. Without the fix, run 2 sent nothing.
- Same file, "a stored position past the end of the file is not this file's: the spawn time is the boundary". This guards the fallback and passes with or without the fix.
- `transcript-stuck-tick.test.ts`, "a lane that ends inside the tick that was left behind is sent as ended once". Without the fix: `expected 'active' to be 'ended'`.
- Same file, "the wall clock jumping, as across a sleep, does not read as a hung tick". `Date.now` jumps 2 h while a tick hangs. Without the fix, a second tick started and the watchdog line was logged.

## Checks (at e1ae7ed)

| Check | Result |
|---|---|
| root `npx tsc --noEmit -p .` | exit 0 |
| `electron: npm run typecheck` | exit 0 |
| `electron: npm run build:main` | done (`out/main/index.cjs`) |
| `electron: npx vitest run` | 75 files, 1245 passed (1241 before, plus 4 new) |
| root `npx vitest run` | 156 files, 2604 passed |

## Not verified

- No GUI run and no live lanes. The stored file was never written by a real app run, and no real relaunch or crash was tested.
- The first relaunch onto this build has no stored positions, so every resume falls back to the spawn time. The three mantel Code replies from 0.31.0 (14:33, 15:23, 16:07Z) are still dropped by that relaunch. This fix applies from the run after it.
- A transcript rewritten in place to the same length or longer would pass the file check with a stale offset. Claude Code is not known to do this, and no check covers it.
- `performance.now()` excluding sleep on macOS is taken from the review and Node's libuv clock. It was not measured across a real sleep.
