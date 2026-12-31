# Review: second follow-ups to the Diff tab

Date: 2026-12-30. Branch `operator/side-panel-diff-followups-2` @ `eff8a11`, code `298eb0f`, from main `49ed9bb`. It merges into that main without conflicts.

## Verdict: MERGE

R1, M1b, N1 and the nits from #6482 are fixed. What is left is low and can follow later.

## Findings

### D1, low to medium: a new `app/` with an unignored `app/node_modules` is still one row
With 1,200 files in `app/node_modules` and three of the lane's own files in `app/`, the tab shows only `app/`, 1,203 files. The lane's files cannot be read before a commit. Folding should go to the deepest large folder instead, which would show `app/node_modules/` as one row and the three files. It is not urgent: project generators normally write a `.gitignore`, and when `app/` already has tracked files the result is right.

### D2, low: Review can still wait forever when `git status` hangs
`DiffPanel.tsx` waits for the diff and for `worktreeStatus` together, and the git commands in `worktreeStatus` have no time limit. With a `git status` that hangs, it was still running after 34 s. The panel stayed on "Loading diff…" for 5 minutes of test time, although the diff itself had already failed with a message. **Fix:** the same 30 s limit in `worktreeStatus`.

### D3, low: Review hides new files that Commit includes, when there is no base branch
With `status.showUntrackedFiles=no` and no base branch on record, Review says "New files are not listed, because git is set to hide them here." Commit still adds them, because it uses `git add -A`. The note should say that Commit includes them.

## The four points
1. **R1:**
   - With a hanging `merge-base` the read fails after 30 s with "git took longer than 30 seconds". It does not say that the base is missing, and the git process is gone afterwards.
   - The store gives up at 2 minutes, Refresh then works, and a late answer does not replace a newer one. A read for another folder of the same lane also runs after that.
   - Code's statement about file reads is right. Node cannot stop a file read that hangs, and by default all file work in main shares four threads. The guard is per checkout, so four checkouts on the same dead disk could still hold all four. That is rare enough to leave.
2. **M1b:**
   - A folder of 120 new files alone is listed in full. With 6,000 files in `node_modules`, `src/mine.ts` is listed beside one row.
   - Exactly 1,000 files give 1,000 rows. One more makes the largest folder one row.
   - For the limit Code states, see D1.
3. **N1:**
   - A project below a home repository lists only its own folder, also with `[x]` in a folder name. A project there with its own repository is not affected.
   - When the project is the home folder, only changes to tracked files are listed, and the tab says so.
   - Following git's setting only without a base branch is right: with a base, the lane's new files are part of what Merge takes. See D3.
4. **Review** lists correctly, and the function behind Commit committed all 6,001 files of the `node_modules` case. The notes for hidden files and for changes taken back are shown.

## What I ran
- Typechecks (root and both electron configurations): pass. The one message came from my own probe file, which I had put in the tree.
- Touched tests: 31 renderer tests and 110 electron tests pass.
- My own probes with real git repositories and on the real panels.

Not run: the full suites and the Electron app.
