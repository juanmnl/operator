# Terminal link previews: fourth review of operator/41cfc0

Date: 2026-12-23. Range `460640c..2aca2c4` (code through `f4c5258`). The verdict is for the whole
branch against main @ `24baea2`. The app was not launched.

## Verdict: MERGE

The three fixes for Review #4833 work, and I found no new defect in the code. One low test gap was
opened by `f4c5258`; it can be closed after the merge. All suites pass on the merged tree.

## Findings

### L1. The GIF scan limits are no longer each covered by a test

`electron/src/main/image-dimensions.ts:64` and `:79`; test in `image-dimensions.test.ts`

I disabled each scan limit in turn and ran the test file:

| Limit disabled | Tests before `f4c5258` | Tests now |
|---|---|---|
| JPEG fill bytes (`:97`) | not run | 1 fails |
| JPEG segments (`:92`) | not run | 1 fails |
| GIF blocks (`:64`) | 1 fails, only on the 20 ms assertion | **none fails** |
| GIF data sub-blocks (`:79`) | none fails | **none fails** |
| Both GIF limits | not run | 1 fails |

The GIF test uses 4096 extensions with two sub-blocks each, so either limit alone stops it. The
comment in the test says the limits are pinned by the tests beside it. That holds for JPEG, not for
each GIF limit.

If someone later removed the limit at `:64`, a 20 MB file of empty blocks would hold main's thread:
the old test measured 75 and 156 ms for its two files on this busy machine. That is small, so this
is Low. The limits themselves work today.

Fix: two exact tests with no clock. One has 4097 empty extensions (`21 fe 00`) before the frame. The
other has one extension with 4097 one-byte sub-blocks. Removing the 20 ms assertion was still right,
because it failed on a busy machine.

## The five checks

**1. M1, port menu (fd344a9): fixed.** Real component, with `/home` as the stored path:

| Pin | Visit | Chosen | Page shown | Stored pin after |
|---|---|---|---|---|
| 5173 | 4000 | 4000 | `:4000/home` | 4000 |
| 4000 | 5173 | 5173 | `:5173/home` | 5173 |
| 4000 | 3000 | 3000 | `:3000/home` | 3000 |
| none | 4000 | 4000 | `:4000/home` | 4000 |
| 4000 | 5173 | 4000, its own pin | `:4000` | 4000 |
| 4000 | none (control) | 5173 | `:5173` | 5173 |
| 5173 | none | 5173, the lit row | `:4000`, the automatic choice | none (unpinned) |

In the first four rows I compared the whole of localStorage before and after. Only the pin changed.
The visit had ended once and the strip was gone. Back and Forward afterwards changed nothing.

The two no-visit tests that fail without the fix only because of the new attribute are acceptable.
They guard behaviour that the fix must not change, so they should pass with and without the
condition. I removed only the condition and kept the attribute: the three visit tests failed and
both no-visit tests passed, which is the result wanted.

**2. L1, crafted JPEG (6f4a50f): fixed.** My file from the last review is now refused as
`not-readable`; macOS still decodes it at 640 x 480. Of my 1,358 real JPEGs, none gave a different
answer from the reader at `460640c`. The 3 with no size are the same three gzip files as before.

**3. L2, Electron source (fa89f8b): fixed.** All cases start on the Electron source unless noted:

| Case | Source after the way back |
|---|---|
| One, two and three links | Electron |
| A link, switch to lane B and back, second link | Electron |
| A link, Electron chosen by hand | Electron |
| A link, Electron then Web chosen by hand | Web |
| Start on Web, a link, Electron by hand, two more links | Electron |
| Two links, then Keep | Web, with the kept address stored |
| After that Keep, one more link | Web, on the kept address |

One detail, not a defect: clicking the Web button while it is already lit during a visit also counts
as a choice by hand, so the way back then stays on Web.

**4. f4c5258: no test was lost.** Its diff renames one test and removes none. The fixture builders are
identical after the move, byte for byte. The count follows: 1318 at `460640c`, plus the new L1 test
collected twice is 1320, less the 17 tests of `image-dimensions.test.ts` that were collected a second
time is 1303. No test file imports another one now. The bounded scan is covered for JPEG and only
partly for GIF: L1 above.

**5. Suites, on the tree merged with main @ `24baea2`.** The merge has no conflicts. Each command ran
after the previous one ended, with nothing else of mine running.

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `build:main` | exit 0 |
| Root vitest | 162 files, 2764 passed |
| Electron vitest, run 1 | 77 files, 1303 passed |
| Electron vitest, run 2 | 77 files, 1303 passed |
| Electron vitest, run 3 | 77 files, 1303 passed |

There was no failure and no worktree timeout. The machine was not idle: the one-minute load average
was between 29 and 35 around the electron runs, from work outside this review. This is about the load
at which Design saw "counts uncommitted files and commits" reach its 30 s limit. I saw that same
timeout in the last review, at a load between 50 and 90. The branch changes neither that test nor the
code it covers.

## Known limits

I read the list in Design's write-up. It matches the behaviour I measured in the four reviews,
including a visit in lane A switching lane B to its web page, and the pixel limit not covering an
image inside an SVG. None of them blocks the merge.

## Not checked

- Nothing was checked in the running app in any of my reviews. Design checked parts of the second
  round there; the M1 and L2 fixes of this round have not been seen in the app by anyone.
- The suites were run on the merged tree only, not on the branch alone, as asked.
- How Chromium handles the crafted JPEG and the SVG.

## Recommendation

Merge. Design can add the two GIF tests afterwards. Before a release, someone should try the port
menu during a visit, and a link clicked with the Electron source on, in the running app.
