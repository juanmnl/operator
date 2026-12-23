# Review: plan-limits usage fetch fix

Date: 2026-12-23. Branch `operator/usage-fetch-timeout` @ `6478f81` (code and tests in `420fc55`),
against main @ `f9dd8e4`. The app was not launched.

## Verdict: HOLD

Two medium defects. The main fix works: figures survive a failed refresh, and at most one `claude`
runs at a time. But the Tuning page now shows old figures as current, and the 120 s limit does not
hold when the login shell itself is slow.

## Defects, by severity

### M1. The Tuning page shows old figures as current after a failure

`src/renderer/components/tuning/TuningView.tsx:318-330`

This section uses `hasData`, which ignores age. It shows no age and never shows `note` or
`refreshFailedAt`. Before this branch a failed refresh returned no figures, so the page fell back to
"no reading". Now main returns the kept figures, and the page prints them as the present reading.

I rendered the real `TuningView` with a failed refresh over kept figures:

| Age of the figures | Text shown | Failure or age mentioned |
|---|---|---|
| 12 minutes | "Week 31% used, resets Dec 29 at 1am" | no |
| 9 hours | the same | no |

There is no upper limit on the age. The footer stops showing a percentage after an hour; this page
never does. Scenario: `claude` starts failing in the morning, and in the afternoon the page still
shows the morning's 31%.

Fix: use `hasCurrentData` here, as the footer does, and show the age and the note when
`refreshFailedAt` is set. Add a test that renders the page.

### M2. The 120 s limit does not stop a slow or hung login shell, and every caller then waits

`electron/src/main/plan-limits.ts:123` (`execFile` with `timeout`) and `:174` (`inFlight`)

On a timeout `execFile` sends SIGTERM to the shell only, and calls back only when the shell exits.
An interactive zsh or bash ignores SIGTERM. When the shell is still running its startup files, or
has not replaced itself with `claude`, the timeout has no effect.

I ran the branch's own file with the limit cut to 3 s, real shells and a stand-in `claude`:

| Case | Settled at | Still running after the limit |
|---|---|---|
| zsh or bash, `claude` slow | 3.0 s | nothing |
| zsh with a `zshexit` function, `claude` slow | 3.0 s | nothing |
| `.zshrc` takes 12 s | **12.6 s** | the shell and its child |
| `.bash_profile` takes 12 s | **12.8 s** | the shell and its child |
| `.zshrc` sets an EXIT trap, `claude` takes 13 s | **13.9 s** | the shell and `claude` |

In the last three cases a manual Refresh made at 6 s joined the stuck fetch and waited with it.

If a startup file never finishes, `inFlight` never clears. No later fetch can start, from any page
or after a window reload, until Operator restarts. Before this branch the same hang stuck only the
hook that asked, and a newly opened Tuning page could start its own fetch.

The write-up's check wrapped a `sleep`, which the shell replaces itself with. That is the case that
works. This Mac's own zsh startup files set no EXIT trap or exit hook, so the everyday case here
stops correctly.

Fix: start the shell in its own process group and send SIGKILL to the group at the limit. I tried
this with a hung `.zshrc` and a 2 s limit: it closed at 2.3 s and left nothing running. SIGKILL to
the shell alone is not enough, because a `claude` it had started would keep running. Settling the
promise from Operator's own timer as well would guarantee that `inFlight` clears.

### L1. The collapsed footer cell and the rail do not say that a refresh failed

`src/renderer/lib/footer-reading.ts:200` and `:119`

The note is only in the opened panel. With figures 12 minutes old the cell has the ageing dot and
"updated 12m ago". When a manual Refresh fails within 5 minutes of a good read, the cell and its
tooltip show nothing at all. The rail's text never shows age. Those figures are under 5 minutes
old, so this is Low. Adding "refresh failed" to the tooltip would cover it.

### L2. After a change of account, the old account's figures are kept

`electron/src/main/plan-limits.ts:144-170`

`good` is never dropped. If the user logs out, or moves to API billing, each answer without figures
counts as a failure. The old account's percentages stay, for up to an hour in the footer and without
limit on the Tuning page (M1), and `claude` is run about every 2 minutes instead of every 5 until
Operator restarts. Fixing M1 removes the worst of it.

## Stated behaviour, checked against the code

| Statement | Result |
|---|---|
| 120 s limit | Set, but not enforced for a slow shell: M2 |
| A failure keeps the figures, their `fetchedAt`, and adds `refreshFailedAt` and a note | Correct |
| A failure never overwrites the good cache | Correct; only an answer with figures sets `good` |
| Retry 2 minutes after a failure | Correct |
| 5 minutes for an account that never reported figures | Correct when `claude` answers. A timeout, or an error with no output, retries after 2 minutes |
| Concurrent callers share one process, manual Refresh included | Correct |
| The renderer does not force after a failure | Correct |
| Missing session figure has its sentence and never shows 0 | Correct in the panel and the tooltip. A reported 0% still shows as 0% |

## What you asked me to look for

- **A second process, or a fetch on every 30 s tick: not found.** I ran two copies of the real hook
  against the real main code, with one good read whose session window then ended, followed by 20
  minutes of timeouts. There were 5 runs, 180 s apart (60 s running, 120 s waiting), and never two at
  once. A second page holding an older reading can still force one extra run just after another
  page's failure, because each page keeps its own copy. It happens once and does not overlap.
- **A process left running: yes, in the shell cases of M2.** The real `claude` 2.1.357 does stop. I ran
  it with an isolated config and cut it off at 1.2 s, during startup: it exited at 1.4 s and nothing
  was left. I did not test cutting it off during a real, slow usage request.
- **Old figures shown as current: yes, M1 and in part L1.**
- **`inFlight` never clearing: yes, M2.** After an ordinary error, a timeout that works or a rejected
  promise it does clear, because it is reset in `finally`.
- **The edited test: it hides nothing.** It relied on an answer without figures replacing a good one,
  which is the behaviour this branch changes on purpose. It still checks the `-ilc` arguments.
- **A new pty write path: none.** The branch changes no terminal, submit-queue or pty file.

## Test gaps

- `execFile` is replaced in every refresh test, so none would notice M2. One test with a real shell
  and a slow startup file is needed, with a way to pass a short limit.
- No test renders the Tuning page with kept figures.

## Suites, on the branch

The branch starts from the current main, so the merged tree is the same. Run in sequence.

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `build:main` | exit 0 |
| Root vitest | 163 files, 2774 passed |
| Electron vitest, run 1 | 1315 passed, 2 failed |
| Electron vitest, runs 2 and 3 | 78 files, 1317 passed, each |

Both failures in run 1 were 30 s timeouts in `worktree.test.ts`: "backfills provenance for a listed,
paired worktree of a known project, once" and "counts uncommitted files and commits that exist on no
other branch". The one-minute load average was about 35 when that run ended, and between 22 and 32
around the two clean runs. This branch changes neither that test file nor the code it covers.

## Recommendation

Code fixes M1 and M2, each with a test. L1 is a small addition to the same change. L2 can wait. The
next review needs only those changes and the suites.
