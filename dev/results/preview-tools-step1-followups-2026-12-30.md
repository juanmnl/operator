# Preview tools, Step 1: follow-ups to Review #6427

Date: 2026-12-30. Branch `operator/preview-tools-step1-followups`, from main `6dee713`. Last code commit
`259b275`. Not merged, not pushed. The Electron app was not run.

F1, F2 and F3 are fixed, one commit each, and the missing `pageKey` test is added. Two of the four optional
nits are fixed and two are left.

## What changed

### F1. Overlapping attaches (`c686e20`)
- `electron/src/main/preview-cdp.ts`: each attach has a number. A newer attach, or a detach from the panel,
  makes the older one stale. After each wait a stale attach closes its own connection, returns "not
  attached", and leaves the current connection alone.
- So a connection that is replaced is always closed and stops streaming.
- `electron/src/main/cdp-client.ts`: a closed connection passes on no more messages. Without this, a frame
  already on its way from the app just left was still shown.
- `PreviewElectron.tsx`: the late detach is removed. The panel numbers its attaches too and uses only the last
  one's result. Otherwise choosing window 2 while window 1 was still attaching showed window 1's error.

### F2. Notes of closed lanes (`a438ccb`)
- `lib/preview-held.ts` has `forgetHeldLane`, which drops the lane's open note and waiting Inspect note and
  deletes their screenshot files. The screenshot of a stored note that was only open is kept.
- `DashboardView.tsx` calls it wherever a lane ends for good: closing the lane, closing its project, merging or
  discarding its worktree, dismissing an ended lane that has no session, and forgetting a finished lane on the
  overview.
- A lane that is suspended, by hand or automatically, keeps its note. So does one that is only switched away from.

### F3. Focus (`6cd14bf`)
The ref is cleared once the card has taken focus, so a server that goes down and comes back no longer moves
the keyboard into the note. Opening a stored note still focuses it every time.

### `pageKey` test (`0dfc4ce`)
In `preview-inspect-restore.test.ts`: one Electron window replaces another with no render in between, and the
new window must get the settings. Test only.

### Optional nits
| Nit | Done |
|---|---|
| Leaving a lane and returning during one capture keeps the picture | Fixed (`259b275`) |
| A late Inspect screenshot's file is not deleted | Fixed (`259b275`) |
| A note opened under `local-t<n>` is no longer shown once the lane has its real id | Left. The note must be moved when the id changes, which is new behaviour. Closing the lane does delete it now |
| Cmd+E with a note open keeps the card over the page in Interact | Left. Keeping or discarding the note is a design choice |

## Tests

- `preview-cdp-attach.test.ts` (new, 10 tests) runs the real `createPreviewCdp` and `CdpConnection`. The app's
  debugging server is simulated by replacing `fetch` and `WebSocket`; no real port is opened.
- It covers the review's three orders, and lane A being left while already setting up. Each asserts that main
  holds B, B gets the input, and no other connection is open or streaming. 7 of the 10 failed on the old code;
  the other 3 passed there.
- F2: `preview-held.test.ts`, and `preview-notes-closed-lane.test.ts`, which mounts the whole app and closes a
  lane, closes a project, and runs the automatic close. The other three F2 paths have no test of their own.
- F3: `preview-note-focus.test.ts`. Nits: two tests in `preview-notes-by-lane.test.ts`.
- F1's panel change, F3, the `pageKey` test and both nits were each seen to fail without their code. For F2 I
  broke the close both ways: never clearing, and clearing on suspend too.

## Results

| Check | Result |
|---|---|
| Root typecheck (`npm run build`) | pass |
| Electron typechecks (`npm run typecheck`) | pass |
| Preview tests in the renderer | 24 files, 231 tests, pass |
| Electron suite, once | 89 files, 1737 tests, pass |
| Full renderer suite | not run, as asked |

Main has since taken the lane output capture merge. This branch merges into it without conflicts; the tests
were not run on the merged result.

## Left to check

In the real app: two lanes with running Electron apps, both on "Electron app" in Preview. Switch quickly
between them, then check that the picture, input and Inspect all belong to the lane shown.

---

# Fixes for Review #6436

Date: 2026-12-30. Last code commit `b1051a7`. Not merged, not pushed. The Electron app was not run.
H1 is fixed, and so are both optional nits.

## H1. An attach slower than 2 seconds (`b8dc9ba`)
- `PreviewElectron.tsx`: the panel remembers the window it is attaching and does not ask for the same one again
  until main has answered. Another window, another lane or a detach still ends the attach under way. A call
  that is rejected counts as an answer, so the panel cannot wait for ever.
- `preview-cdp.ts`: all setup commands together have **10 seconds**. After that the connection is closed and the
  panel shows "Could not attach: the app's page did not answer within 10 seconds". Opening the connection keeps
  its own limit of 5 seconds. I chose 10 because an app that is still loading can take several seconds.
- A setup that fails is no longer also reported as a detach. "Disconnected: setup failed" could replace the real
  reason on screen.
- After an error the automatic attach stops, as on main. Leaving the lane and returning tries again.

## Nits (`6bfc99e`)
- A lane closed while its note's screenshot is being taken gets no empty note back, for Annotate and Inspect. The
  file is deleted.
- A note keeps the folder its screenshot is in, so the file is deleted also when the project was removed first.

## Tests
`electron/src/main/preview-panel-attach.test.ts` (new, 8 tests) runs the real panel with the real
`createPreviewCdp`. Only the app's debugging server and the clock are simulated. It is in the electron suite because it needs
`electron` mocked.

| Case | Result now | With the panel of `13df756` |
|---|---|---|
| Setup takes 2.4 s | attached, one attach | fails |
| Connection never opens | "CDP connect timed out", one attach | fails |
| Page never answers | the 10-second error, one attach | fails, and also without main's limit |
| App restarted meanwhile, new window | the new window | fails |
| #6427 order: A finishes first | B | fails |
| #6427 order: B connects first, A finishes first | B | fails |
| #6427 order: B finishes before A connects | B | passes |
| Same lane left and entered again | attached | fails |

The nits have two new tests in `preview-notes-by-lane.test.ts`, seen to fail without the fix, and
`preview-held.test.ts` checks the folder.

## Results
- Root and electron typechecks: pass.
- Electron suite, once: 90 files, 1745 tests, pass.
- Preview tests in the renderer: the first run had 1 failure in 233, in an older test in
  `preview-notes-by-lane.test.ts`. It looked for a card after a fixed 60 ms while this Mac was under heavy load. It
  now waits for the card (`b1051a7`). Two runs after that: 24 files, 233 tests, pass.
- The branch still merges into main without conflicts. The tests were not run on the merged result.
