# Typing hold probes: what Operator's bytes do to dialogs, prompts and offers

2026-12-07, Research. Live probes on **Claude Code 2.1.339** (installed 16:27 today). Binary
strings quoted below were read from 2.1.337. No repo code changed.

Labels: **probed**, **docs**, **binary**, **source** (Operator code), **inferred**.

## Recommendations for Code, in order

1. **Fix delivery confirmation for long messages** (new defect, on main today and on
   `operator/dd39c0`). The CLI records a long paste wrapped in `<pasted_content id="…">`. Operator
   does not strip it, reads the delivery as lost, and 30 s later sends a bare Return.
2. **Remove the rescue Return.** Every harmful case below goes through a bare Return.
3. **Hold `asking`** (review M4). Probed: it is worse than the review expected.
4. **Add `skillOverrides: {"auto-mode-setup": "off"}`** to the per-lane settings file.
5. **Wording:** keep the AskUserQuestion line; change the one for ExitPlanMode.

## 1. The long-message defect

| Step | Evidence |
|---|---|
| A 2,900-character paste and a 900-character single line were recorded as `<pasted_content id="f3d0">…</pasted_content id="f3d0">`. 300 characters, 2 lines and 3 short lines were recorded plain | probed |
| Both record kinds are wrapped: `queue-operation enqueue` and `user` | probed |
| `matchSubmission` returns `none` for the wrapped record and `delivered` for the same text unwrapped | probed: Operator's `delivery-confirm.ts` run from a scratch copy on the real record |
| Nothing in `src/` or `electron/src/` mentions `pasted_content`, on main or the branch | source |
| Unconfirmed after 30 s → `deps.write(id, '\r')` (`submit-queue.ts:654`), then an "undelivered" report | source |
| Wrapped records exist in real transcripts here since 2026-11-20 (8 whole messages, smallest 437 characters) | read from transcripts |

Consequence (inferred from the rows above): after any long typed message (a reply, a queued task
started on a live lane), a bare Return goes out 30 s later into whatever is on screen. If the lane
has reached a permission prompt by then, that Return approves it. The branch's hold narrows this but
does not close it (review M1). Short lines such as report announcements are not affected.

**Fix:** in `normalizeTurn` (`src/renderer/lib/delivery-confirm.ts`), remove
`<pasted_content id="xxxx">` and `</pasted_content id="xxxx">` before comparing. Add a test with the
shape above, including the leading and trailing newlines the single-line case had.

## 2. What the two kinds of write do (all probed, 2.1.339)

"Paste" is Operator's delivery, `ESC[200~ text ESC[201~ \r` in one write. "Bare" is the rescue.

| Screen | `status` / `waitingFor` | Paste + Return | Bare Return |
|---|---|---|---|
| AskUserQuestion | `waiting` / `input needed` | **The pasted text is submitted as the user's answer** | Selects the highlighted option |
| MCP elicitation, buttons only | `waiting` / `input needed` | Text dropped; highlighted **Decline** pressed | not sent separately |
| MCP elicitation, text field | `waiting` / `input needed` | Text fills the field; cursor moves to Accept; not sent | **Presses Accept: the message goes to the MCP server** |
| Bash permission | `waiting` / `permission prompt` | Queued as a message; prompt stays open | **Approves** |
| Write permission | `waiting` / `permission prompt` | Queued; prompt stays open (short and 2,900-character) | not sent |
| ExitPlanMode | `waiting` / `permission prompt` | Queued; prompt stays open | **Approves the plan and switches to auto mode** |
| Idle, grey example or grey suggestion | `idle` | Submits the pasted text | Does nothing |

- The model received `"Coffee or Tea?"="2 PROBE-PASTE-ASK report from code"`. A leading digit did not
  act as a shortcut anywhere.
- A queued message is delivered after the prompt is answered or denied.
- **This differs from the reading that a paste's Return selects "Yes".** On 2.1.339 it did not, in
  four trials on three prompt types. Keep the hold anyway: the behaviour is undocumented and the
  `text + \r` form used for `/model` and `/effort` was not tested.

**Does the rescue fire today?** (source)

- Queued paste, short: no. `DashboardView.tsx:711` confirms from `s.queued`.
- Queued paste, long: yes (section 1), into the prompt.
- AskUserQuestion or elicitation took the paste: yes, since no prompt record appears. For the text
  field, delivery plus rescue submitted the form (probed with the two writes).

**Rescue: remove, do not just guard.** It recovers a swallowed Return, and I found no measure of how
often that happens: in these probes every paste was submitted, queued or consumed without it.
Without it, a stranded message still produces the existing "undelivered" report. If Code finds the
rescue is needed, send it only when all three hold at write time: the descriptor is not `waiting`;
the visible screen has no `Esc to cancel`; the input box shows the start of the pasted text or
`[Pasted text`. `terminal-registry.ts` already gives read access to the screen. The stranded-paste
screen was never observed, so the third test is unverified.

## 3. CLI offers and notices on an idle screen

| Offer | Can it show in a lane? | Effect of Operator's bytes | Off switch |
|---|---|---|---|
| "Teach auto mode about your environment?" (**Yes** highlighted) | Needs auto mode, 5 prior denials, no `autoMode.environment` visible, not dismissed. **Not on this Mac: your settings have 25 entries** (binary, settings) | Plain text + Return accepted it (probed 2026-12-07, 2.1.337). Paste + Return not observed; likely accepts, as the button-only form did (inferred) | `skillOverrides["auto-mode-setup"]="off"` (binary; untested, cannot be raised without 5 denials) |
| "Make auto mode your default permission mode?" | Not when auto is already the default, as here (inferred) | Not probed: accepting writes user settings | none found |
| Fullscreen renderer offer | No: not shown when `tui` is set, and Operator always writes it (binary, source) | n/a | already in place |
| Prompt suggestion (grey text) | Yes | Bare Return does nothing (probed, docs: Tab first) | `promptSuggestionEnabled: false`, not needed (docs, untested) |
| Session survey ("How is Claude doing?") | Rarely; needs 10 minutes and 5 turns (binary) | Takes a typed digit (binary). Not raised: answering sends data | `feedbackSurveyRate: 0` or `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1` (docs, untested) |
| "Resume this conversation?" / long-idle return | Possibly on `--resume` of a large idle conversation, which is how suspended lanes wake | **Not raised**: lowering both thresholds had no effect | none found |
| "Usage limit has reset · Press enter to continue" | After a sleep that spans a limit reset (docs) | A bare Return would continue the task (docs) | n/a |
| Update notices, tips | Yes | Text only, nothing to accept (inferred) | n/a |

**Is there a sign that an offer is showing?**

- Descriptor: most dialogs report `dialog open` (binary). The auto-mode offer did not: the
  descriptor read `idle` before the Return that accepted it (probed).
- Transcript: nothing.
- Screen: `Esc to cancel` was on every dialog I saw (trust, AskUserQuestion, both elicitations,
  Bash, Write, ExitPlanMode, the setup question) and on no idle input screen. The offer's own screen
  was never captured.

**Setting:** add only the `auto-mode-setup` override. It changes nothing on this Mac and protects
installs without `autoMode.environment`. The other switches guard against nothing that Operator's
bytes were shown to trigger.

## 4. AskUserQuestion wording (answers review L2)

AskUserQuestion reports `input needed`, so the lane reads `asking`, not `approval` (probed). The
question text is not lost.

- AskUserQuestion: keep "*Lane* is waiting on a question only the user can answer: *question*"
  (`lane-alerts.ts:153-156`), and the same question text in the notification.
- MCP elicitation: also `input needed`, with no question text; the line without it is correct.
- ExitPlanMode: reports `permission prompt`, so today it would say "approve ExitPlanMode". Use
  "*Lane* is waiting for the user to approve its plan."

## Not tested

Multi-select and multi-question dialogs; `sandbox request` and `worker request`; `text + \r` and the
image-paste or clear-composer writes against a dialog; the fullscreen TUI; whether a paste that
arrives in the first instant after a prompt opens behaves the same.

## Method and side effects

Scratch project, pinned `--settings`, `--setting-sources project,local`, stripped environment, dummy
MCP server, Haiku only. Each keystroke was sent by a driver that re-read the screen first and refused
unless it matched a stated expectation, with the intent recorded. It refused once (a non-breaking
space in my pattern) and sent nothing.

- `~/.claude/settings.json`: **byte-identical**.
- `~/.claude.json`: no project added or removed. Changes: the scratch project's `lastVersionBase`;
  startup, queue and tip counters; usage, feature-flag and changelog caches; `knownAccounts` added.
  Nine other live sessions write this file, so I cannot say which changes are mine.
- **From the previous probe, found now:** accepting the offer clears the auto-mode denial counter
  (`autoModeEnvSetup`) in `~/.claude.json` (binary; no earlier copy to compare). Your lanes are not
  eligible for that offer, so I expect no visible effect.
- One approval each in the scratch project: a `touch` and a plan. One MCP form accepted by my own
  dummy server.
- One plan file added in `~/.claude/plans/` (`make-a-one-line-plan-…`); the previous probe's is
  still there. Prompts in `~/.claude/history.jsonl` and 14 transcripts under
  `~/.claude/projects/…probe-1207-proj/` from both probes, keyed to the scratch path.
- About 20 short Haiku turns. The CLI showed your weekly limit at 85% when I started and 86% during
  the probe, which includes the other lanes.
- One start failed on my argument order, and one session was restarted to fix my screen renderer.
  Neither sent anything to a prompt. No probe process remains.
