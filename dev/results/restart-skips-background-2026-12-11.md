# Auto-restart skips lanes with background work; a resumed lane keeps its dev port (2026-12-11)

Branch `operator/a96e00`, from main @ 0dc5337. Built from Research's
`dev/results/background-command-notice-2026-12-11.md` (report #3704). Not merged or pushed. No GUI
launched, no live lane restarted or typed into, port 1429 not used.

## Result

Auto-restart no longer ends a lane that has a background command or async agent running, or that
serves a dev server. Those were the 17 "Background shell command didn't finish before the previous
session ended" notices. A manual Restart is still allowed, and the control says what it stops. A
resumed lane (restart, wake, dispatch resume, relaunch restore) asks for the dev port its session
had before, so the port in its system prompt matches the one in its conversation.

## Commits

1. **645d6ea Never auto-restart a lane with a background command running.**
   - `cli-update.ts`:
     - `RestartCandidate.session` now picks `backgroundTasks`;
     - `restartGate` refuses `backgroundTasks > 0`, as `suspendDecision` already does;
     - `restartable` (the CLI auto rule) goes through the gate, as before.
   - The rules that held before are now `canRestartByHand`. The header chip, the lane menu, the rail project menu and the palette use it, so a manual restart stays possible.
   - `restartCandidateOf` already passes the whole tracked session, so `backgroundTasks` reaches the gate with no change there. A comment now says so.
2. **a1a325e Re-check an automatic restart at the moment of acting, with the lane's ports.**
   - The tick calls `handleRestartLane(id, { auto: true })`. That path first runs `autoRestartStillWanted`, which does four things:
     - it picks the lane again with the automatic rule: between turns, no background work, still behind on the CLI or with an MCP change auto-restart may take;
     - it reads the lane's ports with `sessionPorts` + `servesDevServer`, the suspend tick's reading;
     - it skips the lane if anything serves there or the read fails;
     - it picks the lane once more after the read, since a turn can start meanwhile.
   - The lane is marked in flight during the read, so the tick starts nothing else.
   - A lane found serving, or unreadable, gets `devServer` on its candidate and is passed over for `DEV_SERVER_RECHECK_MS` (5 min). Without this, one serving lane would be picked and skipped on every tick, and the lanes after it in rail order would never be restarted.
3. **e23ac35 Say on the manual Restart what it stops.**
   - `restartStops(backgroundTasks, port)` gives:
     - `stops 1 background command`;
     - `stops the dev server on port 1428`;
     - `stops 2 background commands and the dev server on port 1428`.
   - **Header chip:** `Claude Code 2.1.346 available · Restart (stops the dev server on port 1428)`. The title also names it.
   - **Lane menu and rail project menu:** the item arms first, and the armed text reads `Restart stops … — click again`. This is the same pattern as the held restart.
   - **⌘K palette:** the detail line names what the restart stops.
   - The port comes from `sessionPorts`. It is read only for lanes that have a restart offer, every 15 s, and a port another lane claims is ignored.
4. **5ad206a Give a resumed lane its previous dev port when it is free.**
   - `TerminalManager` remembers each Claude session's dev port when its lane ends, by kill or self-exit. It also gets ports from the previous run's `last-run.json`: lanes now record `devPort`, and `rememberPorts` runs after `lastRun.open()`. A port recorded in this run wins over the file.
   - `buildCommand` passes that port as `prefer` to `allocatePort`. The checks run in this order:
     - the same-cwd shared port still wins;
     - the preferred port must be inside the window and not in `portsByCwd` for another cwd;
     - it must not be claimed by a lease;
     - it must pass a bind check. `waitForFree` asks again every 200 ms for up to 2 s, because the old server can still be exiting.
   - Otherwise the normal scan runs. A preferred port is verified free, so the system-prompt hint is unchanged.

## Trade-off

A lane that keeps a dev server or a background command running stays on its old Claude Code and
MCP set until its work stops or the person restarts it. On 12-11 that was 9 of the 11 restarted
lanes.

The offer still shows for them. I checked this in the source:
- the header chip, the menus and the palette are drawn from `laneUpdate()`, which does not look at either gate;
- whether the control can be clicked comes from `canRestartByHand`, which ignores background work and the serving mark.

So the chip still reads `Claude Code <v> available · Restart …`, now followed by what the click stops. Tests cover the parts: `canRestartByHand` is true for a lane with background work or `devServer`, the labels carry the `stops` text, and the source checks show every manual surface passes it.

## Tests and checks

New tests:

- `cli-update.test.ts`:
  - a lane with background work is passed over and the next lane taken; it is taken again once the count is 0;
  - the by-hand gate ignores background work only;
  - `servingRecently` and the 5-minute pass-over;
  - `restartStops` and `restartConfirmLabel` wording;
  - source checks:
    - the tick marks its restart as automatic;
    - only that path re-checks;
    - `autoRestartStillWanted` picks again, reads ports, marks a serving lane and picks once more after the read;
    - every manual surface carries the stops text.
- `mcp-update.test.ts`:
  - an MCP-changed lane with background work is never taken automatically;
  - the header label, the detail line and the lane menu's armed item.
- `port-alloc.test.ts`:
  - the preferred port is taken when free, even with a lower port free;
  - it is refused when another cwd has it, a lease claims it, it is bound, or it is outside the window;
  - a same-cwd sibling still shares its port;
  - `waitForFree` asks again, then gives up.
- `resume-port.test.ts` (new, real `TerminalManager`, faked pty, leases and allocator):
  - the preferred port is asked for after a kill and respawn, and after a self-exit;
  - a new session and a scratch shell ask for nothing;
  - ports from `rememberPorts` are used, and a newer port from this run is kept.
- `last-run.test.ts`: `devPort` is written for a live lane and handed back by `previousPorts()`.

Checks run:

```
electron: npm run typecheck        -> exit 0
electron: npx vitest run           -> Test Files 73 passed (73), Tests 1208 passed (1208)
electron: npm run build:main       -> Done, exit 0
root:     npx tsc --noEmit -p .    -> exit 0
root:     npx vitest run           -> Test Files 155 passed (155), Tests 2547 passed (2547)
```

`approval-gates.test.ts` passes unchanged.

## Needs the GUI / not verified

1. With a lane serving vite and a newer Claude Code installed:
   - the lane is not restarted automatically;
   - the header reads `… · Restart (stops the dev server on port <p>)`;
   - lanes after it in the rail are still restarted;
   - a click restarts it and ends its server; if the lane starts the server again, it should use the same port as before, as long as nothing took that port in between.
2. A lane running a `run_in_background` test: no automatic restart until the test reports done, then a restart on the next tick.
3. The lane menu and rail menu items arm, and their armed text names the server.
4. Relaunch the app with lanes that had servers. Restored lanes should get their old ports, as `dev-leases.json` will show.
5. Not established: why the first lane on 12-11 got 1428 rather than its own 1420. The 2 s wait assumes the old server was still exiting; if the cause is elsewhere (a stale lease, or `portsByCwd` held by a sibling), the preferred port is refused and the lane shifts as before, without harm.
6. A transcript counter stuck above 0 (a lost `<task-notification>`) keeps that lane from ever being restarted automatically. That fails safe; the manual Restart still works.

## Not in scope (as asked), and follow-ups

- Re-sending the dev-server brief after a restart: not done.
- Exposing the descriptor's `status: "shell"` on `AgentSession` as a second signal: not done. It is a follow-up if `backgroundTasks` proves insufficient (a missed or stuck count).
- Research also suggested a line in the restart's opening text, saying the system-prompt port is the current one. It was not part of this task, and with the previous port preferred it matters only when that port was taken.
- The new `stops` wording says "background command" for a count that also includes background agents, which are rare.
