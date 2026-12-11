# "Background shell command didn't finish before the previous session ended" (2026-12-11)

Research. Claude Code 2.1.346 installed (2.1.341 and 2.1.345 also on disk). Operator read at `0dc5337`. No repo code changed, no GUI launched, no live lane typed into, port 1429 untouched.

Labels: **verified** (run in the isolated lab or read from live state), **source** (Operator code), **not established**.

## Verdict: confirmed

Auto-restart is the cause of the notices the user sees. Two details of the hypothesis change:

- Idle-suspend wake is **not** a cause. Suspend refuses any lane with a background command or a dev server (source, `idle-suspend.ts:146,159-160`, also under memory pressure), and no notice falls in any suspend or wake window.
- The notice is not about CLI updates. Any end of a CLI that has a background command running, followed by `--resume`, produces it (lab). Auto-restart is the path that does this on a timer, to lanes that are idle between turns, which is where dev servers sit.

## 1. When 2.1.346 prints it

**Rule (verified in the lab, 2.1.341 and 2.1.346 identical):** when a session is resumed and a background shell command (Bash `run_in_background`) started by the previous process has no completion record in the transcript, the CLI writes one notice per such command at resume time, inside the first second:

```
<task-notification> <status>stopped</status>
<summary>Background shell command didn't finish before the previous session ended</summary>
<note>… may have been stopped … or it may have been running when the previous Claude Code process exited …</note>
```

- It is written as a `queue-operation enqueue` plus a `user` record, 0.03 to 0.1 s after the resumed process starts. **No API request is made** (mock request count 0 after resume); the text rides along with the lane's next turn.
- Once per command: a second resume of the same session did not repeat it.
- A command that finished before the CLI ended (a `sleep 3`) leaves a "completed" record and produces no notice.
- It does not depend on how the CLI ended. Lab runs with SIGTERM (what Operator's reap sends first) and SIGKILL both produced it on resume. SIGTERM also wrote a `Background command … was stopped` queue record at exit, and the resume notice still followed.
- The string is in the 2.1.341, 2.1.345 and 2.1.346 binaries. The 2.1.340 binary is gone, so whether it printed it is not known.

**Match against real transcripts (read only, `~/.claude/projects`):** 17 notices in 11 lane transcripts, in exactly two windows, each a 30 s staircase (`AUTO_RESTART_TICK_MS`, one lane per tick):

| Window (UTC) | CLI installed | Notices | Lanes |
|---|---|---|---|
| 2026-12-10 22:05:24 to 22:09:51 | 2.1.345 at 22:05 | 8 | one per lane, at :24, :51, :21, :51, :20, :51, :21, :51 |
| 2026-12-11 17:07:33 to 17:13:53 | 2.1.346 at 17:06 | 9 | each 1 to 9 s after its process start |

For 12-11 the lane processes still running show `ps` start times 12:07:24, :53, 12:08:23, :54, 12:09:23, :53, 12:10:23, :53 and 12:13:52 local (17:07 to 17:13Z). Each notice is 1 to 9 s after the start of the matching process. Two lanes restarted in the same window (the Design lane 888ce818 and the coordinator 88900da4) had no background command and no notice.

Every notice names a command that was a `run_in_background` Bash: the dev servers (`vite --port 14xx --strictPort`, `python3 -m http.server`, `npm run dev`, `node server.cjs`), and for the Code lane a long `psql`/test run. The Code lane b8d08e78 is the clearest case: turn ended 17:13:43, restarted 17:13:52, while its `credit-r2` test run, started 17:06, was still going (notice 17:13:53). The gate allowed it because it only looks at the phase.

No notice exists before 12-10. On 12-09 the lanes were fresh sessions after the 0.31.0 relaunch, and the lanes that did restart onto 2.1.341 had no live background command. (Not proof that 2.1.340 lacked the notice.)

## 2. Does the server die, and what holds the port

**It dies. Nothing holds the port afterwards.**

Lab (CLI sent each signal while a background `python3 -m http.server` ran; server on a lab port, scratch config dir):

| Signal to the CLI | CLI | Server |
|---|---|---|
| SIGTERM, SIGHUP, SIGINT | exits in under 1 s, descriptor file removed | **dies first** (down within 0.5 s) |
| SIGKILL | dies at once | **survives**, reparented, still answering |

Operator's `kill()` sends SIGTERM to the shell and each group, then SIGKILLs survivors, and also reaps strays by the `OPERATOR_DEV_PORT` env tag (source, `terminals.ts:544-596`, `reap.ts`). So a restart ends the server by both routes.

Live evidence that the old ports were free again 30 s later: `~/.operator/dev-leases.json` shows each restarted lane took the port the previous lane in the chain had held (1420 → 1428 for mantel, then mantel-landing got 1420, uwazi 1421, hub 1422, and so on). The bind check in `allocatePort` requires both loopbacks free. Ports 1421 to 1428 answer nothing now.

**The resumed lane does not hold the old server, but it also does not follow its new port.** The reserved port changed for 8 of 8 restarted lanes that had a server (each shifted down by one; the first restarted lane went from 1420 to 1428). The system prompt of a resumed lane names the new port, but the conversation it resumed names the old one. Live result: the mantel operator lane (reserved **1428**) re-ran its old command at 17:14:43, `PORT=1420 npm run dev … --port 1420`, after it read the notice. It says so in its transcript: "restarting the dev server on port 1420, which stopped when the session restarted". `ps` shows that vite (pid 46822, child of lane shell 37780) on 1420 now, and the lease file lists 1420 as reserved for the mantel-landing lane. So a restart leaves one lane squatting another's reservation. Why the first lane got 1428 and not its own 1420 back is **not established** (the allocator scans from the bottom, and the old lease or `portsByCwd` entry may still have counted 1420 at that moment; there is no log file for `[ports]` lines to check).

## 3. Can a running background command be seen from outside

Yes, three ways. Strongest first.

1. **Session descriptor `~/.claude/sessions/<pid>.json`, `status: "shell"`** (verified, lab and live). Between turns, with a background shell running, the descriptor reads `shell`; when the command ends it reads `idle`. Live: the two lanes with a background vite (37780, 46829) read `shell`; every other idle lane reads `idle`. `busy` wins during a turn, which does not matter because the restart gate already requires the lane to be between turns. Operator already reads this field (`session-bus.ts:30`) and treats `shell` as typeable (`write-gate.ts:63`), but it does not reach `AgentSession`, so the renderer cannot use it today. The comment at `write-gate.ts:57` says `shell` is what a `!` command reports; a background command reports it too.
2. **`AgentSession.backgroundTasks`** (source, already in the renderer's session object). Main's transcript tracker counts `run_in_background` commands and async agents started by the current process and not closed by a `<task-notification>` or a `TaskStop` (`transcript.ts:844`, patterns at `:266`). Suspend and lane close already use it (`idle-suspend.ts:146`, `lane-lifecycle.ts:139`). `restartGate` does not (`cli-update.ts:70`). `restartCandidateOf` (`DashboardView.tsx:4300`) already hands over the whole session object, so the field is there and only the type's `Pick` and the gate lack it.
3. **Dev server on the lane's ports** (source). `sessionPorts` plus `servesDevServer` (`idle-suspend.ts:267`) is what suspend uses for servers the transcript does not track, e.g. `nohup … &` inside a foreground command. The CLI does not track those and prints no notice, but the restart kills them all the same (env-tag reap).

Not usable: the pty's child processes (the lab shows the server under a `zsh -c` of its own process group, so it is a grandchild and needs a process-table read per lane; no need given 1 and 2), and never per-pid `lsof`.

## 4. Other paths to the notice

Any end of a CLI with a background command followed by `--resume`:

| Path | Observed | Note |
|---|---|---|
| Auto-restart (CLI or MCP change) | **yes, all 17** | `DashboardView.tsx:4673`, `handleRestartLane` `:4386` |
| Manual Restart button | not in the data | same `handleRestartLane`, same result |
| Idle-suspend wake | **no** | suspend refuses lanes with background tasks or a server |
| Quit and relaunch, crash auto-resume, restore from `last-run.json` | not in the data | same kill, same `--resume`; will produce it for every lane with a live command |
| Closing a lane, then a dispatch that resumes it | not in the data | same |
| `/exit` or Ctrl-C in the pane, then resume | lab (signals) | same |

The 12-09 relaunch to 0.31.0 started fresh sessions, so it did not exercise the quit-and-restore path.

## Recommendation (for Code)

**Main fix: do not auto-restart a lane that has a background command or a dev server.** A restart cannot keep them (verified), the only gain from restarting such a lane is a newer CLI, and the cost is a dead server, a notice in its next turn, and a stale-port restart.

1. `src/renderer/lib/cli-update.ts`: add `backgroundTasks` to the `session` Pick in `RestartCandidate` and `&& (lane.session?.backgroundTasks ?? 0) === 0` to `restartGate`. This covers `pickAutoRestart` and `restartable`, so the header "Restart" button also disappears for such a lane unless the manual path below is kept. Add cases to `cli-update.test.ts` and `mcp-update.test.ts`.
2. `src/renderer/views/DashboardView.tsx`: in `handleRestartLane` (`:4386`), re-check at the moment of acting for the automatic caller, as it already does for the turn gate (`:4392`). Add the dev-server read for lanes that passed everything else, the way the suspend tick does (`needsPortCheck`, `suspendPlanned`), so a `nohup` server is also protected.
3. Keep the manual Restart. When the lane has background tasks or a server, say so on the control ("stops 1 background command and its server") instead of hiding it, so the user can still choose a restart. Optional: read `shell` from the descriptor as a second signal for the same check, by exposing it on `AgentSession` from `session-bus.ts`; the transcript counter can miss a task whose notification was lost and read non-zero for days (a fail-closed error for auto-restart, which is acceptable).
4. Second, smaller fix for the stale port: when a lane is resumed (restart, restore, wake), prefer its previous `devPort` in `allocatePort` (`electron/src/main/port-alloc.ts`, called from `terminals.ts:249`) when it is free, so the port in its system prompt matches the one in its transcript. And add to the restart's opening text one line: the port named in the system prompt is the current one; ports mentioned earlier in the conversation are not yours. That removes the squatting seen on 1420.

Not recommended: re-sending the dev-server brief after a restart as the primary fix. It costs a model turn per lane per restart, the old brief text (`DashboardView.tsx` near 3509) still says "named in your system prompt" and the lane already did restart its server by itself in the one case checked, on the wrong port. If lanes with servers should still get new CLIs eventually, do 1 and 3 and let the person restart them by hand.

Trade-off to tell the user: after fix 1, a lane that keeps a dev server running stays on its old Claude Code and old MCP set until its server stops or the person restarts it. On 12-11, 9 of 11 restarted lanes had one.

OPERATOR-DISPATCH [code] Stop auto-restart for lanes with background tasks or a dev server (cli-update.ts restartGate, DashboardView handleRestartLane re-check, tests), then prefer a resumed lane's previous dev port in allocatePort; details in dev/results/background-command-notice-2026-12-11.md

## Lab and method

- Lab: `CLAUDE_CONFIG_DIR` scratch folder, dummy API key, `ANTHROPIC_BASE_URL` pointed at a local mock of `/v1/messages` on port 18746 that answers a `STARTBG` prompt with a Bash `run_in_background` tool call (a `python3 -m http.server` on 18747, or `sleep 3`), `DISABLE_AUTOUPDATER=1`, `--permission-mode default`, driven through a pty. Nothing written under `~/.claude`; the mock, servers and lab CLIs were stopped by pid afterwards (ports 18746 and 18747 answer nothing; no lab process left).
- Scripts and mock (scratchpad, not in the repo): `/private/tmp/claude-501/s/681200111336/scratchpad/lab/{mock.py,drive.py,s2.py,s3.py}`. May be cleared on reboot.
- Auto mode shows a classifier-billing notice when the base URL is not Anthropic's; `--permission-mode default` avoids it.
- Live state read: `ps`, `~/.claude/sessions/*.json` (read only), `~/.operator/dev-leases.json`, transcripts under `~/.claude/projects` (read only). `curl` to localhost ports 1420 to 1428 only; no `lsof`.
- Not done: no 2.1.340 or earlier binary to test; the cause of the first lane getting 1428 instead of 1420 is not established; one more lane (Design, reserved 1426) ran vite on 1429 after its restart, cause not analysed.
