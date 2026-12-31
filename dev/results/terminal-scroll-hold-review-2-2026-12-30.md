# Second review: a scrolled-up lane terminal stays where it is

Date: 2026-12-30. Branch `operator/terminal-scroll-hold` @ `23e184a` (last code commit `95f0354`). I read only the fixes, `8ff9f98..95f0354`.
It merges into main `1a899a1` without conflicts.

## Verdict: MERGE

S1 to S4 are fixed, and the 60-second limit applies. One low finding is left (R1). It does not block the merge.

## Findings

### R1, low: leftover wheel pixels are kept for as long as the pane exists
`src/renderer/lib/terminal-wheel.ts`, `createWheelRows`, `rest`.

Pixels that do not make a full row yet are kept until the direction changes. A pause does not clear them, and neither does typing, which takes the view back to the bottom. A later 1 px touch can then complete the row, and the lane is no longer followed. That is the effect of S1, but much rarer.

Reproduced in Chromium with the real TerminalPane:

| Case | Result |
|---|---|
| 1 px up, repeated with 0.4 s and a new line between | the 9th touch leaves the bottom |
| 13 px up at the bottom, 5 s pause, 1 px up | leaves the bottom |
| Scroll up 27 or 28 px, type a letter (back at the bottom), 1 px up, 30 new lines | 31 rows behind |
| The same with 19, 20, 22, 24 or 26 px | still following |

A 1 px touch counts as 2 px, and a row is 18 px, so one touch does this only when the leftover is at least 16 px.

Suggestion for Code: start from zero when the last wheel event was more than about half a second ago. That covers all three cases that failed, if the pause between the touches is that long.

### Nits
- If the browser starts but never answers, the run fails after 136 s, and the browser process stays. I used a fake browser that only sleeps. A real Chromium exits when its pipe closes.
- If every case hung, the file would take about 9 minutes: 34 cases, 5 at a time, 60 s each, plus the start and the end. This is calculated. The CI job that runs `npm test` has no time limit of its own.

## The five points in the brief

1. **S1: fixed.** One event of 1 px up at the bottom, and 1 px up after scrolling down to the bottom, both keep following. Events of 2 px with a line every 25 or 40 ms, and with a full buffer, leave the bottom at event 6 or soon after and are never thrown back. A change of direction clears the leftover pixels. A pause does not (R1).
2. **S2: fixed.** See the table below.
   - The handlers are added only by `launch()`, which only this test file calls, and only in a process with a parent. `close` removes them. I ran a second test file in the same worker (`--no-isolate`): none of the handlers was left.
   - No run ended with status 0 by mistake. When only the worker was stopped, vitest ended with status 1.
3. **S3: fixed.** The new case passes. A pane that grew but still does not fit its text kept the same top row, also after 60 new lines and after going back to the first size.
4. **S4: fixed.** With `CI` set and no browser, one test fails with the message, and the status is 1. Without `CI`, 34 cases are skipped and one line says so. With `CI` set and only Chrome in `/Applications`, all 34 pass in 34 s.
5. **The limit: it applies.** A page in an endless loop failed after 60 s. The whole run, with a second hanging case, ended after 67 s with status 1 and left nothing behind.

### Interrupted runs

| Stopped | When | Exit status | Left after 3 s and 10 s |
|---|---|---|---|
| Ctrl-C (SIGINT to the group) | 2 s and 7 s | 130 | nothing |
| Only the main process, SIGKILL | 2 s and 7 s | killed | nothing |
| Only the main process, SIGTERM | 7 s | 143 | nothing |
| Only the main process, SIGINT | 7 s | 130 | nothing |
| Only the main process, SIGHUP | 7 s | ended by the signal | nothing |
| Only the worker, SIGKILL | 7 s | 1 | nothing |
| Only the worker, SIGTERM | 3 s and 7 s | 1 | nothing |

The times count from the start of the worker. Chromium was running in all of them except Ctrl-C at 2 s.

## What I ran
- Typechecks: root and both electron configurations on the branch, and root on the merge with main. All pass.
- On the branch: 60 tests in 3 files pass, with the 34 Chromium cases.
- On the merge with main: 150 tests in 5 files pass, with the Chromium cases and the write guard.

Not run: the full suites, a real trackpad, the Electron app.
