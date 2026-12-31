# Review: Diff tab, third follow-ups

Date: 2026-12-30. Branch `operator/side-panel-diff-followups-3` @ `2783841`, code `f7716c0`, from main `4d505bf`. It merges without conflicts into main `016ee9d`.

## Verdict: MERGE, and fix W1 before the next release

D1, D2 and D3 from #6495 are fixed, and nothing I checked is worse than on main. W1 loses work, but main has the same defect. It is in the code this branch changes, and the branch closes only half of it.

## Findings

### W1, high, already on main: closing a lane deletes unsaved work when `git status` answers with an error
`src/renderer/views/DashboardView.tsx`, `closeLane`; `electron/src/main/worktree.ts:345`, `worktreeStatus`.

The branch keeps the folder when git does not answer in time. When git answers with an error, `worktreeStatus` still returns `{ valid: false, changes: 0 }`. `closeLane` commits only when `valid` is true, so it skips the commit and asks for the removal. The removal checks that git lists the worktree and that its `.git` file is right, and both can hold while `git status` fails. The folder goes to Operator's trash, which is emptied straight away.

I ran the same steps with the real functions on real worktrees, each with one unsaved change:

| State of the worktree | Folder | Unsaved work |
|---|---|---|
| Git answers, with changes | removed | committed on the branch |
| Git does not answer in time | kept, with a toast | still in the folder |
| **Damaged index** | **removed** | **lost** |
| **A submodule whose `.git` file points nowhere** | **removed** | **lost** |
| **Damaged worktree configuration file** | **removed** | **lost** |
| **A setting that `git status` rejects** | **removed** | **lost** |
| `.git` file damaged or missing | kept, removal refused | still in the folder |
| Project's repository gone | kept, removal refused | still in the folder |

A clean worktree is removed, as it should be. A folder that is already gone counts as removed and gives no error.

The write-up says that "a failed status was read as nothing to save. Now the folder is kept". That is true only for the time limit.

**Suggested fix:** keep the folder, with the same toast, whenever the status is not valid and the folder still exists. `commitAll` (`worktree.ts:961`) needs the same care: it reads a failed status as "nothing to commit" and reports success. Owner: Code, together with its separate task on hidden new files, because both decide whether there is unsaved work.

### W2, medium, already on main: a role launched again after its folder was kept gets a new branch
`worktree.ts`, `reattachWorktree`: it gives up when the folder exists, and `createWorktree` then makes a new branch.

This concerns a lane that Operator closed by itself, which keeps its conversation for later. If its folder was kept, the next dispatch to that role resumes the conversation in a new worktree on a new branch, without the lane's commits or its unsaved files. I confirmed the new branch and folder with `createWorktree`; I read the launch path but did not run it.

Main does the same after a failed commit. The new toast does not mention it. Restoring the saved session is not affected, because it uses the folder that is there. Owner: Code.

### W3, low: some new folders with several packages still become one row
When one folder of packages is new and each package has its own unignored `node_modules`, the lane's own files can still be hidden:

| New `packages/` | Rows | Lane's own files |
|---|---|---|
| 2 packages with 600 files in `node_modules` | 607 | listed |
| 5 packages with 300 | 917 | listed |
| 6 packages with 300 | 1 | hidden in `packages/` |
| 1 package with 1,200 and 10 with 100 | 1 | hidden in `packages/` |

With six equal packages none holds a fifth of the files. In the last case the list is 24 rows over the limit after the first folder, and then all of `packages/` becomes one row. Main also shows one row here, so this is not worse.

Related: with 400 own files in `app/src` beside three build folders of 330, `app/src/` becomes the row because it is the largest. This follows the stated rule.

### W4, low, already on main: a failed commit keeps the folder without a toast
If the commit on close fails, for example because of a hook, the folder is kept but only the console says so. The new time limit case has a toast. The same toast would fit here.

## What you asked

**1. Closing a lane**
- **A normal answer:** closing works as before.
- **Second close after the toast:** there is nothing left to close. The lane has ended and left the list; only the folder stays, and Settings → Worktrees can remove it.
- **Closing a project:** it does not wait for the folder's removal, so its time does not change. Each folder that is kept adds a toast.
- **Quitting:** the branch does not touch it. Quitting before the limit leaves the folder, as on main.
- **Suspended lane:** the lane is held until the removal ends. A `git status` that hangs now frees it after 30 seconds; before, it never did.
- **Other callers of `worktreeStatus`:** none removes anything. They are the Review panel, the "Ready for review" toast and the project page, and each handles a failure.
- **The clean-up, Rescue, the worktree list and `worktree_done`:** they run `git status` themselves. The clean-up and `worktree_done` read a failure as unknown and do not remove the folder. They have no time limit, so a git that hangs makes them wait.

**2. Large folders inside a new one**
- `app/node_modules` with three own files gives one row and the three files.
- Build output beside sources, a single file beside 4,000 files at depth three, and a repository inside a new folder all keep the lane's own files listed.
- In all 12 shapes I tried, the rows and folder counts add up to every new file.

**3. The note in Review:** correct and clear. The test makes a real commit and finds the hidden file in it.

**The defect Code reported** (hidden new files count as clean): this branch does not make it worse. The status command is the same, and only its time limit is new.

## What I ran
- Typechecks (root and both electron configurations): pass.
- Touched tests: 11 renderer and 44 electron, all pass.
- My own checks, with real git repositories in a temporary folder.

Not run: the full suites and the Electron app. The computer was very busy, so I took no timings.
