# Review: a limit on heavy runs across lanes

Branch `operator/heavy-run-slots`. Reviewed at `d8384c7`, merged in a scratch worktree with main @
`477d735`. The head moved to `f39f8e8` during the review; that commit only removes the Vitest worker
cap. I re-ran the checks on it. The cap itself is not reviewed, as instructed. The installed app and
a dev instance were not launched.

## Verdict: MERGE

In every case I ran in a normal shell setup, the command ran and gave the same result as without the
hook. Two unusual setups break that (L2). I found five low defects.

The main open question is `auto` mode. Claude Code's own safety check judges the rewritten command,
and a refusal would stop that command. Infra had one command accepted. I ran one rewritten typecheck
in my own `auto` session and it was accepted too. Two samples do not prove it always is. If a lane
reports a refusal, "No limit" stops the rewriting at once.

## Defects, by severity

### L1. A watcher or server behind a `test` or `build` script name can hold a slot for hours

`electron/src/main/heavy-run.ts:20-23` and the name rule in `packageManager`

A script named `test*`, `build*` or similar counts as heavy when its program is unknown, unless its
text has a word such as `watch` or `serve`. The short flag `-w` is not one of those words. These all
matched:

- `build:css`: `tailwindcss -i a.css -o b.css -w`
- `build:lib`: `rollup -c -w`; `build:w`: `webpack -w`; `test:mocha`: `mocha -w`
- `test:up`: `docker compose up`; `test:local`: `node app.js`

If a lane starts one with `run_in_background`, it keeps a slot until it is stopped. With two of them,
every other heavy run waits five minutes first. `npx tsc -bw` also matches.

It is Low because none of the 164 package scripts in the 23 projects I scanned on this machine does
this. Fix: treat `-w` in a script's text as long-running, and add `up`.

### L2. Two unusual `~/.zshenv` settings defeat the wait script

`electron/src/main/heavy-slots.ts`, `waitScript`

Both need all slots to be busy.

- **`setopt err_exit`:** `lockf` returns 75 for a busy slot and the shell exits there. The command
  never runs, and nothing explains why. I measured this with the option set in the shell directly.
- **`typeset -F SECONDS`:** the five-minute comparison fails with "integer expression expected", so
  the wait has no limit and prints an error every second. I measured this with real Claude Code.

Neither is in this machine's shell files. The same `err_exit` line in `.zshrc`, or `set -e` in
`.bashrc`, causes no problem, because Claude Code does not carry it over. Fix: call `lockf` as
`... && r=0 || r=$?`, and convert the elapsed time to an integer.

### L3. A command that is already waiting does not follow a change of the setting

`waitScript` reads the limit once, before its loop. I changed it from 1 to 0 while a command waited,
and it kept waiting until the slot was free. A user who chooses "No limit" because lanes are stuck
still waits up to five minutes. The write-up says running lanes follow a change at once, which is
true only for their next command. Fix: read the file inside the loop.

### L4. Some common full runs are not matched

- `npx tsc --noEmit --pretty false`: `false` is read as a file name, so the run counts as partial.
- `npm run lint && npm test` and `npx eslint . && npx tsc --noEmit`: `eslint` is not a known program,
  so the whole line is left alone.
- `node --test test/server.test.ts ...` in a `test` script: the word `server` in a file name counts
  as a server. One project here has this.
- `npx vitest run .` counts as a partial run.

These only make the limit less effective. Adding `eslint` and the value after `--pretty` would cover
most of them.

### L5. The setting accepts 5 to 8 in main, but the page offers up to 4

`MAX_SLOTS` is 8. A stored value of 6 works, but no option is shown as selected. Only a hand-edited
file or a direct call can cause it.

## The points you listed

**Failures that must not block the command**

| Case | Result |
|---|---|
| `OPERATOR_DIR` with spaces, both quote types and `$` | Works, also through real Claude Code |
| Malformed, empty or unexpected hook input | No output, exit 0 |
| Bundle missing, or `NODE_OPTIONS` that breaks Node | No output, exit 0 |
| `hook.sh` missing or unreadable | Exit 127 or 126. Infra measured that a failing hook does not block; only exit 2 does |
| Slot files unreadable, `limit` or `wait.sh` missing | Covered by the branch's tests, which pass |
| `lockf` missing, or too old for the descriptor form | By reading: the script gives up and the command runs. Not tested |

**Leaks into the command: none found.** In zsh and bash I compared options, aliases, traps, limits,
variables, `$?`, `$0`, arguments and directory with and without the script: no difference. Standard
input is untouched and nothing goes to standard output. Two small effects remain: descriptor 9 is
open in the command, and a zsh error message gives a line number one higher. A command that uses
descriptor 9 itself is not matched, or simply replaces it.

**The rewrite.** I ran 12 commands through real Claude Code 2.1.358, with and without the hook, in
zsh and bash. They covered a leading comment, a heredoc, a line continuation, pipes, `cd` that
persists, a non-zero exit, a background run and a short timeout. The only difference in results was
the longer timeout, which is intended.

**Timeouts near ten minutes.** The wait uses up the command's time. When the time ends, Claude Code
moves the command to the background instead of stopping it, and allows ten more minutes. So a long run
is not lost, but the lane gets its result later.

**Slots not released.**

- A daemon started by Node or npm does not keep the slot, and neither does one started by Python.
  git's file monitor does not either.
- A daemon started directly by a shell script does keep it, but such a script makes the line
  unmatched.
- Playwright's report server does not start without a terminal, in the installed 1.61.

**Starvation.** Waiting is not first come, first served, but each wait is limited to five minutes,
except in the second case of L2.

**Parent gone.** The script stops only if the parent existed at the start and is gone after a wait.
If the parent cannot be checked, it carries on.

**Injection: none found.** The command text is never put into a script; it returns as JSON. Paths are
quoted, and the setting is written as a whole number. A hand-edited value that is not a number turns
the wait off.

**Permission modes.** Only `auto` and `bypassPermissions` are rewritten. `default`, `acceptEdits`,
`plan` and `dontAsk` gave no output. I did not test a subagent that has its own mode.

**Packaging.** `release.mjs` packages everything in `out/`, and `build:main` produces the bundle and
fails if it needs `electron`. The release script does not start the new bundle from the packaged app,
as it does for the MCP server. If it failed there, the limit would silently do nothing.

**No new pty write path.** Confirmed. The only new write is the hook's own standard output.

**Hook cost.** 265 to 535 ms per call with a matching word, at a load of about 19.

## Checks run

On `d8384c7` and again on `f39f8e8`, each merged with main:

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `build:main` | exit 0 |
| `heavy-run-setting.test.ts` | 2 passed |
| `heavy-*` and `session-settings` tests in electron | 5 files; 162 passed on `d8384c7`, 161 on `f39f8e8` (one cap test removed) |

I did not run the full suites. No touched test failed and no shared test setup changed.

**One thing to watch in CI.** The shell tests run whenever `/usr/bin/lockf` exists. They need its
descriptor form, which I could confirm only on this Mac, not on the `macos-15` runner. If that
version lacks it, the tests fail there and block the release, although the app would be fine.

## Recommendation

Merge. Infra should fix L1, L2 and L3 before the next release; each is a small change. L4 and L5 can
wait. After the merge, someone should confirm in the real app that a lane in `auto` mode accepts
several rewritten commands.
