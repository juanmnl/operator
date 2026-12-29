# Second review: zoom for media in the side panel

Date: 2026-12-28. Branch `operator/side-panel-media-zoom` @ `f2b7ed3` (code head `4e1a789`).
Read: the fix diff `efc9fbc..f2b7ed3`, plus the rewritten base against the old `6c9b241`.

## Verdict: MERGE

H1, M1, M2, L1, L2 and the rounding nit from #6061 are fixed. No new defect blocks the merge.
Merge or push only this branch. The old commit `6c9b241` must not be put on a branch.

## Findings

### Nit 1. A press on the backdrop released on the screenshot still closes the dialog
`src/renderer/components/session/AppPreviewPanel.tsx:894-901`

The comment says only a click that began and ended on the backdrop closes. The browser sends the click
for that gesture to the backdrop, so the handler cannot see that it ended on the picture. Observed in
Chromium. Main closed on this gesture too, and the draft note is kept. Only the comment is wrong.

### Nit 2. L3 is unchanged
A lane closed with an image open keeps one small zoom entry until quit. Design's reason holds:
`panelImages` has the same lifetime on main, and both should be cleared together.

## The six checks

1. **H1: fixed.** Files 53, 54 and 55 are in none of the eight commits. `efc9fbc` differs from `6c9b241`
   only by those three files and the write-up's screenshot section. Captures 60, 61, 70, 71 and 72 show no
   footer, usage figure, model or path, and carry no identifying text. The branch is not on the remote.
2. **M1: fixed.** In Chromium, with the real Preview panel: at 800% a mouse click, Enter and Space each did
   nothing, and focus stayed on the button. The accessibility tree reports it as disabled, focusable and
   focused. Cmd-minus then went to 600% and did not reach `window`. Escape from the button at its limit
   closed the dialog.
3. **M2: fixed.** The class has two users, the viewer's box and `MediaButton`, and both already set
   `position: relative` inline, so the class rule moves nothing. Neither sets a `z-index`. The ring
   measured the size of each of the six buttons, and of the box.
4. **L2: fixed.** Capture was taken by the viewer's box and released at the end of each press on it.
   - Fitted or zoomed image to backdrop, and bar to backdrop: the dialog stays open.
   - A whole click on the backdrop closes it, including straight after a drag. The press record is set again
     on every mouse press, so it cannot leave the dialog stuck. Escape and Close do not depend on it.
   - Double-click still goes 66% → 100% → 66%, bar buttons still click, and text outside still selects.
   - Nothing was sent or deleted, and the draft stayed open.
   - Pointer cancel was not produced in the browser. By reading: it ends the drag, and the browser releases
     capture itself.
   - **The dialog's press-release test does fail against the old handler.** I put the old handler back in a
     scratch copy: that test failed and the other six passed.
5. **L1 and rounding: fixed.** The rotated photo kept its position exactly across a tab switch. At whole
   widths (420, 421) the horizontal limits are exact, as before. At fractional sizes the image now covers
   the box, with less than 1 px hidden at the far edge.
6. **`data-annotate-overlay`: harmless.** Only the new test reads it. No style or code uses it.

## What was run

- Root `tsc --noEmit` and the `electron` typecheck: pass.
- Seven test files, 108 tests: pass. These are the three in the diff, the three other Preview panel files and
  the link wiring file. The full suites were not run.
- With the M1 and L1 changes reverted in a scratch copy, their two new tests fail as intended.
- Headless Chromium 148 with real mouse and key input, on the real `AppPreviewPanel` and `ImagePanel`. The
  Electron app was not launched. Design reports checking the window zoom there with real keys.
