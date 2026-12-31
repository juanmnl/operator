# Follow-ups to the scroll hold and capture reviews

Date: 2026-12-30. Branch `operator/scroll-capture-followups` from main `118d907`, last code commit `b804bf6`. Not merged, not pushed. A real
trackpad and the Electron app were not tried.

| Finding | Commit | Now |
|---|---|---|
| R1 | `4ae48ee` | Leftover wheel pixels are dropped when the gesture is over. |
| C1 | `a81cad4` | The size history has one entry for any number of resizes with no output between them. |
| C2 | `2095e83` | A lane closed during the wait gets "The lane was closed during the capture". |
| C3 | `9ca8a26` | A link swapped in during a capture gets no output, and its target keeps its mode. |
| Nits | `b804bf6` | Both done, see below. |

## R1. Leftover wheel pixels
They are dropped in two cases:
- **After 300 ms without a wheel event.** The task said about half a second. Review's first reproduction has 0.4 s between the touches, and would still
  fail with that. Momentum events are a few frames apart, so they still add up.
- **When the wheel had taken the view up and it is at the bottom again.** This covers typing and returning to the lane with one check, and
  any other way back to the bottom.

Trade-off: a finger so slow that its events are more than 300 ms apart does not scroll at all. At 1 px an event, a row took 9 events.

Six new Chromium cases: touches of 1 px every 0.4 s, 13 px then 5 s then 1 px, and 27 or 28 px then back by typing or by returning to the lane. Each fails without
the half of the fix that it covers. The cases from before pass, with 0 of 60 events thrown back. The test's wheel events now have a simulated time,
so pauses do not depend on the machine.

## C1. Size history
A size at which nothing was printed is replaced by the next one. Old sizes are also dropped when a capture reads the history. 5,000 resizes of a
quiet lane now leave 1 entry. The comment is corrected. A replay does not see the sizes in between, at which nothing was printed.

## C2. Lane closed during the wait
If main still has the lane's bytes, they are captured as before. Otherwise the message is the new one and nothing is written.

## C3. A link swapped in
- Both folders are opened without following links (`O_NOFOLLOW`, `O_DIRECTORY`) and held open. The mode is changed on the open folder.
- Each file is created empty. Its content is written only if both folders are still the ones that were opened, checked before and after it is created.
- If not, the capture stops with a message.

The test puts a link in place before every file system call of a capture, one run for each. It does so for the captures folder, for the same with a
prepared target, and for the capture's own folder. All three fail with the old code.

**What remains possible:** Node cannot create a file relative to an open folder. A program of the same user can put a link in place after one check
and the real folder back before the next, and then get a file's content written in its target. A single swap can leave an empty file there.
Such a program can read the captures anyway.

## Nits
- The `sizePx` test checks the value. It fails when the size is always 1 x 1.
- The README in a capture and the comment on `PtySize` say that `fromByte` can be past the end of `history.bin`.
- Also: the README says that an administrator can open the folder.

## Results
- Root and electron typechecks: pass.
- Electron suite, once: 92 files, 1763 tests, pass. After it I only rewrapped a comment, and ran the typecheck and the capture tests again.
- Renderer tests touched, with the 40 Chromium cases and the write guard: 5 files, 140 tests, pass. No full renderer run, as asked.
- Merges into main `118d907` without conflicts, and with `operator/preview-tools-step1-followups`. `operator/terminal-links-list` conflicts in
  `dev/mock-bridge.ts`, and does so with main too.
