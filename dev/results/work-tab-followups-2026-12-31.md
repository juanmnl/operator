# Work tab: follow-ups to Review #6549

Date: 2026-12-31. Branch `operator/work-tab-followups`, from main `03bb2d9`. Not pushed.
The spec change is on `operator/process-graph-spec` @ `d69b92b`.

## Commits

| Commit | Content |
|---|---|
| `8b13a87` | X2: the Chromium cases set the placement before opening |
| `c25d04d` | X3: the note for a task whose lane is not open |
| `4d6c291` | X1: the commit check is asked again |
| `ef9e3dd` | two faults of the report card at 360 px, found in the running app |

## X1: the commit check is asked again

`workMergedHeads` is now also asked:

- when a report's card opens, for that report's commit only;
- when the window is shown again, for all commits.

Nothing is asked per render or while the window is hidden. An error for the card's own question
leaves what was known.

Test (`work-panel.test.ts`): both branches are merged while the tab stays open. Five new tasks
cause no call and the card still reads "commit not in local main". Opening another report's card
asks for its commit and reads "commit in local main"; so does going back to the first. A change
made while the window is hidden is asked for when it is shown.

## X2: the Chromium cases slide in both placements

The harness now sets the placement, tabs and width with `lab.set` in a step of its own, and
`openAndWatch` only opens. Each of the ten placement cases expects `document.getAnimations()`
to hold one animation right after the opening.

With the old `scrollIntoView` put back in `CanvasPanel`, all ten placement cases fail, five
beside the lane and five over it. Before this change the five over the lane passed. With the
fix, 11 of 11 pass.

## X3: wording

"Its lane is not open. The Code lane that is open is another one." The open lane may hold no
task at all.

## Spec

`dev/results/process-graph-spec-2026-12-30.md` on `operator/process-graph-spec`:

- no "Merged" state, mark or diamond; a note that the older mock-ups still show them;
- the card's rows for a report, with the wording table of the commit check and when it is asked;
- the day rule: `Show <day>` names the nearest earlier day with rows left, and selecting adds a
  day only for a node that is not drawn; the fold of old open work was already there;
- Needs you counts a lane for the same reasons the app notifies and counts on the Dock badge.

The spec says "Report for" where the card now says "For task" (see below); it should follow
whichever label is kept.

## Seen running

Isolated instance, the Operator lane stopped at the folder-trust prompt, no working agent.
Panel at 360 px, one dark and one light theme (the app's default pair). Invented records: one
Code task with five reports, by task id and by ref, in a scratch repository with a merged
branch, a squash-merged branch and an open branch.

| Row or case | Dark | Light |
|---|---|---|
| "For task" chip on each of the five reports; it selects the task | seen | seen |
| "Verdict: changes" and "Verdict: pass" | seen | seen |
| "lane folder's branch", branch and 7 characters of the commit | seen | seen |
| "commit in local main" (merged branch) | seen | seen |
| "commit not in local main" (squash merge, open branch), with its title | seen | seen |
| Report from the main checkout: branch and commit, no check | seen | seen |
| A branch name of 47 characters: cut with an ellipsis, commit and check whole | seen | seen |
| Task with five reports: the card names #424, the newest of its own role; Open report shows it | seen | seen |
| Nothing drawn past the card's edge | measured, 0 | measured, 0 |
| X1: the open branch merged while the tab is open; opening the report's card reads "commit in local main" | seen | not checked |

All five reports read "Report, not seen": the check did not replace the state.

Captures in `work-tab-followups-2026-12-31/` (15 files, invented text only).

Not checked: other themes, widths other than 360 px, the list view, a detached commit ("lane
folder's commit"), and X1's window-shown-again case in the running app (mounted test only).

## Two faults found by looking, both fixed in `ef9e3dd`

1. **The label "Report for" broke over two lines** in the card's label column, at every width.
   The label is now "For task", which fits. This differs from the wording Operator asked for.
   If "Report for" is wanted, the label column has to be widened for every row of the card.
2. **The commit was not shown at 360 px.** The branch, the commit and the check shared one line,
   and the cut of the branch took the commit with it, also for a short branch name. The commit
   and its check are now one part that wraps to a second line and is never cut; the branch is
   cut only when it is longer than a line.

## Checks

- The three typechecks pass.
- Tests touched: `work-panel.test.ts` 55 pass; `panel-open.browser.test.ts` 11 pass. No full
  suite.
