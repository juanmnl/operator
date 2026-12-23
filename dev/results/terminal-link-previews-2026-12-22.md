# Terminal link previews — result (2026-12-22)

Lane: Design. Branch `operator/41cfc0` (the lane's worktree branch, from main @ e30d17d).
Not merged, not pushed.

## Result

Both parts of the brief are built and were checked in the running app.

- **Hover.** A link to a local image (absolute path or `file:` URL, including the
  `[image] /path (151.2KB)` lines) shows a card under the link with a thumbnail, the file
  name, the pixel size and the file size. An http(s) URL shows the full address and its
  actions. Hover reads nothing from the network: the URL card is built from the link text.
- **Click.** An image opens in a new Image tab of the side panel. A `localhost` or
  `127.0.0.1` URL opens in the side panel's Preview tab. Any other URL keeps `openExternal`.
  ⌘-click always uses the system default. The card offers both actions, with the `panel`
  glyph for the side panel and the `external` glyph for the system default.
- **Missing file.** A plain "File not found" card with the path. No toast.

## Commits

- `cff443a` Add link previews to the lane terminal: a hover card, and side-panel opens for
  images and local URLs
- A second commit adds this file and the screenshots.

## The stuck hover card: cause and fix

Cause: a hover card closed only when a leave or close event arrived, and nothing checked
where the pointer was. Two cases produce no such event. First, xterm 6 scrolls its viewport
without a DOM `scroll` event (measured in the running app: 4 `wheel` events, 0 `scroll`
events), so the store's scroll listener never ran for terminal scrolling. Second, content
that changes under a stationary pointer produces no `mouseleave`.

The link card shares that store, so the fix is in the store (`use-hover-card.ts`): every
`mousemove` checks the pointer against the open card's region and closes the card when the
pointer is outside it, and `wheel` closes it. The sidebar hover cards get the same check.
This is verified for the link card only; I did not reproduce the old sidebar case.

## Decisions to know about

- **Size cap:** `IMAGE_PREVIEW_MAX_BYTES` = 20 MB (`src/shared/image-preview.ts`). A larger
  file shows "Too large to preview (limit 20.0 MB)" and still offers the system viewer.
- **Read path:** `electron/src/main/image-preview.ts`. Absolute path, image extension on the
  path and on its real path (a symlink named `.png` that points at a text file is refused),
  regular file, size under the cap, bytes read from the same open handle. A refusal is a
  returned value. The renderer never gets an arbitrary file read.
- **Redraw rule:** the card closes when the link's own lines change or the viewport moves.
  A redraw elsewhere (a status line repainting) leaves it open; otherwise it could never
  open in a streaming lane.
- **After Escape, scroll or redraw** the card does not reopen for that link until the
  pointer leaves the link. xterm re-reports the hovered link after each repaint, which
  would otherwise reopen it at once.
- **Side-panel widths:** 150 and 300 px do not apply. The docked panel's minimum is 360 px
  (`PREVIEW_PANEL_MIN_W`). Checked at 360 and at 426 (the maximum at an 1100 px window).
- **Image tab:** appears only while an image is open and is not restored after a reload.
- **Pty:** no write path was added. The card's buttons keep focus in the terminal
  (`mousedown` is prevented), so no focus report is sent either. The write gate and submit
  queue are untouched.

## Two defects found in the running app and fixed

1. The 4 px gap between the link and the card was the top of the next terminal row. A link
   on that row took the hover and closed the card before the pointer reached it. The gap is
   now padding inside the card's element.
2. xterm caches a row's links while the pointer stays on that row. A row rewritten under a
   resting pointer kept its old links, so a link in the new text got no hover and no click
   until the pointer visited another row. This affected link clicks before this change
   too. `TerminalPane` now clears that cache after each write (two private fields of
   xterm's linkifier, guarded).

## Checks

| Check | Result |
| --- | --- |
| `electron: npm run typecheck` (main and renderer tsconfigs) | exit 0 |
| `electron: npm run build:main` | exit 0 |
| Root vitest (renderer) | 158 files, 2689 passed, 0 failed |
| Electron vitest | 76 files, 1269 tests. 5 full runs: see below |

Electron suite runs: one run passed 1269/1269. Two runs failed one test in
`worktree.test.ts` ("a clone that hits the time cap…", a 50 ms cap). One run failed one test
in `transcript-stuck-tick.test.ts`. A run without the new test file passed 1254/1254. Both
failing tests are in files this branch does not touch, both depend on timing, and
`worktree.test.ts` passes when run alone. The machine was under memory pressure during
these runs. I read this as load-sensitive tests, not a regression, but it is not proven.

New tests: `terminal-links` 30 (classification: image path, `file:` URL, localhost URL,
other URL, path with spaces and parentheses), `terminal-link-card` 33 (each of the five
close triggers), `use-hover-card` 11, `session-layout` +7, `preview-port` +3,
`image-preview` (main) 15.

## Verified in the running app

Isolated `OPERATOR_DIR` in a scratch folder, dev server on 1422, CDP on 9341. The lane ran a
stand-in `claude` script that prints a fixture log; no agent ran. Driver:
`dev/drive-terminal-links.mjs`.

- Dark and light (Mission Control): image card, localhost URL card, external URL card with
  a long address, not-found card, side panel after a click.
- Dark only: path with spaces and parentheses, SVG by `file:` URL, tall image, file over
  the cap, long file name on a wrapped line, OSC 8 URL and OSC 8 image link, a non-image
  path (no card), card placed above the link near the bottom of the window.
- Close triggers: mouse leave (off the link, and off the card), wheel scroll, output that
  scrolls the viewport, a redraw of the link's line, a redraw elsewhere (stays open), the
  pane hidden under a resting pointer, Escape, window blur.
- Click: image link to the Image tab, `127.0.0.1` URL to the Preview tab, click with mouse
  tracking on, the card's "Side panel" action, click on a missing file (card, no toast,
  nothing opened), Close on the Image tab.

## Not verified

- A click on an external URL and any ⌘-click, in the running app. They would open the
  browser or the system viewer on this Mac. Unit tests cover the routing.
- A switch between two lanes. I hid the pane with the main-view switch, which flips the
  same `active` flag, and a unit test covers it.
- The loading state of the image card (the read finished before a screenshot).
- The page inside the Preview tab after a URL click. The tab opened pinned to `:1422` with
  the path `/` (see `41-side-panel-preview-after-click.png`), but the frame is blank in the
  screenshot. The only local server was the app's own dev server, which is a poor target.
- A real Claude Code TUI, the packaged build, the Mr Pink and 1984 themes.

## Known limits

- Two paths in one sentence can read as one: "/tmp/a.txt, then shot.png" is taken as a
  single path and shows "File not found".
- The card's actions are mouse only.
- A `127.0.0.1` URL is pinned by port, so the Preview tab shows `localhost:<port>`.
- A link under the "waiting at a startup screen" notice cannot be hovered while the notice
  covers it. The notice predates this change.

## Screenshots

In `dev/results/terminal-link-previews-2026-12-22/`:

- Image card: `60-dark-image-card.png`, `51-light-image-card.png`
- URL card: `61-dark-url-card-localhost.png`, `62-dark-url-card-external.png`,
  `52-light-url-card-localhost.png`, `53-light-url-card-external.png`
- Not-found card: `63-dark-not-found-card.png`, `54-light-not-found-card.png`
- Side panel after a click: `64-dark-side-panel-image-after-click.png`,
  `55-light-side-panel-image-after-click.png`, `41-side-panel-preview-after-click.png`,
  `42-side-panel-image-narrowest-360.png`
- Other states: `24-image-card-svg-file-url.png`, `26-image-card-too-large.png`,
  `27-image-card-long-name.png`, `43-card-near-bottom-with-panel-open.png`
