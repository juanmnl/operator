# Artifacts tab: the links and images a lane's terminal printed

Date: 2026-12-30. Branch `operator/terminal-links-list`, from main `988632d`. Not pushed, not merged.

**Updated after Review #6449 (HOLD): see "Fixes for Review #6449" at the end. Where that section and the text above disagree, that section is current.**

The side panel has a new tab, **Artifacts**, for the shown lane. It lists every image path and
http(s) address the lane's terminal printed, newest first. The tab was first built as "Links" and
renamed on the user's instruction; the file names of the detection code (`lane-links*.ts`) kept
the old word because they describe what is detected.

Captures are in `dev/results/terminal-links-list-2026-12-30/`. The paths in them are a temporary
scratch folder of the test run.

## What was built

| Part | File |
| --- | --- |
| Detection and the per-lane store (pure) | `src/renderer/lib/lane-links.ts` |
| Collection from lane output, batching, rebuild after reload | `src/renderer/lib/lane-links-collector.ts` |
| The tab | `src/renderer/components/session/ArtifactsPanel.tsx` |
| Tab rules (`'artifacts'` tab, return-to-list rules) | `src/renderer/lib/session-layout.ts` |
| Wiring | `DashboardView.tsx`, `CanvasPanel.tsx`, `terminal-link-card.ts`, `preview-port.ts`, `AppPreviewPanel.tsx` |
| New call `terminalKeptOutput(id)` | `electron/src/shared/operator-api.ts`, `electron/src/main/ipc.ts`, `src/renderer/env.d.ts`, `dev/mock-bridge.ts` |

### The list

- One row per image path or address. A repeat moves the row to the top and updates its time; it
  does not add a row. The row shows the latest time, not a count.
- Filters: All, Images, Links, each with its count. The filter and the scroll position are kept
  per lane.
- An image row shows a thumbnail, the file name, its folder, pixel size and file size. The file
  is read through main's existing `imagePreview` (20 MB, 100 M pixels, 2 MB for SVG). A file that
  is missing, too large or not an image keeps its row and says so ("File not found", "Too large
  to preview (limit 20.0 MB)", "Not a readable image").
- Thumbnails are read only for rows in view, two at a time, and kept as downscaled copies (300
  at most). A file is read again when its path is printed again at least 5 seconds later.
- A link row shows the host, the path, and where it opens ("Opens in the Preview" or "Opens in
  the browser").
- Nothing is fetched from the network to build the list: no favicons, no previews of remote
  pages. A web address that ends in `.png` is a link row with no picture.
- Empty state: "No artifacts yet. Image paths and web addresses that this lane's terminal prints
  are listed here."
- Every control is a button with a label. Up and Down move between rows; Tab reaches Copy and
  Reveal.

### What a click does

The row calls the same `openLink` as the terminal:

| Row | Click | Cmd-click |
| --- | --- | --- |
| Image | Image tab, with the zoom viewer | system viewer |
| localhost address | Preview, as a visit | browser |
| Other address | browser | browser |

Each row has **Copy** (the path or the address). Image rows have **Reveal** (Finder).

### Returning to the list (second instruction from the user)

- **Image opened from the list:** closing the Image tab returns to Artifacts. An image opened
  from the terminal behaves as before (Preview, or the panel closes when Preview is in the main
  view).
- **Preview visit started from the list:** the visit strip reads "Showing a link opened from
  Artifacts" and its button reads "Back to Artifacts"; pressing it ends the visit and returns to
  the list. "Keep this address", typing an address, or moving in the Preview's history end the
  visit and stay on the Preview, because in those cases the user chose a page.
- **Link that opened in the browser:** the panel never leaves the Artifacts list, so there is
  nothing to return to. Nothing was added for it.
- Two cases that do not return to the list, both by the existing visit rules:
  1. The address clicked is the one the lane's Preview already shows. The Preview treats the
     visit as redundant and shows no strip, so there is no Back button. The user returns with the
     Artifacts tab. Seen running with `localhost:1433/`.
  2. The Preview is in the main view when a localhost row is clicked. The visit shows in the main
     view and the panel stays on the list; moving the Preview into the panel would reload it.

### Collection

- Items are read from the lane's output as it arrives (`onTerminalData`), not from the xterm
  buffer. The handler only queues text. Reading happens later in turns of at most 8 ms, and the
  panel hears of changes at most every 250 ms.
- Detection uses the terminal's own `findLinksInText` and `classifyLink`, so the list and the
  terminal agree. Two additions: relative image paths that contain a folder and no spaces
  (`dev/shots/01.png`), resolved against the lane's folder; and OSC 8 hyperlinks, taken from the
  sequence's address.
- An address split across two chunks is one item. An address cut at the terminal's width and
  continued on the next row is joined. An image path wrapped at a space in its name is joined
  with the space put back.
- A screen redrawn many times gives the same items, not new ones.
- After a window reload the list is rebuilt from what main keeps for the lane (about the last
  2 MB). When main had already trimmed older output, the tab says "Older artifacts may be
  missing".

### Limits

- **500 items per lane.** Past that, the item printed longest ago is dropped and the tab says
  how many were dropped.
- **4 MB of unread output per lane.** If a lane prints faster than the list can read, the oldest
  unread output is skipped.
- The list is in memory. It is cleared when the lane is closed.

## Three defects found only in the running app

Each was fixed and has a test built from the bytes the lane printed (Claude Code 2.1.358).

1. Claude Code writes the space between words as a set-column sequence (`ESC[77G`), not as a
   space. The scanner treated it as a row break, so an image path with spaces in its name was
   never listed.
2. A streamed reply is drawn half-written and then redrawn longer. A half-written address
   (`https://example.org/a/very/lo`) was listed beside the full one. The store now drops an
   address first seen less than 10 seconds ago when a later drawing brings a longer address that
   starts with it.
3. A row ending in `CR CR LF` counted as two line ends, which broke the join of wrapped rows.

## Behaviour change outside the tab

The panel toggle is no longer disabled when Preview is in the main view and the Design view is
off. Artifacts is always available, so the toggle opens the panel on Artifacts. `panelToggleBlocked`
is now never true.

## Checks

- Root typecheck and both electron typechecks: clean.
- New tests, all passing: `lane-links.test.ts` (40), `lane-links-collector.test.ts` (12),
  `artifacts-panel.test.ts` (17, the real component with a real collector, not remounted per
  lane). Edited: `session-layout.test.ts`, `terminal-link-wiring.test.ts`, `preview-port.test.ts`.
- Electron suite, one run: 89 files, 1738 tests passed.
- Renderer suite: 187 files, 3104 tests; 1 failed, a source-text test that matched the old
  `startedVisit` call. Updated and passing with the other touched files (85 tests). The full
  renderer suite was not run again after that fix. It was started twice in total: my output
  filter discarded the summary of the first run, so I ran it a second time into a file.

## Seen running

Isolated dev instance on port 1433, own `OPERATOR_DIR`, one real lane (Code role, dev-server
option off) asked to print a prepared file. `projects.json` held only the scratch project; the
project list also showed one stale sample project from the shared localStorage, which was not
opened.

- Tab present as "Artifacts"; list filled from real lane output: 7 images and 5 links.
- Image rows: thumbnail, name, folder, pixel size, file size for PNG; SVG shows file size only.
  Missing file, 21 MB file and a text file named `.png` each shown as such.
- An image path with spaces and parentheses, wrapped across two rows, listed as one item.
- A long address wrapped across two rows listed whole, as one item.
- Filters and counts.
- 360 px and 720 px, dark and light: no element outside the panel, no horizontal scroll.
- Image row click opens the Image tab; Close returns to Artifacts.
- localhost row click starts a Preview visit with "Back to Artifacts"; pressing it returns to
  Artifacts.
- Arrow keys move between rows; Tab reaches Copy with the focus ring class.
- Window reload: the list came back from the lane's output.

## Not seen running

- A click on a browser link and Cmd-click: they open the user's browser or system viewer.
  Covered by the component test.
- Copy and Reveal: they write the user's clipboard and bring Finder forward. Covered by the
  component test.
- Closing a lane clears its list, and a second lane has its own list: the second launch failed
  in my driver and I did not retry. Covered by the collector and component tests.
- The empty state after the rename ("No artifacts yet"). It was seen under the earlier wording.
- The "Older artifacts may be missing" and "dropped" notes: the lane never printed enough.
  Covered by the component test.
- An image or visit opened from the terminal after the change (that it does not return to the
  list). Covered by `session-layout.test.ts`.
- A lane printing thousands of links in the running app. Covered by the collector test only.

## Known limits

- After a window reload every row shows the reload time. Main replays the lane's output to the
  new window and the list cannot tell replayed output from new output.
- A repaint by Claude Code prints visible addresses again, so they move to the top with a new
  time. Order among items on screen at once follows the last repaint.
- An address that ends exactly at the right edge, followed by a row that starts with a word, can
  be joined to that word.
- Rows wrapped by a TUI that draws borders or a prefix on each row are not joined.
- A relative path can name a file that does not exist; it is listed as "File not found".
  Relative paths with spaces, `~/` paths and bare file names are not matched. The terminal
  itself does not link relative paths.
- Text the lane wrote about a link is listed if it parses as one (`https://example.org/...`).
- At 360 px the folder is cut at its end, and a long status ("Too large to preview…") pushes the
  time out of view. The full values are in the tooltip.
- "Artifacts" is also the word for the files attached to lane reports (`artifacts.db`). The two
  are unrelated.

## Recommended follow-ups (for Operator to assign)

- Review (Review lane): `lane-links.ts` wrap and half-written rules, and the `fromList` handling
  in `DashboardView.tsx`.
- Code lane, small: tell replayed output from new output after a reload so rows keep "earlier"
  instead of the reload time.
- Design lane, small: cut the folder from its start at narrow widths so the last folders stay
  visible.

## Fixes for Review #6449

Head after the fixes: the commit that adds this section, on top of `fbc5b93`. One commit per
finding. Each has a test that fails on the code before it; I ran each test against the earlier
code to confirm that, except K5 and the label nit, whose tests use a control and a prop that did
not exist before.

| Finding | Commit | What changed |
| --- | --- | --- |
| K1 | `f68ffe5` | Half-written only when drawn in the same place |
| K2 | `8d6df00` | The address on its row is always listed |
| K3 | `151d2dd` | Relative-path rule and line limit bounded |
| K4 | `306a757` | Items keep their own strings |
| K5 | `442cd9e` | Files outside the lane's folders are read on request |
| Nit | `4ca52cb` | An unchanged image is not read again |
| Nit | `3d5ab7b` | "Back to Artifacts" only where leaving returns there |
| Nits | `7479aab` | `panelToggleBlocked` removed; old names in comments fixed |
| Tests | `fbc5b93` and this commit | Longer limits for two slow tests |

### K1: a real address dropped when a longer one follows

The scanner now records the text before each address on its row (`FoundLink.before`, the last 160
characters). The store drops a recently seen address as half-written only when a later drawing
brings a longer address that starts with it **and has the same text before it**. For an OSC 8
hyperlink, which Claude Code writes for every address, the text before it is the row up to the
hyperlink.

- `Local: http://localhost:5173/` then a redraw then `Open http://localhost:5173/admin`: both
  listed. Same for `https://api.x.dev/v1` and `/v1/users`.
- The streamed reply from the real bytes still gives one item, as plain text and as hyperlinks.

Remaining case: two addresses, one the start of the other, printed within 10 seconds with
identical text before them (for example two list items that both start `- `), with a redraw
between them that does not print the short one again. The short one is then dropped until it is
printed again. Telling these apart needs the row each was drawn on, which the scanner does not
track.

### K2: an address near the right edge joined to the next word

Rule chosen:

1. An address at the end of a row is **always listed as it stands on that row**, at once.
2. The joined address is listed **as well** only with evidence that the address continues:
   the row ended at exactly the last column, or it ended within 4 columns of it and the next
   row's first word holds a path or query character (`/ ? & = % # _ ~`, or a dot before a letter
   or digit).
3. With no evidence nothing is joined.

Consequence: a hard-wrapped address that is not a hyperlink now gives two items, the cut one and
the whole one. Before, it gave only the whole one. This is the price of never replacing a printed
address with a guess. Claude Code writes addresses as OSC 8 hyperlinks, whose address is taken
whole from the sequence, so this case needs output that does not use hyperlinks.

Measured with Review's method (word-wrapped prose, one address per text, 20,000 texts per width;
generator in `src/renderer/lib/lane-links-wrap.test.ts`, about 6% of words hold address
characters, half the texts have indented continuation rows):

| Columns | Before: printed address missing, wrong one listed | Now: printed address missing | Now: a second, wrong address beside the right one |
| --- | --- | --- | --- |
| 80 | 5.12% | 0 | 1.34% |
| 120 | 2.46% | 0 | 0.75% |
| 160 | 1.32% | 0 | 0.36% |

My generator is not Review's, so the "before" column (5.12 / 2.46 / 1.32) differs from Review's
4.1 / 2.6 / 1.4. The test in the suite runs 3,000 texts per width and requires 0 missing.

The join of an image path wrapped at a space is unchanged: it lists a path only when the joined
text ends in an image extension.

### K3: quadratic time

A relative path now names at most 16 folders of at most 128 characters each, so the rule reads a
bounded length from each starting point. The scanner checks the 8,192 limit before it adds a run
of text, and cuts a longer run into lines of that length. The test times the rule on chains of
6,000 and 48,000 characters and requires the longer one to take less than 24 times the shorter
(quadratic would be 64) and under 250 ms; on the old rule it took 3.0 s.

Consequence: a relative path deeper than 16 folders, or with a name over 128 characters, is not
listed as a relative path.

### K4: memory

The store copies the strings of each new item and of the half-written candidates
(`own()`, a JSON round trip), so nothing it keeps points into the output text.

Memory for 500 items, each read from its own 64 K chunk (32 MB of text read in total), measured
in the test after a forced collection:

| | Kept |
| --- | --- |
| Before | 17.3 MB |
| After | 389 KB |

Review measured 65.8 MB for the same case; my chunks are one byte per character and the scanner
cuts them into lines, which is the likely difference. The test requires under 1 MB.

### K5: image files read without a click

`mayPreviewUnasked(path, laneFolders)` in `lib/lane-links.ts` decides. A thumbnail is read
without asking only when the resolved path is:

- inside the lane's working folder (its worktree) or its project folder, or
- under `/tmp`, `/var/folders` or `/var/tmp` (with or without the `/private` prefix).

`..` is resolved before the check. Any other image row, from a relative or an absolute path,
shows a **Show** button in place of the thumbnail (label and tooltip "Show preview") and the line
"Not read: outside this lane's folder". The file is read when the user presses it. Opening the
row in the Image tab reads the file as before, since that is a click.

Not covered: a symlink inside the lane's folder that points outside it. The check is on the
path's text; main resolves symlinks when it reads.

### Nits

- **Re-read:** main's `imageInfo` and `imagePreview` now return the file's modified time. When a
  path is printed again, the list calls `imageInfo` and reads the file only if size or modified
  time changed.
- **Visit label:** `AppPreviewPanel` takes `visitReturnsToList`. DashboardView sets it only for
  the Preview in the side panel. In the main view the button reads "Back to the lane's address".
- **`panelToggleBlocked`:** removed with its two uses in `DashboardView.tsx`, the toolbar's
  `panelToggleDisabled` prop and the disabled styling. The layout test now checks directly that
  every state has a panel tab that is not the main view's surface.
- **Comments:** `links` tab in `session-layout.ts` and `LinksPanel` in `lane-links.ts` corrected.

### Checks after the fixes

- Root typecheck and both electron typechecks: clean.
- Renderer suite, one run after the last fix: 188 files, 3122 tests, 3121 passed. The one
  failure was the new K4 memory test timing out at 5 s under load (its measurement was 390 KB).
  It now has a 30 s limit and passes alone and with the touched files. The suite was not run a
  second time.
- Touched tests after that: 9 files, 237 tests; one timeout under load in the 500-row panel test,
  which now has a 20 s limit and passes (21 of 21 in its file).
- `electron/src/main/image-preview.test.ts`: 32 passed. The full electron suite was not rerun;
  the only electron change is the added `mtimeMs` field.

### Seen running after the fixes

Isolated dev instance on port 1433, fresh `OPERATOR_DIR`, one real lane (Claude Code 2.1.358),
light theme.

- **K1:** the lane printed `Local: http://localhost:5173/`, `Open http://localhost:5173/admin`,
  `API https://api.x.dev/v1`, `Users: https://api.x.dev/v1/users` in one streamed reply. All four
  are listed.
- **K2:** the lane printed a paragraph with 14 addresses at shifting positions. One row ended in
  `…/pull/104` at column 82 of 84 with `in` starting the next row. The list holds the 14 printed
  addresses and no joined one. Claude Code wrote these as hyperlinks, so this run shows the list
  is right for a real lane but does not exercise the visible-text join rule; that rule is covered
  by the tests and the simulation.
- **K5:** a path under `/Users/Shared` showed the Show button and "Not read: outside this lane's
  folder" and was not read; a path under the temporary folder showed its thumbnail unasked.
  Pressing Show read the file (it did not exist: "File not found"). At 360 px nothing is outside
  the panel. Capture: `08-show-preview-360-light.png`.

Not seen running after the fixes: K3 and K4 (tests only), the re-read nit, the visit label in the
main view, the toolbar without its disabled state in the Preview-in-main-view layout, dark theme
for the Show button.

### Notes

- The folder line shows `/Users/Shared/artifacts-test` as `~/artifacts-test`. That is the
  existing `tildePath` helper, not changed here.
- For the later merge: `operator/lane-capture-fixes` conflicts with this branch in
  `dev/mock-bridge.ts`. Not resolved here, as instructed.

## Fixes for Review #6460

Date: 2026-12-30. Code head `bda18ec` (this section is the commit after it). Review: `dev/results/terminal-links-list-review-2-2026-12-30.md` in the main checkout. Not pushed. The `dev/mock-bridge.ts` conflict with main is not resolved here, as asked.

| Finding | Commit | What changed |
|---|---|---|
| K1 | `363622b` | An address can have been drawn half-written only when it and the text before it reached the right edge of its row. One that fits on its row is never dropped. The check on the text before the address is removed. |
| S2 | `ed8c2cd`, `dca537e` | Main refuses an unasked read when the real path is outside the lane's folders and the temporary folders; the row then shows "Show". |
| Nit, thumbnails | `dca537e` | Thumbnails and "Show" presses are kept per lane and path. |
| S1 | `0d39877` | The 2 MB cost test measures CPU time and compares with a baseline. The scanner measures each row once. |
| Nit, comment | `bda18ec` | The comment for `onVisitEnd` is above `onVisitEnd` again. |

### K1

`src/renderer/lib/lane-links.ts`. The scanner now marks each address with `edge`: it and the text before it reached the right edge of the row (within 4 columns), or it began on the row before. To know this for hyperlinks, the scanner measures a hyperlink's visible text instead of skipping it, returns the address when the hyperlink closes or its row ends, and keeps the column across an up or down cursor move. The store drops a recent address only if it has `edge`, came in an earlier frame, and is the beginning of the new one.

Review's two capture files (two sessions of 20 turns each, at 100 and 89 columns, 31 printed addresses each) are fixtures in `src/renderer/lib/__fixtures__/lane-links/`, stored as JSON with the pty reads and their times. `lane-links-captures.test.ts` requires every printed address and no other, read as it arrived and read at once as after a reload.

| | Missing | Not printed as such |
|---|---|---|
| `a0d3fd2`, both captures | 5 tests of 6 fail | |
| Now, 100 columns | 0 | 0 |
| Now, 89 columns | 0 | 0 |

The review counts four sessions and 178 addresses. The folder holds two capture files with 62 printed addresses; those are what the test covers.

**What I checked before copying the captures.** I stripped the escape sequences and searched both files for the user name, `/Users/`, `/home/`, `@`, `sk-ant`, `token`, `Bearer`, `gmail`, host names, and every path that is not a URL. Found: Claude Code's start screen with its version, the model name with "API Usage Billing" (the stand-in API key's billing label, not an account), and one temporary scratch folder path of Review's session, which holds no user name. No key, no account name, no e-mail address. The window title sequences say only "Claude Code". The README beside the fixtures records this.

**My own fixtures.** The streamed-reply tests are rebuilt on the bytes of the live lane (cursor column moves, the first row full to the edge, the second row growing, cursor up between frames): as hyperlinks, one item, live and after a reload. As plain text the result is the whole address plus the first row's piece, which is the accepted K2 behaviour for an address cut at the last column without a hyperlink. A new test draws a list the way Claude Code does (marker one frame earlier, then skipped with a cursor move), with hyperlinks and without: both addresses are kept.

**The half-written address from the live lane.** The kept output of the first live lane (`…/because/it/is/long` beside the whole address, 89 columns) gives one item with the new rule, read at once and read in pieces with times.

### S2

`electron/src/main/image-preview.ts`: `imageInfo` and `imagePreview` take an optional list of folders. With it, what the path resolves to must be inside one of those folders (each resolved too) or a temporary folder, or the answer is the new refusal `outside` and the file is not opened. A call with no list, which is a click or a "Show" press, behaves as before. Anything that is not a list of at most 8 folders allows nothing. The panel sends the lane's folders with every unasked read. 7 new tests in `image-preview.test.ts` use real symlinks: a link in the folder that points out, a path through a linked folder, `..`, a sibling folder with the same beginning, a link outside that points in (read, since the rule goes by the real path).

### S1

The test failed under load because its limit was on the clock. It now measures the process's CPU time (vitest runs each file in its own process), best of three, with two limits: 2 s for 2 MB with an address and an image on every line, and at most 40 times the CPU time of the same lines without them. Measured here inside vitest: 0.18 to 0.38 s and a ratio of 10 to 18, quiet and with 40 busy processes running. The clock time of the test under that load was 10 to 13 s, and it passed.

**Can the per-address cost be recovered cheaply?** Partly, and that part is done: the scanner measured each row twice and copied each found link, and now does neither. I could not reproduce the size of the drop Review measured. Three versions (`992b40c`, `a0d3fd2`, now) each gave 0.18 to 0.38 s for the 2 MB in vitest, and the spread between runs was larger than the difference between versions; in plain Node all three were between 15 and 23 MB/s. The current code was not slower than `992b40c` in any pairing. In a profile of address-heavy output, about half the time is the shared matchers of `lib/terminal-links.ts` (the URL pattern and the image path matcher). Making those cheaper means changing the rules the terminal also uses, so I left them.

### Checks

- Typechecks: root and electron, clean.
- Renderer, touched files only: `lane-links.test.ts`, `lane-links-captures.test.ts`, `lane-links-wrap.test.ts`, `lane-links-collector.test.ts`, `artifacts-panel.test.ts`, `preview-visit.test.ts`: 124 passed.
- Electron: `image-preview.test.ts`, 39 passed.
- No full suite run, as asked.

### Seen running

Isolated dev instance on the reserved port, own `OPERATOR_DIR`, one real lane of a scratch project at about 126 columns, light theme, side panel at its default width. The lane replied with a bulleted list, a numbered list, a sentence with a 140-character address and a relative path to a symlink.

- Bulleted list: `localhost:5061` and `localhost:5061/admin` both listed. Numbered list: `api.example.dev/v1` and `/v1/users` both listed.
- The long address of the reply, which wrapped over two rows: one item.
- The symlink inside the lane's folder that points to an image outside it: "Not read: outside this lane's folder" with "Show"; after pressing it, the thumbnail with 1024 × 1024 and 75.1 KB.
- An address typed into the prompt at normal speed and not sent: nothing listed.

**One thing seen that is not right.** My driver typed the prompt at 2 ms a key. The prompt box redrew while the address in it was growing, and four pieces of the typed address were listed (`https://a`, `https://example.org/r`, and two longer ones). They fit on their row, so the new rule keeps them; the check that K1 replaced would have dropped the first two. Typing at 130 ms a key listed nothing, and a paste arrives in one piece, so I expect this only from scripted input. I did not fix it: telling it apart from a list needs the scanner to track rows, which is a larger change than this round.

Not seen running: dark theme, the 360 px width and the per-lane thumbnail nit in a second lane (covered by a real-component test). No new captures: the rows show the scratch folder's path.
