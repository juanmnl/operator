# Review: second fixes for the heavy-run limit (#5128, F1 to F4)

Branch `operator/heavy-run-slots-fixes-2` @ `3599886`, merged in a scratch worktree with main @ `4a579ed`
(no conflicts). The app was not launched and no release was run.

## Verdict: MERGE

F1 to F4 are fixed. Three low findings remain, all in rare setups or rare commands.

**Is the feature ready for a release? Yes,** apart from the two unverified points: `auto` mode accepting
rewritten commands in a real lane, and the release check on a real package. G1 is a one-line fix that I
would include if there is another change before the release. I would not hold the release for it.

## Findings, by severity

### G1. `tsc -watch` with one dash takes a slot, also in the background

`electron/src/main/heavy-run.ts`, `HEAVY_TOOLS`, `tsc` and `vue-tsc`

TypeScript accepts its long options with one dash. The pattern only knows `-w`, groups that end in `w`, and
`--watch`. So `npx tsc -watch`, `npx tsc -b -watch` and `build: tsc -watch -p ./` count as full runs. I ran
`tsc -watch`: it was still running after 7 s. A lane that starts it in the background keeps one of the two
slots until the process ends, and other lanes then share the one that is left.

This was already so on main, and I missed it in the two earlier reviews. None of my 3,247 recent lane
commands use it. A script named `watch` is not affected, because its name excludes it. Fix: accept one or
two dashes before `watch` in both patterns.

### G2. When the lane's shell cannot read `wait.sh`, a strict shell does not run the command

`electron/src/main/heavy-slots.ts`, `hookOutput`

The hook now checks the same path as the command, as the same user. The check cannot see a restriction that
applies only to the lane's shell. I reproduced one with a macOS sandbox profile that denies the slot folder:

| Shell | Result |
|---|---|
| bash and zsh with normal options | An error line, then the command runs and keeps its exit code |
| `errexit` set, or a POSIX setup (`posix_builtins`, `emulate sh`, `emulate ksh`, bash POSIX mode, `/bin/sh`) | An error line, and the command does not run |

The limit Infra states, `wait.sh` deleted between the hook and the command, has the same result. It also
applies to a shell with only `errexit`, which the write-up does not mention. Both cases need a rare shell
setup and a rare file problem together, and the error line names the file. Operator replaces `wait.sh` by
rename, so an update leaves no gap. I accept this limit.

### G3. Some full runs do not match because `-w` or a name means something else

`electron/src/main/heavy-run.ts`, `WATCH_FLAG`, `STAYING_NAME`

| Command | What it means | On main |
|---|---|---|
| `npx prettier -w . && npm test` | `-w` is `--write` | same |
| `npx jest -w 4`, `npm test -- -w 4` with Jest | `-w` is `--maxWorkers` | same |
| `electron-rebuild -f -w node-pty && vite build` | `-w` is `--which-module` | same |
| `turbo run build --filter design-ui` | `design-ui` is a package name | matched |
| `npm run test:watcher` | tests for a watcher | matched |

These runs take no slot, which is the safe direction. The code comment that says `-w` is "watch" in every
program asked about is not correct for Prettier and electron-rebuild. The new rule, a `w` anywhere in the
group, added no wrong case in the 21 build commands I tried.

## What I checked

**(1) F1**

- 12 shell setups with 7 states of the files: normal, slot files missing, unreadable, only the first missing,
  only the first present, limit file missing, limit file unreadable. The setups include `posix_builtins`,
  `emulate sh`, `emulate ksh` and bash POSIX mode, with and without `errexit`. All 84 ran the command, with
  its own output and exit code.
- **The race between the test and the `exec` exists, and I consider it acceptable.** I renamed the slot files
  away and back without pause while commands ran under `posix_builtins`: 132 of 817 commands were lost.
  Nothing in Operator deletes or renames these files, so it needs another program to remove one within the
  few milliseconds between the two steps, in a shell with that option.

**(2) `wait.sh`**

- No variable of the script is left behind in bash, zsh or `emulate sh`.
- With the limit set to 3 s, the wait ended after 4 s on this busy machine and the command ran.
- Setting the limit to 0 released a waiting command at the next check. The exit code was kept each time.

**(3) F2**

- `rollup -wc`, `webpack w`, `webpack s` and `turbo run build:watch` no longer match, in the foreground or
  background. The same is true of a server in a `pre` or `post` script, also one level down.
- A `pre` script that ends (a linter, a build, `rimraf`) does not stop the match. One with an unknown program,
  such as `playwright install`, does. That is the stated rule and the safe direction.
- This repo's own full runs match as before. On my 3,247 recent lane commands and 138 package scripts, main
  and the branch give the same answer for every one.

**(4) F3 and F4**

- Each message names the file to look at. I saw them for a missing file, a hook that throws, one that prints
  nothing, one that never ends (stopped after 30 s) and a missing binary. The check passes on an asar made
  from the real build output, and removes its temporary folder.
- `rimraf dist && tsc` matches again.

## Checks run

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `build:main` | exit 0 |
| `heavy-*` and `session-settings` tests in electron | 6 files, 281 passed |
| `heavy-run-setting.test.ts` | 2 passed |

The full suites were not run, because nothing failed.

## Recommendation

Merge. Infra can fix G1 with the next change to this file. G2 and G3 need no work now.
