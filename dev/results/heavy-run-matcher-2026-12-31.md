# Capture test race, and runs that got past the heavy-run limit

Branch `operator/heavy-run-matcher`, from main 327b19b. Not pushed. Commits: 93a68a7 (test), 1a3743f (matcher).

## Result

1. **The capture failure is a race in the test, not in the product.** Alone, the test file passed 17 of 20 runs
   before the change and 20 of 20 after it. The assertions are unchanged.
2. **The matcher now recognises the forms that got past the limit.** Of the 10,764 Bash commands that lanes ran
   since 2026-12-30 05:00 UTC, 567 took or would have taken a slot with the old matcher and 945 with the new one.
   None was lost. None of the 378 new ones starts a server or a watcher, by a text search for such commands.
3. **`VITEST_MAX_WORKERS` in the lane environment: do not add it.** It was added and removed on 2026-12-24,
   because it makes serial suites of other projects run in parallel.

Lanes get the new matcher only after a release, because the hook runs from the installed app.

## 1. The capture test

`src/renderer/lane-capture-command.test.ts`, "a lane that is printing".

- The test writes to the terminal without a pause, waits a fixed time, and then looks for the message. The
  nonstop writing leaves timers little time. In 16 timed runs the right message was on screen at 2.2 to 2.9 s
  every time, but the assertion ran at 4.3 to 9.2 s. The message closes itself after 3.5 s. The one failure in
  those 16 runs asserted at 9.2 s.
- `settleFor`, which I added on 2026-12-30, made this worse: it waits in five turns, and each is delayed.
  With the older single wait the assertion ran 12 to 300 ms after the message appeared (8 runs, all passed).
  The failures before my branch probably came from that small margin. I did not reproduce them.
- The overlay-tokens mock and the order of message and capture play no part.
- The product reads `unparsedChars` once (`captureLane` in `src/renderer/lib/lane-capture.ts`). The capture and
  the message in DashboardView both use that value, so they cannot disagree.

The fix: the lane stops printing when the capture has been read, and the test waits for that event.

| 20 runs alone | Passed | Failed |
|---|---|---|
| Before, whole file | 17 | 3, all this assertion |
| After, whole file | 20 | 0 |

An earlier set of 20 with only this test, before the change: 18 passed, 2 failed. One of the two was this
assertion. The other was `window is not defined` from `Toast.tsx:323`: its 180 ms closing timer is not cancelled
when the component goes away. This does no harm in the app. It did not occur in the 20 runs after the change,
but nothing prevents it. Cancelling the timer on unmount is a small job for Code.

## 2. The matcher

`electron/src/main/heavy-run.ts` and `heavy-run-hook-entry.ts`.

| Form | Before | Now |
|---|---|---|
| `node …/node_modules/vitest/vitest.mjs run`, and `tsc`, `jest`, `vite build`, `playwright` started the same way | no slot | slot |
| `bash suite.sh`, `zsh x.sh`, `./x.sh`, `source x.sh`, `bash -c '…'` | no slot | the text is read and judged like the line itself, one level deep |
| A script file written earlier in the same line | no slot | judged by what the line wrote |
| Shell functions, with their arguments | no slot | judged where they are called |
| `nohup`, `/usr/bin/time`, `taskpolicy`, `xargs`, `/usr/bin/grep`, `sed $'…'` on the line | made the whole line unmatched | accepted |
| Vitest or Jest with 1 to 5 named files | no slot | no slot |
| Vitest or Jest with 6 or more named files | no slot | slot |
| `npm run typecheck` and other package.json scripts | slot | slot; a shell script file they start is now read too |

- The safety rule is the same: a line takes a slot only if everything else on it is known to end. A server or a
  watcher, also inside a script file or a function, means no slot.
- Script files over 64 KB are not read.
- `FILES_WITHOUT_SLOT = 5` is the limit for named files. A pattern such as `src/*.test.ts` counts as one name.
- The shell stage now also starts Node for lines with `.sh`, `.bash` or `.zsh`: 6,580 of the 10,764 lines instead
  of 6,062. The slowest decision took 130 ms on the busy machine.

New matches by form:

| Form | Commands |
|---|---|
| Tool started with `node` by path | 203 |
| Vitest or Jest line, other forms | 52 |
| Script file | 52 |
| Shell function | 30 |
| Script written in the same line | 20 |
| Other | 21 |

40 of the 378 name more than five test files. The counts read script files and folders as they are now, so a
script that has since been changed or deleted can be counted wrongly.

### What still takes no slot

565 lines mention a run and stay unmatched. Some of them name only a few files, so this is not a count of full
runs. The main reasons:

| Reason | Lines |
|---|---|
| The project's own `node x.mjs` or `x.ts` on the line, whose end is not known | about 220 |
| A Python file on the line | 67 |
| `npx tsx x.ts` on the line | 55 |
| Shell syntax that is not read, such as `case` and backticks | 49 |
| A script file that is gone, was not read, or has an unknown program in it | about 30 |

I left these alone. Accepting unknown programs would let a server hold a slot for hours.

### What a lane sees while it waits

Nothing until the wait ends: the command looks as if it is still running. Then one line comes on stderr, before
the command's own output:

- `[Operator] Waited 62s for a test/build slot (limit 2 at once).`
- `[Operator] Waited 62s for a test/build slot; the limit is now off.`
- `[Operator] No test/build slot was free after 300s (limit 2 at once); running anyway.`

The wait is at most 300 s. For a foreground command the hook adds that time to the command's timeout, up to
600 s in total. So a command that already asks for 600 s loses the time it waited. More commands will now wait,
because more take a slot.

### Tests

The new tests cover each form above, and for each one a server or watcher that must not match. The commands
follow the shapes of the real ones, with made-up paths (`/app`). I searched the commit for private paths: none.

## 3. `VITEST_MAX_WORKERS` for every lane

Not worth adding. The reasons are recorded in `dev/results/heavy-run-slots-2026-12-24.md`, "Removed: the worker cap":

- Vitest 4 and 5 apply it after the project's own settings and after `--maxWorkers`. On 4.1.11 a suite that is
  set to run one file at a time ran four at a time. Suites that share a database or a port would then fail.
- Vitest 3 does not read it. It reads `VITEST_MAX_FORKS` and `VITEST_MAX_THREADS`.

I checked the order again in the installed 4.1.11 and did not repeat the measurement. My suggestion in the
2026-12-30 report to consider this variable was wrong. A cap belongs in each project's own Vitest configuration,
as this repository now has.

## Checks

| Check | Result |
|---|---|
| `npx tsc --noEmit` (root) | exit 0 |
| `npm run typecheck` (electron) | exit 0 |
| `npx vitest run src/main/heavy-run.test.ts` | 244 passed |
| `src/renderer/lane-capture-command.test.ts` | 20 of 20 runs passed |
| Electron suite once, `npx vitest run --shard=N/2 --maxWorkers=2`, both halves at the same time | 96 files, 1,899 tests, 0 failed (190 s) |
| Bundled hook with a real event | `bash suite.sh` gets the wait line; `bash serve.sh` and a missing file do not |

Not checked: the new matcher in a running lane, and the full renderer suite (only one of its test files changed).
