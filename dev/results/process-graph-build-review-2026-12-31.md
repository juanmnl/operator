# Review: the Work tab, version 1

Date: 2026-12-31. Branch `operator/process-graph-build` @ `9eca7b4`, compared with main `db6df7e`. `08ddca5` is left out, because main already has it as `ef5960f`. The branch merges into main `ef5960f` without conflicts.

## Verdict: HOLD for G1 and G2

Both fixes are small. After midnight the tab hides running and blocked work and says "Needs you 0". The root typecheck also fails on this branch. The rest is sound: project separation, the tab rules, the lane change, the drawing and the cost.

## Findings

### G1, high: work that is still open disappears when a new day starts
`work-graph.ts`, `shownDays`; `WorkPanel.tsx`, `needing`.

The tab shows the last day that has records, and "Needs you" counts only the days shown. The first record after midnight therefore hides everything from the day before, open or not.

- **Test:** a running task, a blocked task and a held dispatch from 23:40 to 23:58, with the blocked task's card open. One new task at 00:02 left one row, closed the card and changed "Needs you" from 2 to 0.
- **Today's real records,** copied at about 00:10: the tab opened with 3 rows. Two open Code tasks from 23:32 and 23:40 were hidden behind "Show 30 Dec".
- **How often:** 126 of about 2,550 stored tasks were open across a local midnight.

The spec asks for one day by default and for counts of the days shown, so the build follows it. The result is still wrong for a filter whose purpose is to show what waits for the user.

**Suggested fix:** always show days back to the oldest open node, or count "Needs you" over all days and let the filter show those days. Keep the selected node's day shown. Owner: Design.

### G2, medium: the root typecheck fails
`tsc --noEmit -p .` gives 6 errors on the branch and none on main:
- `work-panel.test.ts:389-398`: `process` has no type there (5 errors).
- `work-graph-layout.test.ts:169`: `.at()` is not in the configured library.

The write-up says that both typechecks pass; the two electron ones do. The workflows I searched run only the electron typecheck, so I would not expect CI to report this. Owner: Design.

### G3, medium: Escape stops working after a chip is pressed
`WorkPanel.tsx`, the card's `onSelect`. Pressing a "From" or "Cited by" chip replaces the card's content and removes the pressed button, so the focus falls to the page. Escape then does not close the card, and the arrow keys do nothing in the graph.

The same happens in the report view after a click on its text: Escape does not go back. In both cases Escape reached the window. It did not go to a terminal, because none had the focus.

**Suggested fix:** move the focus to the card after a chip, and make the report view focusable. Owner: Design.

### G4, medium: "not seen" is not saved when the app quits with the tab open
`WorkPanel.tsx`, the effect that writes `operator.work.seen.<project>`. The time is written only when the tab is closed or another lane is shown. A quit or a window reload does not write it.

In my test, reports already looked at were "not seen" again after a reload. Someone who leaves the tab open sees the same marks after each restart.

An update or a new day alone does not mark everything: with no stored time nothing is marked, and the stored time is kept per project in localStorage. **Suggested fix:** also write it on `pagehide` and when the window is hidden. Owner: Design.

### G5, medium: with two lanes of one role, the wrong task is marked
`work-graph.ts`, `newestOpen`; `work-lanes.ts`. The state comes from the role, not from the lane that received the task. With two Code lanes, the first asking and the second running, the graph marks the second lane's task "Needs you" and the first lane's task "Waiting".

`ProjectTask` already has `terminalId` and `claudeSessionId`, so this can be known now. "Open lane" could then also open the right lane. The stored records hold no such overlap today. Owner: Design.

### G6, low: some rows still move
- A task is placed by `startedAt`, so a queued task moves down when it starts. In the store, 11 tasks started a minute or more after they were created.
- A report is read up to about 4 s after it is filed. If it belongs above the visible rows, they move down by 22 px while the user is scrolled up.

### G7, low: "Needs you" is narrower than elsewhere in the app
`work-lanes.ts` has its own rule. It leaves out a lane whose composer holds a stuck message (`stranded` in `lib/needs-you.ts`). A lane that asks without an open task is not counted either, and that includes the Operator lane. **Suggested fix:** use `needsYouKind`.

### G8, low: other points
- **Tabs at 360 px:** Work, Preview, Artifacts, Diff and Image fit (327 px). With the Design view on and an image open there are six, which need 392 px, so Image is cut off.
- **Closing the panel:** the Work tab goes blank at once and the empty panel slides out for about a quarter of a second. The comment above that line explains why Preview avoids this.
- **After a failed read,** the message says that tasks are shown without the reports, but the reports read earlier are still drawn.
- **No index on project.** A project with few reports makes the query scan the whole table: 40 ms with 20,000 reports, against 2 ms for a large project. The store has 6,526 today. An index on `(project_id, id)` fixes it. Owner: Code.
- **Unused CSS:** `.work-scroll` asks for smooth scrolling and nothing uses it.

## What the tab shows with today's data
- **No report names its task** (0 of 164 now). The card says "not recorded", which is honest. The links come from `#N` in the text: 71 of the 114 tasks since 23 December have one, and another 10 name a report without `#` and get no link. "Cited by: no task yet" can therefore be wrong.
- **A lane with two open tasks:** the newer is drawn running and the older waiting. This is a guess, and nothing on the card says so. I suggest a short note there.
- **A restarted lane:** its column stays. A task whose lane disappeared (`abandoned`) reads "Turn ended", although the app only knows that its run stopped. A separate wording would be better.
- **Tasks without a recorded sender:** 35 of 168 in this project. The card says "From you", but that is also how tasks stored before the field existed look.

G1 is the case that misleads most.

## The eight points
1. **Main: correct.** The project filter is in SQL, no project gives no rows, and another project's report is not returned. Headlines hold no artifact text and the limit is 1 to 5,000. The panel reads when shown, on a new report, for an earlier day and on "Read again". It has no timer, waits while the window is hidden and is removed when another page is shown. The 4 s poll is unchanged.
2. **Tab rules: correct.** Work is first, only in the Operator lane, and the default only without a stored layout. For 120 combinations of stored layout, main view, Design and image, the toggle, closing an image and returning to Artifacts gave the same result as on main.
3. **Lane change: correct.** Selection, card and added days reset; view and filter stay per project. I found no other state that carries over. The "Latest" button also clears.
4. **Rows:** see G1 and G6. The other cases hold. Lines run only along rows and columns, by reading and by the layout tests.
5. **Keyboard:** see G3. On a node, a list row or the card, the keys are handled as described.
6. **"Not seen":** see G4.
7. **Colours and text: correct.** The four tokens clear 3:1 in all six themes. There are no literal colours or fonts, and no Approve, Retry or Route button. I looked at all 36 captures: the text is invented and nothing private is visible.
8. **300 nodes: fast.** The first draw of 150 tasks took 41 ms at 360 px and 52 ms at 903 px. With all 300 nodes, a state change took 4 to 9 ms.

## What I ran
- Typechecks: root fails (G2), both electron configurations pass.
- The touched tests: 289 renderer tests and 51 electron tests pass.
- The real panel in a headless browser, with test data and with a copy of this project's records. The real store was only read.

Not run: the full suites and the Electron app. Running lanes were simulated.
