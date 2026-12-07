# Scale-back batch 1: Review fixes, 2026-12-07

Branch `operator/991d00`, started from `operator/299700` at b1867ab. It holds the batch and the
fixes, one commit per finding. Not merged and not pushed.

Findings: `dev/results/scale-back-batch-1-review-2026-12-07.md` (main checkout).

| Finding | Commit | What changed |
|---|---|---|
| M1 | 87d8209 | `panelToggleBlocked()` in `lib/session-layout.ts` is true when every tab the panel offers is the main view's surface. With Design off, that means the main view is on Preview. In that state the toolbar button is disabled, with the title "Preview is already in the main view, and the side panel has nothing else to show". `togglePanel` does nothing, and ⌘K drops "Show side panel". An open panel can always be closed. With Design on, nothing changes. |
| M2 | 6006c28 | `shownLayout(stored, design)` returns the stored layout with defaults filled in, passed through `withoutDesign` while Design is off. `setPanelOpen`, `togglePanel`, `patchLayout` and the screen all read the layout through it. |
| M4 | 975c131 | `worktreeDiff` returns `baseMissing: true` when `merge-base` fails. Review then shows "Base `<name>` not found: showing uncommitted changes only" above the diff. Added to `WorktreeDiff` in `shared/types.ts`. |
| M3 | 3b52e94 | At 70 px there is no "+" on the title row. The name is centred and cut the same way as on main. At 70 px, "Add an agent…" is the first item in that project's ⋯ menu. It does what the "+" does: it opens the agents menu (at the ⋯ menu's spot) when lanes are idle, and the roster when none are. At 264 px the "+" stays on the title row. In `dev/drive-rail-invariant.mjs` the header check is back to `offAxis: !collapsed \|\| g.truncated`. `idleRoles()` is now shared by the agents menu and the new menu item. |
| L1 | 7567b35 | Status letters now come from `git diff --name-status -z` against the same merge-base, so committed files show A, D or R instead of always M. Names and counts are read with `-z`, so a rename appears once, under its new path, which is the path of its diff block. Untracked files keep `??`. A staged rename in `git status` (`old -> new`) is also listed under the new path. |
| L2 | 3e9141a | A project that is closing gets no "+", and its 70 px ⋯ menu leaves out "Add an agent…". |
| L3 | 8f20f4b | The ⌘K label now reads "Agents — one team for the whole app". Stale comments fixed: DashboardView (refocus rule, footer), `format.ts` (`fmtDur`), `tool-summary.ts`, `shared/types.ts` (Project), and the `mock-bridge.ts` fixture task. |
| L4 | none | Stated here, as the brief asked. `patchLayout` writes the whole coerced map. With Design off at load, the first layout change in any session permanently drops every other session's stored Design placement, so turning Design back on does not bring those placements back. `Project.design` is not touched. |

## Tests added

- `src/renderer/lib/session-layout.test.ts`: `shownLayout` (M2, 4 cases) and `panelToggleBlocked`
  (M1, 6 cases). The M1 cases include an "every unblocked toggle with Design off keeps Preview
  where it was" check run over all layout states.
- `src/renderer/lib/panel-toggle-wiring.test.ts`: checks against DashboardView's source.
  `togglePanel` returns when blocked, the toolbar receives `panelToggleDisabled`, and
  `setPanelOpen`, `togglePanel` and `patchLayout` read the layout through `shownLayout` and never
  read `[sid].panelOpen` directly.
- `src/renderer/lib/rail-menu-wiring.test.ts`: the 70 px ⋯ menu lists "Add an agent…" first, only
  while the rail is collapsed and the project is not closing, and it opens the agents menu or the
  roster.
- `src/renderer/components/sidebar/project-rail-add-lane.test.ts`: no "+" at 70 px, the "+" is on
  every title row at 264 px, no "+" on a closing project. The existing test that the rail layout
  is unchanged when another project is opened still runs at both widths.
- `src/renderer/components/session/review-diff-base.test.ts`: the base-not-found notice is shown
  and has the exact text, and it is absent when the base resolves.
- `electron/src/main/worktree.test.ts`: an unresolvable base sets `baseMissing` and lists only
  uncommitted files. Committed A/M/D/R files get their own letters, and the rename is listed as
  `new name.txt` with a matching `diff --git a/old-name.txt b/new name.txt` block. Untracked files
  keep `??`.

## Checks, after the last commit

```
electron: npm run typecheck          exit 0
root:     npx tsc --noEmit -p tsconfig.json   exit 0
root:     npx vitest run             Test Files 139 passed (139)   Tests 2223 passed (2223)
electron: npx vitest run             Test Files 64 passed (64)     Tests 1049 passed (1049)
```

The same four checks ran after every commit, and each run passed. One exception: the first M2
commit left an unused `DEFAULT_LAYOUT` import that failed the root tsc. My check script had
reported success anyway, so I fixed the import, amended the commit (now 6006c28) and fixed the
script.

## Not run, and what still needs the GUI

- **`dev/drive-rail-invariant.mjs` and `dev/drive-rail-states.mjs` did not run.** The installed
  Playwright 1.61.1 expects WebKit build 2311, and only build 2287 is in
  `~/Library/Caches/ms-playwright`. Installing a browser on the Mac is the user's call
  (`npx playwright install webkit`). So the restored header check and the `select-other` scene at
  both widths have not been run against this branch. `select-other` still compares the tops of
  headers and orbs. At 70 px it no longer finds any `[data-rail-add-lane]`, so it measures fewer
  elements than before. It fails if it measures fewer than 6, and that has not been checked.
- In the real app:
  - M1: the disabled toggle on main-view Preview with Design off. Check its title and that its
    disabled ink is legible in each theme. It uses PreviewEditPanel's disabled ink,
    `color-mix(var(--fg-muted) 65%, var(--bg-surface))`.
  - M2: turn Design off while a session is on Preview with the panel open on Design.
  - M3: the 70 px row with only the name and ⋯ (centring, where "EL-ENCANTO" gets cut), and the
    ⋯ menu's "Add an agent…" opening the agents menu at the ⋯ menu's spot. This is the look the
    coordinator's decision is waiting on.
  - M4: Review on a lane whose base branch was renamed.
  - L1: Review on a lane that committed a rename.

## Left out on purpose

- With Design **on**, pressing the toggle on main-view Preview with the panel's stored tab on
  Preview still moves Preview into the panel. That is the documented `applyLayout` rule. Opening on
  the Design tab in that case would be a behaviour change no finding asked for.
- With the base missing, Merge stays enabled. Main still refuses the merge with a git error; the
  finding asked only for the notice.
- `handleLaunchRole` has no closing-project guard (L2 removes the controls that lead to it). An
  agents menu opened before Close was pressed can still start a lane.
- `fmtDur` has no callers left (TaskBoard uses `fmtDuration`); only `format.test.ts` uses it. Its
  comment now says so; the function is not removed.
- `transcript.ts:921` has a comment about how "the timeline draws" delegations. It was not on the
  L3 list and is unchanged.
- The Tauri-era `src-tauri` `WorktreeDiff` struct has no `baseMissing`. It is out of scope, as it
  was for the batch.
