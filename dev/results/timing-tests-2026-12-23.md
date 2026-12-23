# Timing-dependent tests (2026-12-23)

Code lane. Branch `operator/timing-tests`, from main @ e30d17d. Test fix: 0b15c4c. No production code changed. Not merged and not pushed.

## Result

- Both tests are fixed: the hung-tick test from Review #4814 and the clone time-cap test Design saw fail.
- Electron suite, ten runs: **9 clean, 1 failed**. The failure is a third test, a 30 s timeout in `worktree.test.ts` (see "The failed run"). Neither fixed test failed in any run.
- Root and electron typechecks: exit 0.

## The hung-tick test (`transcript-stuck-tick.test.ts`)

**Cause:** the test waited 20 ms for the tick to reach lane `t2`, whose read hangs. The tick first reads `t101` from disk. When that took longer than 20 ms, the log named `t101`.

**Fix:** the helper has a `hung` promise that resolves when the tick is waiting on the `t2` read, and the tests wait for that. After the read is released they wait for the tick's own promise. All six fixed waits in the file, across three tests, are gone. The assertions are unchanged.

## The time-cap test (`worktree.test.ts`)

**Cause:** the 50 ms cap also covers the real `git` call that lists the directories. When that call alone took more than 50 ms, the first directory was skipped by the cap instead of timing out.

**Fix:** the test fakes `Date` only, which is the clock `cloneDependencies` reads, and the fake cloner moves it 80 ms. The original assertions stay. The test also checks that the cloner ran once and was given the whole 50 ms, and that exactly two directories were skipped.

## Evidence

| Check | Old test | New test |
|---|---|---|
| Hung tick, other lanes' reads slowed by 150 ms | fails with `lane=t101` | 9 of 9 pass |
| Time cap, `git` slowed by 100 ms | fails with `the 0s launch cap was reached` | passes |
| Time cap, cap check removed from `worktree.ts` | not run | fails, as it should |
| Time cap, timeout reported as a plain failure in `worktree.ts` | not run | fails, as it should |

Both `worktree.ts` edits were temporary and were reverted.

## Ten electron suite runs (at 0b15c4c)

Run one after another. Load is the 1-minute average at the start, on 10 cores; other work was running on the machine.

| Run | Load | Seconds | Passed | Failed |
|---|---|---|---|---|
| 1 | 26.75 | 143 | 1253 | 1 |
| 2 | 62.93 | 165 | 1254 | 0 |
| 3 | 55.02 | 86 | 1254 | 0 |
| 4 | 34.67 | 103 | 1254 | 0 |
| 5 | 31.84 | 128 | 1254 | 0 |
| 6 | 41.80 | 124 | 1254 | 0 |
| 7 | 34.97 | 88 | 1254 | 0 |
| 8 | 35.82 | 73 | 1254 | 0 |
| 9 | 34.85 | 80 | 1254 | 0 |
| 10 | 38.52 | 95 | 1254 | 0 |

## The failed run

Run 1: "the safe button removes only confirmed paths that are still in the tier (L2)" (`worktree.test.ts:746`) reached the suite's 30 s limit.

- This branch does not cause it: the test is earlier in the file than the time-cap test, so the faked clock is not in place when it runs.
- It passed in the other nine runs, and alone in 4.3 s.
- It runs real `git` commands and two full `reap` passes, so a slow machine is the likely cause. I did not prove that.
- I left it unchanged because it is outside this task.

**Recommendation (Code, separate task):** find what takes the time in that test before changing it. Raising its limit would only hide a real slowdown.

## Not verified

- The root vitest suite was not run; the task asked for the electron suite, and only electron tests changed.
- The memory pressure Design saw was not recreated. A slowed `git` gives the same kind of failure.
