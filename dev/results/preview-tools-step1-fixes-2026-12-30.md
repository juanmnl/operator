# Preview tools, Step 1: fixes for Review #6419

Date: 2026-12-30. Branch `operator/preview-tools-step1`, from `9752f3b`. The last code commit is
`c2ce8b1`; this file is the commit after it. Not pushed, not merged.

M1, M2, L1, L2 and L4 are fixed. L3 is not done.

| Commit | Finding | What |
|---|---|---|
| `b825eb5` | M1 | The inspector starts when the page comes up |
| `836a0e3` | M2 | An unsent note and a waiting Inspect note are held per lane |
| `8ade830` | L1 | A note's route and address are stamped when it is started |
| `c8391e2` | L2 | A late attach is let go when its lane is no longer shown |
| `e84e0b7` | L4 | ⌘E switches the Preview between Interact and Annotate |
| `c2ce8b1` | M2 | Follow-up: the held notes are kept outside the panel |

M2 has two commits. The first held the notes inside the panel, and the check in a browser showed that the
note was lost when lane B had no Preview open, because the panel is then unmounted.

## What changed

**M1.** The effect runs when the page is on the stage, not only when the mode or the address changes. In the
first render after a switch the page state is still the last lane's, so it also waits for the shown lane's
page. Without that, a switch between two lanes in Inspect could open the last lane's page first. The
settings are sent again after every open, because main drops them on each close. One change covers a reload,
a switch to a lane in Inspect, and remembered redlines.

**M2.** The open note and the Inspect note waiting to be sent are held by lane in `lib/preview-held.ts`.
The brief named `useLaneValue`. It reads its value again on a lane change, so it needs somewhere to read
from, and state inside the panel is lost when the panel is unmounted.

- In lane B nothing of lane A's note is shown or can be sent. It is back in lane A with its text.
- It also stays when lane B shows no Preview, and when the Preview moves to the other slot, where it used
  to be lost. It is held in memory only, so a window reload drops it, as before.
- A screenshot still being taken when the lane changes is dropped, because it would show the other lane.
  The note opens without a picture.
- The enlarged screenshot closes on a lane change.
- The card takes the keyboard when it is opened, not when its lane is shown again.

**L1.** The card's header shows the stamped route. If the address changes with the card open, the card stays
on screen, and the note is stored and sent for the page it was started on.

**L2.** When the attach finishes for a lane that is no longer shown, or after the Preview was closed, the
panel detaches. If lane B has attached its own window by then, main drops that one too and the panel
attaches it again. A lane B with several app windows would have to choose its window again in that case.

**L4.** `isAppChord` accepts "e" with Cmd only. Ctrl+E goes to the terminal as before and does nothing to the
Preview from a text field. The guard dialogs had their own rule for ⌘E, which is no longer needed.

**Write-up.** `preview-tools-step1-2026-12-30.md` now says when a terminal link changes the remembered
source to Web. Its items 1 and 2 under "Found and left alone" (⌘E and the unsent note) are fixed here.

## Not done

**L3**, a source chosen by hand during a visit is lost when the Preview changes slot. The choice would have
to move into the visit that DashboardView keeps, which is a change to another file for a rare case that a
second click repairs. The stored source is right.

## Checks

- Root typecheck and both electron typechecks: exit 0.
- The touched tests and every Preview panel test: 24 files, 206 tests, all pass. No full suite was run.
- Every finding has tests that fail without its change. In two of the files some tests pass either way:
  they guard against a wrong fix (Ctrl+E accepted; lane B attached first).

| Test file | Covers |
|---|---|
| `preview-inspect-restore.test.ts` (new, 6) | M1: what `previewInspectOpen` was called with, that it is called once, and that it is closed on leaving Inspect |
| `preview-notes-by-lane.test.ts` (new, 9) | M2: lane B in each mode, both lanes with a note, late screenshot, panel unmounted, Inspect note |
| `preview-note-routes.test.ts` (2 added) | L1: Save and → Console after the address changed |
| `preview-late-attach.test.ts` (new, 4) | L2: lane B on a web page, the Preview closed, both orders of two attaches |
| `src/renderer/preview-shortcut.test.ts` (new, 2) | L4: the whole app over the mock bridge, with the key pressed in a real terminal |
| `key-routing.test.ts` (1 added) | L4: Cmd only |

The full renderer over the mock bridge was also run in headless Chromium, for this branch and for
`9752f3b`. With a terminal focused, ⌘E went to Annotate and back and the terminal received nothing; Ctrl+E
sent the terminal its control code. The note came back to its lane, with and without a Preview open in the
other one. After a reload in Inspect, the inspector was opened once and configured. On `9752f3b` the ⌘E,
note and Inspect checks fail.

## Not run

The Electron app. The inspector itself, injected by main, and a real attach to an Electron window are
covered only by stand-ins for main. Inspect after a window reload should be tried once in the app.
