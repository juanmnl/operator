# Terminal link previews: fixes for Review #4833

Date: 2026-12-23. Branch `operator/41cfc0`, on top of `460640c`. Code through `f4c5258`.
Not merged, not pushed.
Review: `dev/results/terminal-link-previews-rereview-2-2026-12-23.md` (in the main checkout).

M1, L1 and L2 are fixed, one commit each, each with a test that fails without the fix. L3 and L4
are unchanged and listed under known limits. One further commit changes tests only.

The electron suite did not pass in every run. The failures are in two test files this branch
does not touch; the detail is under Checks.

## Commits

| Finding | Commit | What changed | Test (fails without the fix) |
|---|---|---|---|
| M1 | `fd344a9` | In the Preview's port menu the lit row means "unpin" only when there is no visit (`isCurrent && override && !liveVisit`). During a visit every row pins the port chosen. | `components/session/preview-visit.test.ts`, real panel: the three rows of the review's table, the control row, and the lit row with no visit still unpinning. The three visit tests fail on behaviour without the fix. The two no-visit tests fail without it only because they find the menu row by an attribute the fix adds |
| L1 | `6f4a50f` | `FF 00` where a JPEG marker belongs gives no size, so main refuses the file. | `image-dimensions.test.ts`: a file whose `FF 00` step carries the old reader over a real 640 x 480 frame header onto a 10 x 10 one. Failed without |
| L2 | `fa89f8b` | A lane's record keeps the source from before its visits began, so a second link does not record Web as what was replaced. A source the user chooses by hand during a visit is marked: the next visit starts from it, and the way back leaves the source alone. | `preview-visit.test.ts`, real panel, 4 tests (two links, three links, a source chosen by hand, a second link after that). 3 failed without |
| Tests | `f4c5258` | The image fixture builders move to `image-test-files.ts`: imported from a test file, they made that file's tests run twice. The bounded-scan test no longer asserts a 20 ms limit, which failed once in a full run on a busy machine; the fill-byte and block limits are pinned by the tests beside it. | Test-only |

M1, the review's table, now:

| Pin | Visit | Chosen | Page shown | Stored pin after |
|---|---|---|---|---|
| 4000 | 5173 | 5173 | 5173 | 5173 |
| 5173 | 4000 | 4000 | 4000 | 4000 |
| 4000 | 3000 | 3000 | 3000 | 3000 |
| 4000 | none (control) | 5173 | 5173 | 5173 |

After choosing a port during a visit, the page is that port at the lane's stored path, not the
visit's path. Keep is what stores the visit's whole address.

L1, real JPEGs: 833 `.jpg` and `.jpeg` files from this repository, the main checkout's
`node_modules`, `/System/Library` and `/opt/homebrew`, read with the reader before and after
the change. All 833 gave a size both times, and no size changed.

## Checks, on the final tree (`f4c5258`), run one after the other

| Check | Result |
|---|---|
| `cd electron && npm run typecheck` (main and renderer) | exit 0 |
| `cd electron && npm run build:main` | exit 0 |
| `npm test` (root) | 162 files, 2764 tests passed |
| `cd electron && npx vitest run`, run 1 | 77 files, 1303 tests passed |
| the same, run 2 | 1 failed, 1302 passed: `worktree.test.ts`, "a clone that hits the time cap" |
| the same, run 3 | 2 failed: `transcript-stuck-tick.test.ts`, "is logged with its lane after 30 s", and `worktree.test.ts`, "counts uncommitted files and commits", which timed out at 30 s |

About the failing runs:

- The machine's load average was about 37 during these runs.
- This branch changes neither `worktree.test.ts` nor `transcript-stuck-tick.test.ts`, nor the
  code they test. The first review saw the time-cap and hung-tick failures on main too, and Code
  has a fix for those two on `operator/timing-tests` (not merged).
- The third, "counts uncommitted files and commits", is a test that runs git and hit its 30 s
  limit. I have not seen it fail before and did not look for its cause.
- The electron test count went from 1320 to 1303 because of `f4c5258`: the tests of
  `image-dimensions.test.ts` are no longer collected twice. No test was removed.
- Before `f4c5258`, one full run failed on this branch's own 20 ms assertion. That assertion is
  gone.

## Not verified

- The app was not launched for this round. M1 and L2 are covered by tests that render the real
  panel; L1 by unit tests and the 833 real files.
- The crafted JPEG in a real decoder. The test file is built to the review's description.
- Still open from earlier rounds: the lane-switch cases in the running app, L2 with an Electron
  window attached, the image-size refusals in a real decoder, an https page that loads, Escape
  against the real Claude Code, ⌘-click, the system viewer, a click on an external URL, and the
  light theme for rounds 2 and 3.

## Known limits of the branch

The Preview and visits:

- An `https://localhost` server with an untrusted (self-signed) certificate probably shows as
  not running. The Preview's check treats any fetch error as down, and main has no certificate
  handler. "Open in browser" and ⌘-click remain. Read from the code; not tested.
- The Preview's source (Web or Electron app) is one setting for the panel, not one per lane. A
  link clicked in lane A switches the panel to Web, and lane B then shows its own web page with
  no strip until "Back" in lane A. Lane B never shows lane A's address, and nothing stored
  changes (#4833 L3). A source per lane would remove this.
- A visit does not end on a lane switch. Each lane keeps its own, and it returns with its strip.
- A visit is held in memory, so a reload of the window ends it.
- A visit is not in the address history. Forward does not return to a visit that was left.
- A click on the address the lane shows anyway has its strip until the lane's first
  `sessionPorts` answer. If that answer never comes the strip stays until the user leaves.
- During a visit to a whole URL (an https address) the path field shows `/`, because the path is
  part of the URL. The same is true of any pinned external URL.

Image previews:

- The pixel limit does not cover an image embedded in an SVG. A 146 KB SVG holding a
  30000 x 30000 PNG as a `data:` address is returned. The SVG byte cap (2 MB) does not prevent
  it. What Chromium does with such a file was not tested (#4833 L4).
- A raster image is previewed only when main can read its size. These show "Not a readable
  image": a JPEG with stray bytes or `FF 00` between segments, more than 16 fill bytes before a
  marker, or more than 4096 segments before its frame header; a GIF with more than 4096 blocks
  before its first frame; a BMP, AVIF or other format under a `.png`, `.jpg`, `.gif` or `.webp`
  name. ⌘-click still offers the system viewer.
- A GIF's size is taken from its screen and its first frame. The review found from the decoder's
  source that a larger later frame does not enlarge the image.
- Main does not inspect an image beyond its size header. A sound header on a damaged body is
  returned, and the card and the panel then say "Not a readable image" when it fails to load.
- ⌘-click hands the system viewer a path. The checks describe the path as it was at that moment.

Which text becomes a link:

- A sentence with no punctuation before the image name still reads as one path
  (`/tmp/output folder shot.png`).
- Real paths that are no longer linked. They show no link, not a wrong one:
  - a folder with a comma, semicolon or colon before a space (`/Users/me/Acme, Inc/a.png`);
  - a name with an extension-like part before a space (`/Users/me/node.js demo/a.png`,
    `logo.final copy.png`);
  - a quoted value after `=` (`OUT="/tmp/shots/a.png"`);
  - a folder directly under the root whose name has a space (`/My Folder/a.png`).
- An image path longer than 255 characters in its first folder name, or 1024 after it, is not
  linked.
- Only local image files and http(s) URLs get a card. Nothing remote is fetched for a preview.

The card:

- Escape with a card open closes the card and is not passed to the terminal. If a dialog
  appears by itself while a card is open, the first Escape closes the card and the second
  reaches the dialog.
- The reset of xterm's cached row links writes two private fields of xterm 6.0.0. Two canary
  tests fail if an upgrade renames them.
