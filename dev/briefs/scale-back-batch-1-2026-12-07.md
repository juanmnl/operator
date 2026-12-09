# Scale-back, batch 1 (Code lane), 2026-12-07

From the coordinator. The user approved this directly today ("go ahead") after reading Research's
inventory. Background and file/line citations:
`/Users/juanmnlcornejo/Developer/operator/dev/results/scale-back-inventory-2026-12-07.md`
(untracked in the main checkout; read it by absolute path, do not commit it).

Do the five changes below as **five separate commits** on your branch, in this order. Each must
leave typecheck and the test suites green on its own. Do not run the Electron app unless you need
to; if you do, isolate `OPERATOR_DIR` and use your reserved port. Do not merge or push.

## 1. Rail add-agent control (fixes a reported layout shift)

`src/renderer/components/sidebar/ProjectRail.tsx:601` renders the "+ Start an agent" row only in
the open project's group, so opening another project moves every group below by one row.
Move the control into the title row of **every** project, at the right end, at both rail widths
(264 px and 70 px), whether the project is open or not. Remove the conditional row. It opens the
same menu as today. Row tops must be identical before and after selecting a lane in another
project; add a test or driver assertion for that. Update dev drivers that read `data-rail-add-lane`.

## 2. Design view behind a setting, off by default

Inventory section 1. One setting (Settings, wherever view toggles belong). When off: no Design tab
in the toolbar or drawer, no palette entry (`DashboardView.tsx` ~6533), and a stored
`mainView: 'design'` coerces to Console (`coerceLayouts` already handles retired values).
Stored `Project.design` data is kept untouched.

## 3. Remove the drawer Plan tab

Inventory section 3. Remove `PlanPanel.tsx`, `lib/plan-dispatches.ts` and its test, and the Plan
parts of `CanvasPanel.tsx`. Default drawer tab becomes `preview`; coerce stored `plan` values.
Keep the transcript parsing of `session.todos` (the rail hover card reads it).
Reword the coordinator charter text that says the task list shows in "Operator's Plan tab"
(`src/renderer/lib/roster.ts` ~94 and ~298): the coordinator should keep its steps in Claude Code's
task list, which the user sees in the lane's terminal. Add the old text to
`SUPERSEDED_COORDINATOR_CHARTERS` so stored copies migrate. The `operator.plan.userTodos.*`
localStorage keys can be left in place (say so in the report).

## 4. Remove the drawer Diff tab and fix Review's diff base

Inventory section 4. Remove `CanvasDiffPanel.tsx` (and its 3 s poll). In the footer Review panel
(`DiffPanel.tsx:49`) pass the lane's `worktreeBase` to `worktreeDiff` so committed work is shown
against the base branch, not `HEAD` (`worktree.ts:357` already supports a base). Add a test for a
worktree whose changes are all committed: Review must list them. `DiffBody.tsx` stays (the Board's
diff card still uses it until batch 2).

## 5. Remove Moodboard, the footer Activity timeline and the Agents fleet tab

Inventory sections 5, 6, 7.
- Moodboard: remove `MoodboardPanel.tsx`, `electron/src/main/moodboard.ts`, its IPC methods and
  the Project Home tab. **Leave the image files on disk.**
- Footer Activity timeline: remove `SessionActivityView.tsx`, `lib/activity-tree.ts`, its test and
  the footer button. Keep the `activity` field for now (the Gallery Activity page reads it).
- Agents page: remove the fleet tab only; the Team tab (`TeamView`) stays and becomes the page.

## Not in this batch

The Board, `diffStat`, the check command, the Gallery Activity page, Preview extras and the
Tauri-era code. Do not touch them beyond what compiling requires.

## Report

Write `dev/results/scale-back-batch-1-2026-12-07.md` on your branch and call
`mcp__operator__report` with: branch and the five commit hashes, typecheck and test results with
their output, lines removed per commit, anything you left in place and why, and what you could
not verify without the GUI.
