# Review: unsaved work lost with a worktree

Date: 2026-12-30. Branch `operator/untracked-hidden-loss` @ `766d188`, code `2e1a69c`, from main `148fedb`. It merges without conflicts into main `db6df7e`.

## Verdict: MERGE, and fix U1 to U3 before the next release

W1 and W4 from #6504 are fixed, and new files that git hides are counted in every place I tried. U1 and U2 still lose work. Main has both, and they affect only projects with git submodules. U3 is new on this branch, but loses nothing.

## Findings

### U1, high, already on main: closing a lane loses edits inside a submodule when something else also changed
`worktree.ts:985`, `commitAll`; `worktree.ts:853`, `removeWorktree`.

A lane has an edited file inside a submodule and an edited normal file. The commit takes the normal file and succeeds, because git cannot commit the submodule's edit from outside it. The folder is then removed and the submodule's edit is lost. I reproduced this with the real functions, on this branch and on main.

With only the submodule edit, the commit fails and the folder is kept, which is right.

`removeWorktree` already runs `git status` just before the removal, and in this case the status still shows one change. The code only checks that git answered. The same check would catch a file written between the commit and the removal; I lost one that way with a commit hook that writes a file.

**Suggested fix:** refuse when that status still lists changes, unless the user confirmed the loss or the changes are only copies of existing files. `mergeBranch` already keeps the folder in this case. Owner: Code.

### U2, high, already on main: commits made inside a submodule are deleted with the worktree
`worktree.ts`, `dropStaleAdminEntry`. The submodule's repository for a worktree is stored in `.git/worktrees/<name>/modules/`, and removing the worktree deletes that folder.

A lane commits inside the submodule and commits the new pointer. Everything then looks clean: the overview says "Merged and clean — safe to remove", `worktree_done` accepts, and the clean-up button removes the folder. The branch then points to a submodule commit that no longer exists, unless the lane pushed it. Closing the lane loses it in the same way.

`git worktree remove` refuses such a worktree: "working trees containing submodules cannot be moved or removed".

**Suggested fix:** count commits in a submodule that no remote has as unsaved work, or at least never remove a worktree with an initialised submodule without the user's confirmation. Owner: Code.

### U3, medium, new on this branch: the project page can read the whole home folder
`ipc.ts:467`, `projectIdentity`, calls `worktreeStatus`. Some people keep their home folder in git, with `status.showUntrackedFiles=no`. For a project below it that has no repository of its own, the status now covers the whole home folder.

In a test home folder, main counted 0 changes. The branch counted 4 and read `Documents`, `Desktop` and `Pictures`. On a real Mac this can be slow, and I expect macOS to ask for access to those folders. It is the same problem as N1 in #6482, which the Diff tab avoids.

**Suggested fix:** the project page only shows a number, so let it follow the user's setting. Owner: Code.

### U4, low, new: a clean worktree with a very slow status cannot be removed
Settings refuses the removal when `git status` takes more than 30 s. If the overview, which has no limit, reads the worktree as clean, Settings does not offer the confirmation that would allow it. I reproduced this by shortening the limit. It needs an extremely slow disk or a very large tree. **Suggested fix:** offer the confirmation after such a refusal.

### U5, low, already on main: the Discard confirmation does not mention uncommitted files
`lane-merge.ts:41` says "Delete branch … and its worktree? Commits only on that branch are lost." Uncommitted files are lost too, also when git cannot list them. **Suggested fix:** name them. Owner: Design or Code.

### U6, note: the Settings row still says "Merged and clean" when git gave no status
The corrected sentence is only in the tooltip. The row reads "Merged and clean · Unsaved work unknown — git cannot read it". `worktree-groups.ts`, `classLabel`.

## The seven points

**1. W1 and W4: fixed.** I repeated the close steps with the real functions. With a damaged index, a broken submodule link, a damaged worktree configuration, a rejected setting and a failing commit, the folder is kept. Code's whole-app tests check the file, the toasts and, in the four W1 cases, that main refuses by itself. I read them and they pass.

**2. The exception.** Two callers pass it:
- **Settings,** only for paths in the second confirmation, which says that uncommitted files are lost or that git cannot say what the folder holds.
- **Discard,** after its confirmation. See U5 for the wording.

Closing a lane or project, quitting, the start-up retry, the clean-up, `worktree_done` and the automatic close never pass it, and Rescue removes nothing. From the renderer only `worktreeRemoveSelected` and `worktreeDiscard` reach it.

**3. Hidden work.** I tested new files hidden by both kinds of `GIT_CONFIG_*` variables, a file monitor that misses an edit, and `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and `GIT_COMMON_DIR` set for the app.
- Closing commits the work and then removes the folder, and `worktree_done` refuses, in every case.
- With the variables, the overview also counts the file and the clean-up keeps the folder. On main the `GIT_CONFIG_*` cases lost it.
- With `diff.ignoreSubmodules=all`, an edit inside a submodule is seen and the folder is kept.
- Commit in Review is enabled; Code's test covers this. Ignored files are not counted.
- **The stated gap does not block.** The two marks belong to one worktree: I set them in the project and a new lane still showed both edits. The lane itself would have to set them.

**4. The opposite risk.** These still close and remove as before: a clean lane, a lane with only ignored files, a folder that is already gone, and a deleted branch, whose work is committed first. If the project's repository moved, the folder is kept. After the confirmation, Settings removes every damaged worktree I tried. A locked worktree is still refused everywhere, as on main.

**5. `commitAll`.** Closing, Merge and Review's Commit all handle a failure. Rescue does not use it.

**6. The clean-up.** An unknown status or an unknown number of commits always asks for confirmation and is never in the automatic group. The second check before each removal is there and also refuses without an answer. The label is U6.

**7. Cost.** With 30,000 tracked and 30,000 new files the new status took 106 ms and the old one 119 ms, so the difference is within the noise. For users who hide new files it was 57 ms before. Status does run once more for each removal: a close with unsaved work runs it 5 times instead of 4, and a removal in Settings 3 times instead of 2. A close of a clean lane stays at 2.

## Plans, not built

**W2, resuming in the kept folder: sound, with two additions.**
- **Check again right before the move to the trash.** The checks before it take time, and a terminal can open meanwhile. A lock per folder in main, held by both the removal and the reattach, closes the gap also after the window reloads.
- **Clear a pending removal** of that folder when the lane reattaches, so that a later start does not act on it.

**Trash for three days: I agree, with three additions.**
- **Delete only a `node_modules` that git ignores.** Some projects keep it in git, or a lane may have edited it.
- **Keep git's record of the worktree together with the folder.** Without it the index and any submodule commits (U2) are lost even though the files are there.
- **Say in Settings that the trash can hold ignored files such as `.env`,** and offer to empty it.

The trash is a safety net and does not replace the fixes for U1 and U2.

## What I ran
- Typechecks (root and both electron configurations): pass.
- Full electron suite, once: 1,839 pass, none over its time limit. My own temporary test file was in the folder and is not counted.
- Renderer: the two files that cover closing and Review, 11 tests pass.
- My own checks on real git repositories in temporary folders, on this branch and, for U1 to U3, on main as well.

Not run: the full renderer suite and the Electron app. No real worktree was touched.
