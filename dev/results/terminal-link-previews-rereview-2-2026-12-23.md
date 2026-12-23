# Terminal link previews: third review of operator/41cfc0

Date: 2026-12-23. Range `1578906..460640c` (code through `18146e7`), judged as a whole branch
against main @ `24baea2`. The app was not launched.

## Verdict: HOLD

One defect blocks the merge. During a visit, choosing the visited server in the port menu deletes
the lane's stored pin, and can load a different server from the one chosen. The fix is one
condition on one line. The five fixes for Review #4826 work for the cases reported there, and no
real image was refused.

This defect was already in the two earlier versions of the branch, and I missed it in both reviews.
It is not on main in practice: the line exists there, but there are no visits for it to go wrong with.

## Defects, by severity

### M1. The port menu deletes the lane's pin during a visit

`src/renderer/components/session/AppPreviewPanel.tsx:1016`

    commitOverride(isCurrent && override ? '' : String(sp.port))

A click on the row that is already lit means "unpin". `isCurrent` is `pick.port === sp.port`, and
during a visit `pick` is the visit. `override` is still the lane's pin. So the visit's row is lit,
and clicking it clears a pin the user did not choose.

Scenario, run with the real component. The lane serves 4000 and 5173 and is pinned to 4000:

1. Click `http://localhost:5173/v` in the terminal. The Preview shows it, and the strip says the
   lane's own address is kept.
2. Open the port menu and choose `:5173`, to stay on that server.
3. The stored pin 4000 is deleted, the visit ends, and the frame loads `:4000`.

| Pin | Visit | Chosen | Page shown | Stored pin after |
|---|---|---|---|---|
| 4000 | 5173 | 5173 | **4000** | **deleted** |
| 5173 | 4000 | 4000 | 4000 | **deleted** |
| 4000 | 3000 | 3000 | 3000 | **deleted** |
| 4000 | none (control) | 5173 | 5173 | 5173 |

In rows 2 and 3 the right server appears only because it is the automatic choice. It can change
later, because nothing is pinned.

Fix: treat the lit row as "unpin" only when there is no visit
(`isCurrent && override && !liveVisit`). I tried this in a scratch copy: all three cases then show
and pin the chosen port, and the 14 tests in `preview-visit.test.ts` still pass. It needs a test
with the first row of the table.

### L1. A crafted JPEG can still be reported smaller than it decodes

`electron/src/main/image-dimensions.ts:103`

libjpeg does not treat `FF 00` as a marker: it skips those bytes and looks for the next one. This
reader treats `00` as a segment with a length and jumps by it. A file can use that jump to land on
a false frame header inside a comment.

I built one: main answered `ok`, 10 x 10. macOS ImageIO read the same file as 640 x 480 and decoded
it at that size. The same layout with a real size of 65500 x 65500 would pass the pixel limit. I did
not run it in Chromium; that part is from libjpeg-turbo's `next_marker`.

It takes a file made for the purpose, so it is Low. Fix: return null when the marker is `0x00`.
In the scratch copy this refused the crafted file and no additional real JPEG out of 1358.

### L2. After two visits in a row, the way back does not restore the Electron source

`src/renderer/components/session/AppPreviewPanel.tsx:214-222`

Start on the Electron source, click one localhost link, then another. The second visit records
"replaced: web", because the first had already switched it. "Back to the lane's address" then shows
the web page, not the Electron app. Fix: when a lane already has a record, keep its `from` value,
unless the user changed the source by hand during the first visit.

### L3. A visit in lane A changes what lane B shows

Same effect. The source is one setting for the panel. With both lanes on the Electron source, a
click in lane A switches the panel to web, and lane B then shows its web page (`:1424` in the test)
with no strip. After "Back" in lane A, lane B shows the Electron app again. Lane B never shows lane
A's address, and nothing stored changes.

A manual source change already carried over between lanes. What is new is that a link click in one
lane now does it. It is acceptable for this merge. A source per lane would fix both L2 and L3.

### L4. The pixel limit does not cover an image embedded in an SVG

`electron/src/main/image-preview.ts:121`

A 146 KB SVG holding a 30000 x 30000 PNG as a `data:` address is returned `ok`. The SVG byte cap
(2 MB) does not limit this. I did not test what Chromium does with it. This was so before these
commits. It should be listed as a known limit, or refused.

## The six checks

**1. M1 of #4826 (dd6a44d): fixed.** All three reproductions now show the clicked address with its
strip, and the visit is not ended:

- stored `/admin`, click on `:1423/`: shows `:1423/`;
- lane also serving 5173, click on `:1423/`: shows `:1423/`;
- lane B's visit to 5173 is still there after a switch to lane A and back.

The wait for the first `sessionPorts` answer cannot trap the user:

| Case | Strip |
|---|---|
| The answer never comes, and the click was on the lane's own address | Stays until the user leaves. The page is correct, and Back removes it |
| The call fails | Goes at once; a failure counts as an answer |
| The terminal ends (`terminalId` null) while the answer is pending | Goes |

**2. L1 of #4826 (e4cd234): fixed for the address history, not for the port menu.**

| Route during a visit | Stored values |
|---|---|
| Back, Forward, strip Back then both arrows | Unchanged (Design's real-panel tests) |
| Reload | Unchanged |
| Path field: Enter, Escape, blur | Unchanged; the field is read-only |
| "Other port or URL…", then clicking away | Unchanged, but the visit ends |
| Port menu, the visit's row | **Pin deleted: M1 above** |
| Keep | Stored, as intended |

**3. L2 of #4826 (6d0fb94): fixed for one visit.** Design's tests cover a visit made while already
on Web. Two visits in a row do not restore: L2 above. Keep from the Electron source stores the
address and stays on Web, which is right. Lane A can change what lane B shows: L3 above.

**4. M2 and L5 of #4826 (400bf2f, 25f00b8): fixed.** The three files are refused as the write-up
says, by the tests on the branch. 20 MB of `0xff` now takes 0.08 ms.

- *GIF with a larger later frame: it does not matter in Chromium's decoder.* Wuffs enlarges the
  image only for the first frame (`decode_gif.wuffs:847`), which is what this reader uses. This is
  from its source.
- *WebP:* libwebp refuses a file whose canvas and frame sizes disagree, so reading the canvas is
  enough. This is also from its source.

Real files on this Mac, from the repository, `node_modules`, `/System/Library`, `/Library`,
`/Applications` and `/opt/homebrew`:

| Type | Files | No size read |
|---|---|---|
| PNG | 25,908 | 36 |
| JPEG | 1,358 | 3 |
| GIF | 504 | 0 |
| WebP | 15 | 0 |

- None of the 39 is a normal file of its type. 31 are Apple's private PNG variant for iOS. The
  other 8 are three gzip files, two Photoshop files, a TIFF, an icon file and a JavaScript file
  under image names.
- Of the 309 progressive JPEGs, none was refused. Nor were any of the 406 JPEGs with more than
  10 KB of metadata.
- No file was over the pixel limit.
- Sizes matched macOS `sips` in all 3,863 files compared (every JPEG, GIF and WebP with a size, and
  one PNG in 13), apart from 2 that `sips` could not read.
- WebP is the thin part of this sample, with 15 files.

**5. Coverage: nothing else lost.** The removed source-text test checked that a visit switches to
the web source. I removed that switch from the code, and 2 of the 14 real-panel tests failed.
`18146e7` removes no test and adds one.

**6. e4cd234 being red on its own: acceptable.** It is one source-text check, corrected in the next
commit. Someone bisecting should skip that commit. A second test also failed there, in all 4 of my
runs: "a click on the address the lane shows anyway is ended", which used fixed waits. The final
version controls the answer directly and passed in all 4 repeat runs.

## Suites

| Check | Branch `460640c` | Merged with main `24baea2` |
|---|---|---|
| Typecheck, root and electron | exit 0 | exit 0 |
| `build:main` | exit 0 | exit 0 |
| Root vitest | 162 files, 2755 passed | 162 files, 2755 passed |
| Electron vitest, first run | 1317 passed, 1 failed | 1315 passed, 3 failed |
| Electron vitest, rerun | 77 files, 1318 passed | 77 files, 1318 passed |

The merge has no conflicts. All four failures in the first electron run were 30 s timeouts in
`worktree.test.ts` and `worktree-cleanup-gaps.test.ts`, which this branch does not change. I had
started both trees' suites together, and the load average was between 50 and 90. The reruns were done
one after the other.

## Not checked

- Nothing was checked in the running app.
- The crafted JPEG and the SVG were not tried in Chromium.
- #4826's L3 (self-signed https) and L4 (paths no longer linked) are unchanged and remain
  acceptable as known limits.

## Recommendation

Design fixes M1 with a test. L1 is a one-line change and can go in the same commit set. L2, L3 and
L4 can follow the merge. The next review needs only those changes and the suites.
