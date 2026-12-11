# Review: auto-restart skips background work, resumed lanes keep their port (2026-12-11)

Review lane. `operator/a96e00` @ 27e4bbc against main @ 0dc5337 (merge base 0dc5337). Commits:
645d6ea, a1a325e, e23ac35, 5ad206a, plus the result file 27e4bbc. 14 files, +632/−35.

Read only, in a temporary detached worktree at 27e4bbc, since removed. No GUI launched, no live lane
touched, port 1429 not used.

## Verdict: MERGE

I found no High or Medium defects. The automatic path now refuses lanes with background work or a
dev server, both when it picks a lane and again when it acts. Every manual surface still works. The
preferred-port path cannot hand out a port another cwd or lease holds. The Low items below can be
follow-ups.

## Checks (27e4bbc)

| Check | Result |
|---|---|
| `electron: npm run typecheck` | exit 0 |
| root `npx tsc --noEmit -p tsconfig.json` | exit 0 |
| renderer `npx vitest run` | 155 files, 2547 passed |
| `electron: npx vitest run` | 73 files, 1208 passed |

## Low

**L1. A manual Restart clicked during the automatic port read does nothing**
(`src/renderer/views/DashboardView.tsx:4430` and `:4456`).

- `autoRestartStillWanted` adds the lane to `restartingRef` while it reads the ports.
- A click from the header, a menu or the palette in that window reaches `handleRestartLane`, finds
  the lane in `restartingRef` and returns without a word.
- The window is one `sessionPorts` call: TCP connects with a 250 ms timeout, plus a `ps` snapshot
  cached for 3 s. The person has to click again.

**L2. A server the 15 s poll hasn't seen yet gets no confirm and no warning**
(`DashboardView.tsx:4343`, `lane-actions.ts`).

- The lane menu and rail menu arm only when `restartStopsOf(t)` is non-null.
- The background-command count is live, so a tracked command always arms the item.
- An untracked server (`nohup … &`) is named only after the next 15 s port poll. Until then the
  item has no confirm and the label says nothing, and one click ends that server.
- The automatic path is not affected: it reads the ports at the moment of acting.

**L3. The held Restart doesn't say what it stops** (`DashboardView.tsx:7215`).

- "Restart — resume this conversation" uses `heldRestartOffered`, not `canRestartByHand`. That is
  correct, since a held lane is not between turns.
- But it carries no `stops` text. A lane at a prompt with a background dev server is restarted with
  only "Restart ends the turn in progress — click again". It works; it just doesn't name the server.

**L4. A stuck background-task count never expires** (`electron/src/main/transcript.ts` background
tracking; `cli-update.ts:121`).

- The count clears on a `<task-notification>`, a `TaskStop` or `KillShell` result, a re-read, or a
  new process. There is no time limit.
- If a notification is lost, the lane is never restarted automatically, and its chip keeps reading
  "stops 1 background command" for a command that is gone. It fails safe, and a manual restart
  resets the count.
- Research's suggested cross-check (descriptor `status: "shell"` vs `idle`) would catch it. Not done
  (listed as a follow-up in Code's report).

**L5. Lanes skipped for an untracked server each use up a tick when their 5-minute skip expires**
(`cli-update.ts:142`, `:74`).

- `pickAutoRestart` takes the first eligible lane in rail order.
- Lanes with a tracked background count are skipped at no cost. A lane skipped for an untracked
  server becomes eligible again when its 5-minute skip expires, and is then re-read at the cost of
  one 30 s tick.
- With 10 or more such lanes ahead in rail order, there is an expired one on every tick, and
  out-of-date lanes behind them are never reached. Below that they are only slowed.
- This needs many lanes with servers the transcript doesn't track, so it is unlikely.
- A failed port read is treated the same way (skipped, re-read every 5 min). It never blocks a lane
  for good, unless `sessionPorts` fails every time.

**L6. The 2 s wait for a preferred port holds the allocation chain**
(`electron/src/main/terminals.ts:187`, `:202`; `port-alloc.ts:157`).

- `waitForFree` runs inside `allocPortLocked`, which every spawn queues behind (`allocGate`).
- On a relaunch, each restored lane whose remembered port is still bound (a `nohup` server that
  survived, or another program) costs up to 2 s, and every spawn after it waits too.
- After a normal clean or crash exit the ports are free (Research: SIGTERM and SIGHUP end the server
  first), so this is the uncommon case.
- Fix direction: wait only when this process ended that lane in the last few seconds (a restart in
  place), and do a single `isFree` for ports read from `last-run.json`.

**L7. The remembered-port map is never pruned** (`terminals.ts:158`).

- It gets one entry per lane session ended in this main-process run, plus the previous run's lanes,
  and nothing is ever removed. That is dozens to hundreds of small entries over a long run.
- It can't give a port to a different conversation: it is keyed by the lane's launch session id,
  and every use is re-checked against `portsByCwd`, the leases and a bind.

## Checked and clean

- **(1) The automatic path.**
  - The in-flight flag added for the port read is removed on every path: the read and
    `servesDevServer` are inside a `try`, and the flag is removed before the second `picks()`.
  - Between that removal and the restart's own `restartingRef.add` there is no `await`, so the tick
    can't start another lane in between.
  - The rule is re-read after the read, which catches a turn that started during it.
  - The 5-minute mark is time-based (`servingRecently`) and is removed when a read finds nothing.
  - A server started in the milliseconds between the read and the kill would still be ended. That
    gap can't be closed.
  - A sibling lane's server sharing a cwd's port is attributed `claimed` by `ps` evidence and doesn't
    count (`servesDevServer`), so siblings don't block each other.
- **(2) Manual surfaces.**
  - The header chip, the lane menu, the rail project menu and the palette all use
    `canRestartByHand`, which ignores background work and `devServer`.
  - The held Restart keeps its own rule.
  - Arm-then-click: CardMenu keys the armed state by item id (`confirmKeyOf`), and the first click on
    a `confirm` item only arms it. The lane-actions menu has no `key` prop, but an outside click
    dismisses it (unmounting it) before another lane's menu opens, so the armed state can't carry
    across lanes. It also disarms after 2.5 s.
- **(3) Preferred port.**
  - The same-cwd shared port still wins first.
  - The preferred port must be in the window, not in `portsByCwd` for any cwd, not leased, and free
    on a bind check. The result is `shared: false`, as for a scanned port.
  - The map is keyed by the lane's launch session id, so fresh lanes and scratch shells ask for
    nothing.
  - `rememberPorts` doesn't overwrite a port recorded in this run.
  - **Downgrade:** 0.31.0's `parseLastRun` checks only the top-level fields and keeps lanes as they
    are; `LAST_RUN_VERSION` is unchanged. A file with `devPort` reads fine in 0.31.0, which drops the
    field the next time it writes.
- **(4) Stuck count:** see L4. It fails safe.
- **(5) The 15 s poll.**
  - It runs only for lanes with a restart offer, one after another.
  - Per lane: a TCP connect to each candidate port (250 ms timeout on both loopbacks), plus a `ps`
    snapshot cached for 3 s, and only when a live port isn't already the lane's by sniffing.
  - **No `lsof`** (`port-probe.ts`, `port-attribution.ts`).
  - With 15 lanes it costs about 15 connect pairs every 15 s, with no tight loop.
  - There is no guard against two loads overlapping if one takes longer than 15 s, which isn't
    expected at these timings.

## Follow-ups (Code, optional)

- L1: queue or note a manual click during the automatic read instead of dropping it.
- L2: read the ports when the menu opens, so the confirm doesn't depend on the 15 s poll.
- L3: give the held Restart the `stops` text too.
- L4: use descriptor `status: "shell"` as a cross-check.
- L6: wait only for a restart in place.
