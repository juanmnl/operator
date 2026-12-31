# Review: operator/heavy-run-matcher-lows @ 2617319

Date: 2026-12-31. Reviewer: Review. Diff from main `d644d21`. It merges into main `03bb2d9` without conflicts.

## Verdict: MERGE

L1 and L2 of #6546 are fixed. L3 is fixed for the case I reported, and its new rule is a little too narrow (N1). No real command changes its answer. Both findings are low.

## Findings

### N1, low, new: a loop that waits for a build takes a slot again
`heavy-run.ts`, `TEST_RUN` and `waitsForOthers`.

The limit also covers builds, but the new rule knows only `vitest`, `jest`, `playwright`, `tsc` and `npm test`, `npm run test…`, `npm run typecheck` with pnpm and yarn. These loops took no slot on main and take one now, each followed by `npx vitest run`:

- `for i in 1 2 3; do pgrep -f 'vite build' || break; sleep 5; done`, and the same with `npm run build`, `next build`, `electron-builder`, `npm run check-types` and `type-check`
- the same with `pgrep -f suite.sh`, the name of a script that runs the tests
- `P=vitest; … pgrep -f "$P"`, and `for p in vitest tsc; … pgrep -f $p`. Infra names this one. The value is known in both lines, so it could be read.

**What can happen:** the script holds a slot and polls until no build runs. A build that waits for that slot has its own text on its command line, so `pgrep` finds it, and each waits for the other. This is H3 of #6535. It ends after 300 s at the latest, when the waiting command stops waiting and runs.

None of the 11,733 real commands has such a loop. The patterns that real loops use are `vitest`, `vites[t]` and names of the lanes' own scripts. **Suggested fix:** build the list from `HEAVY_TOOLS` and `HEAVY_SCRIPT`, and use the value of a variable when it is known. Owner: Infra.

### N2, low, new: `?` now stands for any number of characters
`mayMatch`. It stood for one. `rm suite?.sh; bash suite.sh` took a slot on main and takes none now, although that pattern cannot match `suite.sh`. The comment in the code says that the answer is yes too often. It can only remove a slot. No change needed.

## The points

**1. L1: fixed.**

- **Same answers.** I compared the old and the new comparison on 2.6 million random pairs of pattern and name, with `*`, `?`, brackets, braces, dots and unclosed brackets. The new one never says no where the old one said yes. It says yes where the old one said no only for patterns with `?` (N2). A leading `./` is cut off before the comparison, as before.
- **The slow inputs.** 22 stars: 5 ms. 40 stars with a longer name: 1 ms. The first one took 0.8 s before, and the second did not finish.
- **The bound holds.** I tried 48 inputs of up to 1 MB: long names against long patterns, nested brackets and quotes, 20,000 scripts on a line, 200,000 `env`, 80,000 heredocs, long `pgrep` lists. The slowest took 508 ms.
- **It can only remove a slot.** Past the bound the answer is "no slot", and nothing else changes. The next line starts with its own time: `npm test` gets its slot right after a line that ran out.
- **What the bound does not cover** is a file system that does not answer. Infra says so. Claude Code's 10 s applies there.
- **"More than five wildcards match anything":** I agree with leaving it out. It was meant to limit the time, and the new comparison does not need it.

**2. L2 and L3.**

- `./suite.sh; ./suite.sh`, the same with arguments, and `./quick.sh suite.sh; ./suite.sh` take a slot.
- A script that changes the other one still counts. I tried 13 forms, among them `./swap.sh`, a Python heredoc or a `git checkout` inside the first script, a script that gets the name as an argument, one that starts another script, one that is missing, and one behind `env`, `timeout`, `xargs`, `find -exec`, `source`, brackets, `&` and `if`. None takes a slot.
- A script that waits for its own server takes a slot. Loops on `vitest`, `vites[t]`, `node_modules/.*vites[t]`, `tsc|vitest`, `npm test` and `npm run test:unit` take none. The rest is N1.

**3. Real commands.** 11,733 since 2026-12-30 05:00 UTC, with the script files as they are now: 1,032 match on main and 1,032 on the branch, and the kind of run is the same for each. Infra's 923 come from a slightly smaller set. The slowest took 113 ms.

**The 30 s limit** in `submodule-loss.test.ts` changes only the time that the setup may take.

## Checks run

- Electron typecheck: pass.
- The five heavy-run test files and `submodule-loss.test.ts`: 462 pass (Infra counts 448 and 14).
- Not run: the full electron suite, the built hook, and a running lane.
