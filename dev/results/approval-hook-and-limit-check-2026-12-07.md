# "Waiting for approval" state and usage limits: checks against Claude Code 2.1.337

2026-12-07, Research. Installed version: `claude --version` → `2.1.337`. No repo code changed.

Evidence labels: **probed** (observed in a live scripted session), **docs** (code.claude.com),
**binary** (strings in `~/.local/share/claude/versions/2.1.337`), **source** (Operator code read),
**inferred** (reasoned, not observed).

## Recommendations

1. **Build the approval state from Claude Code's session status, not from a hook.** Each live
   session publishes `status` and `waitingFor`. Operator already reads those files
   (`electron/src/main/session-bus.ts`). No settings change, no hook script, no new IPC. About 1 day.
2. **Add a usage-limit guard to idle suspend.** Without it, a lane waiting for a limit reset is
   ended after 30 quiet minutes and does not continue. About 0.25–0.5 day.

This replaces item 3 of `t3-code-review-2026-12-07.md`, which proposed a `PermissionRequest` hook.

## Check 1: permission prompts

### The signal to use

| Fact | Evidence |
|---|---|
| `status` is `busy`, `waiting` or `idle`. `waitingFor` is `permission prompt`, `input needed`, `sandbox request`, `worker request` or `dialog open` | docs (agent-view, "List sessions as JSON"), documented as fields of `claude agents --json`, "the supported way to read session state from outside Claude Code" |
| The same two fields are in `~/.claude/sessions/<pid>.json` | probed |
| `waiting` appears when the prompt opens (within about 20 ms of the `PermissionRequest` hook) | probed |
| After approval it returns to `busy` within about 80 ms, before the tool finishes | probed |
| After a denial (Esc) it returns to `idle` within about 160 ms | probed |
| Two queued prompts show `waiting` → `busy` → `waiting` → `busy` | probed |
| `claude agents --json` shows `waiting` / `permission prompt` during an open prompt and takes about 90 ms to run | probed |
| The file also carries `status: "shell"`, which the docs do not list | seen in live files |

The files are not documented as an interface; the command is. I recommend reading the files
because Operator already depends on them and reading costs nearly nothing. If a CLI update changes
the file, `claude agents --json` gives the same fields.

### Why not a hook

- No hook fires when you approve. `PostToolUse` fires when the tool **finishes**: an 8-second
  command left 8 seconds with no signal (probed). A long build would read "waiting for approval"
  for its whole run.
- No hook fired at all when a dialog was denied: no `PostToolUse`, `PostToolUseFailure`,
  `PermissionDenied` or `Stop` (probed; docs agree that `PermissionDenied` is for the auto-mode
  classifier only).
- `PermissionRequest` has no `tool_use_id` (probed, docs), so clearing cannot be matched to a call.

### Transcript

The assistant `tool_use` record is on disk while the prompt is open. **Nothing marks that a prompt
is showing**, and approval writes nothing until the tool result (probed). A denial writes a
`tool_result` ("The user doesn't want to proceed…"). The tailer alone cannot derive this state.

### Hook facts (answers to the brief)

- **Event:** `PermissionRequest`, fired as the dialog appears (probed, docs). `Notification` with
  `permission_prompt` fires 6 seconds later (probed).
- **Payload:** `session_id`, `transcript_path`, `cwd`, `permission_mode`, `hook_event_name`,
  `tool_name`, `tool_input`, `permission_suggestions`, `prompt_id`, `scratchpad_dir`, `effort`;
  one line of JSON on stdin. The hook inherits the lane environment, so `OPERATOR_TERMINAL_ID` is
  available (probed with a dummy value).
- **Non-blocking:** `"async": true` on a command hook (docs; probed, the dialog was not delayed).
- **Merge:** hooks from `--settings`, `.claude/settings.json` and `.claude/settings.local.json`
  all ran for the same request (probed). Merging with user-level hooks is documented ("Hook
  entries merge across settings levels"); not probed, and your user settings define no hooks.

Where it fired (probed; "no prompt" means the call was allowed without asking, so nothing fired):

| Tool | default | acceptEdits | auto | plan |
|---|---|---|---|---|
| Bash | fired | fired (`python3`); no prompt for `touch` | fired with an `ask` rule; no prompt for `touch` | no prompt |
| Write / Edit | fired (both) | no prompt (Write) | not probed | plan-file write: no prompt |
| MCP tool | fired | fired | not probed | not probed |
| AskUserQuestion | fired | not probed | fired | fired |
| ExitPlanMode | | | | fired |

Not probed: sandbox and worker requests, MCP elicitation, a subagent's prompt, the fullscreen TUI,
answering from Remote Control. The descriptor is per process, so I expect all of them to show
(inferred).

### What Code should build

1. `session-bus.ts`: add `waitingFor?: string` to `BusSession` and parse it.
2. `transcript.ts`, in `tick()` (about line 1066): call `readBusSessions()` once per tick and match
   each track on `continuedIn ?? sessionId`. Apply the result **after** the pty-activity override,
   since the dialog redraws:
   - `permission prompt`, `sandbox request`, `worker request` → new phase `approval`
   - `input needed` → `asking`
   - `dialog open` → keep the derived phase, but mark the lane as not safe to type into
   - no descriptor, or anything else → today's behaviour
3. Add `approval` to `SessionPhase` (`src/shared/types.ts:19`) and check every consumer:

| Place | Needed |
|---|---|
| `DashboardView.tsx:703` `submitQueue.busy` | **Must include `approval`.** Otherwise queued text plus Return is typed into the dialog, and Return selects "Yes" |
| `task-lifecycle.ts:131`, `lane-lifecycle.ts:81` `BUSY` | Include it. Otherwise `running → approval` marks the task done |
| `quit.ts:23`, `quit-guard.ts:135`, `project-shelf.ts:80`, `ProjectRail.tsx:1676` | Treat as a live lane that needs you |
| `tray-anim.ts:29`, `DashboardView.tsx:5555` and `:5584` (notify, chime) | Treat like `asking` |
| `idle-suspend.ts:95`, `comms.ts:242` | No change: `approval` is not between turns, so it is already excluded |

Today a permission prompt reads `running`, so the two typing gates already hold. Adding the phase
without row 1 would remove that protection.

**Fallback if a hook is wanted later** (tested form: async command hooks in the `--settings` file):

```json
{ "hooks": { "PermissionRequest": [ { "hooks": [
  { "type": "command", "async": true,
    "command": "cat > \"<operator dir>/sessions/<sessionId>/permission-$$.json\"" } ] } ] } }
```

The path would be: hook writes a file → main reads it in `tick()` → phase on `AgentSession` →
existing `sessions` event. `SessionSettings` would need a `hooks` key. My probe used a Python
script as the command, not this `cat` line.

## Check 2: usage limits

### What the CLI does

| Fact | Evidence |
|---|---|
| From 2.1.234, a claude.ai limit makes the open session wait and continue by itself after the reset. On by default (`autoContinueAtUsageLimit`) | docs (interactive-mode, "Wait for a usage limit to reset"), changelog |
| Screen: `Usage limit reached · limit resets 3:45pm` and `Continuing automatically at 3:45pm · Esc to cancel` | docs, binary |
| At the reset it shows `Usage limit reset · Continuing automatically` and sends: "Your claude.ai usage limit has reset. Continue the task you were working on…" | docs, binary |
| **"You exit Claude Code: the wait doesn't restart when you resume the session."** | docs |
| No wait starts by itself for: a reset more than 24 hours away, Remote Control or teammate sessions, or an Opus/Sonnet limit while running another family | docs |
| A prompt you send during the wait is sent instead; if it hits the limit too, the wait starts again. Automatic continue stops after three continuations | docs |
| After a sleep of more than about 30 minutes that spans the reset, it waits for Enter | docs |
| The limit is stored as an `assistant` record with `isApiErrorMessage: true`, `error: "rate_limit"`, `quotaLimits` | binary. **No such record exists on this Mac** (5,638 transcripts searched; oldest retained API error is 2026-11-22) |
| `StopFailure` (`error: rate_limit`) and `Notification` types `quota_auto_resume_fired` / `_stale` / `_disabled` report it | docs, binary |

### Would idle suspend end it? Yes

- Source: the limit record is an assistant message with no open tool, so `derivePhase`
  (`transcript.ts:171-198`) returns `waiting`.
- Source: `waiting` is between turns (`idle-suspend.ts:95,121`), quiet time counts from the last
  transcript record (`:86-93,131`), and the default is 30 minutes (`tuning.ts:302`).
- Source: no rule in `suspendDecision` looks at limits.
- Docs: ending the process cancels the wait.

So a lane stopped mid-task by a 5-hour limit is ended about 30 minutes later, unless another rule
keeps it (coordinator, focused, background task, dev server, held message). **Inferred, not
reproduced.** The one open point: if the CLI writes no turn-end record and keeps redrawing, pty
activity would read as `running` and protect it by accident.

The opt-in restart-on-CLI-update (`cli-update.ts`, off by default) uses the same between-turns test
and would end the wait too.

### Smallest guard

1. `transcript.ts` `applyAssistant`: for a non-sidechain record with `isApiErrorMessage === true`
   and `error === 'rate_limit'`, store `usageLimitAt = timestamp`. Clear it on the next
   non-sidechain assistant record that is not such an error, or the next user prompt.
2. Put `usageLimitAt` on `AgentSession` and `SuspendCandidate`.
3. `suspendDecision`: `if (idleMs !== 'now' && c.usageLimitAt && nowMs - Date.parse(c.usageLimitAt)
   < 24h) → keep, "it is waiting for a usage limit to reset"`.
4. Apply the same test in `restartable`.

24 hours is the longest wait the CLI starts by itself. Excluding `'now'` lets memory pressure and
"Suspend idle lanes" still end it (my judgement: memory comes first). Do not depend on
`quotaLimits.resetsAt` until a real record has been seen. A fixture test can cover the record
shape; it should be checked against the first real one.

Unproven without a real limit: the exact record on disk, whether a `turn_duration` follows it,
whether the wait notices are saved, and what `status` reads during the wait.

## Probe method and side effects

Scratch project outside the repo; own `--settings` file; stripped environment;
`--setting-sources project,local`; a dummy MCP server; Haiku and Sonnet (a small amount of usage).
`~/.claude/settings.json` is byte-identical before and after, and no probe process remains.

- I accepted the **workspace trust** dialog for the scratch folder after reading it. That is
  recorded for that one path in `~/.claude.json`.
- **One unintended acceptance.** After the first turn of an `auto` session, my driver's next
  keystrokes ran `/auto-mode-setup`, evidently by accepting an offer the CLI had just shown. It
  stopped at "add to them, or start fresh?", which was never answered; the session was killed.
  `settings.json` did not change and I found no setup state recorded. The driver then checked the
  input box before every Return.
- Leftovers: prompts in `~/.claude/history.jsonl` and transcripts under
  `~/.claude/projects/…probe-1207-proj/`, both keyed to the scratch path, and one plan file
  (`~/.claude/plans/make-a-two-line-plan-…md`).

The unintended acceptance matters for Operator too, since it types lines into idle lanes: a CLI
offer on an idle screen could take the Return. The descriptor read `idle` before I typed, so the
`dialog open` check would not have caught this one. Not investigated further.
