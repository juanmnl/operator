# Review: work in submodules lost with a worktree (U1 to U6)

Date: 2026-12-31. Branch `operator/worktree-submodule-loss` @ `87459d7`, from main `845e64d`. It merges into main `5718101` without conflicts.

## Verdict: MERGE, with V1 fixed before the next release

U1 to U6 are fixed. I found no new way to lose work, and a project without submodules closes and cleans up as before. V1 is new: many ordinary submodules are reported as having unpushed commits, so the worktree is kept. V2 is an older defect that I found while timing this branch.

## Findings

### V1, medium, new: release tags in a submodule count as unpushed commits
`worktree.ts`, `unpushedInSubmodules`: `rev-list --count HEAD --all --not --remotes`.

`--all` includes tags, and `--remotes` covers only branches. A clone also fetches the library's tags. If a release tag points to a commit that is on no remote branch, that commit counts as unpushed. Two cases, each with nothing changed in the submodule:
- The submodule is pinned to such a tag.
- The submodule is on `main`, and the library has one old tag of that kind.

In both, main removes the worktree. The branch keeps it at close, leaves it out of the clean-up and refuses `worktree_done`. The message says "1 commit in the submodule lib that is on no remote", which is wrong. `worktree_done` also tells the lane to push the commits from the submodule, so a lane could try to push to a library that is not the user's.

This affects only lanes that check out submodules, but a release commit that is only on a tag is an ordinary way to publish a library. Nothing is lost, and Settings removes the folder after the confirmation.

**Suggested fix:** do not count commits that a tag reaches, unless the tag was made in this worktree. One way is to compare with the tags on the remote, or with the refs as they were when the submodule was checked out. Simply leaving out all tags would miss a lane's own commit that it had tagged. Until this is exact, remove the advice to push from the `worktree_done` message. Owner: Code.

### V2, medium, already on main: a worktree with more than 4,000 files can never be removed from Operator
`worktree.ts`, `nestedCheckout`: it stops after 4,000 entries, or 8 folder levels, and then refuses. The confirmation in Settings does not pass this check.

With 3,900 files the worktree was removed. With 4,100 it was refused by lane close, by the clean-up and by Settings, also after the confirmation: "cannot rule out a nested checkout — scan budget 4000 exhausted". The overview still says that it is safe to remove. Build output counts too, except folders named `node_modules` or `target`. One project on this Mac has 4,942 tracked files.

Discard ignores the refusal. From reading: `git branch -D` then fails as well, because the branch is still checked out, and Discard reports success.

**Suggested fix:** raise the limits, or let a person confirm this case, and make Discard report a refusal. This does not block the branch. Owner: Code.

### V3, low, new: an interrupted submodule download keeps the worktree
If a submodule's repository has no commit yet, git gives no answer and the confirmation is needed. Nothing is lost. A repository without any commit could count as empty.

### V4, low, already on main: a rescue counts even if its copy was emptied
Only the existence of the rescue folder is checked. I rescued a file, deleted `files/` inside the rescue folder, and the worktree was removed without a confirmation. **Suggested fix:** check that the files listed in the manifest are still there.

### V5, low: "Ready for review" does not appear for a lane that only added new files, when the user hides new files in git
It now follows the user's setting, like the project page. For a notice about a lane's work, the full status would be better. It reads only the lane's own worktree, so U3 does not apply there.

### V6, low: a folder that git could not read once stays "unknown" in Settings
The mark is cleared only when the page is opened again.

## The six points

**1. U1: correct.**
- My U1 case and a file written by a commit hook both keep the folder, and the message names the file.
- `lossConfirmed` is passed only by Settings, for confirmed paths, and by Discard. No automatic path passes it.
- The other two exceptions can be used by automatic paths: lane close, release at exit and pending removals. That is acceptable, because both are decided by content. A copy with the same name and size but other content is refused. So is a rescued file changed to other content with the same size and time. V4 is the one gap.
- The clean-up button and Merge pass no exception.

**2. U2: correct, except for V1.**
- My case is refused at lane close and marked in the overview. Code's tests cover `worktree_done`, the exit check, the clean-up, pending removals, merge, stashes, a submodule no longer checked out, and the same commit after a push. I read them and they pass.
- A commit two submodules deep is found.
- A submodule without any remote always needs the confirmation, which is right.
- **Shallow submodules:** a pointer at the newest commit is fine and an older one is kept, as Code states. This is acceptable by itself. It affects projects that set `shallow = true` or use `--depth`. V1 affects more.

**3. The opposite risk.**
- Without submodules, the number of git processes is the same: 7 for a clean close and 11 with unsaved work. A removal in Settings takes 13 instead of 14.
- With 3,500 files a clean close took 159 to 437 ms, against 192 to 365 ms before. The machine was busy, so I see no difference.
- A submodule that was never checked out, or is checked out and unchanged, still closes, apart from V1.
- "Nothing leaves a user unable to remove a worktree" is not true because of V2, on main as well.

**4. U3: correct.** The project page and "Ready for review" use the reduced read. Review and every removal use the full one.

**5. U4 to U6: correct.** The changed old test is intended. A direct removal of a worktree with changes is now refused in every place, and the user sees it as the message at close, the confirmation in Settings, or the text after Merge.

**6. The case Code left: it should not block.** I reproduced it: after the folder is deleted outside Operator, resuming the lane removes git's record and the submodule commit in it. It needs a manual deletion and an unpushed submodule commit, and main does the same. Closing the lane instead keeps the record. A small guard would be enough: when the old record holds such commits, do not remove it and start on a new branch. Owner: Code.

## What I ran
- Typechecks, root and both electron configurations: pass.
- Full electron suite, once: 1,859 pass, none over its time limit.
- Renderer: the four touched unit test files, 37 pass.
- My own cases on real git in temporary folders, on the branch and on main `845e64d`.

Not run: the full renderer suite and the Electron app. No real worktree was touched.
