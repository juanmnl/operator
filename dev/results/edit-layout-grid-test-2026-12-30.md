# Test for ⌘K "Edit layout grid"

Date: 2026-12-30. Branch `operator/edit-layout-grid-test`, from main `e60b426`. Not pushed.

The action works in all the cases asked for, and I found no defect. Only a test file was added: `src/renderer/edit-layout-grid.test.ts`. It mounts the whole app on the mock bridge and uses the real palette, `DashboardView` and Preview.

## What it covers

| Case | What the test expects |
|---|---|
| Preview in the side panel | The grid is turned on and stored for the lane, and the View band opens with the grid's settings, "saved to operator". After the band is closed, the action opens it again. Asking again while it is open leaves the band open and the grid on. |
| Preview in the main view | The same. When the Preview then moves to the side panel, the band does not open by itself. |
| Side panel closed, or on Artifacts or Diff | The palette does not offer the action, unless the Preview is in the main view. With the Preview in the main view and Diff in the panel it works, and the panel stays on Diff. |
| No project | It works. The band says "not saved: this lane has no project", and a column preset still applies. |
| Lane change after it | The other lane keeps its grid off and its band closed, also when its Preview is drawn for the first time. Back in the first lane the grid is still on and the band is closed. |

## To decide (Operator or Design)
The palette does not offer the action while the Preview is not on screen. This rule was there before step 2. If the action should open the Preview by itself, that is a small change in two places: `DashboardView` has to show the Preview, and `AppPreviewPanel` has to open the band when it is drawn for the first time after the request. Today a Preview drawn after the request ignores it, on purpose, so that a move or a lane change does not open the band.

## Checks
- Both typechecks pass.
- The new file: 5 tests pass on main `e60b426`. No full suite was run.
- The tests notice a break. With the request for the band removed, the band kept on a lane change, or the band opened on every mount, the matching test failed each time.

Not run: the Electron app. The band and the grid have not been seen on screen through ⌘K.
