# Review: replay window for every resume, and the tick watchdog (2026-12-17)

Review lane. Branch `operator/a96e00` @ 97eba88 against main @ 0eb24b1. Commits:

- 75b33f0: L2, a replay window for every resumed lane.
- dab92f6: L1, the tick watchdog.

Code's write-up is `dev/results/replay-window-and-tick-watchdog-2026-12-17.md` on the branch. The review was read only, in a temporary detached worktree that has since been removed. There were no GUI launches, no live lanes were touched and port 1429 was not used.

## Verdict: MERGE

There are no High or Medium findings. 75b33f0 cannot drop a record that the resumed process writes, and it does not change any phase. dab92f6 keeps one tick at a time under 30 s. After 30 s it never lets two ticks read one lane, and a tick that is left behind never sends its sessions. There are two Low findings and one nit. L-a is a known limit of the design, and the user should hear about it before the 0.31.1 relaunch.

## Checks (97eba88)

| Check | Result |
|---|---|
| root `npx tsc --noEmit -p .` | exit 0 |
| `electron: npm run typecheck` | exit 0 |
| `electron: npm run build:main` | done (`out/main/index.cjs`) |
| `electron: npx vitest run` | 75 files, 1241 passed |
| root `npx vitest run` | 156 files, 2604 passed |

The clone time-cap test (`worktree.test.ts:898`) passed this run.

I also ran three probe tests of my own in the scratch worktree. They are kept at `/private/tmp/claude-501/s/900297743761/scratchpad/rw/zz-review-probe.test.ts` and were not committed. Their results are under L-b, the nit, and the clean list for (a).

## Findings

### L-a (Low, 75b33f0, a limit of the design): records the previous run never sent are dropped at the relaunch

`transcript.ts:553-557`. The window's boundary is the time of the spawn. It does not mark what the previous run of Operator actually sent. A directive, reply, delivery or prompt that the old app read late or never read is now treated as old and is never sent. Before this commit it fired at the relaunch, and the seen-list removed only the ids that had already been handled.

**At the 0.31.1 relaunch this is concrete.** In 0.31.0, no lane registered after the broken track (06:12:25Z) was ever polled, so its directives were never sent (tag `transcript.ts`, the loop stops at the throw). I scanned every transcript written today for directive lines in main-thread assistant text since 06:12:25Z and found 6:

- Three come from lanes started on 12-11 (b3715f94, 1e89dbf0, 88900da4). Those lanes sit earlier in the map, so they were polled and their directives were sent.
- Three are `OPERATOR-REPLY [operator]` lines from mantel Code `b8d08e78`, which was woken at 14:22:13Z. They were written at 14:33:45, 15:23:15 and 16:07:59Z, and 0.31.0 never sent them. After the relaunch, 75b33f0 drops them for good. Without 75b33f0 they would be typed into the mantel coordinator 2 to 4 hours late.

Any directive a lane writes between now and the relaunch, while 0.31.0 is still running, falls into the same case if that lane sits after the broken track.

The same loss happens in two other cases:
- A directive written in the last second before a quit or a crash, which is before the next tick reads it.
- A lane that the watchdog leaves `inTick` for good, which never sends anything until the next relaunch.

Restart in place and wake are not affected. Both happen only when the lane is idle, and the directive is read and sent by the same tick that sees the turn end.

**Recommendation:** merge as is. Replies that are hours old are arguably better dropped than typed late. Tell the user about the three mantel replies before the relaunch. As a follow-up, Code can store each session's last sent position (offset or timestamp) in main's own state and use it as the window's boundary in place of the spawn time.

### L-b (Low, dab92f6): a lane that ends inside a tick that is left behind is never sent as ended

`transcript.ts:1518` (`if (!t.ended) t.dirty = true`), `:1558` (`if (t.ended || t.inTick) continue`) and `:1578`.

`tickTrack` sets `t.ended = true` and pushes the lane's final session into that tick's `changed` (`:1603`, `:1689`). If that tick is then left behind, the following happens:
- `changed` is never sent.
- The watchdog marks only live lanes dirty.
- When the old tick finishes, it marks the lane dirty again, but every later tick skips ended lanes.

The window keeps the lane as `active`. The probe confirmed this: `ea` was sent only as `active`, while `sessions()` says `ended`.

Several places read that status, so the lane stays wrong until the window reloads:
- the rail and gallery live counts (`ProjectRail.tsx:308`, `ProjectGallery.tsx:113`)
- `needs-you.ts:210`
- `session-reattach.ts:108`
- the draft-hold notices

This happens only after a hang of 30 s or more.

Fix: let the tick send an ended track that is dirty, once (`if (t.ended) { if (t.dirty) { changed.push(t.toSession(t.lastPhase || t.phase())); t.dirty = false } continue }`). Alternatively, the watchdog can also mark ended tracks dirty.

### Nit (dab92f6): a Mac sleep can trigger a false watchdog line

`transcript.ts:1507`. The age check uses `Date.now()`, which keeps counting while the machine sleeps. A tick that is waiting on a read when the Mac sleeps can be abandoned on wake if the timer runs before the read's callback. It is then logged as `tick running=7200s lane=…`, and the probe reproduced that line. State stays correct: the lanes are marked dirty and sent by the next tick. The cost is a misleading line in `phase.log` the next time someone reads it to diagnose a stall. `performance.now()` (`mach_absolute_time` on macOS) does not count sleep, so measuring with it would avoid the false line. The `now` parameter for tests can stay.

## What was checked and found clean

### (a) 75b33f0: it cannot swallow a live event

- **One spawn path.** `Transcript.register` has one caller, `ipc.ts:191` (`terminalSpawn`). `resumed` is set exactly when `o.resumeSessionId` is set. `launch-args.ts:47` adds `--resume` under the same condition, so the flag holds exactly when the lane is launched with `--resume`.
- **Every resume path sets `resumeSessionId` and is flagged:**
  - wake (`DashboardView.tsx:4688`, `spawnInPlace`)
  - restart in place for a CLI or MCP change (`cli-update.ts:184`)
  - crash resume and resume on launch (`DashboardView.tsx:3968`)
  - the resume card (`:3547`)
- **Reattach is not flagged.** A lane that kept running across a window reload is re-linked from `terminalList` (`DashboardView.tsx` reattach effect) and is never registered again, and its Track keeps the flags it had. Main and the ptys end together, so no lane outlives main.
- **No record the new process writes counts as old.** `spawnedAtMs` is taken when the Track is built (`register`, `:1404`). The pty only starts after that (`terminals.ts:404-441`: `spawn` creates a pending launch, and `launch` runs later from `start` or the fallback timer). So every record the resumed CLI writes, including the opening prompt after `--` on a wake, is stamped after `sinceMs`, and the window only drops records stamped before `sinceMs - 1 s`.
- **A dispatch or reply held across the relaunch is not affected.** Held deliveries live in the window's dispatch log and in main's `LaneHolds`. A `held` record that does not come back after a quit already reads `undelivered` with a note (`dispatch-outcome.ts:145`). None of this depends on transcript lines being sent again. MCP dispatches and reports go through artifacts.db, not the transcript.
- **An open question or prompt is unchanged.** Replay mutes only the events: dispatch, reply, delivery, the prompt event and `usageLimitAt` (`:992`, `:1174`, `:1237`, `:822`). `openTools`, `openQuestions`, `turnEnded` and the descriptor rules are rebuilt the same way. In the probe, a resumed lane whose history ends on an open `AskUserQuestion` reads `asking`, with the question text, under an idle descriptor and under a `waiting` one, the same as the same file without `resumed`. `approval` comes from the descriptor and is unchanged.
- **Clearing `usageLimitAt` is correct.** `idle-suspend.ts:104-108`: ending the process cancels Claude Code's wait for the limit to reset, and `--resume` does not start it again. So a resumed lane is not waiting, and the old guard value was wrong for it.
- **The prompt event.** It is used only for `cancelReleasesBefore` (`index.ts:422`). An old prompt sent again carried the new terminal id, and that new terminal has no releases yet, so muting it changes nothing.
- **`resumeInto` is unchanged.** It takes the first branch, and `resumed` is ignored there. A later adoption or `continued-in` move replaces the window as before.

### (b) dab92f6: tickGen and inTick

- **Under 30 s nothing changes.** `nextTick` returns without starting a tick, as `ticking` did before. With one tick running, `inTick` is never set when the loop reaches a lane, and `gen` never changes.
- **Two ticks never read one lane.** `inTick` is set before `tickTrack` and cleared in `finally`, on success and on a throw. `poll` has no other caller (`grep`).
- **No old state is sent over newer state.** A tick that is left behind checks `gen` at the top of each lane and after the loop, and returns before `emit('sessions')`. The per-lane events it still sends for the lane it hung on (chat, dispatch, reply, delivery, prompt) are queues drained with `splice(0)`. No other tick reads that lane in the meantime, so nothing is sent twice or out of order.
- **No live lane's update is lost.** Lanes that the old tick read before it hung had `dirty` cleared and were never sent. The watchdog marks every live lane dirty, so the next tick sends them. The lane it hung on is marked dirty when the old tick finishes, and the tick after that sends it. Ended lanes are the exception (L-b).
- **The old tick does not change other lanes.** When it resumes, it changes only its own lane. `sawOwn` reads other tracks but changes only `t`, through `follow` and `share`.
- **The new tick reads its own state.** It reads `tickGen` before its first `await`, so it sees the new generation. A tick that settles normally clears `running` in a microtask, before the next interval can fire.
- **A hang in the descriptor read** (`await readDir()` before the loop) is logged as `lane=none`. Each later tick will probably hang on the same folder, so the line repeats every 30 s with no session updates. That is the same as before, and it is now logged.

## Recommendations (not dispatched)

- Code: fix L-b (send an ended track once) before or after 0.31.1. It is small and only shows after a hang.
- Code, follow-up: use a stored per-session "last sent" position as the window's boundary (L-a), and `performance.now()` for the watchdog age (nit).
- Operator or the user: decide whether the three never-sent mantel Code replies (14:33, 15:23, 16:07Z) matter before the relaunch drops them.
