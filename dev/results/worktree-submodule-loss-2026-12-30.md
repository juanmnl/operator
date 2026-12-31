# Result: work lost with a worktree, Review #6517 (U1 to U6)

Date: 2026-12-30. Branch `operator/worktree-submodule-loss`, from main `845e64d`, one commit per finding. Not merged, not pushed.

U1 to U6 are fixed. A worktree is now removed only when git says that nothing in it, submodules included, would be lost, or when a person confirmed the loss.

## What changed

**U1, `c0653b1`.** `removeWorktree` runs `git status` as its last step before the move to the trash, and refuses when changes are listed. Three things let it go on:
- the person confirmed the loss (the second confirmation in Settings, or Discard);
- every change is a copy of a file that exists elsewhere;
- the work was rescued and has not changed since.

This covers an edit inside a submodule and a file written after the commit. The toast on close says, for example, "Not removed, because it still has 1 uncommitted change (vendor/lib)."

I found one more loss while testing. When the user hides new files for every repository, git also hid a new file inside a submodule, because it does not pass `--untracked-files` on to submodules. The setting is now also given with `-c`, which git does pass on.

**U2, `f35efd7`.** Commits in a submodule that no remote has are counted as unsaved work. I chose counting over asking for every worktree with a submodule, because it can be decided: every submodule repository of a worktree is in git's record of it, and its remote-tracking refs say what was pushed. Stashes count, and so do submodules that are no longer checked out. When git cannot answer, the confirmation is needed.
- **Settings and clean-up:** the overview names the submodule and the count. The clean-up leaves the folder, and removing it needs the confirmation.
- **`worktree_done`:** it refuses and names the submodule. The check when the lane exits refuses too.
- **Lane close, pending removals and merge:** the folder is kept, and close and merge say why.
- **Rescue:** it does not copy these commits, so a rescue does not cover them.

**U3, `5da654a`.** The project page follows the user's git setting and reads only the project's folder. For a project in a subfolder of a larger repository, the number now counts that subfolder only. The "Ready for review" toast uses the same read. Review's panel keeps the full status, because Commit, Merge and Discard act on it.

**U4, `411cd2e`.** When Settings refuses because git did not answer, it opens the confirmation for that folder.

**U5, `9c92a10`.** The Discard confirmation says, for example, "Also lost: 3 uncommitted files, and 1 commit in the submodule vendor/lib that is on no remote." It counts again when it opens, and says when git could not.

**U6, `c1b54b4`.** The row reads "Merged" when git gave no answer or a submodule has such commits. A merged worktree whose number of commits is unknown is no longer in the group removed with one press (that part is in the U2 commit).

## Limits

- The check uses no network. A commit that a remote has, but that no remote-tracking ref here shows, counts as unsaved. This happens with a shallow submodule (`--depth 1`) whose pointer is not the newest commit of its branch; I confirmed it in a scratch repository. Such a worktree is kept at close and needs the confirmation in Settings.
- Commits in a submodule that only its reflog still names are not counted.
- **Not changed:** when a worktree's folder was deleted outside Operator, resuming its lane removes git's old record, with any submodule commits in it. If this should be guarded, it is a task for Code.
- "Remove N safe worktrees" does not offer the confirmation after a slow status. Selecting the folder does.

## Checks

- Typechecks, root and electron: pass.
- Full electron suite, once, in two halves: 1,859 pass, none failed.
- Renderer, the five files this touches: 39 pass.

New tests use real git in temporary folders:
- **`submodule-loss.test.ts`:** U1 and U2 in every place listed above, and the same commit after a push, which is removable.
- **`close-lane-worktree.test.ts`:** the whole app closing a lane, with a submodule edit, a submodule commit, and a file written by a commit hook.
- **`unsaved-status.test.ts`:** U3 with a home-folder repository whose `Documents` cannot be opened. The old read tries to open it and the new one does not. Also U4.
- **Renderer:** the Settings confirmation, the Discard text and the row labels.

One old test expected a worktree with changes to be removed without confirmation. It now expects the refusal, and the removal once confirmed.

Not run: the full renderer suite and the Electron app. No real worktree was removed.
