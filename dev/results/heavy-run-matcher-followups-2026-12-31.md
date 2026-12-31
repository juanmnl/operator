# Heavy-run matcher: follow-ups to Review #6535

Branch `operator/heavy-run-matcher-followups`, from main 249f8f1. Not pushed.

## Result

- H1, H3, H4, H5 and H6 are fixed, one commit each.
- A command that starts to wait now says so on stderr. **In Claude Code's default view the person does not see
  the text until the command ends.** They see a line count, and the text only after ctrl+o. See "The line".
- Nothing recorded the waits, so `wait.sh` now writes one line per run to `~/.operator/logs/heavy-runs.log`.
- H3 has a cost: the full-suite scripts of one lane wait with `pgrep` themselves and now take no slot (17 of
  the 945 real commands that matched before).
- Before the release, or right after it, try one lane in auto mode. The hook's line now has a word after the
  path, and I could not test that mode.

| Commit | Content |
|---|---|
| 54d3741 | H1 |
| b3819f0 | H3 |
| e3c520d | H4 |
| 1fd7c51 | H5 |
| 49cd66f | H6 |
| f72acb6 | The line at the start of a wait |
| f248d58 | The log of runs and waits |

## The fixes

| Finding | Now |
|---|---|
| H1 | A script file is unknown, so no slot, after a command on the same line that names it, copies into its folder, or matches it with a pattern. Commands that only read it, `chmod` and `touch` are excepted. |
| H1, git | Every script is unknown after `git checkout`, `switch`, `pull`, `stash` or `reset`. I added `restore`, `merge`, `rebase`, `cherry-pick`, `revert`, `apply`, `am`, `mv`, `rm`, `clean` and `submodule`, for the same reason. |
| H3 | No slot for a script or a line with a loop, `sleep` and `pgrep`. |
| H4 | No slot for `bash -n`, for a tool that gets its files from `xargs`, and for `node --inspect…`. |
| H5 | `caffeinate` without a command counts as never ending. A loop variable has no known value, and neither has one set by `read`. |
| H6 | `$(dirname "$0")`, `${BASH_SOURCE[0]}`, `${0%/*}` and `$(cd … && pwd)` around them are followed inside a script file. |

Limits that remain:

- `xargs` with many files takes no slot either, because the hook cannot count them.
- A loop that waits with `ps … | grep vitest` instead of `pgrep` is not recognised. 5 of the 10,764 real
  commands have that form.
- `bash x.sh one`, where the script runs everything only for `all`, still waits. It was in H4 of the review and
  not in this task.

On the 10,764 real commands from 2026-12-30: 945 matched on main, 926 now. The 19 that were lost are the 17
above and 2 for H1, of which one really edits its script. None was gained.

## The line

`[Operator] Waiting for a test/build slot (limit 2 at once), up to 300s.` It is printed once, when all slots
are busy at the first look.

How Claude Code 2.1.358 shows stderr of a running command, seen in the installed program with a scratch
configuration and a local stand-in for the API:

| View | While the command runs |
|---|---|
| Default, both renderers (`default` and `fullscreen`, which lanes use) | Only the number of lines: `$ bash suite.sh (8s · 1 line)`. After the end: `Ran 1 shell command`. |
| After ctrl+o | The text, live |
| `--verbose` | The text, live |
| A `systemMessage` from the hook | Not shown until the command ended |

The model gets the text only with the result.

So the line helps a person who presses ctrl+o. To show the wait without that, Operator has to show it itself,
for example as the lane's status. I recommend that Design and Code look at it if the waits turn out long.

I also ran the real hook and `wait.sh` in that setup, with both slots held: the line appeared after ctrl+o, the
command ran after 9 s, and the log got its line.

## H2: how to measure the real waits

**Log:** `~/.operator/logs/heavy-runs.log`, one JSON object per line. The first lines come with the release that
contains this branch.

`{"start":1798697107,"end":1798697117,"kind":"test","bg":0,"limit":2,"got":"slot"}`

| Field | Meaning |
|---|---|
| `start`, `end` | When the command asked for a slot and when it went on, in seconds since 1970. Equal when it did not wait. `end` is not the end of the run. |
| `kind` | The tool, from a fixed list (`vitest`, `tsc+vite`, `build`). Never the command's text. |
| `bg` | 1 for a background command |
| `limit` | Slots allowed at that moment |
| `got` | `slot`, `late` (ran without a slot after 300 s), `off`, `error` |

A command that is stopped while it waits leaves no line. The file is cut to its newer half above 2 MB.

**After a day with at least five lanes at work,** save this as a file and run it with `python3`:

```python
import json, os, statistics as st, collections
rows = [json.loads(l) for l in open(os.path.expanduser('~/.operator/logs/heavy-runs.log')) if l.strip()]
hours = collections.Counter(r['start'] // 3600 for r in rows)
busy = {h for h, n in hours.items() if n >= 10}
for name, bg in (('foreground', 0), ('background', 1)):
    part = [r for r in rows if r['bg'] == bg]
    waits = sorted(r['end'] - r['start'] for r in part if r['end'] > r['start'] or r['got'] == 'late')
    late = sum(r['got'] == 'late' for r in part)
    print(name, 'runs', len(part), 'waited', len(waits), 'late', late, 'median', st.median(waits) if waits else 0,
          'p90', waits[int(len(waits) * .9)] if waits else 0, 'total h', round(sum(waits) / 3600, 1))
n = sum(r['start'] // 3600 in busy and r['end'] > r['start'] for r in rows)
print('busy hours', len(busy), 'waits per busy hour', round(n / max(1, len(busy)), 1), collections.Counter(r['kind'] for r in rows).most_common(6))
```

I tried it on made-up lines. A busy hour here has at least 10 runs that asked for a slot. Review counted hours in
which five lanes ran commands, so the two "per busy hour" figures are only roughly comparable. Compare the
foreground numbers with Review's: 5.8 waits per busy hour and a median of 45 s before, 11 to 19 and 73 to 139 s
expected.

**What would justify a limit of 3.** The existing data speaks against it: beside two others, a full run took
about 4 times as long as alone, and memory pressure was above normal in 29% of the samples with three or more
runs, against 14.5% with two (`efficiency-measurements-2026-12-23.md`). In the last 400 lines of `resources.log`
it was above normal in 18%. So I would raise it only if all of these are true. The numbers are my proposal:

1. The waits cost much: a foreground median above 120 s, or more than 5% of the foreground runs `late`.
2. The machine has room: `pressure` in `resources.log` above 1 in less than 10% of the lines from busy hours.
3. A day with 3 (Preferences, "Tests and builds at once") shows a gain: wait plus run time of the full suites is
   lower than with 2, and no more tests fail by their time limit. The run time is in the transcripts, not in this
   log.

If 1 is true and 2 is not, more slots make it worse. Fewer or smaller runs are then the way to go.

## Checks

| Check | Result |
|---|---|
| `npx tsc -p tsconfig.json --noEmit` in `electron/`, before each commit from H3 on | exit 0 |
| `npm run typecheck` in `electron/` at the end | exit 0 |
| The five heavy-run test files, `npx vitest run --maxWorkers=3 src/main/heavy` | 434 passed |
| Electron suite once, `npx vitest run --shard=N/2 --maxWorkers=2`, both halves at the same time | 97 files, 2,022 tests: 2,021 passed, 1 failed by time (below) |
| Real Claude Code 2.1.358 with the built hook, bypass permissions mode | waits, runs, logs |

**The failure** is in `src/main/submodule-loss.test.ts`, which this branch does not touch. Its `beforeEach` runs
real git commands and has the default limit of 10 s; once it took longer (load 26 to 44). Alone, the file passed,
14 of 14 in 61 s. A limit of 30 s for that hook would fix it. I did not change it, because it is outside this task.

**Not checked:** auto mode. The hook's line is now `. '…/wait.sh' vitest`, with a word after the path. Claude
Code's safety check for that mode runs on its own servers and does not work with a stand-in. The line without
the word is accepted there today. If the check refused the new line, heavy runs in auto mode would be blocked
or ask. The release check for the packaged hook (`electron/scripts/assert-heavy-hook.mjs`) expects the new line;
its tests pass, and I did not run it on a package.
