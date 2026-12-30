# Second review: Preview tools Step 1 follow-ups

Date: 2026-12-30. Branch `operator/preview-tools-step1-followups` @ `06e979b` (last code commit `b1051a7`). Only the
diff `13df756..06e979b` was reviewed. It merges into main `988632d` without conflicts.

## Verdict: MERGE

H1 and both nits from #6436 are fixed. The findings below are small and do not block the merge.

## Findings

**P1. Low, already on main: a lost app is not attached again after it comes back.**
`PreviewElectron.tsx`, the effect that attaches a single window. After "Disconnected: the app closed the
connection", the automatic attach stays off while the error is on screen. Only a lane change, closing and reopening
Preview, or another attach clears the error. With one window there is no window menu, so the panel itself offers no
way to try again. Example: quit and restart the app under development while Preview shows it. I ran a window that
closes during the attach and returns with the same id. Main `6dee713` and this branch both stay disconnected. This is
not caused by the diff. I recommend a Retry button, or clearing the error once the window has left the list, as a
later task for Code.

**N1. Nit: the text during a slow attach is wrong.** `ElectronEmptyState` says "No Electron app is answering on port
N" while an attach is under way, now for up to about 16 seconds, and also under the new 10-second error. "Attaching…"
would be correct.

**N2. Nit: one part of H1 has no test.** I removed the line that clears the remembered window when main answers, and
all 18 attach tests still passed. By reading, without that line a window that was attached and then missing from one
read of the list would not be attached again. The code is correct today.

**N3. Nit: the Delete button of a note still uses the lane's current project folder** (`deleteDraft`), not the folder
the note now keeps. If the project is removed while the card is open, the file stays on disk. By reading.

## The cases in the brief

### 1. H1, with the real panel and the real `createPreviewCdp`
Only the app's debugging server was simulated.

| Case | Attaches | Result |
|---|---|---|
| Setup takes 2.4 s | 1 | attached |
| Connection never opens | 1 | "CDP connect timed out" |
| Page never answers | 1 | "the app's page did not answer within 10 seconds" |

Whether the memory of the attach under way can stick:

| Case | Result |
|---|---|
| Rejected call | error shown; attached after leaving the lane and returning |
| Answer never comes | attached after leaving the lane and returning. Switching to Web and back does not help |
| Window closes, returns with the same id | the memory is cleared, but the error stops the retry (P1) |
| Lane change and back | attached |
| Switch to Web during an attach | nothing stays connected; attached on return |
| Preview closed during an attach, then reopened | attached, one connection |
| Renderer reload | by reading: the memory is in the panel, so it starts empty, and main ends the older attach |

An answer that never comes needs main itself to hang: reading the list, connecting and setup each have a time limit.

### 2. The 10-second limit
- A setup of 9.4 s attached and was still attached and streaming 4 s later, so no late timer closed it.
- A page that never answers, left for lane B: 12.5 s later B was still attached, with one open connection.
- On timeout the connection is closed. There was no unhandled rejection in any case.

### 3. A failed setup is no longer reported as a detach
Correct. The panel is the only listener for that event. It sets its own state from the answer to the attach. Choosing
another window still sends the "switching" event first, so an earlier window is let go. Main holds nothing after the
failure, and Inspect, input and screenshots ask main. A window that closes during setup is still reported.

### 4. The nits
Correct. The folder is kept only on open and waiting notes, which live in memory. Stored notes do not have the field and
do not need it: opening one fills it in, and closing the lane never deletes a stored note's file. Every delete uses
the note's own random id. Starting a second note before the first one's screenshot is done now drops the first and
deletes its file.

### 5. `b1051a7`
Changes only the wait for the card in one test. The checks after it are the same.

## What was run

- Three typechecks on the branch and on the merge with main `988632d`: pass.
- On the branch: 39 renderer tests in 7 files and 33 electron tests in 3 files, pass.
- On the merge: 18 renderer tests and 18 electron tests, pass.
- Eight deliberate breaks of the fix: six were caught. One is N2. The other left the timer running after setup, which
  has no effect because the result is already decided.
- The full suites were not run. The Electron app was not launched, so the check with two lanes and running apps is
  still needed.
