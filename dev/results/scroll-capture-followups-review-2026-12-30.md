# Review: follow-ups to the scroll hold and capture reviews

Date: 2026-12-30. Branch `operator/scroll-capture-followups` @ `df145c4`, last code commit `b804bf6`. From main `118d907`, into which it merges cleanly.

## Verdict: MERGE

R1, C1, C2 and C3 are fixed. I found only nits.

## Nits
- **N1.** A `captures` folder that the user cannot read (mode 300, for example) now makes the capture fail with "EACCES: permission denied". Before, the mode was repaired first. Unlikely, and nothing is lost.
- **N2.** When the lane closes during the wait and main still has its bytes, the message is the ordinary "Lane output captured". It does not say that the terminal buffers are missing (by reading).
- **N3.** One line of the README in a capture is now about 135 characters long, and the others about 100.

## The four points in the brief

### 1. R1, leftover wheel pixels: fixed
My three reproductions, in Chromium with the real TerminalPane, each followed by 30 new lines:

| Case | Before | Now |
|---|---|---|
| 20 touches of 1 px, 0.4 s apart, a new line between | leaves the bottom at the 9th | still following |
| 13 px up, 5 s pause, 1 px up | leaves the bottom | still following |
| 27 or 28 px up, type a letter, 1 px up | 31 rows behind | still following |

**Slow scrolling and momentum still add up:**
- 60 events of 1 px, 50 ms or 200 ms apart: 6 rows both times.
- 60 events of 2 px, 100 ms apart: 10 rows.
- A simulated momentum scroll that slows down to 1 px: 36 rows, and its pixels are worth 36.1.
- The earlier cases pass: 0 of 60 events are thrown back.

**Events more than 300 ms apart:** I found no ordinary device that this stops.
- **Notched mouse.** Chromium reports one full step (`wheelDeltaY` 120) for each notch on macOS, however slowly the wheel turns. The code counts that as 50 px, more than the 18 px of a row. Five notches one second apart moved 10 rows, 2 for each notch. Without the pause rule it is 13, because the part rows add up. That difference is small. Source: [Chromium's wheel event code for macOS](https://github.com/chromium/chromium/blob/main/components/input/web_input_event_builders_mac.mm). I read the current version, not the one in Electron 43.4.1.
- **Trackpad and Magic Mouse.** They send many small events close together.
- **What does stop:** a device or program that sends single events of less than about 14 px, more than 300 ms apart. I know of no such accessibility device, but I did not test any.

### 2. C3, a link swapped in: fixed
- A link that is already there is refused. Its target stays empty and keeps its mode.
- The new test swaps a link in before every file system call, in three ways. It passes. Reading the code, I found no call without a check around it.
- Descriptors are closed. The number of open ones was 14 before, after 60 captures, after 60 failed writes and after 60 refused captures.
- A capture works when neither `captures/` nor the folder above it exists. The modes are 700 for the folders and 600 for the files. It also works when `~/.operator` itself is a link, as before.
- A failed write leaves no folder behind.

Code's statement of what remains is right: a program that puts a link in and the folder back between two checks can still get a file's content written in its target. It runs as the same user, so it can read the captures anyway. I would not do more here.

### 3. C1, size history: fixed
Resizes with no output between them leave one entry, and a capture drops old sizes when it reads them. After the oldest output was dropped, with five resizes in a row each time, 29 offsets were right and 0 wrong. Only one entry has offset 0.

### 4. C2, lane closed during the wait: fixed
The new message appears when nothing is left. When main still has the bytes, they are written. A lane that never had a terminal still gets the old message. All three are covered by tests, which pass.

## What I ran
- Typechecks (root and both electron configurations): pass.
- 140 renderer tests in 5 files, with the 40 Chromium cases and the write guard: pass.
- 17 electron tests in the two capture files: pass.
- My own probes for the wheel, descriptors, folders and offsets.

Main has not moved since the branch was made, so the merged result is the branch itself. Not run: the full suites, a real trackpad or mouse, the Electron app.
