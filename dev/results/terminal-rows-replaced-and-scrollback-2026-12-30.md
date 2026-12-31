# Terminal: rows missing between older output and the newest reply, and short scrollback

2026-12-30. Research only, no code changed. The installed app was not launched or driven, and `~/.operator` was not touched.

## Result

- **A.** Claude Code's classic renderer sometimes repaints only the visible screen, moving the cursor up to its top and rewriting in place. Rows that should have scrolled into scrollback are then overwritten or never sent. I reproduced this with real Claude Code 2.1.358 bytes: rows that had been on screen disappeared, and the buffer gained 44 lines where 158 were due. It happened in 3 of 4 runs of the same sequence.
- **The 2.5 hours missing in the screenshot are not explained.** One repaint of this kind loses what arrives in that frame. The screenshot needs something that stopped the pane from adding to scrollback from about 15:59 to 18:31 UTC, and I could not reproduce that.
- **B.** I found no change between 0.31.0 and 0.32.0 in scrollback size, history size, output order or buffer writes. Short scrollback comes from the repaint above and from the 2,000-line trim on every switch away from a lane, which is older than 0.31.0.
- **One related change in 0.32.0:** clicking an `[image] …` row now opens the side panel, which narrows the pane if the panel was closed (read from the code, not seen running). A narrower pane makes xterm rewrap old rows and Claude Code repaint the screen over the bottom of them.
- **Replaying `terminalHistory` on activation would not fix this.** It holds the same bytes, so it repeats the same repaint.

## Versions and process state (verified)

- Installed Operator is 0.32.0. Its main and renderer processes started 27 Dec 10:19. There has been no renderer reload since.
- The lane in the screenshot is the enfant-terrible Operator lane. Its `claude` process started 27 Dec 10:20 and has not restarted. Claude Code is 2.1.358.

## What the screenshot shows

Matched against that lane's transcript (read only):

- The upper block is a `SendUserFile` result at 15:59:34 UTC.
- The list items 3 to 5 are from the reply at 18:31:29. No other message matches them.
- Between the two there are many replies, none visible. The first is 5 seconds after the upper block.
- The caption breaks mid-word and the second `[image]` row is cut at "(80". I infer that both were printed in a wider pane and rewrapped by xterm, and that a screen repaint then began on the row holding the remainder: the text there now is the end of list item 2.

So the newest reply is not being covered by old output. Old scrollback ends at the image rows, and the current screen starts directly under it. What belongs between them is not there.

## How it was reproduced

The installed `claude` 2.1.358 ran in a pty with an isolated config folder and a local mock of the API. Its output was fed to the repo's `@xterm/xterm` 6.0.0 with the app's Unicode setting and 10,000 lines of scrollback. `~/.claude/settings.json` has the same hash before and after.

```
node dev/results/terminal-rows-2026-12-30/show.cjs long      # rows lost by a repaint
node dev/results/terminal-rows-2026-12-30/show.cjs narrow    # what a width change does
```

- `long`: 14 turns at 100x30. In turn 8, which makes 40 tool calls at once, one frame moves the cursor up 29 rows and rewrites the screen. It removes turn 7's reply and the next prompt, and 27 of the 40 tool calls never appear. What is left reads as an older header followed directly by the tail of a newer frame, the same shape as the screenshot.
- `narrow`: 100 columns to 72. xterm rewraps the old rows, Claude Code repaints from the top of the screen, and the buffer ends up with a partial older copy above a repeat. This duplicates rows. I saw no rows lost from a width change alone.
- No capture contains `ESC[2J` or `ESC[3J`, so Claude Code is not clearing scrollback.

What did not lose rows:

- About 500 more messages in a second long run.
- A local copy of the affected lane's transcript, resumed and cut just before the first missing reply, then given 8 more turns. The copy stayed in scratch, was sent only to the local mock, and is deleted.
- Focus lost and regained, `/compact`, and panes 20, 12 and 8 rows high. The 8-row pane duplicated rows.

## Candidates

| # | Candidate | Status | Evidence |
|---|-----------|--------|----------|
| 1 | Replay of history into a live pane | Ruled out for this pane | A pane replays only on mount, and the renderer has not reloaded since 27 Dec. The 0.31.1 "replay window" is in the transcript tailer (`75b33f0`), not the terminal. |
| 2 | Idle suspend and resume | Ruled out for this pane | Same `claude` process since 27 Dec. |
| 2 | Hidden-pane buffer dropping chunks | Ruled out | `src/renderer/lib/hidden-output.ts` writes everything out when full and drops nothing. |
| 3 | Trim to 2,000 lines on leaving a lane | Confirmed for B, ruled out for the gap | Sizes and the `active` condition are the same in both tags. It removes from the top only. 2,400 random writes, width and height changes and trims left numbered lines contiguous in xterm. |
| 4 | 0.32.0 link code writing to rows | Ruled out | `forgetCachedRowLinks` (`src/renderer/lib/terminal-links.ts:251`) sets two linkifier fields. The card and providers only read the buffer. |
| 4 | 0.32.0 image-link click | Contributes | `DashboardView.tsx:569-571` opens the side panel, so the pane narrows. |
| 5 | Pty batching, typing hold, write gate | Ruled out | `electron/src/main/pty-batch.ts` joins reads in order. The write gate is on input. The 0.31.0 to 0.32.0 change to `terminals.ts` is ports and hooks only. |
| 6 | Claude Code repainting in place | Confirmed as a mechanism | See above. An earlier report found the same erase-in-place on 2.1.268 and 2.1.282. I did not compare 2.1.356 or 2.1.357, so whether the amount of repainting changed is open. |

Still open:

- **What kept this pane from adding scrollback for 2.5 hours.** Either every update was painted in place, or something else I have not found. A capture from the live pane settles which.
- **Whether only the painting is stale.** The buffer could be correct while the rows on screen are old. I think this is unlikely with the once-a-second repaint during output, but the steps below separate the two.

I did not measure how often a pane becomes inactive, or whether 0.32.0's needs-you changes made that more frequent.

## B in detail: why scrollback is short

1. Rows painted in place never enter scrollback. Nothing in Operator can restore them from the terminal stream.
2. Leaving a lane trims it to 2,000 lines, permanently (`src/renderer/lib/terminal-options.ts:121`).
3. After any renderer reload, a pane gets back only the retained 256 to 512 KB of raw output (`electron/src/main/terminals.ts:43`, `:998`), starting mid-stream. This did not happen to this pane.

## What to capture from the live pane

Do this before restarting the lane or the app. Output keeps arriving, and main keeps only the last 256 to 512 KB, so sooner is better.

1. Do not resize the window, open or close the side panel, or switch lanes yet. A switch trims scrollback and a resize repaints.
2. Screenshot the whole pane, including the full height of the scrollbar.
3. With the mouse, select from the last good row above the gap to a few rows below it, press ⌘C, and paste into a file. Copy reads xterm's buffer. If the paste matches the screen, the rows are gone from the buffer. If it contains the missing text, only the painting is wrong.
4. Choose View, then Toggle Developer Tools. In the console, replace `WORD` with one word visible in the affected pane, and run:

   ```js
   const dec = b => new TextDecoder().decode(Uint8Array.from(atob(b), c => c.charCodeAt(0)))
   for (const l of await window.operator.terminalList()) {
     const h = await window.operator.terminalHistory(l.id)
     if (dec(h).includes('WORD')) { console.log(l.id, l.cwd); copy(h) }
   }
   ```

5. In a shell: `pbpaste | base64 -d > ~/Desktop/lane-history.bin`. The file contains that lane's output, so treat it as private.
6. Note the pane's approximate width, and whether you had clicked an image link, opened the side panel or been away from the lane.

Developer Tools may narrow the pane when it opens. That is why it comes after steps 2 and 3.

## Fix options

| Option | What it fixes | Size and files | Trade-off |
|--------|---------------|----------------|-----------|
| Lane output capture: one command that saves the history bytes, the buffer text and the pane size; raise `HISTORY_CAP` to 2 MB | Nothing by itself. It catches the next occurrence with ground truth. | Small. `terminals.ts`, `ipc.ts`, `operator-api.ts`, `app-menu.ts`, `TerminalPane.tsx` | Up to 4 MB of memory per lane, since trimming starts at twice the cap, and a longer replay after a reload. |
| `INACTIVE_SCROLLBACK` to 10,000 | Cause 2 of B | One line plus its test, `terminal-options.ts` | More renderer memory with many lanes. Not measured on Electron. |
| Replay on activation | Only part of the trimmed history, limited to what the 256 to 512 KB still holds | Medium. `TerminalPane.tsx` | Starts mid-stream, repeats the repaint losses, resets the view on every switch. |
| Claude Code's fullscreen renderer (Preferences, applies to new lanes) | No xterm seams or trim, since Claude Code draws its own scroll view | None | ⌘F and selection only cover the screen. Not tested here. |
| Lane history view read from the transcript | Complete history, whatever the terminal did | Medium to large | A second view of the conversation, after Chat was removed in 0.21.0. |

## Recommendation

Have **Code** build the lane output capture and raise `HISTORY_CAP`, then decide the fix from one real capture. Do not build replay on activation.

Until then, the transcript is complete on disk. Pressing ctrl+o in the lane should show earlier messages (not checked on 2.1.358), and fullscreen mode is worth trying on one lane.

If the capture shows Claude Code painting in place for long stretches, Operator cannot recover those rows from the terminal. The fix is then the history view from the transcript, plus a bug report to Anthropic with `long.bin`.
