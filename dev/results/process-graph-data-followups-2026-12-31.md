# Process graph data: the follow-ups of Review #6540

2026-12-31. Branch `operator/process-graph-followups`, from main `7b1ec57`. Not merged, not pushed. Not run in the Electron app.

| Point | Before | Now |
|---|---|---|
| G1 | Any lane could mark another lane's task done, or link its report to it | Only the task's own role and the coordinator can |
| G4 | A failed bus send waited for the user after the lane had sent the task again | It stops waiting |
| G5 | A bus dispatch read "delivered" also when nothing was sent | It reads "routed · delivery not seen" until the send succeeds |
| G6 | The merged check was described as asking "the main branch" | The descriptions say the local main branch |
| G7 | One test needed a git repository around it | It makes its own |

The resume case (point 6 of #6533) is done on `operator/worktree-loss-followups`. `listReportHeadlines` and the Work tab's components are not changed.

## G1

- The store now keeps each task's role and first words beside its ref. They follow the task when it moves to another role.
- The MCP server compares the caller's role with the task's. The app compares them again before it changes a task.
- **A status for another lane's task** marks nothing. A `done` is still recorded as "this lane finished".
- **A report with another lane's ref** is filed without a task.
- The lane is told whose task it was: `3f9a2c1d ("Fix the header") belongs to the code lane.`
- Every answer that uses a task has its first words, so a lane that passed an old ref of its own can see it.
- A ref of another project gets the same answer as an unknown one, as before.

**Limits:**

- A task without a role is open to every lane. That includes tasks removed from the project before this version, whose role the store never saw.
- Two lanes of the same role can still mark each other's tasks.

## G4

The failed record changes to "not delivered · sent again since" when the same lane sends the same text to the same lane, in whichever way the new one goes. It then no longer counts on the rail, has no Retry, and does not keep the addressed lane from being suspended.

It keeps waiting when the new dispatch was stopped by a limit, and when the failed task was removed from the project, because only its first line is left to compare. A failed message that Operator typed itself is not changed: its text can still be in that lane's composer.

## G5

The lane's own `SendMessage` result marks the record as delivered. Bus records stored before this version read "routed", because nothing was recorded for them. If Operator restarts between the dispatch and its result, the record stays "routed" as well. The task is still shown as running in both cases, as before.

## Checks

- Root and electron typechecks: pass, also for the G1 and G4 commits alone.
- Full electron suite, once, on the final code: 99 files, 2,067 tests, all pass.
- The touched renderer tests: 20 files, 472 tests, all pass.
- `mcp-serve.test.ts` also passes in a copy of the sources without git (G7).
- Not run: the full renderer suite.

New tests: another role's ref refused, the coordinator allowed, another project's ref unchanged, a task that changes role, a store made before this version (G1); the resend cases (G4). G1, G4 and G5 are also tested in the mounted app.
