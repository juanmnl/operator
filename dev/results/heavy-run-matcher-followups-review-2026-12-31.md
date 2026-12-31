# Review: operator/heavy-run-matcher-followups @ 89b316b

Date: 2026-12-31. Reviewer: Review. Base: main 249f8f1. It merges into main c4e9611 without conflicts.

**Verdict: MERGE.** H1 and H3 to H6 of #6535 are fixed. I found no way for the new parts to block a command or to write its text anywhere. All findings are low.

## Findings

### L1 (low, new): an argument with many `*` makes the hook slow

`heavy-run.ts`, `changesOf`. Each argument of a command that can write is turned into a regular expression, and every `*` becomes `.*`. When the argument starts with many stars and does not match, the time grows very fast:

| Line | Time in the matcher |
|---|---|
| `node x.mjs '<12 stars>q'; bash suite.sh` | 33 ms |
| 16 stars | 154 ms |
| 22 stars | 0.8 s |
| 40 stars and a longer script name | not finished when I stopped it (more than a minute) |

At 10 s Claude Code drops the hook and the command runs without a slot. So nothing breaks, but the lane waits 10 s and a processor core is busy. The line must also run a script file, and the stars must be in an argument of a command that is not known to only read.

It is rare. Of 11,445 real commands the slowest took 80 ms and 99% took under 1.5 ms. A Markdown text with ordinary `**bold**` words took 0.8 ms.

Suggested fix: replace a run of stars with one, and treat a pattern with more than about five wildcards as "can match anything". Owner: Infra.

### L2 (low, new): a script that runs twice on one line gets no slot

`./suite.sh; ./suite.sh` took a slot before and takes none now. `./suite.sh && ./scripts/suite.sh`, where only the file name is the same, takes none either; on main it took none for another reason (H6), so that one is not a loss. Report #6546 lists it as lost, which is wrong. The first run names the script, and running it by path is not in the list of commands that only read, so the second one counts as possibly changed. `bash suite.sh; bash suite.sh` is not affected.

Two of the 11,445 real commands have this form, and neither lost a slot by it. Suggested fix: a script file that was read and judged is no change to itself. The comment in the code says this for functions already.

### L3 (low, new): any `pgrep` in a script with a loop and a `sleep` costs the slot

The rule looks for three words anywhere in the script. A script that waits until its own server is up (`pgrep -f myserver`) and then runs the full tests takes no slot either. I found none among the real commands. Checking that the `pgrep` argument contains a test tool's name would narrow it.

### L4 (low, older): `package.json` is still judged by its old text

`git checkout other && npm test` takes a slot by the scripts in `package.json` as they are before the checkout. This is the same problem as H1 with another file. Leave it: `git pull && npm run build` has to keep its slot, and a `test` script rarely becomes a server.

## The points in the brief

**1. The line `. '…/wait.sh' vitest`**

- *Quoting and injection: safe.* The word comes only from the tool list and from the first word of the script-name pattern. Over the 11,445 real commands it took nine different values, all of them `a-z` and `+`. `wait.sh` checks the word again and writes `other` for anything else.
- A folder with a space, both kinds of quotes and `$(x)` in its name works in zsh and in bash. The command after the line sees no arguments, as before.
- *Auto mode: accepted when I typed it.* This lane runs in auto mode. I ran a command whose first line was the new form, with the branch's `wait.sh` in a scratch folder. It ran without a question or a refusal, and the log got its line.
- *What this does not show:* there the line was in my own command. In a real lane the hook adds it afterwards, with the real path. Permission rules are read against the rewritten command, as with the old line, and the program is still `.`. I expect no difference.
- *To try once in a running lane with the new build:* one `npx tsc --noEmit` in auto mode, in the foreground and in the background. Then look for the two lines in `heavy-runs.log`.
- After an update, an old `wait.sh` can be on disk until the next lane starts. It ignores the word.

**2. `heavy-runs.log`**

- *Content:* start, end, kind, background, limit and result. No command text and no path.
- *Several writers:* 40 shells wrote 200 lines while I replaced the file 20 times. 190 lines were there at the end and none was broken. Losing a line at the moment of the cut is stated in the code.
- *The cut:* a file above 2 MB became 1.05 MB with no broken line and mode 600. It runs only when a lane is launched.
- *A failed write:* a missing file, a file without write permission and a missing folder all let the command run with its own exit code and nothing on stderr (Infra's tests, in both shells and with strict shell options). The log is not created by the waiting shell.
- *Folder:* it is derived from the slots folder, so a development instance with its own `OPERATOR_DIR` writes to its own. My scratch instance did.

**3. H1**

- All five forms from #6535 now take no slot, and so do `cp -R other/ .`, `rm *.sh`, `tar xf`, and a name held in a variable.
- Ordinary lines keep their slot: `git status && npm test`, `git pull && npm run build`, `git stash && npm test; git stash pop`, `chmod +x x.sh && ./x.sh`, `git add x.sh && git commit … && bash x.sh`, `./x.sh | tee x.log`, `npm ci && bash x.sh`, and a script written with `cat >` on the same line.
- Real commands since 2026-12-30 05:00 UTC, more than Infra had:

| | Matched |
|---|---|
| main | 1,034 |
| this branch | 1,013 |
| this branch without the git rule | 1,015 |

The git rule costs 2 commands. 18 of the 21 lost ones are the `pgrep` scripts, and 1 is a script changed with `sed -i`. None was gained.

**4. H3: not too much load.** All 18 commands come from one lane. Its script waits up to 15 minutes until no test runs, and then starts the full suite in three parts with 10 workers together.

- While it waits it now holds no slot, which is the purpose of the fix.
- When it starts, no other test run is active, unless its 15 minutes are over. After that up to two runs with a slot can start beside it, so the worst case is three heavy runs instead of two.
- That is 18 of 1,034 runs in about a day. I would accept it. The better change is in that lane: with the limit in place its script does not need its own wait, and without the loop it takes a slot like any other. Its three parts would then hold one slot together.

**5. H4 to H6 and the line at the start.** All cases from #6535 give the right answer now. `$(dirname "$0")` and `$(dirname "$0")/..` are followed. `caffeinate -i -w 123 npm test` takes a slot now, which it did not before.

The line is printed once, when all slots are busy at the first look. With the slot held for 8 s: "Waiting for a test/build slot (limit 1 at once), up to 300s.", then "Waited 7s …", then the command with its own exit code 3. I did not check again how Claude Code shows it. By Infra's test, a person sees the text during the wait only after ctrl+o.

## Checks run

- Electron typecheck: pass.
- The five heavy-run test files: 434 pass.
- About 55 lines of my own and 11,445 real commands through the old and the new matcher. Script files are read as they are now, so scripts that are gone count as unknown in both.
- Not run: the full suite, the packaged hook, and the new build in a running lane.

## Who should do it

Infra: L1 and L2 before or after the merge, both are a few lines. Operator: tell the lane with the `pgrep` script that it can drop its own wait.
