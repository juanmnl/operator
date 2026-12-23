# Terminal link previews: fixes for Review #4826

Date: 2026-12-23. Branch `operator/41cfc0`, on top of `1578906`. Code through `18146e7`.
Not merged, not pushed.
Review: `dev/results/terminal-link-previews-rereview-2026-12-23.md` (in the main checkout).

M1, M2, L1, L2 and L5 are fixed, one commit each, each with a test that fails without the fix.
L3 and L4 are unchanged and listed under known limits, as asked. A visit still does not end on
a lane switch. One further commit fixes a wrong message seen in the running app.

## Commits

| Finding | Commit | What changed | Test (fails without the fix) |
|---|---|---|---|
| M1 | `dd6a44d` | The pin and the path are held with the storage key they were read for and are read during the first render (`useLaneValue`). The server list is held with its terminal and with whether that terminal has answered. A visit is compared with the lane's address only after this terminal's first `sessionPorts` answer; until then it is shown with its strip. | `components/session/preview-visit.test.ts`, 5 tests with the real `AppPreviewPanel` held as DashboardView holds it. All 5 failed without the fix |
| L1 | `e4cd234` | A visit is not recorded in the Preview's address history. During a visit the bar's Back arrow leaves the visit. Only Keep stores a visit's address. | Same file, 3 tests (Back then Forward; strip Back then Back and Forward; Keep). 1 failed without |
| L2 | `6d0fb94` | The switch to the web source happens once per visit and is recorded per lane with the source it replaced. "Back to the lane's address" and the Back arrow restore the Electron source when the visit replaced it. Returning to a lane does not switch again. | Same file, 5 tests. 4 failed without |
| M2 | `400bf2f` | Main returns no bytes for a raster file whose pixel size it cannot read: new refusal `not-readable`, shown as "Not a readable image". A GIF's size is the larger of its logical screen and its first frame's right and bottom edges. Raster bytes under an `.svg` name are held to the pixel limit. | `image-dimensions.test.ts`, `image-preview.test.ts`: the three measured files and 8 more cases. 11 failed without |
| L5 | `25f00b8` | The JPEG and GIF scans stop after 16 fill bytes before one marker (`JPEG_MAX_FILL_BYTES`) and after 4096 blocks before the frame header (`HEADER_MAX_BLOCKS`). | `image-dimensions.test.ts`, 5 tests. 4 failed without. 20 MB of `0xff`: under 20 ms, was 91 ms here and 1.7 s in the review |
| Follow-up | `18146e7` | During a visit to a port where nothing answers, the empty state named the lane's pin ("Nothing is answering at 1422"). It now names the visit's address. | `preview-visit.test.ts`, 1 test. Failed without |

The three measured files, through `imagePreview`:

| File | Before | Now |
|---|---|---|
| GIF, 1 x 1 screen, 60000 x 60000 first frame | `ok` | `too-many-pixels`, 60000 x 60000 |
| JPEG, 65500 x 65500, one stray byte between segments | `ok` | `not-readable` |
| BMP header, 30000 x 30000, named `.png` | `ok` | `not-readable` |

Note on `e4cd234`: one source-text check in `terminal-link-wiring.test.ts` (the strip button's
handler) fails at that commit and is corrected in `6d0fb94`. Every later commit is green.
The source-text test for the old L2 effect was removed in `6d0fb94`; the real-panel tests
replace it.

## Checks, on the final tree (`18146e7`)

| Check | Result |
|---|---|
| `cd electron && npm run typecheck` (main and renderer) | exit 0 |
| `cd electron && npm run build:main` | exit 0 |
| `cd electron && npx vitest run` | 77 files, 1318 tests passed |
| `npm test` (root) | 162 files, 2755 tests passed |

## Checked in the running app

Isolated instance with its own `OPERATOR_DIR` and a stand-in for the CLI. One lane, stored
address `:1422/index.html`, dark theme. Stopped afterwards; ports 1422 and 9341 no longer answer.

| Case | Result |
|---|---|
| M1: side panel closed, click `http://localhost:1422/` | The Preview mounts on the click and shows `http://localhost:1422`, with the strip. Stored pin and path unchanged |
| M1: click the link to the lane's own address (`:1422/index.html`) | Shown without a strip, as before |
| L1: Back arrow from that visit, then Forward | Frame back on `:1422/index.html`, no strip, stored pin and path unchanged |
| L1: visit `:4000/visited`, Back arrow, Forward | Same: stored path still `/index.html` |
| L2: source on Electron app, click `:4000/visited` | Source switches to Web, strip shown |
| L2: "Back to the lane's address" | Source is Electron app again, strip gone |
| L2: a second visit, left with the Back arrow | Switches to Web, then back to Electron app |
| Follow-up: visit `:4000/visited`, nothing serving it | "Nothing is answering at localhost:4000/visited." |

Screenshots are in `dev/results/terminal-link-previews-fixes-2-2026-12-23/`:
`m1-root-link-with-stored-path-dark.png`, `l2-back-restores-electron-source-dark.png`,
`visit-nothing-answers-dark.png`.

## Not verified

- The lane-switch cases of M1 and L2 in the running app. The instance had one lane; they are
  covered by the real-panel tests only.
- M1 with a lane that also serves 5173, in the running app. Real-panel test only.
- L2 with an Electron window attached. The Electron source showed its empty state in the
  instance.
- M2 and L5 in the running app, and the three files in a real decoder. Unit tests on header-only
  files, as in the review.
- The light theme, for this round. The only visible changes are one line of text and when the
  existing strip appears.
- Still open from the first round: an https page that loads, Escape against the real Claude
  Code, ⌘-click, the system viewer and a click on an external URL.

## Known limits

From the review, left as they are:

- L3: an `https://localhost` server with an untrusted (self-signed) certificate probably shows
  as not running. The Preview's check treats any fetch error as down, and main has no
  certificate handler. "Open in browser" and ⌘-click remain. Read from the code; not tested.
- L4: real paths the tighter rule no longer links. They show no link, not a wrong one:
  - a folder with a comma, semicolon or colon before a space (`/Users/me/Acme, Inc/a.png`);
  - a name with an extension-like part before a space (`/Users/me/node.js demo/a.png`,
    `logo.final copy.png`);
  - a quoted value after `=` (`OUT="/tmp/shots/a.png"`);
  - a folder directly under the root whose name has a space (`/My Folder/a.png`);
  - a sentence with no punctuation before the image name still reads as one path
    (`/tmp/output folder shot.png`).

New with these fixes:

- A raster image is previewed only when main can read its size. A JPEG with stray bytes between
  segments, more than 16 fill bytes before a marker or more than 4096 segments before its frame
  header, a GIF with more than 4096 blocks before its first frame, and a BMP, AVIF or other
  format under a `.png`, `.jpg`, `.gif` or `.webp` name all show "Not a readable image". The
  system viewer is still offered by ⌘-click.
- A GIF's size is taken from its screen and its first frame. A later frame larger than both is
  not read.
- A visit is not in the address history, so Forward does not return to a visit that was left.
- A click on the address the lane shows anyway has its strip until the lane's first
  `sessionPorts` answer, then the strip goes. This is the wait that fixes M1.
- The Preview's source (Web or Electron app) is one setting for the panel, not one per lane, as
  before these changes.
