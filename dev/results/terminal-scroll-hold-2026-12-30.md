# A scrolled-up terminal stays where it is

Date: 2026-12-30. Branch `operator/terminal-scroll-hold` from main `988632d`, last code commit `6ce5ba2`. Not merged,
not pushed. **A real trackpad and the Electron app were not tried.** The tests use the real TerminalPane with xterm 6.0.0
in headless Chromium, with simulated wheel events.

Causes and measurements: `terminal-scroll-bounces-to-bottom-2026-12-30.md` (Research).

## F1. The wheel while lines arrive (`812d9ac`)
- `src/renderer/lib/terminal-wheel.ts` (new) adds up the pixels of the wheel events and scrolls whole rows with
  `scrollLines`. The view leaves the bottom after one row's worth of pixels, and xterm then stops following output.
- `TerminalPane.tsx` uses it for every wheel event in the normal buffer. It replaces the branch that ran only with mouse
  tracking on. In the alternate buffer xterm still turns the wheel into arrow keys.
- Distance per event is the one xterm uses. Option is still 5 times as far. Sideways scrolls do nothing. Line and page
  modes work. Nothing is written to the pty.

## F2. A change of size while scrolled up (`fd8b967`)
- `fitKeepingView` in `terminal-options.ts` marks the line at the top, fits, and scrolls to the marker. At the bottom the
  view stays at the bottom. `doFit` and the fit on returning to a lane both use it. The marker is always disposed.
- If the marked line was dropped from a full buffer, the oldest line left is shown.
- If all rows below fit on screen after the change, the view counts as at the bottom and follows output again.

`6ce5ba2` only moves the test harness to `scripts/terminal-scroll/`, see Results.

## What will feel different
- **Scrolling is slower in a lane whose app has mouse tracking on.** The old branch moved at least one row per event,
  however small. Now 2 px events move a row about every 6 events, as in lanes without mouse tracking. A mouse wheel step
  goes from about 5 rows to about 3. If that is too slow, the distance is one line in `pixels()`.

## Tests
`src/renderer/components/terminal/terminal-scroll.browser.test.ts`, 31 cases in Chromium. "Returned" counts how many of the 60
events left the view at the bottom.

| 60 events up | Returned, before | Returned, now |
|---|---|---|
| 2 px, no output | 3 | 0 |
| 2 px, a line every 25 ms | 60 | 0 |
| 2 px, a line every 40 ms | 60 | 0 |
| 2 px, a line every 100 ms | 3 | 0 |
| 6 px, a line every 40 ms | 1 | 0 |
| 2 px, a line every 40 ms, full buffer | 60 | 0 |

| Scrolled up, change of size | Top line before the fix | Now |
|---|---|---|
| taller | L00332 to L00316 | same line |
| shorter | L00332 to L00342 | same line |
| wider | L00332 to L00415 | same line |
| narrower | L00265 to L00212 | same line |

After each change of size the next wheel step moves exactly 5 rows, as any other.

Also covered: scrolling down reaches the bottom and follows; a full buffer from further up; heavy output during two changes of
size; a marked line that is dropped; a wrapped line at the top; a hidden pane is not fitted; returning to a lane goes to the
bottom; unmounting during a change of size; no bytes sent in the normal buffer with mouse tracking on; Shift+PageUp and
Shift+End; typing; scrollbar drag; selection past the top edge; find; the link card closes on the wheel. With F1 undone 8 cases fail,
with F2 undone 9 of the first 30. The wrapped-line case was checked by removing the line it covers.

The helper has 8 unit tests. Two canaries in `terminal-activation.test.ts` fail if xterm's private `_sync` or row height is renamed.

### Running the Chromium test
- Locally: `npx vitest run src/renderer/components/terminal/terminal-scroll.browser.test.ts`, about 16 seconds. It is also part of
  `npm test`. It uses `CHROME` if set, else a browser Playwright downloaded before. It downloads nothing.
- In CI's renderer job it uses the installed Google Chrome. I tried that way here with this Mac's Chrome: 31 passed in 32 seconds.
  The published software list of the `macos-15` runner has Chrome.
- Where no browser is found the cases are skipped with one line that says so. On CI that is a failure.

## Results
- Root and electron typechecks: pass.
- Renderer suite, once: 3068 passed, 1 failed. The guard in `approval-gates.test.ts` against new pty write paths found the word
  `terminalWrite` in the test harness, where it is a stand-in. I moved the harness and left the guard as it was. After that the guard and
  all terminal tests passed (13 files, 320 tests). The full suite was not run again.
- Electron suite, once: 1738 passed.

## To try by hand
1. In a lane that is printing, scroll up slowly on the trackpad. The view must stay up.
2. Open and close the side panel while scrolled up. The same text must stay at the top.
3. Judge the scroll speed in a Claude Code lane.

---

# Fixes for Review #6446

Date: 2026-12-30. Last code commit `95f0354`. Not merged, not pushed. A real trackpad and the Electron app were not tried. The parts above that
these fixes made wrong are corrected.

## S1. A 1 px touch at the bottom (`9ba7528`)
The rule is removed. Leaving the bottom takes one row's worth of pixels.

| Case | Result |
|---|---|
| 60 events of 2 px, a line every 25 or 40 ms, or none | leaves the bottom at event 6, then 0 events back at the bottom |
| 2 px, a line every 40 ms, full buffer | 0 events back at the bottom |
| One event of 1 px up at the bottom, then 30 lines | still following |
| Scroll down to the bottom, 1 px up, then 30 lines | still following |

With the old rule put back, the last two are 31 rows behind, as Review measured. "Back at the bottom" now counts only events after the view has left it,
because the first five no longer leave it.

## S2. Interrupted test runs (`9ca2f21`)
Cause: when the main vitest process is gone, vitest in the worker reports an error to it. That fails, and the failure is reported too,
without end. No timer or promise gets a turn, so a normal shutdown cannot run. The worker now ends itself at once on SIGINT, SIGTERM, SIGHUP, and
when the main process disconnects. Chromium exits when its pipe to the worker closes.

| Stopped about 5 to 7 s in | Left before | Left now, after 3, 10 and 15 s |
|---|---|---|
| Ctrl-C (SIGINT to the process group) | the worker, 89 to 97% CPU | nothing |
| Only the main process, SIGKILL | the worker and Chromium (Review's run) | nothing |
| Only the main process, SIGTERM | not measured | nothing |
| Only the worker, SIGKILL | not measured | nothing |

After cases that timed out, no vitest or Chromium process of the run was left. An interrupted run leaves Playwright's temporary profile folder in the
system's temp folder (about 100 KB).

**Also found (`95f0354`):** the limit of 60 seconds per case did not apply. Cases made with `it.extend` do not take it from `describe`, so they ran with
vitest's 5 seconds. It applies now. This is a commit of its own.

## S3. A pane so tall that all text fits (`b71952a`)
The lane is followed again. The new case fails without the fix, 51 rows behind. It uses one more private xterm call, covered by the canary test.

## S4. No browser on CI (`d80e485`)
With `CI` set and no browser, one test fails and says what is missing. Without `CI`, the cases are skipped and one line says so. I tried both by making
the search find nothing.

GitHub's published list for the `macos-15` image (arm64 20261215.0602.1, x64 20261215.0925.1) has **Google Chrome 159.0.8154.59** in both. The list does not
give the path. The test looks in `/Applications`.

## Not changed
The speed with mouse tracking on, as asked, and S5.

## Results
- Root and electron typechecks: pass.
- Renderer suite, once, on `95f0354`: 186 files, 3072 tests, pass. It includes the 34 Chromium cases.
- Merges into main `1a899a1` without conflicts. Tests were not run on the merged result.
