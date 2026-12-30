# Review: Preview tools, Step 1 (D1, D2, D4, D6, D8, D14)

Date: 2026-12-30. Branch `operator/preview-tools-step1` @ `9752f3b`, from main `4984ddd`.

## Verdict: HOLD

One new defect blocks: a lane restored in Inspect shows Inspect as on, but the inspector never starts (M1).
M2 is older, but it sends a note to the wrong agent, and D8 makes it easier to hit. Fix both in one pass.
D1, D2, D4, D6 and D14 are sound.

## Findings

### M1. Inspect does not work after it is restored (new, D8)
`src/renderer/components/session/AppPreviewPanel.tsx`, the `previewInspectOpen` effect, dependencies `[nativeHost, pageKey]`

The effect needs the stage, which is drawn only once the page answers. On a restore, `pageKey` is already
set while the page is still being checked, so the effect runs with no stage and returns. When the page
comes up neither dependency changes, and the effect does not run again.

- Observed on the real panel: restoring Inspect calls `previewInspectConfigure` and never
  `previewInspectOpen`. Choosing Interact and then Inspect by hand calls it.
- By reading main's side: without `open`, `active` stays false in `electron/src/main/preview-inspect.ts`, so
  nothing is injected. Hovering and clicking the page do nothing while the button is lit. Reload does not help.
- After a window reload this is new: on main the mode went back to Interact. Switching to a lane in Inspect
  has the same fault on main, and so do remembered redlines after a reload. One fix covers all three.

Likely fix: run the effect again when the page comes up (`pageUp` as a dependency). The D8 test checks only
that the button is lit; it should check that `previewInspectOpen` was called.

### M2. An unsent note follows the user to another lane (older; Code's item 2)
Same file, `draft` and `pendingPick`

Severity: medium. I wrote a note in lane A, switched to lane B and pressed "→ Console". The note went to lane B
with lane B's address, and was stored in lane B. The wrong agent is told to change something on the wrong
page, and lane A has no record. By reading, A's screenshot path goes with it.

Annotate was global before, so the card at least appeared in a lane that was annotating. Now it appears over a
lane in Interact. The pending Inspect note also stays on screen after a switch, which the write-up does
not mention. Both should be held per lane.

### L1. A new note takes the page that is loaded when it is saved (older)
`buildAnnotation`, same file

Click on `/`, change the path to `/other` with the card open, then Save. The note is stored for `/other`. With D6,
its pin is then shown only on the wrong page. Record the route and address when the note is started.

### L2. Leaving a lane while its Electron window is attaching leaves it attached
`src/renderer/components/session/PreviewElectron.tsx`, `attach`

The panel's detach arrives before main has a connection, so it does nothing, and the attach then completes. The
new `laneRef` check ignores the result without detaching. Simulated with a 150 ms attach: on lane B, main was
still attached to lane A's app. While that lasts, main sends lane B's Inspect and redlines to A's app. It
clears on the next lane switch. The race is on main too, but there the panel at least recorded the window.
Detach when the result arrives for a lane that is no longer shown.

### L3. A source chosen by hand during a visit is lost when the Preview changes slot
`byHand` lives in the panel, which is mounted again on a move. The lane had Electron chosen during a visit;
after the move it showed the visit's web page. The stored source is still Electron.

### L4. Cmd+E does nothing (older; Code's item 1)
Severity: low. The palette shows the shortcut and its command works. Note for the fix: `isAppChord` also accepts
Ctrl, and Ctrl+E is "end of line" in macOS text fields. Accept it with Cmd only.

### Nits
- A link to the address the lane already has does change the remembered source to Web, for good. It is
  deliberate and tested, but the write-up says a link does not change the source.
- A pin stored as `5173/admin` by an older version still loads the root until it is typed again.

## The cases in the brief

1. **D8.** Width, mode and source did not leak between lanes. Old layouts and unknown values get the defaults. A
   lane with no port shows the web page. A visit leaves the source alone, apart from the nit above. Annotate
   restores correctly. Real attach errors are still shown, and an error stops the automatic attach, so there is
   no loop. Main sends `detached` only for the panel's own detach or a renderer that is going away.
2. **D1.** The listed inputs behave as documented. I ran 9,504 typed strings, including junk, `@`, `//` and other
   schemes, through the branch's and main's rules. None reaches a non-local host that main would not have
   reached. Full addresses were already allowed. `/admin` typed over an external pin drops that pin.
3. **D4.** Escape closes only the menu, returns focus to the chip, and reaches neither a terminal nor window
   listeners. A dialog keeps its own Escape when focus is in it; the palette by reading only. If the page
   itself holds focus, Operator does not see the key.
4. **D6.** Query, hash and trailing slash are ignored, and notes with no route show everywhere. Per-page numbers
   cannot conflict with sent notes: each note is sent alone and is always "1." in its message, so the pin's
   number was never sent.
5. **D2.** In Chromium, 64 placements (four page sizes, four widths, four points) kept the whole card and its
   buttons inside the page area and clickable. That includes a panel 230 px high.
6. **Tests.** The 40 tests drive the real panel. I broke seven rules one at a time and each was caught. The gap is
   M1. The harness is a plain `.ts` file, is not collected as a test, and the app does not import it.
7. **Commits.** `14d4fbe` and `7b45940` each fail the typecheck with one error, the missing `answered` field. With
   `--no-ff` this is not a problem: main's own line only gets the merge. A bisect should use `--first-parent`.

## What was run

- Root typecheck and both electron typechecks: pass.
- 12 test files, 187 tests: pass. These are the nine in the diff and three related Preview files. The full
  suites were not run.
- Extra probes on the real panel in jsdom, and card placement in headless Chromium 148. The Electron app was
  not launched. No file under `electron/` changed.

## Recommendation

Code fixes M1 and M2 on this branch, with a test for each. L1 and L2 are small and touch the same code. A
re-review needs only that diff. Inspect after a reload should be checked once in the Electron app.
