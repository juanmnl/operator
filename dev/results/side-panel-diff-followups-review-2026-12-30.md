# Review: follow-ups to the Diff tab

Date: 2026-12-30. Branch `operator/side-panel-diff-followups` @ `0e62d98`, code `38b8c2a`, from main `458e982`. It merges into that main without conflicts.

## Verdict: MERGE

M1, M2, L2, L3, both nits and the new part N work. L1 is fixed for slow reads, but it adds R1 below: a read that never ends blocks that lane's tab. That needs a git command or a file read that hangs, which is rare, and nothing is lost. I would fix R1 next.

## Findings

### R1, medium: a read that never ends blocks the lane's later reads
`src/renderer/lib/lane-diff.ts`, `read()`, and `electron/src/main/worktree.ts`, `readDiff()`.

The store gives the running read to every later panel of the lane, and has no time limit. I made one read never end. After 20 minutes, a switch to another lane and back, and a click where Refresh is, the lane had not started another read. It shows "Reading…" with Refresh off. A different folder or base for the same lane waits behind it too. Other lanes work. Reloading the window clears it. Before this branch, a lane switch started a new read.

It can happen in main. The main git commands stop after 30 s, but `merge-base` and the `rev-parse` calls for HEAD and the branch have no limit, and neither do file reads. With a `git` whose `merge-base` hangs, `worktreeDiff` was still running after 40 s.

**Suggestion for Code:** give those git commands the same 30 s limit, and let the store forget a read after about 2 minutes.

### M1b, low to medium: a lane's own large new folder cannot be read
A new folder with 120 files, such as `src/new-feature/`, is one row, and opening it says only "Not shown: a new folder with 120 files." If `src/` itself is new, the row is just `src/`. Before a commit, neither the tab nor Review shows what is in it, and Merge in Review commits it. After a commit all files are listed one by one.

I suggested the limit of about 100 in #6475. It is too strict for this case. **Better:** list the files as long as everything fits in the 1,000 rows, and turn the largest new folders into one row only when it does not. `node_modules` would still be one row. This can follow later.

### N1, low: a home folder that is a git repository
Some people keep their settings files in a repository in their home folder, with git set to hide new files. For a project below it that has no repository of its own, the tab now reads the whole home folder and lists its new files, for example `Documents/private.txt`. It does not follow that git setting. It repeats this 15 s after each read while the tab is shown. Going through Documents could also cause a macOS privacy prompt; I did not test that. **Suggestion:** when the top folder is the home folder, list only the project's folder.

### Nits
- At 360 px, a five-digit count makes "30121 uncommitted" run into "Collapse all".
- In a bare repository the tab shows git's own text, "fatal: this operation must be run in a work tree".
- When a committed change was taken back, Review still says only "No changes." while Commit is enabled. The tab explains it.

## The six points in the brief

1. **N, a lane in the project folder:**
   - **Project in a subfolder of a repository:** changes outside the project are listed too. I think this is right. A lane with a worktree also shows the whole repository, and the header names the top folder. The exception is N1.
   - **Review, Commit, Discard and Merge** are not offered for such a lane. The Review button and the panel both need a worktree branch, and this branch does not change that code (by reading).
   - **Not a repository:** says so. **No commit yet:** added and new files are listed as new. **Bare repository:** an error, see the nit.
   - **A folder inside another lane's worktree:** lists that worktree's changes, not those of the main checkout.
2. **M1:** my `node_modules` case gives 2 rows, with `src/mine.ts` listed, and a count of 30,001 files, in 0.5 s. A folder of 100 files is listed file by file, and one of 101 is one row. Two subfolders of 60 make one row of 120. Ignored files are not counted. The function behind Commit committed all 531 files of my test, including those in one-row folders. New repositories inside the lane's folder are still named.
3. **L2:**
   - 600 files of 1 MB: 1.7 s and 28 MB more memory. 9 files had text, 592 said why not, and none looked unchanged.
   - Binary files: git also looks only at the first 8,000 bytes. A file whose first zero byte comes later is text for git and for the tab, so they agree.
4. **L3:** 11 odd names (quote, tab, backslash, line break, ` b/`, spaces at the ends, accents and control characters) keep their letter, counts and text when changed, added, new and renamed. A file that became a link, and a link that became a file, have one row with both parts.
5. **L1:** switching a, b, a, b, c, a gives 3 reads, one per lane (6 before). Lane a is read once more afterwards, as intended. See R1 for a read that never ends.
6. **M2 and nits:** on an error Review shows only the error, and a missing repository is named without the buttons. The header and the bar both say "1 of 29002 files". The tab says that committed changes were taken back.

## What I ran
- Typechecks (root and both electron configurations): pass.
- Touched tests: 41 renderer tests in 4 files and 103 electron tests in 3 files, all pass.
- My own probes on real git repositories, on the real panels, and in headless Chromium at 360 px. Nothing goes past the panel's edge.

Not run: the full suites and the Electron app.
