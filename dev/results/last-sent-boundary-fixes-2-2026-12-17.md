# Last-sent boundary: fixes for Review #4218 (2026-12-17)

Code lane. Branch `operator/4b8840`, on top of 2936dcd. This fixes R1, L1, L2 and N1 from `dev/results/last-sent-boundary-rereview-2026-12-17.md`. Not merged and not pushed.

## Commits

| Commit | Item | Change |
|---|---|---|
| 9d6d3dd | R1 | The `stale` Comms record has its own id (`stale:<directive id>`) and no `replyId`. The directive id is kept in a new `skippedId` field. |
| 527ee22 | L1 | On a resumed lane, the moved file's window starts at the later of the move and the spawn. |
| 114f89d | L2 | A stored position is dropped when its file is shorter than it. |
| 104d900 | N1 | Skipped events are exempt from the renderer gate's age limit and from `HELD_LIMIT`. |

### 9d6d3dd: R1

- `skippedDirectiveRecord` (`src/renderer/lib/dispatch-outcome.ts`) now sets `id: stale:<k.id>` and `skippedId: k.id`, and no `replyId`. `skippedId` is a new optional field on `DispatchRecord` (`src/shared/types.ts`).
- New helpers in `dispatch-outcome.ts`, used in place of the inline lookups in `DashboardView.tsx`:
  - `findDispatch`: used by approve, reject, retry and assign.
  - `withOutcome`: used by `setDispatchOutcome`.
  - `replyRecorded`: the durable reply guard.
  - `skipLogged`: used by the skipped-event listener, matching on `skippedId`.
- The first three never match a record whose outcome is `stale`. With the new id, none of them could match one anyway.
- A grep of the renderer found no other lookup by dispatch id or `replyId` that a `stale:` id can match.

### 527ee22: L1

At a move, the window's start is `Math.max(moveAtMs, spawnedAtMs)` when the track is a resume (`resumed` or `resumeInto`). Otherwise it is `moveAtMs` as before.

The review suggested `spawnedAtMs - REPLAY_CLOCK_SLACK_MS`. I used `spawnedAtMs` because `isReplay` already subtracts that slack, and the constructor's spawn-time window is built the same way. The two differ by one second.

### 114f89d: L2

- `read()` checks the stored position for `followedId()` on every read. If it is for this file and the file is now shorter, it calls the new `SentPositions.drop(id, file)` before anything is judged against it.
- `Track` now takes the store (`get` and `drop`) in place of a lookup function.

### 104d900: N1

- `createRendererGate` takes an `exempt` predicate. Exempt events:
  - never go to `onExpired`; they are routed at release whatever their age;
  - do not count toward `limit`;
  - are not dropped by it. Past the limit, the oldest non-exempt event is dropped.
- Main marks `onDirectiveSkipped` as exempt.

## Tests (each fails without its fix; checked by reverting only that commit's source files)

| Test | File | Without the fix |
|---|---|---|
| R1: re-sent reply not taken as delivered; re-sent coordinator dispatch updates only its own row (ids unique); held dispatch is the one approve and dismiss find; one skip logged once by `skippedId`. The two earlier record tests were updated for the new id. | `src/renderer/lib/dispatch-outcome.test.ts` | 6 failures, e.g. `expected { id: 'abc', … } to match { id: 'stale:abc', … }` |
| Q4: resume across a 5-day-old move with no stored position | `transcript-follow-process.test.ts` | `['five days old, after the move']`. A new record written after the spawn still fires. |
| Q5: transcript rewritten shorter under the same path | `transcript-follow-process.test.ts` | `[]` instead of `['after the rewrite']` |
| N1: exempt events routed after the age limit, not counted or dropped; the oldest non-exempt event is dropped | `renderer-gate.test.ts` | `expected 2 to be 5`, `expected 2 to be 1` |

## Checks (at 104d900)

| Check | Result |
|---|---|
| root `npx tsc --noEmit -p .` | exit 0 |
| `electron: npm run typecheck` | exit 0 |
| `electron: npm run build:main` | done |
| `electron: npx vitest run` | 75 files, 1254 passed (1250 before, plus 4) |
| root `npx vitest run` | 156 files, 2610 passed (2606 before, plus 4) |

## Not verified

- No GUI run, so the Comms log has not been seen on screen with a `stale` row and a live row for the same directive. There was no real relaunch, crash, truncation or `continued-in` on this build.
- The R1 tests exercise the helpers that `DashboardView.tsx` now calls, not the component itself.
- Exempt events have no cap while no renderer is ready. Their number is bounded by the skipped directives in the resumed transcripts, which are reported once each.
- A transcript rewritten in place to the same length or longer still passes the file check with a stale offset. This was known before and is unchanged.
