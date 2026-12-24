# Fixes for Review #5128: the limit on heavy runs across lanes

Branch `operator/heavy-run-slots-fixes-2`, from main @ `577f8a0`. F1 to F4 are fixed. The full suites were
not run, as instructed. The installed app and a dev instance were not launched, and no release build was made.

## What changed

**F1, shells where a failed builtin ends the shell (`heavy-slots.ts`).** This applies to zsh with
`posix_builtins`, `emulate sh` or `emulate ksh`, and to bash in POSIX mode. I went through every line:

| Line | Finding | Now |
|---|---|---|
| `exec 9< slot-N` | Ends the shell in zsh when the file cannot be opened | Runs only after `[ -r … ]` and after a subshell has opened the same file |
| `. wait.sh`, the line put in front of the command | Ends the shell in zsh and bash when `wait.sh` is missing | The hook leaves the command unaltered when it cannot read `wait.sh` |
| Final time calculation | Could fail if `date` printed something that is not a number | Skipped in that case |
| `exec 9<&-`, `read < limit`, `unset`, `break`, `kill` | Do not end the shell; measured or covered by the tests | Unchanged |

The script has no `set`, `export`, `readonly` or `return`. Its one `exit` is the intended one, for a lane that
was killed while its command waited. The line in front of the command is unchanged, because `auto` mode was
checked with that exact form. If `wait.sh` is deleted in the moment between the hook and the command, these
shells still end before the command.

**F2, long-running scripts (`heavy-run.ts`).** These no longer take a slot, in the foreground or background:

- `rollup -wc`: a `w` anywhere in a group of short flags counts as watch. This also applies to Vitest, Vite
  and electron-vite.
- `webpack w` and `webpack s`
- `turbo run build:watch`, `build-watch` and `web#dev`: these words count after a colon, dash, underscore
  or `#` in a task name
- a script whose `pre<name>` or `post<name>` script is not known to end

If a `pre` or `post` script is itself a full run, the command takes a slot.

**F3, the release check (`assert-heavy-hook.mjs`).** Each message now says where to look:

- missing file: `electron/scripts/build-main.mjs`
- wrong answer or error in the hook: `electron/src/main/heavy-run-hook-entry.ts`
- timeout: that the hook, or the app itself, did not finish in 30 seconds and was stopped, and what to check

**F4, helpers in build scripts.** The list is small, so I added it: `rimraf`, `mkdirp` and `copyfiles`.
`rimraf dist && tsc` matches again. `rm`, `mkdir`, `cp`, `echo`, `cross-env` and `npm run` of a script that
itself qualifies were already accepted, and now have a test. A build script with any other unknown program
is still left alone.

## Checks

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `build:main` | exit 0 |
| `heavy-*` and `session-settings` tests in electron | 6 files, 281 passed |
| `heavy-run-setting.test.ts` | 2 passed |

- **Startup files.** 5 zsh and 2 bash POSIX setups, and the 10 setups from before, are each run with 8 states
  of the files: normal, slot files deleted, slot files unreadable, only the first deleted, and a limit file
  that is deleted, unreadable, empty or odd. The command runs with its own exit code in all of them.
- **The new tests detect F1.** With `wait.sh` from main, the 5 zsh POSIX tests fail: exit code 1, no output.
- **One real session.** Claude Code 2.1.358 in an isolated lab, with `posix_builtins` in `.zshenv` and the
  slot files deleted. The command ran once and kept its exit code.
- **Real commands.** On 635 recent lane commands, the result is the same as on main for every one.
- **Release check.** With the development Electron binary on small asar files, it passes with the bundle
  and fails with the new messages when the file is missing or prints nothing. The other failures are covered
  by a new test file, `heavy-hook-assert.test.ts`.

## What remains

- The release check has not run on a real packaged app. The next release will be the first time.
- Someone should confirm in the real app that an `auto` lane accepts several rewritten commands.
- As before, a watcher set only in a configuration file, or a server in `scripts/` under a neutral name, can
  take a slot in the foreground.

## Limits accepted in Review #5140

- **A strict shell that cannot read `wait.sh` does not run the command (G2).** This needs `errexit` or a POSIX
  setup (`posix_builtins`, `emulate sh`, `emulate ksh`, bash POSIX mode, `/bin/sh`). It also needs one of two
  file problems: a restriction that applies only to the lane's shell, such as a sandbox, which the hook cannot
  see, or `wait.sh` deleted between the hook and the command. An error line names the file. With normal shell
  options the command runs and keeps its exit code.
- **Some full runs take no slot because `-w` or a name means something else (G3).** In
  `npx prettier -w . && npm test`, `-w` is `--write`. In `npx jest -w 4` and `npm test -- -w 4` with Jest, it is
  `--maxWorkers`. In `electron-rebuild -f -w node-pty && vite build`, it is `--which-module`. In
  `turbo run build --filter design-ui` and `npm run test:watcher`, a name contains a word that is read as
  long-running. These runs start without waiting, which is the safe direction.
