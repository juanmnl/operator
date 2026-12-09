# Startup dialogs: is there a session descriptor while one is open? (review finding N1)

2026-12-08, Research. Probed on **Claude Code 2.1.340**. 2.1.339 and later no longer carry readable
source in the binary, so code logic was read from 2.1.337. Operator read at `6dadd6a`. No repo code
changed.

Labels: **probed**, **binary**, **source** (Operator code), **inferred**.

## Answer

**No. N1 is real.** While a startup dialog is open there is no `~/.claude/sessions/<pid>.json` at
all, so there is no `status` or `waitingFor`, and the write gate lets the bytes through
(`write-gate.ts` `gateVerdict`: no descriptor and never seen → `ok`). The file appears only after the
last dialog is answered. A dialog can stay open for hours.

## Recommendation for Code

1. **Hold while no descriptor has been seen, with no age limit.** The review's "hold for 60 s, then
   write" would still type into a dialog that nobody has answered. In `gateVerdict`, no descriptor
   means refused whether or not one was seen before.
2. **Keep an exception only for a CLI that cannot write descriptors.** `SpawnOptions.claudeVersion`
   is known at spawn. If it is below a minimum Operator has verified (2.1.337 and 2.1.340 do write
   them), keep today's behaviour. If the version is unknown, hold.
3. **Tell the person.** No descriptor 10 s after spawn: show "*Lane* is waiting at a startup screen"
   in the pane notice and as a needs-you signal, since nothing else will. Normal starts write the
   file within 0.5 s, so 10 s leaves a wide margin for a loaded machine.
4. **Do not use the screen string or the transcript as the signal.** `Esc to cancel` is absent from
   the MCP dialog ("Esc to reject"), the theme screen and the login screen (probed). A lane launched
   with no prompt has no transcript at all (source: `idle-suspend.ts`).

Risk of rule 1: a lane whose descriptor never matches would hold its messages. In both launch forms
Operator uses, `--session-id` and `--resume <id>`, the descriptor carried the given id (probed). The
held notice from rule 3 makes a mismatch visible.

## Timing (probed)

| Measure | Result |
|---|---|
| Lab: process start → descriptor, no dialog (several starts) | 0.14 to 0.68 s; the slowest was a signed-out start |
| Lab: process start → dialog drawn | 0.09 to 0.31 s; theme screen 0.58 s |
| Lab: last dialog answered → descriptor | 0.02 to 0.2 s |
| This Mac: 14 live lanes, settings file written → descriptor `startedAt` | 0.17 to 0.47 s |
| Operator types a second message (`laneReady`, source) | 4 s after the session is seen, at 15 s in any case |

The file first appears without `status`, then reads `idle` a few ms later. Operator parses a missing
status as `unknown`, which the gate already holds (source).

## Dialogs, and what Operator's paste + Return does to each

| Startup screen | Descriptor | Highlighted by default | Operator's paste + Return (probed) | Can an Operator lane meet it? |
|---|---|---|---|---|
| Workspace trust | **none** | No, exit | **Claude Code exits.** Lane dies, message lost | Yes: a project folder never trusted. Operator does not pre-trust (source) |
| `.mcp.json` server approval | **none** | Continue without | Continues **without the server**; message dropped | Yes: a project with a server not yet decided |
| Settings Error (invalid settings file) | **none** | **1. Fix with Claude** | **Starts a turn "Help me fix these Claude Code settings issues"**; message dropped | Yes: any invalid user, project or local settings file |
| Bypass Permissions warning | **none** | No, exit | **Claude Code exits** | Yes: a role in bypass mode, until accepted once |
| Custom API key found | **none** | No (recommended) | Answers "No"; message dropped | Yes: `ANTHROPIC_API_KEY` in a project's env |
| First run: theme | **none** | Auto | Picks the theme and goes to **login method** | First install, or `CLAUDE_CONFIG_DIR` set in a project's env |
| Login method (no descriptor) | **none** | Claude subscription | **Not sent**: a Return here starts the browser sign-in (inferred) | same |
| `--resume` with no id: picker | present, **no status** (gate holds) | n/a | not sent | No: Operator always passes an id (source) |
| `--resume` with an unknown id | file removed, process exits 0.35 s after start | n/a | n/a | Only for a deleted conversation |

Signed out but past first run is not a dialog: the lane reaches the input box, reads `idle` and says
"Not logged in" (probed).

**Stacked dialogs** (probed): a new folder with a `.mcp.json` shows trust, then the MCP approval,
with no descriptor between them.

**Worktrees** (probed): trust and MCP approval both follow the main checkout. A fresh linked worktree
of a trusted repo opened with no dialog, and a server approved in the main checkout (stored in its
`.claude/settings.local.json`) was not asked again in a worktree. A worktree of an untrusted repo
asks. So `~/.operator/worktrees/…` is not a new folder each time. Per the binary, trust of the home
folder itself is never saved, so a project at `~` asks on every launch.

**On this Mac** (read from config): 4 of 15 project folders are not trusted, 2 have a `.mcp.json`,
none has a bypass role. The first lane in one of those meets the trust dialog.

**The first message of a new lane is passed as an argument**, not typed (source: `launch-args.ts`),
so it waits behind the dialog. What is at risk is any later typed message: a second dispatch, a
report announcement, or the first message to a lane launched without a prompt.

On current main the 30 s rescue Return is gone and the `<pasted_content>` match is fixed (source), so
one write sends one Return.

## Not raised

| Screen (title found in 2.1.337) | Why not |
|---|---|
| "Resume this conversation?" / long-idle return | Needs a server flag and a prepared summary (binary). Setting the flag and thresholds in the lab did not show it. Whether a descriptor exists then is **not known**; by construction it comes after load, so it likely reads `waiting` / `dialog open` (inferred) |
| "Allow external CLAUDE.md file imports?" | An outside `@include` did not raise it, alone or after trust |
| Managed settings approval | Needs an organisation policy |
| Updated terms, auto-mode default offer, IDE connect, development channels | Need account, server or IDE state |
| Update available, changelog | No blocking screen seen on any start; notices are inline (probed for the auto-mode notice) |

## Method and side effects

Every run used a **scratch `CLAUDE_CONFIG_DIR`**, a dummy API key, a dead API address
(`127.0.0.1:9`), updates and non-essential traffic off, and scratch folders and git repos. The
keychain entry name depends on the config folder (binary), so the lab had no credentials. Nothing was
accepted outside that scratch config. Keystrokes were sent one at a time after reading the screen,
each with a stated target. No model request reached the API and no usage was spent. The lab was not
signed in, so dialogs that depend on an account were out of reach.

- `~/.claude/settings.json`: **byte-identical**.
- `~/.claude.json`: no project added or removed, no mention of the lab path. Counters and caches
  changed, plus `githubRepoPaths`; other live sessions write this file.
- No transcripts, history lines, trust entries or session files added under `~/.claude`.
- **13 stale socket files in `/tmp/cc-socks/`** from lab sessions I killed. Left in place: that folder
  is shared with live sessions, and a reboot clears it.
- I ran `security dump-keychain` once to count Claude Code keychain entries. It lists item names, not
  secrets, and only the count (2) was printed. Without an earlier count it proved nothing.
- One of my commands was blocked by Claude Code's safety check for containing `rm -f ctl/*`. Nothing
  ran; I dropped the cleanup line.
- Scratch files:
  `/private/tmp/claude-501/s/979207124002/scratchpad/probe-1208/`.
