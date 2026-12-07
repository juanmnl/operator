# "Waiting for approval" lane state

2026-12-07, Code. Branch `operator/dd39c0`, base `main` @ f0e28a4. Not merged, not pushed, not
GUI-verified.

Design and evidence: `dev/results/approval-hook-and-limit-check-2026-12-07.md` (Research, "Check 1"
and "What Code should build"). No hook. The state is read from Claude Code's session descriptor
(`~/.claude/sessions/<pid>.json`, `status` + `waitingFor`).

## Commits

| Commit | What |
|---|---|
| 8f80167 | (a) Reading and phase: `waitingFor` parsed, `waitingState` mapping, tailer applies it once per tick, `approval` in `SessionPhase`, `approvalTool` and `dialogOpen` on `AgentSession` |
| e82f4d6 | (b) Gates: the submit queue holds every write while a prompt or dialog is open; busy sets, auto-close, idle suspend, restart-on-update, retire, toolbar chips |
| 24de397 | (c) Display and signals: rail mark and word, guards, tray, needs-you notification and ⌘J, coordinator stall line |

## The safety finding behind (b)

The brief assumed "today a prompt reads `running`, which is what stops Operator typing into the
lane". It does not stop it. Operator types dispatches, replies and queued tasks into a lane whatever
its phase, because a running lane queues a pasted message. `submitQueue.busy` only delays the
delivery verdict; it never held a write. So before this branch a dispatch to a lane at a permission
prompt was pasted into the prompt, and its Return (or the rescue CR 30 s later) would select the
highlighted option, "Yes". Adding the `approval` phase did not create that hazard; it already
existed and was invisible.

The fix is a real hold in the one place every Operator-typed write passes through:

- `submitQueue.blocked(id, on)`, set on every session update from `holdsTyping(session)`
  (lib/comms). While on: `submit`, `attachImages`, `draft`, `clearComposer` wait in order with no
  timeout; `submitTyped` refuses; the rescue CR waits rather than send a bare Return into a prompt
  that opened after the paste. `deliverNow` (the draft-hold override) does not force past it.
- `holdsTyping` is true for `approval`, for `dialogOpen`, and for any phase not in
  `TYPEABLE_PHASES` (idle, waiting, running, compacting, asking). Fail-closed: a phase added later
  is held until someone classifies it.
- A source test fails if any renderer file other than the person's own input (TerminalPane keys and
  paste, the dropped-path write, interrupt) and the queue itself calls `terminalWrite`.

## Mapping (main, `session-bus.ts` `waitingState`, applied in `transcript.ts` `tick()`)

| Descriptor | Result |
|---|---|
| `status: waiting`, `waitingFor`: `permission prompt` / `sandbox request` / `worker request` | phase `approval` (after the pty-activity override) |
| `status: waiting`, `waitingFor: input needed` | phase `asking` |
| `status: waiting`, `waitingFor: dialog open` | phase kept, `dialogOpen: true` |
| no descriptor, unknown value, `waitingFor` with any other status, descriptor from a process that started more than 60 s before the lane's pty, dead pid or missing socket (already dropped by `readBusSessions`), failing read | today's phase |

Matched on `continuedIn ?? sessionId`, as the brief says. `approvalTool` is the tool name when every
open tool call shares one name; otherwise absent.

## Phase consumers: changed or checked

Changed:

| Place | Change |
|---|---|
| `src/shared/types.ts` | `approval` in `SessionPhase`; `approvalTool`, `dialogOpen` on `AgentSession` |
| `electron/src/main/session-bus.ts` | `waitingFor` parsed; `waitingState` |
| `electron/src/main/transcript.ts` | `busSessions` option, read once per tick; override after the pty rule; `openToolNames`, `approvalToolName()` |
| `electron/src/main/index.ts` | passes `readBusSessions` |
| `electron/src/main/quit.ts` `isBusy` | includes `approval` (quit guard lists it) |
| `electron/src/main/tray-anim.ts` `aggregateState` | `approval` flashes like `asking` |
| `lib/submit-queue.ts` | `blocked`, `heldForDialog`, holds described above |
| `lib/comms.ts` | `holdsTyping`, `isMidTurnForDelivery`; `canAnnounceTo` refuses `dialogOpen`; `announceSkip` says "dialog open" |
| `views/DashboardView.tsx` ~705 | `busy` = `isMidTurnForDelivery` (anything not between turns, so unknown is busy); `blocked` = `holdsTyping` |
| `views/DashboardView.tsx` `withActivity` | `dialogOpen` counts as `settling` (no retire, no "idle now" line) |
| `views/DashboardView.tsx` `suspendCandidate`, auto-close snapshot | pass `dialogOpen` |
| `views/DashboardView.tsx` stall timer, `alertLaneOf`, chime | alert kind from `stallKindOf`; `approvalTool`; chime on → `approval` |
| `views/DashboardView.tsx` SessionToolbar props | passes `dialogOpen` |
| `lib/task-lifecycle.ts` `BUSY` | includes `approval` (running → approval does not close a task; approval → waiting does) |
| `lib/lane-lifecycle.ts` `BUSY` + guard | includes `approval`; any phase other than waiting/idle is not closable; `dialogOpen` not closable |
| `lib/idle-suspend.ts` | `dialogOpen` keeps the lane, timed and under memory pressure (`approval` was already kept: not between turns) |
| `lib/cli-update.ts` | `canRestartLane` / `restartable` take `dialogOpen` through `canAnnounceTo` |
| `components/session/SessionToolbar.tsx` | tuning chips off while `dialogOpen` |
| `components/sidebar/StatusWave.tsx` | `approval` WaveStatus, the beacon config `asking` uses |
| `lib/session-status.ts`, `components/sidebar/ProjectRail.tsx` `waveStatusOf` | map `approval` |
| `components/sidebar/SessionItem.tsx` | word "waiting for approval", warning ink, no opacity, like `asking you` |
| `components/session/RosterPanel.tsx` | Team card pill says "waiting for approval" |
| `lib/chat-signal.ts` | "Waiting for approval", animated, not interruptible (a stop's Esc would answer "No") |
| `lib/project-status.ts` | ranks with `asking`; counted in "needs you" |
| `lib/project-close-guard.ts` | state word "waiting for approval" |
| `lib/quit-guard.ts` | order asking, approval, running…; word; "waiting on you" copy |
| `lib/project-shelf.ts` `isMidTurn` | includes `approval` (project close counts it, ⌘W arms) |
| `lib/needs-you.ts` | `approval` kind, notified at once, ⌘J order asking → approval → coordinator; body names the tool |
| `lib/lane-alerts.ts` | `approval` stall kind; line "<lane> is waiting for the user to approve <tool>." or "…a permission request."; same identity rules, same 2 minutes; stall restarts if its kind changes; `alertStillTrue` by kind |

Checked, no change needed:

| Place | Why |
|---|---|
| `lib/comms.ts` `isBetweenTurns` | idle/waiting only; `approval` and unknown phases already false |
| `lib/dispatch.ts` `routeDispatch` | released lane in `approval` is `finishing` (not between turns); dialog-open via `settling` |
| `lib/retire-watch.ts` `dueSignals` | same predicate and `settling` |
| `lib/close-key.ts` | through `isMidTurn` |
| `lib/footer-reading.ts` | reads `compacting` only |
| `lib/sidebar-sessions.ts` | sets `idle` for untracked sessions |
| `lib/needs-you.ts` `BUSY` (coordinator freshness) | left as running/compacting: a coordinator whose prompt is denied drops to waiting by the user's own act, like a question answered with Esc |
| `views/DashboardView.tsx` ready-for-review toast | `running → waiting` only; see "Left out" |
| `views/DashboardView.tsx` quit-guard identify | uses `chatSignal(...).label`, now "Waiting for approval" |
| `electron/src/main/tray.ts` menu label | raw phase word by design (its comment); shows `approval` |
| `electron/src/main/needs-you-notify.ts` | no kind-specific logic |
| `electron/src/main/transcript.ts` `derivePhase` | unchanged; `approval` comes only from the descriptor |

## Tests

New: `electron/src/main/transcript-approval.test.ts` (20), additions to
`electron/src/main/session-bus.test.ts` (parsing, mapping, stale), `src/renderer/lib/approval-gates.test.ts`
(45: every delivery and end-of-lane path for `approval`, dialog-open and an unknown phase, plus the
`terminalWrite` source check), `src/renderer/lib/approval-display.test.ts` (17), two wiring checks in
`lane-alerts-wiring.test.ts`. A mutation check (removing the queue's holds) failed 11 of the gate tests.

Final run on 24de397:

```
electron: npm run typecheck          exit 0
root:     npx tsc --noEmit -p tsconfig.json   exit 0
root:     npx vitest run             Test Files 145 passed (145)   Tests 2360 passed (2360)
electron: npx vitest run             Test Files 67 passed (67)     Tests 1107 passed (1107)
electron: npm run build:main         exit 0 (out/main/index.cjs 1.3mb)
```

## Left out, deliberately

- **`asking` lanes are still typed into.** The AskUserQuestion dialog takes keys the same way a
  permission prompt does, and `input needed` now maps to `asking` too. Holding them is a one-word
  change (drop `asking` from `TYPEABLE_PHASES` in lib/comms) but changes today's behaviour for
  dispatches to asking lanes, and what a paste plus Return does in that dialog has not been probed.
  Recommend Research probes it, then Code decides.
- **No pane notice for messages held on a prompt.** `heldForDialog` exists for one; the draft-hold
  notice was not extended. A dispatch record reads `sent` while its message waits on a prompt.
- **Tray menu label** shows the raw word `approval`, per that module's stated rule.
- **Ready-for-review toast** fires on `running → waiting`; a lane whose last prompt is denied goes
  `approval → waiting` and gets no toast.
- **CLI offers on an idle screen** (the Research report's unintended `/auto-mode-setup`): the
  descriptor read `idle`, so `dialog open` does not cover it. Not addressed.
- **Not probed:** `sandbox request`, `worker request`, a subagent's prompt, MCP elicitation. Mapped
  as the docs list them.
- **No timeout on the hold.** If a descriptor ever stuck at `waiting`, messages to that lane would
  wait until the lane ends. Chosen over a timeout that types into a prompt.
- `submitQueue.busy` is now also true while `compacting` (anything not between turns). That only
  defers an undelivered verdict during a compaction.

## Needs the GUI

1. A lane hits a permission prompt: rail orb flashes, word "waiting for approval", tray flashes,
   macOS notification with the tool name when the window is unfocused, ⌘J reaches it after any
   asking lane.
2. Dispatch to that lane from its coordinator: nothing appears in the prompt; after the person
   approves in the pane, the message is delivered once.
3. After 2 minutes unanswered on a coordinator-dispatched task: the coordinator gets
   "<lane> is waiting for the user to approve <tool>."
4. Deny with Esc: the lane returns to waiting/running within a second, the task closes at turn end.
5. A dialog (`/model` picker or similar) open on an idle coordinator: announcements wait, the tuning
   chips are off, the lane is not suspended.
6. Quit and Close project with a lane at a prompt: listed as "Waiting for approval".
7. CPU cost of reading `~/.claude/sessions` once a second (one readdir plus one read per live
   session) was not measured.
