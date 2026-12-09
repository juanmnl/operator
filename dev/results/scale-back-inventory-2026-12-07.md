# Scale-back inventory, 2026-12-07

Research lane. Code read at `main` @ `eee85f1`. No code changed, app not run.
Includes the coordinator's addendum (questions 5 to 7 and one verdict per surface).

**How to read the claims**

- **Verified** means I read the code at the cited line. Unmarked claims are verified.
- **Inferred** is marked as such.
- **Verdicts** and **day estimates** are my judgement. Days are one Code lane, including tests.
- There is no usage telemetry. The "stored data" counts are what is on this machine today
  (`~/.operator`, read only). They show what a feature holds, not how often a screen is opened.
- `DV` = `src/renderer/views/DashboardView.tsx`. Line counts are whole files.

## Recommendation

1. **Park** Design behind one setting, off by default.
2. **Remove** Moodboard, the footer Activity timeline, the Agents "fleet" page, the Plan tab and
   the Tauri-era dead code.
3. **Remove the Board**, after moving three actions that exist nowhere else into Team's Comms log.
   Keep the task store underneath: dispatch, delivery failure and lane auto-close depend on it.
4. **Merge the Diff tab into Review**, and fix the diff base in the same change.
5. Do **not** build hide settings for anything except Design (and optionally Preview extras).
   For the others, hiding costs about as much as removing and keeps the code, tests and writes.

About 8 to 10 days for all of it. The first two days remove the most with the least risk.

## Verdict table

| Surface | Hide (a) | Remove (b) | Smallest change to make it worth opening | Verdict |
|---|---|---|---|---|
| Design view/tab | 0.5 d | 1 d | None that is small | **Hide** (parked, as you asked) |
| Project Home Board | 1.5 d | 3 d | 1.5 d | **Merge** into Team, then remove |
| Drawer Plan tab | 0.5 d | 0.75 d | 1 d | **Remove** |
| Drawer Diff tab | 0.25 d | 0.25 d | 0.5 d | **Merge** into Review |
| Footer Review panel | n/a | not proposed | 0.5 d | **Fix** |
| Footer Activity timeline | 0.25 d | 0.5 d | None | **Remove** |
| Moodboard | 0.25 d | 0.5 d | 0.5 d | **Remove** |
| Gallery Activity page | 0.25 d | 1.5 d | n/a | **Merge** (move the restore list), low priority |
| Agents fleet page | 0.25 d | 0.5 d | None | **Remove** |
| Preview (base) | 0.5 d | not proposed | n/a | **Keep** |
| Preview extras | 1 d | 3 to 5 d | n/a | **Hide** |
| Tauri-era code | n/a | 1 d | n/a | **Remove** |

---

## 1. Design view and drawer tab

**(1) Files.** `components/session/DesignCanvas.tsx` 387, `lib/design-board.ts` 205,
`design-board.test.ts` 110. About 700 lines. No `electron/src` code, no dev driver. Wiring:
`SessionToolbar.tsx:313`, `DV:6807-6818` and `:7426`, `:7599`, `lib/session-layout.ts`
(`AppSurface`, about 40 lines exist for it), `Project.design` (`shared/types.ts:672`).

**(2) Depends on it.** Nothing else. Frame notes go to the lane through `submitQueue` (`DV:6816`).

**(3) Background work and data.** No watcher or poll of its own. Frames are iframes mounted only
while the view is showing (`loading="lazy"`, `DesignCanvas.tsx:333`). The 5 s `getDevPorts` poll
(`DV:577-584`) also serves Preview, so it stays. Stored: 2 boards with 2 frames in total.

**(5) Job.** See several routes of the running app at once. Duplicate: Preview, a browser.

**(6) Weak because** frames are added by hand per route (`addFrame`), at most 24, each a full copy
of the app, and a note on a frame is only a prompt to the lane, the same as typing it.

**(7)** No small change. Filling frames from the app's routes would be new work per framework.

**Verdict: hide.** Stored `mainView: 'design'` must coerce to Console when the setting is off;
`coerceLayouts` already does this for retired values. Also drop the palette entry (`DV:6533`).

## 2. Project Home Board

**(1) Files.** `TaskBoard.tsx` 1378, `TaskDiffCard.tsx` 91, `lib/task-headline.ts` 168,
`task-staleness.ts` 61, `task-diff.ts` 49 (1,747). Tests 334. Dev: `drive-task-board.mjs`,
`board-preview.tsx/.html`, `drive-send-stays.mjs`, `drive-open-lane.mjs` (about 1,070).
Plus task code inside `DV` (not counted precisely).

**Store that must stay:** `lib/task-lifecycle.ts` 157, `session-task.ts` 38, `Project.tasks`.

**(2) Depends on the task store or on the Board.**

| Consumer | Where | If the Board goes |
|---|---|---|
| Every dispatch creates a task | `DV:2321`, `:2444`, `:2483` | Keep |
| Failed `SendMessage` marks the task `abandoned` and warns you | `DV:2330`, `:2140-2160` | Keep |
| Lane auto-close refuses while a task is `running` | `DV` ~`4822`, `lane-lifecycle.ts:112` | Keep |
| Rail hover card falls back to the running task text | `session-task.ts:30` | Keep |
| Team shows running task and "N queued", "Launch N" sends them | `RosterPanel.tsx:217,474`, `DV:3574` | Keep |
| Gallery and fleet show queued counts | `ProjectGallery.tsx:424`, `AgentsHubView.tsx:54` | Keep or drop |
| **Retry** an undelivered dispatch, **route/dismiss** an unassigned one | Board only (`TaskBoard.tsx` `WaitingCard`) | **Needs a new home** |
| Approve/decline a held dispatch | Board **and** Comms log (`CommsLog.tsx:190-205`) | Already covered |
| View or delete queued tasks | Board only | **Needs a new home** (Team) |
| Preview "send to tasks" | `DV:6844` | Remove the button |
| Agent-facing text "queued on the board", "board's Waiting column" | `DV:2505,2508,2531,2567,2621` | Reword |
| Report line "full text on its task card" | `lib/comms.ts` `announcement` | Reword |
| Project opens on `board` | `DV:303`, `workspace.ts:120,194,301`, `project-landing.ts:50` | Open on Team |

**(3) Work that only feeds it.**

- `diffStat`: on every task completion, `git status`, two `git diff` calls and a read of each
  untracked file (`DV:1766-1772`, `worktree.ts:354-397`). Only the Board displays it. Stored on 541
  of 640 tasks.
- Project check command: runs on task completion (`DV:1667-1673`), result shown only on the Board.
  **No project has one set.**
- `projects.json` is 1.9 MB, of which tasks are 1.2 MB (634 of 640 are done). Pruning closed tasks
  would shrink what is rewritten on every project change. The size of that saving is not measured.

**(5) Job.** One place to see what was asked of which lane, what is stuck and what came back.
Duplicates: the coordinator's chat (it wrote the dispatches), announced report lines in its
terminal, the Comms log on Team, the rail's state per lane.

**(6) Weak because**

- **Results almost never reach their card.** The task id is created after the route is decided and
  returned only to the sender (`DV:2321,2340`). The text delivered to the lane is the bare task
  (`dispatch-bus.ts:305-312`). Stored data, last 30 days: **9 of 487 reports** and **11 of 280
  `task_status` calls** name a task that exists. `DV:3260-3262` already says lanes are never handed
  the id.
- **"Done" means a turn ended.** `completeTerminalTasks` closes every running task of the lane at
  once (`DV:1726-1760`). `finishedTurn` treats `asking` as not busy (`task-lifecycle.ts`), so a lane
  that stops to ask you a question has its task marked done.
- **You have to leave the terminal** to see it, and nothing on the rail or gallery says a dispatch is
  held. `projectActivity` counts only lane phases (`lib/project-status.ts`). Stored data: 4
  dispatches still `pending-approval` from 2026-09-28 and 2026-10-06.
- The backlog is a second to-do list (the Plan tab has a third). No project has a queued task now.

**(7)** 1.5 days: put the task id in the delivered message (1 d, includes the launch and wake
paths), stop closing on `asking` (0.25 d), show a held-dispatch mark on the rail (0.25 to 0.5 d).
It would then be accurate, but it would still mostly repeat the coordinator chat.

**Verdict: merge into Team, then remove.** Move Retry, route and dismiss into the Comms log, list
queued tasks on the lane card, move the log above the fold or open it when something is held, and
add the rail mark for held dispatches. Order matters: build these first, delete the Board second.
Remove `diffStat` and the check command with it.

## 3. Drawer Plan tab

**(1) Files.** `PlanPanel.tsx` 184, `lib/plan-dispatches.ts` 63 and test 80 (327). Parts of
`CanvasPanel.tsx` (user tasks and the send button, about 40 lines).

**(2) Depends on it.**

- The coordinator charter says the task list is shown in "Operator's Plan tab" and not to print it
  in chat (`roster.ts:90-95`). **Removing the tab without changing this hides the coordinator's plan
  from you except in the terminal.** Reword it and add the old text to
  `SUPERSEDED_COORDINATOR_CHARTERS` so stored copies migrate.
- `session.todos` also feeds the rail hover card (`session-task.ts`). Keep the transcript parsing.
- `plan` is the default drawer tab (`session-layout.ts` `DEFAULT_LAYOUT`). Change to `preview`.

**(3) Background work.** None of its own. Reads state already in the window. "Your tasks" live in
`localStorage` under `operator.plan.userTodos.<session id>`.

**(5) Job.** Show the lane's plan, and for the coordinator who is doing what. Duplicates: Claude
Code's task list in the terminal, the coordinator's chat, the Board.

**(6) Weak because** the dispatched list exists only when the coordinator lane is focused and the
drawer is open; rows cannot be clicked, only hovered (`PlanPanel.tsx` `DispatchedRow`); the report
number is usually missing for the task-id reason above; statuses inherit the "turn ended" meaning;
"Your tasks" is separate from the Board backlog and keyed by session id, so it does not follow a
lane into a new session.

**(7)** 1 day: task id fix plus clickable rows. It is only worth it if you want a dispatch list at
all, and then the Comms log is the better single place.

**Verdict: remove.**

## 4. Drawer Diff tab, and the footer Review panel

**(1) Files.** Tab: `CanvasDiffPanel.tsx` 44. Review: `DiffPanel.tsx` 234, `lib/lane-merge.ts` 44.
Shared: `DiffBody.tsx` 269. Tests 166. Dev: `drive-diff-surface.mjs`, `diff-preview.*` (344).

**(2) Depends on them.** **Lane close does not use diff data.** It uses `worktreeStatus` and
`worktreeCommit` (`DV:4065-4067`). The "Ready for review" toast uses `worktreeStatus`
(`DV:5628`). `DiffBody` is also used by the Board's diff card.

**(3) Background work.** The tab polls `worktree_diff` **every 3 s** while mounted
(`CanvasDiffPanel.tsx:20-21`), each time running git and reading every untracked file. It stops
when the drawer closes. Removing it removes that.

**(5) Job.** See what a lane changed without asking it. Duplicates: git in the footer Terminal,
the lane's own summary and report, Review.

**(6) Weak because**

- **Committed work shows as "No changes".** Both the tab (`CanvasDiffPanel.tsx:17`) and Review
  (`DiffPanel.tsx:49`) call `worktreeDiff` without the base branch, so they compare against `HEAD`.
  Lanes commit before releasing a worktree. The base is already supported (`worktree.ts:357`) and
  the lane tab carries `worktreeBase`.
- Lanes that share the main checkout show each other's changes mixed together (inferred from the
  path being the only input).
- The tab is read-only; the actions are in a second surface that shows the same diff.

**(7)** 0.5 day: pass `worktreeBase` in both places.

**Verdict: merge the tab into Review, and fix Review.** This is the one surface here that I would
improve rather than drop: it is the only place in the app to check a lane's work before merging.

## 5. Footer Activity timeline

**(1)** `SessionActivityView.tsx` 245, `lib/activity-tree.ts` 37, test 50. Button at `DV:7508`.

**(2)** Nothing. `activity` is also read by the Gallery Activity page for one line per session.

**(3)** The transcript tailer builds up to 80 entries per session and sends them with every session
update (`transcript.ts:991`). With both readers gone that field can be dropped. Byte share not
measured.

**(5)** Tool calls and durations. Duplicate: the lane's terminal, which is behind it.
**(6)** It covers the terminal, is capped at 80 entries, and durations are estimated from the gap
to the next event. **(7)** None.

**Verdict: remove.**

## 6. Moodboard

**(1)** `MoodboardPanel.tsx` 181, `electron/src/main/moodboard.ts` 56, 4 IPC methods. No tests.
**(2)** Nothing else reads it. **Lanes never see the images**: no consumer outside the panel.
**(3)** No background work. 11 images on disk, newest 2026-08-04. **Leave the files in place.**
**(5)** Keep reference images per project. Duplicate: Finder, or dragging an image into a lane.
**(6)** Not connected to any agent. **(7)** 0.5 day: "send to lane" with the file path.
**Verdict: remove.**

## 7. Other surfaces

**Gallery Activity page** (`ActivityDashboard.tsx` 184, `RecentLists.tsx` 136,
`session-groups.ts` 32). Live list duplicates the rail. **But it is the only screen that restores or
forgets a single saved session** (`RecentLists` has no other importer) and the way to reach lanes
with no project (`DV:3057-3070`, `:5002`). Verdict: merge. Move that list to the projects page
before deleting; until then leave it.

**Agents fleet page** (`AgentsHubView.tsx` 384, two tabs). The fleet tab repeats the rail and
gallery. The Team tab in the same page is core (`TeamView`). Verdict: remove the fleet tab only.

**Preview.** Base: `AppPreviewPanel.tsx` 1528 plus port, history and toolbar helpers (about
1,870). Extras: layout grid, redlines, CSS edit panel, element inspect, screenshots, annotations,
Electron app mirroring (about 4,850 in renderer, shared and main, plus about 3,000 test lines).
You did not name Preview, so I propose keeping the base.

- Background: `sessionPorts` for the active lane every 5 s (`DV:588-607`), a TCP connect, with a
  cached process-table read when a live port is not the lane's own (`terminals.ts:643-665`).
- Electron projects: each lane gets a reserved CDP port and extra prompt text at launch, used only
  by Preview's Electron mirroring (`terminals.ts` `allocCdpPort`).
- Stored: no project has a layout grid saved; 3 files in `preview-shots`.
- Verdict for extras: hide. Removing them means untangling a 1,528-line component, so do it with
  the redesign, not before.

**Tauri-era code.** `GridTerminalPane.tsx` 485 (Electron always returns `grid: false`,
`terminals.ts:408`), `src/operator-bridge.ts` 464, `src/tauri-main.tsx`, `index.html`, `src-tauri/`
(42 files), `@tauri-apps/*` packages. `.github/workflows/build.yml` still runs `cargo test`, and its
later steps need reading before deleting anything. Verdict: remove. Not a screen, but the largest
low-risk reduction.

**Not assessed:** the gallery's worktree Overview (about 800 lines with tests) and the per-folder
preference sections (Instructions, Permissions, Hooks, Plugins, Environment, Skills, Worktrees).
Several look like they duplicate Claude Code's own commands (inferred from names only). Worth a
second pass if you want to go further.

## What remains as the core

Rail, lane terminals, dispatch and report delivery, Needs you, Memory and Tuning, Team and roles,
Review, base Preview.

| Core part | Relies on a surface proposed for removal? |
|---|---|
| Rail | No. Uses the task **store** for one hover-card fallback |
| Lane terminals | No. Drawer layout code needs its tab list updated |
| Dispatch delivery | **Yes**: retry, route and dismiss are Board only; agent messages name "the board" |
| Report delivery | **Yes, in wording**: the line points to a task card; the log is on Team |
| Needs you | No. Lane phases only; it does not count held dispatches |
| Lane auto-close | Task store, not the Board |
| Memory, Tuning | No (no task or panel imports found) |
| Team and roles | No. Becomes the project's landing tab |

**A gap found on the way, independent of this scale-back.** The coordinator receives one line per
report: an 80-character headline and "full text on its task card" or "in the project Comms log"
(`comms.ts` `announcement`, `DV` ~`5562`). Both are screens in the app, and the MCP server has no
tool to read a report (`mcp-serve.ts:133-197`: `report`, `dispatch`, `reply`, `worktree_done`,
`task_status`). A read tool is about 0.5 to 1 day. The coordinator charter also says reports reach
it directly (`roster.ts` `REPORT_INBOX`).

## Suggested order (for the Code lane)

1. Design behind a setting. 0.5 d
2. Remove Moodboard, Activity timeline, fleet tab. 1.5 d
3. Remove the Plan tab, reword the coordinator charter, default drawer tab to Preview. 0.75 d
4. Remove the Diff tab; pass the base branch in Review. 0.75 d
5. Move retry, route, dismiss and queued tasks into Team; add the rail mark; open projects on Team;
   reword agent messages. 1.5 d
6. Delete the Board, `diffStat` and the check command. 1.5 d
7. Remove Tauri-era code. 1 d
8. Later, with the redesign: move the restore list, then delete the Activity page; hide or remove
   Preview extras. 2.5 d or more

Steps 1 to 4 are independent. Step 6 depends on step 5. Check each in the real app: 0.30.0 itself
has not been used there yet (`dev/HANDOFF.md`).
