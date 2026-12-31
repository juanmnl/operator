# Review: the Diff tab in the side panel

Date: 2026-12-30. Branch `operator/side-panel-diff` @ `5532e3b`, read against main `d08a14e`. Main is already merged into the branch, so there are no conflicts.

## Verdict: MERGE

The tab does what the write-up says, and Review is better than before. No finding loses work or blocks the app. M1 and M2 affect what Review shows, so I would fix them before the next release.

## Findings

### M1, medium: a large new folder can push the lane's own new files out of the list
`electron/src/main/worktree.ts`, `readDiff()`. New folders are now listed file by file, and the list stops at 1,000 files. New files come in alphabetical order.

I made a folder `node_modules` with 30,000 files that is not ignored, and a new file `src/mine.ts`. The list had 1,000 files from `node_modules` and "29,001 more changed files are not listed". `src/mine.ts` was not among them. This is also true in Review, where the folder used to be one row and `src/` had its own. Changed files that git already tracks are listed first and are not affected.

**Suggestion for Code:** show a new folder with more than, say, 100 files as one row with its file count.

### M2, medium: when the read fails, Review still says "No changes"
`src/renderer/components/session/DiffPanel.tsx`. With an error, Review shows "0 files", "No changes." and, at the bottom, "The changes could not be read: git took longer than 30 seconds". When main answers that there is no repository, Review shows only "0 files" and "No changes.", with no reason. The Diff tab handles both correctly. Before this branch, Review showed no reason in either case.

**Suggestion:** do not draw the diff body on an error, and name the missing repository.

### L1, low: switching lanes quickly starts several reads at once
"Never two at once" holds inside one panel. The panel is made again for each lane, and a read that has started is not stopped. With slow reads, the switches a, b, a, b, c, a left 6 reads running, 3 of them for lane a. No answer reached the wrong lane. **Suggestion:** keep the running read per lane in the store, and use it again.

### L2, low: many large new files cost a lot of memory in main
All new files are read, up to 1 MB each and 1,000 files, before the 8 MB limit is applied. With 600 new files of 1 MB, one read took 6.5 s and 745 MB, to send 8 MB. While the tab is shown this repeats 15 s after each read. The longest stop in main was 0.17 s, so the app does not freeze. **Suggestion:** stop keeping text once 8 MB is reached.

### L3, low: some names and settings still break a row
- A name with a quote or a tab (`q"uote.txt`), once git tracks it, is shown in git's quoted form without its letter, counts and dot. A path with ` b/` inside it (`x b/y.txt`) is shown as `y.txt`, also without them.
- With the user's setting `diff.submodule=log`, a moved submodule has no row, and its text stands under the file before it. The count still includes it.
- A `textconv` program from the user's settings still runs and changes the text shown. `--submodule=short` and `--no-textconv` would fix these two.

### Nits
- Review's header says "1000 files" when the bar below says "1000 of 30001 files".
- A change that the lane committed and then took back without committing gives "No changes" in the tab, while Review's Commit is enabled. Both are correct, but the tab could mention it. A test covers this on purpose.

## The eight points in the brief

1. **Main and Review:**
   - Commit still depends on `git status`, which did not change. I did not run a commit from Review.
   - Letters and counts are right for a rename, a deleted file, a binary file, spaces, accents, a submodule and a file in a merge conflict. When limits cut the text, the counts of files git already tracks still come from git. A new file over 1 MB is listed without a count.
   - 30,000 new files take 1.1 s.
   - The five main git commands stop after 30 s each. The two short ones (`merge-base` and `rev-parse`) have no time limit.
2. **When it reads:** as described. Not while hidden, and again when shown. A slow read keeps the last diff, a failed read is named, and an answer for lane A does not reach lane B. The exception is L1. A turn that ends while the whole window is hidden is made up for when the window returns (by reading).
3. **The dot:** right for staged, unstaged, new, and committed-then-edited files.
4. **Base branch:** named; "not found" and "none on record" both show only uncommitted changes and say so. When the base has moved ahead, its new files are not listed, so the diff is from the merge-base.
5. **Per lane:** open files and scroll position come back. Only the last 4 diffs are kept, each at most 8 MB of text. Closed lanes are forgotten.
6. **Large diffs, in Chromium at 360 px:**

   | Diff | Time |
   |---|---|
   | 1 MB in 500 lines of 2,000 characters, opens by itself | 0.2 s |
   | 1 MB in 25,000 lines, first 1,000 opened | 0.05 s |
   | 8 MB in 8 files, "Expand all" | 1.2 to 1.3 s |

   "Expand all" counts lines and not characters, so the last case is allowed. It is a short stop and not a freeze.
7. **Tabs:** old layouts load. One stored on Diff opens on Diff, and one stored on Plan is closed. An image opened from the Artifacts list goes back to it. Moving Preview to the main view closes the panel if it showed Preview, and leaves it open on Diff. Five tabs end at 341 of 360 px.
8. **A lane in the project folder:** yes, list its uncommitted changes against HEAD. Operator and Review work there, and "No worktree" tells the user nothing about them. It is a small change:
   - The panel must read without a branch, and have its own wording. The changes belong to the folder, and other lanes in it share them.
   - Main must first find the top folder of the repository. When I read from a subfolder, new files were listed without their text and with no counts.
   - It needs tests for both. This can be a separate task.

## What I ran
- Typechecks (root and both electron configurations): pass.
- Touched tests: 102 renderer tests in 6 files and 91 electron tests in 3 files, all pass.
- My own probes on real git repositories, on the real panels, and in headless Chromium.

Not run: the full suites and the Electron app.
