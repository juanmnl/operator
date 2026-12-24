# A limit of two heavy runs at once for lanes, and a Vitest worker cap

Infra lane, 2026-12-24. Branch `operator/heavy-run-slots`, from main @ 556adcd. Not merged, not pushed, not run in the app.
Background: `dev/results/efficiency-measurements-2026-12-23.md`, section A.

## Result

- Lanes in `auto` or `bypassPermissions` mode run at most two full test, typecheck, build or Playwright command lines at once. The next one waits up to 5 minutes, then runs anyway.
- Lanes in the other permission modes are not limited. Step 1 showed that the rewrite would make commands the user already allowed ask again.
- Vitest runs in a lane use at most 4 workers on this machine.
- Preferences has a new setting, "Tests and builds at once": No limit, 1, 2 (default), 3 or 4. Running lanes follow a change at once.

## Decisions for the coordinator

1. **The worker cap raises serial Vitest 4 and 5 runs to 4 workers.** Vitest applies `VITEST_MAX_WORKERS` after `fileParallelism: false`, `--no-file-parallelism` and `--maxWorkers`. Measured on 4.1.11: a serial run went from 1 file at a time to 4. In 5.1.2 the code has the same order. 3.2.6 stays serial. No tracked file in enfant-terrible, importer, mantel, web27, uwazi-app or escriba sets a worker option, and no sampled lane command passed one. A project that needs serial runs has to set `VITEST_MAX_WORKERS=1` in its Operator environment. If that is not acceptable, drop the cap: it is one line in `terminals.ts`.
2. **Lanes in `default` and `acceptEdits` mode.** All 10 live lanes that passed a mode flag on 2026-12-23 were in `auto`. To cover the other modes, the prefix would have to be an external helper that starts a background process to hold the lock until the shell ends. The permission check accepts that form when the lane settings allow the helper. It is a different mechanism, so I did not build it.

## Step 1: what was verified before building

Isolated lab: scratch `CLAUDE_CONFIG_DIR`, dummy key, local mock of `/v1/messages`. `~/.claude/settings.json` had the same checksum before and after the permission runs. The installed version moved to 2.1.358 during the work, so everything in this table was run on 2.1.357 and 2.1.358, with the same results.

| Question | Answer |
|---|---|
| Does a hook passed with `--settings` merge with the user's hooks? | Yes. User, project and `--settings` PreToolUse hooks all ran for the same call. |
| Is `updatedInput` honoured? | Yes, including a changed `timeout`. |
| Are permissions checked again after the rewrite? | Yes, on the rewritten command. A deny rule for the original command still blocks it, also in `bypassPermissions`. |
| What does that do to an allow rule? | In `default` mode, a line with `.`, `source`, `exec` or a redirect to a lock file is refused as "can't be checked before it runs", even with allow rules for both parts. |
| Does the hook run for a subagent's commands? | Yes, and the rewrite applies. |
| What if the hook times out, is missing, exits 1 or prints bad output? | The command runs unchanged. |

`auto` mode does not work in the lab, because its safety check needs a real account. One rewritten command (the root typecheck) was run in this lane's own `auto` session on the real account. It was accepted and held its slot.

## How it works

- `electron/src/main/heavy-run.ts` decides what is a heavy run. All patterns are at the top of that file.
- `electron/src/main/heavy-slots.ts` writes `hook.sh`, `wait.sh`, `limit` and the slot files, and builds the hook's answer.
- `electron/src/main/heavy-run-hook-entry.ts` is the hook's Node stage, a new bundle next to `mcp-serve.cjs`.
- The hook puts `. '<OPERATOR_DIR>/heavy-slots/wait.sh'` on its own line before the command and changes nothing else in it.
- `wait.sh` locks a slot file on descriptor 9 of the shell that runs the command. The kernel frees it when the last process holding that descriptor ends. There are no pid files.
- When a command waited, one line on stderr says so: `[Operator] Waited 42s for a test/build slot (limit 2 at once).`
- A foreground command's timeout grows by the longest wait, up to Claude Code's 10 minute maximum, because waiting counts against it. A command that really hangs therefore takes longer to time out.
- Nothing is written to a pty. The user's own shells and the scratch shell get neither the hook nor the cap.

**Location of the locks.** They are under the instance's `OPERATOR_DIR`. A dev instance has its own slots and setting, so testing it cannot hold up real lanes. With both running, up to four heavy runs are possible.

**What matches.** A line matches when it has a full run and every other command in it is known to end soon. An unknown program, a server or a watcher anywhere in the line means no match. package.json scripts are read, so a `build` script that starts a watcher does not match. Runs over named files do not match.

**Worker cap.** `max(2, floor((cores - 2) / 2))`, which is 4 of 10 cores, so two runs together leave two cores free. It is set as `VITEST_MAX_WORKERS` (Vitest 4 and 5) and `VITEST_MAX_FORKS` / `VITEST_MAX_THREADS` (Vitest 3) in the lane's environment, before the project's own variables.

## Checks

| Check | Result |
|---|---|
| Root `tsc` | clean |
| Electron typecheck | clean |
| Root Vitest | 165 files, 2783 passed (main: 164 files, 2781) |
| Electron Vitest | 83 files, 1471 passed (main: 79 files, 1321) |

Both suites ran with the cap set. The first electron run had one failure, which was a real bug: `wait.sh` reported a 1 s wait when it had not waited. It is fixed and has a test. The electron suite was then run again in full. The root suite and the renderer typecheck were not repeated, because only main-process files changed.

The cap does not change which test files Vitest lists: the lists are identical with and without it in both suites. A six-file probe peaked at 6 files at once without the cap and 4 with it, on 3.2.6 and 4.1.11.

| Risk | How it was covered |
|---|---|
| Several lanes starting at the same instant | Test: four shells, one slot, no overlap. Lab: four Claude sessions, limit 2, never more than 2 at once. |
| Three or more queued | Same two checks. |
| Killed while holding | Test in zsh and bash: the slot is free once the process group is gone. Lab: with only `claude` killed, its command kept running and kept the slot until it ended. |
| Killed while waiting | Claude Code leaves the waiting shell behind, and it would have started the run later. `wait.sh` now stops when its parent process is gone. Tested, and confirmed in the lab. |
| A command that backgrounds a child | Test: the slot stays taken until the child ends. |
| A subagent's command | Lab. |
| Exit code, output, cwd, variables, quotes, pipes, subshells, heredocs, leading assignment | Tests compare each with the unmodified command, in zsh and bash. |
| Missing `limit` or `wait.sh`, unreadable slot files, unwritable directory, malformed event | Tests. The command runs. A missing `lockf` is handled in the script but not tested. |
| Interactive TUI | One lab run on 2.1.358 in `bypassPermissions`. |

Hook cost: about 20 ms for a Bash call with none of the words it looks for, and about 250 ms with one (3.5 s on the first cold start). The search covers the whole event, so a project path containing a word such as `test` takes the slower path on every call.

## Not verified

- The app itself. No dev instance was launched, so the settings file that a real lane gets and the look of the new setting are unchecked. To check: launch two lanes in `auto`, start a full suite in three places, and look for the wait line and `~/.operator/heavy-slots/`.
- `auto` mode beyond the one accepted command. If its check refuses a rewritten command, the lane sees a denial. Setting the limit to "No limit" stops the rewriting.
- The effect on machine load and run times.
- A user hook that also rewrites Bash commands. The user has none today.

## Limits to know about

- Waiting is not first come, first served. A waiter retries every second and a newcomer can get in first. The 5 minute bound applies to each.
- One line takes one slot, even if it runs several suites in parallel.
- Of 635 distinct recent lane commands that mention a heavy tool, 115 match. Most others only mention one, run named files, or include a program or server that is not known to end. Shell functions, `case`, `while` and `pnpm --filter` are not read.
- Lanes started before the update get neither the hook nor the cap until they restart.
