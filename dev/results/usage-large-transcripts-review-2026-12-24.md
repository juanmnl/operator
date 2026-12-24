# Review: transcripts over 512 MB in the usage totals

Branch `operator/usage-large-transcripts` @ `a144410` (code and tests in `26b4b6a`), merged in a
scratch worktree with main @ `477d735`. Main moved during the review; the branch still merges without
conflicts. The app was not launched.

## Verdict: MERGE

I found no difference in the tailer's behaviour, by reading or by test. The usage scan now reads every
transcript, and its totals match a separate count. There are three low findings, and none needs a fix
before merging.

## The tailer: same behaviour before and after

I ran the old and the new tailer side by side on the same random file histories, with the clock
fixed. The three size limits were scaled down (chunk 64 bytes, line 512, poll 700) so that every
branch was reached often. After each tick I compared the position, the replay window, the last-sent
positions, the full session state and every event sent.

**16,870 ticks over 1,205 file histories: no difference.** They included 2,814 truncations or
replacements, 2,228 partial appends, about 3,800 lines near or over the line limit, 693 ticks with an
injected error, and 8,745 ticks that ended before the end of the file. When I
changed the line limit in one copy, the comparison reported it on the first history.

| Point | Finding |
|---|---|
| Limit per poll (64 MB) | Same. It is checked before each chunk, and a skipped long line counts towards it, as before |
| Unfinished last line | Left unread, with the position at its first byte |
| Position after a partial read | Moves after each chunk's lines are applied. If one throws, the position stays at the start of that chunk, as before |
| Replay window and last-sent boundary | Code unchanged. Each record gets the same position |
| Truncation and replacement | Code unchanged, before the loop |
| One lane's failure | Still limited to that lane |
| Tick watchdog | Code unchanged. `transcript-stuck-tick.test.ts` passes |
| Line limit (256 MB) | Same, including where reading resumes after a skipped line |

The buffer is now reused between chunks. That is safe: each line is copied to a string before the next
chunk is read, and nothing keeps a reference to the buffer. Nothing outside `read` moves the position
while a read is running.

## Defects, by severity

### L1. Two full scans can run at once (already there)

`electron/src/main/usage.ts`, `load()`

Nothing shares a scan that is already running, so choosing another range during the first load starts
a second one. Code reported this. The totals stay right: two scans at once gave the same figures in
my test. The cost is time. My first load took 78 s with the machine at a load of about 25 to 45. I
agree with a separate task.

### L2. A folder whose name ends in `.jsonl` is reported as an unreadable transcript

It is opened as a file, fails, and is counted. It used to be ignored. The page would then say that
usage is missing when none is. There is no such folder on this machine. Fix: skip directories when
listing `.jsonl` files.

### L3. A file rewritten during the read can give mixed counts until the next load

`readTranscript` reads again only if the file became shorter. If it is emptied and rewritten to the
same size or more during the read, the result can hold old and new records. Its modification time has
changed, so the next load reads it again and corrects it. I found this by reading and did not
reproduce it. Claude Code normally only appends.

## The usage scan

- **Totals against a separate count.** I counted every transcript with a Python script of my own:
  8,233 files, 122,804 requests. Tokens per day are identical for all 36 past days. Only today
  differs, because lanes kept writing between the two counts.
- **Records and characters across chunks:** correct. Chunks are cut only after a newline byte, which
  never occurs inside a character.
- **Lines skipped before decoding:** safe. The test looks for the same two texts as before, on the
  bytes instead of the string, so it skips the same lines.
- **File appended to during the read:** the size is taken at opening, so the rest counts once on the
  next load. A last line without a newline also counts once.
- **De-duplication:** unchanged and correct. A turn repeated in a resumed session and one repeated in
  a subagent file each counted once.
- **Reuse of files already read:** by size and modification time. A rewrite of the same size was
  noticed, also when I set the old time back to the millisecond. Only a rewrite that keeps the exact
  time would be missed, as before.
- **File descriptors:** closed on every path. After 40 failed reads the number open was unchanged.
- **Unreadable count:** reaches the Tuning page and is not shown at zero. A broken link or a deleted
  file is not counted. The real scan reported 0.
- **Blocking.** The longest stall was 1.05 s on the first load and 0.2 s on a later one, with the
  machine busier than in Code's run (0.39 s). Peak memory was 332 MB. Code measured 2.2 s and 2.7 GB
  for the old version.

A line over 256 MB is skipped and not reported, as the write-up says.

## Findings from #5115

| Finding | Status |
|---|---|
| L1, id forms | Fixed. Claude Code 2.1.358 charges the same input and cache-read rates for both forms. Suffixes such as `-fast` still have no row, as agreed |
| L2, test for the flag in `computeTuning` | Fixed. The change I made last time now fails that test |
| L3, 100,000 tokens in the script | Fixed. It gives 0.10, and 0.50 at 100,001 |
| L4, home folder | Fixed. The script left nothing in the home folder |

## Checks run

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `build:main` | exit 0 |
| `tuning-plan-reading.test.ts` | 9 passed |
| All 15 `transcript*.test.ts` files, `line-chunks.test.ts`, `usage.test.ts` | 17 files, 331 passed |

There is no `sent-positions` test file; those cases are in the transcript tests. I did not run the
full suites, because nothing failed.

## Recommendation

Merge. Code should then share the running scan (L1) and can fix L2 in the same task.
