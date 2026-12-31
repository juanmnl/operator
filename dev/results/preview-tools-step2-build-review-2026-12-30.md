# Review: Preview tools step 2

Date: 2026-12-30. Branch `operator/preview-tools-step2-build` @ `10aea36`, compared with main `458e982`. It merges into main `49ed9bb` without conflicts, also in `session-layout.ts`, `CanvasPanel.tsx` and `DashboardView.tsx`.

## Verdict: MERGE, then fix P1 to P3 before the next release

The blank web page is not caused by this branch. The bar, the native view, stored layouts, grid settings and Electron states work as specified. The findings are small and local, and none loses work.

## The blank web page
The address in the captures is `localhost:1433/dev/scratch-preview.html`, and 1433 is the test instance's own Vite server. Vite's root there is `electron/`, so it does not find that page and answers with Operator's own `index.html` and status 200. I got the same answer from Vite for that address and for a made-up one.

Inside the Preview that page has no Electron bridge, stops with an error and draws nothing. I loaded it in the real panel in Chromium: it is blank on this branch and on main. Some of Design's captures are white and not dark; I did not find out why.

A real page is drawn on this branch at 360 and 603 px with Fit, 375, 768, 1280, rotated 768, and custom 240, 900 and 3840, with the View band open, and again after it is closed. No width became zero.

## Findings

### P1, medium: a width typed in lane A can be stored for lane B
`PreviewViewBand.tsx`, `apply()` on blur. Type a custom width in lane A without Enter, then press ⌘1–9 to go to a **suspended** lane. That lane's "Suspended" cover takes the focus while the band is still open with lane B's values, so the width field applies A's number to B. With the real cover, lane B went from 375 to 500, and that is saved. A lane that does not take the focus is not affected. **Fix:** give the band the lane as its `key`, or ignore the blur once the lane has changed.

### P2, medium to low: Escape applies the width instead of dropping it
`PreviewViewBand.tsx` and the band's `onClose`. On Fit, press Custom, type 500 and press Escape: the width becomes 500. With nothing typed it becomes the panel's width, 603 in my test. Closing moves the focus to View, and the field applies its text when it loses the focus. **Fix:** clear the typed text before moving the focus.

### P3, medium to low: More is outside the panel at the minimum width with a long external address
`preview-toolbar.ts`, `fitBar`. With a pinned address such as `https://a-long-preview-name.example-host.com`, the server chip is 190 px wide. From 360 to 379 px the row does not fit, and at 360 px More sits at 358 to 380. Back, Forward, Screenshot, Open in browser and Back to / are then out of reach until the panel is wider. **Fix:** let the chip shrink in that case.

### P4, low: Retry during a slow attach can leave main attached to a window the panel does not know about
`PreviewElectron.tsx`, `retry()`. The app has two windows; choose one, wait more than 8 s, and press Retry. The panel asks again which window to show, but the first attach is not ended and later succeeds in main. Choosing the web source then does not detach it. While main is attached, Inspect and Redlines are sent to the app and not to the web page (by reading `ipc.ts`), until the lane changes. **Fix:** detach in `retry()`.

### P5, low: choosing a window while Retry is reading leaves "Looking for the app…" on screen
`PreviewElectron.tsx`, `retry()`. The read's answer is ignored and `checking` stays on. The app is shown, but the row keeps saying "Looking for the app…". The read takes 1.5 s at most, so the moment is short.

### P6, low: Custom cannot be reached with the Right arrow from 1280
The field gets the focus and loses it at once, so the choice returns to 1280. Left from Fit works.

### P7, low: a new test is close to its time limit
"every control is in exactly one place, at every width" in `preview-toolbar.test.ts` took 2.7 s alone. With other work running it took 7.3 s and failed at the 5 s limit. It can fail in CI. **Fix:** test fewer widths, or set a longer limit.

## The eight points
1. **Blank page:** see above.
2. **Native Inspect view:** I compared the last position and visibility sent to main with the page area. More hides it. Escape, a click elsewhere, a lane change, a source change and a wider panel bring it back in the right place. The View band moves it and never hides it. Nothing stayed hidden or covered a menu. The window picker is covered by Design's tests.
3. **Lane changes:** the band and More close and the Electron state resets. P1 is the exception.
4. **Stored layouts:** the tests for old presets, custom widths and bad values pass. Zero and negative values become Fit, and `rotated` counts only for a preset (by reading).
5. **Bar:** I measured every width from 360 to 1100 px in eight cases, including an Electron project, a 200-character path and a visit. There were never more than two rows, no controls overlapped, and the path was never under 120 px. P3 is the only problem. My probe page lacks the app's fonts, so it does not confirm the exact 854 and 984 px.
6. **Electron:** #6441 P1 and N1 are closed. Design's tests for disconnect and Retry, a new window id, slow attaches and switching all pass, as do the tests in main for a refused reload. A reload with a real app was not run by me.
7. **Grid and unit:** "Edit layout grid" opens the band with the settings, also when it is already open. I tested this at the panel, not through ⌘K itself, which offers it only while the Preview is on screen. The unit is saved on the project and reaches the page, and a project without it uses px.
8. **Shortcuts** are unchanged. **Captures** show no footer content, usage figures, model or private paths.

## What I ran
- Both typechecks pass on the branch and on the merge with main.
- Touched tests on the merge: 286 of 287 renderer tests and all 15 main tests pass. The one failure is P7, which passes alone.
- My own probes in headless Chromium and on the real panel.

Not run: the full suites and the Electron app.
