# Terminal find, ⌘F (2026-12-08)

Code lane. Item 8 of `dev/results/t3-code-review-2026-12-07.md`. Branch `operator/a96e00`,
fast-forwarded to main @ a70555b, then commit 1b47530. Not merged, not pushed.

## Versions

- `@xterm/addon-search` **0.16.0** added with `npm install` (`^0.16.0`, the same range style as the
  other addons). package.json and package-lock.json change together (+1 and +7 lines).
- It matches the installed `@xterm/xterm` **6.0.0**, which stays pinned. Both were published on
  2025-12-22, within the same minute.

## What it does

- **Opening:** ⌘F in a focused lane pane or in the scratch shell opens a find bar at the pane's top
  right. The ⌘K palette has "Find in this lane" (hint ⌘F) for the lane on screen.
- **The bar:** a text field, the count ("3 of 17", "No matches", or "1000+" past the highlight cap),
  a match-case toggle ("Aa"), previous ↑, next ↓, and close ×.
- **Keys:**
  - Enter is next and Shift+Enter is previous. ⌘G / ⇧⌘G do the same, from the field or from the
    terminal while the bar is open.
  - ⌘F again selects the field's text.
  - Esc closes the bar and returns the focus to the terminal.
- **Search:** typing searches the terminal's own buffer, scrollback included, and keeps the active
  match while it still matches. A match above the fold scrolls the viewport to it.
- **Highlights:** every match is outlined in the theme's yellow. The active match is outlined in the
  foreground colour and selected, so it also shows in the theme's selection colour. There is no fill,
  so the text keeps its contrast.
- **Closing:** the bar closes when the pane leaves the screen: another lane, the Preview or Design
  view over the console, a suspend (the pane unmounts), or the lane's end.
- **Theme change:** with the bar open, a theme change re-creates the session so the new colours
  apply.

## Constraints, and how each is met

- **The find field's keys never reach the pty.**
  - The bar is a sibling of xterm's container, not inside it, so its keys never reach xterm's
    textarea.
  - The bar has no `terminalWrite`, no `submitQueue` and no `window.operator` (a source test checks
    this).
  - Keys the bar acts on are stopped there.
  - `approval-gates.test.ts` is unchanged and passes: TerminalPane still has its 3 write calls.
  - A real-xterm test records `onData` (what goes to the pty) through a whole search session: empty.
- **⌘F doesn't steal from other inputs.** It is taken only in the terminal's
  `attachCustomKeyEventHandler`, which runs only when xterm's textarea has the focus. There is no
  window-level ⌘F listener and no ⌘F menu accelerator. `isAppChord` is unchanged.
- **The CLI's keys and ⌘K are untouched.**
  - Ctrl+F and Ctrl+G are not find keys, so they reach the CLI as before.
  - ⌘G is taken only while the bar is open.
  - ⌘K in the field reaches the window handler, so the palette still opens.
- **Find keys aren't typing.** They are handled before `noteKeystroke` / `noteDraftKey`, so they
  don't count as typing in the lane and don't disarm a rescue.
- **Scratch shell Esc.** Its capture-phase Esc listener now returns when the target is inside
  `[data-terminal-find]`, so Esc closes the bar, not the shell.
- **Hidden or suspended pane.** The bar closes on `active → false`. A suspended lane is a
  placeholder with no pane, so the pane unmounts and its cleanup disposes the session. The palette
  entry is not offered for a suspended or ended lane, or with another view over the console.
- **Scrollback freeze and the DOM renderer.**
  - The bar is closed on every deactivation, which is when the scrollback is trimmed and
    `resyncViewport` runs. So no search runs across a trim.
  - The addon scrolls through xterm's public scroll API, relative to `ydisp`.
  - No renderer change; the DOM renderer is unchanged.
- **Design system.**
  - Surfaces and text use tokens: `--bg-surface`, `--border` (static colour), `--shadow-panel`,
    `--fg`, `--fg-muted` (no opacity on it), `--accent` text for the case toggle when on, and
    `--red` text for "No matches".
  - No accent fill and no dynamic border on a rounded element.
  - Focus rings are off.
  - Plain copy.

## Leak check: addon and decorations

- **Loaded only while the bar is open.** `openFindSession` loads the addon when the bar opens.
  `close()` clears its decorations, disposes its result listener and disposes the addon.
- **Every close path runs it:** the close button and Esc, `active → false`, and the pane's unmount
  cleanup, which runs before `term.dispose()` (a source test checks the order).
- **Checked against a real, opened xterm in jsdom** (DOM renderer, the shims from
  terminal-activation.test.ts), reading xterm's own registries:
  - `_core._decorationService.decorations`: at least 200 decorations after a search over 200 lines,
    and back to the starting count after `close()`.
  - `_addonManager._addons`: +1 while open, back to the start after `close()`.
  - Opening and closing 50 times leaves both counts at their starting values.
  - A search after `close()` creates nothing.
- **Highlight cap:** `highlightLimit: 1000`, so one query creates at most 1000 decorations.

## Tests

Tests are in `src/renderer/lib/terminal-find.test.ts`, 18 in all.

- **Key routing:** ⌘F opens. Ctrl+F, ⌥⌘F, ⇧⌘F and plain f do not. ⌘G / ⇧⌘G work only while
  open. Ctrl+G is never a find key. ⌘F is not an app chord. The field's keys map as listed above,
  and ⌘K and ⌘A pass through.
- **State:** the count label, and the `#RRGGBB` conversion of decoration colours for every theme.
- **Palette opener:** reaches the registered pane only, and nothing after the pane unregisters.
- **Real xterm:**
  - the count and stepping, case-sensitive and not;
  - scrolling to a match above the fold;
  - no pty data;
  - every decoration and the addon removed;
  - 50 open/close cycles leave nothing behind.
- **Wiring (source):**
  - find keys come before keystroke accounting;
  - the bar is a sibling of xterm's container;
  - the dispose order;
  - the bar closes on hide;
  - the shell's Esc skip;
  - the palette entry.

## Checks

```
electron typecheck: exit 0
root tsc: exit 0
renderer vitest: exit 0   Test Files 153 passed (153)   Tests 2512 passed (2512)
electron vitest: exit 0   Test Files 70 passed (70)     Tests 1174 passed (1174)
build:main: exit 0
build:renderer: built (vite), with the new addon
```

## Shortcuts list

There is no separate shortcuts list in the app. The palette's hints are the list, and "Find in this
lane" carries ⌘F.

## Needs the GUI

1. Basic search: ⌘F in a lane, type a word that is in the scrollback, then step with Enter, ⇧↩,
   ⌘G and ⇧⌘G. The count should change and the view should scroll to each match. Check the
   outlines in a dark and a light theme.
2. Esc: it closes the bar, the cursor is back in the terminal, and typing goes to the CLI. In the
   scratch shell, Esc in the field closes the bar but not the shell.
3. ⌘F in Preferences or another text field does nothing new. Ctrl+F in the CLI still does what the
   CLI does. ⌘K from the field opens the palette.
4. "Find in this lane" from ⌘K: the field takes the focus after the palette closes. This is the one
   focus hand-off not covered by a test.
5. Switch lanes or views with the bar open: it closes. Suspend the lane: it closes.
6. In fullscreen TUI mode the CLI owns the history, so only what is in xterm's buffer is found
   (noted in the review item).

## Not done

- Regex and whole-word options. The addon supports both; they were not asked for.
- Search across lanes.
