# Review: operator/last-run-late-write @ eba8801

Fix commit 7489166, from main 0c6e39d. Reviewed 2026-12-26. Only `electron/src/main/last-run.test.ts` and
the write-up changed.

**Verdict: MERGE.** The cause is right, the fix removes it, and it hides nothing. Code's claim about the
app holds, with one exact limit that does no harm (section 1). One low finding, L1, is in the app, was
there before this branch, and does not hold it back.

## 1. Writes after teardown in the app

**No write starts after `freeze()` has settled.** `teardown()` clears the 15 s timer and calls `freeze()` in
the same turn, before anything is killed (`index.ts:256-259`), and it runs only once. Every way into the
recorder after that:

| Event | What happens |
|---|---|
| Pty exit or kill during quit, a spawn that finishes during quit (`void lastRun?.sync()`, `index.ts:384`) | `sync()` returns at `last-run.ts:421` |
| `setSuspended` from the renderer | returns at `last-run.ts:414` |
| Renderer reload | makes no new recorder; its calls are the rows here |
| `previousRunTaken`, `previousRun` | change memory, then call `sync()`, which writes nothing |
| `previousRun`, `crashResumeDone` | can start the crash-loop timer again after the freeze; the timer calls `sync()`, which writes nothing |
| Second `freeze()` | returns the same promise |

I called all of these on a frozen recorder, ran the timer past its limit, and compared the file: same
content, same inode, same modification time.

**The limit: a quit while boot is still reading the file.** `open()` does not check `frozen`. If another boot
holds the lock (up to 3 s) or `ps` is slow, `freeze()` waits for `open()`, teardown goes on after 1 s, and the
claim at `last-run.ts:348` is written later. The content is right: a scratch test gave `clean: true` with
the previous run's lanes carried. If the app ends before that write, the previous run's file stays as it was.
Not a defect.

### L1 (low, not from this branch): a lane whose spawn finishes after the freeze is not in the record

`TerminalManager.spawn` puts the lane in its table only after `buildCommand` has finished
(`terminals.ts:404-410`), and nothing refuses a spawn during teardown. Example: the user starts a lane and
quits at once. `freeze()` takes the list without it, the lane then enters the table, and `sync()` ignores it.
The record of that clean quit does not name the lane, so main cannot offer it at the next launch. If
it enters after `killAll` took its list (`terminals.ts:879`), it is not killed there either; its terminal
closes when the app ends. The same applies if the renderer first asks for the previous run during
teardown: `previousRun()` still answers `autoResume: true`.

I confirmed the missing record and the `autoResume` answer on the recorder alone. The rest is from reading
the code. If it is worth fixing, it is for Code: refuse spawns once teardown has started.

## 2. The test change hides nothing

- **Order:** `freeze()` runs in `afterEach`, after every check of the test. Each recorder keeps the path of its
  own test's folder, so nothing reaches the next test.
- **No test passes because of the final write:** I broke the recorder in ten ways in a scratch copy and ran
  the old and the new file against each. The same tests failed every time, with one exception: once the old
  file also failed the N6 test. That is the test with the flake, and it left its folder behind. I did not
  capture its error text.
- **Every recorder is opened:** 42 recorders in the 41 tests, all opened and settled before the hook runs.
- **Code's diagnosis:** exactly one test ends with a write pending, the N6 test.

**How a future test would fail:**

| Mistake | Result |
|---|---|
| A recorder made with `newRecorder` and never opened | that test fails after 10 s with "Hook timed out in 10000ms"; its folder stays; the next test is not affected |
| `new LastRunRecorder` used directly | nothing stops it, and the old fault can return; only the comment says to use `newRecorder` |

The timeout message does not say which recorder or why, but it names the test.

## 3. Recorders stopped one at a time

- **Two recorders, one `.tmp`:** if the second still had a write running while the first froze, the two could
  collide on the `.tmp` file. `writeNow` catches that and logs it, both are awaited, and the folder is
  removed only afterwards. No test is in that state now.
- **A failure in one freeze:** a failed write cannot reject, because `writeNow` catches it. `freeze()` throws only if a
  test's own `lanes()` or `now()` throws. I tried `lanes()`: the test fails with the real message ("lanes broke"), the
  recorders after it are not stopped, and the folder stays with its file. No removal runs, so no write
  meets one, and the next test is not affected.

## Checks

- Electron typecheck: exit 0.
- The branch's file: 67 runs, all with 41 passed, no folder left. 66 of them ran six at a time, at load
  averages of about 42 to 71.
- **Write errors:** 21 runs each of the new and the old file, side by side, with console output shown. Old:
  every run logged one failed write. New: none. In my other 46 runs the console output of passing tests was
  hidden, so they say nothing about write errors.
- Scratch copies of the test file for the probes above, in a worktree that is now removed.

Two of the ten changes were caught by neither file: `freeze()` not taking the list again, and the auto-resume
hand-out not writing. Those gaps were there before this branch.

## Not run

No full suite, root checks or app launch, as asked. I did not repeat Code's 1600 repeats of the N6 test.
