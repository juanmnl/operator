# Review: second fixes for the notifications and the menu bar menu

Branch `operator/notify-and-tray-fixes-2` @ `073c682` (code in `78aae5a`), from main @ `feb617d`, which has not
moved. No app was launched.

## Verdict: MERGE

F1 and F2 from #5153 are fixed, and so are the cases reported in F3 and the menu-building point of F4. All
findings below are low and none blocks a release.

**Release:** the notification and menu work is ready, apart from the checks that need the running app (listed at
the end).

## Findings, by severity

### G1. A later repeat that has only a lane removes an earlier button

`src/renderer/components/Toast.tsx`, `canAct` in `coalesceToasts`

If the older toast has a button and the newer identical one has only a lane, the card takes the newer one. The
button is gone, and the card then leaves by itself after 3.5 seconds instead of staying. Reproduced with the
real function. Before this commit the button stayed. I found no pair of calls in the app that produces it: the
undelivered-message toast always has its button. Fix, if wanted: do not let a toast without a button replace
one that has it.

### G2. Labels that can still read the same, or oddly

`electron/src/main/tray-menu.ts`, `clipMiddle` and `projectLabel`; `src/shared/lane-names.ts`, `shortIds`

- Two project names that differ only in spacing ("my  app" and "my app") give the same header.
- Two long folder names, for lanes with no project, can be cut to the same text. The rule that shows such
  names whole covers projects only.
- One id that starts with the project's name and one that does not give "mantel (mantel)" and "mantel (f3a9c2)".
- The cut never splits a surrogate pair, so there are no broken characters. It can split a joined emoji (a
  family becomes one person) or separate an accent from its letter when the accent is stored as its own
  character.

### G3. The folded row can open a lane that is no longer between turns

`electron/src/main/tray.ts`, the `fold` click

The row opens the first of its lanes that is still open. If that lane started working while the menu was open,
the click still opens it. The right project is shown, so the effect is small.

### G4. A held draw that keeps failing logs one line each time the menu closes

`electron/src/main/tray.ts`, `drawHeld`

Its `onError` does not check for repeats. Three closes gave three lines. Only a person opening the menu triggers
it, so it cannot fill the log.

### G5. The 200 ms wait makes the test file slower

`toast-render.test.ts`: the tests took 7.1 s in one run, against 1.4 s in one run of the earlier version. The wait
runs after all 30 tests, although only a clicked or dismissed card needs it.

## Answers to your questions

**(1) Merged toasts**, with the real code:

| Older toast | Newer toast | The card offers |
|---|---|---|
| lane | another lane | the newer lane |
| button | nothing | the button (kept) |
| lane | button | the newer button, and a click on the card opens the newer lane |
| button | lane only | the newer lane; the button is lost (G1) |

**(2) Folded row.** The keys are checked against the newest update at the click.

- With the roster reversed while the menu was open, it opened the first lane in the order on screen.
- With the project closed, it showed the window and opened no lane.
- Before any update there is no folded row, so there is nothing to click.

**(3) Names.** The id hint works as described: first six, then last six, then the whole id. A name of 32
characters or fewer is not cut. Toasts, notifications and the menu share the function that tells projects
apart. Only the menu cuts in the middle: a toast ends with an ellipsis and has the full text in its tooltip.

**(4) A failing menu**

- **Persistent failure:** the build is retried on every update (50 updates, 50 tries). Each failure reaches the
  guard in `index.ts`, which still logs the same message in a row once. If the menu is opened and closed in
  between, the message is logged again.
- **Stale without a log:** I found no such path. Both ways to draw report a failure, and when building works
  again the next update draws once.

**(5) The test change**

- **It does not hide a defect.** The timer that removes a clicked card does outlive an unmount, and that is
  needed. When four newer toasts push a leaving card out of the visible four, the card unmounts, and the timer is
  what removes the toast from the list. I confirmed this with the real component. Clearing it on unmount would
  bring the toast back later.
- **In the app** the stack is part of `DashboardView`, which stays mounted across view changes. A reload
  discards the page together with its timers. A timer that fires after an unmount calls the parent once and
  does nothing else. The automatic 3.5 second timer is cleared on unmount.
- **The 200 ms wait is reliable under load.** Both timers run in the same process and the 180 ms one always
  starts first, so it also fires first when everything is late. It held with the event loop stalled for 600 ms
  before the wait and during it, five times each. Waiting for the card to be gone, only in the tests that click,
  would say the intent better and save the time in G5. That is optional.
- **It explains the run at `a95728b`.** I ran the file 12 times at that commit: three runs exited 1 with all 26
  tests passing and "window is not defined" as an unhandled error. That is the same result as the full run. I
  have not seen that run's log, so this is the likely cause, not a proven one. On this branch 11 of 11 runs
  exited 0 or passed, at load 70 to 82.

**Confirmed again.** No `submenu` key was added, `tray-anim.ts` is not in the diff, `setTitle` is not called, and
no write to a lane was added.

## Checks run

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `build:main` | exit 0 |
| `tray`, `tray-menu`, `needs-you-notify` (electron) | 3 files, 77 passed |
| `lane-names`, `toast-source`, `toast-stack`, `lifecycle-wiring` (root) | 4 files, 76 passed |
| `toast-render` (root) | 30 passed in each of 11 runs |

The full suites were not run.

## Recommendation

Merge. G1 to G5 can wait for the next change in these files, by Design. Before or just after the release, check in
the running app: a click on a lane's toast, also after restarting that lane; a real macOS notification and its
click; and "5 your turn" when a lane ends while the menu is open. The missing notification while the app is
hidden is a separate problem that main already had (#5146).
