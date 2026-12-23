# Second review: plan-limits usage fetch fix

Date: 2026-12-23. Branch `operator/usage-fetch-timeout` @ `aa1485c`, fixes in `096943c`, against
main @ `f9dd8e4`. Only that commit and the suites were checked. The app was not launched.

## Verdict: MERGE

M1, M2 and the footer part of L1 from Review #4934 are fixed. The new process handling is sound in
every ordinary case. I found three low defects. L1 is a regression from the rewrite with a small
fix, and I recommend doing it before the next release.

## Defects, by severity

### L1. With no file descriptors left, the new code throws in the main process

`electron/src/main/plan-limits.ts:142-168`

When Node cannot create the pipes (EMFILE or ENFILE), `spawn` returns a child with no `stdout` or
`stderr`. Line 161 then throws, before the `error` listener on line 168 is attached. I ran both
versions with the process at its descriptor limit:

| Version | Result |
|---|---|
| `6478f81` (`execFile`) | Settles with the note "failed: spawn /bin/zsh EMFILE" |
| `aa1485c` (`spawn`) | The promise rejects. Two uncaught exceptions follow: the `error` event nobody listens to, and `child.stdout.destroy()` when the limit timer fires |

Main has no `uncaughtException` handler, so I expect Electron to show its error dialog for each; I
did not test that in the app. The rejection also skips `settle`, so nothing records the failure.
Once the reading is due, the 30 s tick then tries again each time.

It is Low because Operator can start no other process in that state either. I did not measure how
close a long-running Operator gets to its limit.

Fix: use `child.stdout?.` and `child.stderr?.` in both places. In a scratch copy that gave the old
behaviour back: a note, no rejection, no uncaught exception. The missing shell (ENOENT) and the
non-executable shell (EACCES) already settle correctly.

### L2. At the limit, a background program started by the user's startup file is ended too

`electron/src/main/plan-limits.ts:127`

A startup file that runs `something &` leaves it in the shell's group. If `claude` then reaches the
limit, that program gets SIGKILL. In my run it was gone; with `6478f81` it survived. This happens
only on a timeout. Programs that start their own session are not in the group. It follows from
ending the group, which M2 needs, and I would accept it. It should be listed under Limits.

### L3. Quitting Operator during a fetch leaves the shell or `claude` running

Quit does not end the fetch, and the timer that would end it goes with Operator. Two seconds after the
parent exited, both a hung shell and a slow `claude` were still running. The same was true with
`6478f81`, so this commit did not cause it. A normal `claude` ends by itself; a shell that never
finishes its startup file stays. One thing is new: a signal sent to Operator's own process group,
such as Ctrl-C in a development terminal, no longer reaches the fetch. Fix, later: end the group in
`teardown()`.

## The points you listed

- **A signal reaching a process this code did not start: not possible by process id reuse.** The
  signal is sent only while `exitCode` and `signalCode` are null, which means Node has not yet
  collected the shell's exit. Until then the system cannot reuse its id or group id. Nothing is
  sent after `close`, and a child that never started has no pid and is skipped.
- **Output handling: correct.** A startup file printing without end is ended by the cap in 0.1 s.
  Endless output on stderr is read and discarded, and ends at the limit. The cap counts characters,
  not bytes, which makes no practical difference.
- **A background program holding stdout:** the fetch waits for the limit and then returns the
  figures it already had. `execFile` waited the same way.
- **Timers and listeners after settling: none left.** Every ordinary case showed no active timer or
  child afterwards, only the test program's own streams.
- **Double settle: harmless.** After the limit or the cap, `close` calls `finish` again. It parses
  the text once more and the second `resolve` does nothing.
- **Real shells:** a hung `.zshrc` and a hung `.bash_profile` settled at the 2.0 s limit with nothing
  left. The real `claude`, with an isolated config and a 1.2 s limit, settled at 1.2 s and was gone.

**The two real-shell tests.** They passed in 5 runs alone and 3 full suite runs, taking 1.1 to 1.4 s
each when run alone. None of their processes remained. They double the limit on a slow machine, up
to the 30 s test limit, so they could time out only if zsh needs more than about 15 s to start. If the
test runner is killed midway, a shell can remain for up to 60 s and then ends by itself. One-minute
load during my runs was 8 to 21, lower than the 35 Code measured.

## The fixes for #4934

- **M1, Tuning page: fixed.** It uses the footer's rule and shows the age and the note. The new test
  renders the real page at 12 minutes and at 9 hours, the cases I used.
- **M2, the limit: fixed**, as measured above.
- **L1, footer tooltip: fixed**, with and without a percentage. The rail's text is unchanged, which
  is acceptable because it opens the Tuning page.
- **L2, change of account:** left, and listed under Limits. With M1 fixed, the old figures disappear
  after an hour everywhere.

The rewritten `plan-limits-refresh.test.ts` keeps every earlier case. The 120 s test is stricter: it
now checks that nothing settles at 119,999 ms.

## Suites

The branch starts from the current main, so the merged tree is the same. Run in sequence.

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `build:main` | exit 0 |
| Root vitest | 164 files, 2781 passed |
| Electron vitest, three runs | 79 files, 1319 passed, each |

No worktree test timed out.

## Recommendation

Merge. Code should then make the `?.` change for L1 with a test whose child has no streams, and add
L2 to Limits. L3 can wait.
