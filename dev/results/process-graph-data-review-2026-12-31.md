# Review: operator/process-graph-data @ d0eb8f4

Date: 2026-12-31. Reviewer: Review. Base: main 249f8f1 (merge checked against main 5af7492).

**Verdict: MERGE into main.** G1 is worth a small follow-up. G2 and G3 do not show on main, because nothing there draws these fields. They must be settled before the Work tab branch is merged with this one, or the tab states wrong things as fact.

## Findings

### G1 (medium): any lane can mark another lane's task done

`electron/src/main/mcp-serve.ts` (`task_status`, `report`) and `DashboardView.tsx`, the status poll (about line 3488). A ref is resolved among the project's tasks. Nobody compares the task's role or lane with the caller.

Tested through the real MCP handler: a lane with role `review` passes the ref of a running Code task. The answer is "Task aaaaaaaa marked done.", the status is stored under Code's task id, and a report with that ref is linked to Code's task.

Scenario: Operator writes "review what Code did in task 3f9a2c1d". The review lane finds two refs in its message and passes the wrong one. Code's task closes while Code is still working. The lane's own task stays open, and the review is linked as the answer to Code's task.

The missing check is older than this branch, but lanes were almost never given a task id before. In the last 14 days, 1 report out of about 2,380 had one. This branch gives every lane a ref, so the case becomes possible in daily use.

A lane that copies a ref from an older message to itself marks that older task done again (its `doneAt` moves to now) and links the report to it. The newer task stays open. The lane is told "marked done" and does not learn which task it was.

Suggested: apply a status only when the task's role is the caller's role or the caller is the coordinator; otherwise record it and say so. Put the first words of the task in the answer, so a wrong ref is visible to the lane. For a report, keep the link and let the graph use it as the task's answer only when the roles match.

### G2 (medium, before the Work tab merge): reports from the main checkout would be drawn as "Merged"

`mergedHeads` answers "is this commit in main". `work-graph.ts` on the Work tab branch turns `true` into the state `merged`, and that state replaces "Report, not seen".

Tested: the main checkout reads `true`, and so does a lane that committed nothing. So these would be drawn as merged:

- every report of a lane that runs in the main checkout (Review, Research, Operator). Roles without a pinned worktree filed 1,023 of 2,380 reports in 14 days, all projects together. The pin is not the whole rule, so this is an estimate. A HOLD from Review would read "Merged" and never "not seen".
- a report from a lane that has not committed its work yet. The stamped commit is then the one it started from.

A squash or rebase merge reads `false`, which the card words "not merged".

How the tab should word it:

| Answer | Condition | Words |
|---|---|---|
| `true` | the report has a branch, and it is not `base` | "commit in main" (use the `base` name) |
| `true` | the branch is `base`, or there is no branch | nothing |
| `false` | any | "commit not in main", with the title "A squash or rebase merge also reads this way" |
| missing, or `error` | any | nothing |

"Not seen" should win over the merged state. The merged check belongs beside the branch, not as the state of the node. Neither wording can tell a lane that committed nothing from a merged one. Comparing the stamped commit with the task's own `worktreeBase` could narrow that, if it is a commit id.

### G3 (medium, before the Work tab merge): a task shows its oldest report

`work-graph.ts:245-246` on the Work tab branch: `ownReport.set(r.taskId, r.id)` for each report, and the reports arrive newest first, so the last one written is the oldest. Tested on the merged tree with three reports for one task (#10, #11 and #12): the task opens #10, the first round. It has no effect today because reports carry no task. With this branch it would be common, since follow-up rounds reuse the ref. Take the newest report, and prefer one from the task's own role (G1).

### G4 (low): a failed send stays "waiting for you" after the lane has recovered

A failed `SendMessage` sets the record to `undelivered`, which counts on the rail mark until someone retries or declines it. Nothing clears it when the sending lane dispatches the same work again. Pressing Retry then delivers the task twice.

How often, from the transcripts of the last 14 days: 1,448 dispatches went over the bus, 1,373 were confirmed and 4 failed. All 4 were real failures (the socket no longer existed), and none was followed by a success with the same text. So the mark is rarely wrong, and showing it is better than a toast that disappears.

The known false reports for messages taken in the middle of a turn do not apply here. That was the typed path, judged by its text. The bus path reads the CLI's own result, and bus records are excluded from the text match.

A failed record also keeps the addressed lane from being suspended for 24 hours (`idle-suspend.ts:277`). That limit already existed; bus records now reach it.

### G5 (low): a bus dispatch that was never sent reads "sent"

The record is written as `sent` when the address is handed out. If the lane never calls `SendMessage`, nothing corrects it: the pending entry expires after 10 minutes without a judgement. For 71 of the 1,448 dispatches my script found no matching result. Some of those can be limits of the script. The task has the same problem today, so this is not a regression.

### G6 (low): "in main" means the local main

`defaultBase` prefers the local branch over `origin/`. Work merged on GitHub and not pulled yet reads `false`. The tooltip should say it is the local branch.

### G7 (nit): one test needs a git repository around it

`mcp-serve.test.ts:446` runs `git rev-parse HEAD` in its own folder, so it fails in an exported copy of the sources. It passes in a checkout.

## The six points

1. **Header and matchers: clean.** Read each one with old and new headers.
   - `isWorkPrompt` reads only the start of the text, and the ref comes after the lane's name.
   - `flipHeld`, `reportUndelivered` and `tellDispatcherHeld` match the end of the text, which is still the whole task. `settleUnreturnedHeld` does the same.
   - `matchSubmission` compares the text as typed, header included, on both sides. A message taken in two parts still reads `split`.
   - The lane summary drops the new header. An old header is shown as before.
   - Slash commands and `!` lines get no header.
   - Every typed path still goes through `submitWhenReady`, `submitQueue.submit` or the launch prompt. I found no new write to the pty.
   - An MCP server from an older build stores the ref as passed, and the store resolves it when it reads the report. A lane resumed from an old transcript has no ref and files without one.
2. **Refs: clean between projects.** An unknown ref and one of another project get the same sentence. A shared ref resolves to neither task. The real store has 2,560 tasks and no shared ref inside a project. Migration of a store without the new columns and table works, and a second open works. Existing tasks are recorded at the first save after start: 5,000 tasks take 53 ms once and 4.5 ms on later saves. Within a project, see G1.
3. **Branch and commit: clean.** They come only from `OPERATOR_LANE_CWD`; `branch` and `head` passed by the lane are ignored. A whole report call takes 24 to 56 ms with git and 1.3 ms when the folder is gone. With a git that never answers, the report is saved after 3.0 s. The stated limit is real: a lane working in another worktree is stamped with its own folder's branch, and the graph would show that branch as fact. Label it "lane's folder", as `read_report` already does.
4. **`workMergedHeads`: works as described.** The project is looked up by id and the renderer passes no path. Unknown commits, short ids and other text are left out of the answer. For wording, see G2 and G6. The tab must send at most 1,000 ids per call, because the rest are dropped without a sign.
5. **Failed bus sends:** G4 and G5. The separate cap of 100 is right: bus records cannot push out the reply records that `replyRecorded` reads. Retry keeps the ref and replaces the abandoned task instead of adding a second one. If the task was removed, Retry says so.
6. **Pruning: clean.** Tested: an answered request 8 days old is deleted; one 6 days old and an unanswered one 60 days old stay. Ids are not reused after pruning, so a `bus-<id>` record cannot collide. After the sender has its answer (within 15 s) nothing reads the row. A request held for approval is answered at once and lives in the project's own log.

## Merging

- Into main 5af7492: no conflicts.
- Into `operator/process-graph-build` @ 7db43bd, and @ d14e1df where that branch is now: no conflicts. All three typechecks pass on the merged tree with d14e1df. The merge therefore looks finished while the headline query still leaves out the new fields.

Changes `listReportHeadlines` needs there. I applied 1 to 4 on a scratch copy: the row comes back complete, a ref stored by an older MCP server resolves, the electron typecheck passes, and only the key-list test fails.

1. `chat-store.ts`, the query: `SELECT id, at, role_id, ${REPORT_TASK}, branch, head, verdict, substr(summary, 1, 600) AS lead`. The alias `head` must be renamed, because `head` is now a column.
2. The mapping: `headlineOf(String(r.lead ?? ''))`.
3. The mapping: add `branch`, `head`, and `verdict` only when it is `pass` or `changes`.
4. `src/shared/types.ts`: add `verdict?: 'pass' | 'changes' | null` to `ReportHeadline`.
5. `chat-store.test.ts:676` in the merged tree: add `branch`, `head` and `verdict` to the key list.
6. `WorkPanel.tsx`: fill `merged` from `workMergedHeads(projectId, heads)`, only while the tab is visible, at most 1,000 ids per call. A missing commit or an `error` leaves it undefined.
7. `work-graph.ts`: G2 and G3.

## Checks run

- Typechecks on the branch: root, `electron/tsconfig.json` and `tsconfig.renderer.json` pass.
- Tests the diff touches: 157 renderer and shared tests pass. Of 89 electron tests, 88 passed in the exported copy. The other one is G7, and its file passes 34 of 34 inside a repository.
- Not checked: the running app. I read the code for the held, approval, retry and route paths in `DashboardView` and did not exercise them in a live window.

## Who should do it

Code: G1. Whoever merges the two branches: the seven changes above, with Design deciding the wording in G2.
