# last-run.test.ts: a write that outlived its test

Date: 2026-12-26. Branch `operator/last-run-late-write`, from main `0c6e39d`. Commit `7489166`. Only `electron/src/main/last-run.test.ts` changed.

**The fault is in the test, not in the app.** One test ended while a write of `last-run.json` was still running, and `afterEach` removed the folder under it. `afterEach` now stops every recorder before it removes the folder. The same test failed 92 of 1600 repeats before the change and 0 of 1600 after it.

## Which write

In "the pty list carries each lane's start time, for a renderer that reloads (review N6)":

1. `lane('k-a')` spawns a lane, and `TerminalManager` calls its lanes-changed callback: `() => { void rec?.sync() }`.
2. `sync()` queues `writeNow()`, which writes `last-run.json.tmp` and renames it. Nothing waits for it.
3. The test makes only synchronous checks and ends. Every other test in the file awaits a later `sync()`, `freeze()` or similar, which also waits for the earlier write.
4. `rmSync` empties the folder, the write creates its `.tmp` file, and the final `rmdir` fails with `ENOTEMPTY`. If the removal wins instead, the write logs `ENOENT` and the test passes.

It is an unawaited promise. No timer or debounce is involved.

## Evidence

- **Detector:** I wrapped the asynchronous file functions and listed the operations still pending when a folder above them is removed. The old file has exactly one, in this test: `writeFile last-run.json.tmp`, called from `LastRunRecorder.writeNow` (`last-run.ts:494`). With every write made 25 ms slower it is still the only one.
- **Same error reproduced** without added delays (counts below): `ENOTEMPTY`, at `rmSync` in `afterEach`, line 60.
- **CI run 51956080346** logs the failed rename under "a lane that ends on its own leaves the file", the test that runs straight after this one.
- **A folder left in the temp folder** on 24 December holds a record with the one lane `k-a`, as this test writes it.

The flake with the same error fixed on 2026-10-06 (`last-run-crash-resume-2026-10-06.md`) was another unawaited `sync()`, in two other tests. It was fixed in those two tests only, so this one remained.

## The fix

The tests make their recorders through `newRecorder`, which keeps a list. `afterEach` awaits `freeze()` on each, one after the other, and then removes the folder. `freeze()` is what the app's teardown calls: it settles after every queued write, and no write follows it. No check in any test changed, the removal is not retried, and no error is ignored.

## Counts

Old and new file ran side by side, at a load average of about 50 to 70.

| Check | Before | After |
|---|---|---|
| The N6 test, 1600 repeats: failed with `ENOTEMPTY` | 92 | 0 |
| Same repeats: write errors logged | 1505 | 0 |
| Same repeats: folders left behind | 92 | 0 |
| Whole file, 40 runs: runs that failed | 2 | 0 |
| Whole file, 40 runs: folders left behind | 2 | 0 |
| Writes pending when the folder is removed, per run | 1 | 0 |

- New file, further runs: three shuffled (seeds 1 to 3), two with the detector and one in the full suite, all 41 passed. Another 20 runs of the committed file at a load average of about 60 also passed, with no write error and no folder left. With the 40 above that is 66 whole-file runs, plus the 1600 repeats.
- Electron typecheck: exit 0.
- Full electron suite, one run, with the detector on: 1727 passed in 88 files.

## The app

I found no write after teardown. `teardown()` clears the 15 s timer and calls `freeze()` before it kills any lane. After that, `sync()`, `setSuspended()` and the lane exits write nothing, and the crash-loop timer is cleared. Teardown waits at most 1 s for that last write. If the app ends during a write, the rename has not happened and the previous complete file stays.

## Risky cases

- **Fake timers:** the tests that use them restore real timers in their own `finally`, before `afterEach`. `freeze()` and the writes use no timer.
- **A shared writer:** each test makes its own recorders, and the list is emptied after each test. Two recorders of one test share the file and its `.tmp`, so they are stopped one at a time.
- **A folder made again after removal:** this cannot happen here, because the recorder never creates its folder. The debris comes from the failed removal.
- **A recorder that is never opened** would make `freeze()` wait, and the hook would time out. All recorders in the file are opened.
- **Other test files:** no other test file uses the recorder. In the full suite the detector found no write pending at a removal in any file. It covers `writeFile`, `appendFile`, `rename`, `mkdir` and `copyFile` from `fs/promises`, not streams, open file handles or SQLite, and it saw one run.

Four old `last-run-*` folders are in this Mac's temp folder, from 11 and 24 December. I left them there.
