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
