# Third review: Artifacts tab (terminal links list)

Date: 2026-12-30. Branch `operator/terminal-links-list` @ `407d5e1`, code head `bda18ec`. I read only the fixes, `a0d3fd2..bda18ec`.

## Verdict: MERGE

K1, S1, S2 and the two nits are fixed. One new problem, M1, should be fixed next, but it should not block: it adds wrong rows and loses no address.

## Findings

### M1, medium: an address typed by hand into a working lane leaves cut-off pieces in the list
`src/renderer/lib/lane-links.ts`, `completes()`.

Design saw this with input at 2 ms per key and expected it only from scripts. It also happens at normal typing speed, when the lane is working. Claude Code then redraws the prompt box while the address grows. The pieces fit on their row, so the new rule keeps them.

I typed one message with three addresses into Claude Code 2.1.358, at 100 ms per key, while a reply was streaming. The list got the three addresses and 13 pieces, such as `http://localho`, `https://e` and `https://example.org/r40/rep`. They stay in the list.

| Input, 100 columns | Pieces at `a0d3fd2` | Pieces now |
|---|---|---|
| Typed at 100 ms per key, lane working (1 message) | 2 | 13 |
| Typed at 2, 5 and 30 ms per key, lane working (3 messages) | 3 | 13 |
| Pasted or sent by Operator, lane working (3 messages) | 1 | 4 |
| Pasted or sent by Operator, lane idle (3 messages) | 0 | 0 |

- **Paste and dispatches:** a plain paste, a bracketed paste and the bytes that Operator's submit queue sends behave alike. With the lane working, each left one piece (`https://api.q20.dev/v1/users` without its `?page=2`), and one `http://l` appeared. At 126 columns there were none.
- **Typed into an idle lane:** short addresses left no pieces at 2 to 130 ms per key. An address that wraps inside the prompt box left one, cut at the end of the row. That is the accepted K2 case.
- **Agent replies:** not affected. Replies streamed at three speeds had no pieces.

**Why it does not block.** It needs an address typed by hand, with `http://`, into a lane that is working. Most addresses are pasted.

**Suggestion for Design.** Claude Code writes addresses in its replies as hyperlinks, and text in the prompt box as plain text. Keep the new rule for hyperlinks. For plain text, also drop a shorter address when the text before it is the same, as the code did before. In a scratch copy this gave 2, 3 and 1 pieces in the first three rows of the table. All six captured reply sessions stayed at 0 missing and 0 cut off. The cost: a program that prints plain text and redraws, such as a server log with a spinner, can lose a short address when a longer one follows within 10 seconds after the same label.

The remaining `http://l` has another cause. Claude Code skips characters that are already on the screen, so the address is never written whole. It was there before this branch's last fixes.

**Should addresses that only the user typed be listed?** Yes, when they are whole. The tab lists what the terminal printed, and an address sent to a lane is useful to find again. Leaving them out would mean tracking the prompt box.

### L1, low: a short address can still be lost at the right edge
A short address that ends within 4 columns of the edge is dropped when a longer one that starts with it comes in a later frame within 10 seconds. The same happens at the end of a plain row longer than the terminal, because the scanner does not wrap it: 130 characters, then `http://localhost:5061`, counts as at the edge. Both are rare, and I would leave them.

### Nits
- The comment "The one line a card or the panel shows for a refusal" in `src/shared/image-preview.ts` now stands above `IMAGE_OUTSIDE_TEXT` and not above `imageRefusalText`.
- A tab counts as one column and `✅` as one instead of two, so the width comes out too small. Combining accents and joined emoji come out too large. Claude Code sets most columns directly, which corrects this.

## The five points in the brief

### 1. K1: fixed

| Captures | Printed | Missing | Cut off |
|---|---|---|---|
| The two in the folder (100 and 89 columns) | 62 | 0 | 0 |
| The two that were not in the folder (100 and 80 columns) | 116 | 0 | 0 |
| Two new ones, faster and slower streaming (120 and 100 columns) | 62 | 0 | 0 |

**Both counts are right.** I measured four sessions with 178 addresses, and put only two of them, with 62, in the folder. The other two hold prose with addresses and markdown links. They also pass, so they need not be added.

**Column tracking:**
- Right after moves up and down, set columns, cursor forward, a carriage return, and wide Chinese characters and most emoji.
- After a resize in the middle of a row, the new width counts.
- After a jump to a set position (`ESC[5;60H`) the column is taken as 0. An address there never counts as at the edge, so it is kept.

### 2. The typed address
See M1.

### 3. S2: fixed
- **Links that lead outside** are refused, also through a linked folder and with `..`. The file is not opened. A link put in after the check is refused too.
- **A wrong or empty list allows nothing** beyond the temporary folders: `[]`, empty values, a relative path, `/`, a folder that does not exist, something that is not a list, or more than 8 folders. If the renderer sent a wrong but existing folder, main would accept it. That is no new risk, because a call with no list reads any image, as before.
- **What the refusal says:** `outside` and the name from the path that was sent. No size, no real path. For a link, the answer still differs when the target is missing or is not an image. It goes only to Operator's own window.
- **Show** sends no list and reads the file. The Image tab, the terminal hover card and "open in the system viewer" send none either, so outside files work there as before (by reading, and Show also by test).
- 39 image tests pass.

### 4. Thumbnails: fixed
Thumbnails and Show presses are kept by lane and path. The test with a second lane passes.

### 5. S1: the limit still catches a real slowdown, but only a large one
The ratio was 11.7 and 13.7 here. I made the code slower on purpose:

| Change | Test |
|---|---|
| Address rules cost 2 or 3 times as much | passes |
| Address rules cost 5 times as much | fails (ratio 47.6) |
| Every row walked 10 or 40 more times | passes |

So it catches a rule that becomes about 4 times slower. The comment in the test says 3 times, which is not certain. A slowdown of all rows raises both sides of the ratio, and only the 2 second limit would catch it. That is good enough for a guard, and it no longer fails under load.

## Merging into main `26eb733`
One conflict, in `dev/mock-bridge.ts`, as expected. Keep main's `captureLaneOutput` line, which returns an object, and this branch's `terminalKeptOutput` line. The path display change in the same file merges by itself. Resolved that way, all three typechecks pass, and so do 155 renderer tests in 9 files and 53 electron tests in 2 files.

## What I ran
- Typechecks (root and both electron configurations) on the branch: pass.
- Touched tests on the branch: 98 renderer tests in 5 files, 33 in 2 more files, and 39 electron tests. All pass.
- Claude Code ran only against a local stand-in for the API. `~/.claude/settings.json` is unchanged.

The captures for M1 are in `dev/results/terminal-links-list-review-3-2026-12-30/`. `score.cjs` there counts the pieces and can test a fix.

Not run: the full suites and the Electron app.
