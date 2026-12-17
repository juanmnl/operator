# Replay window for every resume, and a watchdog on the tick guard (2026-12-17)

Code lane, branch `operator/a96e00`, from main @ 0eb24b1. Fixes Lows L2 and L1 of
`dev/results/phase-and-announce-review-2026-12-17.md` (Review #4208). L3, L4 and L5 are left alone.

| Commit | Fix |
|---|---|
| 75b33f0 | L2: every resumed lane gets a replay window |
| dab92f6 | L1: a tick running over 30 s is logged and the next one starts |

## L2: a resume on the launch id re-emitted old events

**Cause.** `Track`'s constructor set a replay window only when `resumeInto` differs from the launch
id. A lane resumed on its own launch id (a wake, a restart, the relaunch after an update) read its
file from the start with no window. Every old directive, reply, delivery result and the last prompt
were emitted again, and the usage-limit time was set again. The only guard was the renderer's
seen-list (the last 500 ids, `DashboardView.tsx:2083`, `:2704`). The 0.31.1 relaunch resumes every
lane this way.

**Fix.**
- `NewTrack` has a new `resumed` flag. The spawn IPC (`ipc.ts`, `terminalSpawn`) sets it whenever
  the launch has `resumeSessionId`, which covers every resume, `resumeInto` or not.
- A resumed track gets the window `resumeInto` already had: `{ sinceMs: spawnedAtMs, belowOffset: MAX }`.
  Records from before the spawn, less the 1 s clock slack, rebuild state and emit nothing.

**Tests** (`transcript-follow-process.test.ts`):
- A lane resumed on its launch id, with a history of a prompt, a dispatch and a reply, a `SendMessage`
  call and its result, a usage limit and a turn end, emits no dispatch, reply, delivery or prompt,
  and has no `usageLimitAt`. The old turn is still in its messages. What the process writes after the
  spawn fires as usual. This test fails with the new branch disabled (checked).
- The same file registered without `resumed` still fires its directive, so the window applies only to
  a resume.

## L1: no watchdog on the overlapping-tick guard

**Cause.** `start` skipped a tick while the last one ran. A tick that never settled would have
skipped every later one with nothing logged.

**Fix** (`transcript.ts`, `Transcript.nextTick`, which the timer now calls):
- A tick still running after `TICK_STUCK_MS` (30 s) is logged to `~/.operator/logs/phase.log` (and
  the console) as `tick running=30s lane=<terminalId>: the next tick starts and skips that lane`.
  The line says `lane=none` if the tick hung before reaching a lane, while it read the descriptors.
- The next tick starts. Each track carries `inTick` while a tick is on it, and a tick skips a track
  that another tick holds, so the hung lane is never read twice at once.
- `tickGen` moves on when a tick is left behind. That tick stops at its next lane. When it
  finishes, it sends nothing and marks its lanes dirty, because later ticks have sent since and its
  sessions may be older than theirs. Every live lane is marked dirty when the tick is left behind,
  so what it read before it hung goes out with the next tick.
- Under 30 s nothing changes: one tick at a time, as before.

**Test** (`transcript-stuck-tick.test.ts`): the woken lane's `poll` never settles until released.
- At 10 s there is no second tick and nothing is logged.
- At 30 s there is one log line naming `t2`. The next tick sends the coordinator's `waiting` from the
  real 06:12 fixture, and `t2` is not polled a second time.
- When the hung poll settles, the old tick sends nothing, and the next tick sends `t2`.

## Checks

| Check | Result |
|---|---|
| root `npx tsc --noEmit -p .` | exit 0 |
| `electron: npm run typecheck` | exit 0 |
| `electron: npm run build:main` | done (`out/main/index.cjs`) |
| root `npx vitest run` | 156 files, 2604 passed |
| `electron: npx vitest run` | 75 files, 1241 passed (1238 before, plus 3 new; the clone time-cap test passed this run) |

## Not verified

- No GUI run, and no real resume or relaunch.
- The `ipc.ts` line that sets `resumed` has no test: there is no harness for `terminalSpawn`. It is
  covered by typecheck only.
- The watchdog was tested with an injected poll that never settles, not with a real stalled file
  system.
- The `lane=none` case (a tick that hangs while it reads the descriptors) has no test.
- A lane whose read never settles stays skipped for good. It is logged once, with its name, and is
  not logged again.
