# Fixes for Review #5153: notifications and the menu bar menu

Date: 2026-12-24. Branch `operator/notify-and-tray-fixes-2`, from main @ `feb617d`. Not merged, not pushed. No dev instance was used: every case is covered by a test.

## What changed, by finding

### F1. A repeated toast opens the newest lane again

`src/renderer/components/Toast.tsx`

`coalesceToasts` took the newest message only when it had `action` or `onClick`. Lane toasts carry `laneKey` since the last change, so the card kept the oldest lane. The condition is now one function, `canAct(m)`: a button, the toast's own click, or a lane to open. The newest message that can act supplies what the card does. A later repeat with nothing to act on still does not take an earlier one's lane away.

Other places that decided behaviour from `onClick` on a toast: there is one, the card itself (`const click = message.onClick ?? onOpenLane`), which the last change already handles. The title, the cursor and the `data-toast-opens` mark all read that one value. `DashboardView` no longer sets `onClick` on a lane toast and does not read it. `toast-stack.test.ts` and `AppPreviewPanel` do not test for it.

### F2. The folded row opens the first lane that is still open

`electron/src/main/tray-menu.ts`, `electron/src/main/tray.ts`

The row now holds the tab keys of all its lanes, in row order, without lanes that have no key. At the click it opens the first key that is in the newest update the tray was given, drawn or not. So a lane that ended while the menu was open is skipped, and a first lane with no tab key no longer hides the others. When none is left, the window is shown.

### F3. Labels

`src/shared/lane-names.ts`, `electron/src/main/tray-menu.ts`

- **Same path, or no path.** The bracket shows the first six characters of the id: "mantel (f3a9c2)". **One deviation from the brief:** Operator's own ids are `<folder name>-<hash>`, so two projects named "mantel" both start with "mantel". When the first six characters match, the last six are used ("mantel (0c18f0)"), and the whole id only when those match too. Always the same result for the same ids.
- **Long names are cut in the middle**, keeping the start and the end: `customer-portal-…gn-2026-web-app` and `…-web-api` now differ. Two different names that differ only inside the part cut out are shown whole, so two different names never give the same header. Folder names for lanes with no project are cut the same way.

### F4. A failed build is retried, and the held draw is guarded

`electron/src/main/tray.ts`

- `apply` records the menu as shown only after it was built and set on the tray. A build or a set that throws leaves the record as it was, and the same rows are tried again on the next update.
- The draw that waited for the menu to close runs from `setImmediate`, outside `refreshTray`'s guard. It is now caught there, reported through `onError` (one console line by default), and stays marked as not drawn. The next update or the next close tries again.
- A throw during an ordinary `refresh` still reaches the caller, which is `refreshTray`'s guard.

Not changed: the other F4 point (a lane whose role left the roster is shown by its role id in the menu and by its summary or model in a toast). It was not in the brief; main does not have the session's summary. Say if it should be done.

## Unchanged

No number beside the icon. `tray-anim.ts` is not in the diff. Toasts stay at the bottom right. No submenu anywhere: the tests that check it still pass. No new write to a lane.

## Tests

| Case | Test |
|---|---|
| Two identical toasts from two lanes: the card opens the newer lane | `toast-render.test.ts`, real `Toasts` |
| The card stays clickable when the older lane has closed | `toast-render.test.ts` |
| A second toast pushed later moves the card to the newer lane | `toast-render.test.ts` |
| A later repeat with nothing to open keeps the earlier lane | `toast-render.test.ts` |
| First folded lanes end while the menu is open: the row opens the next one still open | `tray.test.ts`, real `createTray` |
| Every folded lane ended: the window is shown, no lane opened | `tray.test.ts` |
| First folded lane has no tab key: the first lane with a key is opened | `tray.test.ts` |
| The folded row carries all keys in row order | `tray-menu.test.ts` |
| Same path or no path: six characters of the id; ids that start alike; ids alike at both ends | `lane-names.test.ts`, `tray-menu.test.ts` |
| Two names sharing 31 characters differ; two that differ only in the cut part are shown whole | `tray-menu.test.ts` |
| A build that throws, and a set that throws, are retried with the same rows | `tray.test.ts` |
| A failed build after a held update throws nothing, is reported once and is retried by the next update or the next close | `tray.test.ts` |

One test fix that is not a finding: `toast-render.test.ts` failed about one run in four with "window is not defined". A clicked card removes itself on a 180 ms timer, and when that was the file's last test the timer fired after the document was gone. Each test now waits 200 ms before unmounting. Six runs in a row passed afterwards.

## Checks

| Check | Result |
|---|---|
| Root typecheck | exit 0 |
| Electron typecheck | exit 0 |
| `build:main` | exit 0 |
| Electron: `tray`, `tray-menu`, `needs-you-notify` | 3 files, 77 passed |
| Root: `toast-render` | 30 passed, six runs |
| Root: `lane-names`, `toast-source`, `toast-stack`, `lifecycle-wiring` | 4 files, 76 passed |

The full suites were not run, as agreed.
