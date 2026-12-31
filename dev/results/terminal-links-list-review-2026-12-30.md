# Review: Artifacts tab (terminal links list)

Date: 2026-12-30. Branch `operator/terminal-links-list` @ `992b40c`. Reviewed against main `a96fd71`.

## Verdict: HOLD

The list can leave out an address that the lane printed (K1), and can show a wrong address in place of the right one (K2). Both are in `src/renderer/lib/lane-links.ts`. The rest can merge as it is. A second review needs to cover only the fix for K1 and K2.

## Findings

### K1, medium: a real address is dropped when a longer one follows it
`src/renderer/lib/lane-links.ts`, the half-written rule (`completes()`, `noteFresh()`).

An address is treated as half-written and removed when a longer address starting with it arrives within 10 seconds and the cursor moved up in between. The rule does not check that the two were printed in the same place. Claude Code moves the cursor up each time it redraws its spinner, so this condition is common.

Reproduced:
1. The lane prints `Local: http://localhost:5173/`.
2. The screen redraws once.
3. Within 10 seconds the lane prints `Open http://localhost:5173/admin`.
4. The list has only `/admin`.

The same happens with `https://api.x.dev/v1` followed by `/v1/users`. The short address returns only if it is printed again. Two addresses printed with no redraw between them are both kept.

Suggestion: also require the text before the address on its row to be the same. That is true for a row being redrawn, and false in the examples above.

### K2, medium-low: an address that ends near the right edge is joined to the next word
`src/renderer/lib/lane-links.ts`, `WRAP_SLACK = 4`.

When an address ends within the last 4 columns, the first word of the next row is added to it. The list then has the wrong address and not the right one. An example from the simulation is `https://github.com/acme/app/pull/123in`. It also happens when the next row is indented.

I simulated word-wrapped prose with one address in each text, 20,000 texts per width:

| Columns | Wrong address listed |
|---|---|
| 80 | 4.1% |
| 120 | 2.6% |
| 160 | 1.4% |

This is a simulation. The Claude Code output I had captured contains no addresses, so I have no rate for real lanes.

Suggestion: when a join is a guess, list the unjoined address as well.

### K3, low: a regular expression takes quadratic time
`src/renderer/lib/lane-links.ts`, `RELATIVE_IMAGE_RE`. A long chain of `../` that ends in an image extension is slow, on the UI thread: 8,100 characters take about 0.1 s, 16,200 take 0.6 to 0.8 s, and 24,000 take 1.4 s. The 8,192 limit on a line is checked only after a run of text is added, so longer lines get through. This needs contrived output. A length limit on the relative path, like the one for absolute paths, fixes it.

### K4, low: a listed item keeps the output it came from in memory
Items are slices of the output text, so each one keeps its whole chunk. 500 items kept 16.9 MB when they came from 16 K chunks, and 65.8 MB from 64 K chunks, for one lane. Copying the string when the item is stored fixes it.

### K5, low: image files are read without a click
By reading the code: a row reads its image file as soon as it is in view. A relative path is not confined to the lane's folder, so `../../.ssh/x.png` resolves outside it. The terminal link could already reach the same file, but only on hover or click. Main still returns only regular image files within its size limits, and nothing goes to the lane or the network. One possible effect is a macOS privacy prompt that the user did not cause, when a printed path is in a protected folder. I did not test that.

### Nits
- An image printed again and again is read again every 5 seconds, up to 20 MB each time.
- When a visit opened from the list is moved to the main view, its button still says "Back to Artifacts", but leaving it does not return there.
- `panelToggleBlocked` is now always false. It can be removed.
- Two comments use old names: the `links` tab in `session-layout.ts` and `LinksPanel` in `lane-links.ts`.

## The eight cases in the brief

1. **Collection.** The handler only adds to a queue, on its own subscription, so it cannot reorder or drop what the terminal gets. It does use the same thread: with 10.4 MB of log output the terminal finished in about 1,125 ms instead of 1,021 ms (10% slower). The longest gap between frames was 18 to 21 ms with and without it. With 2.8 MB of image paths it took about 445 ms instead of 300 ms. After a reload with 20 lanes of about 1.7 MB each, reading all of them took 2.3 s and kept 1.1 MB. A closed lane's state is removed (by reading).
2. **Parsing.** Splitting the input into pieces of 1, 2, 3 and 7 characters gives the same list. OSC 8, `ESC[nG` and CR CR LF work. See K1, K2 and K3.
3. **What a row can open.** `javascript:` and `data:` addresses are never listed, and `file:` only for images. Main opens only http and https addresses in the browser. Building the list uses no network. See K5 for paths outside the folder.
4. **`terminalKeptOutput`.** Only the main window's own page can call it. The previewed page runs in a subframe, and the preload gives a subframe nothing that reaches main.
5. **Return to the list.** Tested in the whole app over the mock bridge. An image and a visit opened from the list both return to Artifacts. An image opened from the terminal does not. Switching between two lanes, each with its own item open, kept their states apart.
6. **Panel toggle.** `panelToggleBlocked` is used in two places in `DashboardView.tsx`, and nothing else depends on it.
7. **Thumbnails.** In Chromium, 500 rows scroll at a median of 16.6 ms per frame, 19.2 ms at worst. 7 files are read at the top of the list, and never more than 2 at once.
8. **The rest of the renderer suite.** I found no reason to doubt it. I also ran the tests that read the changed source files, on the merged code: all pass.

## What I ran
- Typechecks (root and both electron configurations) on the branch: pass. Root typecheck on the merge with main: pass.
- Touched tests on the branch: 190 pass, 6 files.
- On the merge with main: 28 renderer test files, 547 tests, and 38 electron tests pass.
- Merges cleanly into main `a96fd71` and with `operator/terminal-scroll-hold`. With `operator/lane-capture-fixes` there is one conflict, in `dev/mock-bridge.ts` (see that review).

Not run: the Electron app and the full test suites.
