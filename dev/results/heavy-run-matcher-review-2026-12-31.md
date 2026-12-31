# Review: the heavy-run limit takes more commands

Date: 2026-12-31. Commit `1a3743f` on `operator/heavy-run-matcher` @ `46d08d0`. The branch merges into main without conflicts.

## Verdict: MERGE

I found no ordinary command that wrongly waits and is common, no crash, and no way for the limit to stick after a failure. Fix H1 before the next release: it is small, and it is the one case I found where this change lets a server take a slot. Decide on H2 before the release too, because lanes will wait clearly more.

## Findings

### H1, medium, new: a script file changed on the same line is judged by its old text
`heavy-run.ts`, `shellScript` and `written`. The matcher follows only a file written with `>` or `>>`. If another command on the line changes the script, the hook reads the text from before the line runs. All of these take a slot, although `suite.sh` starts a server when it runs:
- `cp start.sh suite.sh; bash suite.sh`, and the same with `mv`
- `tee suite.sh <<'E' … E`, then `bash suite.sh`
- `sed -i '' 's/test/run dev/' suite.sh && bash suite.sh`
- a Python heredoc that writes the file
- `git checkout other && bash suite.sh`

The server keeps the slot until it stops. With two slots, two such lines make every other run wait 300 s.

It is rare: among the 388 real commands that are newly matched, I found one that changes a script and runs it on the same line, and it was a test run.

**Suggested fix:** treat the script as unknown when an earlier command on the line names the same file, except commands that only read it or `chmod`. Do the same for every script after `git checkout`, `switch`, `pull`, `stash` or `reset`. Owner: Infra.

### H2, medium, a consequence to decide on: lanes will wait two to three times as often
See point 4. This is what the limit is for, but the user will notice it.

### H3, low, new: a script that waits for other test runs can wait for the commands that wait for it
Some lane scripts check `pgrep -f 'vites[t]'` in a loop until no test runs. Infra's own test file has one that waits up to 15 minutes. The script now holds a slot while it checks. A command that waits for that slot has `vitest` in its command line, so `pgrep` finds it and the script keeps waiting.

I reproduced it with the real `wait.sh` and one slot: the script used all its 12 checks and the other command waited 17 s, although no test was running. It ends when the loop ends, or after 300 s for the other command. I found one real command of this kind.

**Suggested fix:** no slot for a script that contains both a loop with `sleep` and `pgrep`.

### H4, low, new: small commands that now wait
- `bash -n suite.sh` only checks the syntax. Lanes used `-n` 23 times; none of those would have waited.
- `echo src/a.test.ts | xargs npx vitest run` is one file. Lanes used `xargs` with a test tool 5 times; none would have waited.
- `bash x.sh one`, when the script runs everything only for `all`. Both branches are counted.
- `node --inspect-brk node_modules/vitest/vitest.mjs run` waits for a debugger with the slot taken. `npx vitest --inspect-brk` is excluded, so the check is only missing for `node`'s own flags.

### H5, low, already on main: two forms that take a slot too long
- `caffeinate -i & npm test`: `caffeinate` does not end, and it keeps the slot.
- `x=build; for x in dev; do npm run $x; done`: the loop variable is not followed, so the dev server is read as a build.

### H6, low: a common script form still takes no slot
`cd "$(dirname "$0")" && npm test`. The folder is unknown, so `package.json` is not found. The same script with `npx vitest run` does take a slot.

## The points

**1. Commands that must never wait.** These take no slot, also inside a script file: a server after a test run, `vite preview`, `vitest --ui`, `vitest --watch`, `tsc --watch`, `tsc -b -w`, `npm start`, `exec node server.js`, and a server in a function or in a second script that is loaded with `source`. Installs, git, a single test file, and `cat`, `ls` or `chmod` on a script do not wait.
- `vitest` without `run` takes a slot in the foreground, as before. It runs once there, because a lane's command has no terminal. In the background it takes none.
- A full run with `run_in_background` does wait. That is so since 0.32.0, and nobody is blocked by it. It was 105 of the 982 matched commands.

**2. Reading script files: safe.** The hook only reads and never runs anything. A script inside a script is not read. I ran the built hook on a pipe, `/dev/zero`, a link to `/dev/zero`, a link loop, a folder, a file over 64 KB, an unreadable file and a missing one: no slot, exit code 0, nothing on stderr. It can read a file outside the working folder, but only the yes or no comes out. There is no time limit of its own; Claude Code's 10 s limit for the hook applies, and then the command runs normally.

**3. Parsing: holds.**
- 60,000 broken variants of the test commands: no exception.
- 1,000 commands from the tests: median 0.008 ms, 99% under 0.4 ms, slowest 3.8 ms.
- The worst input I built, 600,000 characters, took 1.2 s. Functions that repeat `"$@"` many times grow fast (155 ms at 12 copies through five functions); nobody writes that.
- The start of the process costs far more than the matcher: about 0.7 s at a load of 50 to 70, the same with the old matcher, the new one and an empty file. Node now starts for about 5% more of all commands.

**4. The wait.** I used the real commands since 2026-12-30 05:00 UTC, about 24 hours. "Busy" means an hour in which at least five lanes ran commands; there were 23.

| | Matched, foreground | Waited | Median wait | Total wait |
|---|---|---|---|---|
| Old matcher, as it happened | 565 | 133 | 45 s | 2.9 h |
| Old matcher, calculated | 565 | 67 to 96 | 36 to 62 s | 0.9 to 2.5 h |
| New matcher, calculated | 877 | 260 to 429 | 73 to 139 s | 7 to 18 h |

- That is 11 to 19 waits per busy hour over all lanes, against 5.8 measured now. With five lanes it is two to four per lane and hour.
- The range comes from background runs, whose length is not recorded; I tried 0 to 400 s. The calculation was too low for the old matcher. It also does not count that runs get faster with less load, so take it as a rough size.
- 16 to 70 commands would wait the full 300 s and then run anyway.
- **Suggestion:** release it with the limit at 2, and measure again after a day. If the waits are too long, 3 is available in Preferences.

**A line at the start of the wait is possible.** The hook itself cannot know whether the command will wait. `wait.sh` can print one line on stderr the first time it finds all slots busy. The user should then see it in the lane's terminal while the command waits. The agent still sees it only at the end, because it is blocked by its own command. I did not test how Claude Code shows it. I recommend it, given how much more lanes will wait. Owner: Infra.

**A command that asks for 600 s: acceptable.** Claude Code 2.1.358 does not stop a command at its timeout; it moves it to the background, and it keeps running. So the time lost in the wait does not lose the run. Of 33 such commands that waited, none reached the limit. With the new matcher I calculate that 7 to 23 commands a day would pass 600 s, wait included.

**5. Slots are released.** The lock belongs to an open file and the system drops it when the last process with that file ends. I killed the shell of a running script with `kill -9`: the slot stayed taken while the script's own process ran, and was free when that ended. The hook never holds a lock, so a crash in it changes nothing. Quitting the app frees the slots when the lanes' processes end. I tested this with processes, not by quitting the app.

## What I ran
- Typecheck, both electron configurations: pass.
- `heavy-run.test.ts`: 244 pass. All five heavy-run test files together: 331 pass.
- About 80 commands of my own through the old and the new matcher, with real files.
- Old and new matcher on 10,977 real commands: 594 and 982 matched, none lost. Script files and folders are read as they are now.

Not run: the full electron suite, and the new matcher in a running lane.
