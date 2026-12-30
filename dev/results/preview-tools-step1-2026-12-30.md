# Preview tools, Step 1: D1, D2, D4, D6, D8, D14

Date: 2026-12-30. Branch `operator/preview-tools-step1`, from main `4984ddd`. Not pushed, not merged.
Source: Design's audit, `dev/results/preview-tools-audit-2026-12-29.md` on `operator/preview-tools-audit`.

All six defects are fixed. They were checked with tests of the real panel and in the renderer in a
headless browser. The Electron app itself was not started.

## Commits

| Commit | Defect | Change |
|---|---|---|
| `cc20f6f` | D1 | A pin typed as port/path keeps the path |
| `343c8fa` | D2 | The note card stays inside the page area |
| `0325ef6` | D4 | Escape closes the server menu; an answering pin is listed |
| `b247001` | D6 | A pin is drawn only on the page it was made on |
| `14d4fbe` | D8 | Width, mode and source are remembered per lane |
| `7b45940` | D14 | "lane" in place of "session" |
| `193aec1` | D8 | Correction: finishes a rename left half done in `14d4fbe` |

There are seven commits, not six. `14d4fbe` and `7b45940` do not typecheck on their own, and in them a
lane with no debugging port stays on the Electron source. `193aec1` corrects both. The command that would
have folded it into `14d4fbe` was blocked by auto mode, so it is a commit of its own. Squash it at merge
if every commit has to build.

## What changed

**D1.** The pin and the path are stored apart, and the Preview read the path only from the path field's
key. What is typed is now split (`typedPin` in `lib/preview-port.ts`).

| Typed | Result |
|---|---|
| `5173` | That server; the stored path is carried over |
| `5173/admin`, `localhost:5173/x` | That server and that path |
| `5173/` | That server's root |
| `/admin` | That path on the pinned server, or on the lane's own when none is pinned |
| `https://…` | That address, whole; the lane's path is kept for the way back |

**D2.** The card's height is measured. It opens below the pin, above it when there is no room below, and
is moved up when neither side has room. In a page area shorter than the card, the text scrolls and the
buttons stay in view (`lib/preview-note-card.ts`).

**D4.** Escape closes the menu and returns focus to the chip. The key goes no further: the scratch shell,
a terminal and an attached Electron window do not get it. A dialog or the palette opened over the menu
keeps its own Escape. A pin that answers and is not one of the lane's servers has its own row, marked
"pinned". Choosing it unpins, as with any lit row.

**D6.** Pins are filtered by the note's stored route and numbered per page. The Annotate button shows
"Annotate 2 +3": two on this page, three on others; its tooltip says so in words. The query, the hash and
a trailing slash are ignored. A stored note with no route is shown on every page. Older notes need no
conversion.

**D8.** The three values are in the session layout, beside the grid and redlines. Unknown stored values
get their defaults. Annotate used to be one switch for all lanes and is now per lane. A localhost link
opened from the terminal shows the web page. The remembered source changes to Web, for good, when that
address is kept, when another is chosen, and at once when the link is the address the lane already has.
Any other link leaves the remembered source as it was. (Corrected after Review #6419.) A lane with no debugging port shows the web page.

Restoring the Electron source needed two fixes in `PreviewElectron.tsx`: its attach state is held with the
lane it was read for, and the panel's own detach is no longer shown as "Disconnected: detached.", which
stopped the window from being attached again on return to the lane.

**D14.** Four lines in the empty state and one in the grid settings.

## Checks

- Root typecheck and electron typecheck: exit 0.
- Full suites, once each on the final code: renderer 2999 passed (178 files), electron 1727 passed (88 files).
- The six new test files below hold 40 tests. Each test was run against the panel without its
  change and failed.

| File in `components/session/` | Tests | Covers |
|---|---|---|
| `preview-set-port.test.ts` | 8 | D1 |
| `preview-note-card.test.ts` | 10 | D2: eight edges and corners at Fit, 375, 768, 1280, in 426×535 and 1400×800 |
| `preview-picker.test.ts` | 8 | D4 |
| `preview-note-routes.test.ts` | 3 | D6 |
| `preview-remembered.test.ts` | 8 | D8: reload, slot move, lane switch, Electron source, links |
| `preview-copy.test.ts` | 3 | D14 |

`preview-panel-harness.ts` is the shared support file. jsdom has no layout, so the D2 tests stub sizes;
without the change they fail because the old position is a CSS expression. The browser check below is what
shows the defect and the fix in a real layout. The pure rules also have tests in `preview-port.test.ts`
and `session-layout.test.ts`.

### Run in a browser

The full renderer over the mock bridge (`dev/mock.html`), built to static files and loaded in headless
Chromium at 1440×900, for this branch and for `4984ddd`. Every check passed on the branch and failed on
main:

- `4000/admin` loads that page.
- The menu lists the pin, and Escape closes it.
- "→ Console", Save and Cancel can be clicked for notes at five places at each of the four widths, in the
  main view and in the side panel. On main they could not be clicked for any note low on the page. The
  main build's side-panel run did not test the card, because Annotate was off there after the reload.
- A note saved on `/admin` has no pin on `/other`.
- 768 and Annotate hold after a reload, in the side panel, and after a visit to another lane.

### Not run

- The Electron app, in dev or packaged. So these are covered only by tests with a stubbed bridge: the
  Electron source with a real window, Inspect restored after a reload, and Escape with a real terminal or
  the scratch shell open.
- The mock app's dev server: auto mode blocked starting it, so static builds were used.

## Found and left alone

1. **⌘E does nothing.** The shortcut filter (`isAppChord` in `lib/key-routing.ts`) does not include "e", so
   the handler returns before its ⌘E branch. It is the same on main. The palette command works. One line,
   but it takes the key from the terminal, so it should be decided first.
2. **An unsaved note card follows the user to another lane**, and Save stores the note there. The draft is
   not held per lane. Confirmed with the real panel in a throwaway test. It is older than this branch.
3. Toasts sit over the bottom right of the page and can cover a note card's buttons until they go.
4. A pin stored as `5173/admin` by an older version still loads the root until it is typed again.
5. While the Electron source is on, notes are still filtered by the web address's route (D7).

Recommended: Code fixes 2, and 1 once the shortcut is confirmed. A check in the Electron app should come
before release, for the "Not run" list.
