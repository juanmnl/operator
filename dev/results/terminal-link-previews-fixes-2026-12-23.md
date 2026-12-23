# Terminal link previews: fixes for Review #4814

Date: 2026-12-23. Branch `operator/41cfc0`, on top of `98a07d6`. Not merged, not pushed.
Review: `dev/results/terminal-link-previews-review-2026-12-23.md` (in the main checkout).

All 13 findings are fixed, one commit each, each with a test that fails without the fix.
One further commit fixes two things seen in the running app after M1 and L3.

## Commits

| Finding | Commit | What changed | Test (fails without the fix) |
|---|---|---|---|
| M1 | `5e22444` | `parseTarget` uses the port form only for an `http:` localhost URL. An `https://localhost:<port>` link is kept whole, scheme included. | `preview-port.test.ts` |
| M2 | `0443135` | Main opens with `O_RDONLY \| O_NONBLOCK` and refuses anything that is not a regular file. | FIFO test in `electron/src/main/image-preview.test.ts` (made with `mkfifo`, 1500 ms limit) |
| M3 | `fcf98b6` | The reset of xterm's two private linkifier fields moved into `forgetCachedRowLinks` (`terminal-links.ts`), which reports when the fields are missing. | Two CANARY tests in `terminal-activation.test.ts`, beside the `resyncViewport` one. Fail when either field write is removed |
| M4 | `921d122` | Each image click gets a sequence number (`lib/panel-image.ts`); `ImagePanel` reads the file again when it changes. | `panel-image.test.ts`, `terminal-link-wiring.test.ts` |
| M5 | `03d97a0` | Main reads the pixel size from the header (PNG, GIF, JPEG, WebP; `image-dimensions.ts`) and refuses above `IMAGE_PREVIEW_MAX_PIXELS` = 100,000,000 with no bytes returned. SVG has its own cap, `SVG_PREVIEW_MAX_BYTES` = 2 MB. Card and panel say "Too large to preview". | `image-dimensions.test.ts`, `image-preview.test.ts` (main and shared) |
| L1 | `9c9ce49` | `openChecked`: open with `O_NOFOLLOW`, `fstat` the handle, resolve the path again and require the same device and inode and an image extension. `imagePathForSystem` uses it. Header comment corrected. | Five swap tests in `image-preview.test.ts` |
| L3 | `e1c2649` | A localhost click is a visit held in memory. Nothing is written to the lane's stored pin. A strip in the Preview says so and has two buttons: "Back to the lane's address" and "Keep this address". Changing the port, the path or using back/forward also ends the visit. | `preview-port.test.ts`, wiring tests |
| L2 | `e4f400f` | A visit switches the Preview source to the web page, so the click has an effect when the source was the Electron app. | Wiring test |
| L4 | `70f6df9` | `panelToggleBlocked` and the new `panelOpenPatch` take the Image tab into account. | `session-layout.test.ts`, `panel-toggle-wiring.test.ts` |
| L5 | `88e4e1b` | New refusal `no-permission`. Card and panel take their line from `imageRefusalText`: "No permission to read this file", "Not an image file", "This file could not be read", "File not found". A file that does not decode shows "Not a readable image" (`onError` on both `<img>`). | `image-preview.test.ts` (main and shared), wiring tests |
| L6 | `2a54d4f` | An image path needs a directory whose name has no space. A space ends the path after `,` `;` `:` and after another file's extension. A quoted attribute value, a markdown link target and a CSS `url()` are not local paths. Text that runs on from a URL's end is not offered as a path. | `terminal-links.test.ts` (4 failed without) |
| L7 | `231e986` | Path length capped (255 for the directory name, `IMAGE_PATH_MAX` = 1024 for the rest), and the rule runs only on the text before each image extension on the line. | `terminal-links.test.ts`: a 96,000-character line of `(/a` now takes 5 ms; with the old rule the same test ran 121 s |
| Escape | `d2e1082` | A capture listener on `window` takes Escape when a card is on screen: the card closes and the key goes no further. Other keys, and Escape with no card, reach the terminal as before. | `terminal-link-card.test.ts` (2 failed without) |
| M1, L3 follow-up | `2feea90` | The Preview's address chip and its "hasn't started a server on" line dropped `https://`. The chip now shows it for an address on this machine. The strip's two buttons wrap as one group. | `preview-toolbar.test.ts`, wiring test (3 failed without) |

## Checks, on the final tree (`2feea90`)

| Check | Result |
|---|---|
| `cd electron && npm run typecheck` (main and renderer) | exit 0 |
| `cd electron && npm run build:main` | exit 0 |
| `cd electron && npx vitest run` | 77 files, 1294 tests passed (run three times, same result) |
| `npm test` (root) | 161 files, 2741 tests passed |

## Checked in the running app

Isolated instance: its own `OPERATOR_DIR`, a stand-in for the CLI that runs no agent and
records what is typed at it, fixture lines printed into the lane. Stopped afterwards; ports
1422 and 9341 no longer answer.

| Case | Result | Themes |
|---|---|---|
| Hover `https://localhost:8443/app?x=1` | Card shows the address with `https`, actions Preview and Browser | light, dark |
| Click it | Preview opens on it. Chip reads `https://localhost:8443`. The strip is shown. The stored pin is unchanged. No server ran on 8443, so the empty state was shown | light, dark |
| "Back to the lane's address" | Strip gone, stored pin unchanged | dark |
| Click `http://localhost:1422/index.html`, then "Keep this address" | Frame loads that URL; after Keep the port and path are stored and the strip is gone | dark |
| Same image path clicked twice, file replaced in between | First click 1280 × 800, 20.3 KB. Second click 390 × 1600, 5.5 KB | dark |
| 30000 × 30000 PNG header | Card and panel: "Too large to preview", with the size | light, dark |
| File with mode 000 | Card: "No permission to read this file" | light, dark |
| Symlink named `.png` to a `.md` file | Card: "Not an image file" | light, dark |
| Text file named `.png` | Card and panel: "Not a readable image" | light, dark |
| `<img src="/logo.png">`, `/review the file shot.png`, `/tmp/a.txt, then shot.png`, `https://h.com/a[/b/x.png` | No card on any of the four | dark |
| Escape with a card open, then Enter | Card closed. The lane's process received only the newline | dark |
| Escape with no card, then Enter | The lane's process received Escape and the newline | dark |
| Another key with a card open | Card closed, the key reached the lane | dark |
| Preview in the main view, image in the panel, panel closed and opened with the toggle | Toggle enabled; the panel comes back on the Image tab | dark |

Screenshots (19) are in `dev/results/terminal-link-previews-fixes-2026-12-23/`:
`card-{too-many-pixels,no-permission,not-an-image,undecodable,https-localhost}-{light,dark}.png`,
`preview-https-visit-{light,dark}.png`, `panel-undecodable-{light,dark}.png`,
`panel-too-many-pixels-{light,dark}.png`, `panel-image-first-click-dark.png`,
`panel-image-same-path-clicked-again-dark.png`,
`toggle-reopens-image-with-preview-in-main-dark.png`.

## Not verified

- L2 in the running app (a localhost click while the Preview source is the Electron app). It is
  covered by a wiring test only.
- An https page that loads. Nothing served 8443, so the check stops at the address the
  Preview asks for.
- Escape against the real Claude Code. The stand-in records the bytes the lane receives, which
  shows the key is withheld; no real turn was interrupted or spared.
- ⌘-click, the system viewer and a click on an external URL. Not run, so that nothing opens on
  the Mac.
- The FIFO and the swapped-path cases in the running app. Unit tests only.
- The same-image and panel-toggle cases in the light theme.

## Known limits left in place

- L6: a sentence with no punctuation and no extension before the image name still reads as one
  path ("/tmp/output folder shot.png"). The comment above `IMAGE_PATH_RE` says so.
- A path in a directory whose name has a space directly under the root (`/My Folder/a.png`) is
  no longer a link. Paths under `/Users/<name>/…` are unaffected.
- During an https visit the path field shows `/` and not the path, because a whole-URL target
  carries its path in the URL. The same is true of any pinned external URL.
- Main does not inspect file content beyond the size header. A file with an image name and
  other content is returned, and the `<img>` error message covers it.
