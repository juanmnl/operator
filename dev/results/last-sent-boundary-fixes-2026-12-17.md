# Last-sent boundary: fixes for Review #4215 (2026-12-17)

Code lane. Branch `operator/4b8840`, on top of 079f5a8. This fixes M1, L1, L2 and N3 from `dev/results/last-sent-boundary-review-2026-12-17.md`. Not merged and not pushed.

## Commits

| Commit | Item | Change |
|---|---|---|
| 5f4bb4e | M1 | Past the stored position, a record is sent only if it was written at most 30 minutes before the spawn. Older ones, and ones with no timestamp, are shown in the Comms log as `stale`. |
| 7154d21 | L1 | The stored position is read at the track's first read. At emit, any event whose record is below the live stored position is dropped. |
| 2d97e83 | L2 | At a `continued-in` move, the old file's position is stored. The new file's boundary is the moved id's stored position. |
| f4237b1 | N3 | An ended lane's session is built inside the per-lane try. |

### 5f4bb4e: M1

- `UNSENT_MAX_AGE_MS = 30 * 60_000` in `electron/src/main/transcript.ts` is the one named constant.
- `Track.isReplay` with a stored position works as follows:
  - Records below the position replay silently.
  - Records past it fire if their timestamp is at or after `spawnedAtMs - UNSENT_MAX_AGE_MS`. This includes everything the new process writes.
  - Records past it with an older timestamp, or with none, do not fire. This covers dispatches, replies, deliveries and prompts.
- Each skipped dispatch or reply becomes a `SkippedEvent`. It carries the id the event would have had, the kind, the target as written, `writtenAt`, `ageMs` (absent when there is no timestamp) and `limitMs`. Skipped deliveries and prompts are dropped without a report.
- Main logs one console line per skipped item and sends it as `onDirectiveSkipped` through the renderer gate (`routed`). It is held until the tabs are back, like a dispatch.
- The renderer's `skippedDirectiveRecord` (`src/renderer/lib/dispatch-outcome.ts`) writes a Comms log record with the new outcome `stale`. The record is built like this:
  - The chip reads "not sent · too old when found" (warn).
  - The note names the age, the sender (the lane's role id) and the target, and says to send it again by hand if it still applies.
  - A reply carries `replyId`.
- The record is terminal. `needsHuman` is false and it cannot be dismissed, so it gets no Approve, Retry or Route control.
- The listener skips an id the project's log already holds.
- Nothing skipped is typed into a lane.
- A usage limit hit before the spawn still does not carry over. `isStale` now measures from `spawnedAtMs`.

### 7154d21: L1

- `Track` takes `sentOf` (a lookup) in place of a position snapshot. A resumed track looks up `followedId()` when its file is first read.
- Each pending dispatch, reply, delivery and skipped item is held as `Marked<T>`, which records the id the file was read under, the file and the record's offset. The prompt keeps `promptMark`.
- At emit, an event is dropped when the live `sent.get(key)` names the same file at a larger offset. This check runs before the track stores its own position.
- `SentPositions.set` never moves a position back for the same file.

### 2d97e83: L2

- `read()` records `readMarks[followedId()] = { file, offset }` before a move clears `file`. When events go out, `tickTrack` stores every mark.
- At a move, the replay window gets `lookup: <moved id>`. On the new file's first read, that id's stored position becomes the boundary when it is for that file. Otherwise the window stays on the move's time, as before.
- In the P3 probe, the re-send of the moved file's d2 was already caught by L1's check at emit. Without L2, the test fails on d1.

### f4237b1: N3

`tick` skips `ended && !dirty`. Inside the try, it either builds the ended track's session once or runs `tickTrack`.

## Tests (each fails without its fix; checked by reverting only the source files of that commit)

| Test | File | Without the fix |
|---|---|---|
| P2: "past the stored position, only what was written within the limit before the spawn is sent; the rest is reported" | `transcript-follow-process.test.ts` | The 5-day-old dispatch, reply and prompt fired. |
| Renderer record: age, sender, target, no controls, unknown age | `src/renderer/lib/dispatch-outcome.test.ts` | New function; fails to import without the commit. |
| P1: "a restart in place sends the records between the last tick and the restart once" | `transcript-follow-process.test.ts` | `['one','gap','gap']` |
| L1 emit check: "a track that sends a record another track on the same conversation already sent drops it" | `transcript-follow-process.test.ts` | `['one','gap','gap']` |
| P3: "a resume after a continued-in move sends nothing either file already sent" | `transcript-follow-process.test.ts` | `['d1 just before the move']` |
| N3: "a throw while sending that ended lane costs only that lane" | `transcript-stuck-tick.test.ts` | The tick rejected with "bad session". |

## Checks (at f4237b1)

| Check | Result |
|---|---|
| root `npx tsc --noEmit -p .` | exit 0 |
| `electron: npm run typecheck` | exit 0 |
| `electron: npm run build:main` | done (`out/main/index.cjs`) |
| `electron: npx vitest run` | 75 files, 1250 passed (1245 before, plus 5) |
| root `npx vitest run` | 156 files, 2606 passed (2604 before, plus 2) |

## Not verified

- No GUI run, no live lanes, no real relaunch or crash. The `stale` Comms log row has not been seen on screen. `CommsLog.tsx` was not changed; it draws the chip and note from `chipForOutcome` and the record.
- The first relaunch onto this build has no stored positions, so it uses the spawn-time window. Nothing from before it is sent or reported.
- N2 from the review still stands. "Sent" means handed to the event emitter. An event still queued in `routed` when main crashes is lost, and the stored position counts it as sent. Main has the same loss today.
- N1 was not changed: an unreadable `transcript-sent.json` starts empty, with no log line.
- The 30-minute limit is the coordinator's choice in the brief and was not measured against real quit or crash gaps.
