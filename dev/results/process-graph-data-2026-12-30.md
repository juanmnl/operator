# Links for the process graph: what is recorded now

2026-12-31. Branch `operator/process-graph-data`, from main `185131c`. Not merged, not pushed. No UI changed. Not run in the Electron app.

Brief: `process-graph-research-2026-12-30.md`, section "Data additions".

## Result

- A lane now reads the ref of its task in the header, and its report and status are linked to that task.
- A report carries the branch and commit of the lane's folder, and optionally a verdict.
- `workMergedHeads(projectId, heads)` says which commits the main branch contains.
- Dispatches sent over the bus are in the Comms log, and their stored requests are pruned after a week.
- All of it is recorded from the day it ships. Older reports stay without task, branch, commit and verdict.

## Needed when Design's branch is merged

Item 5 was not duplicated: `operator/process-graph-build` has `workReportHeadlines`. The two branches merge without a text conflict, but `listReportHeadlines` in `chat-store.ts` then has to change, or the graph shows none of the new fields:

- select `${REPORT_TASK}` instead of `task_id`, so a ref stored by an old MCP server is read as its task;
- select `branch`, `head` and `verdict` as well. The query already names its cut summary `head`, so that alias has to be renamed;
- add `verdict` to `ReportHeadline`, and update the test that lists the row's keys.

`merged` is not stored. The tab fills it from `workMergedHeads`.

## 1. Task ref

The header is `[Operator · message from Operator · task 3f9a2c1d] …`. The ref is the first eight characters of the task's id, so nothing new is stored on the task. It is the same after a restart, a retry or an approval.

| Way to the lane | What it carries |
|---|---|
| Sent, launched, routed, over the bus | the ref of the task made for it |
| Held, then approved | the ref chosen when it was held; the task is made at the approval |
| Retried | the ref of the first attempt; a record from before this change gets a new task |
| Queued tasks given at a launch | one line per task, each with its ref |
| Slash command or `!` line | no header, as before: Claude Code reads those only at the start of a prompt |

`mcp__operator__report` and `task_status` take the ref or the full id. The tool descriptions and the lane's roster text say where to find it.

What happens with a ref that names no task:

- **Of another project, or unknown:** the same answer for both, so a lane learns nothing about other projects. The report is filed without a task and the lane is told `"…" is not a task of this project`. A status is stored, marks no task, and the lane is told.
- **Shared by two tasks of the project:** neither is chosen. The full id still works.
- **Of a task removed since:** still linked. The database keeps every id it has seen in the new table `task_refs`.
- **No ref:** the report is accepted as before.

### Every place that recognises the header

| Place | Reads | Result |
|---|---|---|
| `isWorkPrompt` (transcript, submissions) | the start only | unchanged, tested with both formats |
| Needs-you, stranded messages, the draft notice | not the header | unchanged |
| Typing hold, undelivered detection, telling the dispatcher (`flipHeld`, `reportUndelivered`, `tellDispatcherHeld`) | the end of the text, which is the task | unchanged; now also skip bus records |
| After a reload (`settleUnreturnedHeld`) | the end of the text | unchanged |
| Delivery confirmation (`matchSubmission`) | the whole text | unchanged; a message taken in two parts has the ref in the first only |
| Lane summary in the transcript | the first prompt | the header with a ref is removed, so the summary starts with the task |
| Comms log | the record's task, not the header | unchanged |
| Design's Work tab | removes any `[…]` header up to 80 characters | read, not run |

## 2. Branch and commit

The MCP server reads both from `OPERATOR_LANE_CWD`, with a 3 second limit per git command. Nothing the lane passes is used, and neither is the folder the process runs in.

| Case | Branch | Commit |
|---|---|---|
| Normal | yes | yes |
| Detached HEAD | none | yes |
| No repository, no commit yet, folder gone, folder unknown, git fails | none | none |

**Limit:** a lane that works in another worktree than its own folder is stamped with its own folder's branch. This lane does that, so its own reports will name the wrong branch.

## 3. Verdict

`pass` or `changes`, optional. Any other value files the report without a verdict and says so.

## 4. Merged check

It returns `{ base, merged: { [commit]: true | false }, error? }`. It uses one `git rev-list` for all the commits instead of one `merge-base --is-ancestor` each; a test compares the two. 600 commits took 0.2 s in this repository. Limits: 1,000 commits per call, 30 seconds per git command.

- A commit missing from `merged` is unknown. The tab must not show it as unmerged.
- "Contained in main" is not always "this work was merged". A lane that committed nothing reads `true`. A branch merged by squash or rebase reads `false`.
- The IPC does not know whether the tab is visible. The tab has to call it only then.

## 6. Research's two gaps

**Bus dispatches in the Comms log.** Each is logged as sent, with its first line only (200 characters at most) and its task's id. If the send fails, the record reads undelivered and the task abandoned. Retry then types the whole text, taken from the task, under the same ref; if the task was removed, it says it cannot.

- These records have their own cap of 100. In the shared cap they would push out the records that stop a reply from being delivered twice.
- A failed bus send now counts as waiting for the user, in the log and on the project's rail mark. Before, there was only a toast.
- Not logged: replies over the bus, and bus dispatches refused by a brake. The brief named only the ones sent directly.

**Pruning.** `pruneDispatches` runs at start and every ten minutes. It deletes answered requests older than 7 days (its unused default was 1 day). Nothing reads an answered request after the sender got its answer: Retry and the graph use the task in `projects.json`. The week is for looking into a failed delivery. The database file does not shrink; SQLite reuses the space.

## Risky cases from the brief

| Case | Tested |
|---|---|
| Lane from before the update | the old header is still classified as work; a report without a task is accepted; a bare ref stored by its old MCP server is read as its task, in the report list and in the lane alerts |
| Dispatch split over two deliveries | the ref is in the first part only |
| Restarted lane (`rekeyTasks`) | tasks keep their refs |
| Two open tasks, report or status for the older | linked to the older |
| Report after its task was removed | linked |

## Checks

Full suites, once each, before the branch was rebased from main `5718101` to `185131c`:

- Electron: 97 files, 1,854 tests, all pass.
- Renderer: 3,369 pass, 1 failed: `lane-capture-command.test.ts`, "a lane that is printing: the message says which file has the newest rows". It was a failed assertion, not a time limit. This branch does not touch that code, and the test passed twice when run alone. Main has since changed this test for its timing (`8657800`), which the branch did not have then.

After the rebase, which had no conflicts:

- Root and electron typechecks: pass.
- That test, `task-ref-dispatch.test.ts`, `src/renderer/lib` and `src/shared`: 158 files, 2,860 tests, all pass.
- Six electron files (merged heads, chat store, MCP server, worktree, worktree diff, submodule loss): 209 tests, all pass.

Not run: the full suites after the rebase, the Electron app, and a real lane with the new header. The calls of `pruneDispatches` in `index.ts` and the IPC wrapper of `workMergedHeads` have no test of their own; the functions they call do.
