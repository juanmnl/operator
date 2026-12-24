# Fixes for Review #5122: the limit on heavy runs across lanes

Branch `operator/heavy-run-slots-fixes`, from main @ `8d211f3`. All five findings are fixed, and so are the
three test and release points. The full suites were not run, as instructed. The installed app and a dev
instance were not launched, and no release build was made.

## What changed

**L1, long-running commands (`heavy-run.ts`).** The name of a script is no longer enough. A script named
`test*`, `build*` and so on takes a slot only if every program in its text is known to end by itself. A word
list for servers is no longer used on the script's text. Accepted programs are:

- the known test, typecheck and build tools, and `node --test` or `tsx --test`
- a list of build tools (webpack, rollup, esbuild, tailwindcss, mocha and others), unless an argument is a
  watch or server word: `-w`, `-cw`, `--watch`, `serve`, `up`, `dev`, `start` and similar
- a script file in a `scripts/` folder, or one named for a build, test or check (`run-tests.mjs`)

`node app.js` and `docker compose up` are neither, so they do not match. Each of Review's examples is a test.

**Background commands.** I chose to match them only when the run is known to end. With
`run_in_background`, nothing is accepted because of a script's or file's name, the list of build tools is
not used, and Vitest counts only as `vitest run`. So `npx vitest run`, `npm run typecheck` and
`npx vite build` still take a slot in the background. `build: node scripts/build.mjs` does not.

**L2, startup files (`waitScript` in `heavy-slots.ts`).** Every command in the script that may fail is now
part of an `&&`/`||` list, and the elapsed time comes from `/bin/date +%s`. If the clock cannot be read, the
wait ends and the command runs.

**L3, changes of the setting.** The limit is read on every round of the wait. "No limit" or a higher number
releases a waiting command at the next check, one second later at most plus the time of the check. The
message says so: "Waited 3s for a test/build slot; the limit is now off."

**L4, missed full runs.** These now match: `tsc --noEmit --pretty false`, `npm run lint && npm test`,
`npx eslint . && npx tsc --noEmit` and `npx vitest run .`. ESLint, Prettier, Biome, oxlint and Stylelint
count as short checks: they do not take a slot alone. A file name containing `.test.` does not make a line
match, and `server.test.ts` in a `test` script no longer prevents a match.

**L5, range.** `MAX_SLOTS` is 4, the same as the page. A stored 5 to 8 is read as 4, in the wait script too.

**`lockf` in tests.** The tests that need real locks are skipped when `lockf` is missing or rejects a
descriptor, and the reason is in the test title. The tests with a stand-in for `lockf` always run. They cover
a missing `lockf`, one without the descriptor form and one that is killed: the command runs at once.

**Release check.** `release.mjs` now starts `out/main/heavy-run-hook.cjs` from inside the packaged app with
the app's own binary, and stops the release if the file is missing or does not rewrite a sample typecheck.
The check is in `electron/scripts/assert-heavy-hook.mjs`.

## Checks

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `build:main` | exit 0 |
| `heavy-*` and `session-settings` tests in electron | 5 files, 229 passed |
| `heavy-run-setting.test.ts` | 2 passed |

- **The new tests detect the old defects.** With the wait script from main, 12 of the 14 startup-file and
  setting-change tests fail. Both Review cases are among them.
- **Startup files.** Each is read by a real zsh through a `ZDOTDIR` of the test's own, or by bash through
  `BASH_ENV`. The tests check that the command runs, its exit code, and that a limit of one second ends the
  wait after more than one round.
- **One real session.** Claude Code 2.1.358, with `err_exit` and `typeset -F SECONDS` in `.zshenv`, in an
  isolated lab. The command waited while the slot was held, ran after the setting changed to "No limit", and
  kept its exit code.
- **Real commands.** Of 635 recent lane commands, 146 match, against 145 before. The new one is a full
  `tsc -b`. No earlier match was lost.
- **Release check.** Tried with the development Electron binary on small asar files: it passes with the
  bundle, and fails when the file is missing, prints nothing or cannot start. It has not run on a real
  packaged app.

## What remains

- A watcher set only in a configuration file (`watch: true` in a webpack config) cannot be seen from the
  command. The same is true of a server kept in `scripts/` under a neutral name. Both can take a slot, but
  only when started in the foreground.
- With `setopt force_float` in `.zshenv`, the wait ends after one attempt, so the limit does not hold there.
  The command always runs.
- I could not check whether the `macos-15` runner's `lockf` has the descriptor form. If it does not, the CI
  log shows the skipped tests with the reason.
- Someone should still confirm in the real app that an `auto` lane accepts several rewritten commands, as
  Review recommends.
