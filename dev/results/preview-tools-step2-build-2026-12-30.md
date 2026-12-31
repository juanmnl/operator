# Preview tools, step 2: build result

Date: 2026-12-30. Branch `operator/preview-tools-step2-build`, from main `26eb733`, with main
`458e982` merged in (no conflicts). Not pushed. Spec:
`dev/results/preview-tools-step2-spec-2026-12-30.md` on `operator/preview-tools-step2-spec`.

All nine spec commits are built: parts A, B and C and the Electron Reload. The user's answers to
the five questions ("go with recommended") are applied.

## Commits

| Commit | Spec | What |
|---|---|---|
| `15b7a8c` | 7, 8 | Electron hook with attaching state, `retry()`, last window per lane; the Electron row with the window chip, picker, states and Retry |
| `e150c9a` | 1 | `fitBar()` in `lib/preview-toolbar.ts` |
| `a359892` | 2, 3 | The panel uses the rule: More menu, path minimum 120 px, tools row never wraps, controls disabled and not removed with no page |
| `15f5a12` | | Merge of main |
| `1c8a98d` | 9 | `previewCdpReload` in main, Reload on the Electron row |
| `87b5731` | 4, 5 | The View band with Width and Grid; grid settings band and caret removed |
| `d74df97` | 6 | Redline unit px or rem, saved with the project |
| `9f375a5` | | Two defects found in the running app (below) |

Commits 7 and 8 are one commit, as are 2 and 3, and 4 and 5. In each pair the second has no
state in which the first ships alone without a duplicate or a dead control.

## What changed for the user

- The bar is one row when everything fits (from 854 px; 984 px in an Electron project) and two
  rows otherwise. It is never three.
- Address controls that do not fit are in a More menu at the end of the address row, in this
  order of leaving: Back to /, Open in browser, Screenshot, the source control, Forward, Back.
  Reload, the server chip and the path never move. The path field is at least 120 px.
- In an Electron project at 360 px the source choice is in More as two ticked items
  (question 4).
- The pointer modes and View never move. Grid and Redlines leave the tools row together when
  they do not fit (under 396 px with two notes counted; 366 px with none) and are then reached as
  switches in the View band. They are not in More.
- With no page the pointer modes, Grid and Redlines keep their place without ink
  (`aria-disabled`, a title that says nothing is loaded). The rows are the same with and without
  a page.
- View opens a band under the bar: Width (Fit, 375, 768, 1280, Custom 240 to 3840, Rotate),
  Grid (switch, and the grid's settings while it is on), Redlines (switch, and Unit px or rem
  while it is on). Each section has one line that says the result and where it is saved.
- The four width buttons, the caret beside Grid and the grid settings band are gone. ⌘K "Edit
  layout grid" turns the grid on and opens the View band.
- A width preset sets the page's width only (question 2). Rotate lays a preset out at its other
  side: 768 becomes 1024 wide.
- The redline unit is stored on the project as `previewRedlineUnit`, beside `previewGrid`
  (question 3). In rem a label reads `1.50 rem`, the distance divided by the page's root font
  size.
- Electron source: the row is Reload, the source control, the window chip (name and size; a
  picker when the app has several windows), Retry after a lost connection or an attach slower
  than 8 s, and Screenshot. No Back, Forward, server chip, path, Back to / or Open in browser.
  The page area says Looking, Attaching, Disconnected, "This app has N windows" or "No Electron
  app is answering"; the last only when the app has no window and nothing is being attached.
  This closes Review #6441 P1 and N1.
- Reload on the Electron row reloads the app window (question 5). Main refuses a reload for any
  window other than the attached one of that lane's port, and until that window's setup has
  finished.

## Decisions that differ from the spec, or that it left open

- **Widths in the fit rule.** The spec's table gave rounded widths. The rule uses a table of
  measured control widths (`BAR_W`), which puts the one-row threshold at 854 px and 984 px
  where the spec said 859 and 987.
- **Long labels.** The source's and the chip's long labels appear only once every address
  control is on the row. With the spec's rule a label grew at one width and shrank again at the
  next width where a control came back.
- **Readout.** The scale readout (`900 · 67%`) is the last thing on the tools row and is
  dropped when it does not fit; the same figure is in the View band's Width line. It is a
  button that opens the band.
- **Custom equal to a preset.** Typing 768 into Custom selects the 768 preset. A stored flag
  for "custom" would be needed to keep them apart, and nothing else depends on it.
- **Retry on the Electron row.** Retry takes room, so at 360 px the source control goes to More
  while Retry is shown. The chip keeps its 150 px minimum.
- **`dev/mock-bridge.ts`** is unchanged. It lists none of the `previewCdp*` calls, and the
  renderer treats the new one as optional like the others.
- **Per lane or reset.** Held per lane: width, rotated, grid on, redlines on (the lane's
  layout), the last attached window (for this run). Reset on a lane change: the View band's open
  state, a width being typed, the More menu, the window picker, the attach state.

## Tests

Real-component tests mount the panel once and change the lane without remounting it.

- `preview-electron-row.test.ts` (20): the row's contents; disconnect with one window then
  Retry; the app restarted with a new window id; the app gone; a refused attach; an attach
  slower than the 2 s poll is not asked for twice; "No Electron app is answering" never during
  an attach; slow attach offers Retry; the picker hides and restores the native view, on Escape
  and on a lane change; the chosen window held per lane; switching lane or source while
  attaching; Reload while attached, attaching, disconnected, and with several windows.
- `preview-bar-fit.test.ts` (10): the drawn controls equal `fitBar`'s answer at 360, 426, 603,
  903 and at each threshold with 1 px either side, in a web and an Electron project; each
  control in exactly one place; the path's 120 px minimum with a long path and a read-only visit
  path; More does what the buttons do, hides and restores the native view, closes on Escape,
  click-away, a lane change and when the panel is made wider; the tools row with no page.
- `preview-view-band.test.ts` (21): open and close by the button, Escape, a lane change, not by
  a click in the page; the 60% cap and scroll; presets; Left and Right; Custom on Enter and on
  blur; an invalid width; a typed width not carried to another lane; a custom width across a
  reload; an older stored 375; out-of-range and non-numeric stored values; Rotate and its reset;
  disabled Rotate; grid settings in the band and with no project; the unit control; no page;
  the Electron source's Width line.
- `lib/preview-toolbar.test.ts` (22), `lib/preview-view.test.ts` (9),
  `lib/preview-electron.test.ts`, `shared/redlines.test.ts`, `shared/preview-overlay.test.ts`.
- Main: `preview-cdp-attach.test.ts` (reload: attached, wrong window, wrong port, nothing
  attached, during setup, after detach, after a replaced attach), `overlay-fns.test.ts`.
- Older tests updated: they chose widths with the removed buttons, used the removed `<select>`
  of windows, or found the source control by a label that now depends on the width.

Run: both typechecks clean. Full renderer suite once: 201 files, 3315 tests passed. Full
Electron suite once: 94 files, 1794 tests passed.

Not covered by a test: `viewBandAsk` (⌘K "Edit layout grid" opening the band), which needs the
parent; and anything that needs layout, which jsdom does not do (the band's real height, the
wrap of the grid fields). Those were checked in the running app, except ⌘K.

## Seen in the running app

Isolated dev instance (own `OPERATOR_DIR`, port 1433, CDP 9344), one real lane in a scratch
Electron project, side panel dragged to each width. Captures are in
`dev/results/preview-tools-step2-build-2026-12-30/`, cropped to the panel.

Seen:

- 360, 426, 603 and 903 px, dark and light: two rows of 30 px, no row wider than the panel, no
  control outside the panel, path 165, 149, 176 and 476 px. More present at 360 and 426, absent
  at 603 and 903 (`*-view.png`).
- More at 360 px: Web server (ticked), Electron app, Screenshot, Open in browser, Back to /;
  closed by Escape (`*-360-more.png`).
- The View band at each width, closed by Escape with the focus back on View. With the grid and
  redlines on it is 317 px tall at 360 and 426, and 265 px at 603. In a 346 px tall panel it
  was 208 px, which is 60%, and scrolled inside.
- 768 (`768 × 1024 at 55%`), Rotate (frame 1024 px, `1024 × 768 at 42%`), Custom 900, then 12
  typed: the field went back to 900 with the error edge (`dark-426-view-custom-invalid.png`).
  At 603 px the readout `900 · 67%` is on the tools row; at 426 px it is not.
- Unit switched to rem and the line read "unit saved to gridapp".
- No page, light, 360: pointer modes without ink (`light-360-no-page.png`).
- A real Electron app as the source: attached, chip `Grid app · 900 × 588`, the app drawn;
  Reload pressed and the window stayed attached; the View band's Width line read "Set by the
  app window: 900 × 588" with no controls. The app stopped: "Disconnected" with Retry, still so
  after two polls. The app started again: nothing attached until Retry, then attached.

Two defects found there and fixed in `9f375a5`: the grid fields ran past the panel's edge at
360 px and gave the band a horizontal scrollbar; and the window chip was 118 px while Retry was
shown.

Not seen:

- A project that is not an Electron project (the scratch project is one, so the source control
  was always present).
- The content of the scratch web page. Its page area was blank in the web source, though the
  page answered and the controls were live. A Vite error page at the earlier address painted in
  the same build, so the frame does render; I did not find why the scratch page was blank.
- The redline numbers in rem on a page, the grid with a custom colour, Inspect with More open
  (the native view's hiding is covered by the component tests only).
- ⌘E, ⌘' and ⌘⇧' in the running app. Their handlers in `DashboardView.tsx` are not changed.
- The main view (Preview outside the side panel), and a lane change with the band open.
- An app with several windows (the picker), which only the component tests cover.

## Shared files and conflicts

Main at `458e982` (Artifacts tab and Diff tab) is merged into the branch without conflicts, and
the suites above ran after the merge. Edits to shared files:

- `AppPreviewPanel.tsx`: 394 lines added, most in the bar's markup and the block before it.
- `DashboardView.tsx`: 26 lines. `gridEditing` is replaced by `viewBandAsk`; the redline unit
  is read from and written to the project.
- `session-layout.ts`: 18 lines. `PreviewView.width` is `'fit' | number`, plus `rotated`.
- `CanvasPanel.tsx`: not touched.

Any branch that still edits the Preview's toolbar markup, `gridEditing` or `PREVIEW_WIDTHS` will
conflict with this one.

## Recommended next

- Review of this branch, with the cases under "Not seen" as the ones to try by hand. Owner:
  Review.
- A component test for ⌘K "Edit layout grid" opening the band, at the `DashboardView` level.
  Owner: Code.
