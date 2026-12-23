# Review: terminal link previews

Branch `operator/41cfc0` @ 98a07d6 (code in cff443a) against `main` @ e30d17d. Reviewed 2026-12-23.

## Verdict: HOLD

Fix M1 to M5 first. Each fix is small and stays inside the files this branch already changes. The main reasons are:

- a click on an `https://localhost` link, which works on main, now opens a page that cannot load (M1);
- an image-named pipe can stop all file work in the main process (M2);
- the brief requires a canary test for the private xterm fields, and there is none (M3).

Nothing on the branch writes to a pty. The renderer can get bytes from a file that is not an image only through a race that needs another local process (L1).

## Checks run

| Check | Result |
| --- | --- |
| Root `tsc --noEmit` | exit 0 |
| `electron: npm run typecheck` | exit 0 |
| `electron: npm run build:main` | exit 0 |
| Root vitest | 158 files, 2689 passed |
| Electron vitest, branch, 4 runs | 1269 of 1269 in runs 1 and 2; one failure in runs 3 and 4 |
| Electron vitest, main, 4 runs | one failure in run 1; 1254 of 1254 in runs 2, 3 and 4 |

All three failures are the same test with the same wrong value (see check 7). The app was not launched. Statements about the running app come from the code or from Design's write-up and are marked.

## Medium

### M1. An `https://localhost` link opens as `http://` in the Preview
`src/renderer/lib/preview-port.ts:98` (`pinForUrl`), with `:193`

`pinForUrl` keeps the port and the path and drops the scheme. `pickPreviewUrl` then builds `http://localhost:<port>`. Measured: `https://localhost:8443/x` becomes `http://localhost:8443/x`.

Scenario: a dev server runs with TLS and prints `https://localhost:8443/`. The user clicks it. The Preview asks a TLS port for plain HTTP and reports that nothing is answering. On main the same click opens the browser at the right address, so this is a regression. Cmd-click still works.

Fix: pin an `https:` URL whole, as `pinForUrl` already does for a URL without a port, and add a test.

### M2. A named pipe with an image name blocks the main process's file work
`electron/src/main/image-preview.ts:46`

`open(real, 'r')` on a FIFO waits until something opens it for writing. The `isFile()` check comes after the open, so it never runs. Each request holds one of libuv's four threads.

Measured: four `imageInfo` calls on FIFOs named `.png` had not settled after 4.5 s, and an unrelated `fs.stat` in the same process did not finish in 3 s. They settled only when a writer opened each pipe.

Scenario: a path to such a pipe is on screen and the pointer rests on it four times. Transcript reads and every other asynchronous file operation in main then stop until the app restarts. An image-named pipe is rare. The consequence is severe and hovering is enough to cause it.

Fix: open with `O_RDONLY | O_NONBLOCK`. The existing `isFile()` check then refuses the pipe. Add a FIFO test.

### M3. No canary test covers the two private linkifier fields
`src/renderer/components/terminal/TerminalPane.tsx:314`

`_activeLine` and `_lastBufferCell` appear in `TerminalPane.tsx` and in no test. The code fails safe: if `linkifier` or `_activeLine` is renamed, the callback returns and xterm behaves as on main. If only `_lastBufferCell` is renamed, the code sets an unused property, and a link under a pointer that stays in the same cell is not found again.

Scenario: an xterm upgrade renames a field. The defect Design fixed (a rewritten row keeps its old links) returns, and every test passes. The existing exact-version pin test makes an upgrade deliberate, but it does not name this dependency.

Fix: add a canary beside the `resyncViewport` one in `terminal-activation.test.ts`. That file's `longPane` helper works for it: on a really opened Terminal, `_core.linkifier` is an object and `_activeLine` is `-1`. `_lastBufferCell` is not a property until the first mouse move, so a presence check fails on a new terminal. Test it after a mouse move, or test the behaviour: rewrite a row and check that the provider is asked again.

### M4. Clicking the same image again shows the old version
`src/renderer/views/DashboardView.tsx:556`, `src/renderer/components/session/ImagePanel.tsx:29`

The click handler leaves the state unchanged when the path is the same, and `ImagePanel` reads the file only when `path` changes. A probe confirmed one read across two renders with the same path.

Scenario: an agent writes `/tmp/shot.png` and the user opens it. The agent fixes the layout and writes the same file. The user clicks the new link. The hover card shows the new image and the panel keeps showing the old one, with the old size. Switching tabs and back reloads it. Agents often reuse a screenshot path, so the user can judge a fix from a stale picture.

Fix: keep a sequence number with the path, as `pinSeq` does for the Preview, and read again on each click.

### M5. There is no limit on pixel dimensions, and hovering is enough to decode
`electron/src/main/image-preview.ts:52`, `TerminalLinkCard.tsx:112`, `ImagePanel.tsx:72`

The 20 MB cap applies to the compressed file. Measured: a valid 30000 x 30000 PNG is 109,445 bytes and main returns it as `ok`. Decoded at four bytes per pixel it is about 3.6 GB.

I did not load it in Electron, so whether Chromium refuses it, slows down or ends the renderer is not established. The renderer has already run out of memory in this project, and it draws every lane.

Fix: read the width and height from the header in main, and refuse above a pixel limit such as 100 million, with the "Too large to preview" message. SVG has no equivalent header, and a small SVG can also be expensive to draw; a lower byte cap for SVG would reduce that.

## Low

- **L1. The path can be swapped between the check and the read.** `image-preview.ts:36` and `:46`. The header at line 12 says it cannot. `realpath` and `open` are separate steps, and only size and type come from the handle. With a second process swapping a real image and a symlink to a text file, 511 of 4942 calls returned the text file's contents as `ok`. An attacker needs a local process that can already write there, and the bytes go only to the renderer, so the exposure is small. After opening, resolve the path again and compare its device and inode with the handle's, or correct the comment. `imagePathForSystem` has the same gap before `shell.openPath`.
- **L2. A localhost click has no visible effect while the Preview's source is "electron".** `AppPreviewPanel.tsx:174` and `:1150`. The click changes the pin, but nothing sets `source` back to `web`, so the panel keeps showing the Electron app or its empty state.
- **L3. A localhost click replaces the stored pin permanently.** `DashboardView.tsx:560`. A Preview that followed the lane's server becomes pinned to the clicked port, and a pin the user set is overwritten. If the server later moves from 5173 to 5174, the Preview stays on 5173. Leave the Preview unpinned when the clicked port is the one it would choose itself.
- **L4. The panel toggle is disabled while an image is available.** `session-layout.ts:115`. `panelToggleBlocked` does not know about the Image tab. With Preview in the main view and Design off, closing a panel that shows an image leaves the toggle disabled. The image comes back only by clicking the link again.
- **L5. "File not found" is shown for files that exist.** `TerminalLinkCard.tsx:100`. Permission errors and symlinks to other file types get this text. A file named `.png` that is not an image is accepted, and neither `<img>` has an `onError`, so the card and the panel show an empty area.
- **L6. Ordinary text can be taken as an image path.** `/logo.png` in `src="/logo.png"`, `/review the file shot.png`, and `/tmp/a.txt, then shot.png` all become links. The card says "File not found" and nothing is opened. While the CLI has mouse tracking on, a click on that text no longer reaches the CLI. Only the last form is in the write-up's known limits.
- **L7. The path pattern is quadratic on repeated openings.** `terminal-links.ts:99`. 24,000 characters of `(/a` took 1.77 s, and an artificial minified pattern took 500 ms. Real minified files (xterm, react-dom) took at most 2.2 ms per 25,000 characters. Cap the length of a match, for example at 1024 characters.

## Answers to the seven checks

**1. Image reading.** Relative paths, `~/`, `file:` strings, NUL bytes, directories and non-image extensions are refused. A symlink to a non-image is refused except in the L1 race. In the renderer, `file:` URLs with another host are not treated as images. Encoded characters are decoded and then pass the same checks in main; `%2F` and `%2e%2e` give no access beyond what a plain path gives. Size is checked before and after the read. Content is not inspected, so any regular file with an image extension is returned. The bytes are used only as the `src` of an `<img>` in both components. Browsers run no script and load no external resources for an SVG used that way. I found no inline SVG, `<object>`, `<embed>`, `<iframe>` or `dangerouslySetInnerHTML` in either. This SVG conclusion comes from the code and the standard, not from a test in the app.

**2. Hover cards.** SessionItem and ProjectRail cards open and close as before. Their trigger is the row, and `contains` covers its children, so moving within the row keeps the card. They do not stay open while the pointer moves from the trigger to the card, and they did not on main either: both have `pointer-events: none`, so the pointer is over whatever lies beneath and `mouseleave` closes them. They hold no controls, so nothing is lost. The link card does stay open, because it reports its own box. This is from the code; Design did not check the sidebar cards in the app either. The cost per `mousemove`, measured in jsdom, is 0.03 microseconds with no card and 3.6 microseconds with one tracked on a tree 40 elements deep. That is negligible.

**3. Linkifier and click paths.** For a rename, see M3. Clearing the fields is two assignments per parsed write. The real cost is that the next mouse move asks the link providers again for one wrapped line, at most once per move, and an idle pointer costs nothing. No renderer addon was added. Routing by code and unit tests:

| Link | Click | Cmd-click |
| --- | --- | --- |
| Local image | Image tab | system viewer |
| `localhost`, `127.0.0.1` | Preview tab | browser |
| Other http(s) | browser | browser |

All three click paths call the same function. There is no double open: with tracking on, a link found in the text has its mousedown and mouseup stopped before xterm sees them, and only the click handler acts. With tracking off, that handler returns at once. An OSC 8 link whose visible text is not a link still opens through xterm while the pty also gets the mouse report, as on main. `[::1]`, `0.0.0.0` and `*.localhost` go to the browser.

**4. Pty and focus.** No added line writes to a pty, and the write gate and submit queue files are not in the diff. The card is mounted at the dashboard root, outside the terminal, and prevents the default action of mousedown only on itself. That keeps focus in the terminal, so its buttons cause no focus report. The card does cover the rows under it, including a 4 px transparent strip, and a click there goes to the card. The Escape that closes a card also reaches the terminal, where it can interrupt Claude Code. That is right for a focused terminal, but the user should know it.

**5. Classification.** Correct for spaces and parentheses, trailing `.` and `)`, `[image] /path (151.2KB)`, and `:12:3` suffixes. `/tmp/a.txt` and `/tmp/a.png.txt` are not links. `https://h.com/x.png`, `//h/x.png`, `ftp://h/x.png` and `localhost.evil.com` are never read as local images. One exception concerns text after a URL ends: in `https://h.com/a[/b/x.png`, the URL stops at `[` and `/b/x.png` is offered as a local path. L6 lists the other false matches.

**6. Layout and Preview.** The new tab does not change which tab an existing saved layout restores. If the app restarts while the Image tab is showing, the panel comes back closed on Preview, even if Preview was open before the image. Opening an image moves no other surface. Port pinning still works, with the exceptions in M1, L2 and L3.

**7. Electron suite failures.** The branch does not cause them, and main shows the same. `transcript-stuck-tick.test.ts` failed in 1 of 4 runs on main and 2 of 4 on the branch, each time reporting `lane=t101` where `lane=t2` is expected. The test waits a fixed 20 ms for the first lane to be read (`settle`, line 153). When the read takes longer, the tick is still on `t101`. Load averages were 24 to 30 during the runs. Neither this file nor `worktree.test.ts` imports anything the branch changes, though the branch's extra test file adds a little load. Four runs each are too few to compare the rates. The 50 ms `worktree.test.ts` failure did not occur in my eight runs. Its cap starts before a step that can take longer than 50 ms under load, so Design's explanation is plausible, but I did not reproduce it.

## Recommended next steps

- Design: M1 to M5, and L1's comment at least. L2, L3 and L4 are small and in the same files.
- Code: in a separate change on main, make `transcript-stuck-tick.test.ts` wait for the hung read instead of a fixed 20 ms.
- User, in the running app before release: a click on an external URL, a Cmd-click, and a real Claude Code session. Design lists all three as unverified, and I did not check them either.
