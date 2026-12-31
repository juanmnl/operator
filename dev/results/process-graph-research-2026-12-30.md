# Process graph in the Operator lane's side panel: what it can be drawn from

2026-12-30. Research on main `016ee9d`. Nothing changed. Store reads were read-only and filtered by project id.

## Result

- A first version can draw today, with no guessing: **task nodes**, **report nodes**, an edge from **a report to each task that cites it**, a column per lane, rows in time order, and a lane-level state.
- It cannot say **which report answers which task**. No report names a task: 0 of 155 reports in this project since 2026-12-07.
- The cause is that **the receiving lane is never given the task id**. The id is returned to the sender only.
- Recording that link, plus a branch and commit on each report, is about 100 lines. It records only from the day it ships, so ship it with or before the graph.
- Layout: one column per lane with time downwards, written in the app. No new dependency. It fits 360 px; the reference picture's wide layered layout does not.

## 1. Records Operator keeps about work between lanes

| Record | Store | Kept | Renderer access |
|---|---|---|---|
| Task (`ProjectTask`, `shared/types.ts:213`): id, text, roleId, status, blockedAt, fromRoleId, terminalId, claudeSessionId, branch, base, timestamps | `projects.json`, per project | No cap. Removed by the user or with the project | Already in state (`loadProjects`) |
| Dispatch record (`DispatchRecord`, `types.ts:708`): from, to, text, outcome, note, replyId | `projects.json` | **Newest 100** per project (`DashboardView.tsx:2109`) | Already in state |
| Bus dispatch request: sender, lane, full text, outcome, task_id | `artifacts.db` `dispatch_requests` (`chat-store.ts:308`) | **Forever in practice.** `pruneDispatches` (`:686`) has no caller, although its comment says one day | `openDispatches` (unanswered rows only) |
| Report: id, at, terminal_id, project_id, role_id, task_id, summary, artifacts, to_role, delivered_at, acked_at | `artifacts.db` `reports` | Forever | `artifactReports(n)`: newest n **across all projects**, with full artifacts (`ipc.ts:281`) |
| task_status calls | `artifacts.db` `task_status` | Forever | `artifactPendingStatus` (unapplied only) |
| Worktree release: path, branch, source repo, outcome | `artifacts.db` `worktree_release` | Forever | `pendingReleases` (open rows of this run) |
| `OPERATOR-REPLY` line | `chat.db` `replies` (by project) | Forever | `projectReplies(projectId)`; no screen calls it |
| Reply sent with the `reply` tool | `dispatch_requests`, `kind='reply'` | As above | None |
| Queued task | task with status `queued` | With the task | In state |
| Held for approval, undelivered, no such lane | dispatch record outcome | With the record | In state |
| Messages waiting on the user's draft | main memory (`lane-holds.ts`) | Until quit | `laneHoldsTake` |
| Lane phase (running, idle, waiting, asking, approval) | memory, from the transcript tailer | Not kept; `logs/phase.log` holds only disagreements | `onSessionUpdate` |
| Suspended, released | `sessions.json` (`idleSuspendedAt`, `releasedAt`) | With the saved lane | `loadSessions` |
| Needs you | derived in the renderer (`lib/needs-you.ts:217`) | Memory only | n/a |
| Branch | launch branch on the tab, task and saved session | With those | In state |
| Merge | **not recorded**; only git | git history | none for this |

### Why reports name no task

- A bus dispatch delivers `[Operator · message from X] <task>` (`agent-delivery.ts:177`, `dispatch-bus.ts:322`). No id. A lane launched with a task gets no id either.
- The lane prompt asks for "the taskId if the work came from a task" (`roster.ts:173`), which the lane cannot know.
- The same applies to `task_status`: the 15 rows in this project were all written by `worktree_done`, none by a lane naming a task.

### What "done" and "running" mean today

- A task is closed **when its lane's turn ends** (`finishedTurn`, `DashboardView.tsx:5821`), not when the work is finished. A question or a pause closes it too. Today's median time to `done` was 14 minutes; 3 of 42 were closed more than a minute before the lane's next report.
- A lane can hold several open tasks. 17 of today's 46 were dispatched while the lane already had one. Which of them it is working on is not recorded.
- `blocked` exists (`blockedAt`) and has never been set here, for the same id reason.
- Needs you is per lane, not per task.

## 2. Links: data or only text

| Link | Today | Evidence | Smallest addition | Set where |
|---|---|---|---|---|
| Dispatcher to task | **Data**: `fromRoleId` | 46 of 46 today | none | |
| Report to the task that follows it | **Text only**: `#1234` in the task | 38 of today's 46 tasks cite one. All 60 citations resolve to an earlier report of this project | Parse at render time (needs nothing). Optional: `ProjectTask.fromReports` | task creation |
| Task to its report | **Missing** | 0 of 41 reports today name a task | Put a short task ref in the delivered header; `report` and `task_status` accept it | `agent-delivery.ts`, `dispatch-bus.ts`, the create path in `DashboardView.tsx`, `mcp-serve.ts` |
| Task to branch | **Misleading**: `worktreeBranch` is the lane's launch branch | 2 distinct values on tasks today; 19 branch names in texts | `branch` and `head` columns on `reports`, read from `OPERATOR_LANE_CWD` when the report is filed. No lane cooperation | `mcp-serve.ts`, `chat-store.ts` |
| Branch to review verdict | **Text only** | 17 of 17 review reports contain a verdict word, in free prose | Optional `verdict: pass \| changes` on `report` | `mcp-serve.ts` |
| Branch to merge | **git only** | 16 merges on main today, each with its merged tip on an `operator/*` branch | Nothing stored: `git merge-base --is-ancestor <head> <base>` | main process |

Guessing the task of a report does not work well enough to draw:

- **By terminal id:** a restart in place rewrites the id on tasks (`rekeyTasks`, `DashboardView.tsx:4563`) and not on reports. 21 of today's 41 reports match no task this way; two lanes have reports under one id and tasks only under another, which fits that cause.
- **By lane, latest task started before the report:** in 34 cases both the report and that task name a branch. 19 share one and 15 do not.

## 3. Volume, 2026-12-30 (local day, counted at about 22:50)

| Count | Today |
|---|---|
| Tasks created | 46 (review 18, code 17, design 8, research 3) |
| Bus dispatch requests | 46 (39 sent by the lane, 7 launched) |
| Reports | 41 (review 17, code 15, design 7, research 2) |
| `OPERATOR-REPLY` lines | 3 |
| Dispatch records in the Comms log | 10 (7 launches, 3 replies) |
| Merges on main | 16 |

A busy day is about 90 nodes and 60 edges. All records of this project since 2026-12-07 are 158 tasks and 155 reports. "Some hundreds of nodes" is three to five busy days, so show one day by default with a way to load earlier.

## 4. What exists on screen, and where a tab goes

- **Comms log** (Team tab, `CommsLog.tsx:40`): flat list of dispatch records and reports, with Approve, Decline, Retry and Route.
- **Team tab** (`RosterPanel.tsx`): lane cards with phase, running task and queued count.
- **Team page** (`TeamView.tsx`): role definitions only.
- None draws relations between pieces of work. The graph should not repeat the Approve and Retry actions; its card links to the lane or the Comms log.

Existing gaps the graph would run into:

- **The Comms log omits most bus dispatches.** The `send` branch (`DashboardView.tsx:2499`) creates a task and logs no record: 39 of today's 46 are absent. Build the graph from tasks, not from records.
- **The report cache is the wrong source.** It is the newest 200 of all projects, with artifacts, fetched every 4 s (`:5847`). This project's 155 reports alone carry about 844 KB. Add a per-project query that returns headlines only; `listProjectReports` (`chat-store.ts:583`) exists but has no IPC and returns artifacts.

Registering a tab:

1. `lib/session-layout.ts`: add `'graph'` to `PanelTab` and `STORED_TABS`; `panelTabsFor(design, image, graph)` (`:127`).
2. `CanvasPanel.tsx`: a label (`:11`), a prop and one render line.
3. `DashboardView.tsx`: `panelTabsFor(..., isCoordinatorRole(activeTab.roleId) && !!activeTab.projectId)` (`:437`), the prop, and a palette command.

Offering it only in the Operator lane needs no other change: a tab that is not offered already falls back to Preview (`effPanelTab`, `:438`).

## 5. Layout

`package.json` has React 19 and no graph or layout library.

| Option | Cost | Fit at 360 px | Notes |
|---|---|---|---|
| **A. Own: column per lane, rows by time, SVG** | about 120 lines, no dependency | Six lanes at 44 px plus a date gutter is about 300 px | New nodes append; nothing already drawn moves |
| B. Own layered layout by dependency depth | about 300 lines | Poor: rows can hold a dozen nodes | Nodes move when an edge appears |
| C. `@dagrejs/dagre` 3.1.5, MIT (plus graphlib) | dependency, little code | Same as B | Layout only |
| `d3-dag` 2.0.1, MIT, 4 dependencies | dependency | Same as B | |
| `elkjs` 0.12.2, EPL-2.0 or GPL-3.0+, 8 MB unpacked | large | Same as B | Licence to check before use in an MIT app |
| `@xyflow/react` 13 (MIT), `cytoscape` 3 (MIT) | large | Pan and zoom canvases | More than is needed; `@xyflow` does no layout |

Package data from the npm registry, 2026-12-30. Drawing a few hundred SVG nodes should need no virtualisation; this is assumed, not measured.

What breaks at 360 px, and the handling:

- **Titles beside nodes** (as in the reference) do not fit. Draw node, state glyph and report number; put the title in a tooltip, the card and the List.
- **The card** covers the graph if it floats. Dock it at the bottom of the panel.
- **55 edges a day** across six columns is clutter. Draw them faint and highlight the selected node's chain.
- **Lanes with several instances** share their role's column.
- The panel may be drawn over the console in a narrow window (`placePanel`). Nothing to add.

## Recommendation

Build **A**, with List and Graph from one model, and record the missing links in the same release.

### Version 1, from data that exists

- Nodes: tasks, reports (small, numbered), and held, undelivered or unrouted dispatches.
- Edges: report to each task citing it. Nothing inferred.
- States: **done** (label it "turn ended"), **ended unseen** (`abandoned`), **running** (latest open task of a busy lane), **waiting** (other open tasks, or an idle lane), **needs you** (lane asking or at a permission prompt, on its latest open task; plus the stopped dispatches).
- "Needs you" filter, one day by default, List view with "from #N".
- Card: first line of the task, state, lane, the reports it cites, Open lane, Open report.

It **cannot** show: a task's own report number, the task-to-task chain (only report to task), which of several open tasks a lane is on, whether "done" work passed review or was merged, or replies sent with the `reply` tool.

| File | Change | Lines (estimate) |
|---|---|---|
| `src/renderer/lib/work-graph.ts` (new) | nodes, edges, states | 200 |
| `src/renderer/lib/work-graph-layout.ts` (new) | columns, rows, edge paths | 120 |
| `src/renderer/components/session/GraphPanel.tsx` (new) | SVG, List, filter, card | 350 |
| `session-layout.ts`, `CanvasPanel.tsx`, `DashboardView.tsx` | the tab | 50 |
| `chat-store.ts`, `ipc.ts`, `operator-api.ts`, `env.d.ts` | per-project report headlines | 30 |
| tests | model, layout, panel | 400 |

### Data additions (second step for the UI, first for recording)

| Addition | Gives | Files | Lines |
|---|---|---|---|
| Task ref in the header; accepted by `report` and `task_status` | report to task, so task to task; real `done` and `blocked` | `agent-delivery.ts`, `dispatch-bus.ts`, `DashboardView.tsx` (make the id before the text), `roster.ts`, `mcp-serve.ts` | 60 |
| `reports.branch`, `reports.head` stamped by Operator | branch per task, merged or not from git | `mcp-serve.ts`, `chat-store.ts` | 40 |
| `report` `verdict` | review result on the node | same | 20 |
| Merge check | a "merged" state | `worktree.ts`, IPC | 40 |

`shared/prompt-kind.ts` matches only the start of the header, so adding the ref after the lane name does not change how a prompt is classified. A lane can still omit the ref; Operator cannot force it. Show those reports unlinked.

Who: **Design** for the node, state and card drawing at 360 px, then **Code** for the model, layout, tab and data additions.

## Not verified

- Nothing was run in the app; no layout was prototyped.
- Line estimates are estimates.
- Counts cover one day, taken before it ended.
