# Lane output capture: fixes for Review #6430

Date: 2026-12-30. Branch `operator/lane-capture-fixes` from main `a96fd71`, last code commit `1c0ffac`. Not merged, not
pushed. The Electron app was not run, and no real lane was captured.

## What changed

| Finding | Commit | Now |
|---|---|---|
| L1 | `11e0578` | For a lane suspended in this run, the message says "Only the terminal buffers were captured" and that the raw output is gone. `capture.json` says it in `history.gone`. The comments are corrected. |
| L2 | `80ea70c` | A capture waits until xterm has parsed what it already has. See below. |
| Research 6433 | `4487587` | `capture.json` has the mouse mode, whether the view was at the bottom, the pane's size in pixels and the size history. |
| L3 | `2fe4d80` | Each capture has a `README.txt`. It says what the files are, that they are private, and that agents in other lanes can read them. |
| L4 | `90a621c` | A `captures` folder that is a link is refused with a message. Nothing is written, and the target's mode is not changed. |
| Nits | `1c0ffac` | A malformed pane, or one with more than 64 MB of text, is refused before a folder is made. The menu and palette labels have no ellipsis. |

Not done: captures are still never deleted. The README says so.

### L2: I chose to wait, with a limit
- The wait ends when xterm has nothing left to parse, or after **2 seconds**. It reads a counter and listens to xterm's own event. It
  does not write, resize, focus or scroll.
- Why wait: a warning alone would leave the newest rows out of most captures of a busy lane. Why a limit: a lane that prints faster
  than xterm parses would never be captured.
- If output is still unparsed at the limit, the message says that the newest rows are only in `history.bin`.
- `capture.json` records `unparsedChars`, `heldOutputChars`, `readAt` (when the buffers were read) and `history.lastOutputAt` (when the lane
  last printed). If `lastOutputAt` is later than `readAt`, `history.bin` can have rows that the buffers do not.
- The counter is a private xterm field. A canary test fails if it is renamed.

### Size history
Main did not have it, so I added it. Main notes each size the pty is given and how much output came before it, as far back as
the kept output. `history.sizes[].fromByte` is the offset in `history.bin`. A few bytes after it can still be in the old size, because the
app learns of the change a moment later.

## Results
- Root and electron typechecks: pass.
- Electron suite, once: 91 files, 1759 tests, pass.
- Renderer tests touched or related: 4 files, 89 tests, pass. The full renderer suite was not run, as asked.
- The tests for L1, L2, the size history, L3, L4 and the request check were each seen to fail with that fix undone. The mouse mode, position and
  pixel size have tests that I did not check that way.
- Merges without conflicts into main `a96fd71`, and with `operator/preview-tools-step1-followups` and `operator/terminal-scroll-hold`. Tests were not run on a merged
  result.

## To try by hand
Capture a live lane from the View menu while it prints, and one that is suspended. Check the two messages and the README.
