# Transcripts over 512 MB in the usage totals (2026-12-24)

Code lane. Branch `operator/usage-large-transcripts`, code and tests in 26b4b6a. Not merged, not pushed, not checked in the running app.

It starts from `operator/usage-rates` @ 09ad40b, so that the totals could be compared at the corrected rates. That branch had to merge first, and it did (main @ ed59581).

## Result

The app's scan now reads every transcript. For the measured week (2026-12-16 21:41 to 2026-12-23 21:41 local):

| | Requests | Cost |
|---|---|---|
| App's scan, before | 27,623 | $2,792.41 |
| App's scan, now | 40,770 | **$4,596.58** |
| Every transcript, measured separately for report #5112 | 40,770 | $4,596.58 |

The Tuning page counts whole UTC days, so the number it shows differs a little.

## What changed

- **One chunked reader.** The tailer's reader from 0.31.1 could not be called from outside: it was a loop inside `read()` that moved the tailer's own position. I moved the loop, with its limits, to `electron/src/main/line-chunks.ts`, and both callers use it. The tailer keeps its 64 MB limit per poll and still leaves an unfinished last line for later. Its buffer is now reused between chunks.
- **The usage scan** reads 8 MB at a time. It skips lines it has no use for before decoding them.
- **Files that cannot be read** are counted, and so are folders. The Tuning page then says, for example: "Operator could not read 2 transcript files or folders. Usage recorded there is missing from every number on this page." A file deleted during the scan is not counted.

## Behaviour in the cases you listed

| Case | What happens |
|---|---|
| Record across two chunks, character split between them | Read whole. Chunks are cut only at line ends |
| File appended to during the read | Read up to its size at opening. The rest is counted on the next load, once |
| File replaced by a shorter one during the read | Read once more from the start |
| Last line with no newline | Counted if it is a complete record. Half a record is counted when it is complete |
| Malformed lines | Skipped one by one, as before |
| Unreadable file or folder | Counted and shown; the others are still read |
| Line over 256 MB | Skipped and **not** reported. This is the tailer's existing limit |

Each case has a test except the malformed count, which shares the unreadable-file test. One test builds a file over 536,870,888 bytes in a temp folder and removes it. I broke the code in nine ways, and a test failed each time.

## Files under the limit are unchanged

I parsed the real transcripts with the old and the new code and compared them file by file. All 8,224 files that did not change between the two reads gave identical records. Seven were being written at the time and were not compared. The other four are the large ones: 588, 649, 698 and 1,103 MB.

## Time, blocking and memory

Full first load of about 8,240 files, 11.4 GB, in Electron 43's own runtime, without the app. The old code skips the four large files (3 GB), so it does less work.

| | Before | Now |
|---|---|---|
| First load | 56 s | 43 s |
| Longest time the process did not respond | 2.2 s | 0.39 s |
| Peak memory (RSS) | 2.7 GB | 0.25 GB |
| Later load, only changed files read | 27 s | 3.5 s |

- **The machine was busy** (load average about 26 on 10 cores), and these are single runs, so the times are approximate. On plain Node with less load, before the line-skipping change, the first load took 41 s before and 24 s after.
- **Blocking.** Reading in chunks lets the process do other work between chunks, so I added no extra pause. No single run of work used more than 30 ms of the main thread's CPU. The longer waits in the table came from other programs using the processor.
- **The 1.1 GB file alone:** 1.6 s, peak 91 MB, of which 63 MB is the runtime itself.

## From Review #5115

- **L1.** `claude-3-5-sonnet-v2@20241022` and dotted versions such as `anthropic/claude-opus-4.6` now find their own price. Claude Code 2.1.357 charges the same input, output and cache rates for both.
- **L2.** A test covers `priceKnown` in `computeTuning`.
- **L3.** `dev/measure-claude-rates.mjs` now also sends exactly 100,000 tokens. Haiku 5.5 charges $0.10 there and $0.50 at 100,001.
- **L4.** The script gives Claude Code the temporary folder as `HOME`.
- **Rates that were corrected but not mentioned:** `claude-opus-4-0` from 5/25 to 15/75, and `claude-3-5-haiku` from 1/5 to 0.80/4. I added this to the rates write-up too.

## Checks

| Check | Result |
|---|---|
| Root tsc | exit 0 |
| Electron typecheck | exit 0 |
| Root vitest suite, one run | 164 files, 2786 passed, 0 failed |
| Electron vitest suite, one run | 80 files, 1356 passed, 0 failed |

I made the line-skipping change in `usage.ts` after the two suite runs. After it I ran the electron typecheck (exit 0) and every electron test file that depends on the changed modules: 24 files, 499 passed.

## Left out

- **Two scans can run at once.** Choosing another range on the Tuning page during the first load starts a second full scan. This was already so. Sharing the running scan is a small change, and I recommend it as a separate Code task, because the first load still takes tens of seconds.
- `computeUsage` and `computeInsights` do not return the unreadable count. No page uses them today.
