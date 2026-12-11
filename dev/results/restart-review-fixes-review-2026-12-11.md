# Review: fixes for review #3708 L6 and L1, operator/a96e00 @ 1309f84 (2026-12-11)

Review lane. 1309f84 against main @ 1d5f2b3 (merge base 1d5f2b3). Commits:

- 20dbfc2 (L6)
- fe4b95e (L1)
- 1309f84 (result file)

9 files, +403/−49. Read only, in a temporary detached worktree, since removed. No GUI launched, no
live lane touched, port 1429 not used.

## Verdict: MERGE

Both fixes do what they say, and I found no High, Medium or Low defects. Three nits below.

## Checks (1309f84)

| Check | Result |
|---|---|
| `electron: npm run typecheck` | exit 0 |
| root `npx tsc --noEmit -p tsconfig.json` | exit 0 |
| renderer `npx vitest run` | 155 files, 2552 passed |
| `electron: npx vitest run` | 73 files, 1216 passed |

## L6: the previous-port wait (20dbfc2)

### No held port can leak

The relevant code is `electron/src/main/terminals.ts:187-205`.

- **`waitForFree` throwing.** It is called with `.catch(() => false)`, and as an `async` function
  any synchronous throw inside it also becomes a rejection. Nothing escapes between
  `heldPorts.add` and joining the chain.
- **Where the hold is released.** `heldPorts.delete(prefer)` is the first statement of this lane's
  own step in the chain (`:202`). That step always runs, because every link is
  `run.then(() => undefined, () => undefined)`: a previous allocation that failed doesn't skip it.
- **An abandoned spawn.** Between the wait and joining the chain there is no `await` and no early
  return, so a spawn can't be abandoned with the hold still set. A failure after the chain step
  leaves only the `portsByCwd` reservation, as before this change.
- **The hold dropped before `allocPortLocked` runs.** It is dropped in the same chain step that then
  allocates. The chain serializes every allocation, the CDP one at `:793` included, so no other
  allocation can run between the release and this lane's decision.
- **Two lanes or sessions remembering the same port.** Only the first one waits; the second sees the
  port in `heldPorts` and doesn't hold (`:187`). The second goes straight into the chain, where the
  held port is refused, and scans for another. There is no double hold and nothing to steal.

### Every allocation path skips held ports

| Path | How |
|---|---|
| Preferred check | `takenPorts` = `portsByCwd` ∪ `held()` |
| `scan` | `takenPorts` |
| Empty-scan retry | Both the candidate list (`windowPorts(taken)`) and the exclusion predicate use the same `taken` |
| Same-cwd shared port | Returns the cwd's own `portsByCwd` entry. A held port can be in it only for the restarting lane's own cwd, where sharing is the intended rule. If the shared port must be displaced, the replacement comes from `scan`, which skips held ports. |

### A lane whose port is held by another lane still gets one

The preferred port is refused, so the lane scans and gets another. It ends with no port only when
the whole window is taken, the same as before.

### Who waits

- `killedAt` is set only when this process killed the lane: `kill` → `notePreviousPort(t, true)`, and
  `onExit` with `managed.killing`.
- A lane that exits by itself, and a port read from `last-run.json` (`rememberPorts`), have no
  `killedAt`. So relaunch restore and crash auto-resume never wait.
- A wake or a dispatch resume waits only if this process ended the lane under 30 s earlier
  (`port-alloc.ts:163`, `:173`). See nit N1.

## L1: a manual Restart during the automatic port read (fe4b95e)

The code is `src/renderer/views/DashboardView.tsx:4436-4470` and `src/renderer/lib/cli-update.ts:85`.

### The stored click

- **Same checks as a direct click.** When the read settles with a stored click, the automatic call
  continues as the person's restart through the same code: tab exists and hasn't ended, not in
  `restartingRef`, the `held` re-check, `canRestartLane`, a session id to resume. After
  `autoRestartStillWanted` resolves, nothing is awaited before `restartingRef.add`.
- **Never for the wrong lane.** A lane that ended fails `tab.ended`. A lane whose id changed isn't
  found under the old id. A lane restarted meanwhile is in `restartingRef`.
- **No second restart.** Every click during the read goes into the store (`defer`), and only the tick
  calls with `auto: true` (`:4763`). The other five callers (palette, rail menu, lane menu, held
  restart, header chip) are manual. Any number of clicks become one restart.
- **Nothing left behind.** The store is cleared by `settle`, which always runs: the port read and
  `servesDevServer` are inside a `try`. Entries exist only for the length of one read, so nothing
  survives a lane closing or the project switching. A click that arrives after the lane closed comes
  out of `settle` and fails the tab check.
- **In-flight flag.** `restartingRef.delete` still runs on every path, before `settle`.
- **The held variant.** `askedHeld` comes from the click's `opts.held`, or from the stored click's
  (merged with OR). It is then re-checked with `heldRestartOffered` at the moment of acting, so a
  plain restart is never treated as held unless the lane still qualifies.
- **The test edit** (`held-visible.test.ts`). It still pins
  `const held = askedHeld && heldRestartOffered(session, submitQueue.mainHold(terminalId), Date.now())`,
  which is the guarded rule: the held flag only counts when re-checked at acting time. It also pins
  `let askedHeld = !!opts?.held`. See nit N3.

## Nits

- **N1.** "Wake and dispatch resume wait for nothing" is true only after 30 s. A lane suspended or
  closed by this process and resumed within 30 s waits up to 2 s for its port. This is by design (its
  server may still be exiting), and it waits outside the chain, so only that lane is delayed.
- **N2.** A new lane in the same cwd that spawns while a restart in place is waiting gets a fresh port
  (the held one is skipped) and records it for the cwd. The restarting lane then takes that shared
  port in its chain step instead of its previous one. There is no conflict, since sharing within a
  cwd is the rule, but the preference is lost in that case.
- **N3.** The held-visible test no longer pins where `askedHeld` can be reassigned. A later change
  that set it from elsewhere would still pass, as long as the `heldRestartOffered` re-check stays.
  That re-check is the safety property, so this is cosmetic.
