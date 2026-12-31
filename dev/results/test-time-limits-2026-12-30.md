# Tests that fail only when the Mac is busy (2026-12-30)

Infra. Branch `operator/a9f7c0`, from main @ `2c3a1c8`, with main @ `db6df7e` merged in. Not pushed. No assertion changed and no app code changed.

## Result

- Full renderer run on the branch: **203 files, 3350 tests, 0 failed**, started at load 137.
- Electron suite: **94 files, 1819 tests, 0 failed**, 173 s at load 55 to 61.
- Both typechecks: exit 0.
- Two runs at once no longer push the load up, and stopped failing on time (table below).
- **A run on its own is slower on a busy machine** (full run 326 s, was 238 s). It has 4 workers where it had 9, so it gets a smaller share. The two runs had different load, so the size of the difference is not exact.
- **The heavy-run limit is being bypassed**, mostly by lanes of other projects. That is not fixed here; see "Recommended".

## Measurements

Load is the 1-minute average. The Mac has 10 cores (4 fast, 6 slow). Other lanes were working the whole time and could not be stopped, so wall times are rough; CPU time is the steadier number.

| Renderer suite | Before | After |
|---|---|---|
| Full run, wall | 238 s | 326 s |
| Full run, CPU | 334 s | 321 s |
| Full run, load start → end | 59 → 126 | 137 → 54 |
| Full run, failed | 2 of 3339 | 0 of 3350 |
| Quarter alone, wall / CPU | 66 s / 86 s | 145 s / 84 s |
| Quarter alone, load | 38 → 87 | 59 → 68 |
| Two quarters at once, wall | 101 s | 83 s |
| Two quarters at once, CPU each | 88 s | 77 s |
| Two quarters at once, load | 91 → 273 | 125 → 60 |
| Two quarters at once, failed | 14 and 10 of 897 | 0 and 1 of 897 |

The one failure left in the last row was the wall-clock test in `lane-links.test.ts` (cause 5). It was fixed after that measurement.

**Not measured as asked:** "two at once" used `--shard=1/4`, the same 51 files each time. Two full runs at once, before and after, would have needed six full runs, and the brief allows two. The electron suite was run once, after the change only.

## 1. Why they fail

A test with half a second of real work takes over 5 s when it gets a tenth of a core. There were five separate causes, and a higher limit fixes only the first.

1. **The 5 s limit on tests that mount the app or a panel.** One timeout then breaks the tests after it in the same file: in `preview-remembered` one timeout caused six or seven more failures that look like wrong results.
2. **Fixed waits in one piece.** `settle` waited 60 ms inside a single `act`, which renders only when it ends. The panel needs several steps (timer, answer, render, effect, next timer). Both failures in the "before" full run were this, at 1.4 s and 1.9 s, far under any limit.
3. **jsdom's own cost.** `lane-links*` tests spent most of their time in jsdom's JavaScript `URL`. Whole-app tests spent up to 9 s of one file in `getComputedStyle`, which jsdom matches against every terminal's stylesheet.
4. **`terminal-scroll.browser`: the closing hook.** It had Vitest's default of 10 s to close Chromium. Reproduced with a browser that takes 15 s to exit: the suite is reported as failed while all 40 cases pass, the same report Operator had. That the browser was slow to exit in Operator's two runs is inferred; their log does not hold the error line.
5. **A test timed on the clock** (`../` chain in `lane-links`), which counts time spent waiting for a core.

`lane-capture-command` already had 30 s on every test, so its earlier failure was not the 5 s limit. Cause 2 is likely; I did not see it fail.

## 2. What changed

- `vitest.config.ts`: two groups by folder. `mounted` (`src/renderer/*.test.ts` and `components/**`, 47 files) has 30 s for tests and hooks. `logic` (everything else, 156 files) keeps 5 s. Five pure-logic files under `components/` get the 30 s too.
- `vitest.config.ts` and `electron/vitest.config.ts`: at most half the cores less one, so **4 workers** here. Two runs are then 8 workers and 2 main processes on 10 cores. CI keeps Vitest's default. `--maxWorkers` overrides it.
- `minWorkers: 1` in the root. Vitest 3 started nine processes even for a run of one file.
- `src/test-settle.ts`: the same wait in five turns. Used by the Preview harness, four Preview tests and the six whole-app tests.
- `lane-links*` tests run in Node. `lane-links.test.ts` went from 32 s to 7 s in the full run, the "thousands of links" test from 3.4 s to 1.0 s.
- Four whole-app tests replace `lib/overlay-tokens`, which feeds only an attached Electron app's page. The Preview panel tests still use the real one.
- `terminal-scroll.browser`: the closing hook has 120 s, as the starting one had.

## 3. The heavy-run limit

It works where it matches, but it misses a lot. At 23:09, with load near 100, **no slot was held** while two Vitest runs and four typechecks were going, all from other projects' lanes.

| Of 7,395 Bash commands (265 transcripts, part of the day) | Count |
|---|---|
| Would take a slot (in auto mode) | 612 |
| Missed: a script file that holds a test, typecheck or build | 53 |
| Missed: a line with `tsc` and a program the matcher does not know | 49 |
| Missed: other lines with a test or build | 76 |
| Exempt by design: Vitest on named files | 844 |
| Unclear (the words may be in a heredoc) | 222 |

- The usual shape is a lane writing `suite.sh` and running `bash suite.sh`; the matcher does not read the file. `node …/vitest.mjs run` is missed too.
- Before this change each Vitest 3 run on named files started nine processes.
- A command also runs anyway after waiting 300 s.
- The counts come from matching text, so they are approximate. The scan stopped at its time limit and did not cover every transcript.

## 4. CI

- The **`electron` job is not exposed to the 5 s failure**: its limit is 30 s and it is alone on its runner. It took 60 to 83 s in the last four runs.
- The **`test` job was exposed**, because it runs the renderer suite with the 5 s limit. So was the `test` job of `electron.yml`, which gates a release.
- The last 12 `build.yml` runs passed, but local main is about 150 commits ahead of what CI has run. The newest whole-app tests, the Preview tests and the Chromium test have never run there. The first push is the real check.

## Recommended (Operator decides)

1. **Code:** let the matcher read a script file passed to `bash`, `sh` or `zsh`, and treat `node …/vitest.mjs run` as Vitest (`electron/src/main/heavy-run.ts`). This is the main fix for the load.
2. **Code:** set `VITEST_MAX_FORKS` and `VITEST_MAX_WORKERS` in each lane's environment. Vitest 3 and 4 read them, so the cap would reach every project. Checked in the installed source, not tried. It would also override a project's own setting.
3. **Later:** creating jsdom for each file is the largest single cost (372 s of about 910 s of worker time), and many of the 156 `logic` files may not need it. Each file has to be checked, because code that finds no `window` can take another path and still pass.
