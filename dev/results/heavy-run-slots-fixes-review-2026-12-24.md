# Review: fixes for the heavy-run limit (#5122)

Branch `operator/heavy-run-slots-fixes` @ `0298659`, merged in a scratch worktree with main @ `c524a1d`
(no conflicts). The app was not launched and no release was run.

## Verdict: MERGE

L2 to L5 are fixed. L1 is fixed for every example I gave, and a few rarer forms remain. There are four low
findings. F1 is new in this branch and takes one line to fix, so I would do it before the next release.

## Findings, by severity

### F1. With zsh's `posix_builtins`, a missing or unreadable slot file stops the command from running

`electron/src/main/heavy-slots.ts`, `waitScript`, the line `{ exec 9< "$__op_dir/slot-$__op_i"; } 2>/dev/null && …`

With that option, a failed `exec` redirection ends the shell, even inside an `&&`/`||` list. The command
never runs, the exit code is 1 and nothing is printed. I reproduced it with `/bin/zsh -o posixbuiltins`
and the slot files deleted, and again with the files unreadable. The script on main runs the command in the
deleted case, because it tests `[ -r … ]` first; this branch removed that test.

It needs two unusual things together: the option (`emulate sh` in `~/.zshenv` also sets it) and a missing
or unreadable slot file. Operator creates the files each time it prepares a lane. With the files present,
the command runs normally under this option. Fix: put the `[ -r … ]` test back before the `exec`, and add
this case to the startup-file tests.

### F2. A few long-running scripts still take a slot

`electron/src/main/heavy-run.ts`, `WATCH_FLAG`, `STAYING_WORD`, `packageManager`

| Script text | Why it matches | On main |
|---|---|---|
| `rollup -wc` | `-w` is only recognised as the last letter of a group. I ran it: it was still watching after 6 s | same |
| `webpack w`, `webpack s` | webpack's short names for `watch` and `serve` | same |
| `turbo run build:watch` | `watch` is only recognised at the start of a word | did not match |
| `posttest: node server.js` with `test: vitest run` | the `pre` and `post` scripts are not read | same |

The first three match only in the foreground. The last one also matches in the background, so the rule
"only programs known to end" does not hold there. The consequence is a slot held until the process ends.
None of the 138 package scripts I scanned on this machine changed to a wrong match.

### F3. A failure of the release check does not say what to do

`electron/scripts/assert-heavy-hook.mjs`

The messages say what is wrong ("… is not in the package", "the hook answered …", "the hook did not run:
…") but not where to look. A timeout only gives `spawnSync … ETIMEDOUT`. Fix: add one sentence that names
`scripts/build-main.mjs` for a missing file and `src/main/heavy-run-hook-entry.ts` for a wrong answer.

### F4. Some full builds no longer match

A `build` script that contains any program outside the lists is now left alone, for example
`rimraf dist && tsc`. It matched on main. The build then runs without a slot, which is the safe direction.
No script or recent command on this machine is affected. Common helpers such as `rimraf` could be added.

## What I checked

**(1) Matching**

- I tried about 85 script texts, including chains with `&&`, `||`, `;` and `&`, `npm-run-all`, `run-p`,
  `concurrently`, `sh -c`, `docker compose up` and scripts that call other scripts. Apart from F2, no
  long-running one matches.
- Scripts with a neutral name in `scripts/` still match in the foreground, as Infra says.
- I compared main and the branch on 3,247 of my own recent lane commands whose folder still exists: 75 match
  in both, none lost and none new. Infra's count of 146 of 635 is a different sample, which I did not repeat.
- This repo's own commands all match as before: `npx vitest run`, `npx tsc --noEmit`, `npm test`, and
  `npm run typecheck` and `npm run build:main` in `electron/`. In the background `build:main` no longer
  matches, as Infra says. The root package has no `typecheck` script.
- Among the package scripts, five more now match and none was lost. All five are real full runs.

**(2) `wait.sh`**

- The command ran with its own output and exit code in bash and zsh, each also with `errexit` and POSIX
  options, for 8 states: normal, slot files missing or unreadable, and a limit file that is missing, empty,
  without a newline, with a carriage return, or set to 6. F1 is the only failure.
- No variable of the script is left behind, in bash or zsh.
- An empty or wrong `PATH` changes nothing, because every program is called by full path.
- `/bin/date` costs about 10 ms per call on this busy machine, once per round of one second.
- The limit file is replaced by rename, so a partial write cannot be read. A missing or non-numeric file
  means "off", and the command runs.
- The wait ended after 3 s with the limit set to 3 s. The clock ends the wait if it goes backwards past the
  start or cannot be read. A smaller step back makes the wait longer by that step.
- `force_float` behaves as Infra describes: one attempt, then the command runs.

**(3) Release check**

- It starts the packaged app's own binary twice as plain Node: once to see that the file is in the asar,
  once to run the hook on a sample `npx tsc --noEmit`. The step before it starts the same binary the same
  way, so it adds no new requirement on the CI runner. It does not use `lockf`.
- I ran it with the development Electron binary on asar files made from the real build output. It passed on
  the good one, also with CI and lane variables set. It failed for a missing file, a hook that throws, one
  that prints nothing and a missing binary.
- It cannot hang: each start has a limit of 30 s, and a hook that never ends was stopped after 30 s.
- It wrote nothing to the home folder or `OPERATOR_DIR`, and does not read Claude's configuration.
- It has not run on a real packaged app. The next release will be the first time.

**(4) Skipping the `lockf` tests**

They are skipped only when `lockf` is missing or answers with its usage error (64). Here the descriptor form
returns 0, and a bad descriptor returns 73, which would not skip. So a real failure is not hidden on a
machine that has the form. No test was skipped here.

**(5) Range**

`MAX_SLOTS` is 4. A stored 6 is read as 4 by the app and by the script.

## Findings from #5122

| Finding | Status |
|---|---|
| L1, long-running scripts | Fixed for all my examples; F2 lists what remains |
| L2, startup files | Fixed. F1 is a new case with a different option |
| L3, setting change while waiting | Fixed, tested with real locks |
| L4, missed full runs | Fixed |
| L5, range | Fixed |

## Checks run

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `build:main` | exit 0 |
| `heavy-*` and `session-settings` tests in electron | 5 files, 229 passed |
| `heavy-run-setting.test.ts` | 2 passed |

The full suites were not run, because nothing failed.

## Recommendation

Merge. Infra should fix F1 before the next release, with F2 and F3 in the same change. The open point from
#5122 remains: someone should confirm in a real lane that `auto` mode accepts several rewritten commands.
