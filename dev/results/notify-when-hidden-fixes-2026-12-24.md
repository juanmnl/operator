# Fixes for Review #5182: needs-you notifications while hidden

Date: 2026-12-24. Branch `operator/notify-when-hidden`. Main @ `75ad044` is merged in (`92061bc`, no conflicts). The fixes are commit `452bba2`; this file is the commit after it. Not merged into main, not pushed, not checked in the running app.

## H1: a resumed lane was announced for an old question (fixed)

Review was right, and the new test reproduces it. There are two changes:

1. **Lanes the tailer has not reported are left out of the pass.** `Transcript.reportedSessions()` returns only lanes with a `lastPhase`, which is what `tickTrack` holds back from the window. `index.ts` uses it in place of `sessions()`. Such a lane is not in the pass at all, so it cannot reach the Dock badge.
2. **A question is judged by its own time.** `Transcript.askedHere()` compares the time of the question's record with the start of the lane's process. A question from before that is never news. A question from after it is news even in the lane's first report. When the time is not known, the phase decides, as before.

The second change goes further than Review's proposed fix, for two reasons:

- The brief requires a fresh lane whose first report is `asking` to be announced once. With the first change alone it is not announced: the rules treat a lane first seen as `asking` as old news.
- A resumed lane whose conversation had moved to another file (`continued-in`) is reported as `waiting` between the two files, then `asking`. The first change alone still announces the old question there. I reproduced this in a test. By reading the code, the pass in the renderer did the same before this branch.

## H2: a setting switched just before the window closes (fixed)

`setNotificationsEnabled` now calls its listeners, and `DashboardView` sends the context to main from that call. The one-second timer stays for the names and the unsent-message flags.

## Cases tested

`electron/src/main/needs-you-resumed.test.ts` is new. It runs the real `Transcript`, watch, notifier and lane rules, with real files on disk. "As reviewed" is the same test with the H1 changes removed.

| Case | Announced now | As reviewed |
|---|---|---|
| Resumed, ends on an open question, pass before the first read (Review 1) | no | announced |
| Same, first read before the pass (Review 2) | no | no |
| Over 64 MB, old question answered later in the file (Review 3) | no | announced |
| Over 64 MB, Operator role, last turn ended on a question (Review 4) | no | no, but the lane was in the pass half read |
| Resumed, conversation moved to another file with an old open question | no | announced |
| Resumed, then asks a new question | once | the old one too |
| New question asked while the long transcript is still being read | once | not known: the test stops earlier, because the lane was in the pass half read |
| Fresh lane, first report is already a question | once | once |
| Fresh lane, reported before its transcript exists, then asks | once | once |
| A lane whose read always fails, beside a lane that asks | the other lane, once | the test fails: the unread lane was in the pass |
| A resumed lane with no transcript file, beside a lane that asks | the other lane, once | the same |

The badge is checked in every resumed case and for the unread lane: 0 for an old question, 1 for a new one.

I removed each part of the H1 fix alone, and tests failed each time: 4 without the reported-lanes filter, 1 without the rule for old questions, 2 without the rule for a first report.

H2 has a test that the listener runs at the switch with the new value stored, and a source check that the view subscribes. The view is too large to mount in a test.

## Checks

| Check | Result |
|---|---|
| Root typecheck | exit 0 |
| Electron typecheck | exit 0 |
| `build:main` | exit 0 |
| Electron suite, one run | 88 files, 1725 tests passed |
| Root suite, one run | 168 files, 2861 tests passed |

No pty write path was added.

## Left as they are

- **H3, H4 and H5**, as the brief asks.
- **A question answered and followed by another within one second** is not announced a second time, because the pass sees `asking` both times. It was the same before this branch.
- **A live lane with an open question whose conversation moves to another file** may be announced twice for it, because the lane reads as `waiting` between the two files. This is from the code, not reproduced, and it was the same before this branch. A fix would remember which question was announced.

# Fix for Review #5187, J1

Commit `2c4dd77`, on top of `c59dd0c`. The only code change is one condition.

**The defect:** `Transcript.askedHere` judged by the last question ever read, also when it had been answered. A resumed lane with an old answered question that then read `asking` from the session file's `input needed` was not announced and not counted in the Dock badge.

**The fix:** `askedHere` returns undefined when no question is open, so the phase decides.

Two tests were added to `needs-you-resumed.test.ts`, with the real `Transcript`. The lane is resumed with an old answered question, runs a new turn, and then needs input:

| Case | Notices | Badge | Without the condition |
|---|---|---|---|
| `input needed`, no question recorded | 1 | 1 | 0 notices, test fails |
| `input needed`, question recorded one read later | 1, and no second one when the record arrives | 1 | 0 notices, test fails |

The 12 earlier tests in that file still pass, including the one that a resumed lane with an old question still open is not announced.

| Check | Result |
|---|---|
| Root and electron typechecks, `build:main` | exit 0 |
| `needs-you-resumed`, `needs-you-watch`, `needs-you-notify`, `transcript-asking`, `transcript-approval` (electron) | 88 passed |
| `needs-you`, `stranded-needs-you` (root) | 66 passed |

The full suites were not run on this commit, as the brief asks.
