# Scale-back batch 1, 2026-12-07 (Code lane)

Branch `operator/299700`, based on `main` @ `eee85f1`. Not merged, not pushed.
Brief: `dev/briefs/scale-back-batch-1-2026-12-07.md` (main checkout).

## Commits

| # | Commit | Change | Lines (+/−) |
|---|---|---|---|
| 1 | `4340bb3` | Rail add-agent "+" on every project's title row | +269 / −91 |
| 2 | `6eee753` | Design view behind a setting, off by default | +123 / −16 |
| 3 | `fe8adcb` | Remove the side panel's Plan tab; reword the coordinator charter | +64 / −443 |
| 4 | `7c92bf9` | Remove the side panel's Diff tab; Review diffs against the base branch | +229 / −211 |
| 5 | `8157b8d` | Remove Moodboard, the footer Activity timeline and the Agents Fleet tab | +63 / −1067 |
| | | Total, `eee85f1..8157b8d` | +694 / −1774 |

Additions include tests and driver changes: commit 1 adds a 130-line test file; commit 4 adds
93 lines in two new tests and rewrites the layout test (+62 / −86).

## Checks

Run after every commit: the Electron typecheck (main and renderer), the renderer suite and,
for commits 4 and 5 which touch main-process code, the Electron suite. All passed each time.
Final run at `8157b8d`:

```
$ (cd electron && npm run typecheck)
> tsc -p tsconfig.json --noEmit && tsc -p tsconfig.renderer.json --noEmit
(no errors)

$ npx tsc --noEmit -p tsconfig.json        # root config, includes the Tauri-era bridge
(no errors)

$ npx vitest run                           # renderer
 Tests  2201 passed (2201)

$ (cd electron && npx vitest run)          # main process
 Tests  1046 passed (1046)

$ (cd electron && npm run build:main)
⚡ Done in 59ms
```

Baseline at `eee85f1` was 2205 renderer and 1045 Electron tests. The renderer count fell because
the Plan, activity-tree and old layout tests went with their code; new tests were added for the
rail, the Design setting, the Plan/Diff/Moodboard coercions and Review.

## What changed, per commit

### 1. Rail add-agent control

- `ProjectRail.tsx`: the "+ Start an agent" row (old line 601, open group only) is gone. The `+`
  is now at the right end of every project's title row, at 264 and 70 px, open or not. It opens
  the same menu when the project has idle lanes, and the roster otherwise.
- `onAddLane` now takes the project id, and `handleAddLane(projectId)` in `DashboardView` opens
  that project's roster. Before, "Add an agent on the roster…" opened the roster of whichever
  project was open, which became wrong once the `+` was on every project.
- Test `project-rail-add-lane.test.ts`: the `+` is in each title row at both widths; the rail's
  element tree has the same shape whichever project is open (jsdom has no layout, so this
  asserts the cause); the `+` opens its own project's menu or roster.
- Driver `dev/drive-rail-states.mjs`, new scene `select-other`: reads the top of every header,
  orb and `+`, clicks a lane in a project that is not open, and reads them again, at both
  widths. Result on this branch: 8 tops compared, 0 moved, at 264 and at 70. Against the old
  `ProjectRail.tsx` the same scene failed: the second group's header and orb moved up 42 px and
  the `+` row moved down 80 px.
- `drive-rail-states.mjs` and `drive-rail-invariant.mjs` updated for the new `+` (label read from
  `aria-label`; no longer part of the "one left edge" assertion; the header is no longer held to
  the axis at 70).

### 2. Design view behind a setting

- New `lib/design-view.ts` (`operator.designView` in localStorage, off unless `'1'`).
- Operator preferences has a "Views" section with one switch, "Show the Design view". The state
  lives in `DashboardView` and is passed to the page, so the switch applies without a reload.
- Off: no Design tab in the session toolbar or the side panel, no "Show Design" palette entry.
  `withoutDesign()` (`lib/session-layout.ts`) shows a stored Design main view as the Console and
  a panel on Design as Preview, both at load (`coerceLayouts(raw, { design: false })`) and when
  the switch is turned off at runtime. `Project.design` is not touched.

### 3. Plan tab and the coordinator charter

- Deleted `PlanPanel.tsx`, `lib/plan-dispatches.ts` and its test; removed "Your tasks", their
  send button and the Plan suffix from `CanvasPanel.tsx`. The panel's footer band stays, empty,
  so its bottom rule lines up with the session footer.
- Default panel tab is `preview`.
- Coordinator charter (`roster.ts`) now reads: "Keep drafted and pending steps in Claude Code’s
  task list (TaskCreate/TaskUpdate); the user sees it in your terminal. Don’t print it into chat
  or call it private." The previous wording is appended to `SUPERSEDED_COORDINATOR_CHARTERS`, so
  `migrateStockCharters` moves stored copies. The launch-note size guard (4600) still passes.
- Kept: `session.todos` parsing (the rail hover card reads it).

### 4. Diff tab and Review

- Deleted `CanvasDiffPanel.tsx` and its 3 s `worktree_diff` poll.
- `DiffPanel.tsx` (footer Review) calls `worktreeDiff(path, baseBranch)`. `baseBranch` is the
  tab's `worktreeBase`, already passed in by `DashboardView`. Commit is now enabled from
  `worktreeStatus().changes` (uncommitted files), because the diff's file count includes
  committed work. Without a base (a lane in the main checkout) it diffs against HEAD as before.
- With Plan and Diff gone the panel has no reading tab, so `lib/session-layout.ts` lost
  `readingTab`. New rules: choosing Preview (or Design) as the main view while the panel shows
  it closes the panel; opening a panel that holds the main view's surface still sends the main
  view to the Console; a stored layout on a removed tab loads with the panel closed and the main
  view unchanged. `panelDragBounds`/`halfPanelW` lost the tab argument and the reading-tab range.
- Tests: `electron/src/main/worktree.test.ts` (real git) — a worktree with every change
  committed has 0 files against HEAD and lists both files against the base;
  `review-diff-base.test.ts` — Review asks for the base, lists the committed file, disables
  Commit and keeps Merge enabled.

### 5. Moodboard, Activity timeline, Fleet tab

- Moodboard: deleted `MoodboardPanel.tsx`, `electron/src/main/moodboard.ts`, the Project Home
  tab, the five IPC methods in `ipc.ts`, `operator-api.ts` and `env.d.ts` (`projectAssetDir` and
  the four `moodboard*` calls; `projectAssetDir` had no other caller) and the tile styles. The
  images under `~/.operator/projects/<id>/` are untouched. `planRestore` restores a stored
  `moodboard` project tab as `board` (test added).
- Activity timeline: deleted `SessionActivityView.tsx`, `lib/activity-tree.ts` and its test, the
  footer button and its view state.
- Agents page: `AgentsHubView.tsx` is now the page shell around `TeamView` (384 → 20 lines); the
  rail's Agents hint reads "the team's roles".
- `dev/mock-bridge.ts`: an unmocked `on…` method now returns a no-op unsubscribe instead of a
  Promise. With Preview as the panel's default, unmounting it in the harness threw
  "unsub is not a function" and unmounted the whole app.

## Left in place, and why

- `operator.plan.userTodos.*` localStorage keys: left, unread. Nothing reads them now.
- `AgentSession.activity` and the transcript tailer's 80-entry list: kept, the Gallery Activity
  page reads it (per the brief).
- `ProjectTask.source = 'mcp-dispatch'`: still written; its only reader was `plan-dispatches`.
  Harmless, and the task store is batch 2's subject.
- `DiffBody.tsx`: kept, the Board's diff card uses it.
- Moodboard image files on disk.
- `src/operator-bridge.ts` (Tauri era) still lists the moodboard methods. Not touched per the
  brief; the root `tsc` still passes.
- `dev/drive-settings-template.mjs` names the Agents page by the subtitle "Agents — every agent
  across your projects", which was already not in the source before this batch. Not changed.
- `dev/drive-rail-states.mjs` has failing scenes that do not involve the `+`: `gallery` expects a
  60 px strip and 8 foot controls, `version-line` expects an axis of 38, and `live-only` renders
  the harness's own project instead of its fixture, so its idle-lane count and label checks fail.
  I did not run the full driver on `main` to confirm they fail there too. The new `select-other`
  scene uses the harness's own projects and does not depend on the fixtures.

## Verified, and not verified

- Run in the mock harness (vite on port 1426, Playwright with the cached Chromium headless shell;
  the WebKit build this Playwright version expects is not installed, and nothing was installed):
  the rail scene above; session toolbar shows Console and Preview only; the side panel shows
  Preview only; the footer shows Terminal and no Activity; Project Home tabs are Board, Team,
  Memory; the Agents page shows Team with no tabs; the Preferences switch turns Design on, after
  which the toolbar and the panel show Design. No page errors after the mock-bridge fix.
- Not run in the Electron app. Needs the GUI:
  - the `+` on the title row at 70 px: long names are now cut sooner (EL-ENCANTO renders as
    "EL-ENCA…"), and the name is centred in the space left of the `+`, 7 px left of the strip's
    axis. Design's report listed this as an open question.
  - the `+` and the `⋯` menu trigger sharing the title row on hover;
  - Review on a real lane whose work is committed, including Merge from that state;
  - an existing install's stored layouts (Plan, Diff, Design) loading as described above;
  - the Preferences switch in the packaged app.
