# Re-review: terminal link previews

Branch `operator/41cfc0` @ 1578906 (code through 2feea90) against `main` @ 24baea2. Fixes for report #4814. Reviewed 2026-12-23.

## Verdict: HOLD

Two Medium defects remain, both in code added by the fixes:

- **M1.** A click on a localhost link can show a different page from the one clicked, with no message.
- **M2.** The new pixel limit does not apply when the image header hides the size or cannot be read.

Both fixes are small. Eleven of the twelve earlier findings are fixed as asked; M5 is fixed for normal files only (M2 below).

The branch merges into main without conflicts, and the merged tree passes both suites.

## Checks run

| Check | Branch 1578906 | Merged with main 24baea2 |
| --- | --- | --- |
| Root `tsc --noEmit` | exit 0 | exit 0 |
| `electron: npm run typecheck` | exit 0 | exit 0 |
| `electron: npm run build:main` | exit 0 | exit 0 |
| Root vitest | 161 files, 2741 passed | 161 files, 2741 passed |
| Electron vitest | 77 files, 1294 passed | 77 files, 1294 passed, in both of two runs |

The timing failure from the first review did not appear in these runs. I did not launch the app.

## Medium

### M1. A visit is ended before the Preview knows its own address, and the wrong page is shown
`src/renderer/components/session/AppPreviewPanel.tsx:277`, `:133`; `src/renderer/lib/preview-port.ts:134`

A visit that matches the Preview's own address is ended at once. On the first render after the panel mounts, that address is not known yet: the server list is empty and `pathInput` is `''` until an effect reads the stored path. The comparison uses those placeholder values, ends the visit, and the real values load afterwards.

The panel mounts on the click whenever it was closed or on the Image tab, which is a usual state. I rendered the real component and reproduced two cases on the lane's reserved port:

| Situation | Link clicked | Page shown | Strip shown |
| --- | --- | --- | --- |
| Stored path is `/admin` | `http://localhost:1423/` | `http://localhost:1423/admin` | no |
| Lane also serves 5173 | `http://localhost:1423/` | `http://localhost:5173` | no |

The same comparison runs with the previous lane's values just after a lane switch. In a probe, lane B's visit to 5173 disappeared after switching to lane A, whose own address is 5173, and back.

Fix: compare only when the values belong to this lane and are loaded, meaning after the first `sessionPorts` answer and with the path read during the first render. A simpler alternative is to keep the visit and only hide the strip when the addresses match. Add a component test for both cases, because the current wiring tests only match source text.

### M2. The pixel limit can be bypassed
`electron/src/main/image-preview.ts:121`; `electron/src/main/image-dimensions.ts:26`, `:35`

When `pixelSize` returns null, the bytes go to the renderer with no limit. For GIF, the size read is not always the size decoded. Measured through `imagePreview`:

| File | Size read | Result |
| --- | --- | --- |
| GIF, 1 x 1 screen, 60000 x 60000 first frame | 1 x 1 | `ok` |
| JPEG, 65500 x 65500, one stray byte between segments | null | `ok` |
| BMP header, 30000 x 30000, named `.png` | null | `ok` |

Current upstream sources show these can reach a decoder. Chromium's `image_decoder.cc` picks the decoder from the content, including BMP and AVIF, whatever the name says. The Wuffs GIF decoder enlarges the image to hold the first frame. libjpeg-turbo skips stray bytes between segments with a warning. I used header-only files and did not decode them in Electron.

This needs an unusual or hostile file, so it is less likely than the original M5. The consequence is the same: a hover can start a multi-gigabyte decode.

Fix: refuse a raster file whose size cannot be read, with "Not a readable image". That covers JPEG, BMP and AVIF. For GIF, use the larger of the screen size and the first frame's right and bottom edges.

## Low

- **L1. Forward stores a visit's path without Keep.** `AppPreviewPanel.tsx:382`. Visits enter the toolbar history. After a visit to `:4000/visited`, Back and then Forward changed the stored path from `/home` to `/visited` and showed the page without the strip. The stored port did not change, so the lane's own server opens at the wrong path after a reload.
- **L2. The Electron source is not restored after a visit.** `AppPreviewPanel.tsx:186`. A visit switches the source to web, and "Back to the lane's address" leaves it there. The effect also depends on `storageKey`, so a user who picks Electron during a visit is switched to web again on returning to that lane. The source control restores it in one click.
- **L3. An `https://localhost` server with an untrusted certificate probably shows as not running.** `ping` treats any fetch error as down, and main has no certificate handler. A self-signed development certificate would then give "No app running for this session", where a browser offers a way past the warning. "Open in browser" and Cmd-click remain. This is from the code; neither Design nor I tested an https page that loads.
- **L4. Real paths the tighter rule no longer links.** `terminal-links.ts:121`. A folder with a comma, semicolon or colon before a space (`/Users/me/Acme, Inc/a.png`), a name with an extension-like part before a space (`/Users/me/node.js demo/a.png`, `logo.final copy.png`), and a quoted value after `=` (`OUT="/tmp/shots/a.png"`). These show no link, not a wrong one. I think the trade is acceptable, but the write-up's known limits should list them.
- **L5. Header scan time.** `image-dimensions.ts:31`. A 20 MB file of `0xff` bytes held main's thread for 1.7 s on this loaded machine. Only a contrived file does this. Limit the number of fill bytes skipped.

## Status of the findings in #4814

| Finding | Status | Evidence |
| --- | --- | --- |
| M1 https | Fixed | `https://localhost:8443/x` stays https; Keep stores the whole URL |
| M2 FIFO | Fixed | Four pipes refused in 22 ms, and an unrelated `stat` completed |
| M3 canary | Fixed | Two tests on a really opened Terminal cover both fields |
| M4 same path | Fixed | A sequence number goes up on each click and triggers a new read |
| M5 pixels | Partly | The 30000 x 30000 PNG is refused; see M2 above |
| L1 swap | Fixed | 0 leaks in 13,996 calls (511 in 4,942 before); 3,167 calls returned the real image |
| L2 Electron source | Fixed | The click now shows the page; see L2 above for what follows |
| L3 pin | Fixed | Nothing is stored on click; see L1 above for the Forward case |
| L4 toggle | Fixed | The Image tab counts, and the panel reopens on it |
| L5 messages | Fixed | Separate text per refusal, and `onError` on both images |
| L6 false links | Fixed | None of the reported examples is a link now |
| L7 quadratic | Fixed | 24,000 characters of `(/a`: 0.1 ms, was 1.77 s. Worst input I found: 211 ms |

## Answers to the seven checks

**1.** See the table above.

**2. `openChecked`.** Legitimate symlinks still work. The path is resolved first and `O_NOFOLLOW` applies to the resolved path, so only a link put there afterwards is refused. A symlink, a chain of two and a symlinked folder all returned the image; a symlink to `/etc/hosts` was refused. The device and inode comparison is sound: the bytes always come from a file that an image-named path resolved to after opening. A file replaced during those steps gives a brief "File not found", which is acceptable. The non-blocking open reads regular files normally. `imagePathForSystem` still hands over a path, and its comment now says so.

**3. `image-dimensions.ts`.** In 247,437 random inputs, no size was returned after a read past the end. Every loop step moves forward, so it cannot run forever. A JPEG with five million empty segments was handled at once. WebP VP8, VP8L and VP8X read the right fields, and VP8X gives the full canvas for animations. The under-reporting and the unreadable-size cases are M2.

**4. Escape.** The listener is installed once and is not removed with the card. It checks the store on each key and acts only while a card is open, which has the same effect. With no card, or one still waiting to open, Escape passes through. If a dialog or a lane question appears by itself while a card is open, the first Escape closes the card and the second reaches the dialog. The terminal find bar is opened by a key, and any key closes the card first. It cannot swallow more than one Escape per card. This is from the code and unit tests.

**5. Visits.** A click stores nothing, and Back restores the lane's address. Keep stores the address. Reload ends a visit because it is held in memory. **A lane switch does not end it:** each lane keeps its own visit, which returns with its strip when the user comes back. It never appeared in another lane. I think that is reasonable, but it differs from your description, so please confirm it. A visit to another lane's port shows that page with the strip, and only Keep makes it permanent. The exceptions are M1, L1 and L2.

**6. Path rule.** All the forms you listed are linked exactly, including `/Users/<name>/My Folder/...`, `file:` URLs and macOS screenshot names in English and Spanish. As a wider check, I took the 35 distinct image paths recorded in this project's Claude Code transcripts, and all 35 are linked exactly. All 35 are under `/private` and none has a space, so they say nothing about spaces. The rule about a space in the first directory should cost nothing in practice: no folder at the root of this Mac has one, and macOS keeps the root read-only. `/Volumes/My Disk/a.png` still works.

**7. Copy.** The wording is plain. Non-breaking spaces hold "The lane's" and "is kept." together, so neither can leave a single word on a line, and the two buttons wrap as a group. The card and panel messages are single short sentences. The screenshots I opened (the https visit in dark, and the earlier size-limit card) agree.

## Next steps

- Design: M1 and M2, then L1 and L2, which are in the same code. L3 and L4 at least as known limits.
- User: decide whether a visit should end on a lane switch. Before release, check an external URL click, a Cmd-click and Escape in a real Claude Code session; all are still unverified in the app.
