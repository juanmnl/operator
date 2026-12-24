# Needs-you notifications while the app is hidden

Date: 2026-12-24. Branch `operator/notify-when-hidden`, from main @ `3c12a51`. The fix is commit `372889e`; this file is the commit after it. Not merged, not pushed.

## Result

- **The defect as reported did not reproduce.** With the app hidden and no debugger attached, main as it was gives `document.hasFocus()` = false and sends the notification.
- `hasFocus()` is true in a hidden window when Chrome's focus emulation is on (`Emulation.setFocusEmulationEnabled`). I measured this. Playwright turns it on for every page it attaches to, including through `connectOverCDP`, which the repo's `dev/drive-*.mjs` scripts use. This is the likely cause of the reading in report #5141. That report does not say how the value was read, so the cause is not confirmed.
- **Two real defects were found on main.** With the window closed to the tray, no notification was sent and the Dock badge did not count, because the pass ran in the renderer and there was none. After a renderer reload while hidden, the badge went from 2 to 0 with both lanes still waiting.
- **Fixed:** main now runs the pass and decides from the window's real state. All seven measured states behave as required.

## States measured

Electron 43 on this Mac. "Before" is main @ `3c12a51`, "after" is this branch. One run per state and build. In each state one lane asked a question, and one Operator-role lane ended its turn with a question.

| State | isFocused | isVisible | isMinimized | hasFocus | visibilityState | Sent before | Sent after |
|---|---|---|---|---|---|---|---|
| (a) focused | true | true | false | true | visible | none | none |
| (b) visible, another app in front | false | true | false | false | visible | both | both |
| (b) fully covered by another app | false | true | false | false | visible | both | both |
| (c) app hidden | false | false | false | false | visible | both | both |
| (d) window closed to the tray | no window | no window | no window | no page | no page | **none** | both |
| (e) minimized | false | false | true | false | visible | both | both |
| (f) another app full screen | false | true | false | false | visible | both | both |

The window and page readings were the same in both builds, and the same at the start and end of each state.

- **Badge:** it counted 1 then 2 in every state where both notices were sent, and stayed at 0 in the others.
- **Return to the front:** no notice was repeated and the badge was 0, in all 14 cases.
- **Focus emulation, app hidden:** `hasFocus()` true, `isFocused()` false, in both builds.
- **Reload while hidden:** no notice was repeated in either build. The badge was 0 before the fix and 2 after it.
- `visibilityState` is "visible" in every state, so it cannot be used to tell whether the window is hidden.
- `isVisible()` is true for a covered window, so it cannot be used alone. `isFocused()` is the reading that separates (a) from the rest.

## Throttling

The renderer's one-second timer was not throttled: the gaps were 998 to 1002 ms in every state that has a window. The window is created with `backgroundThrottling: false` (`electron/src/main/index.ts`). Main's one-second timer had gaps of 999 to 1038 ms in all seven states.

The first notice came 0.9 to 1.5 s after the question before the fix, and 1.1 to 1.8 s after it. The Operator lane's came 4.9 to 6.5 s and 5.1 to 5.8 s after.

Throttling was therefore not a reason to move the pass. It moved because a closed window has no renderer, a reload empties the renderer's record, and main holds the window's real state.

## What changed

- `electron/src/main/needs-you-watch.ts` (new) runs the pass every second in main, and at once when the window gains focus. It uses the existing rules in `src/renderer/lib/needs-you.ts` (`notifyStep`, `badgeOf`, `needsYouLanes`), whose code is unchanged, so the once-per-decision rule from 0.31.1 is the same code.
- `userIsLooking(window)` in `needs-you-notify.ts` is the one answer to "is the user looking": the window exists, is focused, is visible and is not minimized. The pass, the notifier and the badge all use it.
- The renderer no longer decides. It sends main three things main does not have, when they change: whether notifications are on, custom lane names, and lanes with unsent messages (`needsYouContext`). Main decides nothing until the first one arrives, and keeps the last one while there is no renderer.
- The jump to the next waiting lane (Cmd-J) reads its record of finished turns from main (`needsYouTurnFloors`), so there is one record.
- `needsYouNotify` and `needsYouBadge` are removed from the IPC surface.
- No pty write path was added.

**Behaviour the user will notice:** the Dock badge no longer resets when the window is closed. It keeps counting, and clears when the window is focused.

A click on a notification sent with no window open uses the existing path: main creates the window and holds the lane until the renderer is ready. That is covered by existing tests and was not clicked live.

## Risks and tests

| Risk | Covered by |
|---|---|
| Sent while the user is looking | `needs-you-watch.test.ts`: nothing while looking, and nothing later for the same question. Measured |
| Not sent when hidden or behind | Tests for behind, hidden, minimized and closed. Measured |
| Same question twice after a focus change or reload | Tests for both. Measured for a return to the front and for a reload while hidden |
| Once per decision | Existing `needs-you.test.ts`, plus a test that only decisions are announced |
| Badge out of step | Tests in both files. Measured |
| A failed notification stops the pass | Test: the failure is logged and the other lanes are still announced |
| The renderer decides again | `stranded-needs-you.test.ts` fails if `document.hasFocus()` or the old calls return to the view |

I broke the code in six ways, one at a time, and tests failed each time: looking always false; looking always true; visibility ignored; the record emptied by a new context; a notice never marked as shown; context ignored after the first.

## Checks

| Check | Branch | Trial merge onto main @ `75ad044` |
|---|---|---|
| Root typecheck | exit 0 | exit 0 |
| Electron typecheck | exit 0 | exit 0 |
| `build:main` | exit 0 | exit 0 |
| Electron tests: needs-you-watch, needs-you-notify, tray, tray-menu, write-gate | 107 passed | 133 passed |
| Root tests: needs-you, stranded-needs-you, startup-screen, approval-display, lane-alerts-wiring | 97 passed | 160 passed, with the toast and lane-name tests added |

The trial merge had no conflicts and was discarded. The full suites were not run, as the brief asks.

## How it was measured

Each build ran with its own scratch `HOME` and `OPERATOR_DIR`. The lanes ran a stand-in for `claude` that starts no agent. A second small Electron app was "another app". The probe replaced Electron's `Notification` with a recorder. No debugger was attached except for the one focus-emulation reading. Runs waited for 90 seconds without input and stopped on any input.

## Not observed

- **Real macOS banners.** The probe recorded that the app asked for a notification. Whether macOS shows it depends on permission and Focus settings.
- **The Cmd-H key itself.** The app was hidden with `app.hide()`.
- **An ordinary second Space.** For (f), only another app in full screen was measured.
- **Screen locked or display asleep.**
- **Focus inside the Preview panel.** A code comment says the window still counts as focused. I did not measure it. If it is wrong, a notification could be sent while the user is typing in the Preview.
- **A system file dialog on top of the window.** It takes focus from the window, as before, so a notification can be sent.
- **The packaged app.** Everything ran from a build in the worktree, and the user has not checked it.

## For anyone testing focus

Do not read `document.hasFocus()` through Playwright: it is always true there. Read `BrowserWindow.isFocused()` in main.
