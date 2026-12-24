# Notifications and the menu bar menu

Date: 2026-12-24. Branch `operator/notify-and-tray`, from main @ `477d735`, three commits, one per part. Not merged, not pushed.

| Part | Commit | What it does |
|---|---|---|
| 1 | `38821a4` | Every toast and notification names its project first, then the lane |
| 2 | `d931269` | Toasts at the bottom right, as a trial |
| 3 | `03cb1d1` | Menu bar menu grouped by project, with what needs you first |

Screenshots are in `dev/results/notify-and-tray-2026-12-24/`. There is no screenshot of a macOS notification: none appeared on screen from the dev build (see "Not verified").

## How each was built before this branch

**In-app toasts.** One component, `src/renderer/components/Toast.tsx` (`Toasts`), rendered once by `DashboardView`. The stack was `position: fixed; top: 52px; right: 16px` at z-index 900, under the toolbar, and grew downward. A toast carried `text`, an optional `detail` line, a `kind` (info, success, error), an optional action button and an optional click. Identical toasts collapse into one card with a count; four cards show at once; a toast without an action leaves after 3.5 s. There were 70 call sites, all in `DashboardView`: 51 `pushToast(` calls, 18 in the dispatch handlers under the name `toast`, and the Preview panel's `onToast`. Some texts named the lane inside the sentence ("Code keeps running"), some named nothing ("Restart failed"), none named the project except "Ready for review — <name>", which showed the worktree folder (`mantel-7f5340`) for a worktree lane.

**macOS notifications.** `electron/src/main/needs-you-notify.ts` (`createNeedsYouNotifier`) shows what it is handed and sets the Dock badge; Electron is injected so tests never create a real notification. The renderer decides which lanes and when: `DashboardView` runs a pass every second through `src/renderer/lib/needs-you.ts` (`needsYouLanes`, `notifyStep`, `noticeFor`) and calls `needsYouNotify` and `needsYouBadge` over IPC. The title was already `<project> · <lane>` and the body the question's first line. Main checks window focus again before showing. A click shows the window and sends the lane's tab key to the renderer (`onNeedsYouOpen`).

**Menu bar menu.** `electron/src/main/tray.ts` (`createTray`, `trayLaneItems`), main process only. The menu was "Show Operator", one row per live lane labelled `<folder name>  ·  <raw phase>` sorted by terminal id, then "Quit Operator". It was rebuilt with `Menu.buildFromTemplate` and set on the tray on every session update from the tailer. A row click only showed the window. The icon's animation is `tray-anim.ts`, fed by `aggregateState`.

## Part 1: project on every toast and notification

- Every toast call now states what it is about: `about: 'app'`, a project, or a lane (`src/renderer/lib/toast-source.ts`). The field is required by the type, so a new toast cannot be added without deciding.
- The card shows `<project> · <role>` on its own line above the text. Names are resolved when the toast is pushed, from the open tabs and the project list.
- A worktree lane is named by its project and role. Its tab carries the project id; when that id matches no project, the project part of the folder name is used, never the folder itself.
- Toasts about the app carry no project: updates, tidy-ups across projects, a dispatch that could not be routed, messages that arrived while the window was closed, unlinked agents, "Forgot <project>" (the project no longer exists), the buffer dump, the restore summaries, and "No lane needs you right now".
- A toast about a lane that is still open goes to that lane, in its project, when clicked. The lane is found by its terminal, or by project and role when it was restarted since.
- The notification title was already in the right order. Its project name now comes from the same resolver, so a worktree lane with no known project is not shown by its folder, and same-named projects are told apart.
- "Ready for review — <folder>" is now "Ready for review" under the source line. No other toast text changed.

## Part 2: toasts at the bottom right

The stack is `position: fixed; right: 16px`, 8 px above the footer (and above the memory banner when it is shown). It is anchored by its bottom edge: the newest card is nearest the corner and the stack grows upward. A card rises 12 px into place and sinks when it leaves. With the system's reduce-motion setting on, it only fades. macOS notifications are unchanged: macOS decides where they appear, and nothing in Operator positions them.

Measured in the dev instance (dark theme, memory banner not shown):

| Check | Window | Result |
|---|---|---|
| Footer usage cells | 1100 x 720 | Not covered. Card bottom at y 670, footer cells at y 686 to 705 |
| Terminal's last lines and input | 1100 x 720, side panel closed | **Covered in part.** One card spans x 743 to 1084 and y 614 to 670; the terminal's last row is y 647 to 663. The card covers the right 34% of the last three rows |
| Terminal's last lines | 720 wide, side panel closed | Not measured live. By the same geometry the card (341 px) would cover about 56% of a 614 px terminal's last three rows |
| Side panel's controls | 1100 x 720, side panel open | One or two cards cover none. The card sits over the bottom of the panel (terminal ends at x 652). A stack of three reaches y 398 and covers the Preview's Retry, Set port and Scan buttons (y 419 to 443) |
| Side panel's controls | 720 x 460, side panel open | One card covers none (card top y 354, buttons end near y 335). A second card would cover those buttons |
| Hover card | any | The terminal's link card is now drawn above the toast layer. The footer's plan card was already above it (z-index 950). Rail cards open at the left. Not checked live |
| Several toasts | 1100 x 720 | Three cards and "Dismiss all" stack upward and stay readable (`toast-stack-of-three.png`) |
| Reduced motion | tests only | The card does not move; it fades |

The bottom right cannot avoid the terminal when the side panel is closed: the terminal fills that corner. The old position covered the right end of the terminal's first rows instead. The right third of the last rows is where Claude Code draws the right edge of its input box and the right side of its status line.

Themes checked: dark and light for the toast (`toast-bottom-right-dark.png`, `toast-bottom-right-light.png`). States checked: one toast, three stacked, side panel open and closed, 1100 x 720 and 720 x 460. Not checked live: the "+N earlier" marker, a card with a count, reduced motion.

## Part 3: menu bar menu

`tray-menu.png` shows 13 lanes in four projects:

```
Needs you
  mantel (Developer) · Review · asking you
  operator-demo · Operator · waiting for approval
  mantel (clients) · Operator · asking you
─────
mantel (Developer)
  Code · running
  2 your turn  ▸
─────
operator-demo
  5 your turn  ▸
─────
enfant-terrible
  Operator · running
  Infra · your turn
─────
Show Operator
Quit Operator
```

- Native menu items only: labels, separators, disabled items as section headers, submenus.
- Lanes that need the person (asking, waiting for approval) are first, with project and role.
- One section per project, headed by its display name. One row per lane: role and the rail's word for the state. The words come from one table shared with the rail (`src/shared/lane-names.ts`).
- A worktree lane is named by its role under its project. Several lanes in the screenshot run in worktree folders with names like `mantel-ff7b40`; no folder name appears.
- A row shows the app on that lane, through the notifier's click path. Checked live: clicking "Code · running" brought the hidden window to the front on that lane.
- Names come from `projects.json`, read once at start and updated on every save.

**Lanes between turns.** Up to ten lanes, every lane has a row. Past ten, each project's lanes that are between turns ("your turn" or "idle") fold into one submenu row labelled with counts, when the project has at least two of them. I chose a submenu over a bare count because a count cannot be clicked: the lanes stay one step away. Working lanes and lanes that need the person are never folded, since those are what the menu is opened to see. One lane between turns stays a row, because a submenu of one takes the same row and costs a second click. The 18-row menu in the screenshot from the brief would take six lane and fold rows.

**Rebuilding.** The menu is built only when its rows differ from the ones on the tray. A change that arrives while the menu is open is held and applied after it closes. The menu rebuild never touches the icon.

**The icon.** Unchanged. A count of lanes that need the person beside the icon was built first (macOS supports a title on this tray type through `tray.setTitle`) and then removed on the user's decision of 2026-12-24. The icon's flashing is as it was: `tray-anim.ts` is not in the diff.

**Quit Operator.** Already guarded in the code on main, so nothing changed. The item calls `app.quit()`, which fires `before-quit`, where `QuitGuard` asks before ending lanes that are mid-turn. That is the same path as Cmd-Q. The note that tray Quit is unguarded describes an earlier state. Two things are true of both paths: lanes that are idle end without a question, and nothing is asked when "ask before quitting" is off. I did not click Quit in the dev instance with busy lanes; the unit test checks that the item calls the injected quit and has no `role`.

## Risks and what covers them

| Risk | Covered by |
|---|---|
| Menu rebuilt on every state change | `tray.test.ts`: 200 updates that change no row build no menu. Fails when the comparison is removed (checked) |
| Flicker or focus loss while the menu is open | `tray.test.ts`: changes during `menu-will-show` build nothing until `menu-will-close`, and then not inside the close event. Fails when the hold is removed (checked). Live behaviour not observed |
| Two projects with the same display name | `lane-names.test.ts`, `tray-menu.test.ts`, `toast-source.test.ts`, `needs-you.test.ts`; seen live as "mantel (Developer)" and "mantel (clients)" |
| A lane with no role | "Session" in the menu, numbered when a project has several; the rail's own name in toasts and notifications |
| A project closed while the menu is open | The change waits for the close. A closed project's lanes fall back to their folder name |
| Long names | Menu: project cut at 32 characters, role at 24, one line, never wrapped. Toast: the source is one line with an ellipsis; the text keeps its last two words together. Notification body: last two words kept together |
| A click on a row for a lane that just ended | The key reaches the renderer, which finds no tab and leaves the window as it is. No other lane is opened |
| State words identical to the rail's | One table, read by the rail and the menu |
| No new pty write path | None added. The diff has no `terminalWrite`, `submit` or write-gate call |

## Decisions for the user to confirm

1. **Source on its own line.** The toast shows `mantel · Review` above the text, not "mantel · Review needs an answer" as one sentence. The 70 texts have different shapes ("Sent to Review", "Could not resume Review"), and a line above works for all of them without rewording. Some texts still repeat the role.
2. **Source line in `--fg`.** On `--fg-muted` it measured 3.5:1 against the tinted card in the light theme.
3. **Same-named projects** are shown as "mantel (Developer)" and "mantel (clients)", by parent folder, in toasts, notifications and the menu. The whole path is used when the parent folders match too.
4. **Lane name.** Toasts and notifications use the rail's name for the lane (a custom name wins over the role). The menu uses the role, because custom names are not available to the main process.
5. **App toasts have no label** at all, not "Operator".
6. **Clicking a lane's toast opens the lane** by default, for every toast about an open lane.
7. **Bottom right covers part of the terminal's last rows** when the side panel is closed. This is the trial's cost; the numbers are above.
8. **"Needs you" in the menu is asking and approval only.** The app's own list also has startup screens, unsent messages and a coordinator's question. Those are known only to the renderer.
9. **A lane is listed once.** One in "Needs you" is not repeated under its project.
10. **Fold rule**: more than ten lanes, at least two between turns in a project.
11. **"Show Operator" moved** from the top of the menu to the bottom, next to Quit.
12. **"No active sessions" is now "No lanes running".**
13. **The terminal's link card is above the toast layer.**

## Checks

| Check | Result |
|---|---|
| Root typecheck (`npx tsc --noEmit -p .`) | exit 0 |
| `cd electron && npm run typecheck` | exit 0 |
| `cd electron && npm run build:main` | exit 0 |
| Electron suite, one run | 80 files, 1375 tests passed |
| Root suite, one run | 167 files, 2826 tests passed |

The machine's load average was about 44 during the runs.

New tests: `src/shared/lane-names.test.ts`, `src/renderer/lib/toast-source.test.ts`, `src/renderer/components/toast-render.test.ts` (the real `Toasts` component, rendered and clicked), `electron/src/main/tray-menu.test.ts`, `electron/src/main/tray.test.ts` (rewritten: the real `createTray` with a stand-in for Electron's Tray and Menu). Tests added to `needs-you.test.ts` and `needs-you-notify.test.ts`.

## How it was checked in the app

A dev instance with `OPERATOR_DIR` and `HOME` in the session's scratch folder, four scratch git projects (two named "mantel"), and 13 lanes, seven of them worktree lanes. The lanes ran a stand-in for `claude` that starts no agent: it copies one of the repo's real transcript fixtures and writes a session descriptor, so each lane reads as asking, waiting for approval, running or between turns. Nothing was written to `~/.operator` or `~/.claude`.

## Not verified

- **macOS notification on screen.** I sent one notice through the app's own call. Main answered that it showed it, and no banner appeared within 3.5 s. I did not find out why; the dev build's notification permission is the likely cause. The title and body are covered by tests only.
- **The menu held while open**, live. Whether Electron emits `menu-will-show` and `menu-will-close` for a tray's context menu on macOS was not observed. If it does not, the menu is replaced at once, as before, but only when a row changes.
- **Toast wiring in `DashboardView`** has no component test: the view is too large to mount. The resolver is tested, the type requires `about` at every call, and two toasts were seen live with the right source (a worktree lane, and three projects).
- **A toast click opening its lane**, live. The tray row click was checked live.
- Reduced motion, the hover card above a toast, and the tray Quit dialog were not exercised live.
- The stack screenshot and the 720 x 460 screenshot were taken before the source line changed from `--fg-muted` to `--fg`.

## What I did on the Mac outside the repo

- Started and stopped the dev instance four times. Its window took focus when it started and when a tray row was clicked.
- Used System Events to open the dev instance's menu bar menu, read its items, click one row, press Escape, resize its window and hide it.
- Took screen captures. Three of them showed parts of other windows on screen; I deleted those and attached none.
- The dev instance may have asked macOS for notification permission under the name "Electron". I did not see a prompt in any capture.

## Seen on the way, not changed

- The lane toolbar still shows the worktree folder (`‹ mantel-ff7b40`) as the lane's crumb. That is the same slug the brief objects to, in a third place. Recommended follow-up for Design or Code.
- `findTranscript` in `electron/src/main/transcript.ts` reads `~/.claude/projects` only, so a lane whose `CLAUDE_CONFIG_DIR` is elsewhere is not followed by that lookup. Worth a look by Code.
- On the first start with an empty data folder, one `projects.json` write failed with ENOENT on the rename of its temporary file. Seen once.
- With the app hidden, the renderer's `document.hasFocus()` was true, so the renderer sent no notice for an asking lane. Not investigated.
