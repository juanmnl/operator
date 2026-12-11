# Restart rules: fixes for Review #3708 L6 and L1 (2026-12-11)

Branch `operator/a96e00`, from main @ 1d5f2b3. Not merged or pushed. No GUI launched, no live lane
restarted or typed into, port 1429 not used. L2, L3, L4, L5 and L7 were left as they were, as asked.

I stayed on `operator/a96e00` rather than creating a new branch. The project rule is not to start a
branch with `checkout -b` in an existing worktree, and this branch already sat at current main.

## L6. Only a restart in place waits for its previous port, and not inside the chain (20dbfc2)

Before: `waitForFree` (up to 2 s) ran inside `allocPortLocked`, behind the serialized `allocGate`.
A relaunch whose remembered ports were still bound paid 2 s per lane, and every later spawn waited
behind it.

Now:

- **Which spawns wait.** `previousPorts` records `killedAt` when this process killed the lane in
  `kill()`. A lane that exited by itself has no `killedAt`, and neither does a port read from
  `last-run.json`. `waitsForPreviousPort(prev)` is true only for a kill in the last 30 s
  (`RESTART_WAIT_WINDOW_MS`). That is a restart in place, where the lane's own server may still be
  exiting. A relaunch restore, a crash auto-resume, a wake or a dispatch resume comes later than
  that, or has no kill time at all.
- **Everyone else.** `allocatePort` checks the preferred port once with `isFree` and no wait, then
  falls through to the scan. The `preferFree` dep is gone.
- **Where the wait runs.** In `allocPort`, before the lane joins the chain. Other spawns go through
  the chain while it waits.
- **Why the port cannot change hands.** While a lane waits, its port is in `heldPorts`, passed to
  `allocatePort` as the new `held` dep. Every allocation treats held ports as taken: the preferred
  check, the scan, and the empty-scan fallback (`windowPorts` and `isExcluded`). The waiting lane
  drops its hold inside its own chain callback, just before its own `allocatePort`. Nothing else is
  allocating at that point, so the port cannot go to anyone else in between. Its single bind check
  then runs as usual.
- **Releasing the hold.** The chain never rejects (`allocGate` swallows errors), so the callback
  always runs and the hold is always released. A throw inside `waitForFree` is caught as "not free".
- **Two restarts of one session.** If the port is already held by an earlier restart that is
  still waiting, the second one does not wait. It gets the normal single check.

Tests:

- `port-alloc.test.ts`:
  - the preferred port gets exactly one bind check, then the scan runs;
  - a held port is never handed out, by preference or by scan;
  - the empty-scan fallback neither considers held ports nor accepts them;
  - `waitsForPreviousPort` waits only for a recent kill. It does not wait for a port from the last
    run, a self-exit, a kill older than 30 s, or no previous port.
- `resume-port.test.ts`, against the real `TerminalManager`:
  - **Restart in place.** The old server still holds 1420. A second lane spawns while the restart
    waits; it is not blocked and sees 1420 as held. Once the port is freed, the restart gets 1420,
    and by then the hold has been released.
  - **Relaunch restore.** With the remembered port bound, it finishes in under 500 ms and the
    manager never probes.
  - **Self-exit.** Same: no wait.

## L1. A manual Restart clicked during the automatic port read is kept and runs after (fe4b95e)

Before: `autoRestartStillWanted` put the lane in `restartingRef` while it read the ports. A click
in that window reached `handleRestartLane`, found the lane in flight and returned without a word.

Now:

- **The click is kept.** `PendingManualRestarts` in `cli-update.ts` is a pure class. The port read
  calls `begin(id)` when it starts. A click that is not the tick calls `defer(id, held)` first. If a
  read is in flight, the click is stored and the call returns. Otherwise the click goes ahead as
  before.
- **The read settles.** Right after the await, `restartingRef` is cleared and `settle(id)` collects
  the stored click, on every path; the read cannot throw past its `catch`. If a click was stored,
  `autoRestartStillWanted` returns `{ manual: { held } }`, whatever the read found. The tick's call
  to `handleRestartLane` then goes on as the person's restart: the same `canRestartLane` and
  `heldRestartOffered` checks as any click, with no await between those checks and
  `restartingRef.add`. The automatic restart stands down. The serving mark is still recorded, so the
  tick's later choices are unchanged.
- **One click, one restart.** Several clicks during the read become one stored entry, and `held`
  sticks if any of them asked for it. `settle` forgets the lane, so nothing can run a second time.
- **Clicks at other times.** A click while a real restart is running, rather than a port read,
  still returns silently. That restart is already doing what the click asked.
- **Menu arming.** Unchanged. The arming in `lane-actions.ts` happens before `handleRestartLane`
  is called, so an item that arms first still needs its second click.

Tests:

- `cli-update.test.ts`, the helper:
  - a click defers only while a read is in flight;
  - several clicks give one entry, and a second `settle` returns nothing;
  - a read with no click returns nothing;
  - `held` sticks.
- `cli-update.test.ts`, source checks:
  - the in-flight mark is taken and cleared around the read, with the click collected right after;
  - a stored click wins over the read's verdict;
  - only a click defers, not the tick;
  - the stretch from `const tab =` to `restartingRef.current.add` has no `await` and holds the
    normal click checks.
- `held-visible.test.ts`: one source check pinned the old line `const held = !!opts?.held && …`.
  It now pins `let askedHeld = !!opts?.held` and `const held = askedHeld && heldRestartOffered(…)`.
  The rule is unchanged: the held flag is still re-checked at the moment of acting.

## Checks

```
electron: npm run typecheck        -> exit 0
electron: npx vitest run           -> Test Files 73 passed (73), Tests 1216 passed (1216)
electron: npm run build:main       -> exit 0
root:     npx tsc --noEmit -p .    -> exit 0
root:     npx vitest run           -> Test Files 155 passed (155), Tests 2552 passed (2552)
```

`approval-gates.test.ts` is unchanged and passes.

## Not verified

- Nothing was run in the app. To check L1 by hand, click Restart on a lane in the moment an
  automatic restart reads its ports. That window is about 250 ms, so in practice it needs a slowed
  `sessionPorts`.
- The 30 s window assumes a restart reaches its spawn within seconds of the kill. A restart that
  takes longer than 30 s gets the single check and may shift ports, as on a relaunch.
- The wiring in DashboardView is covered by source-text checks, not by running the component.
