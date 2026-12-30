# Second review: Preview tools, Step 1 fixes

Date: 2026-12-30. Branch `operator/preview-tools-step1` @ `54ad0c3` (last code commit `c2ce8b1`), main
`4984ddd`. Scope: the diff `9752f3b..54ad0c3`, against the findings of report #6419.

## Verdict: MERGE

M1, M2, L1 and L4 are fixed. L2 is fixed for the usual case, where the next lane shows a web page. When both
lanes show an Electron app, two rare timings still go wrong (F1). That needs a small change in main and can
follow the merge.

## Findings

### F1. Low: two attaches that overlap can leave lane B without its app
`src/renderer/components/session/PreviewElectron.tsx:74`; cause in `electron/src/main/preview-cdp.ts`, `attach`

Main keeps one connection, and an attach that finishes connecting replaces it without checking whether a newer
attach was asked for. The panel's late detach then drops whatever main holds, which can be lane B's.

I ran the real panel against a stand-in with main's attach and detach rules:

| Order | With the fix | Without it |
|---|---|---|
| A connects, B connects, A finishes, B still setting up | B's attach fails: "Could not attach: CDP connection closed". It is not retried | B works |
| B connects, A connects, A finishes, B finishes | B's picture shows, but main has no connection: input and Inspect do nothing | B's picture shows, but input goes to A's app |
| B finishes, then A connects and finishes | B is dropped once and attached again | main stays on A's app |

- The first row is new with this fix. The other two are better than before, or no worse.
- It needs both lanes on Electron with their apps running, and lane A left in the short time before its
  connection opens. Switching to another lane and back repairs it.
- There is no loop: each late attach causes one detach.
- Running the real `createPreviewCdp` against a fake debugging server gave the same end states. It also showed
  that the replaced connection is never closed: its app keeps streaming frames until it quits. Main has this
  today.

Recommended fix, for Code: in main, number each attach, and close the new connection if a newer attach or a
detach came in while it was connecting. The panel's late detach is then not needed.

### F2. Low: a held note is not removed when its lane is closed
`src/renderer/lib/preview-held.ts`

Entries go away on Save, Send, Cancel, Discard, or a mode button. Nothing clears them when a lane or project is
closed; `forgetHeld` is called only by tests. Each abandoned note keeps its text and thumbnail until the window
reloads, and its screenshot file stays on disk.

It cannot appear in a different new lane: real sessions have their own ids, and `local-t<n>` numbers are not
reused in a run. A closed lane that is resumed under the same id gets its note back.

### F3. Low, older: the card takes the keyboard again when the page comes back
`AppPreviewPanel.tsx`, `focusNoteRef`

With a note open, I moved focus to another field, let the server stop answering and come back, and the note had
the keyboard again. If an agent restarts its dev server while the user types in the Console, the rest goes into
the note, and Enter saves it. Nothing is sent. Main does this too, but the write-up says the card takes the
keyboard only when it is opened. Clear the ref once the card has taken focus.

### Nits
- Leaving A and returning while one screenshot is being taken keeps that picture, which may show lane B. The
  check compares the lane, not the visit. It needs two switches within one capture.
- A late Inspect screenshot is left off the note, but its file is not deleted. The Annotate path deletes it.
- A new lane's id changes from `local-t<n>` to the real session id when its first event arrives. A note
  opened before that stays under the old id and is no longer shown.
- Cmd+E with a note open keeps the card over the page in Interact. The mode buttons discard the note.
- No test fails if `pageKey` is removed from the settings effect. It matters when the attached window changes.

## The five checks

1. **M1: fixed.** The inspector opens once after a reload, on a switch to a lane in Inspect, and for each switch
   between two lanes in Inspect. It closes on leaving. Over 3.6 seconds of page checks, main got one open and
   one settings message, so there is no loop. Remembered redlines start.
2. **M2: fixed.** Nothing of lane A's note is shown or sent in lane B, in any mode. Notes survive a remount and a
   lane with no Preview. There is one window, so no second one can share the state. F2 and F3 are what is left.
3. **L1: fixed.** The stamped route and address are what is stored and sent, also after a change of port. The
   picture is taken when the note is started, so it matches the stamped page. The header shows the route
   only, so a change of port alone is not visible there; the sent text has the full address.
4. **L2: see F1.** With several windows in lane B, the user has to choose again after a late detach, as stated.
   That is acceptable.
5. **L4: fixed.** Cmd+E works and the terminal receives nothing. Ctrl+E is untouched. Every form of the key that
   the app acts on is still blocked by the guard dialogs. Behind other dialogs it acts, as Cmd+K and Cmd+N do.

## What was run

- Root typecheck and both electron typechecks: pass.
- 12 test files, 100 tests: pass. These are the changed test files and the Preview tests closest to them. The
  full suites were not run.
- Seven deliberate breaks of the fixes: six were caught. The seventh is the last nit.
- The branch merges into main without conflicts. No file under `electron/` changed.
- The Electron app was not launched. Try Inspect after a window reload there once.
