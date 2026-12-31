# Second review: the Work tab, version 1

Date: 2026-12-31. Branch `operator/process-graph-build` @ `7db43bd`, diff from `9eca7b4` without the merge of main. The branch merges into main `249f8f1` without conflicts.

## Verdict: HOLD for V1 and V2

Both fixes are small. V1 affects every lane, with or without the Work tab. G1 to G8 are otherwise fixed as described.

## Findings

### V1, high, new: opening the side panel moves the whole app to the left
`CanvasPanel.tsx`, the new effect with `scrollIntoView`.

`scrollIntoView` also scrolls every ancestor, including ones with `overflow: hidden`. The effect runs when the panel mounts, and at that moment the panel is still outside the window. The browser therefore scrolls the page to bring the tab into view.

I measured this in a browser with the real `SidePanelSlot` and `CanvasPanel`, in a window 1,000 px wide with a panel of 426 px. With the old `CanvasPanel` every value is 0.

| Panel | Selected tab | What moves | For |
|---|---|---|---|
| Over the lane | Preview, the first tab | the whole app, 88 px | 0.2 s |
| Over the lane | Diff, the last of three | the whole app, 226 px | 0.2 s |
| Over the lane | Diff, the last of four | the whole app, 277 px | 0.2 s |
| Beside the lane | Preview or Work, the first tab | the panel's content, 18 px | 0.24 s |
| Beside the lane | Diff, the last of three or four | the panel's content, 177 or 228 px | 0.24 s |

It happens at every open that is animated, and then returns to normal. A screenshot shows the lane cut off at the left edge of the window.

**Suggested fix:** set `scrollLeft` of the tab row itself, from the tab's position in the row, and never call `scrollIntoView` here. A test in jsdom cannot see this. Owner: Design.

### V2, medium, new: selecting an older open task shows every day since then
`WorkPanel.tsx`, `select`: it still adds all days back to the selected node's day. Before G1 such a node was never drawn, so this did not matter.

With 30 tasks a day, one open task from 20 December and one new task on the 31st:
- A click on the old task went from 3 rows to 273.
- One press of Arrow up from the newest task reached a blocked task of 28 December and went from 3 rows to 93.

The rows stay until the user shows another lane. The write-up says that the node is kept and not its whole day; that holds only for a node selected before midnight. **Suggested fix:** add days only when the node is not drawn already. Owner: Design.

### V3, medium: a lane's task can be shown on another lane of the same role
`work-graph.ts`, `laneOfTask`, rule 3. The role's only open lane takes the task even when both session ids are known and different. A lane that Operator suspended while idle does not count as open here, so this can happen with two lanes of one role.

Test: lane A is suspended and holds the newer task, lane B is open and asks about its own task. The graph marks A's task "Needs you" and B's task "Waiting", and "Open lane" on A's task opens B. The count is right; the task is wrong. **Suggested fix:** rule 3 only when the task or the lane has no session id. Then say on the card that the task's lane is not open. Owner: Design.

### V4, low, new: reports that arrive while the window is hidden can be marked as seen
The time is written when the window is hidden, which is right. `pagehide` writes the current time again, also when the window is still hidden. Someone who hides the window in the evening and quits the app in the morning without showing it finds nothing marked "not seen". In the test the stored time went from the moment of hiding to the moment of quitting. The same happens when the tab is closed while the window is hidden. **Suggested fix:** do not write while the window is hidden.

### V5, low: a question from the Operator lane is not counted
See point 3.

### V6, low: other points
- **Keyboard in the tab row:** Tab reaches all six tabs, but at 360 px the last one gets the focus while 42 of its 56 px are cut off. The row does not follow the focus, only the selection.
- **Focus:** if the app itself removes the focus from an element in the tab, the next update puts it back. I found no code that does this to the Work tab.
- **`Show 30 Dec`** without a number appears when all of that day's rows are already drawn. Pressing it changes only the button.

## The points

**1. G1: fixed.** The midnight test and the real records are right.
- Today's records: 9 rows of 31 December, the three open tasks among them, and "Show 30 Dec 54".
- Every task that is blocked or needs the user, and every held dispatch, is drawn and counted, whatever its day. The fold cannot hide one, because they are taken out before it counts.
- With 12 older open tasks and one blocked: 8 and the blocked one are drawn, the button says 4, and Needs you is 1. The count on "Show <day>" was right in each case: it is the rows not yet drawn.
- The selected node stays. See V2 for what selecting one does.

**2. G5: fixed, except V3.**
- Two Code lanes keep their own tasks after the terminal ids are swapped.
- A task tied to no lane reads "Waiting", and the card says that its lane is not known. If one of those lanes asks, it is listed above the graph.
- **`/clear` and `/resume`: safe.** A lane's session id in the app is the one it was started with (`transcript.ts`, `sessionId`). The conversation it moved to is kept apart, in `resumeId`. Restart and resume keep the first one, and tasks are stamped with it. So such a task keeps its lane. The three running tasks in the store match a saved lane by that id. No lane in the store had moved, so I checked the move itself by reading the code only.

**3. G7: the exception is right for one kind and too wide for the other.**
- `coordinator` means only that the lane is between turns. Leaving it out is right.
- `decision` means that the lane's turn ended on a question to the user. The app sends a notification for it and counts it on the Dock badge. The Work tab then says "Needs you 0" while the badge shows 1. The question itself is not hidden, because the tab is read beside that lane. I suggest counting `decision`. It needs the lane's last question as an input, which `workLanesOf` does not pass today.
- The line for a lane without a task is right: it is counted once, names the reason and opens the lane.

**4. G3: correct.**
- I typed in the terminal while the tab updated 20 times: every character arrived and the focus stayed.
- The focus stays outside after the app moves it to the terminal, after a click on plain text elsewhere, and in the report view after a click in the terminal.
- Escape in the terminal reaches the terminal and leaves the card open. The tab takes Escape only when the focus is inside it. The app's dialogs that I found listen before the tab does, so they still get it.

**5. G4 and G6.** G4: see V4. G6 is fixed: a late row above the view moved the visible row by 0 px in the graph and also in the list, where the browser holds it by itself. Nothing is left to do there.

**6. G8.**
- **The other tabs:** at 360, 426 and 603 px the tabs have the same place and height, and three or four tabs need no scrolling. Six need it only at 360 px. A sideways wheel movement scrolls the row; a vertical one does not. The rest is V1 and V6.
- **The index:** 168 ms once on a copy of the real store (6,536 reports), 0.04 ms at every later start. With 104,576 reports, 0.8 s once. When the index exists, opening the store does not wait for a writer. While it is created, the other process waits; the library's default wait is 5 s.

**7. The card: correct.** The texts say what is not recorded, and an abandoned task reads "Lane closed".

## What I ran
- The three typechecks: pass.
- The touched tests: 127 renderer tests and 52 store tests pass.
- The real panel in a headless browser with test data, and today's real tasks through the graph's own functions, from a copy.

Not run: the full suites and the Electron app. V1 is measured in the browser with the app's own components, not in the app.
