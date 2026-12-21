# Running Operator lanes on OpenCode, Hermes Agent and Mistral Vibe

2026-12-21, Research lane. Repo read at main @ e691e59. Nothing was installed or launched: `which opencode hermes vibe mistral` finds none of them on this Mac, so no `--version` or `--help` was run either. The repo is unchanged apart from this file.

## 0. Answer in short

1. Operator's Claude Code dependence is wide (26 items in section 1) but concentrated in two places that matter: a machine-readable status file (`~/.claude/sessions/<pid>.json`) and a JSONL transcript. The write gate, the phase display, the "needs you" signals and dispatch delivery all stand on those two. Launch flags, resume, MCP injection and instructions are plain flag mapping and are the cheap part.
2. No per-agent seam exists today. `claude` is a literal in `terminals.ts:296` and `:684`, and `buildArgs` is Claude-only. A seam has to be built first, with Claude as its only implementation. I estimate that at M and it changes no behaviour.
3. Each agent gives Operator a usable status channel without scraping the screen, but a different one:
   - OpenCode V2: an HTTP server with an SSE event stream and a prompt endpoint. The strongest control surface of the three.
   - Hermes Agent and Mistral Vibe: both write the OSC 7501 "Program Status" escape sequence into the pty (`working`, `idle`, `blocked` with kind `permission` or `question`). I confirmed the emitting code in both repos.
4. Recommendation: build the seam, then OpenCode as worker lanes only, after a short isolated spike on three open questions (section 6). Vibe second if a pty-status agent is wanted. Leave Hermes out for now.

What I verified myself and what I did not: section 1 is my own reading of the repo. For the three agents, three research subagents read the official docs and source and reported back. I then re-checked these against the primary sources: latest release tags, dates and licences (GitHub API); Vibe's `--session-id` flag (`vibe/cli-rust/src/cli.rs:56`); OSC 7501 emission in Vibe (`program_status.rs:162`) and Hermes (`ui-tui/src/lib/programStatus.ts:90`); OpenCode's `--session` flag text, its `--dangerously-skip-permissions` alias (`packages/cli/src/commands/commands.ts:55,89`) and the prompt and permission routes in `packages/protocol/openapi.json`. Everything else about the three agents is as reported by the subagents and was not re-read by me. Each item is marked in the tables below.

## 1. What Operator depends on from Claude Code today

Paths are relative to the repo root.

| # | Dependency | What Operator relies on | Where |
|---|---|---|---|
| D1 | Binary and launch line | The pty runs `claude --settings <file> [--append-system-prompt <note>] --mcp-config <json> <args>` through the login shell with `-ilc`. The name `claude` is hard-coded in the prefix and again in the lane list. | `electron/src/main/terminals.ts:296` (prefix), `:327`, `:350`, `:352` (`-ilc` line), `:684` (`command: 'claude'`) |
| D2 | Launch args | `buildArgs`: `--resume <id>` or `--session-id <uuid>`, `--permission-mode` / `--dangerously-skip-permissions`, `--model`, `--effort`, `--allowedTools`, `--name <slug>--<role>`, `--remote-control <name>`, then `-- <prompt>`. The `--` stops a dispatched task from being parsed as an option (security audit 2026-10-01, H3). | `src/renderer/lib/launch-args.ts:44-86`, called from `electron/src/main/ipc.ts:169` |
| D3 | Session id chosen up front | Operator mints the uuid and passes `--session-id`. The same uuid names the transcript file, the descriptor match, the settings file and the saved-session key. A resume reuses it. | `ipc.ts:148-149`, `launch-args.ts:46-48` |
| D4 | Resume | `--resume <id>` for wake from idle suspend, crash relaunch, restart on CLI update, restart on MCP change. `resumeInto` is the conversation the CLI moved to with `/clear` or `/resume`. `hasUserTurn` checks that a file holds a turn `--resume` can open, because `--resume` of a file with no user turn prints "No conversation found" and exits. | `launch-args.ts:34-41`, `transcript.ts:126-147`, `:159`, `electron/src/main/last-run.ts:54` |
| D5 | Per-launch settings | `--settings <file>` merges over the user's global settings at highest precedence. It carries `tui`, `env` (project env vars), `skillOverrides`, `enabledPlugins`, `remoteControlAtStartup`. | `terminals.ts:267-296`, `electron/src/main/session-settings.ts:112` |
| D6 | Instructions | `--append-system-prompt` carries the dev-port note, the CDP-port note and the role's orchestration note (dispatch, report and `worktree_done` protocol). Claude Code also reads CLAUDE.md up the tree, memory, skills and `~/.claude/agents`. | `terminals.ts:327`, `src/renderer/lib/roster.ts:509`, `electron/src/main/lane-instructions.ts`, `agents.ts` |
| D7 | Transcript tail | `~/.claude/projects/<slug>/<uuid>.jsonl`, found by scanning project dirs for the uuid, then followed by byte offset with a held partial line, shrink detection, 8 MB chunks and a 256 MB line cap. No hook, no cooperation from the CLI. | `transcript.ts:109` (`findTranscript`), `:329-334`, `:1498` |
| D8 | Record types | `user` (with `isMeta`, `isSidechain`, `tool_result`), `assistant` (`stop_reason`, `model`, `usage`, `tool_use`), `queue-operation`, `system` (`turn_duration`, `compact_boundary`, "Compacted while idle"), `continued-in`, `attachment`, plus injected turns such as `<system-reminder>` and `<task-notification>`. | `transcript.ts:949-977`, `:1131-1370`, `:242-265` |
| D9 | Phase | `derivePhase(runningTools, lastStopReason, lastWasUserPrompt, compacting, asking)` gives running, waiting, compacting or asking. `turn_duration` ends a turn. | `transcript.ts:203-224`, `:1216-1225` |
| D10 | Session descriptor | `~/.claude/sessions/<pid>.json`: `pid`, `sessionId`, `messagingSocketPath`, `status` (`idle`/`busy`/`waiting`/`shell`), `waitingFor`, `name`, `cwd`, `startedAt`, `kind`. Breaks ties between transcript and pty. Written from CLI 2.1.337. | `electron/src/main/session-bus.ts:16-57`, `:120`, `:217`, `:291`, `transcript.ts:395-417` |
| D11 | Prompts and questions | Approval is descriptor `waitingFor: permission prompt`. A question is an open `AskUserQuestion` tool_use. A startup dialog (trust, `.mcp.json`, bypass warning) is "no descriptor within 10 s". An unknown `waitingFor` is held as a dialog. | `transcript.ts:217-234`, `:1362`, `:1544`, `write-gate.ts:95-107` |
| D12 | Write gate | Before any byte Operator writes, main reads the descriptor synchronously. Only `idle`, `busy`, `shell` pass. `waiting`, unknown status, no descriptor, a shared conversation, or less than 1.5 s since the last `waiting` hold the write. | `write-gate.ts:63`, `:95`, `:152`, `:195` |
| D13 | Submit queue | A message is a bracketed paste plus CR (`ESC[200~ text ESC[201~ \r`), 350 ms apart per terminal, because the TUI swallows a CR that arrives while a paste is being committed. Slash commands are typed, not pasted. Control characters are stripped first. | `src/renderer/lib/submit-queue.ts:27-37`, `lane-tuning.ts:15-30`, `src/shared/control-chars.ts` |
| D14 | Dispatch and reply | (a) Sentinels `OPERATOR-DISPATCH [lane] task` parsed from assistant prose in the transcript and typed into the target pty. (b) `mcp__operator__dispatch` returns an address and the lane then calls Claude Code's `SendMessage` to `uds:/tmp/cc-socks/<pid>.sock`. Operator never speaks the socket. Delivery is confirmed from the `SendMessage` tool_result in the sender's transcript. | `electron/src/main/directives.ts`, `src/renderer/lib/dispatch-bus.ts`, `transcript.ts:88-99`, `src/shared/prompt-kind.ts:24` |
| D15 | Bus names | `--name <project-slug>--<role>[--n]` so lanes are addressable and a lane can be matched to its descriptor. | `src/renderer/lib/bus-name.ts:35-60` |
| D16 | MCP server Operator injects | `--mcp-config` inline JSON pointing at Operator's own binary as plain Node. Tools: `report`, `dispatch`, `reply`, `worktree_done`, `read_report`, `list_reports`, `task_status`. Identity comes from env set at spawn (`OPERATOR_TERMINAL_ID`, `OPERATOR_PROJECT_ID`, `OPERATOR_ROLE_ID`, `OPERATOR_LANE_CWD`, `OPERATOR_APP_PID`). The notes teach the name `mcp__operator__*`. | `launch-args.ts:24-33`, `terminals.ts:350`, `electron/src/main/mcp-serve.ts:200-300`, `:40-80`, `roster.ts:128,158,174,187` |
| D17 | MCP change detection | Reads Claude Code's own config files to see which servers a lane started with and which it would start now. Never calls `claude mcp list`. | `electron/src/main/mcp-config.ts`, `src/renderer/lib/mcp-update.ts:36-135` |
| D18 | CLI version watch | Resolves the `claude` a login shell would run, reads the version from the symlink target or `--version`, offers a restart when a lane is behind. | `electron/src/main/claude-version.ts`, `src/renderer/lib/cli-update.ts` |
| D19 | Usage and cost | Aggregates `~/.claude/projects/**/*.jsonl` and subagent files. Reads `message.usage` and prices from a table copied from the Claude Code binary's catalog, keyed by `claude-*` model ids. An unknown model bills at the Opus rate. | `electron/src/main/usage.ts:11-60`, `:149`, `:230-250` |
| D20 | Plan limits, usage-limit waits | Plan meters come from `claude -p "/usage"` parsed from prose. A lane whose last record is an assistant record with `isApiErrorMessage` and `error: 'rate_limit'` is kept from idle suspend for 24 h. | `electron/src/main/plan-limits.ts`, `transcript.ts:1262-1275`, `src/shared/types.ts:128` |
| D21 | Session id moves | `/clear`, `/resume`, `/branch` and plan-approval-with-clear give the same process a new session id and write no link record, so the tailer and gate follow the descriptor. `/compact` keeps the id. `/background` writes `continued-in`. | `dev/results/in-lane-clear-probe-2026-12-08.md`, `transcript.ts:706-770`, `:983-1000` |
| D22 | Idle suspend and restart | Ends an idle lane's CLI and resumes it later. Refuses while background tasks, a rate-limit wait, a dev server or a question are open. | `src/renderer/lib/idle-suspend.ts`, `cli-update.ts:49-228` |
| D23 | Process detection | Operator recognises its own helper and Claude by command-line text (`--mcp-serve`, `claude --settings`, process name `claude`) when attributing ports and reaping orphans. `terminalKill` reaps the lane's whole process tree. | `electron/src/main/dev-servers.ts:62`, `reap.ts:281`, `port-attribution.ts:101`, `terminals.ts:1031-1040` |
| D24 | Worktrees, dev ports | Agent-neutral. `worktree.ts` has no reference to Claude. Ports go in as `PORT` and `OPERATOR_DEV_PORT` env plus a sentence in the system prompt. | `electron/src/main/worktree.ts`, `port-alloc.ts`, `terminals.ts:296-340`, `mcp-serve.ts:256` |
| D25 | Claude-owned definitions | Subagent library (`~/.claude/agents`), skill overrides, `CLAUDE_CONFIG_DIR` per project. | `agents.ts:12`, `skills.ts`, `lane-instructions.ts`, `ipc.ts:189` |
| D26 | Lane facts in the UI | Context fill, running model, effort, todos (`TodoWrite`), subagents, background tasks, compactions, last tool. | `src/shared/types.ts:71-135`, `transcript.ts:1284-1370` |

What carries the weight: D9 to D12 (status plus gate) and D14 (delivery). Everything depends on Claude Code writing machine-readable state to disk. D1 to D6 and D16 are flag mapping. D24 needs nothing.

Project direction that bounds the options: Operator drives each CLI's own terminal UI and reads its state. It is not a harness, and Chat was removed in 0.21.0. So an adapter keeps the real TUI in the pty. Driving all three agents through ACP (each has an ACP mode: `opencode acp`, `hermes acp`, `vibe-acp`) would give one client for all of them, but it would mean Operator renders the conversation itself, which reverses that direction. I leave it out.

## 2. OpenCode

Canonical repo: github.com/anomalyco/opencode (`sst/opencode` redirects). Latest release v2.6.6, 2026-12-20 (checked via the GitHub API). Licence MIT (checked). V1 is frozen at `opencode-ai@1.19.6` (2026-11-17). V2 is a rewrite (first stable tags 2026-10). Docs at https://opencode.ai/docs/* describe V2 and have a markdown copy per page, e.g. https://opencode.ai/docs/cli/commands.md. V2 changed storage, config keys, the plugin API and removed the `/tui/*` HTTP routes; see https://opencode.ai/docs/migrate-v1. Everything below is V2.6.6 unless stated.

Status column: **S** = flag mapping or already works, **A** = possible with an adapter (new code), **M** = missing, no equivalent. Source marks: (v) I re-checked it, (r) as reported by the research subagent from docs or source, not re-read by me.

| # | Operator dependency | Status | Mapping and notes |
|---|---|---|---|
| D1 | Launch line | S | `opencode [directory] --session <id> --prompt <text> --auto` (r, `packages/cli/src/commands/commands.ts`). The root TUI has no `--model` or `--agent` in V2 (r); set them at session creation. Whether `--prompt` needs `=` when the text starts with `-` is not confirmed; this matters for the `--` protection in D2. |
| D2 | Args: permission mode, model, effort | A | Auto-approve: `--auto` (aliases `--yolo`, `--dangerously-skip-permissions`) (v). Model: `provider/model#variant` at `POST /api/session` (`model`, `agent`, `permissions`, `metadata`) (r). Effort maps to the `#variant`. Per-session rules: `permissions` array on create. |
| D3 | Session id up front | S | `--session <id>`: "Session ID to continue, or to create if it does not exist" (v). The id must match `^ses` (r, `packages/schema/src/session-id.ts`). Operator's own id shape (`[0-9a-f-]{8,64}`, `launch-args.ts:36`) does not fit; it needs an agent-specific form, e.g. `ses_<hex>`. |
| D4 | Resume | S | `--session <id>`; persisted in SQLite (r). Operator's `hasUserTurn` check is Claude-specific. |
| D5 | Per-launch settings | A | `OPENCODE_CONFIG`, `OPENCODE_CONFIG_CONTENT`, `OPENCODE_CONFIG_DIR` are read by the **server** process (r, `server-process.ts:124-139`). With the default shared background service they do not apply to a later launch. They work if Operator starts its own `opencode serve` per lane (topology T2 below). |
| D6 | Instructions | A | `AGENTS.md` natively, with `CLAUDE.md` as per-directory fallback and `~/.claude/CLAUDE.md` for a missing global file (r, https://opencode.ai/docs/instructions.md), so the project's existing instructions carry over. For Operator's note: the `instructions` config array, an experimental per-session endpoint (`PUT /api/experimental/session/{id}/instructions/entries/{key}`), or the first prompt. |
| D7 | Transcript tail | A | Not JSONL. V2 stores sessions in SQLite at `~/.local/share/opencode/opencode.db` (WAL; tables `session_v2`, `session_message`, `session_part`, `event`) (r). Use the API and SSE, not a SQLite tail. V1 JSON files ended at v1.2.0 (2026-02-14). |
| D8 | Record types | A | The equivalent is typed events (109 types in `V2Event`): `session.status`, `session.execution.*`, `session.step.*`, `session.tool.*`, `permission.asked`, `form.created`, `session.usage.updated` (r). Message types: `user`, `assistant`, `system`, `shell`, `compaction`, others. |
| D9 | Phase | A | `GET /api/session/active` (running sessions; unlisted means idle) and SSE `session.status` (`idle`/`busy`/`retry`) (r). Cleaner than Claude's: no pty-quiet heuristic needed. |
| D10 | Descriptor | A | None. The server is the source of truth: `GET /api/event` (SSE, one stream for all sessions, no replay after a disconnect) plus polling `GET /api/permission/request` to recover. Discovery: `opencode service status` and `opencode service get password`; HTTP Basic with user `opencode`; default port 49374 (r). |
| D11 | Prompts and questions | A | `permission.asked` with `{id, sessionID, action, resources, save, metadata, source, message}`; reply `POST /api/session/{id}/permission/{requestID}/reply` with `once`/`always`/`reject` (v for the route, r for the schema). Questions: `form.created`, `GET /api/session/{id}/form`. TUI text: "Permission required", "Allow once", "Always allow", "Reject" (r). |
| D12 | Write gate | A | Better than Claude's: send with `POST /api/session/{id}/prompt` (`delivery: "steer"` or `"queue"`, idempotent on message `id`) (v for the route, r for the body). The API prompt cannot answer a permission dialog by accident, which is the hazard the gate exists for. Not confirmed: that the TUI shows a message sent by another client live. |
| D13 | Submit queue (bracketed paste) | S/A | Not needed if D12 uses the API. If a lane is typed into anyway, paste behaviour of the OpenTUI-based TUI is unknown. |
| D14 | Dispatch and reply | A | No `SendMessage` or bus. Operator delivers itself (API prompt) and the `dispatch` tool's answer must say "delivered by Operator" instead of an address (section 4). Sentinel parsing needs assistant text from message events; leave it out of v1. |
| D15 | Bus names | M | Not needed. Tag with session `metadata` (opaque to OpenCode) and keep the lane map in Operator. |
| D16 | MCP injection | A | `mcp.servers.<name>` with `type: "local"`, `command[]`, `environment` (r, https://opencode.ai/docs/mcp-servers.md). Per launch only through D5. Tool name is `<server>_<tool>` for permissions (r); the model-visible name is not confirmed. Put lane identity in the server's args, not env. |
| D17 | MCP change detection | A | Different files (`opencode.json` layers). `opencode reload` exists. Skip in v1. |
| D18 | Version watch | A | `opencode --version`. Easy; skip in v1. |
| D19 | Usage and cost | A | Provided, no price table needed: per-message `cost` (USD) and `tokens{input,output,reasoning,cache}`, per-session totals, `opencode stats --json` (r). Needs a second source in `usage.ts`. |
| D20 | Plan limits | M | No subscription windows. Provider limits show as `session.status {type:"retry"}` (r); the payload for a hard quota error is not confirmed. |
| D21 | Id moves | A | `/new` creates a new session id (r). No documented link from old to new id (not confirmed). Pre-created session plus `metadata` tag may not survive `/new`; this is one of the spike questions. |
| D22 | Idle suspend | M | No equivalent of "background tasks open" was found. Do not suspend these lanes. |
| D23 | Process detection | A | Process `opencode`. **Risk:** with the shared service, tools (bash, dev servers) run in the service process, not under the lane's pty (r, https://opencode.ai/docs/cli.md: the server "owns sessions, configuration, integrations, permissions, and tool execution"). Tree-based kill, port attribution and the dev-server reaper then miss them. `PORT` also does not reach them unless sent with `PUT /api/session/{id}/environment`. |
| D24 | Worktrees, ports | S | Operator's worktree is just the cwd. OpenCode has its own (`run -w`, `/api/worktree`); do not use it. |
| D25 | Claude-owned defs | M | Not applicable. OpenCode has `.opencode/agents/*.md`. |
| D26 | UI facts | A | Model and tokens from events and the session row. Todos, context fill: not checked. |

Other facts requested:
- Headless/server: `opencode serve`, `opencode --server <url>` (TUI attaches), `opencode acp`, SDKs `@opencode/client` and `@opencode/sdk` (r). `--standalone` starts a private server whose password is passed only over a stdout pipe, so Operator could not reach it (r).
- Mid-session send from another process: yes through the server, `POST /api/session/{id}/prompt` (v route). `POST /api/session/{id}/interrupt`, `/compact`, `/fork` also exist (r).
- Models: built-in `mistral` provider with `MISTRAL_API_KEY` (r). models.dev lists no `devstral-*` model under `mistral`; it needs a custom entry, not confirmed to work. Auth in SQLite; the service does not inherit the shell env, so keys are set with `opencode service set env NAME value` (r).
- Licence MIT. Install `curl -fsSL https://opencode.ai/v2/install | bash`, `npm i -g @opencode/cli`, or `brew install anomalyco/tap/opencode-v2`. `brew install opencode` is probably still V1 (r).
- Churn: storage and part rows changed in v2.4.0 (2026-11-23), a macOS 12 write failure was fixed in v2.4.1, the desktop app moved off Electron in v2.6.0 (2026-12-17), SQLite migrations are forward-only (r). A reader written now needs a version check.

Two server topologies, to be settled by the spike:
- T1, shared service (the default). One server for all lanes, one SSE stream. Config per launch is not possible; tools run outside the lane tree.
- T2, Operator-owned server per lane. Operator starts `opencode serve --port N` with `OPENCODE_PASSWORD`, `OPENCODE_CONFIG_CONTENT` and the lane env as a child in the lane's tree, and starts the TUI with `--server`. Per-launch MCP, instructions and `PORT` work and the tree is intact. Not confirmed: whether several servers on one SQLite file are safe (the schema has execution claims such as `time_suspended`).

## 3. Hermes Agent

The "Hermes" that fits is Nous Research's Hermes Agent: github.com/NousResearch/hermes-agent, docs https://hermes-agent.nousresearch.com/docs. Latest release v1.0.8, 2026-12-20; v1.0.0 was 2026-12-08, daily canaries (checked). The Hermes language models (Hermes 3, 4) are a different thing. No other Hermes coding-agent CLI turned up. Hermes IDE (hermes-hq/hermes-ide, BSL 1.1) is an IDE with terminal management and not a coding agent (r). Three repos named like it appear to be copies of the Nous project (r, not checked).

Licence: MIT per `pyproject.toml` and `LICENSE`. The GitHub API says `NOASSERTION` because the LICENSE file carries an extra fork notice (forks need their own Google OAuth client id) (checked and r).

| # | Operator dependency | Status | Mapping and notes |
|---|---|---|---|
| D1 | Launch line | A | Python agent with a Node/Ink TUI: `hermes --tui --resume <id> --in <dir> -m <model> --provider <p> --yolo` (r, docs `reference/cli-commands.md`). Binaries `hermes`, `hermes-agent`, `hermes-acp`. The classic prompt_toolkit REPL is the default; `--tui` (or `HERMES_TUI=1`) selects Ink. The TUI process is `node --expose-gc …/tui_dist/entry.js` attached by WebSocket to a separate gateway daemon (r, `hermes_cli/main_tui_launch.py:151-189`). Seeding a first prompt: `hermes chat -q "…"` on a TTY (r). |
| D2 | Args | S | `-m`, `--provider`, `--yolo`, `-w/--worktree`, `-p/--profile`, `--ignore-user-config`, `--pass-session-id` (r). Effort: reasoning config, not a flag (not checked). |
| D3 | Session id up front | M | Ids are generated (`20260225_143052_a1b2c3`). Naming by title works only on the classic CLI. `session.create` takes a `request_id`, not an id (r). Workaround (inferred): create over the gateway, read the id, then `--resume <id>`; or read the newest `state.db` row for the cwd. |
| D4 | Resume | S | `--resume <id|title|latest>`, `HERMES_TUI_RESUME=<id>` (r). |
| D5 | Per-launch settings | A | `config.yaml` and `.env` under `HERMES_HOME`. A profile per lane (`-p`) gives a separate home and daemon (r). No `--settings`-style flag. Session options are frozen at creation. |
| D6 | Instructions | A | Context files, first match wins: `.hermes.md`, `AGENTS.override.md`, `AGENTS.md`, `CLAUDE.md`, `.cursorrules` (r, `context-files.md`), so a `CLAUDE.md` is read only when no earlier file exists. No per-launch prompt flag. `HERMES_EPHEMERAL_SYSTEM_PROMPT` is documented but whether the gateway honours it per launch is not confirmed. Use the first prompt or a `.hermes.md` in the worktree (which shows up as an untracked file). |
| D7 | Transcript tail | A | SQLite `~/.hermes/state.db` (WAL), written only by the gateway; read-only opens are supported (r). Tables `sessions` (tokens, `estimated_cost_usd`, `cwd`, `git_branch`) and `messages` (`role`, `tool_calls` JSON, `timestamp`). Also gateway RPC `session.transcript`, `session.events.since`. |
| D8 | Record types | A | Different shape; not worth mapping in v1. |
| D9 | Phase | A | OSC 7501 written to the pty: `ESC ] 7501 ; state=<idle|working|blocked|done|error> : app=hermes [: kind=permission|question|auth] [: msg=<base64>] ESC \`. Default on (`display.program_status: true`) (r; emitting code checked at `ui-tui/src/lib/programStatus.ts`). Operator already sees the pty stream in main. |
| D10 | Descriptor | A | None. OSC 7501 replaces it. Gateway `session.active_list` and `approval.pending` exist; whether they give a reliable state to another client is not confirmed. |
| D11 | Prompts | A | `blocked` with `kind=permission` carries the command in `msg`. Prompt text: the security doc shows `[o]nce | [s]ession | [a]lways | [d]eny`; the gateway doc says `/approve ID once|deny`. The two docs disagree, so the live text must be observed (r). TUI uses a modal panel. |
| D12 | Write gate | A | Gate on OSC 7501 state, type into the pty. **Hazard:** `display.busy_input_mode` defaults to `interrupt`, so text typed while a turn runs interrupts it (r). A lane would need `queue` set in its profile. Alternative: a second WebSocket client calling `prompt.submit` or `session.steer` on the live session (documented, not exercised). |
| D13 | Submit queue | A | Paste behaviour of the Ink TUI unknown. |
| D14 | Dispatch and reply | A | Operator-delivered, as for OpenCode. |
| D15 | Bus names | M | Not needed. |
| D16 | MCP injection | A | `mcp_servers:` in `config.yaml`; no per-launch flag and no MCP field on `session.create`. Per session only through ACP `session/new` `mcpServers` or a profile per lane (r). Tool names `mcp_<server>_<tool>`. The gateway resolves `${ENV}`, so the lane's env may not reach it (not confirmed). Hermes can also run as an MCP server (`hermes mcp-serve`) but that exposes messaging, not the coding session (r). |
| D17 | MCP change | A | `/reload mcp`. Skip. |
| D18 | Version watch | A | `hermes --version`. Skip. |
| D19 | Usage and cost | A | Rows in `sessions` and `session_model_usage`; `hermes -z --usage-file` (r). |
| D20 | Plan limits | M | `hermes usage --json` covers some providers (openai-codex, anthropic, openrouter). Retries honour `Retry-After` up to 600 s (r). |
| D21 | Id moves | A | `/new` and `/clear` give a new id. Compaction is in place on the same id by default (`compression.in_place: true`). |
| D22 | Idle suspend | M | No signal for background work. Do not suspend. |
| D23 | Process detection | A | Several processes (Python launcher, Node TUI, a gateway daemon). The daemon owns the session, so tool subprocesses probably sit outside the lane's tree (inferred, not checked). |
| D24 | Worktrees, ports | S | Operator's worktree is the cwd. Hermes has `-w`; do not use. |
| D25 | Claude-owned defs | M | Not applicable. `hermes import-agent claude-code` can migrate `~/.claude` (r). |
| D26 | UI facts | A | Model, tokens, cost from `sessions`. |

Other facts: ACP (`hermes acp`), a JSON-RPC WebSocket gateway at `/api/ws`, an OpenAI-compatible API server, `--format stream-json` for one-shot runs (r). Providers include Nous Portal, OpenRouter, Anthropic, Gemini, Bedrock, Ollama and any OpenAI-compatible endpoint. There is no native Mistral entry; use a custom endpoint `https://api.mistral.ai/v1` (r). Maturity: about 275,000 stars, release every 1 to 3 days, v1.0.8 admits waived failing CI shards (r). Operator's use of it would also be unusual: most of Hermes (messaging gateway, cron, kanban, memory) overlaps nothing Operator does.

## 4. Mistral Vibe

Product and repo: github.com/mistralai/mistral-vibe, command `vibe`, docs https://docs.mistral.ai/vibe/code/overview. Latest v3.2.7, 2026-12-18; 3.2.0 to 3.2.7 shipped 12-01 to 12-18; licence Apache-2.0; pull requests are not accepted (checked, r). Not renamed. I found no "Mistral Code" content on the pages the subagent read.

Important correction to older write-ups: since 3.0.0 (2026-10-15) `vibe` execs a Rust binary `vibe-rs` (Ratatui) that talks JSON-RPC over stdio to a Python `vibe-app-server`. The old Textual TUI and `~/.vibe/logs/session/*.json` description is stale (r, ADR `docs/adr/0016-rust-cli-delivery-surface.md`).

| # | Operator dependency | Status | Mapping and notes |
|---|---|---|---|
| D1 | Launch line | S | `vibe [prompt] --workdir <dir> --session-id <uuid> --agent <name> --model <alias> --approval-policy <p> --trust` (v for `--session-id`, r for the rest, `vibe/cli-rust/src/cli.rs`). Install `curl -LsSf https://mistral.ai/vibe/install.sh | bash` or `uv tool install mistral-vibe` (r). Process name on macOS (`vibe` or `vibe-rs`) is not confirmed. |
| D2 | Args | S | `--approval-policy ask|accept-edits|smart-approve|auto-approve`, `--auto-approve`/`--yolo`, `--thinking`, `--max-price`, `--max-turns`, `--enabled-tools` (r). Whether `--` ends options before a positional prompt is not confirmed (the CLI is a clap parser, so probably). |
| D3 | Session id up front | S | `--session-id <UUID>`: the launcher picks the id; refused when a saved session already has it; conflicts with `-c` and `--resume` (v, `cli.rs:56`). This matches Claude's model and Operator's uuid. |
| D4 | Resume | S | `--resume <id>`; `-c` continues "this terminal's last session in this folder" (r). |
| D5 | Per-launch settings | A | No settings flag. Options: `VIBE_HOME` (isolated home with its own `config.toml`), a trusted project `.vibe/config.toml`, env overrides `VIBE_<KEY>` with `__` for nesting (r). Whether nested keys such as MCP servers can be set by env is not confirmed. |
| D6 | Instructions | A | `AGENTS.md` (home and every parent up to the trusted root); no `CLAUDE.md` loading found (r). `--system-prompt-file` replaces Vibe's own system prompt and the agent's instructions, so it is a poor fit for an appended note; an agent profile `~/.vibe/agents/<name>.toml` or `./.vibe/agents/` with `instructions` fits better (r). Or the first prompt. |
| D7 | Transcript tail | M | Journal under `~/.vibe/logs/session/` (`meta.json`, `tool-calls.jsonl`, `logs/*.jsonl`), described by the ADRs as "runtime-private durable state"; field names and which layout 3.2.7 writes are not confirmed (r). Do not tail it. |
| D8 | Record types | M | As D7. |
| D9 | Phase | A | OSC 7501 from `vibe-rs`: `state=idle|working|done|error|blocked:kind=permission|blocked:kind=question` (v, `program_status.rs:162`). Emitted only when the terminal is a VT terminal and terminal titles/notifications are on (default true) (r); whether Operator's `TERM_PROGRAM=iTerm.app` environment satisfies the VT test is not confirmed. Also a `notification` hook (below). |
| D10 | Descriptor | A | None. Hooks (`hooks.toml`, events `session_start`, `notification`, `session_end`, ...) run a command with JSON on stdin including `session_id` and `transcript_path` (r, https://docs.mistral.ai/vibe/code/cli/hooks). Applies to new sessions, config in `./.vibe/hooks.toml` (trusted) or `~/.vibe`. |
| D11 | Prompts | A | `blocked:kind=permission` and `kind=question` (v for the encoding). Prompt: "Allow once / Allow for remainder of this session / Always allow / Deny", keys `1`-`4`, `y`, `n`, Esc (r). A folder-trust dialog appears before the session starts; `--trust` skips it. |
| D12 | Write gate | A | Gate on OSC 7501 state and type into the pty. There is no side channel: each TUI has a private stdio app-server, and the experimental shared server refuses writes from non-holders with `held_by_another_connection` (r). Typing while busy queues the prompt; an empty Enter steers the oldest queued prompt into the running turn (3.2.6) (r). |
| D13 | Submit queue | A | Ratatui paste handling unknown. |
| D14 | Dispatch and reply | A | Operator-delivered via the pty. |
| D15 | Bus names | M | Not needed. |
| D16 | MCP injection | A | `[[mcp_servers]]` in `config.toml`, transports `stdio`, `http`, `streamable-http`; tool names `{server}_{tool}`; no `--mcp-config`. Per lane through a project `.vibe/config.toml` (untracked file in the worktree, needs trust) or `VIBE_HOME` (r). Subagents cannot use MCP tools (r). |
| D17 | MCP change | A | Skip. |
| D18 | Version watch | A | `vibe --check-upgrade`, `vibe update`. Skip. |
| D19 | Usage and cost | M | Interactive: `/status`, `/usage`, footer gauge. Headless: `--output-dir` writes `export.json` with usage and cost (r). Token fields in the journal are not confirmed. No cost source Operator can read from an interactive lane yet. |
| D20 | Plan limits | M | `/usage` shows plan usage (3.2.5), interactive only. Free plan has "only Vibe usage"; Pro and Team have Vibe and API allowances (r); quota numbers not confirmed. |
| D21 | Id moves | A | `/clear` (alias `/new`) starts a new conversation; whether the id changes is not confirmed. Compaction keeps the id (ADR 0006). |
| D22 | Idle suspend | M | No background-task signal found. Do not suspend. |
| D23 | Process detection | A | `vibe` execs `vibe-rs`; the Python `vibe-app-server` is a child. Tools run in that child, so they stay in the lane's tree (inferred from the architecture, not checked). |
| D24 | Worktrees, ports | S | Operator's worktree is the cwd. `--worktree` exists; do not use. |
| D25 | Claude-owned defs | M | Not applicable (`.vibe/agents`, `.vibe/skills`). |
| D26 | UI facts | M | None from the pty beyond phase. |

Other facts: programmatic mode `-p` with `--output text|json|streaming`, exit codes 0 to 4 (r). ACP via `vibe-acp` (Zed, JetBrains) (r). `vibe-app-server` is JSON-RPC 2.0 over stdio, protocol version 1, with no stability promise confirmed. Default model is Mistral Large 4; Devstral 2 and Devstral Small 2 launched 2025-12-09 at $0.40/$2.00 and $0.10/$0.30 per million tokens (r, https://mistral.ai/news/devstral-2-vibe-cli/). Custom providers: `[[providers]]` with `api_style` `openai`, `openai-responses`, `anthropic`, so a local llama.cpp or Ollama endpoint works (r). Telemetry is on by default.

### Mistral models through other CLIs

- **OpenCode**: built-in `mistral` provider (`MISTRAL_API_KEY`, `@ai-sdk/mistral`) with `mistral-large-latest`, `mistral-medium-latest`, `codestral-latest`, `magistral-medium-latest`, `ministral-*` (r, https://models.dev/api.json). No `devstral-*` under that provider at fetch time. What it gives: OpenCode's HTTP API, permissions and MCP with Mistral models, and one adapter that also reaches every other provider. What it does not give: Vibe's own features (hooks, agent profiles, `/goal`) and, probably, the Vibe plan allowance, since OpenCode would bill the API key (inferred; Mistral's plan page says Vibe and API are separate allowances).
- Goose, Aider and Continue document Mistral keys or a provider entry (r). Codex CLI and Crush: not confirmed. None of them is relevant unless Operator supports that CLI.
- Claude Code through a gateway: the subagent quotes Anthropic's LLM-gateway page as saying Claude Code does not support routing to non-Claude models through any gateway (https://code.claude.com/docs/en/llm-gateway, not re-read by me). I treat it as unsupported.

## 5. Where the adapter goes and what the first version covers

### The seam

Today the Claude specifics sit in six places. The adapter replaces each with a call through an interface:

| Seam (current code) | Becomes |
|---|---|
| `terminals.ts` `buildCommand` (`:267-352`) and `launch-args.ts` `buildArgs` | `adapter.buildLaunch()` |
| `ipc.ts` `terminalSpawn` (`:140-215`): picks the uuid, calls `d.transcript.register` | choose adapter by launch option `agent`; `adapter.observe()` instead of `register` |
| `transcript.ts` `Transcript`/`Track` (tailer, `descriptorPhase`) | the Claude `observe()` implementation, unchanged |
| `write-gate.ts` `createSubmitWriter` (`GateLane`, `readLaneDescriptorSync`, `gateVerdict`) | `adapter.gate()` / `adapter.deliver()`; `gateVerdict` is already a pure function over a status value, so it generalises |
| `roster.ts` `orchestrationNote` (`:128`, `:158`, `:174`, `:187`) with literal `mcp__operator__*` | `adapter.toolName('report')` |
| `dev-servers.ts:62`, `reap.ts`, `port-attribution.ts`, `terminals.ts:684` | `adapter.processMatchers`, `adapter.command` |

### Interface

```ts
type AgentId = 'claude' | 'opencode' | 'hermes' | 'vibe'

type LaneState = {
  phase: 'starting' | 'running' | 'waiting' | 'asking' | 'approval' | 'compacting' | 'ended'
  waitingFor?: string           // 'permission' | 'question' | 'auth' | text from the agent
  sessionId?: string            // the id the lane is on now (follows /new, /clear)
  model?: string
  costUsd?: number              // reported by the agent; no price table
  tokens?: { input: number; output: number; cacheRead?: number; cacheWrite?: number }
  contextTokens?: number
}

interface AgentAdapter {
  id: AgentId
  caps: {
    chooseSessionId: boolean          // claude, vibe, opencode: yes; hermes: no
    perLaunchMcp: boolean             // claude: flag; opencode: only with own server; hermes, vibe: no
    perLaunchInstructions: boolean    // claude: flag; others: first prompt
    status: 'descriptor' | 'osc7501' | 'http-sse'
    sendWithoutTyping: boolean        // opencode, hermes (gateway): yes
    transcriptContent: boolean        // only claude in v1
  }
  resolve(env: NodeJS.ProcessEnv): Promise<{ path: string; version: string | null }>
  buildLaunch(o: LaunchInput): Promise<{ argv: string[]; env: Record<string, string>; files: { path: string; content: string }[]; sessionId: string }>
  observe(lane: LaneRef, emit: (s: LaneState) => void): { dispose(): void }
  gate(lane: LaneRef): { ok: true } | { ok: false; reason: GateRefusal }   // synchronous, from the last LaneState
  deliver(lane: LaneRef, text: string, kind: 'message' | 'typed'): 'written' | { held: GateRefusal } | 'gone'
  toolName(op: 'report' | 'task_status' | 'worktree_done' | 'dispatch' | 'reply'): string
  processMatchers: RegExp[]
}
```

`AgentSession` fields beyond `phase`, `status` and `runningModel` are already optional in `src/shared/types.ts:71-135`, so a status-only observer fills a few fields and leaves `activity`, `messages` and `todos` empty.

The rule in `write-gate.ts` header holds for every adapter: "when Operator cannot tell, it holds". An adapter whose status source is missing or stale returns held, never ok.

### Minimum first version (any agent)

1. Launch and resume, with the agent chosen per role like model and effort are today.
2. Operator's note and the agent's own tool names, delivered through the first prompt unless the agent has a flag.
3. MCP `report`, `task_status`, `worktree_done`: identity passed in the server's args, not env.
4. Permission mode mapped (`--auto`, `--yolo`, `--approval-policy`).
5. Status to phase and gate: running, waiting, asking, approval. Drives the rail dot, the needs-you notification and the write gate.
6. Operator-delivered dispatch to the lane: change `dispatch-bus.ts`'s outcome so `send` can mean "Operator typed or posted it". Today `send` returns an address the lane must pass to `SendMessage` (`dispatch-bus.ts`, the `DispatchVerdict` type), which no other agent can do.
7. Kill and reap that cover the agent's real process tree.

Left out of v1 on purpose: transcript content (narration, activity, todos), the usage dashboard and plan limits, sentinel parsing, `SendMessage` and bus names, `/model` and `/effort` chips, idle suspend (no background-task signal), CLI version watch, MCP change restarts, remote control, the skills and agents library, and the coordinator role. A coordinator needs `dispatch`, `reply`, sentinel parsing and delivery confirmation; a worker needs `report`, `task_status` and `worktree_done`. So v1 lanes on other agents are workers. A Claude coordinator can dispatch to them.

Also needed in v1: an `agent` field on the saved-session and launch records (`sessions.json`, `last-run.json`), since both store `claudeSessionId` today.

## 6. Effort and risks

Estimates are my judgement from reading the code, in S, M, L (S about a day, M a few days, L about a week or more of Code-lane work including Review). They are not measured.

| Piece | Effort | Main risks |
|---|---|---|
| The seam, Claude only, no behaviour change | M | Touches spawn, tailer registration, gate, notes, dispatch outcome, saved-session schema. Pure refactor, covered by the existing electron and renderer test suites. Risk is regressions in the gate and tailer, which exist for hard-won reasons (reviews 2026-12-07 to 12-17). |
| OSC 7501 parser in main (shared by Hermes and Vibe) | S | Reading a pty escape that Operator's batcher may split; the 7501 spec (superlogical.com) was not fetched. |
| OpenCode adapter | L | V2 only 2.5 months old with storage and API changes through 2.6.x; server topology (tools outside the lane tree under T1; T2 untested); API prompt shown in the TUI unconfirmed; session id on `/new` unconfirmed; Basic-auth discovery of the shared service; model-visible MCP tool name unconfirmed. |
| Vibe adapter | M | `--session-id` and OSC 7501 make it close to Claude's model. Risks: no per-launch MCP flag (project `.vibe/config.toml` plus trust, or `VIBE_HOME`), pty-only input, eight releases in 18 days, protocol and journal not stable, OSC 7501 gating on terminal detection, Mistral-only models. |
| Hermes adapter | M | Session id not choosable; gateway daemon owns the session and probably the tools; `busy_input_mode: interrupt` default makes typing unsafe unless changed per profile; no per-launch MCP or instructions; approval-prompt docs disagree; v1.0 released 12-08 with daily canaries. |

Risks that apply to all three:
- Operator-delivered dispatch changes the delivery path that earlier audits worked on (`dev/results/agent-comms-audit-2026-09-14.md`, delivery brakes). The brakes are keyed per role id and must still apply.
- None of this is observable without running the agents. Several items in section 7 can only be settled by launching them.
- Each agent changes faster than Claude Code's descriptor format has. A version check per adapter is needed, as `DESCRIPTOR_MIN_CLI` does for Claude.

## 7. Recommendation

1. Do the seam first, as its own change with Claude as the only adapter. It has value on its own, because the hard-coded `claude` literals are the main thing blocking any second agent. Owner: Code, Review after.
2. Then OpenCode, as worker lanes only, preceded by a short isolated spike. Reasons by daily use:
   - One adapter reaches every provider (including Mistral models, local models and other vendors' APIs), which is the practical gain when a Claude plan limit is reached or a different model family is wanted on a Review lane.
   - It has the only control surface that removes pty typing altogether (prompt, interrupt and permission reply over HTTP), so the gate is stronger than for the other two.
   - MIT licence, and it reads `CLAUDE.md`, so a project's instructions carry over.
3. Vibe next only if a Mistral subscription's Vibe allowance is the reason to run it; it is the cheaper adapter and shares the OSC 7501 parser with Hermes. Leave Hermes out for now: no choosable session id, session and tools owned by a daemon, unsafe default for typed input, and most of its features overlap nothing in Operator.
4. Leave out of every first version what section 5 lists.

Spike before the OpenCode build (scratch XDG and `OPENCODE_*` directories, a dummy or throwaway key, nothing written to the user's real config; the same approach as `reference_isolated_claude_tui_lab`). It needs the user's go-ahead because it installs and launches a binary on this Mac. Questions it settles:
1. Is a per-lane `opencode serve` (T2) next to or instead of the shared service safe on one SQLite file, and do tools then run in the lane's tree?
2. Does the TUI show a prompt posted to `/api/session/{id}/prompt` live, and does `/new` leave any link from the old session id to the new one?
3. What is the model-visible name of an MCP tool, and does `--prompt` accept text starting with `-`?

Each of these changes the design, so I would not start the OpenCode build before they are answered.

Proposed owner for step 1: Code (coordinator decides).

## 8. Could not confirm

- Nothing about the three agents was observed running. No flag, event or prompt text was exercised.
- OpenCode: live TUI rendering of an API-posted prompt; what publishes the `tui.*` events; safety of several servers on one SQLite file; devstral on the direct Mistral API; the retry event for a hard quota error; the shared service's process arguments; the model-visible MCP tool name; a live URL for the V1 docs.
- Hermes: per-launch MCP; a launcher-chosen session id; whether the gateway reads `HERMES_EPHEMERAL_SYSTEM_PROMPT`; the live approval prompt text; reliability of `session.active_list`; behaviour of several lanes on one daemon; process names; where tools run.
- Vibe: macOS process name; the wheel's macOS arm64 tag; journal field names and layout; the `--output streaming` line schema; whether `/clear` changes the session id; a per-launch MCP override; whether Operator's pty meets the VT test for OSC 7501; plan quota numbers; stability of `vibe-app-server`.
- Operator: whether Operator's batcher passes OSC 7501 through unsplit; the paste behaviour of all three TUIs (D13).

## 9. Sources

Repo (all read at e691e59): `electron/src/main/{terminals,ipc,transcript,session-bus,write-gate,mcp-serve,mcp-config,usage,plan-limits,claude-version,dev-servers,reap,port-attribution,directives,agents,lane-instructions,session-settings}.ts`, `src/renderer/lib/{launch-args,submit-queue,dispatch-bus,bus-name,roster,cli-update,idle-suspend,lane-tuning}.ts`, `src/shared/{prompt-kind,types}.ts`, `dev/results/in-lane-clear-probe-2026-12-08.md`, `dev/results/t3-code-review-2026-12-07.md`.

OpenCode: https://github.com/anomalyco/opencode (v2.6.6; `packages/cli/src/commands/commands.ts`, `packages/protocol/openapi.json`, `packages/core/src/session/sql.ts`, `CHANGELOG.md`), https://opencode.ai/docs/cli.md, https://opencode.ai/docs/cli/commands.md, https://opencode.ai/docs/mcp-servers.md, https://opencode.ai/docs/instructions.md, https://opencode.ai/docs/permissions.md, https://opencode.ai/docs/migrate-v1, https://opencode.ai/docs/build/client.md, https://opencode.ai/docs/build/plugins/server.md, https://models.dev/api.json.

Hermes: https://github.com/NousResearch/hermes-agent (v1.0.8; `pyproject.toml`, `hermes_cli/main_tui_launch.py`, `ui-tui/src/lib/programStatus.ts`, `gateway/session_policy.py`), docs https://hermes-agent.nousresearch.com/docs (docs source in the repo under `apps/docs/content/en/`: `reference/cli-commands.md`, `developer-guide/session-storage.md`, `developer-guide/programmatic-integration.md`, `user-guide/security.md`, `user-guide/features/context-files.md`, `user-guide/features/mcp.md`, `user-guide/configuration.mdx`).

Vibe: https://github.com/mistralai/mistral-vibe (v3.2.7; `vibe/cli-rust/src/cli.rs`, `vibe/cli-rust/src/program_status.rs`, `docs/adr/0016-rust-cli-delivery-surface.md`, `docs/programmatic-mode.md`, `docs/reference/app-server-protocol.md`), https://docs.mistral.ai/vibe/code/overview, https://docs.mistral.ai/vibe/code/cli/mcp-servers, https://docs.mistral.ai/vibe/code/cli/hooks, https://docs.mistral.ai/vibe/code/cli/configuration-reference, https://docs.mistral.ai/vibe/code/safety-approvals-permissions, https://docs.mistral.ai/admin/billing-usage/subscriptions, https://mistral.ai/news/devstral-2-vibe-cli/.
