# The lane's diff is back in the side panel

Date: 2026-12-30. Branch `operator/side-panel-diff`: work `95bbfd4`, then main `d08a14e` (with the Artifacts tab) merged in at `dfd8867`. Not pushed.
**The Electron app was not run.** What was run instead is under Checks.

## What the tab does
- **Diff** is beside Artifacts in the tab row, and in the command palette as "Side panel: Diff". A stored layout from before loads; one stored on Diff opens on Diff.
- It compares the lane with its base branch and names it ("Compared with main"). When the base cannot be found, or none is on record, it says that only
  uncommitted changes are shown.
- Files with status letters, renames under the new path, and added and removed counts, through the same `DiffBody` as Review. A dot marks a file with uncommitted
  changes; its tooltip says if the file has committed changes too. This is per file, not per line. It costs one more git command per read.
- Read-only: the buttons are Refresh, Expand or Collapse all, and the files. Commit, merge and discard stay in Review.
- **It reads the diff** when the tab is shown, when the lane's turn ends, on Refresh, and 15 s after the last read while the window has focus. Never while the tab is
  hidden, and never two at once. The time of the last read is shown. A failed read names its error and keeps the last diff.
- Each lane keeps its open files and scroll position until it is closed (in memory, not after a restart).
- Plain empty states: no worktree, no git repository, no changes.

## Large diffs
- Files start open up to 10 files and 500 lines, and closed past that. Only open files draw lines, 1,000 at a time. A line over 2,000 characters is cut.
- "Expand all" is off when it would draw over 10,000 lines.
- Main sends at most 1 MB of changes per file, 8 MB in all and 1,000 files. What is left out is named in the list. Binary files are named, without their bytes.

## Changes that Review gets too
Review uses the same `worktreeDiff` and `DiffBody`, so the limits above apply there, except that its files always start closed. Also fixed in both:
- When the first line of `git status` was an unstaged change, the list had an extra file with a cut-off name, so the count was one too high.
- A new folder was one entry without text. Its files are listed now, also with spaces or accents in their names.
- The user's git settings (external diff tool, other prefixes) no longer break the diff.
- Reading the diff no longer takes git's index lock, which could make a lane's own commit fail.
- A diff that cannot be read says so. Before, it looked like no changes.

## Checks
- Both typechecks pass, also after the merge.
- Full suites, once each, on `95bbfd4` before the merge: renderer 3128 passed, Electron 1783 passed. After the merge only the touched tests ran: 125 and 19 passed.
- **Real panel on real git worktrees** (jsdom): committed only, uncommitted only, both, base not found, no base, no worktree, no repository.
- **Whole app on the mock bridge** (jsdom): the tab, two lanes with their own changes, a lane without a worktree, a read when a turn ends, none once the panel is closed.
- **Headless Chromium**, the real panel at 360 px with all five tabs: nothing goes past the edge. A made-up diff of 7 MB and 1,000 files draws in about 0.2 s; opening a
  9,000-line file takes about 0.1 s.

## To try by hand
1. Open Diff on a lane that has committed work, and on one that is working. When its turn ends the list must update.
2. Drag the panel to its narrowest, and switch lanes with files open.

## Choices to know about
- A lane that works in the project folder shows "No worktree", as the task says, so its uncommitted changes are not listed.
- When Preview moves to the main view, or an image opened from the terminal is closed there, the panel closes and does not turn to Diff.
