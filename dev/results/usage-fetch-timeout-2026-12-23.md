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
- `execFile`'s timeout was tried with `zsh -ilc` and `bash -ilc` around a `sleep`: the command stopped with the shell, so a retry should not overlap a process left by a timeout. This was not tried with `claude` itself.
- The fixture copies the lines Claude Code printed on this machine today. The percentages are changed because the repository is public.
- One existing test was edited: it relied on an answer without figures replacing an earlier good one.

## Limits

- Existing display rules still apply to kept figures: the footer hides percentages when the reading is over an hour old or its session window has ended. The note stays visible in the panel.
- The figures are kept in memory. After an app restart, the meters are empty until the first fetch ends, which can take over a minute under load.
- Why today's output has no "Current session" line is still unknown.
