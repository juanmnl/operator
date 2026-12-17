# Third review: operator/4b8840 @ 5f25dbf (2026-12-17)

Review lane. This covers the whole branch `operator/4b8840` @ 5f25dbf against main @ b8f68d0. New since the second review (2936dcd):

- 9d6d3dd: R1
- 527ee22: L1
- 114f89d: L2
- 104d900: N1

Code's write-up is `dev/results/last-sent-boundary-fixes-2-2026-12-17.md` on the branch. Earlier reviews: `last-sent-boundary-review-2026-12-17.md` (#4215) and `last-sent-boundary-rereview-2026-12-17.md` (#4218).

## Verdict: MERGE

R1, L1, L2 and N1 from #4218 are fixed. I found no new defect at Medium or above. The findings below are nits and limits that hold on main as well. The last section lists what is still unverified for the whole branch.

## Checks (at 5f25dbf, in a detached scratch worktree)

| Check | Result |
|---|---|
| root `npx tsc --noEmit -p .` | exit 0 |
| `electron: npm run typecheck` | exit 0 |
| `electron: npm run build:main` | done |
| `electron: npx vitest run` | 75 files, 1254 passed |
| root `npx vitest run` | 156 files, 2610 passed |

These counts include Code's new tests: Q4, Q5, the three collision cases, the skip dedupe, and the gate exemption.

## The five questions

### (1) R1: every lookup by id or `replyId`, a stale record never matched, an old log still loads, the three collisions

**Every lookup.** I searched the renderer, shared and main for reads of `project.dispatches` and of `.id ===` and `replyId` on records. Those that look up a Comms record by id or reply id all go through the helpers now:

- `setDispatchOutcome` → `withOutcome` (`DashboardView.tsx:1851`)
- the reply guard → `replyRecorded` (`:2120`)
- `approveDispatch`, `rejectDispatch`, `retryDispatch`, `assignDispatch` → `findDispatch` (`:2767`, `:2788`, `:2821`, `:2849`)
- the skipped handler → `skipLogged` (`:3287`)

The other readers match by something other than id, and each already leaves out `stale`:

| Reader | Matches by | Leaves out `stale` because |
|---|---|---|
| `reportUndelivered` (`:1872`) | text | it takes only `sent`, `launched` or `held` |
| `flipHeld` and `settleUnreturnedHeld` | text | they take only `sent` or `held` |
| `waitingCounts` and `needsHuman` | outcome | `NEEDS_HUMAN` does not include `stale` |
| `heldDeliveriesFor` | outcome | `HELD_OUTCOMES` does not include `stale` |
| `roster.ts` and `prune-seeded-lanes.ts` | role id | they never act on a record |

Main and `mcp-serve.ts` do not read `project.dispatches`; the bus path uses `dispatch_requests` in chat.db.

**No helper can match a stale record.** The record's id is now `stale:<directive id>` (`dispatch-outcome.ts:201`). A live directive id is a hash and a bus id is `bus-<n>`, so neither can equal it. The record carries no `replyId`. On top of that, each helper also checks `outcome !== 'stale'`.

**A 0.31.1 log still loads.** It has no `stale` rows and no `skippedId`. For every row the added `outcome !== 'stale'` check is true, so the helpers return what the inline code did. No validator in main or the renderer checks the outcome enum when loading `projects.json`. `skippedId` is optional.

**The three collisions now behave as on main:**
- **Reply re-sent:** `replyRecorded` is false, so it is delivered.
- **Coordinator dispatch re-sent:** it gets its own row, and `withOutcome` changes only that row.
- **Dispatch held for approval:** `findDispatch` returns the live `pending-approval` row, so approve and dismiss work.

React keys are `dispatch:stale:<id>` and `dispatch:<id>`, which are distinct. Code's renderer tests cover all of this.

### (2) Non-stale behaviour is unchanged

For a record whose outcome is not `stale`, each helper's predicate is the old inline predicate plus a check that is always true:
- `findDispatch` is the same `.find`.
- `withOutcome` is the same `.map`, including the `toRoleId ?? d.toRoleId` fallback.
- `replyRecorded` is the same `.some`.

Approve, reject, retry, assign, `setDispatchOutcome` and the reply guard are therefore unchanged for every existing outcome.

One intended difference: the skipped handler's dedupe used to match a record with the same `id`, so a skipped directive identical to one sent earlier was not logged. It now matches `skippedId` only, so that skip is logged. This is correct, because the old match was against a different event.

### (3) L1: leaving out the slack

This is right. `isReplay` computes `t < sinceMs - (slackMs ?? REPLAY_CLOCK_SLACK_MS)`. With `sinceMs = Math.max(movedAt, spawnedAtMs)` (`transcript.ts:938`), a resumed lane's moved-file window becomes "older than spawn minus 1 s". That is the same boundary as the constructor's window (`sinceMs: spawnedAtMs`). Adding the slack here as well would subtract it twice. That would replay 2 s back, so a record the new process wrote in its first second would be dropped.

When the move is newer than the spawn, `moveAtMs` wins, which is the old behaviour. A stored position for the new file, when one exists, overrides the window with `byOffset`, which ignores `sinceMs`. The `resumed || resumeInto` condition matches the constructor's two resume branches.

Code's Q4 test checks both halves: nothing from five days ago is sent, and a record written after the spawn still fires.

### (4) L2: drop then fallback, and a second track on the same file

**Drop, then fallback.** On every read, before the lookup (`:835`), the stored position for `followedId()` is read. If it names this file and the file is now shorter, it is dropped, and the file is written once. A resumed track's lookup on the same id then finds nothing and keeps its time window. A live track no longer has a position to filter against at emit, and its next store starts fresh because `had` is undefined.

The drop cannot fire on a file that only grew. A stored offset is a read offset no larger than the size at that read, and `fh.stat()` on an open file cannot report it shrinking otherwise.

Code's Q5 test confirms the new record is sent and the stored offset ends at the new size.

**A second track on the same file.**
- Whichever track reads first after the truncation drops the position.
- The other track finds nothing to drop. Its own offset is past the new size, so it re-reads from 0.
- If the first track has already sent and stored a new position, the second track's re-read events below it are filtered at emit as already sent. That is correct: the first track sent them.
- If neither has stored yet, both send. The seen-lists dedupe dispatches and replies, as on main after a rotation.

**Accepted, same as main.** A live lane re-reads a truncated file from 0 and re-sends any directives in it. Main does the same, and the seen-lists catch exact repeats.

### (5) N1: no cap on exempt events while no renderer is ready

The growth is bounded in practice. The only exempt event is `skipped`. Main emits one for each directive line past a stored position that is too old to send. Once emitted, its position is stored, so the same line is never emitted again in this run or later ones. The total is therefore at most the number of old unsent directive lines in the transcripts of lanes resumed while no renderer is ready.

Lanes are resumed from the renderer: launch restore, crash resume, idle wake and restart. So in practice skipped events are created while a renderer exists, or just before one is ready at launch. The one main-only path is a live lane crossing a `continued-in` move whose new file has a stored position. That is rare, and it is still bounded by that file's contents.

The worst case is a resumed conversation carrying hundreds of directive lines from a long outside session. That means hundreds of events of a few KB each, held once, which is megabytes at most and not repeated.

The `keep` filter is now O(n) per event while held. That is negligible at this size. The drop arithmetic (`over-- <= 0`) removes exactly the `over` oldest non-exempt events. Exempt events keep their order relative to the others on release.

## Remaining findings (none blocking)

- **N1 (Nit): a resumed lane's moved file, with no stored position, drops unsent records silently.** Records written between the old move and this spawn that no run sent are replayed (`:938`) and not logged as `skipped`. The same is true of the main fallback window when no position exists. It is the same trade-off, and it is better than sending them (Q4). Logging them would need the byOffset path, which needs a stored position.
- **N2 (Nit): stale rows cannot be dismissed.** `canDismissDispatch` excludes them, so they stay in the log until the 100-record slice drops them. They are not counted as waiting, so they put no badge on the rail. Acceptable. A dismiss could be added later if they pile up.

## Not verified (the whole branch)

- No GUI run, and no real relaunch, crash, restart in place, idle wake or `continued-in` on a build with this branch. Every result above is from unit tests and code reading.
- The first relaunch onto this build has no stored positions. That relaunch uses the spawn-time window as 0.31.1 does, and the positions take effect from the run after it.
- `performance.now()` across a real sleep has not been measured.
