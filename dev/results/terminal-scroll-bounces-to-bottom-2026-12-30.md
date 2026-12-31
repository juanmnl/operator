# Terminal: a scrolled-up view jumps back to the bottom

2026-12-30. Research only, no code changed. The installed app was not launched and `~/.operator` was not touched. Follows report 6426.

## Result

- **Most likely cause (reproduced): a gentle trackpad scroll up while the lane is printing is thrown back to the bottom.** xterm only counts you as scrolled up once the view has moved half a row (about 9 px). Until then, the next new line writes the scroll position back to the bottom.
- **Second cause (reproduced): a change of pane size while you are scrolled up.** The text moves by itself, and after a height change the next scroll step moves it again, sometimes down when you scroll up.
- **Claude Code's repaint does not move the view.** This is a separate cause from the lost rows. Claude Code only matters because the new lines it prints trigger the first cause.
- **Not new in 0.31.0 or 0.32.0.** `@xterm/xterm` is 6.0.0 in 0.30.0, 0.31.0 and 0.32.0. One new resize trigger in 0.32.0 is the image-link click that opens the side panel.
- **Fix:** two small changes in Operator. Prototypes of both pass the same tests.

## How it was tested

The repo's xterm 6.0.0 with its real scroll viewport, in headless Chromium, with synthetic wheel events and the captured Claude Code bytes from report 6426.

```
node dev/results/terminal-scroll-2026-12-30/repro.cjs
```

Not tested: a real trackpad, Electron's Chromium, or the installed app. The synthetic events assume macOS sends `wheelDeltaY` as 3 times the pixel delta, as Chrome does for precise scrolling.

## Cause 1: the first half row

`Viewport._sync` (`node_modules/@xterm/xterm/src/browser/Viewport.ts:150-177`) runs on every new line. It writes the scroll position whenever the buffer's view row differs from the row you last scrolled to. While you are still on the bottom row, the two differ after every line feed.

A wheel event of `n` px moves xterm's position by about 1.25 `n` px. The view row is that position rounded to a row of 18 px. So the gesture must add up to about 9 px between two new lines, or it is discarded.

| 60 events, 16 ms apart | Thrown back | Ends |
|---|---|---|
| 2 px, no output | 0 | scrolled up |
| 2 px, a new line every 25 ms | 44 | at the bottom |
| 2 px, every 40 ms | 27 | at the bottom |
| 2 px, every 100 ms | 0 | scrolled up |
| 6 px, every 40 ms | 0 | scrolled up |

With the captured Claude Code bytes replayed every 40 ms, the view was thrown back once and then got clear, because lines arrive in bursts.

With a full buffer (tested with the limit set to 300 lines) the same happens from the bottom. If you are already up and the buffer is full (limit 2,000), a 2 px scroll with a line every 40 ms does not move the view at all.

The same comparison is still on xterm.js's `master` branch (read, not run), so upgrading is not a known fix.

## Cause 2: a size change while scrolled up

`Viewport.queueSync()`, called on resize, passes the last scrolled row back to `_sync`, which then treats it as unchanged and does not move the scroll position. The buffer has moved its view row, so the two disagree.

Scrolled 300 rows up in wrapped text. A normal step up moves -3 rows.

| Change | Top message | Next step up moves |
|---|---|---|
| 30 to 50 rows | L336 to L320 | +17 rows (downward) |
| 30 to 18 rows | L336 to L346 | -15 rows |
| 72 to 130 columns | L380 to L456 | -3 rows |
| 130 to 72 columns | L336 to L280 | -3 rows |

Widening moves the text toward the end. If you are less far up than the rows that rewrapping removes, the view lands on the bottom (40 rows up, 72 to 130 columns: bottom).

What resizes a pane (from the code): the side panel opening, closing or being dragged; the window; the sidebar; and the memory-pressure banner, which sits in the column and takes 32 px (`DashboardView.tsx`, `pressureShown`). The banner can appear with no action from you. The toast stack and link card are `position: fixed`; the draft notice and find bar are `position: absolute`. None of those resizes the pane. A change of one column alone did nothing.

## Candidates

| # | Candidate | Status | Evidence | Same cause as lost rows |
|---|-----------|--------|----------|--------------------------|
| 1 | Claude Code's in-place repaint | Ruled out | 62 captured frames fed while scrolled up: the view row never changed. No `ESC[2J` or `ESC[3J` in the captures. | No |
| 2 | Typing (`scrollOnUserInput`) | Confirmed, intended | A typed key goes to the bottom. Shift, Cmd and Cmd+C do not. | No |
| 2 | Trim at a full buffer while scrolled up | Ruled out as a jump to the bottom | The view stays with its text, and drifts to the top once that text is dropped. It does make cause 1 worse. | No |
| 2 | Trim from 10,000 to 2,000 lines and back | Ruled out | With `resyncViewport` the same text stays in view. | No |
| 3 | Wheel handler calling `scrollLines` | Ruled out | It only runs with mouse tracking on, and moves at least a row per event. Classic mode turned no mouse tracking on in any capture. | No |
| 3 | Returning to a lane or from an overlay | Confirmed, intended | `applyPaneActivation` calls `scrollToBottom` (`terminal-options.ts`, `settle`). Dispatch launches pass `focus: false`, so they do not switch lanes. | No |
| 3 | `hardRepaint`, `rebuildLayer`, hidden-output flush | Ruled out | Tested: no movement. | No |
| 3 | Fit and resize | Confirmed (cause 2) | Table above. | No |
| 3 | Pane rebuilt by a changing callback | Ruled out | `TerminalSurface` passes no `onTitleChange`, and `handleResize` is stable. | No |
| 4 | Operator writing to the pty | Ruled out as a direct cause | Those writes do not pass through xterm. Focus reports and query replies did not scroll. The CLI's output in response can trigger cause 1. | No |
| 4 | Mouse tracking plus pointer movement | Confirmed in xterm, open for the live lane | With any-motion tracking on, moving the pointer jumps to the bottom. No capture turns it on. | No |
| 5 | Trackpad events | Confirmed (cause 1) | The small events at the start of a gesture are the ones discarded. | No |

Not examined exhaustively: every focus path added for needs-you in 0.31.0 and 0.32.0. Clicking a notification switches lanes, which returns to the bottom as above.

## Reproduce it in the app

The scratch terminal uses the same pane component, so no Claude Code is needed.

1. Open the lane's scratch Terminal and run `while true; do date; sleep 0.04; done`.
2. With two fingers, drag upward very slowly. Expected: the view stays at, or returns to, the bottom.
3. Flick upward. Expected: it holds. Stop the loop with Ctrl+C and drag slowly again: it moves normally.
4. For cause 2: print a few hundred lines, scroll well up, make the window much taller, then scroll up one step. Expected: the view moves down.

If the user still sees a jump that fits neither, ask:

- Was the lane printing, or idle?
- Did the pane change size (side panel, window, memory banner)?
- Does moving the pointer alone do it, without scrolling?
- Can text be selected by dragging without holding Option? If yes, mouse tracking is off.

The lane output capture is now merged into main (`fe1df34`) and is not released. It records size, view row and bottom row, but not the mouse tracking mode, and after a jump the two rows are equal. It will not explain a bounce by itself.

## Fix

| Change | What it does | Size and files | Trade-off |
|---|---|---|---|
| **F1. Operator owns the wheel in the normal buffer** | Adds up pixels, scrolls whole rows, and leaves the bottom on the first upward event. Replaces the mouse-tracking-only branch. | About 25 lines: `TerminalPane.tsx` (`onWheelCapture`), a pure helper in `src/renderer/lib` | Must keep Option for fast scroll (xterm's default factor is 5), which the prototype leaves out. |
| **F2. Keep the row across a fit** | If scrolled up: mark the top row, fit, then set the viewport to the marker. | About 30 lines: `TerminalPane.tsx` (`doFit`), `terminal-options.ts` | Uses the private `_core._viewport`, as `resyncViewport` already does. |
| F3. "New output below" marker with a jump button | Shows that the lane printed while you read | Small UI | Not needed for either cause. |
| F4. Keep the reading position across lane switches | Scroll to bottom on return only if you were at the bottom when you left | A few lines in `applyPaneActivation` | Changes a behaviour that was chosen so the prompt stays visible. A product decision. |

F1 prototype: not thrown back in any case above, including the full buffer, and scrolling down still reaches the bottom. F2 prototype: the same top message after all four size changes, and the next step moves -3 rows.

## Recommendation

Have **Code** ship F1 and F2 together, with a headless Chromium test built from `repro.cjs`. jsdom cannot test this, because it has no real scroll viewport. Then the user tries step 2 above in the built app. Leave F3 and F4 for later.

Operator can keep the view where the user put it without any change in Claude Code. This does not bring back the rows lost to Claude Code's repaint, which stays open from report 6426.
