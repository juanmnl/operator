# Second follow-ups to the Diff tab (Review #6482)

Date: 2026-12-30. Branch `operator/side-panel-diff-followups-2`, from main `49ed9bb`. Not pushed.

Every finding of the review is fixed, one commit each.

## What changed

### R1: a read that never ends (`671f3ef`)
- `merge-base` and the questions about HEAD stop after 30 s, like the other git commands. The read then fails with "git took longer than 30 seconds". It does not say that the base branch is missing.
- Reading the text of all the new files stops after 30 s in total. The rest of the diff is still shown, and the files not read say "Not shown: reading the new files takes too long."
- A file read that hangs cannot be stopped, and it holds one of the few threads that all file work in main shares. So main reads no other new file in that checkout until it ends. Without this, a retry every 15 s would soon hold all of them.
- The store gives a read up after 2 minutes. The tab says "The changes could not be read: the read timed out after 2 minutes", and Refresh works again. A later answer of that read is dropped.

### M1b: a lane's own large new folder (`80905dd`)
- New files are listed one by one while the whole list fits in 1,000 rows. When it does not, the largest new folder becomes one row with its count, then the next largest, until the list fits.
- "N more changed files are not listed" now counts the files in a folder row that did not fit.

### N1: a home folder that is a repository (`17be425`)
- **Project below the home folder, without its own repository:** only the project's folder is read. The header names that folder.
- **The project is the home folder itself:** changes to files git tracks are listed. New files are not looked for, because that would go through the whole home folder on every read. The tab says "New files are not listed, because this is your home folder."
- **Git's setting that hides new files** (`status.showUntrackedFiles=no`) is followed when there is no base branch, in any repository. The tab says so. It is not followed for a lane compared with its base, because Merge takes the lane's new files along and the user should see them first.

### Small fixes (`298eb0f`)
- At 360 px a long "uncommitted" count is cut with "…" before "Collapse all". The whole text is in its tooltip.
- A bare repository shows "this folder is a bare git repository, which has no working files".
- Review says "Committed changes to 2 files were taken back, and that is not committed yet." It also says when new files are hidden.

## Measured
`worktreeDiff` alone, in Node, with the machine under heavy load:
- 30,000 files in an unignored `node_modules` beside `src/mine.ts`: 0.6 s, 2 rows, `src/mine.ts` listed.
- 600 new files of 1 MB: 0.4 s, 39 MB more memory.

## Limits to know
- Only the top new folder can become one row. If a lane creates `app/` with an unignored `app/node_modules` inside, the row is `app/`, and its own files are not listed.
- More than 1,000 new files that are not in new folders are still cut at 1,000.
- A single read runs about ten git commands of at most 30 s each, so a very slow repository can reach the 2 minutes. Main then still finishes the old read while a new one starts.
- Review has no limit of its own for the whole read. It relies on the limits in main.

## Checks
- Both typechecks pass on `298eb0f`.
- Full suites, once each on `298eb0f`: renderer 3,240 tests passed, Electron 1,809 passed.
- New tests with real git repositories:
  - R1: a `git` stand-in that hangs on `merge-base`, and on each of the two questions about HEAD; and a file read that hangs. These tests use a limit of 5 s instead of 30 s.
  - M1b: 1,200 new files beside `src/mine.ts`; a new folder of 120 files alone; three large folders (300, 500 and 700 files), also at exactly 1,000 rows and one more.
  - N1: a project below a home folder that is a repository, the home folder itself, and the setting that hides new files.
  - A bare repository.
- The 2-minute limit is tested on the real panel with prepared answers and a test clock, including a late answer.
- The tab at 360 px was looked at in headless Chromium: nothing goes past the edge, with counts of 30,121 and 130,121 files and with all three notes shown.

Not run: the Electron app.
