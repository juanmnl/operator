# Review: a scrolled-up lane terminal stays where it is

Date: 2026-12-30. Branch `operator/terminal-scroll-hold` @ `8ff9f98` (last code commit `6ce5ba2`), from main `988632d`.
It merges into main `a96fd71` without conflicts.

## Verdict: HOLD

Both fixes work: the bounce is gone and a size change keeps the text. Two things should change first, S1 in the wheel
code and S2 in the new test. Both are small.

## S1. Medium: a 1 px upward touch at the bottom stops the lane from following its output
`src/renderer/lib/terminal-wheel.ts`, `createWheelRows`, the `view.atBottom` line

Any upward event at the bottom moves one row, and xterm then stops following. Nothing on screen says so. New output
collects below the view, and in a Claude Code lane the prompt goes with it.

Real TerminalPane in headless Chromium, 30 lines printed after the gesture:

| Gesture | main `988632d` | This branch |
|---|---|---|
| One event of 1 px up at the bottom | still following | 31 rows behind |
| Scroll down to the bottom, then one event of 1 px up | still following | 31 rows behind |

The second case matters most: a small reverse movement when the fingers lift undoes the scroll back to the bottom.
Going back down takes 9 events of 1 px. I used simulated events, so how often a real trackpad does this is not measured.

**The rule is not needed for the fix.** The pixels are added up outside xterm, so new lines cannot reset them. I removed
the line in a scratch copy: 60 events of 2 px with a line every 25 or 40 ms still left the bottom and stayed up, 7 to 8
rows instead of 10, and both gestures above kept following. Leaving the bottom after half a row would also do. The tests
that expect the first event to leave the bottom need to change with it.

## S2. Medium-low: interrupting the test run leaves a process that uses a full CPU core
`src/renderer/components/terminal/terminal-scroll.browser.test.ts`, `scripts/terminal-scroll/browser.mjs`

| How the run was stopped, about 7 s in | What was left |
|---|---|
| Ctrl-C (signal to the whole process group) | one vitest worker, 64 to 96% CPU, still there after 45 s |
| Only the main vitest process stopped | the worker and its Chromium, still there after 2 minutes |
| Ctrl-C on a control test without a browser | nothing |

This is part of `npm test`, which lanes run and interrupt often. A finished run, a failed build of the harness and a
wrong `CHROME` path left nothing behind. I stopped every process I had left.

## Low and nits

- **S3. Low, also on main.** Scroll up, then make the pane so tall that all text fits. The lane does not follow
  afterwards: 60 more lines left the view 44 rows up. `fitKeepingView` handles this case only when `top > 0`.
- **S4. Low: CI can skip all 31 cases without saying so.** Where no browser is found they are skipped, and only the
  electron job lists its skipped tests. Failing when `CI` is set and no browser is found would show it. I did not check
  that the `macos-15` runner has Chrome. With `CI` set and no Playwright browser, this Mac's Chrome ran all 31.
- **S5. Nit, also on main.** A size change while a fullscreen app is open still moves the scrolled-up text underneath
  (L00336 to L00325).

## The cases in the brief

1. **Writes to the pty: correct.** In the normal buffer every wheel event stops at Operator's handler, before xterm. With
   mouse tracking on, nothing was written in any run. In the alternate buffer the event goes to xterm as before. The
   guard in `approval-gates.test.ts` is unchanged and passes. It reads `src/renderer`, and the app does not import the
   moved harness, so the move hides no app code.
2. **Wheel arithmetic: correct apart from S1.** Part rows are kept, a change of direction starts from zero, and line,
   page, Option, diagonal and sideways events are right. Scrolling down reaches the exact bottom and follows again.
   Momentum events are ordinary small events here.
3. **Speed with mouse tracking on.** It is slower only for small events and faster for large ones:

   | Events | Rows before | Rows now |
   |---|---|---|
   | 60 of 2 px | 60 | 10 |
   | 30 of 8 px | 30 | 17 |
   | 10 of 40 px | 20 | 27 |
   | 5 of 120 px | 25 | 41 |

   **The old speed can be kept without the bounce.** With the old distance for tracking lanes put back in a scratch copy,
   no run returned to the bottom, because whole rows are scrolled either way. I would leave it as it is until the user has
   tried it: Research found no mouse tracking in its captures of Claude Code.
4. **Size changes: correct apart from S3 and S5.** The marker is removed on every path. Twelve sizes in a row, as in a
   panel drag, kept the same top line each time; main moved it. The bottom, a dropped line, a wrapped line and a hidden
   pane behave as the write-up says. Returning to a lane still goes to the bottom. The canaries cover the private calls.
5. **Link card, find, selection, scrollbar and keyboard: correct.** Covered by the browser tests, which I ran.
6. **The Chromium test:** 14 s alone here, with limits of 60 s per case and 120 s for the start. A finished run cannot
   hang. See S2 and S4.

## What was run

- Root and both electron typechecks on the branch, and the root typecheck on the merge with `a96fd71`: pass.
- On the branch: 31 Chromium cases and 26 unit tests, pass.
- On the merge: 138 tests in 5 files, pass, with the Chromium cases and the write guard.
- Probes on main, on the branch and on two scratch variants.
- Not run: the full suites, a real trackpad, the Electron app.

## Recommendation

Code fixes S1 and S2. A re-review needs only that diff. The user then tries a slow scroll in a printing lane.
