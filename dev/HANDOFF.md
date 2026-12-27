# Handoff — 2026-12-27

`main` = `4f335ea` (pushed), tagged `electron-v0.32.0`. Release run 51999145313 published 0.32.0 on its
second attempt. Attempt 1 failed at the DMG step with `hdiutil: create failed - Resource busy`, after
signing and notarization had passed and before any release was created. `gh run rerun 51999145313
--failed` passed with no code change and the tag was not moved. The cause of the first failure is not
confirmed; it did not recur.

Verified after the run: `juanmnl/operator-releases` v0.32.0 is Latest with six assets in state
`uploaded`; `shasum -a 256 -c SHA256SUMS.txt` is OK for the DMG, the zip and the tar archive;
`juanmnl/operator` `electron-v0.32.0` has seven assets; `latest-mac.yml` and `latest.json` read 0.32.0.
Not verified: the installed app. Nothing in 0.32.0 has been used in daily work.

Work ran 2026-12-22 to 12-27 through lanes: Code, Design, Infra, Review and Research. Operator (the
routing role) read each returned diff, merged with `--no-ff`, and ran the suites on main.

## First things to check in the installed app

1. **macOS notification banners.** The dev binary is unsigned and cannot post them (UNErrorDomain
   error 1), so the banner for a lane that needs you has never been seen. Check with the window
   focused (no banner expected), hidden, minimized and closed.
2. **Plan meter.** In Design's dev run the first plan read timed out at 120 s and the second succeeded.
3. **Heavy-run limit** with real lanes in auto mode: a third full test, typecheck or build should wait.
4. **Link previews** in the terminal for image paths and URLs.

## What shipped in 0.32.0 (release notes: `electron/release-notes/0.32.0.md`)

- **Usage and cost.** Plan-limit fetch has a 120 s limit, keeps the last figures after a failed
  refresh, shares one fetch, and survives a process with no file descriptors left
  (`plan-limits.ts`). Cost rates match the exact model and use measured rates (`usage.ts`). The usage
  scan reads transcripts of any size in parts shared with the tailer (`line-chunks.ts`), and
  concurrent calls share one scan.
- **Heavy-run limit.** Two slots across lanes for full test, typecheck, build and Playwright commands:
  a PreToolUse Bash hook, `lockf` on fd 9, only for lanes in auto or bypass mode, a wait of at most
  5 minutes, then the command runs anyway. Watchers and long-running scripts take no slot. Setting:
  "Tests and builds at once". `electron/scripts/assert-heavy-hook.mjs` runs in `release.mjs` against
  the packaged app.
- **Terminal link previews.** Hover cards for image paths and URLs; images and local URLs open in the
  side panel.
- **Notifications and the menu bar menu.** Every toast names the project and the lane; toasts sit at
  the bottom right; the menu is grouped by project with no submenu. Decisions by the user: no number in
  the app bar, the tray flashing stays as it is (`tray-anim.ts` untouched).
- **Needs-you notices decided in main** (`needs-you-watch.ts`, `needs-you-notify.ts`): sent with the
  window closed, the Dock badge kept across a reload, no notice for a question that is older than the
  resumed lane's process (`Transcript.askedHere`).
- **CI.** `build.yml` has a second job, `electron`: electron typecheck, main build and the electron
  tests on every push, with a summary of how many heavy-run tests ran with real locks (18 ran, 0
  skipped on macos-15). Read-only token. `electron.yml` downloads Electron before the release tests.
- **Tests.** `worktree.test.ts` scanning tests use their own `OPERATOR_DIR` and copied repositories;
  `last-run.test.ts` stops each recorder before removing its folder. Both had failed once under load.

Last suite results on main: electron 88 files, 1727 passed; renderer 168 files, 2861 passed (CI run
51998880731 on `4f335ea`).

## Open, not dispatched

Each has a write-up in `dev/results/` under the date given.

- **Notifications (review lows, 2026-12-24):** Cmd-J waits for main before moving (H3); the
  unsent-message flag is kept when there is no window (H4); a failing pass logs every second (H5);
  possible double notice when a live lane's conversation moves to another file.
- **Menu and toasts (2026-12-24):** G1 to G5 in the second review.
- **Worktree tests (2026-12-24):** four gaps, including Settings removal acting on every worktree.
- **Clean-quit record:** a lane spawned during teardown is missing from it (L1, 2026-12-26).
- **Design's pre-release findings (2026-12-26):** the MCP server path misses under `npm run dev`
  (packaged build confirmed fine by the release checks); Restart on a lane with an open question gives
  no warning; the rail and Cmd-J count "needs you" differently; two lanes sharing a checkout got the
  same dev port; same-named projects are not told apart in some places.
- **Usage:** quitting during a fetch leaves the process; figures for an old account can show for up to
  an hour.
- **Release script:** if `hdiutil` reports "Resource busy" again, add a retry around `hdiutil create`
  at `electron/scripts/release.mjs:381`.

## Waiting for a decision

- **Research's efficiency proposals** (per-lane limits on connectors, skills and tools; compaction at
  250k; ending a lane when its task is done): they need a per-role decision.
- **Other LLM providers** (OpenCode, Mistral Vibe, Hermes, a non-Claude Operator): parked.
- **Design's pre-release branch** `operator/pre-release-checks-2026-12-26` @ `681e5b3`: not merged. Its
  screenshots show account usage figures and this repository is public. The result file could be added
  to main without the screenshots.

## Branches and worktrees

- Merged, safe to remove with their worktrees (under a scratch folder of an earlier session):
  `operator/ci-electron-checks`, `operator/ci-followups`, `operator/heavy-run-slots`,
  `operator/heavy-run-tsc-watch`, `operator/heavy-run-slots-fixes`,
  `operator/heavy-run-slots-fixes-2`, `operator/release-0.32.0`.
- Not merged, one commit each, design proposals from 2026-12-07: `operator/19d880`, `operator/3f53c0`,
  `operator/8c9c00`, `operator/ba61c0`.
- `~/.operator/worktrees/operator-1edc00` @ `556adcd` belongs to a lane.

## Rules that still apply

- Never start `electron.yml` by hand, not as a dry run either: it creates the tag and the release. Do
  not move a pushed tag. Never regenerate the updater key.
- A failure before "Create the release on juanmnl/operator" is recovered with
  `gh run rerun <id> --failed`. The checklist is in `dev/results/release-0.32.0-prep-2026-12-26.md`.
- Never pass `--delete-branch` to `gh pr merge`. A new feature branch goes in a fresh worktree.
- Any new pty write path goes through the submit queue and main's write gate.
- Dev instances use an isolated `OPERATOR_DIR`, never `~/.operator`. Test lanes are real agents.
- Dispatch rules: Review runs the typechecks and the tests a diff touches; a lane runs the full suites
  at most once on its branch; the full suites run once on main after a merge; each brief names the
  risky cases and an output file.
- In zsh write `"${SHA}:refs/heads/main"`; `"$SHA:refs/..."` is read as a modifier and fails.

## Left on the Mac by test runs

Folder-trust entries for three scratch folders in `~/.claude.json` and six test-lane transcript folders
under `~/.claude/projects`, from Design's dev run on 2026-12-26. Five skill folders were moved from
`~/.claude/skills` to `~/.Trash/claude-skills-removed-2026-12-22/` on 2026-12-22.
