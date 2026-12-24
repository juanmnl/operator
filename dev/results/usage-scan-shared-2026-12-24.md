# One usage scan shared between calls (2026-12-24)

Code lane. Branch `operator/usage-scan-shared`, from main @ c524a1d. Code and tests: bd37f92. Follow-up to Review #5124. Not merged, not pushed, not checked in the running app.

## Result

All three findings are fixed. L3 did reproduce in a test. The changes are in `electron/src/main/usage.ts` and its test file only.

Real transcripts (about 11.8 GB), Electron 43 runtime without the app. The 30-day range is asked for two seconds after the 7-day one:

| | Before | Now |
|---|---|---|
| 7 days ready | 92 s | 44.5 s |
| 30 days ready | 92 s | 44.5 s |
| Data read | 23.7 GB | 11.8 GB |

These are single runs on a busy machine (load average 27 to 40 on 10 cores), so the times are approximate. The amount of data read does not depend on load.

## L1: calls made during a scan share it

A call made while a scan runs waits for that scan. The scan always covers every transcript, and each caller applies its own range afterwards.

| Risk | What happens |
|---|---|
| Call arrives mid-scan | It gets complete figures for its range. Tested with four calls of different ranges and types during the first file; each file is read once |
| Scan fails | Every waiting call gets the error. The next call starts a new scan |
| Forced refresh during a scan | No such call exists in the app. The rule is that a call gets the scan already running. A record written to a file after the scan read it appears in the next scan, as it already does for calls answered from the 30-second cache |
| Per-file cache with two callers | Only one scan writes to it. After two callers, a file that grew is the only one read again |

`resetUsageCache`, used only by tests, does start a new scan. The older scan then answers its own callers and does not write to either cache.

## L2: folders named like transcripts

A folder whose name ends in `.jsonl`, or a link to one, is skipped. A link to a transcript file is still read.

## L3: a file rewritten during the read

The test empties a file during its first read and writes new content of the same size, then of a larger size. The old code returned 102 tokens: 100 from the old file and 2 from the new one. The right answer is 7.

Now a file whose size or modification time changed during the read is read once more. Three consequences:

- **A file that only grew is also read again**, because size and time do not tell the two cases apart. The new records then count at once, not on the next load. In the run above no file needed it.
- **At most two reads.** If the file changes during the second read too, that result is used, and the next load reads it again because its modification time differs.
- **The inode is not compared.** If another file is renamed over the transcript, the open handle keeps reading the old file to its end, so the records do not mix. The next load reads the new file.

## Checks

| Check | Result |
|---|---|
| Root tsc | exit 0 |
| Electron typecheck | exit 0 |
| `build:main` | exit 0 |
| `usage.test.ts`, `line-chunks.test.ts` and all `transcript*.test.ts` | 17 files, 338 passed, 0 failed |

The full suites were not run, as you asked.

Seven new tests were added, and the append test now expects the new record at once. On the old code seven tests fail. The error test passes there too, because separate scans each fail by themselves. I broke the new code in eight ways and a test failed for seven. The eighth is not covered: if the test-only reset runs during a scan, the end of the older scan could make a later call start an extra scan. The app never calls that reset.

## Limits

- A file rewritten during both reads can still give mixed counts until the next load.
- The first load still takes tens of seconds. This change only stops it from being done twice.
