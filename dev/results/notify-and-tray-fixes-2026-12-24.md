# Fixes for Review #5146: notifications and the menu bar menu

Date: 2026-12-24. Branch `operator/notify-and-tray-fixes`, from main @ `3c12a51`. Not merged, not pushed.

Screenshot: `dev/results/notify-and-tray-fixes-2026-12-24/tray-menu.png` (11 lanes, dark menu bar).

## What changed, by finding

### N1. No submenu anywhere in the menu

`electron/src/main/tray-menu.ts`, `electron/src/main/tray.ts`

Past ten lanes, a project's lanes between turns are now **one ordinary row**, labelled with the same counts as before ("5 your turn", "1 your turn, 3 idle"). Choosing it shows the app on the first of those lanes, in roster order, where the rail lists the others. Its tooltip reads "Show <project> in Operator". The row carries no submenu, and `trayTemplate` never writes the `submenu` key, so the only `menu-will-close` the tray can receive is the menu's own.

```
Needs you
  mantel (Developer) · Review · asking you
  operator-demo · Operator · waiting for approval
  mantel (clients) · Operator · asking you
─────
mantel (Developer)
  Code · running
  2 your turn
─────
operator-demo
  5 your turn
─────
enfant-terrible
  Operator · running
─────
Show Operator
Quit Operator
```

Why this and not the alternatives:

- **A disabled summary row with a clickable project header.** The header is a disabled item so that macOS draws it as a section title. Enabling it makes it look like a lane row, and the row that says "5 your turn" would be the one thing that cannot be clicked. One enabled row does both jobs.
- **Listing every lane up to a higher number.** That is the 18-row menu the first change replaced. The menu is opened to see what is working and what needs the person, and those lanes are never folded. A lane between turns asks for nothing.
- **Keeping the submenu and delaying the update after a close.** It leaves the ambiguity in place and adds a timer.

Cost: a lane between turns in a large fleet is two clicks away (the row, then the rail) instead of a submenu choice. The fold rule is unchanged: more than ten lanes, and at least two between turns in the project.

### N7 (first part). Updates apply in order

`tray.ts` now keeps one variable for the newest model and a flag saying it is not drawn yet. Whatever draws, draws the newest. A close followed at once by another update draws the newer menu once and nothing after it. A menu opened again before the held update is drawn keeps waiting for the next close.

### N2. Same name and same parent folder name

`src/shared/lane-names.ts`, `projectLabelParts`

Projects that share a name are told apart by the **nearest folder above them that differs**: `…/acme-corporation/apps/mantel` and `…/beta-industries/apps/mantel` read "mantel (acme-corporation)" and "mantel (beta-industries)". With three or more projects that no single folder separates, the shortest run of folders that does is used ("one/src"). Projects with the same path, or none, fall back to their id. The whole path is no longer used.

In the menu only the project's name is cut at 32 characters. The part in brackets is kept whole, because cutting it is how two headers read the same. Toasts use the same labels; the source line also has the full text as its tooltip, since it is still one line with an ellipsis.

### N3. A toast about a lane in a plain folder

`src/renderer/lib/toast-source.ts`. The source line now uses the folder's name ("scratch"), as the notification and the menu do. A toast with no project and no open lane still names nothing.

### N4. The rail's name for the lane

Toasts now call the lane what the rail calls it: a custom name first, then the role. `pushToast` passes the role to `sessionLabel`, the same call the notification uses. A lane with no session yet falls back to its role name, then its role id. This matches decision 4 of the first write-up, which described this behaviour before the code did it.

### N5. The toast keeps the tab's key

A lane's toast now carries the tab's key, not the terminal id. `Toasts` asks on every render whether that lane is open (`laneOpen`) and opens it by key (`onOpenLane`). After a restart of the lane the click still finds it. When the lane has closed, the card has no "Go to this lane" title, no pointer cursor, and a click only dismisses it. The "Show" button of the undelivered-dispatch toast also looks its lane up by key at the click.

### N6. A role without a name

`trayModel` no longer throws on a role with no name, a name that is not text, a roster that is not a list, or an entry with no id: the role is shown by its id and a broken entry is skipped. `refreshTray` in `electron/src/main/index.ts` is wrapped: a failure keeps the menu's last rows and is logged once per distinct message. The icon's state is computed before the menu and does not depend on it.

### N7 (second part). The count chip

The last word of a repeated toast and its count chip sit in one box that does not wrap, and the space before that box is non-breaking. The chip cannot land on the last line alone.

## Unchanged

- No number beside the menu bar icon. The icon and its flashing are untouched: `tray-anim.ts` is not in the diff, and the test that no title is set still passes.
- Toast position: bottom right.
- No new write to a lane. The diff has no pty or submit-queue call.

## Tests

Real components throughout: `createTray` with a stand-in for Electron's Tray and Menu, and the rendered `Toasts` held the way `DashboardView` holds it.

| Case | Test |
|---|---|
| No item has a submenu, with 0, 3 and 12 lanes and with all asking | `tray.test.ts` |
| No menu the real tray sets has a submenu, across 14 updates | `tray.test.ts` |
| Over ten lanes: a change while open is applied only after the close, and the open menu's row still answers | `tray.test.ts` |
| A close followed at once by a newer update never draws the older menu | `tray.test.ts` |
| Reopened before the held update is drawn: waits for the next close | `tray.test.ts` |
| The folded row opens the first lane; with no tab key it shows the app | `tray.test.ts` |
| A project with one lane; eleven lanes in one project (mixed, and all between turns); all lanes needing the user | `tray-menu.test.ts` |
| Same name and same parent folder name; a long name with the hint kept whole | `tray-menu.test.ts`, `lane-names.test.ts`, `toast-source.test.ts` |
| A role with no name, a null roster entry, a project with no id | `tray-menu.test.ts`, `toast-source.test.ts`, `lane-names.test.ts` |
| Plain folder named; custom name wins; key carried, not the terminal id | `toast-source.test.ts` |
| Card opens by key; still opens after a restart; stops offering a closed lane; own click wins | `toast-render.test.ts` |
| Count chip bound to the last word | `toast-render.test.ts` |

The `refreshTray` guard in `index.ts` has no test of its own: the file starts the app and is not loaded by any test. `trayModel` is tested not to throw on the damaged data the guard is there for.

## Checks

| Check | Result |
|---|---|
| Root typecheck | exit 0 |
| Electron typecheck | exit 0 |
| `build:main` | exit 0 |
| Electron: `tray`, `tray-menu`, `needs-you-notify` | 3 files, 65 passed |
| Root: `lane-names`, `toast-source`, `toast-render`, `toast-stack`, `needs-you`, `lifecycle-wiring` | 6 files, 152 passed |

The full suites were not run, as agreed.

## Checked in the app

Isolated dev instance (scratch `OPERATOR_DIR` and `HOME`), four projects, 13 stand-in lanes that start no agent.

- The menu shows the rows above: no submenu arrow, folded rows as plain rows.
- **Held while open, seen live.** With the menu open I stopped one stand-in lane. After seven seconds the menu on screen was identical pixel for pixel and the tray's assigned menu was unchanged. After the close, that lane's row was gone. This also answers the open point from the first write-up: Electron does emit the show and close events for a tray menu.
- Clicking "5 your turn" showed the window on an operator-demo worktree lane (by roster order the first between turns is Code; I read the project and folder, not the role).

Not checked live: the toast changes (N2 to N5, the chip) are covered by tests only. The dev instance was not used to restart a lane under a standing toast.

## Decisions to confirm

1. The folded row is clickable and opens the first lane between turns, with a tooltip, instead of a submenu.
2. Same-named projects are told apart by the nearest folder that differs, never by a path.
3. A closed lane's toast stays on screen but is no longer clickable.

## Notes

- A screen capture taken while the menu had already closed showed part of another window. I deleted it; the screenshot on the branch shows only the menu.
- I stopped two stand-in lane processes and the dev instance, all started by me.
