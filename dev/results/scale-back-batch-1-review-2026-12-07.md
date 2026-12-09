# Review: scale-back batch 1 (`operator/299700`), 2026-12-07

Reviewed `git diff main...operator/299700` (6 commits, 4340bb3..b1867ab, 49 files, +852/−1774)
against the brief `dev/briefs/scale-back-batch-1-2026-12-07.md` and Code's report on the branch.
Read in a temporary detached worktree in the scratchpad (removed afterwards); the main checkout
was not touched.

## Verdict

**Merge after fixes.** Fix M1, M2 and M4 first; each is a few lines. M3 is a design decision
(the collapsed rail's name axis). Design should make that call, and Code made it alone by
loosening the invariant driver. The Low items can go in batch 2.

## Checks run on the branch

All green, same counts as Code reported:

```
electron: npm run typecheck   (tsc main + renderer)   no errors
root:     npx tsc --noEmit -p tsconfig.json          no errors
root:     npx vitest run      Test Files 137 passed   Tests 2201 passed
electron: npx vitest run      Test Files 64 passed    Tests 1046 passed
```

I also ran a throwaway probe of `coerceLayouts` / `applyLayout` / `withoutDesign` against stored
layouts from an existing install (not committed). Its output backs M1 and M2 below.

## Findings, most severe first

### M1 (Medium). With Design off (the default), the panel toggle while the main view is Preview swallows the Preview

`src/renderer/lib/session-layout.ts:58-63` (`applyLayout`), reached from `togglePanel`
(`src/renderer/views/DashboardView.tsx:519`).

With Plan and Diff gone, the panel's only tab is Preview, and the default `panelTab` is now
`preview`. Probe output:

```
main preview            {"mainView":"preview","panelOpen":false,"panelTab":"preview"}
then toggle panel open  {"mainView":"terminal","panelOpen":true,"panelTab":"preview"}
then toggle closed      {"mainView":"terminal","panelOpen":false,"panelTab":"preview"}
```

Scenario: the user is on main-view Preview and presses the side-panel button. The main view
switches to the Console and the Preview remounts in the panel, so the page reloads. Pressing the
button again closes the panel and leaves the Console, so two presses of a show/hide toggle have
taken the user off Preview. On `main`, the same press opened Plan beside the Preview. The commit
documents the rule ("opening a panel that holds the main view's surface still sends the main view
to the Console") but not what it does in the default configuration.

Fix: when the panel would show only the main view's surface, the toggle should do nothing: disable
it, or hide it, on main-view Preview with Design off. The other option is to treat "open" as
"move Preview to the panel" and say so in the button's title.

### M2 (Medium-low). Design turned off at runtime: the panel toggle reads the raw stored layout, not the one on screen

`src/renderer/views/DashboardView.tsx:512` and `:521` read
`sessionLayoutsRef.current[sid]?.panelOpen`. The screen shows `withoutDesign(stored)`
(`:371-372`), and `patchLayout` (`:386-388`) also works on `withoutDesign(base)`.

Scenario: a session's stored layout is main = Preview, panel = Design, open. The user turns the
Design setting off. The screen shows the panel closed (`withoutDesign` closes it, probe:
`runtime off view {"panelOpen":false,...} stored.panelOpen true`). The first press of the panel
button computes `!true = false`, patches `panelOpen: false`, and nothing changes. It also calls
`beginLayoutMove('panel', delta)` with a non-zero delta for a move that never happens, so the
terminal's fit is pinned until the settle fallback fires. The second press opens the panel.

The same staleness applies to every session whose layout has not been patched since the switch
went off. Fix: read `panelOpen` through the same `withoutDesign` view in `setPanelOpen` and
`togglePanel`. Alternatively, when the switch turns off, rewrite every stored layout with
`withoutDesign` once.

### M3 (Medium, design). The collapsed rail's project name is now 7 px off the strip's axis, and the guard for that was relaxed

`src/renderer/components/sidebar/ProjectRail.tsx:836-871` puts the `+` in flow at the row's right
end. In `dev/drive-rail-invariant.mjs:349-353`, the header changed from
`offAxis: !collapsed || g.truncated` to `offAxis: true`.

At 70 px the name is now centred in the width left of the 14 px `+`, so its ink sits 7 px left of
the axis that every other collapsed item is held to. Long names are cut sooner: Code reports
"EL-ENCANTO" rendering as "EL-ENCA…", which fit before. Code flagged this as an open question but
also turned off the assertion that would have failed. Design should decide whether the collapsed
`+` belongs on the title row at all; at 70 px it could sit under the orbs or appear only on hover.
If Design accepts the offset, restore a narrower assertion that pins the header at the new offset,
so a later drift is still caught.

Also not verified without the GUI: on hover at 70 px, the `⋯` (absolute, `right: 16`, 14 wide)
covers about 14 px of a roughly 50 px name field next to the `+`. The numbers do not overlap, but
the result is three controls on a 70 px row.

### M4 (Medium-low). Review falls back to HEAD silently when the base cannot be resolved

`electron/src/main/worktree.ts:357`:
`(base ? await gitOk(path, ['merge-base', base, 'HEAD']) : null) ?? 'HEAD'`.

Scenario: the lane's `worktreeBase` branch was renamed or deleted in the source repo, or the
histories are unrelated. `merge-base` fails, the diff silently runs against HEAD, and a fully
committed lane shows "0 files" with Commit disabled and Merge enabled. That is the exact symptom
commit 7c92bf9 fixes, now with no sign that the base was not found. Merge then fails in main with
a git error. Fix: return a flag (for example `baseMissing: true`) and have Review say "base
`<name>` not found: showing uncommitted changes only".

The other base-branch cases behave correctly:

- Base branch moved: `merge-base` keeps the base's new commits out of the diff.
- All work committed: the files are listed, Commit is disabled through `worktreeStatus`, and
  Merge stays enabled. The new tests in `worktree.test.ts` and `review-diff-base.test.ts` assert
  this.
- No base: the diff is against HEAD and Merge is disabled because `canMerge` needs `baseBranch`.
- Lanes in the main checkout: there is no Review button
  (`worktreePath = tab?.worktreeBranch ? tab.cwd : null`), so the "without a base (a lane in the
  main checkout)" comment in `DiffPanel.tsx:51-53` describes a path that is not reachable from
  the footer. Nit.

### L1 (Low). Committed adds, deletes and renames show as `M` in Review

`electron/src/main/worktree.ts:379` (`else files.push({ ..., status: 'M ' })`).

This line is not new, but before this branch only uncommitted files reached it. Every file a lane
committed is now listed from `numstat` with status `M `, including files it created or deleted.
A committed rename appears under git's numstat path form (`old => new` or `{a => b}/c`), which
does not match the `diff --git a/… b/…` block, so DiffBody shows one entry with no body. Fix:
use `git diff --name-status <merge-base>` for the status letter, and `--no-renames` for numstat
or parse the rename form.

### L2 (Low, plausible). The `+` is offered on a project that is closing

`ProjectRail.tsx:528-534` passes `onAdd` regardless of `closing`. `handleLaunchRole`
(`DashboardView.tsx:3541`) has no closing-project guard. Before this branch the `+` row existed
only in the open group. Scenario: Close project, then press that project's `+` and pick "Start
Code" while the teardown is in flight. A lane launches into a project whose lanes are being ended,
and it is either killed by the teardown or left running in a closed project. I did not run this.
Fix: hide or disable the `+` while `closing`.

### L3 (Low). Stale user-facing label and comments

- `DashboardView.tsx:6649`: palette entry "Agents — fleet across all projects". The fleet is gone,
  and the page is now the Team.
- Comments that still describe the removed Activity timeline: `DashboardView.tsx:5908` and
  `:7477`, `lib/format.ts:79` (`fmtDur` is still used by TaskBoard, so only the comment is stale),
  `electron/src/main/tool-summary.ts:3`, and `shared/types.ts:277` ("— later — moodboard").
- `dev/mock-bridge.ts:84` has fixture text about a "moodboard pass". It is harmless.

### L4 (Nit). The first layout change rewrites every session's stored layout

`patchLayout` writes the whole coerced map. When Design is off at load, the first layout change in
any session drops every other session's stored Design placement for good, so turning Design back on
does not restore them. The brief protects `Project.design` (untouched, verified), not per-session
placement, so this is acceptable. It should be stated in the commit or the report.

## Areas checked and clean

- **Stored layouts on an existing install** (`coerceLayouts`). Results from the probe:
  - Plan or Diff in the panel loads closed on Preview, and the main view is kept.
  - `moodboard` or any other unknown value falls back to the defaults.
  - `readingTab` is dropped.
  - With Design off, main view Design becomes the Console, and a panel on Design becomes Preview.
    The panel closes if the main view is already Preview.
  - Preview in both slots is resolved to the Console.
  - With Design on, the stored Design values are kept.

  `panelDragBounds` and `halfPanelW` losing the tab argument is correct. A stored width of
  300–359 px (allowed on load by `PANEL_MIN_W`) docks below the 360 px drag minimum. That already
  happened on `main` when the user switched from Plan to Preview, so it is not new.
- **`handleAddLane(projectId)` on a project that is not active.** `handleOpenProject` only sets
  `activeProjectId` and clears the other views, and `handleAddLane` does the same through
  `handleOpenProjectTeam`, so skipping the landing rule loses nothing. The roster's "Add an agent
  on the roster…" now names its project (`:6806`). The rail's idle-lane count and the menu's count
  agree: both treat suspended lanes as live.
- **Charter migration.** The appended `SUPERSEDED_COORDINATOR_CHARTERS` entry is character for
  character `main`'s `OPERATOR_CHARTER`. `migrateStockCharters` (hydrate at `:1069` and reconcile
  at `:2898`) and `prune-seeded-lanes` both read the array. The team layer cannot hold the old
  stock text, because `patchTeamRole` drops a value equal to the built-in at save time. Running
  coordinators keep the old note until they are relaunched. No agent-facing text left in `src/`,
  `electron/src/` or `dev/` mentions a Plan tab, Diff tab, Moodboard or fleet; the only matches
  are the frozen superseded strings and dated comments.
- **Removed IPC.** `projectAssetDir` and the four `moodboard*` methods are gone from `ipc.ts`, the
  `operator-api.ts` SPEC, `env.d.ts`, `mock-bridge.ts` and the qa bridges. The remaining
  references are only in the Tauri-era `src/operator-bridge.ts` (out of scope per the brief; root
  tsc passes). The deleted components' imports (`fmtDur`, `PANEL_SUBHEAD_H`, `persistFiles`,
  `queuedCountsByRole`, `StatusWave`, …) all still have other users, so nothing was orphaned. The
  `moodboard-*` CSS was removed.
- **`mock-bridge.ts` change.** Only names matching `/^on[A-Z]/` get the no-op unsubscribe. Every
  `on…` method in `env.d.ts` is a subscription that returns an unsubscribe, so this matches the
  real preload. It does not hide invoke errors: other unmocked methods still resolve `undefined`,
  as before.
- **Workspace restore.** `planRestore` maps a stored `moodboard` project tab to `board`, and a
  test covers it.

## Not verified (needs the GUI)

- M1 and M2 as seen on screen.
- The `+` and `⋯` together at 70 px.
- Merge from a fully committed lane in the real app.
- An existing install's real `operator.sessionLayouts` value.
