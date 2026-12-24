# Review: notifications and the menu bar menu

Branch `operator/notify-and-tray` @ `b4ec028`, merged in a scratch worktree with main @ `a82b314`: no
conflicts. No app was launched. "Read" below means I judged it from the source, not from a running app.

## Verdict: MERGE

No finding attributes a toast to the wrong project, opens the wrong lane or adds a write to a lane. N1 is the
one to fix before a release.

## Findings, by severity

### N1. With more than ten lanes, the open menu can still be replaced, and a click on it can then do nothing

`electron/src/main/tray.ts`, `apply`, the `menu-will-show` and `menu-will-close` handlers

Past ten lanes, lanes between turns fold into a submenu. Electron 43.4.1 uses one delegate for the menu and
its submenus. For a tray menu it also emits `menu-will-close` when a direct submenu closes, while the main
menu is still open (`electron_menu_controller.mm`, `menuDidClose`). The code takes that as "the menu is
closed" and applies the held update.

I sent the real `createTray` these events in that order: the menu was replaced while the main menu was open.

**Scenario:** 12 lanes, the pointer goes over "5 your turn ▸" and leaves it, and a lane changes state. The old
rows stay on screen, but from the source their click target is gone, so choosing one does nothing. I did not
check that last step live. On main every update replaced the open menu, so this is still an improvement.

**Fix with care:** counting shows and closes would get stuck, because Electron emits no second close for the
main menu after a submenu has closed. Options are to list the folded lanes without a submenu, or to delay the
update for some seconds after a close.

### N2. Two projects with the same name and the same parent folder name look identical in the menu

`electron/src/main/tray-menu.ts`, `PROJECT_MAX`

They are told apart by their whole path, but the label is cut at 32 characters from the end. Both headers
read `mantel (/Users/someone/Develope…`. Reproduced. Toasts can lose the difference in the same way, through
the ellipsis. Fix: cut in the middle, or show the first folder that differs.

### N3. A toast about a lane without a known project names nothing

`src/renderer/lib/toast-source.ts`, `resolveToastSource`

If the lane is in a plain folder, the source line is left out. "Restart failed" then does not say which lane.
The notification and the menu use the folder name for the same lane. Fix: use the folder name here too.

### N4. A custom lane name is not used in toasts for lanes with a role

`src/renderer/lib/toast-source.ts`, the `role` line

The write-up (decision 4) says a custom name wins in toasts and notifications. Notifications do that. Toasts
show the role, so one lane can be "mantel · Code" in a toast and "mantel · My name" in a notification.

### N5. An old toast can offer "Go to this lane" and do nothing

`src/renderer/views/DashboardView.tsx:705`, `pushToast`

The lane is fixed by terminal id when the toast is pushed. A restart gives the lane a new id, and the click
then finds no tab. The write-up says the lane is found by project and role after a restart, but that happens
only when the toast is pushed. It matters for the two lane toasts that stay until dismissed ("Show" and "Let
it continue"). No other lane is opened. Fix: keep the tab's key, as the notification does.

### N6. A role without a name in `projects.json` stops the menu update

`electron/src/main/tray-menu.ts`, `clip`

`trayModel` throws, and `refreshTray` runs on every session update without a guard. The app always writes a
name, so this needs a damaged or hand-edited file. Fix: fall back to the role id.

### N7. Small points

- A close followed at once by another update applies the newer menu and then the held, older one. The next
  update corrects it.
- The count chip (`×3`) after a toast's text can wrap onto the last line alone.

## Answers to your questions

**(1) Menu**

- **Do the events exist for a tray menu?** Yes, from Electron's source, although its documentation mentions
  only `menu.popup()`.
- **Can an update be held forever?** I found no path to it. The main menu's close is always emitted unless a
  submenu's close was already emitted, and either one ends the hold. There is no time limit in the code.
- **Leaks:** each rebuild adds two listeners to a new menu and drops the old one. A menu is built only when
  rows change.
- **A row for a lane that ended:** the window is shown, no lane is opened. A closed project's lanes are grouped
  by folder.
- **Focus:** the window is shown only on a click.
- **`projects.json`:** a failed or partial read counts as no projects until the next save. A rename reaches the
  menu on save.

**(2) Names**

- The rail and the menu read the state words from one table.
- A worktree lane is shown by its project and role, also when its project is unknown. The folder name could
  appear only for a tracked terminal that has no lane tab, and I found none in the code.
- A lane with no role is "Session" in the menu.

**(3) Toasts**

- **All 70 calls state what they are about**, and the type requires it on the merged code too.
- App-level toasts get no project.
- **Clicks near a button:** no toast with Undo opens a lane. "Show" opens the same lane as the card. A click
  beside "Let it continue" opens the sending lane and closes the toast; before, it only closed it.
- **Any click on a lane's toast now opens that lane.** Someone who clicks a card to dismiss it is taken there.
  Design lists this for the user to confirm.
- **Layers, read:** the toasts are above dialogs, as before, and below the footer's plan card and the
  terminal's link card. They sit above the memory banner. Three or more cover the Preview's lower buttons, as
  Design measured.
- **Empty area:** the stack's container and the "+N earlier" row take no pointer events. Only cards and
  "Dismiss all" do.
- **Reduced motion:** the card only fades.

**(4) Notifications.** Same-named projects and worktree lanes are named correctly in the title. Main still
refuses to show a notice while the window has focus.

**(5) No notice while the app is hidden: as on main.** This branch does not change the check
(`document.hasFocus()`, `DashboardView.tsx:6138`) or the timing. If Design's observation holds, a user who
hides the app gets no notifications, which is when they are needed. It deserves its own task for Code: ask
main for the window's focus instead of the page.

**(6) Quit.** The item calls `app.quit()`, which fires `before-quit`, where `QuitGuard` asks. Same as Cmd-Q.

**User decisions.** `tray-anim.ts` is untouched, the icon's state is computed as before, and `setTitle` is
not called in the app.

**Writes to lanes.** The diff adds none.

**Typography.** Toast text and notification bodies keep their last two words together. Menu rows, the source
line and the detail line do not wrap. See N7 for the count chip.

## Checks run

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `build:main` | exit 0 |
| `needs-you-notify`, `tray-menu`, `tray` (electron) | 3 files, 51 passed |
| `toast-render`, `needs-you`, `toast-source`, `lane-names` (root) | 4 files, 92 passed |

The full suites were not run, because nothing failed.

## Recommendation

Merge. Design should fix N1 before the next release, with N2 to N5 in the same change. The menu while open, a
toast click and a real macOS notification still need a check in the running app.
