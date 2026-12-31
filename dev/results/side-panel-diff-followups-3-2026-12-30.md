# Third follow-ups to the Diff tab (Review #6495)

Date: 2026-12-30. Branch `operator/side-panel-diff-followups-3`, from main `4d505bf`. Not pushed.

D1, D2 and D3 are fixed, one commit each. While checking D2 and D3 I found an older defect that can remove a lane's unsaved new files. It is not fixed here; see the next section.

## Found, not fixed: unsaved new files can be removed with a worktree

**When:** only for users who have set git to hide new files (`status.showUntrackedFiles=no`).

**What happens:** Operator asks `git status` whether a worktree has unsaved work. With this setting git does not mention new files, so a worktree whose only change is a new file counts as clean.
- **Closing a lane:** Operator commits unsaved work only when the status counts some. Here it counts none, so the folder goes to Operator's trash without the commit.
- **`worktree_done`:** it accepts the release, and the folder is removed when the lane ends.

**Checked:** in an isolated Operator folder, with a worktree made by Operator and one unsaved new file. With git's default the status counts 1 change and the release is refused. With the setting on it counts 0 and the release is accepted. I did not run the removal itself.

**Fix I recommend:** pass `--untracked-files=normal` wherever `git status` decides about unsaved work: `worktreeStatus` in `worktree.ts`, and the three calls in `worktree-reap.ts`. It needs tests for the close, the release and the automatic clean-up. Owner: Code, with a review, before the next release.

## What changed

### D1: the large folder inside a new one (`3b5c945`)
- With 1,200 files in `app/node_modules` and three own files in a new `app/`, the list has one row for `app/node_modules/` and the three files.
- The list still changes only past 1,000 rows, largest new folder first, until it fits.
- **How it picks the folder:** it goes into a folder while a few large subfolders, each with at least a fifth of its files, hold more than half of them. Going to the deepest large folder every time would make one big package inside `node_modules` the row and list all the others.
- **When no single folder is large but the total passes 1,000:**
  - Many small new folders side by side become one row each, only as many as needed. With 60 folders of 20 files, 11 of them do.
  - One new folder with many small subfolders becomes one row as a whole, with any files of the lane's own directly in it.
  - Loose new files cannot be put together. The list stops at 1,000 and says how many are missing.

### D2: a `git status` that hangs (`2a43114`)
- `worktreeStatus` fails after 30 s. It does not answer "clean" or "not a worktree".
- Review shows the diff, or its failure, as soon as it is known. Until the status arrives the commit field says "Reading what is not committed…", and without an answer "Git did not say what is not committed".
- **Closing a lane needed a change too.** It removes the worktree after saving unsaved work, and a failed status was read as "nothing to save". Now the folder is kept and a toast says so. Before the limit, a hanging status meant that the removal never started.

### D3: hidden new files in Review (`f7716c0`)
- The note now says "New files are not listed, because git is set to hide them here. A commit adds them too."
- If hidden new files are the only change, Commit stays off and says "Nothing to commit", because the status does not count them. The fix recommended above also corrects this.

## Measured
`worktreeDiff` alone, in Node, on a busy machine: 30,000 files in `node_modules` beside `src/mine.ts` take 0.5 s and give 2 rows. 600 new files of 1 MB take 1.0 s and 38 MB more memory.

## Checks
- Both typechecks pass on `f7716c0`.
- Full Electron suite, once on `f7716c0`: 1,819 tests passed.
- Renderer: only the touched files, `review-diff-base.test.ts` and the new `close-lane-worktree.test.ts`, 11 tests passed. The full renderer suite was not run, as asked.
- Real git repositories: D1 with a large folder one and two deep, two large folders in one new folder, a large folder in a small new one beside a larger sibling (also at exactly 1,000 rows), 60 small folders side by side, and 60 inside one. D2 with a `git` stand-in whose `status` hangs (limit 5 s in the test). D3 with a real commit that includes the hidden file.
- Closing a lane is tested in the whole app on the mock bridge: with unsaved work it commits and then removes; without an answer from git it does neither.

Not run: the Electron app.
