# Unsaved new files lost with a worktree

Date: 2026-12-30. Branch `operator/untracked-hidden-loss`, from main `148fedb`, code `2e1a69c`. Not pushed. Covers the defect from report #6501 and W1, W2 and W4 of Review #6504.

- **Fixed:** a worktree with new files that git is set to hide no longer counts as clean, anywhere in Operator.
- **Fixed (W1, W4):** when `git status` fails or the commit fails, closing a lane keeps the folder and shows a toast. Main also refuses the removal by itself.
- **Not built (W2):** resuming a lane in its kept folder is larger than a small change. The plan is below.
- **One gap left:** files the user marked with `git update-index --assume-unchanged` or `--skip-worktree`. Git reports no change in them, and a commit would not include them either.

## What hid the work

Tried in a scratch repository. All but the last row are now overridden.

| Cause | Plain `git status` |
|---|---|
| `status.showUntrackedFiles=no`, in a configuration file or in `GIT_CONFIG_*` variables | misses new files |
| `diff.ignoreSubmodules=all` | misses edits in a submodule |
| `core.fsmonitor` with a monitor that misses a change | misses edits; `git add -A` misses them too |
| `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and similar variables | answers for another repository or index |
| `core.untrackedCache` | I could not make it miss a file. It is switched off for these reads anyway |
| `--assume-unchanged`, `--skip-worktree` | misses edits; **still does** |

Ignored files are still not counted.

**Cost:** 270 ms instead of 183 ms, with 30,000 tracked and 30,000 new files (median of five, busy machine). `--untracked-files=all` took 554 ms, so the checks use `normal`, which names a new folder once.

## Every place that decides from git's output

| Place | Before | Now |
|---|---|---|
| `worktreeStatus` (lane close, Review, project page, "Ready for review") | hid new files | counts them |
| Lane close, `DashboardView.tsx` | an error from git read as nothing to save | keeps the folder, with a toast |
| `commitAll` | an error after `git add` read as nothing to commit | fails |
| `removeWorktree`, used by every removal of a git worktree | did not ask | refuses when git gives no status |
| `mergeBranch`, keeping the worktree afterwards | hid new files | counts them |
| Reaper: facts for the overview, the clean-up and `worktree_done` | hid new files | counts them |
| Reaper: second check before each removal, and the file list in the `worktree_done` refusal | hid new files | counts them |
| Reaper: unsaved commits when the branch name cannot be read | read as 0 | unknown, so it needs confirmation |
| Settings label for a merged worktree without a status | "Merged and clean — safe to remove" | says that git could not tell |
| Rescue: list of commits | an error read as none | the rescue fails |
| Rescue: check for changes since the copy | an outside diff program or a file monitor could hide a later edit | ignores both |
| "Only copies of existing files" check | could miss hidden changes | sees them |

Looked at and left as they are:
- **Merge, state of the source checkout:** it already lists new files and stops when git fails.
- **Discard:** the user confirms that the branch and worktree are deleted, so it also removes a worktree without a status.
- **Settings, after the second confirmation:** also removes one without a status. Otherwise a damaged worktree could never be removed.
- **Closing a project:** closes each lane through the same function.
- **Quit and start:** they retry only removals that someone started, and hold those with unsaved work or no answer. The clean-up without a click only reports; it removes nothing.
- **Merged branches, `git cherry`, the list of worktrees:** an error already reads as unknown.
- **Merge and Discard, other checkouts of the branch:** if git cannot list them, only the named worktree is checked for a running lane. No uncommitted file depends on it.
- **The diff in the Diff tab and Review:** display only.

## W2: resuming a lane in its kept folder (plan, not built)

Today `reattachWorktree` stops when the folder exists, and the lane gets a new branch. Reattaching there is a few lines, but it is not safe alone. After an ordinary close, the lane's checks, commit and removal go on in the background, and nothing holds a new launch of the role until they end. The lane would resume in a folder that is then removed under it. An existing test (`worktree.test.ts`, review R3-1) fixes today's behaviour for this reason.

1. **Hold the launch:** `handleLaunchRole` waits for that lane's entry in `worktreeRemovalsRef`. The checks can take minutes, so it needs a limit and a visible "waiting" state. Past the limit it makes a new branch, as now, and says so.
2. **Refuse in main:** `removeWorktree` refuses a folder with a terminal open in it. This also covers a renderer that was reloaded during the wait.
3. **Reattach:** only when git vouches for the folder, the lane's branch is checked out in it, Operator's record names the same role, and no terminal is open in it.
4. **Tests:** a launch during the checks, during the commit and during the removal; a folder kept for each reason above; a folder on another branch.

Until then the kept folder and its branch stay on disk, but the resumed lane does not see them. Owner: Code, with a review.

## Why the trash is emptied straight away

The trash was made to return from a removal quickly: the folder is renamed, and the slow delete runs in the background. It was not meant for recovery, so the delete starts right after the rename.

**Keeping a removed worktree for a time** would protect against defects like these.
- **Disk:** the cost is the full size of each worktree until it expires. The figures in the reaper's comments are 34 GB for 107 worktrees, about 320 MB each. Most of that is usually `node_modules`, so deleting those folders at once would lower it. I did not measure how much.
- **Recovery:** the files would be there, but git's record of the worktree is removed, so the user would copy files back by hand unless we build a restore.
- **Work:** an age and size limit for the sweep, a place in Settings that shows and empties the trash, and tests.

**Recommendation:** keep them for three days, without `node_modules`, up to a size limit, and empty the oldest first. This is the user's decision, because it uses their disk. I changed nothing here.

## Checks
Run on the branch rebased onto main `148fedb`:
- **Typechecks:** both pass.
- **Full Electron suite, once:** 1,839 passed.
- **Full renderer suite, once:** 3,349 passed and 1 failed. The failure is a terminal-links test (`lane-links-collector.test.ts`) that passed its 5 s limit on the busy machine. This branch does not touch that code, and the file passes alone.
- **The new tests on main's code:** 18 of the 30 in the three files with new tests fail there, including each of the four W1 cases.

New tests, all on real git in temporary folders:
- **Closing a lane in the whole app, with a new file that git hides:** the file is committed on the branch and the folder removed. With each of the four W1 states, or a commit that fails, the folder and the file stay and the toast shows. In the four W1 states main's own removal refuses too.
- **`worktree_done`:** refused by name until the file is committed, and the folder is kept if the file is written after the release.
- **Clean-up, start-up retry, Settings and overview:** the file is counted and the folder kept, also when the file appears between the plan and the removal.
- **Review:** Commit is enabled when the hidden file is the only change, and the commit has it.

Under heavy load some tests in `worktree-cleanup-gaps.test.ts` reach their 30 s limit. They check every worktree the file has made so far. The slowest took 12 to 16 s with the old code and 7 to 19 s with the new.

Not run: the Electron app, and no removal of a real worktree.
