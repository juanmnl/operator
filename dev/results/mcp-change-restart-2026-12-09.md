# Restart lanes onto changed MCP servers (2026-12-09)

Branch `operator/a96e00`, from local main @ f6518f3. Built from section 6 of
`dev/results/mcp-change-probe-2026-12-09.md` (main checkout, untracked there), with the coordinator's
decisions. Not merged or pushed. Not tried in the running app.

## Result

A lane whose MCP configuration changed since it started now gets the same Restart offer as a lane on
an older Claude Code, in the same places, under the same auto-restart switch and rules.

| Change since spawn | Offer | Auto-restart |
|---|---|---|
| Server added, no approval needed (user, local, approved or `enableAll` project server) | `MCP server x added · Restart` | yes |
| Entry edited (command, args, env, url, headers, a `${VAR}` that expands differently, plugin version or install path) | `MCP server x changed · Restart` | yes |
| Project `.mcp.json` server added, not approved | `MCP server x added, Claude Code will ask to approve it · Restart` | never |
| Removed, disabled, rejected, approval taken back, plugin disabled | `MCP server x removed, still connected in this lane · Restart` | never on its own |
| Plugin enabled | nothing (a running session starts it by itself) | |
| Anything outside the projection | ignored | |

- **Mixed changes:** when an added or edited server comes with a removal, auto-restart takes the lane, and the removal goes with that restart. If any server needs approval, the lane is never restarted automatically.
- **Out of date on both:** a lane behind on the CLI and on MCP restarts once. The new process gets a new version and a new print.

## What changed

**Main**

- `electron/src/main/mcp-config.ts` (new): `computeMcpPrint` builds a map from server name to `{hash, scope, state}`. It reads files only, and takes exactly the inputs in items 1-5.
  - **Item 1:** `.claude.json` `mcpServers`, plus `projects[key]` `{mcpServers, disabledMcpServers, enabledMcpjsonServers, disabledMcpjsonServers}`. The key is the main checkout path, read from the worktree's `.git` file and `commondir`.
  - **Item 2:** `<cwd>/.mcp.json`.
  - **Item 3:** these settings keys: `enabledMcpjsonServers`, `disabledMcpjsonServers`, `enableAllProjectMcpServers`, `enabledPlugins`, `allowedMcpServers` and `deniedMcpServers`. They are read from the managed settings, from both local and project settings (the main checkout's copies too, for a worktree), and from the user settings.
  - **Item 4:** `installed_plugins.json` version 2 entries, the plugin's `.mcp.json` (wrapped or a bare map) and `.claude-plugin/plugin.json`.
  - **Item 5:** `${VAR}` / `${VAR:-default}` expanded in the lane's pty environment, and `${CLAUDE_PLUGIN_ROOT}` in plugin entries.
  - **Config location:** `CLAUDE_CONFIG_DIR`, when set, moves `.claude.json`, `settings.json` and `plugins/` inside it. The probe's lab configs confirm this.
  - **Hash:** HMAC-SHA256 with a per-process key over the sorted JSON of the expanded entry, truncated to 16 hex characters.
  - **No logging:** nothing in this module logs, and a test checks that.
- `McpConfigWatcher`, started beside `ClaudeVersionWatcher` in `index.ts`:
  - stats every input file about once a minute;
  - re-reads a file only when its mtime or size moved;
  - recomputes every lane's print only then, and when the lane set changes;
  - sends `onMcpServers` only when a print changed;
  - `mcpServersNow` returns the last prints to a renderer that reloads.
- `terminals.ts`:
  - a lane keeps its pty env and its plugin layer as `mcpInput`, which scratch shells don't have;
  - new `mcpLane`, `mcpLanes` and `setMcpServers`;
  - `list()` reports `mcpServers` beside `claudeVersion`.
- `ipc.ts` `terminalSpawn`: computes the print after the spawn, bounded by the same 2 s as the version, and returns it with the spawn result.

**Renderer**

- `src/renderer/lib/mcp-update.ts` (new, pure):
  - `diffMcp(spawn, now)` returns `{added, needsApproval, edited, removed}` or null;
  - `mcpAutoRestart`;
  - `laneUpdate`, which combines the CLI and MCP reasons;
  - the label builders.
- `cli-update.ts`:
  - `restartGate` holds the shared rules: not ended, resumable, between turns, nothing queued, not waiting on a usage limit;
  - `restartable` is now `isOutOfDate && restartGate`, the same behaviour as before;
  - `pickAutoRestart` takes a lane that is out of date on the CLI, or one with `mcpAuto`, so it no longer needs an installed version to act.
- DashboardView:
  - tabs carry `mcpServers`, from spawn, restore, reattach and `spawnInPlace`, so a restart refreshes it;
  - `mcpNow` comes from `mcpServersNow` and `onMcpServers`;
  - `restartCandidateOf` sets `mcpAuto`;
  - the auto-restart tick no longer waits for a CLI version;
  - the header chip, the lane menu (⋯ and right-click), the rail project menu and the ⌘K palette all use `laneUpdate`.
- `SessionToolbar`: the chip's title shows the details. `lane-actions.ts`: the restart item takes a label.
- Preferences, section renamed **Claude Code and MCP updates**: the copy now covers MCP changes, and says that servers needing approval and removed servers are only offered. The switch is unchanged and already on by default (f6518f3).
- Types: `McpPrint`, `McpServerPrint`, `McpScope` and `McpServerState` in `src/shared/types.ts`. Updated: `ManagedTerminal.mcpServers`, `env.d.ts`, the API table, and the mock bridge.

## No false restarts

- Either print unknown means no diff:
  - a file that exists but cannot be read or parsed, such as a half-written `.claude.json`, makes the whole print null until its mtime moves again;
  - a relative `CLAUDE_CONFIG_DIR` gives null;
  - a lane spawned before prints existed has none.
- A missing file counts as known and empty.
- A project server that was pending at spawn and is on now is not a change. The lane's own startup dialog most likely approved it.
- Servers that are not on, both at spawn and now, are ignored.
- A plugin server that appears is not a change.
- Both readings use the lane's env from spawn and its plugin layer from spawn, so only file changes move a print.
- A test proves that rewriting unrelated `.claude.json` keys gives the same print and a null diff. It changes `numStartups`, `tipsHistory`, `lastReleaseNotesSeen`, the project's `lastCost` and `lastSessionId`, and adds a server under another project's key. The watcher test shows such a rewrite costs one read of that one file and sends nothing.

## Tests and checks

New tests:

- `electron/src/main/mcp-config.test.ts`, 15 tests. Fixtures are real files in a temp dir, shaped like the probe's:
  - a `.claude.json` with its bookkeeping keys;
  - `.mcp.json` servers `alpha` / `zeta` / `iota`;
  - a `settings.local.json` approval of `zeta`;
  - `installed_plugins.json` version 2 for `p1@mk`;
  - a linked worktree with `.git` and `commondir`.
- `electron/src/main/scratch-shell.test.ts`, +1 test: a lane is read with its env and plugin layer, a scratch shell is not, the print is listed, and an exited lane is dropped.
- `src/renderer/lib/mcp-update.test.ts`, 16 tests:
  - the diff kinds and the "no action" cases;
  - the auto-restart rules, which are the CLI's rules (between turns, one at a time, usage limit, resumable), and a lane with both reasons picked once;
  - the wording;
  - the lane menu label;
  - wiring checks on DashboardView;
  - a check that no code runs `claude mcp list` or `get` (comments, which say not to, are left out).

Checks run:

```
electron: npm run typecheck                -> exit 0
electron: npx vitest run                   -> Test Files 72 passed (72), Tests 1196 passed (1196)
electron: npm run build:main               -> out/main/index.cjs 1.3mb, Done, exit 0
root:     npx tsc --noEmit -p .            -> exit 0
root:     npx vitest run                   -> Test Files 155 passed (155), Tests 2537 passed (2537)
```

`approval-gates.test.ts` passes unchanged.

## Needs the GUI

1. **User-scope add.** While a lane is idle, add a user-scope server from another terminal (`claude mcp add -s user …`). Within about a minute the header should read `MCP server <x> added · Restart`. With auto-restart on, the lane should restart once into the same conversation, and `/mcp` should list the server.
2. **Edited entry.** Change an env value of an approved server in the project `.mcp.json`. The header should show `… changed · Restart`, and auto-restart should take the lane.
3. **Unapproved server.** Add an unapproved server to the project `.mcp.json`. The text should say Claude Code will ask to approve it, and there should be no automatic restart. Click Restart: the approval dialog should appear, and Operator's typing hold should leave it for you to answer.
4. **Removed server.** Delete a server from `.mcp.json`. The header should read `… removed, still connected in this lane`, with no automatic restart. After a click, `/mcp` should no longer list the server.
5. **Plugin enabled.** Enable a plugin: no chip should appear.
6. **Out of date on both.** A lane behind on the CLI with an MCP change should restart once, after which neither chip shows.
7. **No false positives.** An hour of normal work with several lanes, which keep rewriting `~/.claude.json`, should show no MCP chip.
8. **Worktree lane.** A worktree lane should offer a restart when a local-scope server is added under the main checkout.
9. **Every surface.** The lane menu (⋯ and right-click), the rail project menu and ⌘K should show the item with the server names. It should be disabled while the lane works.
10. **Renderer reload.** After ⌘R, a lane's chip should come back. The spawn print comes from main's `list()`.
11. **Long labels.** Check the header chip with three or more servers, and in a narrow window.
12. **Preferences.** Check that the section reads right, and that switching it off stops MCP auto-restarts too.

## Left out, as decided: follow-ups

- **The `/reload-plugins` path** for additions only. It would be a typed command, so it would have to go through the submit queue and the write gate.
- **The Operator own-server binary comparison** (probe item 6): after an Operator update, a lane's `operator` server still runs the old binary.
- **The `failedMcpServers` badge**, from the transcript's `deferred_tools_delta`.

## Also not covered (found while building)

- Changes to Operator's own project layer in `projects.json` (project env vars, the plugin layer in `--settings`) are not detected. Both readings use the lane's values from spawn, and a restart picks up the new values.
- `managed-mcp.json` and claude.ai connectors are not read. They are not in items 1-5, and connectors cannot be seen locally.
- `extraKnownMarketplaces` and `disableClaudeAiConnectors` name no server, so they cannot appear in a per-server map.
- A policy list with an entry by command or URL is not applied, because it cannot be decided by name.
- **A missed case:** a server pending at spawn, approved in that lane's own dialog, then removed from `.mcp.json`. The lane has it, but the spawn print said pending, so the removal is not offered.
- **Unverified assumptions:**
  - scope precedence (local, then project, then user, whole entry) comes from the docs and was not tested;
  - whether 2.1.340 still reads the per-project `enabledMcpjsonServers` copies in `.claude.json` is untested; they are read here.
