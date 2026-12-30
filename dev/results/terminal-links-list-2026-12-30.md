# Artifacts tab: the links and images a lane's terminal printed

Date: 2026-12-30. Branch `operator/terminal-links-list`, from main `988632d`. Not pushed, not merged.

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
