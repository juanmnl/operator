# Review: operator/process-graph-followups @ 77c9a15

Date: 2026-12-31. Reviewer: Review. Diff from main `7b1ec57`. It merges into main `2dc06a7` without conflicts, and together with `operator/worktree-loss-followups` too.

## Verdict: MERGE

G1, G4, G5, G6 and G7 of #6540 do what the write-up says. Four low findings, none of which holds the merge.

## Findings

### H1, low: a failure that is read late still waits for the user
`src/renderer/views/DashboardView.tsx`, the `onLaneDelivery` handler. G4 clears a failed send when the new dispatch is logged. When the failure of the first send is read only after that, nothing clears it. Reproduced in the mounted app: two dispatches of the same task, then the failure of the first and the success of the second. The first reads "undelivered" with Retry, and Retry would do the work twice.

It needs a lane that dispatches again before Operator has read the failure, which takes about a second, or two dispatches at once. Suggested: make the same comparison when a failure arrives. Owner: Code.

### H2, low, older than this branch: a lane that repeats only the send
When the send fails and the lane calls `SendMessage` again with the same text, without a new dispatch, the second result finds nothing to update. The record stays "undelivered" and the task "abandoned", although the message arrived. Reproduced. Claude Code itself asks for this in one case: "Issue the SendMessage call again in a response of its own". I found no dispatch where it happened in the transcripts on this machine. Suggested: let a success for the same lane and address correct the last failure. Owner: Code.

### H3, low: some failures would read as delivered
`readDeliveryResult` in `src/renderer/lib/dispatch-bus.ts`. A result that is not JSON counts as delivered when it contains the word "delivered". So "Message could not be delivered: …" reads as **delivered**; reproduced. The code is older, but since G5 the label states it as seen.

It does not happen today. I checked the 8,738 results of `SendMessage` in the transcripts on this machine: every failure is either JSON with `success: false` or a text without that word. Suggested: treat a result marked as an error as failed, and drop the word match. Owner: Code.

### H4, low: "delivered" means "in the lane's inbox"
Claude Code's answer says the message is not read yet, and that a notice follows if the other session holds or refuses it. Operator does not read that notice. I found none in the transcripts here. No change needed now.

## The points in the brief

### 1. G1: correct

- **Whose call it is** comes from `OPERATOR_ROLE_ID`, which Operator sets when it starts the lane. Nothing in the call's text changes it. For a lane without it, the role comes from the saved sessions, and an unclear answer gives no role, which can mark only tasks without one.
- **The coordinator** can mark every task and link a report to it.
- **An older MCP server** still writes its rows after the upgrade. Its status has no role, and the app then takes the role of the lane that sent it. A test covers it.
- **An existing store** gets the new columns. I took them out of a store, left a waiting status in it and opened it again: the status was still there, and the role came with the next save.
- **In between**, a task has no role in the store:
  - A status is decided correctly, because the app compares again with its own list of tasks. The lane can be told "marked done" when the app then refuses.
  - A report can still be linked to another lane's task, because the app does not check reports again.
  - The app saves the projects once at every start, so this lasts seconds after the update.
- **Cost:** 5,000 tasks take 50 ms at the first save, then 5 ms.

**The stated limits are acceptable.** A task without a role is nobody's. For tasks removed before the update only a report's link is affected, since the app has no such task to mark. Two lanes of one role would need the lane in place of the role; that can wait until it happens.

### 2. G4: correct, except H1

| New dispatch after a failure | The failed record |
|---|---|
| Same text, same two lanes, over the bus | Cleared |
| The same, typed by Operator | Cleared |
| Same first line, other text below | Still waits |
| Only the first line as the whole text | Still waits |
| Same text from another lane | Still waits |
| Same text as a reply | Still waits |

The comparison uses the whole text of the task, never a beginning. A dispatch that was not sent again is not cleared.

**Suspending the lane is right.** A failed bus send never reached the lane, so nothing of it can be lost in its composer. The new dispatch has its own record and protects the lane as usual.

### 3. G5: correct

- The result is read from the sending lane's transcript, by the reader that already follows it. There is no new read, and none for each render.
- The label changes only after a success. An empty result, `success: false` and a refused call all read "undelivered". H3 is the exception.
- A result counts for the oldest open send from that lane to that address, for ten minutes, once.

### 4. G6 and G7: correct

- **G6:** the descriptions say the local main branch, and that `origin/…` is asked only when there is none. That is what the code does (by reading).
- **G7:** `mcp-serve.test.ts` passes in a copy without a git repository: 39 tests.

## Checks run

- Typechecks: root, `electron/tsconfig.json` and `tsconfig.renderer.json` pass.
- The touched tests: 94 electron and 102 renderer tests pass.
- My own cases in the mounted app with a mocked bridge, and on a real store in a temporary folder.
- Not run: the full suites and the Electron app.
