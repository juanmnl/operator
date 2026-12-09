# Handoff — 2026-12-09

`main` = `02417d1` (pushed), tagged `electron-v0.31.0`. Release run 48414836872 succeeded on the first
attempt; v0.31.0 is published on `juanmnl/operator-releases` (not a draft, six assets), and both update
feeds (`latest-mac.yml`, `latest.json` with a signature) serve 0.31.0. This was the first packaged build
after the Tauri removal and the hand-edited lockfile. Not GUI-verified. The assets were not checked
against `SHA256SUMS.txt`.

Work ran 2026-12-07 to 12-09 through lanes: Code built on `operator/a96e00` (reused by fast-forward for
every task), Review reviewed the typing-hold and follow-process work, Research ran the CLI probes. The
coordinator read each diff and merged with `--no-ff`. Terminal find, the scratch shell change and the
MCP restart were read by the coordinator only, not by the Review lane.

## What shipped in 0.31.0 (release notes: `electron/release-notes/0.31.0.md`)

- **Typing hold.** Releases up to 0.30.0 could type a dispatch, reply or report notice into a lane's
  open permission prompt, question or dialog; on a question the text became the answer. The renderer's
  submit queue now holds (`lib/comms` `holdsTyping`, 1.5 s settle), and main checks again at the write
  (`electron/src/main/write-gate.ts`, reasons waiting / settling / unknown-status / no-descriptor /
  not-started / read-failed / shared-conversation). Startup screens are held after 10 s with no
  descriptor. Any new pty write path must go through the submit queue and the write gate.
  Results: `approval-state-*`, `typing-hold-*`, `startup-dialog-probe-2026-12-08.md`.
- **Lane followed by its process** (`session-bus.ts` `laneDescriptor`, `Track.follow`): `/clear`,
  `/resume` and `/branch` change the session id in the same process; the lane keeps its launch id as
  key and re-reads without re-firing old OPERATOR-DISPATCH lines (`Track.isReplay`).
  Results: `in-lane-clear-probe-2026-12-08.md`, `follow-process-*`.
- **Scale-back.** Plan tab, Diff tab, Board, Moodboard, Activity timeline, fleet tab and the Tauri-era
  code are removed. Board actions moved to Team; the task store is kept. Design view is behind a
  setting. Review compares against the base branch. Kept on purpose: `src-tauri/tauri.conf.json`,
  icons and `@tauri-apps/cli`, which the release workflow's old-feed payload still uses.
  Results: `scale-back-*`.
- **Needs-you signals**: notification and Dock badge, ⌘J to the next lane that needs you, coordinator
  stall line. **Usage-limit guard**: a lane waiting for a limit reset is not suspended or restarted.
- **`read_report` / `list_reports`** MCP tools for coordinators.
- **Terminal find** (⌘F, ⌘G, ⇧⌘G; `@xterm/addon-search` 0.16.0, `TerminalFindBar.tsx`).
- **Scratch shell kept per lane** (`terminals.ts` `attachShell` / `releaseShellsExcept`,
  `lib/scratch-shell.ts`): ends when the lane or project closes, on quit, or on `exit`. Shell ids are
  `sh<n>`. User request: switching projects must not clear the terminal.
- **Auto-restart on by default** (`lib/cli-update.ts`; a stored `'0'` turns it off) for a newer Claude
  Code, and now for MCP changes: main fingerprints each lane's servers at spawn from files
  (`electron/src/main/mcp-config.ts`), `lib/mcp-update.ts` decides. Added or edited server: offer and
  auto-restart. Unapproved project `.mcp.json` server, or a removal: offer only.
  Results: `mcp-change-probe-2026-12-09.md`, `mcp-change-restart-2026-12-09.md`.

Tests on `main` @ dab62fb (the release commit adds only the version and notes): root 2537 passed,
Electron 1196 passed, both typechecks clean, `build:main` clean. CI `build` runs only the root install,
typecheck and renderer tests; the Electron tests run in the release workflow's `test` job.

## Verification state

- Nothing in 0.31.0 has been used in the real app. Each result file in `dev/results/` ends with a
  "Needs the GUI" list.
- First checks after installing:
  1. A dispatch reaches a lane. A message shown as held on a lane that is plainly free means the hold
     misread the lane; the pane states the reason.
  2. A lane at a permission prompt is not typed into, and the message is sent once it is free.
  3. `/clear` in a lane keeps it tracked.
  4. The scratch terminal keeps its output across a project switch.
  5. Adding an MCP server restarts an idle lane and the header names the server.
- Lanes restart by themselves now when Claude Code updates or an MCP server changes. If that is
  unwanted, the switch is in Preferences under "Claude Code and MCP updates".

## Open

1. Typing hold gaps: `/branch` renames the session so the lane loses its bus name; `CLAUDE_CONFIG_DIR`
   from the shell profile is not seen; CLI offers on an idle screen report no dialog (only the
   auto-mode default offer does); a stranded paste later shown as sent stays `undelivered`; the
   coordinator gets no stall line for a lane at a startup screen.
2. MCP restart, not built: adding servers through `/reload-plugins` without a restart; a lane still
   running the old Operator MCP server after an Operator update; a badge for `failedMcpServers`.
   Not detectable: claude.ai connector changes. Not covered: managed MCP files, policy entries by
   command or URL.
3. T3 review items not started: line comments in Review, a worktree setup step, a soak test
   (`dev/results/t3-code-review-2026-12-07.md`).
4. Code's `worktree_done` is refused ("Operator has no record of creating this worktree"), so its
   worktree folder stays on disk and branch `operator/a96e00` is reused. The branch is fully merged.
   Sixteen local `operator/*` branches remain (21 on origin). Twelve are merged. Four are not, each
   one Design commit of proposals and mockups from 2026-12-07, parked with the Design work and not
   to be deleted without Juan's word: `operator/19d880` (three game directions), `operator/3f53c0`
   (whole-app proposals A and B), `operator/8c9c00` (Design view proposals), `operator/ba61c0`
   (agents and roles as the game layer).
5. Juan's decisions, not made: one scratch shell per project instead of per lane; pruning closed
   tasks; stopping the old Tauri update feed; whether manual Restart stays disabled during a
   usage-limit wait; whether coordinator turns started by Operator's own lines skip notifications;
   whether `dev/results/scale-back-batch-2-review-2026-12-07.md` should drop the three other-project
   names it lists (the repo already names them elsewhere).
6. The 2026-12-05 open list below still stands, except item 4's Design view question, which is now
   behind a setting.

## Outside the repo this session

- Prompt audit of the Claude Code configuration (2026-12-09). Three edits applied under `~/.claude`,
  which affect every project: the `framer` skill description lost its "Mandatory precondition"
  sentence; both `framer-project-<id>` skills had the compaction rule at line 68 rewritten;
  `no-ai-slop/eval.md` lost one self-referential check. Framer's tool generates the Framer files and
  may write the old text back. Flagged, not changed: a hardcoded temp folder in the Framer skills
  that may not match this machine, and two stale generated project copies.
- Research's lab left stale socket files in `/tmp/cc-socks/`; no lab process is running.

# Handoff — 2026-12-05

`main` = `4b8a72d` (pushed), tagged `electron-v0.30.0`. Release run 47541344380 succeeded on the first
attempt; v0.30.0 is published on `juanmnl/operator-releases` (not a draft, six assets) and `latest.json`
serves 0.30.0 with a signature. Not GUI-verified. All of it was written on `main` in one session
(2026-12-01 to 12-05), with no lanes and no review pass.

## What shipped in 0.30.0 (release notes: `electron/release-notes/0.30.0.md`)

- **Lane MCP server as plain Node.** `ELECTRON_RUN_AS_NODE=1 <binary> out/main/mcp-serve.cjs --mcp-serve`
  (`mcp-serve-entry.ts`, `launch-args.ts` `mcpConfigArg`, `terminals.ts`). Falls back to the old form
  when the bundle is missing. The build fails if the bundle requires `electron`; `release.mjs` asserts
  the packaged form and that passed in CI. Dev measurement: 61 MB, no GPU or network helper (was
  about 77 MB with both).
- **Session updates carry only what changed.** `Transcript.tick` emitted every track on each update,
  ended ones included: 1.15 MB for 14 live lanes, about once a second while any lane worked. It now
  emits the changed sessions and the window merges them (`src/renderer/lib/session-merge.ts`).
  `getSessions` still returns all.
- **Background tasks closed by task id** (`transcript.ts`): a `TaskStop` result and a notification with
  `<task-id>` but no `<tool-use-id>` now end the task. Three mantel lanes had been held up to 8 days.
- **Released lanes close automatically** (`lane-lifecycle.ts`): from `waiting`, 10 min after a report or
  2 h silent, unless background tasks or subagents run. Before, only a dispatch could end one.
- **Tuning → Memory** (`lane-memory.ts`, `MemorySection.tsx`): totals, per-lane reason for staying up,
  its child processes, Suspend, two-click End.
- **Resource log** (`resource-log.ts`): one JSON line every 5 min in `~/.operator/logs/resources.log`,
  2 MB cap. Read: `jq -c '[.at,.renderer.mb,.renderer.cpu,.updates.kb]' ~/.operator/logs/resources.log`.
- **Report delivery.** A lane between turns reads `waiting` when its pty has output
  (`transcript-idle-pty.test.ts`); the tailer follows a `continued-in` record to the new transcript;
  an unconfirmed announcement is written at most twice; `ReportsWaitingNotice` on coordinators.
- **Team page** (`lib/team.ts`, `~/.operator/team.json`, `TeamView.tsx`), lane Instructions dialog,
  charters and protocol notes rewritten in plain case (`roster.ts`; old coordinator wording in
  `SUPERSEDED_COORDINATOR_CHARTERS` so stored copies migrate).
- **Design view** (`DesignCanvas.tsx`, `lib/design-board.ts`), also a side-panel tab. **Project Memory
  tab** (`project-memory.ts`, `ProjectMemoryPanel.tsx`). **Rail**: collapsed by default, no vertical
  shift on expand.

Tests on `main` @ 4b8a72d: root 2205 passed, Electron 1045 passed, both typechecks clean.

## Verification state

- Nothing in 0.30.0 has been used in the real app. Screens were checked only in `dev/mock.html` with
  the cached Playwright headless shell.
- First checks after installing:
  1. Dispatch to a lane and confirm it reaches Operator's tools. The MCP server change affects every
     lane; a failure stops dispatches and reports.
  2. `~/.operator/logs/resources.log` exists after a minute and the process fields are filled in.
  3. Lanes running from before the update keep their old MCP server and charter until relaunched.
- Measurements of installed 0.29.0 (10 days up) to compare against: renderer footprint 384–447 MB
  with swings to 750 MB within minutes, peak 2177 MB; main thread about 13 % busy; tree about 9.1 GB
  with 12 lanes. The 30–35 MB/h growth of 0.28.x was not present in 0.29.0.

## Open

1. Read the resource log after a day on 0.30.0: did the renderer's swings flatten, and what is its
   CPU with no lane working. Renderer CPU could not be attributed by function (stripped symbols).
2. The tailer still keeps ended tracks for the life of the process, and a streaming lane resends its
   own 80-message tail each second. Dropping ended tracks changes what an ended tab shows; check in
   the app first.
3. Worker charters still repeat the no-commissioning rule that the protocol note also states.
4. Juan's decisions, not made: the proposed prune of this project's Claude memory index
   (`MEMORY.md`), mantel's `feedback-present-in-html` memory, and whether the Design view stays
   given pen.dev.
5. The 2026-11-10 list below still stands, except item 5's "mcp-serve as node", which shipped.

# Handoff — 2026-11-24 (addendum)

No code changes; `main` is still `5f1f522` and the 2026-11-10 open list below still stands (first:
check renderer RSS on 0.29.0). On 2026-11-17 this session started the Electron dev app on 1420 (CDP
9340, isolated `OPERATOR_DIR` in the session scratchpad); it quit cleanly (exit 0) and is not running.
2026-11-21, asked to clear all worktrees: this repo has none besides the main checkout (no prunable
entries, no `operator/*` branches), so nothing was removed. `~/.operator/worktrees/` holds five
`mantel-*` folders (1c51c0, 48f9c0, 4c3000, 8c6440, e6b280) that belong to the mantel project; left
untouched. Check them for uncommitted or unmerged work before anyone removes them.

# Handoff — 2026-11-17 (addendum)

No code changes since the 2026-11-10 handoff below; `main` is still `3368460` and everything listed
there is still open. This session only started the Electron dev app (`electron/`, `npm run dev`) with
`OPERATOR_ELECTRON_PORT=1420 OPERATOR_CDP_PORT=9340` and an isolated `OPERATOR_DIR` in the session
scratchpad. Vite served 1420 and CDP listened on 9340; the app then quit cleanly (exit 0, quit reaper
dry run, no error), most likely a closed window. It is not running now. Next session: restart it the
same way if a live dev app is needed, then pick up "Open" below (first: check renderer RSS on 0.29.0).

# Handoff — 2026-11-10

`main` = `6136990` (pushed), tagged `electron-v0.29.0`. Release run 42746234626 succeeded on the first attempt; v0.29.0 is published on `juanmnl/operator-releases` (not a draft, six assets), and both update feeds (`latest-mac.yml`, `latest.json` with a signature) serve 0.29.0. Not GUI-verified.

## What shipped in 0.29.0 (release notes: `electron/release-notes/0.29.0.md`)

- **Lifecycle fixes, lane menu, by-hand suspend** (`operator/95b180`, merged @ 844cc57). Right-click a
  lane (rail collapsed or expanded) for Close, Suspend, Lane colour, Restart. ProjectCloseGuard dialog,
  one close toast with Retry, ⌘W arms on mid-turn lanes, Forget blocked while lanes are open.
  Results: `dev/results/lifecycle-fixes-2026-10-24.md` + review r1-r3.
- **Delivery hold on draft + terminal links** (`operator/98a1c0`, merged @ ccd2967). Messages to a lane
  wait while the person has unsent text (DraftHoldNotice pill, "Deliver now"); holds live in main
  (`lane-holds.ts`) and survive a reload. Links stop before trailing punctuation and resolve across
  wrapped rows. Results: `delivery-hold-on-draft-2026-10-24.md`, `terminal-link-punctuation-2026-10-24.md`
  + reviews.
- **Auto-close respects holds, picker P1/P2** (`operator/b8ce80`, merged @ 4f330e0).
- **Renderer leak fix** (`operator/39e340`: 61ad42d + 0ac83f5 + 67b7756, merged @ ddbbfa7). DashboardView
  callbacks read sessions/terminals/projects through refs, so render contexts stop chaining old
  `allSidebarSessions` copies; per-lane sidebar cache; fingerprint instead of the 10 MB
  `projectsSerRef`/`savedSerRef` strings. QA 2 h with live lanes: retained contexts flat at 14 (unfixed
  54 → 77), 0.07-0.08 MB (unfixed 0.75 → 1.10). Review: mergeable. Results:
  `renderer-leak-measurement-2026-10-25.md`, `renderer-leak-live-lanes-2026-10-26.md`,
  `renderer-leak-fix-2026-10-26.md`, `renderer-leak-fix-review-2026-10-26.md`, `renderer-leak-fix-qa-2026-10-26.md`.
- **CI moved to `macos-15`** (b45d472). GitHub retired `macos-14` on 2026-11-02; jobs on it are cancelled
  in 1 s with "The configuration 'macos-14-arm64-us-default' is not supported".

Tests on `main` @ ddbbfa7: root 2146 passed. Electron 1002 passed on the fix branch.

## Verification state

- Nothing in 0.29.0 is GUI-verified. In-app recipes: `lifecycle-fixes-2026-10-24.md` ("In-app checks
  for QA") and `delivery-hold-on-draft-2026-10-24.md`.
- **The leak fix is not proven against the field's 30-35 MB/h.** The lab chain grew only 0.2-0.25 MB/h;
  scaled to 17 lanes about 6 MB/h. Check after a day or two on 0.29.0 (renderer RSS), or take a heap
  snapshot of a long-running real renderer (needs a CDP port on Juan's app, his call).

## Open

1. Leak gaps: callbacks driven by user actions only (layout, theme, grid) can still add chain links;
   QA's fix run had board-task traffic only (no real dispatch/status/assign), and no lane reached the
   80-message cap.
2. Fingerprint costs about 5 ms per `projects` change on the real 10 MB store (`renderer-leak-fix`
   write-up). Cheaper option if it matters: per-project fingerprint cached by tasks/dispatches identity.
3. Not dispatched: a Team-tab launch registers a duplicate project named after the folder; a fresh
   `OPERATOR_DIR` gets mock-bridge session rows; person-initiated closes (⌘W, lane menu, project close)
   don't warn about owed messages (optional, Juan's call).
4. Operator dispatch: twice a dispatch to `code` returned `send` to a lane whose worktree was released;
   it launched fresh only after that lane called `worktree_done`. Reports #2800/#2801 were never
   announced. See memory `project_delivery_brakes_stall`, `project_report_routing_untrustworthy`.
5. Older open items from the 2026-10-20 handoff: crash recovery not verified against a real renderer
   crash; banner polish notes; idle-suspend follow-ups (mcp-serve as node, staggered crash auto-resume,
   tailer ignores `CLAUDE_CONFIG_DIR`, never-turned lanes dropped on relaunch).

## Side work this session (other projects)

- **LiteLLM 1.107.0 incident check (2026-10-24):** nothing found locally or in Juan's 55 GitHub repos.
- **Mantel:** demo redeploy, guide status and an open venue issue are recorded in the Mantel hub note
  (Obsidian vault), not here: this repo is public.
