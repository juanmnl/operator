# Preview tools step 2: fixes for Review #6494

Date: 2026-12-30. Branch `operator/preview-tools-step2-fixes`, from main `e60b426`. Not pushed.
Seven commits, one a finding, in Review's order.

| Finding | Commit | Fix |
|---|---|---|
| P1 | `9173296` | The band's and the menus' open state is held with the lane it was opened in |
| P2 | `03ef55c` | Escape drops the typed width before the focus moves |
| P3 | `8886d33` | The server chip gives way, down to 80 px |
| P4 | `1245a50` | `retry()` detaches in main; leaving the source ends an attach under way at once |
| P5 | `3330142` | Choosing a window ends Retry's reading state |
| P6 | `f333b70` | Custom keeps the focus in its field |
| P7 | `72eca67` | One assertion a case, where there was one a width |

## P1: a width typed in lane A stored for lane B

Cause, as Review found: the band was closed by an effect after the lane change, so for one render
it stood open with lane B's values and its own typed text. A suspended lane's cover takes the
focus in that render.

Three changes in `AppPreviewPanel.tsx` and `PreviewViewBand.tsx`:

- The open state of the View band, of More and of the window picker is stored with the lane it
  was opened in, and counts only while that lane is shown. They are gone in the same render that
  shows another lane. An effect still forgets the state, so that coming back to the lane does
  not open them again.
- The band has the lane as its `key`.
- Every change the band sends (width, grid settings, redline unit) is dropped once the band is
  being removed.

The other fields, as asked:

- **Grid fields and the grid's colour field** apply on blur as the width did, and write to the
  project. They had the same fault and are covered by the third change. Test: a value typed in a
  grid field, then a suspended lane, sends no grid change.
- **Unit, the switches, the presets and Rotate** apply on a press and hold no typed text.
- **More and the window picker** hold no typed text. They were open for that one render as well,
  and are now closed in it.

The test harness has a suspended lane's cover: a sibling of the panel that takes the focus in
the commit that shows the lane. Without the fix both new tests fail (375 became 500, and the
grid change was sent).

## P2: Escape applied the width

The band marks the typed text as dropped before it closes, so the field's blur applies nothing.
On a stored custom width the first Escape still puts the number back and the second closes, as
before. Test: Fit, Custom, 500, Escape gives Fit; the same with nothing typed; and the two
Escapes on a stored 900.

## P3: More outside the panel with a long external address

The four controls that never leave the row (Reload, the chip, the path at 120 px, More) need
388 px with a 190 px chip. `fitBar` now gives the chip the room those leave: 162 px at 360 px,
one pixel more for each pixel of the panel, whole from 388 px. It is never under 80 px
(`CHIP_MIN_W`), which is reached only under the panel's minimum. `fitBar` returns `chipW`, which
the panel sets as the chip's widest, and `addressW`, the width the row needs.

- The label is cut with an ellipsis; the chip's title and the picker still name the host.
- A short label (`:1431`, `localhost:1431`) is not affected at any width, and no threshold of
  the default bar moved.
- With the long chip the controls come back at 408 (Back), 428 (Forward), 456 (Screenshot) and
  480 px (Open in browser and Back to /).

Tests: for every case, including two with the long chip, the address row is never wider than
the bar from 360 to 1300 px; the long chip at 359 to 361 and 387 to 389 px and at each of its
four thresholds with a pixel either side; and the real panel at 360 px with a pinned external
address (chip limit 162 px, More on the row with four items) and at 388 px.

Not measured in a browser: the 162 px comes from the rule's table of widths, which Review's
probe found right within its fonts.

## P4: Retry left main attached to a window the panel did not show

`retry()` now calls main's detach, which ends an attach that is under way (main counts the
detach and the late attach closes its own connection). The source change had a related gap:
leaving the Electron source during an attach waited for the attach to answer and detached then.
It now detaches at once.

Tests, with two windows and a held attach: Retry after 8 s, then the first attach finishes and
nothing is attached, the web source has no app behind it, and the other window can still be
chosen; the web source chosen during an attach detaches at once; a lane change after Retry
leaves nothing attached. The first two fail without the fix.

## P5: "Looking for the app…" after a window was chosen

`attach()` ends the reading state. Test: disconnect, Retry with a reading that takes 300 ms, a
window chosen in the picker during it. The row names the window, also after the reading has
answered and after a lane change and back.

## P6: Right from 1280

The arrow keys put the focus on the new segment. For Custom that took it from the field, which
applied its unchanged 1280 and returned the choice. Custom now takes the focus into its field
with the number selected, by arrow and by click. Test: Right from 1280, a number typed and
applied, Right from Custom to Fit, Left from Fit to Custom.

## P7: the slow test

I kept every width and case and removed the cost: the test made several assertions for each of
about 13 000 fits. It now compares plainly, collects what is wrong, and asserts once a case. The
test beside it ("the pointer modes and View never move"), written the same way and taking
1.7 s, is changed too.

| | Before | Now |
|---|---|---|
| "every control is in exactly one place" | 2.7 to 3.6 s | 0.3 to 0.75 s |
| The file's tests | 5.5 s | 0.9 to 2.4 s |

Both columns were measured while other lanes were running tests.

## The blank scratch page

Noted from Review: it was the test instance's own Vite server answering with Operator's
`index.html`. Nothing to fix on the branch.

## Checks

- Typechecks: root and both Electron configurations pass.
- New tests: 2 for P1, 1 for P2, 3 for P3, 3 for P4, 1 for P5, 1 for P6. The P1, P2, P4, P5 and
  P6 tests mount the real panel once and change the lane without mounting it again. Each was
  run without its fix and failed, except P4's lane-change test, which passed before as well.
- The files I touched pass: `preview-view-band` 25, `preview-electron-row` 24,
  `preview-bar-fit` 11, `lib/preview-toolbar` 24, `preview-late-attach`.
- All 27 Preview test files together, 378 tests: two runs, both with failures in files I did
  not touch (`preview-note-card`, `preview-notes-by-lane`, `preview-visit` in the first run;
  `preview-note-routes` in the second). In each file the first failure is a test over its 5 s
  limit and the rest of the file follows from it. The machine's load average was about 140
  during the runs. Each of the four files passes when run alone (49 and 5 tests). I did not get
  one run with all 27 files green.
- No full suite, as asked. Nothing was run in the Electron app.

## Not done, and what to look at

- No check in the running app. The cases worth trying by hand: a real suspended lane's cover
  with a width typed (P1), and a pinned external address at 360 px (P3).
- The older Preview tests that mount the panel take 3 to 5 s each alone and go over the 5 s
  limit on a loaded machine. That is the same risk as P7 in other files, and it is not changed
  here. Recommended: Code raises the limit for the panel-mounting files or makes the harness's
  waits shorter.
