# Review: needs-you notifications while the app is hidden

Branch `operator/notify-when-hidden` @ `a5a3448`, merged in a scratch worktree with main @ `75ad044`: no
conflicts. No app was launched. "Read" below means judged from the source.

## Verdict: HOLD, for H1 only

H1 is a regression: a resumed lane can be announced for an old question, even one that was answered. The fix is
small. The rest of the change is sound, and H2 to H5 do not block it.

## Findings, by severity

### H1. A resumed lane can be announced for an old question (medium, reproduced)

`electron/src/main/index.ts`, the `lanes` function given to `createNeedsYouWatch`: `transcript?.sessions()`

The renderer received a lane only after the tailer had read its transcript to the end. `tickTrack` in
`transcript.ts` holds the lane back until then, and its comment gives the reason: a question answered last week
"would read as open, and notify". The new pass does not use those updates. It calls `sessions()`, which returns
every lane, including one not read yet or read in part.

I ran the real `Transcript`, watch and notifier, with the window not looked at, and compared them with the
same pass over the updates the renderer gets:

| Resumed lane | Phases main sees | Branch announces | From the renderer's updates |
|---|---|---|---|
| Transcript ends on an open question; the pass runs before the first read | waiting (not read), asking | "Old question?" | nothing |
| Same; the first read comes before the pass | asking | nothing | nothing |
| About 160 MB; an old question that is **answered** later in the file | waiting, asking (part read), waiting | "Old question?" | nothing |
| About 160 MB; an Operator-role lane whose last turn ended on a question | waiting, running (part read), waiting | nothing | nothing |

**Cause:** an unread lane reads as `waiting`, so the `asking` that follows looks like a new question. A lane first
seen as `asking` is correctly left alone.

**Scenario 1:** Operator quits or crashes while a lane is asking. It is opened again and resumes its lanes while
the user is in another app. The old question is announced if a pass falls between the lane's start and its
first read. Both run once a second, so that is often.

**Scenario 2:** a dispatch wakes a suspended lane with a transcript over 64 MB while the user is away. If a read
stops between an old question and its answer, that question is announced.

**Fix:** leave out of the pass any lane the tailer has not reported yet (`lastPhase` is empty), with a test that
uses the real `Transcript`. The current watch tests use invented sessions, so they cannot show this.

### H2. A setting changed just before the window is closed is lost (low, read)

`src/renderer/views/DashboardView.tsx`, the `tell` timer

The renderer sends its context once a second. If the user turns notifications off and closes the window within
that second, main keeps "on" and goes on notifying until a window is opened. Fix: send at once when the setting
changes.

### H3. Cmd-J now waits for main before it moves (low, read)

`src/renderer/views/DashboardView.tsx`, `jumpToNeedsYou`

It asks main for the turn floors first. Normally that takes milliseconds. When main is busy, for example reading a
long transcript, the lane changes late, possibly after the user has started typing elsewhere. Two quick presses
during the wait can both open the same lane. Fix: send the floors to the renderer when they change, or give up
the wait after a short time.

### H4. An unsent-message flag stays while there is no window (low, read)

`electron/src/main/needs-you-watch.ts`, `setContext`

Only the renderer clears that flag. If the window is closed while a lane has it, the badge keeps counting that lane
even if it goes back to work. It clears when a window opens or the lane ends.

### H5. A pass that keeps failing logs every second (low, read)

`electron/src/main/needs-you-watch.ts`, `safePass`

An empty entry in a project's roster, in a damaged `projects.json`, makes `needsYouLanes` throw for every lane.
No notification is sent and one error is logged each second. `refreshTray` already logs the same message once,
and could be copied.

## Answers to your questions

1. **Focus inside the Preview:** still counts as looking. Electron 43.4.1 answers `isFocused()` from whether the
   macOS window is the key window, and the Preview is a frame in that same window. Docked DevTools are the same.
   Detached DevTools are their own window, so a notice can be sent while typing there. A file dialog takes
   focus, as before. This is from the source, not a live check.
2. **Context:** nothing is decided before the first one. Names are stored by session id, so an old name cannot move
   to another lane. A lane that ended, or whose project was closed, is out of the list once its process exits, so
   it cannot be announced. Its flags are then ignored.
3. **Duplicates and misses:** the record is in main and outlives a reload, a crash of the page and a closed window,
   so none of them repeats or loses a question. Restarted and resumed lanes are the exception (H1). The app creates
   one window only.
4. **Badge with no window:** it went from 2 to 1 when one lane was answered and to 0 when the lanes ended. H4 is the
   exception.
5. **Cmd-J against a pass:** a pass runs in one piece, so the floors are never half updated. They can be up to a
   second old, as before.
6. **Setting turned off mid-run:** the badge went from 2 to 0 on the next pass and nothing more is sent. The change
   takes up to two seconds. Questions that arrive while it is off are not announced later, as before.
7. **Timer and listeners:** one timer for the app, stopped in `teardown`. The window listeners belong to the window
   and go with it. No leak found.
8. **Writes and clicks:** no write to a lane was added. A click with no window open creates it and holds the lane until
   the renderer reports ready, which it does after its tabs are back (read; existing tests pass).

## Checks run, on the merged tree

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `build:main` | exit 0 |
| `needs-you-notify`, `needs-you-watch` (electron) | 39 passed |
| `needs-you`, `stranded-needs-you` (root) | 60 passed |

The full suites were not run.

## Recommendation

Code should fix H1 and add the test, then ask for a short re-review of that change. H2 is worth doing at the same
time. H3 to H5 can wait.
