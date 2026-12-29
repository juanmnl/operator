# Zoom for media in the side panel

Date: 2026-12-28. Branch `operator/side-panel-media-zoom`, from main `8ab9b97`. Not merged, not pushed.

## Result

The Image tab and the Preview tab's enlarged note screenshot now share one viewer with zoom and pan.
Those are the only two places the side panel shows media: the Design tab draws no images, and the
Preview tab's page is the live app, not a picture.

What the viewer does:

- Opens fitted to the panel, never enlarged past 100%, with a 12 px margin (`--sp-5`).
- Cmd-scroll and pinch zoom toward the pointer. Scroll without Cmd moves the image when it is larger
  than the panel and does nothing otherwise.
- Drag moves the image when it is larger than the panel. An axis that fits stays centred; an axis that
  does not fit always covers the panel, so the image cannot leave the view.
- A bar under the header: zoom out, the current percentage, zoom in, `Fit`, `1:1`. The two icons are
  new magnifier glyphs with a minus and a plus (`ToolbarIcon`), the other two are words, so no two
  actions share a glyph. `Fit` shows as pressed while the image is fitted.
- Double-click switches between fit and 100% at the pointer.
- Cmd-plus (also Cmd-=), Cmd-minus and Cmd-0 act only while focus is inside the viewer, and are stopped
  there. Cmd-0 returns to fit. Arrow keys move a zoomed image by 48 px.
- Zoom is kept per lane, for the image that lane has open. Clicking the same path again reads the file
  again and keeps the zoom. A different path opens fitted. Closing the image forgets it. Switching tab
  or lane and coming back restores it. A panel resize keeps a zoomed image at its scale and refits a
  fitted one.

Choices to confirm:

1. Above 100% a raster image is drawn pixelated (`image-rendering: pixelated`), so a small icon shows
   its pixels as even squares. SVG is never pixelated and stays sharp at any zoom.
2. Maximum zoom is 800%. Images up to 128 px on the long side go to 3200%, and sizes between scale
   down from there (a 324 px image reaches about 1260%). Minimum is the fit, or 10% if that is smaller.
3. Cmd-0 means fit, because fit is the default view. 100% is the `1:1` button and the double-click.
4. In the enlarged note screenshot, a click on the image no longer closes it (a click now starts a
   drag). The Close button, a click on the backdrop and Escape close it. Zoom there is not remembered.

## How it is built

- `src/renderer/lib/image-zoom.ts`: the zoom arithmetic, no DOM.
- `src/renderer/components/ZoomableImage.tsx`: the viewer and the bar. The image is sized with CSS
  width and height and positioned with `translate`; there is no `scale()` transform and no
  `will-change`, so a very large image is not held as one enlarged GPU layer, an SVG is redrawn at its
  shown size, and a GIF stays the same `<img>` element and keeps playing. Wheel and pointer events are
  gathered into one React update per frame.
- `src/renderer/lib/panel-image.ts`: the per-lane zoom record (`createPanelImageViews`).
- `ImagePanel.tsx`, `DashboardView.tsx`, `AppPreviewPanel.tsx`: wiring. `styles.css`: the focus ring
  for the viewer, drawn as a layer over the image.
- No file under `electron/` changed. The app menu's zoom items did not need a change (see below).

## Seen in the running app

Dev build of this branch, own `OPERATOR_DIR` in the session scratch folder, dev port 1424, one idle
test lane in a scratch project. Input was real mouse and wheel input through the DevTools protocol,
and real key presses through System Events for the Cmd keys. Dark theme unless stated.

| Case | What was seen |
| --- | --- |
| Default | 1600 × 1000 PNG opens at 25%, fitted, `Fit` pressed. |
| Cmd-scroll | With the pointer on a marker in the image, six steps took it from 25% to 83%. The marker stayed within 2 px horizontally; it moved 87 px vertically because at that scale the image must start covering the panel's height and the edge limit applies. From 100% (no limit in play) a double-click kept the marker within 2 px. |
| Pinch | A wheel event with ctrl (what a trackpad pinch sends) zoomed toward the pointer. A physical pinch was not performed. |
| Scroll without Cmd | Zoomed: the image moved by the scroll amount, percentage unchanged. Fitted: nothing changed. |
| Drag and limits | Cursor is `grab`, `grabbing` during the drag, `default` when fitted. Dragging 3000 px in each direction stopped with the image covering the panel. The first run showed 0.4 px of background at the far edge at a fractional size; fixed, with a test that fails on the old code. |
| Double-click | Fit to 100% at the pointer, and back. |
| Cmd-plus, Cmd-minus, Cmd-0, focus in the viewer | Image went 25% → 33% → 50% → 33% → fit. The window's zoom factor stayed 1, and page width and pixel ratio did not change. The lane's prompt stayed empty. |
| Same keys, focus in the terminal | Cmd-minus changed the app zoom (page width 1100 → 1205) and Cmd-plus set it back; the image's zoom mode did not change. So the app's own shortcut still works outside the viewer. |
| Very large image | 9000 × 9000 PNG (81 million pixels) showed 0.9 s after the click. During 6 s of continuous Cmd-scroll, drag and scroll: 470 frames, median 16.7 ms, 95th percentile 17.6 ms, one frame of 167 ms. Reached 800%. |
| Small image | 16 × 16 PNG opens at 100% (`1:1` disabled, nothing to change), reaches 3200%, drawn as even squares. |
| SVG | With width and height: sharp at 600%, not pixelated. With only a `viewBox`: Chromium reported 300 × 100, zoomed normally. |
| Animated GIF | Two different frames were seen in screen pixels during 2.4 s of zooming, and the `<img>` element was the same one throughout. |
| Same image clicked twice | Zoom and position unchanged after the second open. |
| Different image | Opened fitted each time, including going back to the first one. |
| Tab switch | Image tab → Preview tab → Image tab: zoom and position restored. |
| Resize | Window 1100 → 1400 wide: a zoomed image stayed at 100%; a fitted one went 25% → 27% → 25%. |
| Light theme | Fitted and zoomed views, bar, and the focus ring checked. |
| Enlarged note screenshot (Preview tab) | Light and dark. Opens fitted with focus in the viewer; a click on the image does not close; Cmd-scroll and drag work with the same limits; Escape, Close and a backdrop click each close; the draft note stayed open and was cancelled, not sent. |

## Not seen

- A physical trackpad pinch (see above).
- The click on a path in the terminal. The image was opened through the same function that click
  calls (`openLink` in `terminal-link-card.ts`).
- An image at the 100 million pixel limit, or a large photograph. The test file was 81 million pixels
  of flat colour bands (688 KB), so decode time for a real photo of that size was not measured.
- A photo with EXIF rotation in the running app (covered by a component test only).
- The refusal states in the running app (component test only; their markup did not change).
- macOS with Reduce Motion or increased contrast.

## Findings

- The enlarged note screenshot's card is a fixed 90% of the window in each direction. A small
  screenshot sits in a large empty card, and a screenshot whose background matches the card has no
  visible edge at fit. A card sized to the screenshot, or a hairline around the image, would fix it.
  Not done here.
- The viewer's focus ring also showed after a mouse click in my run, not only after keyboard focus.
  The run had used the keyboard just before, which may be why. It does mark when the Cmd keys will
  act on the image.

## Tests

Real-component tests (jsdom, the real `ZoomableImage` and `ImagePanel`):

- `components/zoomable-image.test.ts`, 37 tests: default fit, size hint, rotated photo, Cmd-wheel
  toward the pointer, pinch, wheel without Cmd, drag, pan limits, the sub-pixel limit, controls and
  their limits, distinct glyphs, double-click, keys handled only inside the viewer and stopped there,
  resize, a 10000 × 10000 image (no scale transform, 300 wheel events in one frame make one update),
  16 × 16 at 3200% pixelated, SVG never pixelated, SVG without a size, GIF keeps its element.
- `components/session/image-panel-zoom.test.ts`, 9 tests: the Image tab held the way DashboardView
  holds it. Same image clicked twice, same path with a smaller file, different image, tab switch,
  one zoom per lane, close, resize, refusals have no zoom bar.
- `lib/image-zoom.test.ts`, 25 tests; `lib/panel-image.test.ts`, 6 added for the zoom record.
- `lib/terminal-link-wiring.test.ts`: three source-text assertions updated to the new markup.

Runs:

- Typechecks: `electron` `npm run typecheck` (main and renderer) and root `tsc --noEmit` pass.
- Touched tests: 6 files, 101 tests, pass.
- Full renderer suite, once: 171 files, 2938 tests, pass.
- Full Electron suite, once: 1722 pass, 5 fail, all 30 s timeouts in
  `src/main/worktree-cleanup-gaps.test.ts`. The run started with no free test slot and the machine
  showed its low-memory banner. That file alone passes 40 of 40, and this branch changes nothing
  under `electron/`.

## Screenshots

Folder `side-panel-media-zoom-2026-12-28/`, ten captures of the Image tab, each cropped to the side
panel. None shows the app's footer, a model name, a path outside the scratch folder or a spend figure.
Captures of the enlarged note screenshot are not in this folder; see the fixes write-up,
`side-panel-media-zoom-fixes-2026-12-28.md`.
