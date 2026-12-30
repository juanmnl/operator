# Lane output capture

Date: 2026-12-30. Branch `operator/lane-output-capture`, from main `4984ddd`. Code commit `3362e30`; this
file is the commit after it. Not pushed, not merged.

"Capture lane output…" is built, in the View menu and in ⌘K, and main keeps the last 2 MB of each lane's
output for it. The Electron app was not run, so the command has not been tried on a real lane.

## How to use it

**Use View, then Capture Lane Output…, not ⌘K, when it matters.** Opening the palette takes focus from the
terminal. A CLI that asked for focus events is told so, which is a write to the pty before the command even
runs, and it may repaint. The menu leaves focus where it is. I did not check this in the running app.

Capture before switching lanes, resizing, or opening the side panel, as the research report says.

## What it writes

`<OPERATOR_DIR or ~/.operator>/captures/<lane>-<UTC time>/`

| File | Content |
|---|---|
| `history.bin` | The bytes main keeps for the lane, oldest first, undecoded |
| `buffer-normal.txt`, `buffer-alternate.txt` | One line per row, blank rows included. The first two columns are `~ ` when the row continues the one above, else two spaces |
| `held-output.txt` | Only when a hidden pane is holding output that is not in the buffer yet |
| `capture.json` | Lane, terminal id, time, Operator and Claude Code versions, cols, rows, scrollback setting, each buffer's length, ybase and ydisp, buffer type, whether the pane is active, sizes, and whether older output was dropped |

- The folder is 0700 and each file 0600. Nothing sends them anywhere.
- The message afterwards says that the capture is private, that only your user account can read it, that it
  was not sent anywhere, and where it is. There is no dialog before, because a dialog takes focus.
- The folder is revealed after the files are written. Finder then takes focus from the lane.
- A suspended lane has no pane and no process, so there is nothing to capture. The message says so.
- An ended lane whose pane is still open can be captured.

**What "undecoded" covers.** node-pty hands main text that it has already decoded as UTF-8, and main
encodes it again, as before this change. Bytes from the CLI that are not valid UTF-8 are therefore already
replaced in `history.bin`. Escape sequences and valid text are exact.

**The two sides are not from the same instant.** The buffer is read first and main copies its bytes a moment
later, so during output `history.bin` can end slightly after the buffer. Output still in main's 16 ms batch
is in neither, because flushing it would change its delivery. The buffers have the composer ornaments
stripped, as the pane does; `history.bin` does not.

## History size and memory

`HISTORY_CAP` is 2 MB. What a renderer reload replays is unchanged: the old 256 to 512 KB window is now
`REPLAY_CAP`, and what it drops moves to a second store that only a capture reads. A longer replay was not
tried, so I do not claim it is safe.

A busy lane keeps between 2 MB and about 2.5 MB, not the 4 MB the research report estimated, because the
older part is dropped in blocks of about 256 KB. Scratch shells use the same code and are counted the same.

Measured in Node with the same rules, every lane having printed 6 MB:

| Message size | 20 lanes before | 20 lanes now | More per lane |
|---|---|---|---|
| 150 bytes | 23.8 MB | 58.9 MB | 1.8 MB |
| 4 KB | 8.8 MB | 44.4 MB | 1.8 MB |
| 64 KB | 7.6 MB | 45.1 MB | 1.9 MB |

So about 36 MB more in the main process with 20 busy lanes. A lane that has printed less than 512 KB costs
what it did.

## Cost of a capture

Reading a full 10,000-row buffer at 200 columns took 0.11 to 0.18 s in the test environment. The renderer
does nothing else during that time, and output sent to it waits and arrives in order. Main copies 2.5 MB in
under 1 ms and writes the files without blocking.

## Checks

- Root typecheck and both electron typechecks: exit 0.
- Full suites, once each: renderer 2957 passed (174 files), electron 1738 passed (89 files).

| Risky case | Test |
|---|---|
| Heavy output | 3,000 reads with 6 captures among them give the same messages, boundaries and order as without |
| History that starts mid escape or mid character | `history.bin` equals the bytes, invalid ones included |
| Replay unchanged | `history()` is compared with the old rule after uneven messages of up to about 700 KB |
| Hidden lane, unflushed output | The whole app with the lane behind the Preview: `active` is false, the held output is in the capture, and a second capture finds it still held |
| Suspended lane | Main answers "nothing" for an id it does not know, and the app says so and reveals nothing |
| Lane names | 14 names, among them `../../etc/passwd`, `..`, a null byte, emoji, an empty name and 400 characters |
| Privacy | File and folder modes, also when `captures` already existed with wider permissions; the message's text |
| Reads only | The whole app over the mock bridge: no write, resize, start, kill or lane switch reaches the bridge, and focus stays in the terminal. The scroll position is checked on a real xterm |

I broke four rules one at a time (flushing the batch, a larger replay window, default file permissions,
emptying the held output) and a test failed for each.

## Not run

The Electron app: the menu item, Finder's reveal, and a capture of a real Claude Code lane.

## Left alone

- Scrollback sizes, trimming and replay.
- "Dump terminal buffer (debug)" in ⌘K. The new command covers it, but it writes to a different folder and
  nothing asked for its removal.
- Captures are not deleted automatically. Each can be up to about 5 MB.

## Recommendation

Review reads `3362e30`. After it is released, the next lane with missing rows is captured from the View menu before
anything else is touched, and Research reads that folder.
