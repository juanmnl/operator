# Context loss and silent lanes, 12-14 to 12-17

Research lane, 2026-12-17. Read-only: lane transcripts, `~/.operator` files, `artifacts.db` (read-only), session descriptors, the source on main and at `electron-v0.31.0`. No code changed, no lane touched, no GUI, port 1429 not used. Scripts and extracts are in the session scratchpad, not in the repo.

Operator's later message settled one input: **"Restart idle lanes automatically" is OFF** and "Close finished lanes" is 10 min. So the auto-restart and version-watcher hypotheses are dropped. The live descriptors agree: 8 of 13 live lanes still run 2.1.346 or 2.1.347.

## Verdict

The reported behaviour has two separate causes, plus two small ones.

1. **Context loss is automatic compaction, not resume.** 132 compactions in 13 lane transcripts since 12-14 (118 at the token threshold, 14 idle). Each drops about 320K tokens (threshold) or about 230K (idle). Resuming a lane does not truncate or compact it.
2. **A coordinator that stopped hearing from its lanes: confirmed once, 8.4 hours, ET coordinator, 7 reports.** Delivery works the rest of the time (251 of 265 ET reports delivered in under 5 minutes). The cause inside the app is not isolated; two candidates below.
3. Two dispatches refused as "not reachable on the session bus" (mantel, 12-17 14:48 and 14:49Z), worked around by the coordinator with `SendMessage`.
4. Two dispatches denied by the auto-mode classifier (ET, 12-16 14:09Z).

Not causes: auto-restart (off), Claude Code 2.1.347 to 2.1.351 (no matching defect in the changelog), Operator's MCP server (1,146 calls, none failed for availability), the system prompt (present on every resume), the new bundle layout (no effect found).

## 1. Context

### What was counted (transcripts modified since 12-14, 16 files, 13 lanes)

Compactions come from `compact_boundary` records. Process exits come from pairs of `cost-state` records, which Claude Code writes at exit. The next activity in the transcript is the resume. Resume counts are therefore exits that were followed by more work. Whether an exit was an idle suspend or a 10-minute close is not visible in the transcript.

| Lane | Threshold compactions | Idle compactions | Exit then resume |
|---|---|---|---|
| ET code (90342050) | 63 | 0 | 13 |
| ET design (a6d177d2) | 27 | 7 | 0 |
| ET research (f424d6ea) | 10 | 1 | 13 |
| mantel code (b8d08e78) | 7 | 0 | 6 |
| ET operator (75ff90e0) | 5 | 2 | 1 |
| ET infra (2a665137) | 4 | 0 | 3 |
| mantel operator (b3715f94) | 1 | 1 | 0 |
| uwazi design (18054bcb) | 1 | 0 | 2 |
| uwazi operator (e58d4d97) | 0 | 2 | 0 |
| mantel design (1e89dbf0) | 0 | 1 | 0 |
| others (4 lanes) | 0 | 0 | 0 |
| **Total** | **118** | **14** | **38** |

- Threshold compactions fire at about 367K tokens (median 367,644; range 203K to 387K) and leave a median of 46.8K. Idle compactions (a gap of 54 to 55 minutes before the boundary) leave 20K to 25K, so an idle compaction loses more than a threshold one.
- 41.1 million tokens dropped in total since 12-14.
- Not a new rate. The busiest lane, ET code, ran 8, 11, 19, 20, 15 and 9 compactions per day from 12-12. mantel code had 13 on 12-08. The user notices it now because more lanes work in parallel and the busy ones compact every 30 to 90 minutes.
- Coordinators compacted 11 times since 12-14 (ET operator 7, uwazi 2, mantel 2). After each, the coordinator holds a 20K to 50K summary of what it knew about its lanes and open tasks.

### What a resume costs (38 resumes)

- Context before the exit against the first request after resume: median **+16,311 tokens** (the new message and attachments), range -267K to +26K. 37 of 38 are at or above 90 percent of the earlier size. No truncation and no compaction on load.
- The one drop (ET code, 12-16 13:49Z, 366K to 99K) is a threshold compaction that fired in the same second as the resume.
- Prompt cache: 12 of 12 resumes after a gap under 1 hour read the cache (cache read about equal to context). 26 of 26 resumes after a gap over 1 hour re-wrote the context (a cost, not a loss). Gaps: 1 under 10 min, 11 of 10 to 60 min, 15 of 1 to 6 h, 11 over 6 h.
- **13 of 38 resumes were followed by a threshold compaction within 5 minutes**, and 10 resumed from more than 300K tokens of context. A lane closed at 330K tokens wakes for its next task, receives the brief (+16K), and compacts at once. This does not add compactions overall (tokens decide the cadence), but it moves one to the start of every task on a full lane, so the lane begins the new task on a summary of its past work.
- Fresh sessions (context really lost): 1 in the period, ET QA `a59a958c` on 12-17 04:12Z. No resume produced a new session id without history.

## 2. Instructions after a restart or wake

Verified from live process arguments (`ps`, whole command line, no `lsof`): every lane carries `--settings ~/.operator/sessions/<id>/settings.json`, `--append-system-prompt` with the port, the role charter, the roster, the report and dispatch rules and the bus slug, `--mcp-config` with the operator server, `--resume <id>`, `--model`, `--effort`, `--permission-mode` and `--name <slug>--<role>`. The wake of mantel Code (12-17 14:22Z) also carries the dispatch text after `--` as its opening prompt.

Source: `spawnInPlace` (`src/renderer/views/DashboardView.tsx` ~4357) calls `restartLaunchOptions` (`src/renderer/lib/cli-update.ts:179`) with `orchestrationNote`, `sessionName` (`laneBusName`), `roleId`, `projectId` and `initialPrompt`. Restart and idle-suspend wake share this path.

Cache check: after a resume under 1 hour the cached prefix is read back, which means the system prompt is byte-identical, including across a CLI version change (2a665137, 12-14 20:10Z, 2.1.346 to 2.1.347, 206,675 tokens read from cache).

Bus names: all 13 live descriptors carry `<slug>--<role>` (`nameSource: user`).

## 3. Operator's MCP server and the new layout

- Operator MCP calls since 12-14 in the 16 transcripts: report 345, read_report 344, dispatch 257, task_status 160, list_reports 33, worktree_done 7. Every call returned a result. Fourteen results were refusals or errors, none of them a missing tool or a failed connection: 7 `worktree_done` ("Operator has no record of creating" the worktree, ET code, which then reports normally), 2 `dispatch` denied by the auto-mode classifier, 2 `dispatch` refused as "not reachable", 1 wrong `task_status` value, 1 report whose text contained "refused". `No such tool available` appears 5 times, all for `bash` or `computer` spelled wrongly, none for `mcp__operator__*`.
- New layout: `~/.local/bin/claude` links to `versions/2.1.351`, which links to `bundles/<v>@<hash>/claude.app/Contents/MacOS/claude`. `versionFromPath` (`electron/src/main/claude-version.ts`) takes the basename `claude`, which is not a version, so it falls back to `claude --version`. Read from source only; not run. Descriptors report the version (`version: 2.1.351`) and the `kind`, `messagingSocketPath`, `name` and `status` fields Operator reads are unchanged, so `session-bus.ts` matching is unaffected. With auto-restart off the watcher only labels lanes.
- Descriptor `status: shell` (a background command) appears on 5 coordinators and 1 Design lane. `TYPEABLE_STATUSES` in `write-gate.ts` includes it.

## 4. Communication, 12-14 to 12-17

### Reports (`artifacts.db`, filed 12-14 onward, by project)

| Project | Filed | Delivered by announce | Read without announce | Delivered under 5 min |
|---|---|---|---|---|
| enfant-terrible | 265 | 258 | 7 | 251 |
| mantel | 14 | 13 | 1 (4203, filed 2 min before reading) | 13 |
| uwazi-app | 2 | 2 | 0 | 2 |

Every dispatch outcome: 149 `send`, 36 `launching` (a resume of a closed or suspended lane), 2 `refused`. 28 of 36 resumed lanes and 124 of 149 live lanes filed a report before the next dispatch to the same lane. The 33 without one are mostly queued follow-ups ("queue after X") covered by a later report; this measure cannot separate them from a lane that finished silently, and a spot read of the 32 bodies found tasks, not questions. The mantel pipeline can be checked end to end: every dispatch from 12-16 16:27Z has a report within 5 to 30 minutes and an announce within 2 seconds, including after three resumes (21:01Z, 22:49Z, 00:17Z).

### Cause A. ET coordinator not announced to, 12-17 06:12Z to 14:41Z

- Seven reports (#4195 to #4201, design, research, code) sat unannounced from 06:15Z, 8 h 26 min for the oldest. The coordinator (75ff90e0, tab t101) was idle and typeable for most of that time: its last turn ended 06:12:33Z, the next record is the user typing at 13:29:46Z, and it ran turns at 13:29, 14:25 and 14:41.
- It found them only when the user asked "what's left?" at 14:41:35Z and it called `list_reports` and `read_report`. All seven were marked read at 14:41:42 to :44Z and none was ever marked delivered.
- `logs/announce.log`: the last line for tab t101 is `skip=phase running` at 06:12:06Z. No line since, though the pass logs only changes and 7 reports were pending. Resource log shows the app awake throughout (no sleep gap since 12-14).
- Two readings fit this. (a) The tab's `in flight` entry never cleared, which `announceSkip` returns without logging (`src/renderer/lib/comms.ts` `announceSkip`, the `inFlight` set in `announcePass`, `DashboardView.tsx` ~5846). (b) The session phase stayed `running` (`electron/src/main/transcript.ts` ~1450, pty activity outranking a turn that ended) with no change to log. Neither can be told apart without the renderer's state; the app was not inspected. The ET coordinator holds a dev server (`status: shell`), so its pty is active between turns, which feeds reading (b).
- What happened just before: at 06:12:11 and 06:12:25 the coordinator dispatched to Research and Code, both suspended; Operator resumed them (`launching`) and typed its "lane was suspended, resuming" notes into the coordinator.
- Same code path as 0.31.0 on main: nothing on main since `electron-v0.31.0` changes `comms.ts`, `submit-queue.ts`, `dispatch-bus.ts` or `session-bus.ts` apart from commit ea73208 (an unanswered question across an idle compaction).

### Cause B. Dispatch refused, mantel, 12-17

Code (b8d08e78) was resumed by dispatch #2951 at 14:22:13Z. Dispatches #2953 (14:48:27Z) and #2954 (14:49:52Z) from the coordinator were refused: `code is running but not reachable on the session bus yet`, 26 minutes after the process started. The refusal comes from `lane.claudeSessionId` having no entry in `ctx.addresses` (`src/renderer/lib/dispatch-bus.ts:285`). The live descriptor for that session (`~/.claude/sessions/95555.json`) is present, with the right session id, name and socket. The saved row in `sessions.json` for that tab has `claudeSessionId: null` (written 14:22:13Z, not rewritten since), so the likely gap is the tab's id after a wake, but the in-memory state was not seen. The coordinator used the `OPERATOR-DISPATCH` fallback line and then `SendMessage` to `mantel-7542--code`; Code received it at 14:50:02Z. At 14:57 the coordinator told the user "Code's session was idle before I sent the task and shows as busy now", an inference from the descriptor status, not a delivery receipt. The earlier resumes at 21:01Z, 22:49Z and 00:17Z gave no such refusal.

### Cause C. Dispatch denied by the classifier, ET, 12-16 14:09Z

Two `mcp__operator__dispatch` calls to research (a brief that cites an x.com URL) returned "denied by the Claude Code auto mode classifier, Reason: Unauthorized Access". Two events; the second attempt 27 seconds later was also denied.

### Other counts

- Announce passes skipped for an unsent draft in the coordinator's composer: ET 115 lines, mantel 42, uwazi 19, mantel-landing 5, operator 2. Each is a change of state, not a duration, so the time lost is not measured. Reports announced later than 5 minutes after filing, other than the stall: ET 7 (5 to 30 minutes) and 2 (30 to 120 minutes), mantel 1; the cause of each was not checked.
- Announce stopped after two unconfirmed writes: mantel #4202 (12-17 14:38 and 14:39Z, marked delivered; the coordinator had already read it at 14:38:44Z), ET #4140 (12-16 19:29Z, left undelivered at that pass; the log does not show when it was delivered).
- Reports, workers that finished without one: not measurable from the table (see above). Reports from resumed lanes carry the right project and role.
- Bus names lost after a restart or `/branch`: 0 of 13 live lanes.
- Coordinator suspended or restarted while reports waited: none. Coordinators are excluded from the 10-minute close (`laneCloseDecision`, `src/renderer/lib/lane-lifecycle.ts`), and their exits since 12-14 are 1 (ET operator, 12-14 21:15Z, 5 minutes).
- Does the 10-minute close explain "stopped communicating"? No. A closed worker comes back on the next dispatch with the same conversation and reports (28 of 36 `launching` dispatches were followed by a report before the next dispatch to that lane; the other 8 are queued follow-ups or later reports, not checked one by one). It explains the cache re-write and the compaction at wake (section 1), not silence.

## 5. Claude Code 2.1.347 to 2.1.351

From the changelog (docs page; the raw file was truncated for 2.1.347 to 2.1.349):

- 2.1.350 and 2.1.351: "Bug fixes and reliability improvements" only.
- 2.1.349: "Fixed Claude replacing a long conversation with a summary on your return after you had turned idle compaction off". Idle compaction is not configured off on this machine (`~/.claude.json` and `~/.claude/settings.json` have no such key), so this fix does not apply. Also: "Fixed a resumed session sometimes running a command or edit again after Claude Code was killed or crashed in the middle of a reply".
- 2.1.348: "Fixed a session resumed right after a compaction overwriting its earlier file backups". "Fixed resumed sessions outside auto mode failing with a 400 ... (regression in 2.1.347)" (gateway case, not this machine).
- 2.1.347: "Fixed MCP tools missing or out of date for a whole session when an HTTP server's first list of them is cut off" (HTTP servers; Operator's is stdio).
- No entry on SendMessage, the session bus, the install layout or `--append-system-prompt`.
- Binary strings in 2.1.351 (names only, behaviour not tested): `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, setting `autoCompactWindow`, `idleCompaction`, `CLAUDE_CODE_SLEEP_COMPACT_AFTER_MS`, `DISABLE_AUTO_COMPACT`.

No Claude Code defect found that explains either cause.

## Ranking by how much of the report each explains

1. **Automatic compaction** (132 events, 41M tokens): explains "losing a lot of context". It is the only cause that touches every lane every day.
2. **Resume of a full lane** (13 of 38 followed at once by a compaction): the same cause, concentrated at the start of each task for workers.
3. **ET coordinator announce stall** (7 reports, 8.4 h): explains "stopped communicating" for the one case measured. One episode in four days, but it hid work from the person.
4. **Refused dispatch, not reachable** (2) and **classifier denial** (2): one-off, recoverable by the coordinator, but the coordinator's follow-up message described the first as started.
5. Not causes: auto-restart, Claude Code versions, MCP, system prompt, layout, closing of finished lanes.

## What the user can do today on 0.31.0

- Auto-restart is already off; nothing to change there.
- Compaction: nothing in Operator's Settings controls it. Claude Code has an `autoCompactWindow` setting and `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (names verified in the binary, effect not tested). Test in a scratch config before using it on lanes; a larger window means fewer compactions and a larger per-turn cost.
- Before waking a closed worker that sat near 300K tokens, ask the coordinator to start the new task as a fresh lane with a written handoff, or run `/compact` in the lane first. Both are manual.
- If the ET coordinator still gets no announcements, the announce log shows no change for it since 06:12:06Z; asking it to run `list_reports` retrieves what is waiting. Quitting and reopening the app clears in-memory state but ends every lane's process, so it is not a cheap fix.

## What Code should change (named files)

1. **Announce stall** (`src/renderer/views/DashboardView.tsx` announce pass, `src/renderer/lib/comms.ts`): log `in flight` with its age; drop an in-flight entry older than a bound (for example 3 minutes) so one stuck `serveCoordinator` cannot hold a tab forever; log the phase with its age when a coordinator stays `running` and its transcript's last record is `turn_duration`. This also settles which of the two readings is right on the next occurrence.
2. **Not reachable** (`src/renderer/lib/dispatch-bus.ts:285`): when the tab has no `claudeSessionId`, resolve the lane by its descriptor name `<slug>--<role>` (the descriptor has it), or by the tab's resume id for a woken lane; and make the refusal text name the `SendMessage` address so the coordinator does not have to guess.
3. **Resume at high context** (`src/renderer/views/DashboardView.tsx` wake path, `electron/src/main/session-settings.ts`): when a closed lane's last context is above about 300K tokens, either launch fresh with the brief (the retire path already does this for released lanes) or send `/compact` first, and tell the coordinator. The context size is in the saved transcript's last usage record.
4. **Classifier denials of `mcp__operator__dispatch`**: the project's auto-mode rules could allow the operator MCP tools. That is a settings change for the user, not code.

Unreleased changes on main that address any of this: none. The 12-11 restart and port changes concern auto-restart, which is off. Commit ea73208 keeps an unanswered coordinator question across an idle compaction; it does not touch announce or dispatch.

## Not established

- Which of the two readings in Cause A is right.
- Why mantel Code was not on the bus 26 minutes after its wake, while the same lane resumed three times before without a refusal.
- Whether each exit was an idle suspend or a 10-minute close.
- How the user would change the auto-compact window per lane.
- The user-visible state of the ET coordinator's pane (did the "reports waiting" notice show).

## Method

`ev.py`, `us.py`, `ops.py` (scratchpad `ctx/`) stream each transcript and extract record types, `compact_boundary` metadata, usage per assistant message and `mcp__operator__*` calls with their results. `cb_*.jsonl` come from `grep -a` on `compact_boundary`. Process exits are clusters of `cost-state` records. Report and dispatch figures come from `sqlite3 -readonly artifacts.db`. Live state from `ps` and the descriptors in `~/.claude/sessions` (no `lsof`). Source read at `main` (67fbb24) and `electron-v0.31.0`. Changelog fetched by a sub-agent. The `/usage` probes in `~/.claude/projects/-/` (7,722 files, 5 KB each) are Operator's own and were left out.
