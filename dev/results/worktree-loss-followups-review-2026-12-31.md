# Review: operator/worktree-loss-followups @ c6efcef

Date: 2026-12-31. Reviewer: Review. Base: main 249f8f1. All probes ran on real git 2.56.1 in temporary folders. No real worktree and no real store was touched.

**Verdict: HOLD, for W1 only.** An ordinary lane close can now delete a commit that exists nowhere else, without a word. The branch introduces this. The case is rare and the fix is small. Everything else can merge as it is.

## Findings

### W1 (high impact, rare): a lane's own submodule commit is taken as the remote's

`electron/src/main/worktree.ts`, `hadAtCheckout`. It trusts the second line of the submodule's HEAD log when that line is a checkout. After `git submodule update` that line is the commit the project points at. After `git submodule add` there is no such line, so the second line is the first checkout the lane itself makes.

Reproduced end to end:

1. The lane runs `git submodule add <url> lib`.
2. It makes a commit on a new branch `feat` in a linked worktree of `lib`, and removes that linked worktree.
3. It runs `git checkout feat` in `lib` and commits the new submodule in its own branch.
4. The lane closes (`removeWorktreeDurably`, no confirmation).

Result: the worktree is removed. The lane's branch points at a submodule commit that is not in the remote and is in no other repository. Before this branch the commit was counted and the folder was kept.

The count is also 0 when the branch was fetched from another local clone and then checked out. There the other clone still has the commit.

Suggested fix: accept the line only when it says `checkout: moving from <x> to <id>` and `<id>` is the full commit id the line records. `git submodule update` writes exactly that (checked), and a checkout by branch name does not. A lane that checks out its own commit by full id right after `submodule add` would still pass; to close that too, also require that the line was written within a few seconds of the clone line. Add a test for `submodule add`.

### W2 (low): Discard cannot finish when the folder is already gone

`worktree.ts`, `discardBranch`. The write-up says a folder that is already gone is not a failure. Tested: git still has the record of the deleted worktree, so `git branch -D` refuses, and Discard answers "The worktree was removed, but the branch operator/… was kept: … used by worktree at …". Every retry gives the same answer.

Before this branch Discard said it succeeded and also kept the branch, so the new answer is more honest. The user still has no way to finish. Dropping the stale record first (`dropStaleRecordForBranch` exists) would fix it, but that deletes git's record with any unpushed submodule commits in it. It needs the same check as the open point 6 of #6533.

### W3 (low): Discard passes "could not check" without saying so

Discard passes the confirmation flag for the nested-checkout check. The text of its confirmation (`lane-merge.ts`, `discardConfirmText`) names uncommitted files and submodule commits, but not that another checkout may be inside. Settings does say it. The same person confirms, with less information.

### W4 (low, older): a dependency checkout in build output makes a folder impossible to remove

SwiftPM (`.build/checkouts`), CMake FetchContent and Terraform modules leave clones with a `.git` folder inside ignored output. Tested with `.build/checkouts/dep`: Settings refuses even when confirmed, and Discard refuses. This was already so when the old walk reached the folder. Now the reason is shown, which is better. The user has to delete that folder by hand. Decision for Operator: allow the removal after a confirmation that names the path.

### W5 (low): tags packed within the second of the checkout

The packed-refs time is compared in whole seconds. A script that updates the submodule, commits, tags, goes back and runs `git pack-refs` within the same second gets a count of 0. My probe took 160 ms. A lane working command by command will not do this. Setting the file time of `packed-refs` back has the same effect, and nobody does that by accident.

### W6 (low): commits that only the reflog holds

- Older: a commit on a detached HEAD, left with `git checkout <other>`, without a branch or tag, counts 0. This is the same on main.
- New with V3: the same commit followed by `git checkout --orphan new` also counts 0. Before, git could not answer and the folder was kept.

If the lane had already committed the submodule pointer, its branch history names a commit that goes with the folder. Counting `--reflog` too would cover both. It would also count commits the lane replaced with an amend, so it is a trade and not a plain fix.

### W7 (low, older): what the nested check does not see

- A clone in `node_modules` or `target`. Tested with an own commit in it: the overview calls the folder safe, and the close removes it with the commit. The skip is deliberate and older. What is lost is any work in a clone someone put there by hand, for example a patched dependency.
- A bare clone, and a linked worktree of another repository, when both are in ignored output. For the linked worktree only its uncommitted files are lost.

## The points in the brief

**1. V1, attempts to pass a lane's work as the remote's**

| Attempt | Counted |
|---|---|
| Unchanged, pinned to a tag on no branch | 0, correct |
| Commit on a detached HEAD | 1 |
| Amend of the checked-out commit | 1 |
| Commit on a branch, then back to the pin | 1 |
| Own tag, then back to the pin | 1 |
| The same, then `git gc` | 1 |
| Release tag moved onto the lane's commit | 1 |
| Stash | 2 |
| Repository re-created with `git init` | 1 |
| Reflog deleted | 1, keeps the folder |
| Reflog entries expired by gc after 45 days | 2, keeps the folder |
| Shallow clone, unchanged | 0, correct |
| Shallow clone, own commit, and own tag | 1 and 1 |
| `submodule add`, then checkout of an own branch | **0, wrong (W1)** |
| Pack within the same second, or file time set back | **0, wrong (W5)** |

The shallow case Code did not test works. Deleting the submodule's repository and cloning it again was not run; it writes a new log that starts with a clone and the pin. `worktree_done` tells the lane to push only commits it made in this session. The number beside it can still include commits that are not the lane's.

**2. V2**

- No automatic path treats "no answer" as clear. Lane close, `worktree_done`, the retry at boot, Merge and the safe button all call the removal without the confirmation flag, and it refuses. Only a Settings removal with that path confirmed, and Discard, pass it.
- A checkout that was found is refused also when confirmed. Tested in Settings and in Discard.
- The walk runs once per folder per overview read, and again at each removal. Discard runs it twice. It is asynchronous.
- Symlinks are not followed: a loop and a link to a repository read as clean, and the linked repository was still there after the removal. A folder that cannot be read gives "unknown" (Code's test).
- Discard checks before it stops the lane, and reports a found checkout and a kept branch.

Times with ten worktrees of 22,000 entries each:

| Step | Time | Longest stall of the main thread |
|---|---|---|
| Overview, first read, with sizes | 6.7 s | 77 ms |
| Overview, sizes cached | 1.5 s | 53 ms |
| The same without the walk | 0.3 s | 26 ms |
| Walk of one worktree | 0.1 s | 7 ms |
| Lane close | 0.17 s | 12 ms |
| Settings, remove five | 8.1 s | 124 ms |
| One folder with 60,000 subfolders | 4.5 s | 147 ms |

The home overview reads again only when its last reading is older than a minute, so this cost is acceptable. During "remove five", another file read once waited 1 s. The background delete of the trash runs at the same time, and I did not separate the two.

**3. V4 and `savedElsewhere`.** They do not contradict each other. I said in #6533 that `savedElsewhere` decides by content, and that holds for its first half: files the source checkout or the default branch also has. Its second half is the rescue. That needs the worktree's fingerprint to be unchanged since the rescue, and now the files and sizes too. So on a removing path a rescue copy that was replaced by other content of the same size still counts. An emptied `changes.patch` or `commits.bundle` counts as well, because only their existence is checked. For the bundle, checking that it is not empty would be cheap.

**4. V3, V5, V6, toast.**

- V3: correct apart from the orphan case in W6. A branch git cannot read still gives "unknown".
- V5: correct. The status read now also asks about submodules, once each time a lane goes idle. It is limited to worktree lanes, so it reads no home folder.
- V6: correct. The mark lives for the one read after the refusal.
- Toast: correct. A leaving card that is unmounted is dismissed once, and its timer is cancelled.

## Merge and checks

- Merges without conflicts into main 5af7492, and into c4e9611, where main is now.
- Typechecks: root, `electron/tsconfig.json` and `tsconfig.renderer.json` pass.
- Touched tests: 78 electron and 55 renderer tests pass.
- Not checked: the running app, and a folder on a slow or network disk.

## Who should do it

Code: W1 now, as a condition for the merge, with a test for `git submodule add`. W2 together with the open point 6 of #6533. W3 and the empty-bundle check are one-line changes. W4 needs a decision first.
