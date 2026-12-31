# Follow-ups to the Diff tab (Review #6475)

Date: 2026-12-30. Branch `operator/side-panel-diff-followups`, from main `458e982`. Not pushed.

Every finding of the review is fixed, one commit each, and a lane that works in the project folder now lists its uncommitted changes.

## What changed

| Item | Commit | Result |
|---|---|---|
| M1 | `829c81d` | A new folder with more than 100 files is one row with its file count, in the tab and in Review. Its body says "Not shown: a new folder with 150 files." The totals count the files in it. Files that git ignores are not counted. |
| M2 | `55b67ae` | On a failed read Review shows the error and no "0 files" or "No changes.". If it had read the diff before, that one stays. A missing repository is named, and the Merge, Commit and Discard buttons are not shown for it. After a failed read they stay. |
| L1 | `31affee` | The store keeps the running read of each lane and gives it to the next panel, so a lane never has two. The panel reads once more when that read ends, because it may be older than the lane's last edits. |
| L2 | `3457c2e` | A new file that does not fit in what is left of the 8 MB is not read. Of a binary file only the first 8,000 bytes are read. |
| L3 | `9755cdd` | Names with a quote, a tab, a backslash, a line break or ` b/` keep their letter, counts, dot and text, also when renamed. `--submodule=short` and `--no-textconv` are passed. |
| Header nit | `55b67ae` | Review's header and the bar below it use the same count. |
| Taken-back nit | `55a53d2` | The tab says "A committed change to 1 file was taken back, and that is not committed yet." |
| N | `38b8c2a` | See below. |

### A lane in the project folder
- The header says "Uncommitted changes in <folder>", with the full path when the pointer is on it.
- A line below it says: "This lane has no worktree. Everything not committed in this folder is listed, also what other lanes or you changed."
- It reads at the same times as for other lanes. It has no dots, because everything listed is uncommitted.
- Main finds the top folder of the checkout first, so a lane in a subfolder gets the changes of the whole checkout, with text and counts.
- A folder that is in no repository shows "No git repository".

### Two defects found on the way, also fixed
- A repository without a commit gave an error, because there is no HEAD. Everything in it is now listed as new. (In `38b8c2a`.)
- A file that became a link had two blocks in the diff. It now has one. (In `9755cdd`.)

## Measured
`worktreeDiff` alone, in Node, on made-up repositories, with the machine under heavy load:

| Case | Review's figure before | Now |
|---|---|---|
| 600 new files of 1 MB | 6.5 s, 745 MB | 0.5 s, 36 MB more memory |
| 30,000 files in an unignored `node_modules`, beside `src/mine.ts` | 1.1 s, `src/mine.ts` missing | 0.5 s, 2 rows, `src/mine.ts` listed |

## Limits to know
- The 1,000-file limit still applies to many new files that are not in one new folder, for example 2,000 new files in a folder git already tracks.
- A new folder is counted from its top: 60 files in each of two subfolders of one new folder make one row of 120.
- A line break in a name is shown as `\n`.

## Checks
- Both typechecks pass.
- Full suites, once each on `38b8c2a`: renderer 3,237 tests passed, Electron 1,802 passed.
- New tests with real git repositories cover M1 (150 new files in a folder, beside one new file), L2, L3, the taken-back change, a repository without a commit, and a lane in a subfolder of the project. The M1, taken-back and subfolder cases also run through the real panel. M2 and L1 are tested on the real components with prepared answers.

Not run: the Electron app. The new line for the project folder and the file count in a row have not been looked at on screen, nor at the panel's narrowest width.
