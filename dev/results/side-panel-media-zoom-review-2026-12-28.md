# Review: zoom for media in the side panel

Date: 2026-12-28. Branch `operator/side-panel-media-zoom` @ `6c9b241`, from main `8ab9b97`.

## Verdict: HOLD

Two things must change before merge: H1 (a usage figure in files bound for a public repository) and
M1 (the keyboard stops working at the zoom limits). M2 is a small fix that belongs in the same pass.
The rest can follow later. The zoom arithmetic, listener cleanup and per-lane record are sound.

## Findings

### H1. Three screenshots show the weekly plan percentage
`dev/results/side-panel-media-zoom-2026-12-28/53-lightbox-light.png`, `54-lightbox-zoomed-light.png`,
`55-lightbox-zoomed-dark.png`

The footer reads "Week 64%" in all three, without any image processing. The model, effort, MCP count and
the start of a `/private/t…` path are also readable. No email, account name or spend figure appears.
The other ten show only the side panel and test images. None of the 13 has identifying metadata.

The branch is not on the remote yet. Crop or drop the three files by rewriting `6c9b241`. Deleting them
in a later commit would still publish them in the history once main is pushed.

### M1. Reaching a zoom limit with the buttons drops focus out of the viewer
`src/renderer/components/ZoomableImage.tsx:231`, `:240` (`disabled` on the focused button)

Click "+" until 800%. The button becomes disabled while it has focus, and Chromium moves focus to
`body`. The same applies to "−" at the minimum. Observed in Chromium 148:

- Cmd-minus, the likely next key, leaves the image at 800% and reaches `window` unhandled. In the app
  that goes to the View menu's zoom, so the whole window shrinks.
- In the enlarged note screenshot, Escape no longer closes the dialog. With focus in the viewer it does.

The jsdom test "the buttons stop at the limits" does not check focus. Possible fixes: `aria-disabled`
with a no-op click, or moving focus to the box when a button becomes disabled.

### M2. The focus ring of every bar button is drawn around the whole panel
`src/renderer/components/ZoomableImage.tsx:310`, `src/renderer/styles.css:49`

`MediaButton` uses `media-focusable`, whose ring is an absolutely positioned `::after`. The button has
no `position: relative`, so the ring takes the nearest positioned ancestor. With Tab on "zoom out" (22 × 22)
the ring measured 420 × 600, the full test panel. In the app that ancestor is the side panel surface
(`SidePanelSlot.tsx:146`), or the fixed dialog for the screenshot. A keyboard user cannot tell which
button has focus. This also affects "Open in the system viewer" and "Close" in the Image tab header.

### L1. A rotated photo loses its position on a tab switch or a second click
`src/renderer/components/ZoomableImage.tsx:116-121`

Main reports the header size without EXIF rotation. On remount the saved view is first limited against
that unrotated size, and the result overwrites the saved view before the image loads. Test: header
4000 × 3000, loaded 3000 × 4000, zoomed to 17%. The saved vertical centre went from 0.612 to 0.5, and
the image moved 77 px. The scale was kept. Limiting saved views only once the image has loaded fixes it.

### L2. Dragging a fitted screenshot onto the backdrop closes the dialog
`src/renderer/components/ZoomableImage.tsx:166`, `AppPreviewPanel.tsx:892`

A fitted image takes no pointer capture, so press on the image and release on the backdrop produces a
click on the backdrop. A zoomed image is captured and stays open. The draft note is not affected.

### L3. Closing a lane with an image open leaves its zoom record
`src/renderer/views/DashboardView.tsx:584` is the only `forget`.

One small object per such lane stays until the app quits. `panelImages` already behaved this way on main.
It does not grow with the number of images opened, because each session holds one entry.

### Nit
At a fractional panel width, up to 0.4 px of background shows at the far edge, because `clientWidth` is
rounded (`ZoomableImage.tsx:106`).

### Test gap
No test covers the changed dialog in `AppPreviewPanel.tsx`: click on the image, backdrop, Escape, Close.

## The cases in the brief

1. **Keys.** Correct while focus is in the viewer, and untouched elsewhere. The hole is M1. There is no
   route to the terminal pty. The viewer itself does not handle Escape; only the dialog does.
2. **Listeners.** Clean. Listener and node counts were identical after 40 and after 200 image opens
   (157 and 11). The non-passive wheel listener is on the viewer's box only, so it cannot block terminal
   scrolling.
3. **Pan limits.** Clean apart from the nit. Panel widths from 20 to 900 px kept the image in view.
4. **Zoom record.** Same path keeps, different path resets, closing forgets. Exceptions: L1 and L3.
5. **Frames and layers.** 300 wheel events in one frame make one update. A 4000 × 4000 image at 600%
   created no compositor layer larger than the 640 × 700 window. I did not run a 100-million-pixel image.
6. **Draft note.** Nothing in the new handling saves, sends, cancels or deletes the draft. Closing the
   dialog only clears the enlarged image. See M1 for Escape and L2 for the drag.
7. **Source-text assertions.** Still real. Four separate breaks each failed the file: no `seq` passed,
   drawn without `ok`, no `onError`, no `!broken`. It passes unmodified.
8. **`electron/`.** No file changed.

## What was run

- Root `tsc --noEmit` and the `electron` typecheck (main and renderer): pass.
- The five test files in the diff: 94 pass. Five existing files that cover the toolbar icons, the Preview
  panel and the stylesheet: 44 pass. The full suites were not run.
- The real `ZoomableImage` and `ImagePanel` in headless Chromium 148, with real mouse and key input. The
  dialog wrapper was a copy of the one in `AppPreviewPanel.tsx`. The Electron app was not launched, so
  the window zoom in M1 is inferred from the unhandled key.

## Recommendation

Design fixes H1, M1 and M2 on the same branch, with a focus test for M1. L1 and L2 are cheap to include.
A re-review needs only that diff.
