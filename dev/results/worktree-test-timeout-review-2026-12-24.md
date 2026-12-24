# Review: operator/worktree-test-timeout @ 36e8fbd

Date: 2026-12-24. One commit from main @ 862e429. Only `electron/src/main/worktree.test.ts` changes, plus the write-up.

**Verdict: HOLD, for T1 only.** The change does what it says about speed, but it adds a new random failure: in about 3 of 100 runs, copying the template repository fails. The fix is one git option on two commits. If T1 (and optionally T2) is the only change, it can be merged without another review.

## Findings

### T1. Medium, reproduced, new: the template is copied while git is still working in it

`electron/src/main/worktree.test.ts:20-29` and `:37`

`git commit` starts `git maintenance run --auto --detach`, which keeps running after the commit returns and briefly creates and deletes a lock file in `.git/objects`. `copiedFrom` copies the template immediately after that commit. When the lock file disappears during the copy, `cpSync` throws `ENOENT, No such file or directory '<copy>/.git/objects'`.

| Build and copy, load about 25 | Copies that failed |
|---|---|
| Stand-alone script, same git commands and copy options | 8 of 200 |
| The file's own `scratchRepo` builder through `copiedFrom` | 3 of 150 |
| The file's own `depsRepo` builder | 0 of 150 |
| Script, with `maintenance.auto=false` | 0 of 200 |
| Both of the file's builders, with `maintenance.auto=false` on their commits | 0 of 300 |

In six more of the first 200, the copy succeeded but contained the lock file.

**Failure scenario:** the template is built once per run, so the chance applies once per run, to the first test that needs a repository. In the normal order that is the `beforeAll` of "a worktree, end to end against real git". When it throws, all seven tests of that describe are skipped and the file fails. The full suite then goes red on main or in a release build for a reason unrelated to the code. The old file never copied a repository, so it could not fail this way.

I also saw one failure in a normal run of the file: shuffled with seed 11, "removes a dirty worktree too" failed once and passed in three repeats. It was the first test in that order to need a repository. My filter dropped its error text, so T1 is the likely cause and not a confirmed one.

**Fix (Code):** pass `-c maintenance.auto=false` to the two commits made inside the builders (`seed` and `layout`). `depsRepo` did not fail in my runs, but its commit starts the same background work.

### T2. Low: nothing now checks that the scan survives a folder with a corrupt `.git` file

`electron/src/main/worktree.test.ts:594` and `:780`

I made `gatherFacts` throw when any folder in the worktree root has an unreadable `.git` file. The old file failed in two tests ("Settings removal refuses…" and "the safe button…"), because an earlier test leaves such a folder behind. The new file passes, and so do `worktree-reap`, `worktree-cleanup-gaps` and `worktree-done`.

**Failure scenario:** someone changes the scan so that one broken folder makes it throw. Settings then cannot list or remove any worktree, and no test in these files reports it.

**Fix (Code, optional):** in "counts uncommitted files and commits…", add a folder whose `.git` contains `this is not a gitdir line`. I tried it in a scratch copy: the test fails with the defect and passes without it.

### T3. Low, no action needed: a test that times out continues in the shared folder

`electron/src/main/worktree.test.ts:45-49`

After a timeout, `afterEach` restores the shared `OPERATOR_DIR` while the test body is still running, so its later calls read the shared folder. That folder is still inside the sandbox, never `~/.operator`, and the run has already failed. The background trash sweep can also run after the restore. It then finds nothing, and `afterAll` removes the entry.

## The four risky cases

**1. Coverage.** I put 13 defects into `worktree-reap.ts` and `worktree.ts`, one at a time, and ran the old and the new file against each.

| Defect | Old file | New file |
|---|---|---|
| The safe button ignores a non-empty confirmed list | fails | fails |
| `reap` ignores `dryRun` | fails | fails, in another test |
| Backfill ignores existing records | fails | fails |
| Unsaved commits counted across the repository | fails | fails |
| A folder without `.git` makes the scan throw | fails | fails |
| The provenance file keeps only the newest record | passes | **fails** |
| Worktree root read once at import | passes | **fails** |
| Source repository taken from the first record | fails | passes, but `worktree-cleanup-gaps` fails |
| A corrupt `.git` file makes the scan throw | fails | passes, and so do the other three files (T2) |
| Settings removal acts on every worktree | passes | passes |
| Registered-worktree cache shared by all repositories | passes | passes |
| Merged-branch cache shared by all repositories | passes | passes |
| Backfill skips the worktree-root check | passes | passes |

- **The two explicit checks replace what the leftovers covered.** The safe-button test now fails when an unconfirmed worktree is removed, and it checks the exact tier, which the old one did not.
- **Other projects' worktrees:** each scan now sees one repository only. The two defects that mix repositories through a cache were missed by the old file too, so nothing was lost there.
- **Backfilled once:** still checked, by the second call returning 0.
- The last four rows are gaps that existed before. They are not a reason to hold this branch.

**2. The template copy.** Apart from T1 it is sound. I kept one sandbox and inspected it. There are no hard links, no alternates and no file in a copy that names the template. The template's config has no paths, it has no worktrees, and after the run it is clean with one commit and one branch. All 50 repositories have the same commit id, and no test needs them to differ. The `linked/node_modules` link in the `depsRepo` copies points to one shared folder. No test writes there, and it held only its original file afterwards.

**3. `OPERATOR_DIR`.** It is restored after each test, also after one that throws (checked with a forced failure). Every path in `worktree.ts`, `worktree-reap.ts`, `worktree-trash.ts` and `store.ts` is built when it is used, not at import. `vitest.setup.ts` sets the variable again for each test file.

**4. Cleanup.** With a test and the template build both forced to fail, the sandbox was removed. A template build that fails is tried again by the next test. The two sandboxes Code mentions were there before my runs, and I left them.

## What ran

- Electron typecheck: exit 0.
- `worktree.test.ts` in order, four runs with a result I read: 72 passed each time. One of them ran beside the old file. The other three took 24 to 31 s of test time, at a load of about 20 to 26.
- Shuffled, whole file, one run: one failure, in "a worktree, end to end". Its tests are ordered steps and that describe is unchanged.
- Shuffled without that describe: seed 42 passed. Seed 11 failed once and then passed three times (T1).
- The defect runs above, in scratch worktrees that are now removed.

Not run: the full suites, `build:main`, any app. I did not reproduce the original timeout or measure the number of git processes again.
