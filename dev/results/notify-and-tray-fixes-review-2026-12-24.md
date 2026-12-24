# Review: fixes for the notifications and the menu bar menu

Branch `operator/notify-and-tray-fixes` @ `3251e46` (code in `c04b5d6`), from main @ `3c12a51`, which has not
moved. No app was launched.

## Verdict: MERGE

N1, N3, N4, N6 and N7 from #5146 are fixed. N2 and N5 are fixed for the cases reported, with the leftovers in
F3 and F1. F1 is a small regression from this commit and should be fixed before the release.

## Findings, by severity

### F1. A repeated toast now opens the oldest lane instead of the newest

`src/renderer/components/Toast.tsx`, `coalesceToasts`: `if (m.action || m.onClick) existing.message = m`

Identical toasts are merged into one card, and the newest one is meant to supply the click. Lane toasts used to
carry `onClick`. They now carry `laneKey`, which this line does not check, so the card keeps the oldest lane.

Reproduced with the real component: for the same two toasts, main opens the new lane and the branch opens the
old one. If the older lane has closed, the card is not clickable at all, although the newer lane is open.

**Scenario:** two Code lanes of one project both show "Restart failed" with the same error within a few
seconds. The card reads "Restart failed ×2" and a click opens the first lane. It needs the same project, lane
name, text and detail, and these cards leave after 3.5 seconds. Toasts with a button are not affected.

**Fix:** add `m.laneKey` to that condition, with a test for two keys. No test covers repeats with a lane key.

### F2. If the first folded lane ends while the menu is open, "5 your turn" opens no lane

`electron/src/main/tray-menu.ts`, the `fold` row

The row holds one lane key, fixed when the menu is built. If that lane ends before the click, the window is
shown where it was, although four other lanes are between turns. The same happens when the first lane has no tab
key. With the menu closed, the row is rebuilt and points at the next lane, also when its label is unchanged.
Fix: keep the keys of all folded lanes and open the first that is still there.

### F3. Labels that still read badly or the same

`src/shared/lane-names.ts`, `hintsFor`; `electron/src/main/tray-menu.ts`, `projectLabel`

- Two projects with the same path, or one without a path, get their id in brackets. That is a long random
  string, and it is not cut. They are told apart, but not in a way a person can read.
- Two **different** names that share their first 31 characters are cut to the same header. For example
  `customer-portal-redesign-2026-web-app` and `…-web-api`. This was so before; toasts keep the full name in the
  tooltip.

### F4. Small points

- A lane whose role is no longer in the roster is called by its summary or model in a toast, as in the rail
  and the notification. The menu shows the role id.
- `apply` in `tray.ts` records the menu as shown before it is built. If building it failed, the same rows would
  not be tried again until something changes. After a held update that failure would also be outside the
  `refreshTray` guard. I know of no input that makes it fail.

## Answers to your questions

**(1) Menu**

- **No submenu:** none in 784 combinations of 0 to 15 lanes and seven states, through the real `trayTemplate`.
- **Event order**, with the real `createTray`:

| Case | Menus drawn |
|---|---|
| Two updates while open | 0 until the close, then 1 |
| Closed and reopened before the draw | 0 until the next close, then 1 |
| Two closes before the draw | 1 |
| Five updates and no close event | 0 until a close arrives |

- **The last case has no time limit**, as before. Design saw both events arrive live, so I do not count it as a
  finding. A hidden app does not change this: the menu does not depend on the window.

**(2) Names.** Results for projects named "mantel":

| Paths | Shown in brackets |
|---|---|
| `/a/mantel`, `/a/mantel/mantel` | a, mantel |
| `/a/x/mantel`, `/a/y/mantel/`, `/b/x/mantel` | a/x, a/y, b/x |
| `/Dev/mantel`, `/dev/mantel` | Dev, dev |
| Identical paths, or one with no path | the ids |

A trailing slash makes no difference. The part in brackets is never cut in the menu. A toast is one line with an
ellipsis, with the full text in its tooltip. All three places use the same function.

**(3) Toasts**

- The key is a random id kept across a restart and a resume, so the click finds the lane afterwards.
- A restore refuses a key that is already open, so I found no way for two tabs to share one.
- When the lane has closed, the card has no title or pointer, and a click only dismisses it.
- "Show" finds the lane by key at the click. If it has closed, the button only dismisses the card.
- A custom lane name comes first, as in the notification.

**(4) Damaged `projects.json`**

- An entry that is null, has no id, has a name that is not text, or has a roster that is not a list no longer
  stops the menu. A file that is not a list at all reads as no projects.
- **The guard, read:** a failure keeps the last menu; I confirmed that `refresh` leaves it in place when it
  throws. The same message in a row is logged once, and again after a success. The icon's state is set before
  the guarded part, so the icon and its flashing do not depend on the menu.

**(5) Count chip.** It shares a box that does not wrap with the last word, so it cannot be alone on a line.

**Confirmed again.** `tray-anim.ts` is not in the diff, `setTitle` is not called, and no write to a lane was
added.

## Checks run

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `build:main` | exit 0 |
| `tray`, `tray-menu`, `needs-you-notify` (electron) | 81 passed in 4 files |
| `lane-names`, `toast-source`, `toast-render`, `toast-stack`, `needs-you`, `lifecycle-wiring` (root) | 152 passed in 6 files |

My electron filter also matched one more test file whose name starts with `tray`, so the count is above Design's
65 in 3 files. The full suites were not run.

## Recommendation

Merge. Design should fix F1 before the release, and F2 in the same change. F3 and F4 can wait.
