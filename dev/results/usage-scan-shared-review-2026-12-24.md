# Review: one usage scan shared between calls (#5124, L1 to L3)

Branch `operator/usage-scan-shared` @ `48b27f7` (code and tests in `bd37f92`), merged in a scratch
worktree with main @ `c524a1d`. The app was not launched.

## Verdict: MERGE

L1, L2 and L3 of #5124 are fixed. I found no wrong total. There are two low findings, and neither needs a
fix before merging.

## Findings, by severity

### F1. A page opened during a scan can show figures that are older than before this change

`electron/src/main/usage.ts`, `load()`

A call made during a scan gets that scan. A file read at the start of the scan is not read again for the
later caller, so its newest records can be missing by up to the length of the scan. That was 61 s in my
first load and about 2 s in later ones. Before, the second caller made its own scan and got newer data.

The Tuning page asks for data only when it opens or the range changes, so the figures stay until then.
A change of range more than 30 s after the scan ended reads the changed files again. Code states this rule
in the code and the write-up. I agree with it: the alternative is a second full scan.

### F2. A `.jsonl` link that points to itself is counted as unreadable

`stat` fails with `ELOOP`, which is not treated as "gone". The page then reports one unreadable
transcript. There is no `.jsonl` link of any kind under `~/.claude/projects` on this machine. No fix is
needed.

## L1: the shared scan

- **Own range, complete result.** I made 849 calls with three ranges at every step from the start of a scan
  until after its end, including the moment it settles. Every total was right, and each of the 40 files was
  read once.
- **Errors.** When the scan throws, all waiting calls fail with that error and the next call scans again.
  There was no unhandled rejection. The in-progress state is cleared on success and on failure.
- **Shared data.** I overwrote everything in one caller's answer. The next caller's answer was unchanged.
  Each function builds its own lists and only reads the shared records.
- **Two ranges in a row.** The answers now arrive in the order of the calls, so the page ends on the range
  chosen last.

## L2: folders and links

A folder named `*.jsonl` and a link to one are skipped. A link to a transcript is read, and its turns count
once. A link that leads back to the parent folder is not followed. `unreadable` was 0 in all these cases.

## L3: the second read

- **At most two reads,** also when the file changes during both.
- **No double counting.** Each read starts with empty lists. A file that grew during both reads gave the
  records of the second read, and the rest on the next load. A file rewritten during both reads gave the
  right total on the next load.
- **Stored entry.** It has the size and time taken before the second read, so a later change is noticed.
- **Cost with active lanes.** An active file is read twice only if it changes while it is being read, not
  on every load. On the real transcripts, with lanes running:

| Load | Time | Data read | Files read | Read twice |
|---|---|---|---|---|
| First | 61.5 s | 12.3 GB | 8,231 | 1 file, 439 MB extra |
| Later 1 | 2.3 s | 479 MB | 5 | none |
| Later 2 | 2.5 s | 588 MB | 3 | 1 file, 80 MB extra |
| Later 3 | 1.4 s | 177 MB | 3 | none |
| Later 4 | 2.3 s | 536 MB | 5 | none |
| Later 5 | 2.2 s | 271 MB | 5 | 1 file, 80 MB extra |

The extra data was about 4% on the first load and 8% over the five later ones. Later loads stayed below the
3.5 s Code measured earlier. The worst case is twice the time for one file: a 400 MB transcript that was
written to every 20 ms took 0.55 s instead of 0.25 s. The load average was about 30 to 60, so the times are
approximate. Each of these loads was two calls with different ranges, 50 ms apart.

## `resetUsageCache` during a scan

The app never calls it: outside the tests, only its definition mentions it. The line Code names as untested
(`if (running === own)`) is correct from reading.

## Checks run

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `build:main` | exit 0 |
| `usage.test.ts`, `line-chunks.test.ts` and all `transcript*.test.ts` | 17 files, 338 passed |

The full suites were not run, because nothing failed.

## Recommendation

Merge. No follow-up is needed.
