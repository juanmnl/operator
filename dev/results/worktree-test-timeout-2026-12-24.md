# worktree.test.ts timing out under load

Date: 2026-12-24. Branch `operator/worktree-test-timeout`, from main @ `862e429`. Only `electron/src/main/worktree.test.ts` changed. No timeout was raised, git is not mocked, and `worktree.ts` and `worktree-reap.ts` are unchanged. Not merged, not pushed.

## Result

| | Before | After |
|---|---|---|
| Git processes started by the file | 4052 | 883 |
| Slowest test, old and new file side by side under load | 11.7 s | 1.7 s |
| Test time of the whole file, same run | 61.9 s | 26.4 s |
| Git processes in "counts uncommitted files and commits…", the test that timed out | 948 | 87 |

The load run had the electron suite, the root suite and both versions of the file at once. The load average went from 17 to 41. I did not reproduce the load of 55 at which the test failed, nor the timeout itself.

## Where the time went

Measured with git's own trace (`GIT_TRACE2_EVENT`, one file per process) and timestamps taken in the test worker.

**1. Scans of worktrees left by earlier tests: 3202 of the 4052 processes.** `gatherFacts()` runs six or more git processes for every worktree in the worktree root. All tests in the file shared one root, so the later tests also scanned the worktrees of about 40 earlier ones, many at the same time. Seven tests are in the describes that scan. Five of them were the slowest in the file:

| Test | Git processes before | After |
|---|---|---|
| counts uncommitted files and commits that exist on no other branch (three scans) | 948 | 87 |
| the safe button removes only confirmed paths | 830 | 72 |
| backfills provenance, once | 662 | 29 |
| Settings removal refuses a folder a pty is running in | 379 | 16 |
| measures debris candidates itself | 325 | 2 |

**2. A repository built for each test.** Building one takes six git processes and 130 to 147 ms. Copying a finished one takes 13 ms.

**3. Starting processes.** `git rev-parse HEAD` takes 15 ms from the test's side, of which git itself uses about 4 ms. Of the 22 s of test time that remain, git's own work is 8 s. Most of the rest is probably process start-up, which grows with load. I did not break it down further.

**4. Fsync is not a cause.** A commit takes 43 ms with git's default and 38 ms with `core.fsync=none`. `worktree add` takes 71 and 75 ms.

## What changed

- **A worktree root of its own for each test that scans.** `ownOperatorDir()` gives each test in three describes its own `OPERATOR_DIR` and puts the shared one back afterwards, also when the test fails.
- **A template repository, copied for each test.** Each test still has a repository of its own. The repository with `node_modules` is made the same way.

The describe "a worktree, end to end" is unchanged: its tests are steps on one worktree and must run in order.

**Two checks were made explicit**, because the leftover worktrees had been covering them by accident:

- The "safe button" test creates a second worktree, checks that both are in the tier, and checks that the unconfirmed one is kept.
- The "counts uncommitted files" test has a second worktree of the same repository, and checks that the first one's work is not counted on it.

## Risky cases

| Case | Checked |
|---|---|
| Tests that share a repository and change it | None do, except the ordered describe above. The template is only copied |
| Tests that depend on order | Six describes were run each alone, and six were run with their tests shuffled. All passed |
| Commit times | All copies have the same commit and time. No test compares commit times, and all pass |
| Folders left in the temp folder | Everything is under the file's one sandbox, removed in `afterAll`. After a forced failure, none was left. A killed run still leaves its sandbox, as before |
| Weaker tests | I put four defects into `worktree-reap.ts`, one at a time. The old and the new file both failed each time. For one of them (status read from another worktree of the same repository) the new file fails in one test more |
| Heavy-run slot wrapper | Not active in this session, so no run waited for a slot and the timings do not include one |

## Runs

| Run | Load average at start | Result | Slowest test | Test time |
|---|---|---|---|---|
| Before, 1 | 16 | 72 passed | 9.8 s | 57.7 s |
| Before, 2 | 15 | 72 passed | 4.5 s | 29.7 s |
| Before, 3 | 12 | 72 passed | 2.3 s | 16.6 s |
| Before, under load | 17, up to 41 | 72 passed | 11.7 s | 61.9 s |
| After, first version | 8 | 72 passed | 1.3 s | 14.5 s |
| After, under load | 17, up to 32 | 72 passed | 1.7 s | 26.4 s |
| After, 1 | 39 | 72 passed | 1.4 s | 22.0 s |
| After, 2 | 31 | 72 passed | 1.7 s | 23.1 s |
| After, 3 | 26 | 72 passed | 1.4 s | 22.1 s |

Runs at different moments are not comparable with each other: the machine was in use, and the old file alone varied from 16.6 to 57.7 s. The pair under load ran at the same time. The number of git processes does not depend on load.

The electron typecheck exits 0. The full electron suite, one run under that load: 88 files, 1727 tests passed. The root suite, run as load: 2861 passed.

## Other electron test files

In that one full run, **no test was within half of its timeout**. The closest:

| File | Slowest test | Limit |
|---|---|---|
| `heavy-hook-assert.test.ts` | 5.1 s | 20 s |
| `worktree-cleanup-gaps.test.ts` | 6.6 s | 30 s |
| `needs-you-resumed.test.ts` | 4.5 s | 30 s |
| `transcript-stuck-tick.test.ts` | 4.0 s | 30 s |

`worktree-cleanup-gaps.test.ts` has eight tests between 3.9 and 6.6 s and would be the next to look at. I did not look into why, and changed none of these.

## Seen on the way, not changed

Two sandboxes of this test file from 23 December are in the temp folder, from runs that did not reach their cleanup. I left them.

# Fixes for Review #5330: T1 and T2

Commit `9dec8d5`, on top of `36e8fbd`. Only `worktree.test.ts` changed.

**T1, the template was copied while git was still working in it (fixed).** My first version added this random failure, and my runs did not show it. The `seed` and `layout` commits in the builders now run with `-c maintenance.auto=false`.

I built the template again for every copy, with the builders taken from the test file, five processes at a time, at a load average of about 30:

| Builders | Calls | Failed | Copies that held a lock file |
|---|---|---|---|
| With the option: `scratchRepo` | 300 | 0 | 0 |
| With the option: `depsRepo` | 120 | 0 | 0 |
| Without it: `scratchRepo` | 300 | 28 (ENOENT) | 186 |
| Without it: `depsRepo` | 120 | 12 (ENOENT) | 83 |

A `depsRepo` call also builds and copies a `scratchRepo`, so its failures can come from either copy.

**Other background work in the builders: none found.** I traced the processes each builder command starts. `git commit` starts `git maintenance run --auto --detach`. `init`, `config`, `add -A` and `add -f` start nothing. With the option, `commit` starts nothing either. `gc.auto` needs no option of its own: automatic gc runs as part of that maintenance. No builder runs `fetch`, and this Mac has no gc, maintenance, fsmonitor or fetch setting. Commits that tests make in their own copies still start maintenance, as before this branch; those copies are not copied again.

**T2, a corrupt `.git` file no longer covered (fixed).** "counts uncommitted files and commits…" now has a folder whose `.git` contains `this is not a gitdir line`, and checks that the scan lists it as not valid. With `gatherFacts` made to throw on that file, this test fails; without the defect it passes.

| Check | Result |
|---|---|
| Electron typecheck | exit 0 |
| The file in order, three runs | 72 passed each |
| Shuffled, seeds 11 and 42, without the describe whose tests are ordered steps | 65 passed each |

The runs were at a load average of about 29. The full suites were not run, as the brief asks. T3 is unchanged: Review asks for no action.
