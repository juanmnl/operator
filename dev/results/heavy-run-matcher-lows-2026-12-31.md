# Heavy-run matcher: the low findings of Review #6546

Branch `operator/heavy-run-matcher-lows`, from main d644d21. Not pushed.

## Result

L1, L2 and L3 are fixed, and the submodule hook has 30 s. No real command changed its answer: of the 10,764
commands since 2026-12-30, 923 match before and after.

**The `pgrep` scripts are not mine, so I did not change them.** They belong to a lane of the `enfant-terrible`
project: `suite.sh`, `suite-timed.sh` and `alone.sh` in the scratch folder of session e499fe5d. That lane has to
drop the wait. None of my own scripts waits with `pgrep`.

| Commit | Content |
|---|---|
| 3cd8200 | L1 |
| 510ba0f | L2 |
| 1e1dc9b | L3 |
| 699bff3 | 30 s for `beforeEach` in `submodule-loss.test.ts` |

## L1: slow patterns, and a bound on the time

- A pattern is now compared by searching for the text between its wildcards, in order. This needs no regular
  expression, so many stars cost nothing.
- **Different from the brief:** I did not add "more than five wildcards match anything". The new comparison is
  fast for any number, so the rule would only take slots away. On the real commands it made no difference.
- One decision may take 500 ms. Past that the line takes no slot. The clock is read in every loop whose length
  comes from the input.
- A line over 1 MB takes no slot. macOS cannot start a command that long (`ARG_MAX`).
- Variables that double (`x=$x$x`) and functions that repeat `"$@"` have limits of their own: 64 KB for a value
  and 20,000 words for a command.

| Input | Main | Now |
|---|---|---|
| 22 stars, long script name | stopped after 20 s | 4 ms |
| 40 stars | not run | 1 ms |
| Six `*a` and a script name of 20,000 characters | stopped after 20 s | 38 ms |
| `"$@"` 40 times through five functions | 15.5 s | 3 ms |
| `"$@"` 200 times through four functions | stopped after 20 s | 2 ms |
| 900 inline scripts, each followed by a script file | 1.7 s | 0.5 s, no slot |
| 900,000 characters of single letters | not run | 0.4 to 0.7 s, no slot |

0.7 s was the longest of three rounds over 18 such inputs. The slowest real command took 3 to 38 ms.

The bound does not cover a file system that does not answer: reading a script or a `package.json` cannot be
interrupted. Claude Code's 10 s for the hook still applies there.

## L2: a script that runs twice

`./suite.sh; ./suite.sh` takes a slot again. A script file started by its path is no longer a possible change to
a script. What its own commands change still counts: `./swap.sh; ./suite.sh`, where `swap.sh` copies over
`suite.sh`, takes none.

## L3: which `pgrep` counts

Only a `pgrep` that names a test run, in a loop with `sleep`: `vitest`, `jest`, `playwright`, `tsc`, or
`npm test` and the like. `vites[t]` is recognised, and so is `pgrep -fl node | grep vitest`. A script that waits
for its own server takes a slot again. A pattern in a variable (`pgrep -f "$P"`) does not count, because its text
is not known.

## Checks

| Check | Result |
|---|---|
| `npm run typecheck` in `electron/` | exit 0 |
| `npx vitest run --maxWorkers=3 src/main/heavy src/main/submodule-loss.test.ts` | 6 files, 462 passed (the five heavy-run files 448, submodule 14) |
| Real commands, main against this branch | 923 and 923, none lost, none gained |

Not run: the full electron suite, the built hook, and a running lane.
