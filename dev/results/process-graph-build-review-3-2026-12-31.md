# Third review: the Work tab, version 1

Date: 2026-12-31. Branch `operator/process-graph-build` @ `a386e46`, diff from `7db43bd` without the merge of main. It merges into main `d644d21` without conflicts.

## Verdict: MERGE

V1 to V6 of #6538 are fixed, and the seven list items of #6540 are done. I recommend fixing X1 and X2 before the release. Neither has to hold the merge.

## Findings

### X1, medium, new: the card can say "commit not in local main" after the commit was merged
`WorkPanel.tsx`, the effect that calls `workMergedHeads`.

The check runs again only when the reports are read again: after a new report, after more days are loaded, or when the tab is opened again. A merge files no report. The tab is shown beside the Operator lane, which is the lane that merges, so the old answer can stay on the card for as long as the tab is open.

In the browser test I changed the answer to "merged" while the tab stayed open. The card still said "commit not in local main" after five new tasks, after selecting the report again, and after hiding and showing the window. It changed at the next report.

**Suggested fix:** ask again when a report's card opens (one commit) and when the window is shown again. Owner: Design.

### X2, medium, test only: the five cases "over the lane" do not test the slide
`panel-open.browser.test.ts` and `scripts/panel-open/harness.tsx`, `openAndWatch`.

The test sets `overlay` and `open` in one step. `SidePanelSlot` does not animate when the placement changes in the same step, so the panel appears at once and nothing can shift. With the old `scrollIntoView` put back, 5 of the 11 cases fail, all of them "beside the lane". The five cases for the other placement pass, and that is where the whole app moved.

With the placement set before the opening, the same harness gives:

| Over the lane | Animations running | Old call | This branch |
|---|---|---|---|
| Last of three tabs, 426 px | 1 | 229 px | 0 |
| Last of six tabs, 360 px | 1 | 366 px | 0 |

So the code is right, and the test would miss the fault if it came back. **Suggested fix:** set the placement first, then open, and expect a running animation. Owner: Design.

### X3, low, new: "The Code lane that is open holds other work" is not checked
`WorkCard.tsx`, the note for `laneClosed`. The text appears whenever a lane of the role is open, also when that lane has no task at all. I saw it with one suspended lane that has a task and one open lane without any. **Suggested fix:** "The Code lane that is open is another one." No task in today's records shows this note.

### X4, low: a question may count for a moment after a turn without text
The turn floors are read again when the lane's phase changes. Until that answer arrives, the tab uses the ones it read when the turn began, and main may not have updated them yet, because it does so once a second. An old question can then count for the length of one call to main. If the call fails, the floors are empty and an old question counts until the next change of phase. I found this by reading. No change needed.

## The points

**1. V1: fixed.** My measurement with the real `SidePanelSlot` and `CanvasPanel`, in a window 1,000 px wide:

| Placement | Tabs | `7db43bd` | `a386e46` |
|---|---|---|---|
| Beside the lane | first and last, of three and four | 18 to 228 px | 0 |
| Over the lane | first and last, of three and four | 67 to 277 px | 0 |

- With six tabs at 360 px only the tab row scrolls, by 42 px, and the last tab is whole. The keyboard focus brings a tab whole into the row.
- No `scrollIntoView` is left in the panel or the Work tab, and each `focus()` there has `preventScroll`.
- Without a Chromium the 11 cases are skipped. With `CI` set and only Google Chrome installed, they run and pass. The case with `CI` set and no browser at all I checked by reading: it fails, as it should.

**2. V2: fixed.** Both cases stay at 3 rows. A chip to a report that is not drawn still shows its day (Design's test).

**3. V3: fixed.** The suspended lane's task reads Waiting, the card says "Its lane is not open", and Open lane is disabled with "This task's Code lane is not open". See X3 for the sentence after it.

**4. V4: fixed.** Hidden, then quit while still hidden: the stored time stays the time of hiding.

**5. V5: fixed.**
- The tab counts exactly the kinds in `NOTIFYING_KINDS`. A fresh question counts, an old one does not, and nothing counts before the floors are read.
- I ran the tab's rule beside the notifier's, second by second, over a question and a later turn without text. They agree, except that the badge comes 4 s later by design. The badge also goes to 0 when the user looks at the window, and it covers all projects.
- The floors are read when a coordinator lane of the shown project changes phase, and not for other lanes. This also happens while an Operator lane is shown with the side panel closed. The cost is one small call.

**6. The data wiring: correct, except X1.**
- The wording follows the table in every case I tried: branch, base branch and no branch, each with true, false and unknown. "Merged" is gone as a state, and "not seen" stays.
- One call for each read of the reports, none per render: five new tasks caused no call. The steps of 1,000 and the hidden window are covered by Design's tests, which pass.
- A task opens the newest report of its own role, and one of another role only when there is no other.
- The card shows "Report for", the verdict and "lane folder's branch". At 360 px a long branch name is shortened and the text after it stays whole.

**7. Today's real records, from a copy.**
- 14 projects, about 4,660 nodes. Every state is the same as with `7db43bd`.
- Six older tasks with several reports now open the newest report and not the oldest, which is the intended change.
- Of the open tasks, two of the Code lane are marked as a guess, and the card says so. None has an unknown or closed lane.
- The installed app does not record branch, commit or verdict yet, so no real report has them. That part I could check with test data only. X1 and X3 are the two places where the card can state something untrue.

## What I ran
- The three typechecks: pass.
- The touched tests: 113 renderer tests and 61 store tests pass.
- The panel in a headless browser with test data, before and after.

Not run: the full suites and the Electron app. After the merge, look at one report's card in the running app, in a light and a dark theme: Design has not seen the new rows there either.
