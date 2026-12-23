# Plan-limits usage fetch timing out (2026-12-23)

Code lane. Branch `operator/usage-fetch-timeout`, from main @ f9dd8e4. Code and tests: 420fc55. Not merged and not pushed. Not checked in the running app.

## Result

The meters now get their figures on a loaded machine, and a failed refresh no longer empties them. A real fetch through the new code took 93 s and returned both weekly figures. The old limit was 30 s.

## What changed

1. **Time limit.** 120 s, in `electron/src/main/plan-limits.ts`.
2. **Failed refresh.** The last figures are returned with their original `fetchedAt`, a new `refreshFailedAt` field, and a note such as "Refresh failed Dec 23, 1:10 PM: `claude -p "/usage"` didn't answer within 120s." The next try is allowed after 2 minutes instead of 5. An answer without figures counts as a failure if an earlier one had them. An account that has never reported figures (API billing) keeps the 5 minutes, so it does not run `claude` more often than before.
3. **One process.** Callers that arrive during a fetch share it, a manual Refresh included. Before, the footer and the Tuning page could each start one.
4. **Session figure absent.** It was never shown as 0: the panel left the session row out without saying why. The panel now keeps the row, with "Claude Code did not report a session figure" and no bar. The footer cell's tooltip says the same.

Two related changes were needed:

- The renderer forces a new fetch when the session window it shows has ended. With figures kept after a failure, that would have started a new `claude` on every 30-second tick, so it no longer forces after a failure.
- If the shell's startup files print text before a timeout, the note now reports the timeout and not that text.

No pty write path was added.

## Checks

| Check | Result |
|---|---|
| Root tsc | exit 0 |
| Electron typecheck | exit 0 |
| Root vitest suite | 163 files, 2774 passed, 0 failed |
| Electron vitest suite | 78 files, 1317 passed, 0 failed |
| Real fetch, two callers at once | 93 s, one shared answer, two weekly figures, no session figure |

- Six behaviours were broken one at a time (time limit, kept figures, sharing, retry time, no forcing, session row). At least one test failed for each.
- Corrected after Review #4934: this list said a timeout stops the command along with the shell. That was tested only with a shell that replaces itself with the command. A shell still running its startup files ignored the timeout. See "Review #4934 fixes".
- The fixture copies the lines Claude Code printed on this machine today. The percentages are changed because the repository is public.
- One existing test was edited: it relied on an answer without figures replacing an earlier good one.

## Limits

- Existing display rules still apply to kept figures: the footer hides percentages when the reading is over an hour old or its session window has ended. The note stays visible in the panel.
- The figures are kept in memory. After an app restart, the meters are empty until the first fetch ends, which can take over a minute under load.
- Why today's output has no "Current session" line is still unknown.
- After a change of account (Review #4934 L2), the old account's figures are kept until the new account reports figures of its own or Operator restarts. The footer and the Tuning page stop showing their percentages after an hour. Until then, `claude` is run about every 2 minutes instead of every 5. Left as it is, as asked.
- At the limit, a background program that the user's shell startup file started in the shell's process group is ended too (Review #4940 L2). This happens only on a timeout. A program that starts its own session is not in the group.

## Review #4934 fixes

Commit 096943c, same branch.

**M1, Tuning page.** It uses `hasCurrentData`, the footer's rule: no percentage once the reading is over an hour old or its session window has ended. When the latest refresh failed, it shows a line such as "Last read 12m ago · Refresh failed Dec 23, 1:00 PM: …". The new test renders the real `TuningView` with kept figures at 12 minutes (31% and the line) and at 9 hours ("no reading" and the line).

**M2, the limit.** The shell is started with `spawn` in its own process group. At the limit the group gets SIGKILL, and the fetch settles from its own timer without waiting for the shell to exit, so the next fetch can always start. The signal goes only to the group this code started, and only while its shell is still running. `execFile` has no option for a process group. It also capped output at 4 MB; the new code keeps that cap itself.

The limit is a second argument of `fetchPlanLimits`, used only by tests. The new tests run a real zsh with a 1 s limit, once with a startup file that takes 60 s and once with an EXIT trap and a `claude` that takes 60 s. Both check that the fetch settles near the limit, that no process of the group is left, and that a later fetch returns figures.

**L1, footer tooltip.** It adds "refresh failed" with the date and time, with or without a percentage. The rail's plan text is unchanged; clicking it opens the Tuning page, which shows the failure.

| Check | Result |
|---|---|
| Root tsc | exit 0 |
| Electron typecheck | exit 0 |
| Root vitest suite | 164 files, 2781 passed, 0 failed |
| Electron vitest suite | 79 files, 1319 passed, 0 failed |
| `worktree.test.ts` timeouts | 0, in one run |
| Real fetch, two callers at once | 54 s, one shared answer, both weekly figures |
| bash with a 50 s startup file, 3 s limit | settled at about 3 s, nothing left running |
| bash startup file that prints without end | ended by the output cap in under 1 s, nothing left running |

Each fix was undone in turn (no signal, SIGTERM instead of SIGKILL, signal to the shell only, the old Tuning rule, no failure line, no tooltip text). At least one test failed each time.

Not checked: the running app, and `build:main`.
