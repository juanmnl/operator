# MCP configuration changes under a running Claude Code session (probe, 2026-12-09)

Question from the coordinator: can Operator tell that a lane's effective MCP server set differs from the one it started with, and restart the lane the way it does for a new CLI version (`src/renderer/lib/cli-update.ts`, `electron/src/main/claude-version.ts` on main @ f6518f3).

Installed CLI: 2.1.340. Everything marked **verified** was run on that binary in an isolated lab: scratch `CLAUDE_CONFIG_DIR`, dummy API key, a local mock of `/v1/messages` on port 18745 (not 1420, not 9340), a stdio test server that logs every start, and a PTY driver that reads the screen before each key. Items marked **docs** come from code.claude.com (mcp, managed-mcp pages) or from strings in the binary, and **not tested** means exactly that.

## Short answer

1. A running session does **not** follow MCP configuration. Only three things change it without a restart: `/reload-plugins` (additions and edits), a settings-file change to `enabledPlugins` (plugin additions), and a server's own `tools/list_changed` notice (the tool list of a server already connected).
2. **Removals and disables never reach a running session.** A server deleted from `.mcp.json`, put on `disabledMcpjsonServers`, or whose plugin is disabled stays connected, keeps its tools and keeps working until the process ends.
3. After `--resume`, user, local and plugin additions arrive with no dialog. An unapproved server in a project `.mcp.json` raises a startup dialog whose default is "Continue without using this MCP server".
4. Best signal: a fingerprint of the MCP inputs computed by Operator from files, with the same function at spawn and later. Not `claude mcp list` (it starts every server) and not the session descriptor (it has no MCP field). The transcript's `deferred_tools_delta` records show what the lane really has, but only from its first turn.

## 1. Where servers come from (verified unless marked)

| Source | File and key | Needs approval | Notes |
|---|---|---|---|
| User scope | `~/.claude.json`, top-level `mcpServers` | no | `claude mcp add -s user` wrote it. On this Mac the real file has 1 such entry. |
| Local scope | `~/.claude.json`, `projects["<abs path>"].mcpServers` | no | `claude mcp add -s local`. In a linked worktree the lab resolved the entry stored under the **main checkout's** path (`mcp list` in the worktree showed it connected; `projects` held only the main path). |
| Project | `<root>/.mcp.json`, `mcpServers` | **yes** | A linked worktree reads its own checked-out copy. Committed file: present in the worktree (verified). Untracked file: absent (git semantics, not run). |
| Approval lists | `enabledMcpjsonServers`, `disabledMcpjsonServers`, `enableAllProjectMcpServers` in any settings file | | The startup dialog writes `<project>/.claude/settings.local.json` `{"enabledMcpjsonServers":["zeta"]}` for "Use this MCP server". The approval given in the main checkout also applied in a linked worktree that has no `.claude/` (verified: `mcp list` from the worktree showed it connected). Per-project copies of the same keys exist in the real `~/.claude.json` (older location); whether 2.1.340 still reads them was not tested. |
| Per-project switch | `~/.claude.json`, `projects[path].disabledMcpServers` | | Written by `/mcp` → server → "Disable in this project". Docs say claude.ai connectors and plugin servers use the same key (display name). |
| Plugins | `enabledPlugins` and `extraKnownMarketplaces` in user, project or local settings; installs in `~/.claude/plugins/{installed_plugins.json,known_marketplaces.json,cache/}`; the server definition is the plugin's own `.mcp.json` (docs: or `plugin.json`) | no | Tool names `mcp__plugin_<plugin>_<server>__<tool>`; `/mcp` shows `plugin:<plugin>:<server>`. |
| `--mcp-config` | launch argument, a file or inline JSON | no | Merged with the other sources unless `--strict-mcp-config` (docs). Loaded once. **Not carried over by `--resume`** (verified: a server given only by `--mcp-config` did not start on resume). Operator passes its own `operator` server this way on every spawn (`electron/src/main/terminals.ts:318`, `src/renderer/lib/launch-args.ts:22`). |
| Managed | docs: `/Library/Application Support/ClaudeCode/managed-mcp.json` (macOS), and `managedMcpServers` in managed settings; strings for both and for `CLAUDE_CODE_MANAGED_SETTINGS_PATH` are in the binary | n/a | Neither path exists on this Mac. Not tested. |
| claude.ai connectors | account side, fetched by the CLI | n/a | Cannot be raised in a lab without an account. Disabled by the `disableClaudeAiConnectors` setting or the `ENABLE_CLAUDEAI_MCP_SERVERS` env var (strings in the binary). The real `~/.claude.json` has `claudeAiMcpEverConnected` and `mcpNeedsAuthNoticed`. **A change on claude.ai is visible in no local file.** |
| Precedence | docs: local, then project, then user, then plugin, then connectors; the whole entry wins, no field merge | | Not tested. |
| Variables | `${VAR}` and `${VAR:-default}` in `command`, `args`, `env`, `url`, `headers` | | Verified: `${LABVAR:-dflt}` became `fromenv` when the CLI started with `LABVAR=fromenv`. The **lane's environment decides the effective config**, which includes Operator's per-project env vars. |

## 2. What a running session picks up (all verified, one change at a time)

| Change made while the session runs | Alone, nothing typed | After `/reload-plugins` | After `/mcp` → Reconnect |
|---|---|---|---|
| `.mcp.json`: add a server, approved | not picked up | **started**, tools in the next turn | |
| `.mcp.json`: add a server, not approved | nothing, **no dialog** | nothing, **no dialog**, stays pending | |
| Approval added to settings for a server already in `.mcp.json` | not picked up | **started** | |
| `.mcp.json`: edit an entry (env, args) | not picked up | **restarted with the new entry**; entries that did not change keep their process | the same, for that one server |
| `.mcp.json`: delete a server | stays connected | **stays connected** | |
| `disabledMcpjsonServers` gains a connected server | stays connected | stays connected | |
| User scope add (`claude mcp add -s user` from another process) | not picked up | **started** | |
| Local scope add | not picked up | **started** | |
| Plugin installed and enabled (`enabledPlugins` written by `claude plugin install` in another process) | **started within 2 s, by itself** | | |
| Plugin disabled in settings | stays | stays (message says "0 plugin MCP servers", process still runs) | |
| `--mcp-config` file edited | not picked up | not picked up | |
| Server sends `notifications/tools/list_changed` after its tool list changed | **tool list refreshed**, next turn has the new tool | | |
| `/mcp` → "Disable in this project" (the UI's own action) | | | server stopped; key written to `~/.claude.json` |
| Server process dies | `/mcp` shows ✘; **not restarted** (stdio); next turn drops its tools | | Reconnect restarts it |

Side facts:
- `/reload-plugins` prints `Reloaded: N plugins · N skills · N agents · N hooks · N plugin MCP servers …` and leaves a `system/local_command` record. It works only between turns (it is a typed command) and never raised an approval dialog.
- The `/mcp` dialog sets the session descriptor to `status: waiting` while it is open. Operator already treats an open dialog as a hold.
- The `list_changed` refresh and the plugin hot-add are the only automatic cases.

## 3. After a restart with `--resume`

- Servers from user, local and plugin sources, and approved project servers, all started and their tools were available in the first turn. **No dialog** for any of them, including a plugin enabled for the project by the project's own `.claude/settings.json` (a marketplace plus `enabledPlugins` in a trusted folder installed and started with no prompt; the install side effects land in the config directory's `plugins/` folder). A `git pull` that changes a project's `.claude/settings.json` can therefore add a plugin server with no approval.
- A new, undecided server in the project `.mcp.json` raised: *"New MCP server found in this project: <name>"* with three options, default **"Continue without using this MCP server"**. While it is open there is **no `<pid>.json` descriptor** and **no MCP server is started at all**, not even the user-scope ones; they start after the answer. This is the startup-dialog case Operator already holds (`dev/results/startup-dialog-probe-2026-12-08.md`); Return on the default drops the server for the session and a bare Return from Operator would pick it.
- Resolving it: `enableAllProjectMcpServers: true`, an entry in any `enabledMcpjsonServers`, or an entry in `disabledMcpjsonServers` (rejected, no dialog) all avoid the dialog. Verified with `claude mcp list` status (`Pending approval` versus `Connected`), which reflects the same decision.
- A server removed from the config is gone after the restart (verified: the removed server did not start and the transcript's next delta lists its tools as removed).
- `--mcp-config` entries must be passed again; Operator does.

## 4. Signals for "this lane's effective set differs from the one it started with"

**Session descriptor** `~/.claude/sessions/<pid>.json`: keys are pid, sessionId, cwd, startedAt, procStart, version, peerProtocol, peerFeatures, kind, entrypoint, pidDomain, asksForConvertedSkills, messagingSocketPath, name, nameSource, nameSince, status, updatedAt, statusUpdatedAt. **No MCP field.**

**Transcript**: `attachment` records of type `deferred_tools_delta` carry `addedNames`, `removedNames`, `readdedNames`, `pendingMcpServers` and `failedMcpServers` (`[{name, errorCode, error, willRetry?}]`). MCP tools appear as `mcp__<server>__<tool>`. The first record (after the first prompt) lists the full starting set; later records follow `/reload-plugins`, plugin hot-adds, `list_changed`, crashes (`removedNames` plus an entry in `failedMcpServers`) and, after `--resume`, the difference from the stored history (added/removed names). It reflects the session, not the files, and exists only once the lane has taken a turn. Good for display ("this lane has 7 servers, 1 failed"), not for "would a restart change anything".

**`claude mcp list` / `get`: not safe.** Verified: it starts every approved stdio server (one `START`, `initialize`, `tools/list` per server per call, about 0.3 s), contacts remote servers, and for an OAuth server makes several discovery requests to the server's host. It needs the lane's environment to give the same answer. Do not call it from the main process on a timer.

**Files, and what to ignore.** The real `~/.claude.json` is 240 KB and was rewritten at 12:23:44 and again at 12:23:57 while this probe ran (live lanes update it); its whole-file hash changed between two samples 13 s apart, while a hash of only the MCP keys (below) stayed the same in all four samples over 60 s. So hash a projection, never the file or its mtime.

## 5. Failure cases (verified)

- **Server that fails to start** (exits at once): started twice in 100 ms, then `/mcp` shows ✘; the transcript's `failedMcpServers` lists `{name, errorCode: "CONNECTION_CLOSED", error}`. The session works without it. No dialog, no retry for stdio.
- **OAuth-needing or rejecting server** (a local HTTP endpoint answering 401 with no OAuth metadata): `✘ Failed to connect — Dynamic Client Registration rejected (HTTP 401)`, `failedMcpServers` entry with `willRetry: "on_reach"`. No dialog at startup or on reload. A real OAuth server shows "Needs authentication" (docs); not tested. Restarting does not authenticate it; the user must run `/mcp` in the lane.
- **Server removed while in use**: stays connected and callable until the process exits (section 2). A restart is the only way to take it away, so removing a server for safety reasons needs a restart.
- **Server crash**: no automatic restart for stdio; remote servers retry (docs).
- **Stale tool names after resume**: the conversation history still names tools of servers that no longer start; the model may try them and get an error. Harmless.

## 6. Recommendation

Who builds it: **Code**. The existing pieces map directly: a main-process watcher beside `ClaudeVersionWatcher`, a per-lane value stored at spawn next to `claudeVersion` (`electron/src/main/terminals.ts:105`, `ipc.ts:193`), and the decisions in a pure module next to `cli-update.ts`.

**Fingerprint at spawn** (per lane; a map `serverName → hash(entry)`, not one hash, so the UI can name what changed). Computed by one function, inputs read from files:

1. `~/.claude.json`: `mcpServers`, and for the lane's project key (the **main checkout path** when the lane is a linked worktree, as verified) `mcpServers`, `disabledMcpServers`, and `enabledMcpjsonServers`/`disabledMcpjsonServers` if present.
2. `<lane cwd>/.mcp.json`: `mcpServers`.
3. Settings, keys `enabledMcpjsonServers`, `disabledMcpjsonServers`, `enableAllProjectMcpServers`, `enabledPlugins`, `extraKnownMarketplaces`, `disableClaudeAiConnectors`, `allowedMcpServers`, `deniedMcpServers`, from `~/.claude/settings.json`, `<root>/.claude/settings.json`, `<root>/.claude/settings.local.json` (main checkout's copy as well for a worktree) and the managed settings file if it exists.
4. For each enabled plugin: its entry in `~/.claude/plugins/installed_plugins.json` (version and `installPath`) and the `mcpServers` of the plugin's `.mcp.json`. A plugin update changes the install path.
5. The lane's resolved environment for the variables named as `${VAR}` in any of the entries above (hash of the expanded entry, not of the whole environment).
6. Leave out Operator's own `--mcp-config` entry, but compare it separately with the running binary path: after an Operator update the lane's `operator` server still runs the old binary.

Compare at the same cadence as the version watcher (once a minute, plus on lane idle), by `stat` of the 4 to 6 files and a re-hash only when an mtime moved, hashing the projection so the constant `~/.claude.json` rewrites cost one JSON parse and nothing else.

**What should offer or trigger a restart** (diff of lane's spawn map against now):

| Diff | Action | Why |
|---|---|---|
| Server added, no approval needed (user, local, plugin, approved or `enableAll` project server) | **Offer** restart; auto-restart only if the user turns on the existing auto-restart switch, and only between turns | Lane lacks the server. No dialog on resume. |
| Project `.mcp.json` server added, **not yet approved** | **Offer, with the text "Claude Code will ask to approve it"; never auto** | The restart stops at a startup dialog whose default drops the server; Operator's typing hold already covers it, but the user must answer. |
| Entry edited (command, args, env, url, resolved `${VAR}`) | **Offer** | Lane runs the old definition. |
| Server removed or disabled | **Offer, labelled "still connected in this lane"; never auto** | A running lane keeps it. Needed when the removal is for safety. |
| Plugin enabled or disabled | Enabled: no action (a running session adds it itself within 2 s, verify with the transcript if needed). Disabled: as "removed". | Section 2. |
| Anything outside the projection (other `~/.claude.json` keys, other settings keys) | Ignore | Constant churn. |
| claude.ai connectors changed | Not detectable locally; do nothing | No file changes. |

**Optional lighter path for additions only:** type `/reload-plugins` into an idle lane instead of restarting. Verified to add user, local, approved project and plugin servers without losing the process, and it never raised a dialog. It cannot remove anything, it also reloads agents, skills and hooks, and it is a typed command, so it must go through the submit queue and the write gate. I would build the restart offer first and add this as a second button only if restarts prove costly: a restart means a fresh process and a full context re-read on the next turn (cache cost not measured here).

**Do not** use `claude mcp list` or `claude mcp get`, the descriptor, or `~/.claude.json` mtime or whole-file hash as the signal.

**Show, do not decide:** read the transcript's latest `failedMcpServers` for a "1 MCP server failed" badge; it needs no extra process and is already inside the file Operator tails.

## 7. Not verified

- Managed files, claude.ai connectors, real OAuth "Needs authentication" flow, precedence between scopes, an untracked `.mcp.json` in a worktree, whether 2.1.340 still reads the per-project `enabledMcpjsonServers` copies inside `~/.claude.json`, and prompt-cache cost of a restart.
- The lab used `--name lab-lane` and descriptors under the scratch config; the descriptor and transcript field lists above come from 2.1.340 output, not from documentation.

## 8. Side effects of the probe

- `~/.claude/settings.json` byte-identical before and after (hash compared). The real `~/.claude.json` was read, never written; only key names and hashes were printed.
- No API usage: the mock answered locally; `ANTHROPIC_BASE_URL` pointed at `127.0.0.1:18745`. Ports 1420, 9340 and 9341 not used. Mock, OAuth stand-in and the test servers are stopped; no lab process is left.
- Scratch config folders and the lab repo are under the session scratchpad (`…/scratchpad/mcp-1209/`). Five stale socket files from the killed lab sessions remain in `/tmp/cc-socks/`.
- One `claude --help`-style read of the real `claude mcp` help text; no real `claude mcp` command was run against the real config.
