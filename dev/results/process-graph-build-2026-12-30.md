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

## Fixes for Review #6528

Date: 2026-12-31. Main `5718101` merged into the branch first (`744d49d`). Not pushed.
The sections above describe the build as first reported; where a point below differs, this
section is the current one. Captures named `fix-…` are from after these fixes; the other 36 are
from before them, and their cards still show the old wording ("you, citing no report").

### Commits

| Commit | Content |
|---|---|
| `cf0668b` | G2 |
| `432d7af` | G8: the panel's tab row, the index, the unused CSS |
| `6914505` | G1, G3 to G7, the rest of G8, the card's wording |
| (this commit) | this section and the captures |

**Not one commit a finding, as asked.** G1, G5, G7 and the card's wording change the same
functions (`buildWorkGraph`, the lane shape it reads, the panel's count), so I could not split
them into commits that each build. The commit message lists what belongs to which finding.
The spec's text is changed on its own branch: `operator/process-graph-spec` @ `df6f792`.

### G1, high: open work stays drawn when a new day starts

`shownWork` in `lib/work-graph.ts`, one function with a test.

- The days shown whole are as before: the last day with records, and the days added with
  `Show <day>`.
- From every day before those, the work that is still open is drawn under its own day's
  separator: a task not finished and a dispatch held for approval.
- The selected node is drawn whatever its day, so the card stays open. I keep the node, not its
  whole day: the rest of that day stays behind `Show <day>`, whose count is the rows not yet
  drawn.
- Needs you counts what is drawn, and every node that needs the user is always drawn.

Review's case (a running task, a blocked task and a held dispatch before midnight, the blocked
task's card open, one task at 00:02): four rows, both day separators, Needs you 2, the card
still open, `Show 30 Dec 1`. It is a real-component test.

**What bounds it.** A task is open while its status is `running`. The app closes a task whose
lane is gone (`abandoned`) at startup, so an open task from weeks ago means its lane is still
open. Nothing limits how many of those a project has, so:

- work that needs the user and the selected node are always drawn;
- of the other open tasks of earlier days, the 8 newest are drawn (`WORK_OLD_OPEN_MAX`);
- the rest are behind one button beside `Show <day>`: `5 older open tasks`. It draws them all.

This is by count, not by age. I chose count because the cost is rows, and because an age limit
would hide a task that is two weeks old and still the only open one. If the user would rather
fold by age, that is a change inside `shownWork`.

An abandoned task is not open and is not kept. It no longer reads "Turn ended": it reads
"Lane closed" (or "Lane closed, not seen"), and its card says "Its lane was closed before the
task was finished."

### G2: the root typecheck

`tsc --noEmit -p .` passes. The panel test types the one Node call it uses; the layout test
no longer uses `Array.at`. I ran all three typechecks before this report.

### G3: the focus is never left on nothing

- A From or Cited by chip gives the focus to the card.
- The tab and the report view can hold the focus (`tabIndex -1`), so a click on their text
  leaves the focus there. On the tab, Escape closes the card or clears the selection, and an
  arrow key moves to the graph's node. In the report view, Escape goes back.
- Every control that removes itself: after a render, when the focus was inside the tab and is
  now on the page, it is put on the card, else on the graph's node, else on the tab. That covers
  `Show <day>`, `N older open tasks`, Latest, Read again, and Read it again in the report view.
  It is not taken when the focus was outside the tab (a test).

### G4: the time of the last look

Also written on `pagehide` and when the window is hidden. The marks on screen do not change
when the window comes back; they change the next time the tab is shown.

### G5: each task reads its own lane

`laneOfTask` in `lib/work-graph.ts`, one function with a test:

1. the open lane with the task's Claude session id;
2. else the open lane with the task's terminal id, only when the task has no session id or that
   lane's session id is not known;
3. else the role's only open lane;
4. else none.

The state of the task and Open lane both use that lane.

**After a restart rewrites terminal ids:** the session id decides, so the task stays with its
lane (a test swaps the two terminal ids). A terminal id is not trusted against a lane whose
session id is known and different, because the same number can be another lane after a restart.
If the task's session is not open any more and several lanes of the role are open, the task
reads Waiting, never Needs you, and the card says "2 Code lanes are open and the task names none
of them, so its state is not known." Open lane then shows a lane of the role and its tooltip
says that it may not be the one.

Not checked against the real store: whether a lane that the user moved with `/clear` or
`/resume` keeps the session id its tasks carry. If it does not, such a task falls to rule 3 or 4.

### G6: rows do not move

- A task is placed by when it was handed out (`createdAt`), so a queued task keeps its row when
  it starts.
- Scrolled up, the first row on screen is held where it is. A report read late, an earlier day
  or an older open task added above it moves the scroll position by its own height. In the list
  view only the earlier-day case is held; the list has no row positions to read without the
  browser, so I left it.

### G7: needs you is the app's rule

`workLanesOf` calls `needsYouKind` for each open lane, with the stranded-message check.
A lane that waits on the user and holds no open task has no node, so it is one line above the
graph ("Operator lane waits at a startup screen"), counted in Needs you, and a click opens it.

**One exception, mine:** the two kinds that mean "a coordinator is between turns" (`decision`
and `coordinator`) are not counted. The tab is read inside the Operator lane, which is between
turns most of that time, so Needs you would read 1 or more nearly always. It is one function,
`laneAsks` in `lib/work-lanes.ts`. Operator or the user may want `decision` counted.

### G8

- **Six tabs at 360 px:** the tab row scrolls sideways with no scrollbar and brings the selected
  tab into it. This is in `CanvasPanel`, so it applies to every lane's panel.
- **Closing the panel:** the Work tab stays drawn. `SidePanelSlot` drops its children when the
  close has finished, so nothing is read while the panel is closed.
- **Failed read:** with earlier reports drawn it says "The reports could not be read again.
  Those read before are shown."
- **`.work-scroll`** removed.
- **Index** `reports_by_project (project_id, id)`, created at every open of the store, so an
  existing store gets it at the next start. A test opens a store made without it and checks that
  the headline query's plan uses it and sorts nothing.

### The card and today's data

- A lane with two open tasks: "Its lane holds 2 open tasks. Which one it is on is not recorded:
  the newest is drawn as the one in progress."
- A report that no task cites: "no task cites it as #415", in place of "no task yet".
- A task with no recorded sender: "sender not recorded", never "you". A dispatch the same.
- A task with no cited report: "no report cited as #N".

### Tests

- Real-component, in `work-panel.test.ts` (48, was 33): the midnight case with the card open; a
  selected ended node across midnight; the fold of old open tasks; the lane that waits with no
  open task; the focus after a chip, after a click on the tab's text, in the report view and
  after each control that removes itself; the time of the last look on `pagehide` and on a hidden
  window, then a remount; two lanes of one role before and after the terminal ids are swapped;
  the late report while scrolled up; the three card notes.
- I took four of the fixes out (the chip's focus, the scroll anchor, the focus put back, the
  `pagehide` write) and five of the new tests failed, then restored the file.
- Unit: `work-graph.test.ts` 40 (was 29), `work-lanes.test.ts` 5 (was 3),
  `work-graph-layout.test.ts` 34, `chat-store.test.ts` 52 (was 51).
- Typechecks: root, electron main, electron renderer. All pass.
- Full renderer suite, once, after the last code change: 207 files, 3554 tests, all pass. The
  Electron suite was not run again; its one touched file (`chat-store.test.ts`) passes.

### Checked in the running app

Isolated instance, own data folder, the reserved port; the test project with three invented
tasks of 31 Dec added. Operator lane open and stopped at Claude Code's folder-trust prompt, which
I did not answer. 360 px, default dark and default light.

Seen:

- A new day: the held dispatch of 30 Dec is drawn under 30 Dec above the three rows of 31 Dec,
  `Show 30 Dec 17`, Needs you 2. `fix-dark-360-new-day.png`.
- "Operator lane waits at a startup screen" above the graph, counted.
- The card of a task with no sender, and of a task whose lane was closed.
- A From chip: the focus was on the card, Escape closed it and the focus went to the node.
- The report view: after a real click on its text the focus was on the view; Escape went back
  and the focus was on the card.
- `Show <day>`: the focus was on a node afterwards.
- Closing the panel: the tab still held its 27 nodes while the panel left, and was gone after.
- `pagehide` wrote the time.
- Design view on: five tabs fit in 324 px. With the row forced to 250 px it scrolled, and the
  selected last tab was brought into it.

Not seen running:

- **Six tabs.** That needs an image a lane printed, and no lane ran. The row was forced narrow
  in the page to see the scrolling.
- Two lanes of one role, a lane with two open tasks, the fold of old open tasks, the late report
  while scrolled up, the window being hidden. Tests only.
- Running, needs you and blocked marks, as before: the lanes were not working agents.
- 426, 603 and 903 px and the four other themes were not looked at again.

### Left as it is

- The merge diamond and the data of commit 8 are unchanged.
- The Review's note that 10 of 114 tasks name a report without `#`: the card now says what it
  matched on; reading "report 412" as a citation is not added, because a bare number in a task
  is often not a report.

## Fixes for Review #6538

Date: 2026-12-31. On top of `7db43bd`. Not pushed.

### Commits

| Commit | Content |
|---|---|
| `d14e1df` | V1 and V6 (the tab row), with the Chromium test |
| `7dfba08` | V2, V3, V4, V5, and the `Show <day>` point of V6 |
| (this commit) | this section |

**Two commits, not one a finding.** V1 and V6 are the same function. V2 and V4 are in the same
effect and callback of the panel, V3 and V5 in the same types of the graph, and their tests share
fixtures, so I did not split them.

### V1, high: opening the side panel scrolls nothing but its tab row

- `CanvasPanel` no longer calls `scrollIntoView`. It sets the tab row's own `scrollLeft`, from
  the tab's and the row's positions, and only when the row is wider than its box.
- The Work tab's own code, searched for the same fault:
  - the list view's `scrollIntoView` (bringing a selected row into view) now sets the
    scroller's own `scrollTop`;
  - two `focus()` calls had no `preventScroll` (the card, and Back in the report view). Both
    have it now. The other five already had it.
- **Chromium test**, `components/session/panel-open.browser.test.ts`, with the harness in
  `scripts/panel-open/harness.tsx`: the real `SidePanelSlot` and `CanvasPanel`, laid out as the
  app lays them out, the open animated. For each placement (beside the lane, over the lane) and
  five cases (first and last of three tabs, last of four, first and last of six at 360 px) it
  reads, on every frame of the slide, `scrollLeft` and `scrollTop` of the window, the document,
  the body and every ancestor of the tab row, and expects 0. 11 cases pass. With the old
  `scrollIntoView` put back, 5 of them fail.
- `buildHarness` in `scripts/terminal-scroll/browser.mjs` takes the harness file as an optional
  argument, so that the new test uses the same browser launch as the terminal's.
- Where no Chromium is found the cases are skipped, and on CI that is a failure, as for the
  terminal's cases.

### V2: selecting work that is drawn adds no day

`select` adds days only when the node is not drawn. With an open task of 20 December, a blocked
one of the 28th, five ended tasks on each of four days and one new task on the 31st: a click on
the old task, and Arrow up from the new one to the blocked one, both leave 3 rows. A chip for a
report that is not drawn still shows the days back to it, as the spec asks.

### V3: a suspended lane's task is not shown on the role's other lane

`laneOfTask` rule 3 (the role's only open lane) now applies only when the task or that lane has
no session id. When both are known and differ, the task is tied to no lane:

- it reads Waiting, and the open lane's own task keeps that lane's state;
- the card says "Its lane is not open. The Code lane that is open holds other work.";
- Open lane is disabled, with "This task's Code lane is not open". It does not open the other
  lane.

`laneNotOpen` tells this case from "several lanes are open and nothing says which".

### V4: no write of the last look while the window is hidden

The time is written at the moment the window is hidden. After that, `pagehide` and leaving the
tab write nothing until the window is shown again. Test: hidden at 20:00, quit at 08:00 the next
day, then a change of lane, all while hidden: the stored time stays 20:00.

### V5: a turn that ended on a question counts

`laneAsks` now counts the kinds the app notifies for (`NOTIFYING_KINDS`), so the tab and the
Dock badge agree by construction; a test compares the two sets. `coordinator` stays out.

The question comes from `turnEndQuestion` with main's turn floors (`needsYouTurnFloors`), the
same inputs the notifier uses. `DashboardView` reads the floors when the tab is offered and a
coordinator lane of the project changes phase. Until the first answer no lane is said to have
ended on a question, so a stale question is not counted. The line above the graph reads
"Operator lane ended its turn on a question".

Not seen running: this needs a working Operator lane that ends a turn on a question.

### V6

- **Keyboard focus in the tab row:** a tab that takes the focus is brought whole into the row,
  with `scrollLeft` only. The Chromium test tabs through all six at 360 px and back.
- **`Show 30 Dec` without a number:** `Show <day>` now names the nearest earlier day that has
  rows left to draw, and one press shows the days back to it. The button always has a count.
- The Review's focus note (the app removing the focus from an element in the tab): no change.

### Checks

- The three typechecks pass (root, electron main, electron renderer).
- Tests touched, all pass: `work-graph.test.ts` 42, `work-lanes.test.ts` 5,
  `work-panel.test.ts` 52, `panel-open.browser.test.ts` 11, and `session-layout`,
  `panel-toggle-wiring`, `work-graph-layout` (104 together). No full suite, as asked.
- **V1 in the running app**, isolated instance, the Operator lane stopped at the folder-trust
  prompt, no working agent. On every frame for 0.9 s after the click that opens the panel I read
  the window's scroll position and `scrollLeft` and `scrollTop` of every element of the page,
  leaving out the ones meant to scroll (the tab row, the Work tab's scroller, the terminal):

  | Window | Placement | Selected tab | Most that anything scrolled |
  |---|---|---|---|
  | 1700 px | beside the lane | Work (first) | 0 |
  | 1700 px | beside the lane | Diff (last) | 0 |
  | 900 px | over the lane | Work (first) | 0 |
  | 900 px | over the lane | Diff (last) | 0 |

  Each was opened twice, 40 to 56 frames a time. Four tabs; six tabs are in the Chromium test
  only. I did not measure the old code in the app, so the figures before the fix are Review's.

## Data wiring

Date: 2026-12-31. Main (`c4e9611`) merged into the branch as `40531d2`; the wiring is `f79a8ad`.
Not pushed. This follows Review #6540 of the process graph data.

### What changed

1. **Headline read** (`chat-store.ts` `listReportHeadlines`): returns the task through its ref
   (`REPORT_TASK`), `branch`, `head` and `verdict`. The cut summary's alias was `head`, which is
   now a column, so it is `lead`. Branch, commit and verdict are present only when recorded, and
   a verdict only when it is `pass` or `changes`.
2. **Type**: `ReportHeadline.verdict`.
3. **Commit check** (`WorkPanel.tsx`): after each read of the reports the panel asks
   `workMergedHeads` for the reports' commits, 1,000 a call (`MERGED_STEP`), and not while the
   window is hidden; a check that falls due then runs when the window is shown. The panel is
   mounted only while the tab is shown. A commit left out of the answer, an answer with `error`
   and a failed call add nothing.
4. **Review G2, wording.** The check is no longer a state: the `merged` state, its word
   ("Merged") and its mark are removed, so a report filed after the last look always reads
   "Report, not seen". On the card, beside the branch:

   | Answer | Report's branch | Card |
   |---|---|---|
   | true | a branch that is not the base | "commit in local main" |
   | true | the base, or none | nothing |
   | false | any | "commit not in local main", title "A squash or rebase merge also reads this way" |
   | missing, error | any | nothing |

   The base name is the one main answers with; one that starts with `origin/` is shown without
   "local".
5. **Review G3**: a task with several reports opens the newest one from the task's own role;
   with none from its own role, the newest of the others.
6. **Card of a report**:
   - "Report for" row with a chip to the task the report names, for every report of a task and
     not only the one the task opens. The "Cited by" row and its wording for a report that no
     task cites are unchanged, and a report with no task has no "Report for" row.
   - "Verdict: pass" or "Verdict: changes" when recorded.
   - The branch row reads "lane folder's branch `<branch>` · `<7 characters of the commit>`";
     with a commit and no branch (detached), "lane folder's commit".

### Tests

- `electron/src/main/work-data.test.ts` (new, 7): the real store and a real repository. Seven
  reports are written (by task id and by ref, with and without branch, commit and verdict),
  read with `listReportHeadlines`, checked with `mergedHeads`, and the graph is built from that.
  It covers points 1, 2, 4 and 5: a merged branch, the main checkout, a squash merge, an open
  branch, a detached commit, a report with nothing recorded, a commit the repository does not
  have, and a folder that is not a repository. With G2's branch condition and G3's own-role rule
  removed, 2 of the 7 fail.
- `chat-store.test.ts`: the key list, with and without the new fields.
- `work-panel.test.ts` (point 3 and the card): 2,300 commits go out as 1,000, 1,000 and 300;
  an answer with `error` and a call that throws say nothing; nothing is asked while the window
  is hidden; the card's words for each row of the table; "Report for"; the verdict.
- `work-graph.test.ts`: the table above, and the report a task opens.

### Checks

- The three typechecks pass.
- Touched tests pass: renderer `work-graph` and `work-panel` (97); Electron `work-data`,
  `chat-store`, `merged-heads` (65).
- Full renderer suite, once, on the merged tree: 211 files, 3,600 tests, all pass. The Electron
  suite was not run in full.
- **Not seen running.** The data wiring was not opened in a running instance, in any theme. The
  card's new rows are checked in the mounted tests only.

### Open points

- The spec on `operator/process-graph-spec` still describes a "Merged" state and mark. It should
  be changed to the table above. I did not edit it.
- Review G1 (any lane can file under another lane's task ref) is not fixed here. The tab limits
  its effect: a task opens a report of its own role first.
- The card says "local main" from the base name alone. It does not say when the local branch is
  behind the remote (Review G6).
