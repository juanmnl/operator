# Work tab, version 1: build result

Date: 2026-12-30 (finished 2026-12-31). Branch `operator/process-graph-build`, from main `db6df7e`.
Not pushed. Spec: `dev/results/process-graph-spec-2026-12-30.md` on `operator/process-graph-spec`.

## Result

The Operator lane's side panel has a **Work** tab: a graph of the project's tasks, reports and
dispatches that did not arrive, one column a lane and one node a row, with a list of the same
records, an All and a Needs you filter, a card for the selected node, a reading view for one
report, and keyboard control. It uses only data that exists today. The fields that Code will
record later (a report's task, branch, head and merged check) are accepted as optional and drawn
when present.

## Commits

| Commit | Plan step | Content |
|---|---|---|
| `6a12119` | 1 | `lib/work-graph.ts`: nodes, links, chain, the needs-you rule, the live rule |
| `242fc82` | 2 | main: report headlines of one project, one report of that project |
| `a6363ae` | 3 | `lib/work-graph-layout.ts`: columns, rows, titles, every line as corners |
| `cc2a207` | 4 to 7 | the tab, the panel, the card, the list, the reading view, the keyboard, four theme tokens |
| (this commit) | | focus frame by input kind, lane header spacing, this result, captures |

Steps 4 to 7 are one commit. The panel's parts import each other, so a split would have left
commits that do not build.

## The four recommendations, and where each is changed

| Decision | Built as | One place to change it |
|---|---|---|
| Name | "Work" | `WORK_TAB_LABEL` in `lib/work-graph.ts` |
| First tab; default only with no stored layout | yes | `panelTabsFor` (order) and `defaultPanelTab` in `lib/session-layout.ts` |
| Offered only in the Operator lane | yes | `workTabOffered` in `lib/session-layout.ts` |
| Titles only for live rows at 360 and 426 px | yes | `titlesBeside` and `rowTitled` in `lib/work-graph-layout.ts`, `isLive` in `lib/work-graph.ts` |
| Needs you counts blocked and held | yes | `needsYou` in `lib/work-graph.ts` |
| Open report inside the tab, with Back | yes | `WorkReportView.tsx`; the panel shows it over the graph, which stays mounted |

Each function has a test.

## When the reports are read

Tasks and dispatch records come from the renderer's state and need no read. Report headlines are
read from main (`workReportHeadlines(projectId, limit)`):

1. when the tab is shown for a project;
2. when the app's existing report poll has seen a newer report of that project (`reportsRev`, the
   highest report number of the project in that poll's result);
3. when an earlier day is asked for and the 600 headlines fetched do not reach it (600 more);
4. on "Read again" after a failed read.

The panel has no timer. It is mounted only while the panel is open on the Work tab. A read that
falls due while the window is hidden runs when the window is shown. In the running instance a
report inserted into the store appeared in the graph 3.5 s later with no interaction (the app's
poll runs every 4 s).

The query filters by project id, returns nothing without one, cuts the summary in SQL
(`substr(summary, 1, 600)`) and does not read the artifacts column. `workReport(projectId, id)`
returns one report with its text, and null for a report of another project.

## What differs from the spec

- **Four mark tokens, not two.** `--work-chain`, `--work-warn`, `--work-error`, `--work-run`.
  Measured on both grounds, the plain error colour is 2.33:1 in 1984-light and the running colour
  2.23:1 in mr-pink-light, besides the accent and warning shortfalls the spec named. Each token is
  the plain colour where that clears 3:1 and a mix toward `--fg` where it does not. A test covers
  the four tokens, `--fg-muted` and `--fg` on `--bg-terminal` and `--bg-surface` in all six themes.
- **A live row is open work**, not the four states the spec listed: a task handed to a lane and
  not finished, or a held dispatch. A lane goes from running to waiting between turns many times;
  with the spec's rule each change would have added or removed a title and moved every row below.
- **A row that has had its title under it stays that tall while the tab is shown**, so a task
  that ends moves no row. Rows above never move in any case.
- **"Not seen" is measured from the last look at the tab**, per project. The store's read mark
  (`acked_at`) has had no writer since 2026-08-29, and tasks have no seen state.
- **The card names the lane and how many lanes of that role are open** ("2 open"). It does not
  name which of them received the task.
- Six lanes at 360 px are 51 px a column (the spec said 52). At 32 px a column, nine lanes fit
  360 px; ten or more scroll sideways with the time gutter fixed. Not seen running.
- The button after a failed read is "Read again", so that no control in the tab is called Retry.
- No smooth scrolling anywhere; the only motion is the running mark's pulse, off under reduced
  motion.
- The merge diamond is not drawn (the spec reserved it). Merged is a state of the report node.

## For commit 8 (Code)

- `reports.task_id` already exists and the headline query returns it. The day a lane passes its
  task id to `report`, the task-to-report line, the whole chain and the card's report chip appear
  with no change to the Work tab. A test covers this.
- `ReportHeadline` has optional `branch`, `head`, `merged`. When the columns exist, add them to
  the SELECT in `ArtifactStore.listReportHeadlines`; the graph, the merged mark and the card's
  Branch line are built and tested.
- `WorkTask.reportId` is accepted as the other way to say the same link.
- Blocked is drawn from `ProjectTask.blockedAt`, which exists today.

## Checked in the running app

Isolated dev instance (own data folder, port 1433), a project with six lanes in its roster, 12
tasks, 2 dispatch records and 10 reports, all invented. Default dark and default light theme, at
360, 426, 603 and 903 px. Captures, cropped to the panel, are in
`dev/results/process-graph-build-2026-12-30/`.

Seen working:

- The tab is first and selected in the Operator lane with no stored layout; the Code lane has no
  Work tab.
- Graph, idle and with a node selected, at all four widths in both themes. Titles under live rows
  at 360 and 426 px, beside every row at 603 and 903 px. No lane name cut, nothing outside the
  panel (measured from the page).
- The card with a two-line title and six From chips at 360 px: 180 px high, inside the panel.
- The card of a held dispatch; the Needs you filter; the List; an earlier day; the reading view.
- Marks seen: turn ended, ended and not seen, report, report not seen, held, not delivered.
- Real keys: arrows move along the column and the chain, Enter opens the card and focuses it,
  Escape closes it and returns to the node, Escape again clears the selection. The lane in the
  main view was at a prompt that Escape cancels, and it was still there afterwards.
- Open lane from a Code node showed the Code lane. Open report showed the report's text and its
  artifact; Back returned to the same card.

Not seen running, covered by tests only:

- **Running, needs you and blocked.** The lanes of the test instance were not working agents (see
  below), so the app closed the two tasks I had marked open.
- The failed read and "Read again", the loading line, a project with one lane, no work, 300
  nodes, more lanes than fit, several lanes of one role, the later data.
- The four other themes: their tokens are measured by the contrast test, not looked at.

**Not done as asked: real dispatches and reports between working lanes.** That needs three
agents doing work in a scratch project, which spends the user's usage and runs agents on this
machine on a request the user did not make. The records were written into the isolated
instance's own stores and read through the app's real paths. The three lanes I launched were
Claude Code itself, which stopped at its folder-trust prompt; I answered none of them, the app
typed nothing into them, and no model call was made. The instance is stopped.

## Tests

- `lib/work-graph.test.ts` 29, `lib/work-graph-layout.test.ts` 34, `lib/work-lanes.test.ts` 3,
  `lib/session-layout.test.ts` 65 (5 new), `themes/index.test.ts` 97 (72 new),
  `components/session/work/work-panel.test.ts` 33, `electron/src/main/chat-store.test.ts` 51 (2
  new). All pass.
- `work-panel.test.ts` mounts one host that decides the tab as `DashboardView` does and changes
  the lane without mounting again. It covers every risky case of the brief. The 300-node case is
  limited by CPU time of the process (4 s), not wall time; the whole test took 2.8 s of wall
  time on a loaded machine.
- One defect found by these tests and fixed: after going from one project's Operator lane to
  another's and back, the selection and the card were still there.
- Both typechecks pass.
- Full suites, once each. Electron: 94 files, 1821 tests, all pass. Renderer: 207 files, 3520 of
  3526 passed, 6 failed, none by a time limit:
  - 5 in `lib/panel-toggle-wiring.test.ts`, a source-text test that pins the exact text of the
    `shownLayout(…)` and `panelOpenPatch(…)` calls in `DashboardView`. Both calls now pass the
    Work tab flag. The patterns are updated; the file passes.
  - 1 in `components/session/artifacts-panel.test.ts`, which is on main and is not part of this
    work: it compared a time of 30 Dec 2026 with a fixed "now", while the panel compares with
    the real clock, so it fails on every day after 30 Dec 2026. The suite ran after midnight.
    Fixed in a commit of its own (`08ddca5`): the expectation uses the real clock as the panel
    does. **Main's renderer suite is red from 31 Dec until that commit is merged.**
  - After the two fixes I ran those two files and the six Work files together: 289 tests pass.
    I did not run the full renderer suite a second time.

## Recommended next

- Code: commit 8 with the data (task id passed to `report`, branch, head, merged check).
- The user: the five questions of the spec. Each answer is a change in one function.
- A check in a real session with working lanes, for the running, needs you and blocked marks.
