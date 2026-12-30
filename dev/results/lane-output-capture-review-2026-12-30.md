# Review: lane output capture

Date: 2026-12-30. Branch `operator/lane-output-capture` @ `0135735` (code commit `3362e30`), from main
`4984ddd`. Main is now `6dee713`.

## Verdict: MERGE, after resolving one conflict

It does not merge cleanly. There is one conflict, in `src/renderer/views/DashboardView.tsx`: both sides added a
name to the same dependency list of `paletteActions`. Keep both, `handleCaptureLane` and `togglePreviewAnnotate`.
I did that in a scratch copy: all three typechecks pass, and so do the 8 capture and Cmd+E tests.

The findings are low severity. L1 and L2 affect how a capture is read, so fix them before relying on one.

## Findings

### L1. A lane suspended in this run is captured without its bytes, and the message does not say so
`src/renderer/views/DashboardView.tsx`, `handleCaptureLane`; `src/renderer/lib/lane-capture.ts`

The write-up says a suspended lane has no pane, so the command answers "Nothing to capture". That is true only
for a lane restored as suspended after a restart. A lane suspended while the app runs keeps its terminal id and
its mounted pane, under the "suspended" cover. Main has already dropped its bytes.

Result: a folder with the two buffer files and no `history.bin`, and the message "Lane output captured. It holds
what this lane printed". The buffer is worth having. The message should say that the raw bytes are gone, and the
comments in `lane-capture.ts` should be corrected. Found by reading the suspend path. The parts were
checked: main has no entry after a kill, and a request with a pane and no bytes writes that folder.

### L2. Output xterm has not parsed yet is in neither buffer file, and nothing records that
`src/renderer/lib/lane-capture.ts`, `readPane`

xterm parses writes later, in slices. In a test I wrote 5,000 rows and read the pane at once: 0 rows. After
300 ms, all 5,000. During heavy output, rows can therefore be missing from the end of the buffer files while
`history.bin` has them. That looks like the defect this tool is meant to find. The write-up mentions a
slight difference, but `capture.json` gives no sign of it. Record how much written output was still unparsed, or
tell the user to capture once the lane is quiet.

### L3. The message is gone after 3.5 seconds
It is the only place that says the folder is private, and Finder comes to the front at the same time. A longer
time, or a short note in the folder, would keep it. The wording is accurate, with one limit: agents
in other lanes run under the same user account, so they can read the folder too.

### L4. A symlinked `captures` folder is followed
`electron/src/main/lane-capture.ts:38`

If `captures` is a symlink, the capture is written into its target, and the target's mode is changed to 0700. I
confirmed both. Only someone with the user's own rights can create that link, so it is not an escalation. Refusing
a `captures` that is not a real folder would close it.

### Nits
- Main sets no limit on what the renderer sends and does not check its shape. The renderer is trusted, and the
  previewed page has no access to this call. A malformed pane is rejected but leaves an empty folder.
- `capture.json` has the current size only. Replaying `history.bin` is exact only if the lane was not resized.
- Captures are never deleted, as the write-up says. They hold everything the lane printed.
- The menu label ends in "…", which on macOS means that a dialog follows. None does.

## The cases in the brief

1. **History split: sound.** I ran the real `TerminalManager` with eight message sizes, from a few bytes to
   2.5 MB, up to 13.7 MB per run. Every replay was identical to the old rule. The kept bytes were always an exact
   tail of what was sent, with nothing lost or repeated between the stores. Only `keptOutput`, called by the
   capture, reads the older store. A reload still uses `history()`.
2. **Memory: as measured by Code.** With 20 terminals that each printed 6 MB: 16.1 MB before, 52.0 MB now, so 1.8 MB
   more each. Everything is stored as bytes, not strings. Closing or suspending a lane drops its entry; after
   ending all 20, 4.6 MB remained against 2.1 MB on main. A lane that exits by itself keeps its bytes until its tab
   is closed, as before.
3. **Reads only: holds.** There is no write, resize, scroll, focus change or flush. `keptOutput` copies and
   leaves waiting output in the batcher. The renderer is busy while it reads the rows; I did not time it.
4. **The new call: safe for paths.** The lane name cannot leave the folder and is cut at 60 characters. An existing
   folder, or a symlink with the capture's name, is not reused. Files are created only if absent. Modes are
   0700 and 0600, also when `captures` existed with wider ones.
5. **Messages.** The folder is revealed only after the files are written. See L1 and L3.
6. **Menu: fine.** The item has no accelerator, and the existing ones are unchanged.

## What was run

- Root typecheck and both electron typechecks on the branch: pass.
- Four changed test files and two related ones, 45 tests: pass. The full suites were not run.
- Four deliberate breaks (store order, a longer replay, a lost chunk, no `chmod`): each was caught.

## Not verified without the Electron app

- That opening the View menu leaves focus in the lane and sends the CLI no focus report. The advice to use the
  menu rather than Cmd+K rests on this.
- The menu item, the reveal in Finder, and a capture of a real Claude Code lane.
- How long the window stops responding for a full 10,000-row buffer in the real app.

## Recommendation

Merge with the conflict resolved as above. Code should fix L1 and L2 before the first capture is used as evidence.
Try the command once on a live lane, from the View menu.
