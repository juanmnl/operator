# Re-review: fixes for Review #4215 on operator/4b8840 (2026-12-17)

Review lane. Branch `operator/4b8840` @ 2936dcd against main @ b8f68d0. New since the first review (079f5a8): 5f4bb4e (M1), 7154d21 (L1), 2d97e83 (L2), f4237b1 (N3). Code's write-up: `dev/results/last-sent-boundary-fixes-2026-12-17.md` on the branch. First review: `dev/results/last-sent-boundary-review-2026-12-17.md`.

## Verdict: HOLD

The main-process work is right. M1, L1, L2 and N3 from #4215 are fixed, and the probes that showed them now pass:

| Probe | Result now |
|---|---|
| P1, restart in place | `["one","gap"]` |
| P2, five-day-old dispatch | not sent, logged as skipped, not again on the next resume |
| P3, `continued-in` | the resume sends nothing |

**R1 blocks the merge.** The new `stale` Comms record shares its id with the directive it describes. A later identical directive collides with it, and Comms actions then act on the stale row. This breaks check (2). It also happens on exactly the path the record's own note recommends ("Send it again by hand"). The fix is a few lines in the renderer.

## Checks (at 2936dcd, in a detached scratch worktree)

| Check | Result |
|---|---|
| root `npx tsc --noEmit -p .` | exit 0 |
| `electron: npm run typecheck` | exit 0 |
| `electron: npm run build:main` | done |
| `electron: npx vitest run` | 75 files, 1250 passed |
| root `npx vitest run` | 156 files, 2606 passed |

Probes Q1 to Q5 are listed under the findings. They are throwaway tests in a scratch copy, run on the branch, with Q4 and Q5 also run against main's `transcript.ts`. They were not committed.

## Findings, most severe first

### R1 (Medium, new): a `stale` record carries the directive's own id, so a re-sent identical directive collides with it

`src/renderer/lib/dispatch-outcome.ts:198` sets `id: k.id`, and `:204` sets `replyId: k.id`. `k.id` is `directiveId(sessionId, to, text)`, the same id a live directive with the same text from the same conversation gets. The skipped id is never added to the seen-lists, so such a directive passes them. The most likely way to get one is to do what the note says: ask the lane to send it again, and it repeats the line word for word.

- **Reply re-sent.** The durable guard `project.dispatches?.some((x) => x.replyId === r.id)` (`DashboardView.tsx:2120`) matches the stale record and returns. The toast "X replied to Y" still shows, but nothing is typed and nothing is recorded.
- **Coordinator dispatch re-sent.** `deliverDispatch` logs a second record with the same id (`:2488`). It then updates it with `setDispatchOutcome(project.id, id, …)`, which rewrites every record with that id (`:1851`). The stale row becomes `sent`, `launched` or `queued`. If the delivery is later found undelivered (`:1874`), the stale row becomes `undelivered`, gains Retry and Dismiss, and Retry re-delivers it. That is a Comms action re-sending a stale record.
- **Non-coordinator dispatch re-sent.** It is logged `pending-approval` with the same id. `approveDispatch` and `rejectDispatch` (`:2765`, `:2786`) use `.find((x) => x.id === id)`, which returns the stale row first. Approve requires `pending-approval`, and Dismiss requires `canDismissDispatch`, which `stale` fails. Both are silent no-ops, so the held dispatch can never be approved or declined.
- Two rows with the same id also give the Comms log two React keys `dispatch:<id>` (`comms.ts:106`).

**Fix (Code):**
- Give the stale record its own id (`stale:${k.id}` or a random UUID).
- Keep the directive id in a separate field and dedupe on that in the skipped handler (`DashboardView.tsx:3287`).
- Drop `replyId` from the stale record, or make the guard at `:2120` ignore `outcome === 'stale'`. `needsHuman` already excludes `stale` without `replyId`.
- Add a test: skipped record, then the same directive live, then approve, reject, retry and reply each act on the live row only.

### L1 (Low, pre-existing, outside M1's guarantee): a resumed lane with a `continued-in` and no stored position for the new file sends every directive after the move, of any age

`transcript.ts:930`. When the new file's lookup misses, the window falls back to `sinceMs: moveAtMs`, the time of the old move. The lookup misses on:
- the first relaunch onto this build, when nothing is stored;
- an entry evicted past 500;
- a dev instance with its own `OPERATOR_DIR`.

**Probe Q4.** No positions; old file → `continued-in` → new file holding a dispatch timestamped five days ago. Resume on the launch id: the branch sends it, and so does main. Not a regression, but it is a path by which something far older than 30 minutes reaches a lane, which check (1) asks about.

**Fix:** when the track is a resume, use `sinceMs: Math.max(moveAtMs, spawnedAtMs - REPLAY_CLOCK_SLACK_MS)`. On a live lane the move is written after the spawn, so this changes nothing there.

### L2 (Low, new): a transcript truncated or rewritten under the same path loses its new records until it grows past the stored offset

`transcript.ts:1708-1711` drops any event whose record offset is below the stored position for the same file. `sent-positions.ts:47` never moves a position back. After a truncation, `read()` re-reads from 0, and every new record below the old offset is treated as already sent.

**Probe Q5.** Send one long dispatch, then replace the file with a shorter one holding a new dispatch. The branch drops the new dispatch. Main sends it (main also re-sends the old content after a rotation; the branch prevents that).

Claude Code is not known to truncate or rewrite transcripts, hence Low.

**Fix, if wanted:** in `read()`, when `size < this.offset`, delete the stored position for `followedId()` (a `SentPositions.drop`) before the re-read. The first-read check already falls back when the file is shorter than the position.

### N1 (Nit, new): a skipped event that waits too long in the renderer gate becomes an empty error toast, and its Comms record is lost

`skipped` goes through `routed` (`index.ts:425`). If the window was closed for more than `HELD_MAX_AGE_MS` (5 min), release passes it to `onExpired`. That handler lists only dispatches and replies (`index.ts:93-97`), so a skipped-only batch broadcasts empty lists. The renderer then shows an error toast with no detail: "Lane messages arrived while the window was closed" (`DashboardView.tsx:3291-3303`). The `stale` record is never written. The `console.warn` in main is the only trace.

Skipped events also count toward `HELD_LIMIT` (200). A resume with many old directives could push real dispatches out of the gate while no renderer is ready.

**Fix:** deliver `onDirectiveSkipped` at release whatever its age (it is never typed anywhere), and leave it out of `onExpired`.

## The five questions

**(1) M1.**
- **Age limit:** past the stored position, a record is sent only if its timestamp is no earlier than spawn minus 30 min (`:796-800`). A record with no timestamp is not sent.
- **Q2:** a dispatch and a reply from five days ago, and a dispatch with no timestamp, are emitted as `skipped`, never as dispatch or reply. Deliveries and prompts from those records are suppressed too (`replaying`).
- **Records written after the spawn always fire:** with a position, a record at or past it and written after spawn minus 30 min is not replay. A record below it is one an earlier track read and stored, and a new process's records are appended past any such position. The one exception is a truncated file (L2).
- **Other paths:** the fallback window (no position) and the adoption window (`poll`) are unchanged and bounded by the spawn and the switch time. The move window is not bounded (L1, pre-existing).
- **Logged once:** the skipped event's read mark is stored when it goes out, so the next resume reads it as replay (Q2 run 3: nothing). The renderer also dedupes on the id (`:3287`), which will need the separate field from R1.
- Inherent to a time bound and acceptable: an outside session that ended less than 30 minutes before the resume is still sent.

**(2) The `stale` Comms record.**
- **Controls:** none. `needsHuman` is false because `stale` is not in `NEEDS_HUMAN`. `canDismissDispatch` is false. CommsLog draws Approve, Retry and Route only for `needsHuman` rows.
- **Brakes:** `evaluateDelivery` reads `deliveryStateRef`, not records.
- **Needs-you signals and held counts:** `waitingCounts` uses `needsHuman`, and `heldDeliveriesFor` uses `HELD_OUTCOMES`, which excludes `stale`. Nothing counts it.
- **Notifications:** the handler writes the record only, with no toast and no notification (the gate expiry in N1 is the exception).
- **Re-sent by a Comms action:** yes, through the id collision in R1. Without a collision, nothing re-sends it: `reportUndelivered`, `flipHeld` and `settleUnreturnedHeld` all filter on other outcomes.

**(3) L1 fix: the drop at emit and `set` never moving back.**
- **Two tracks on one file:** the drop compares each event's record offset with the position stored for the same id and file. A track stores read marks only for what it read, and each record it read was either sent by it, or was replay or skipped for it. A later track judges the same record no more generously: its spawn is later, and its stored position is at or past the earlier one. Q1 confirms no drop and no repeat.
- **A position stored by another conversation:** the position is keyed by the followed id and checked against the file path, so another conversation's entry cannot match.
- **A truncated or rewritten file:** new records are dropped (L2).
- **`set` never moving back:** safe for rotation to a new path, because a different `file` overwrites. It is unsafe after truncation at the same path (L2).
- **The order of filter and store:** in `tickTrack` the filter runs before the store (`:1708-1721`), so a track never drops its own events against the position it is about to store.

**(4) L2 fix: positions across a move, `/clear`, and a resume with `resumeInto`.**
- **Move:** `readMarks.set(followedId(), …)` runs before the move block (`:914`), so the old file's last read is stored under the old id at the next emit. The new file is read under the moved id and stored under it. On a launch-id resume, the old file is judged by its own position, and the move looks up the moved id's position for the new file (`:930`). Q3: nothing is sent again.
- **`/clear` and `/resume` adoption:** the old id's marks stay in `readMarks` until the next emit stores them. The new id's are added on its first read. `poll` keeps its time window and does not look up a stored position, which is main's behaviour.
- **`resumeInto`:** the constructor's lookup is `followedId()`, which is `resumeInto`. Writes use the same id.

**(5) Renderer and preload.** The renderer adds one `useEffect` (`DashboardView.tsx:3283-3289`). It calls `logDispatch` only: no `submitQueue`, no pty write, no `terminalWrite` and no gate call. The preload is generic over `SPEC`, and `onDirectiveSkipped` is added there as an event (`operator-api.ts`). `write-gate.ts`, `renderer-gate.ts`, the submit queue and the preload source are not in the diff. The write gate and the submit queue are untouched.

**f4237b1 (N3).** Correct. An ended dirty track now builds its session inside the per-lane try (`:1663-1671`), and `dirty = false` is still set before `toSession`.

## Recommendations (for the coordinator to assign)

- Code: R1, a separate id for the stale record, the `replyId` guard, and a collision test. This is the merge blocker.
- Code, the same pass or a follow-up: L1, the `Math.max` on a resumed lane's move window. N1, skipped events exempt from gate expiry. L2 is optional: drop the stored position on a truncation.

Not verified: no GUI run, no real relaunch, crash or `continued-in` on this build.
