# read_report tool — 2026-12-07

Branch `operator/81c1c0`, base main @ 0274f17. Commit 1dfb4ad (code and tests); this file is the second commit. Not merged, not pushed.

## What changed

- `electron/src/main/mcp-serve.ts`
  - New tool `read_report(id)`. Returns the lane (role, or terminal id), terminal, filing time, task id or "for no task", whether it was already read, the whole summary, and every artifact with its name and content. `id` may be a number or text like `"#42"`.
  - Caps: 20,000 characters per artifact and 60,000 for all artifacts together (constants `ARTIFACT_MAX_CHARS`, `ARTIFACTS_MAX_CHARS`). Reason: Claude Code cuts an MCP tool result at about 25,000 tokens by default; 60,000 characters is about 15,000 tokens and leaves room for the summary. The summary is not capped. A cut artifact ends with `[TRUNCATED by Operator: showed N of M characters of "<name>" (caps: …). If "<name>" is a file path, the whole file is at that path on the reporting lane's branch; the whole report is also in this project's Comms log in Operator.]`. Artifacts past the total cap are still listed with their size and the marker (shown 0).
  - Scope: the caller's project from `resolveCaller()`. A report from another project is refused with `Report #N belongs to another project. You can read only reports from your own project.` and its text is not returned. A report with no project is refused. A caller with no project is refused. Unknown id: `There is no report #N.`
  - Sets `acked_at` (and `seen`, through the existing `markReportAcked`) on the first read only; later reads say `Already read at <time>.` and leave the time alone. A refused read does not ack.
  - New tool `list_reports(limit?)`: the caller's project's latest reports, newest first, default 10, 1–50. Each row: `#id  time  lane  read|unread  first line (100 chars)`.
  - Any lane in the project can call both tools, not only the coordinator. A worker reading a report also marks it read.
- `electron/src/main/chat-store.ts`: `getReport(id)` and `listProjectReports(projectId, limit)`.
- `src/renderer/lib/comms.ts`: `announcement()` now ends `— read it with mcp__operator__read_report(<id>)` for every report, task or not. `staleSummary()` now ends `— read each with mcp__operator__read_report(<id>)` instead of `— full text in the Comms log`. New helper `readReportCall(id)`.
- `src/renderer/lib/roster.ts`: `REPORT_INBOX` (coordinator launch note) now names `mcp__operator__read_report`(id) and `mcp__operator__list_reports`. It was shortened as well, because the launch-note size guards (4200 / 4600 characters for the coordinator) failed with the longer first draft. No superseded-list entry: `REPORT_INBOX` is part of the launch note, which is rebuilt on every launch and never stored. The persisted coordinator charter (`OPERATOR_CHARTER`) does not mention reports and is unchanged.

## Tests added or changed

`electron/src/main/mcp-serve.test.ts`, through the real `handle()` and a real store:
- tools/list includes `read_report` and `list_reports`
- own-project read returns lane, time, task, full summary, artifact
- id given as `"#N"` text
- other-project refusal: exact message, no text leaked, not acked
- no-project report refused
- unknown id, non-numeric id, missing id
- acked_at set on first read, unchanged on second
- truncation per artifact (marker, size, path), total cap across artifacts, malformed artifacts JSON
- list_reports: own project only, newest first, read/unread

`src/renderer/lib/comms.test.ts`: announcement text (exact), names the tool with and without a task and mentions no screen, stale summary text.

## Verification output

```
electron: npm run typecheck          exit 0
root:     npx tsc --noEmit           exit 0
electron: npx vitest run             Test Files 64 passed (64), Tests 1059 passed (1059)
root:     npx vitest run             Test Files 139 passed (139), Tests 2223 passed (2223)
```

Also built `out/main/mcp-serve.cjs` with `node scripts/build-main.mjs` and sent `tools/list` to it under plain Node: `report,dispatch,reply,worktree_done,read_report,list_reports,task_status`. No end-to-end call from a real lane; not GUI-verified.

## What a running coordinator needs to get the tool

1. Run a build that contains this commit. The lane's MCP server is the app's own `out/main/mcp-serve.cjs`, so the tool exists only once the app is rebuilt (dev) or updated (packaged).
2. Relaunch the coordinator lane. Claude Code reads an MCP server's tool list when it connects, so a coordinator started before the update keeps the old list. The new launch-note text (`REPORT_INBOX`) also reaches a lane only at launch. Reconnecting the server with `/mcp` inside the running lane may pick up the tool list, but I did not test that, and it would not deliver the new launch note.

Until the coordinator is relaunched on the new build, the renderer (new build) types announcement lines that name a tool the old coordinator session does not have.

## Left out

- No paging for truncated artifacts (for example `read_report(id, artifact, offset)`). The marker points to the file on the lane's branch and the Comms log instead. Small follow-up for Code if cuts turn out to be common.
- The `report` tool's own reply to the reporting lane still says "The full text stays in the project Comms log"; that sentence is addressed to the worker and is still true, so it was not changed.
- The catch-all error in `callTool` still says "could not store the call" for any thrown error, including a failed read.
