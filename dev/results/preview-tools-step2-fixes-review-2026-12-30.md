# Review: fixes for the Preview tools step 2 findings

Date: 2026-12-30. Branch `operator/preview-tools-step2-fixes` @ `5759255`, from main `e60b426`. It merges without conflicts into main `2c3a1c8`.

## Verdict: MERGE

All seven findings from #6494 are fixed. I found no new defect, only one small older one.

## Finding

### F1, low, already on main: closing the View band with its button stores a width nobody typed
`PreviewViewBand.tsx`, `apply()` on blur. On Fit, press Custom, type nothing, and press View to close the band. The width changes from Fit to the panel's current width, 603 px in my test, and is saved. Escape no longer does this, so the two ways of closing now differ. **Suggested fix:** apply nothing when the number Custom started with was not edited. Owner: Design, with the next change to the band.

## The six points

I compared the branch with main `e60b426` in headless Chromium, with the real panel and the real cover of a suspended lane.

**1. P1: fixed**

| Case, then a change to suspended lane B | Main | Branch |
|---|---|---|
| Width 500 typed, no Enter | B goes from 375 to 500 | B stays at 375 |
| Grid gutter 33 typed | stored | dropped |
| Grid colour typed | stored | dropped |
| More open | still open in the first render of B | gone in that render |

- The band, More and the window picker are closed in the next lane and do not open again on the way back. More opens again when pressed.
- For the band and the window picker I confirmed the state after the change. That they go in the same render follows from the code, which is the same as for More.
- Changes made just before a normal close are kept: a preset and Escape at once, a width or gutter with Enter and then Escape, a width with Enter and then the View button, and a width or gutter typed and then the View button.

**2. P2: fixed.** On Fit, Escape gives Fit with 500 typed and with nothing typed. On a stored 900, the first Escape puts 900 back and the second closes the band. After an invalid number and two Escapes, the reopened band takes a new width as usual.

**3. P3: fixed**
- With the long external address I measured every width from 360 to 480 px. More is always inside the panel, with at least 8 px to spare. On main it is outside from 360 to 379 px.
- The chip is 162 px wide at 360 px and never narrower.
- No threshold moved. I compared the old and new rule for 813,024 combinations of width and controls, and every control is in the same place.

**4. P4: fixed.** I ran the real panel against the real attach code in main, with a simulated app.
- After Retry during a slow attach, main has nothing attached, also 5 seconds later and after changing to the web source. On main the first window stayed attached.
- Choosing the web source during an attach ends it at once. Going back attaches the window again.
- With one window, Retry attaches it again.
- A healthy attach had no detach during 9 seconds of window reads, or when I opened the band and changed modes.
- Inspect and Redlines: main sends them to the app only while a window is attached. Nothing stays attached after the web source is chosen, so they go to the web page. I checked the attached state and read the routing in `ipc.ts`; I did not run Inspect itself.

**5. P5 and P6: fixed**
- P5: choosing a window ends "Looking for the app…". Design's test covers the late answer, and a lane change and back. It passes.
- P6: Right from 1280 reaches Custom with the focus in its field, and a typed 1000 is applied. Left from Fit also works.

**6. P7: the test still catches errors.** I changed the rule in three ways: Screenshot in two places at one width, one control missing at one width, and Grid and Redlines also left to the band. The file failed each time. The test took 0.74 s here.

## What I ran
- Typechecks (root and both electron configurations): pass.
- Tests in the touched files and `preview-late-attach`: 89 pass. `preview-panel-attach` in electron: 8 pass. None went over its time limit.

Not run: the full suites and the Electron app. My test page does not have the app's fonts, so pixel widths in the app can differ slightly.
