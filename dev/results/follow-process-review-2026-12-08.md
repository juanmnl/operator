# Review: follow the lane's process across session-id changes, operator/a96e00 (2026-12-08)

Review lane. `git diff main...operator/a96e00`, main @ c816465. Commits c7394dd, f3ba53b, 85df9e2,
6b02fe5, 5ab44d1 and e2f6c96, plus the result file 801b686. Read in a temporary worktree, since
removed.

## Verdict: MERGE AFTER FIXES (D1, D2)

The design is sound and the common paths are right: `/clear`, `/resume` back to an earlier
conversation, `/branch`, plan "clear context", and every resume path. The two fixes are small guards
on edges this branch opens.

- **D1:** a lane that adopts a conversation another live lane is in would emit that lane's
  dispatches and replies as its own.
- **D2:** the new `kind` check would hold every lane, and show each as "waiting at a startup screen",
  if a Claude Code update added a `kind` value.

## Checks

| Check | Result |
|---|---|
| `electron: npm run typecheck` | exit 0 |
| root `npx tsc --noEmit -p tsconfig.json` | exit 0 |
| renderer `npx vitest run` | 152 files, 2485 passed |
| `electron: npx vitest run` | 70 files, 1163 passed |

## Fix before merge

### D1 (Medium): two lanes in one conversation both emit its directives, and both resume into it

`follow` adopts whatever session id the lane's own process carries, with no check that another live
track already follows that id. Lanes in the main checkout (the coordinator, Research, Review) share a
cwd, so `/resume` in one of them lists the others' conversations.

**Scenario.** In the Review lane the person runs `/resume` and picks the coordinator's live
conversation X.

1. Review's track adopts X. Records the coordinator writes to X after the switch are not replays,
   so Review's track emits the coordinator's `OPERATOR-DISPATCH` and `OPERATOR-REPLY` lines too.
2. `directiveId` hashes the track's launch id (`directives.ts:111`). The two tracks therefore give
   the same line different ids, and the renderer's seen-list doesn't drop the copy. **Each dispatch
   is routed twice**, the second time with Review's terminal as the sender.
3. Review's `resumeId` becomes X. Its saved row and `last-run` then carry `resumeInto: X`, so a later
   restart or wake runs `--resume X`: two CLIs on one conversation again.
4. While the coordinator keeps writing X, the old file never stops growing, so Review's
   "drain the old file before switching" rule can stall its adoption.

Whether Claude Code lets two processes hold one conversation is untested (Research: "not tested").
If it refuses, this is moot.

**Fix:** don't adopt an id that another live track follows, either as its launch id or its
`continuedIn`. Leave the lane on its current file, log it, and keep `resumeInto` unset. Alternatively,
probe first and adopt only if Claude Code refuses the second process.

### D2 (Low–Medium, a hazard from future CLI versions): an unknown `kind` holds every lane

`laneDescriptor` accepts a descriptor only when `kind` is absent or `interactive`, in rule 1 (the
pty's own pid) and in the match by id. All 12 live descriptors here read `interactive`. If a CLI
update writes another value, nothing matches any lane:

- the gate answers `not-started` and holds every write;
- after 10 s every new lane reads "waiting at a startup screen";
- the held Restart is withheld at a startup screen.

Before this branch, `kind` wasn't read at all.

**Fix:** rule 1 doesn't need the check, since the pty's own pid can't be a background session. For
the match by id, reject only `kind === 'bg'` instead of allowing only `interactive`.

## The rest, by question

### (1) Identity, c7394dd

- **Login shell that doesn't exec.** Rule 1 finds no `<pty pid>.json`, matches by id and pins that
  process. If that CLI exits, the `-c` shell exits with it, so the pin goes stale only when the lane
  ends.
- **CLI exits inside a live pty, and is restarted by hand.** Not possible with `$SHELL -ilc`: the pty
  ends with the command. A `!` command runs as a child of the CLI and writes no descriptor.
- **`/fork`, `/background`.** These run as other pids, or as `kind: bg`. They are never adopted.
- **The 2 s slack.** `spawnedAtMs` is set at `register`, before `terminalStart` starts the process,
  so the CLI's `startedAt` is always later. Safe.
- **The pin.** It is never cleared, and a pinned path doesn't fall back to rule 1.
  - A wrong pin needs a second live interactive CLI on the lane's session id that started within
    60 s before the spawn, at a moment when the lane's own descriptor doesn't exist yet: the first
    second of a start, or the whole time a startup dialog is open.
  - A fast restart doesn't cause one: `terminalKill` reaps the tree before `spawnInPlace`.
  - So it needs the D1 situation, or `claude --resume <id>` run by hand elsewhere. **Low** (D4).
- **Can a healthy lane now fail to match?** Only through D2. Otherwise rule 1 is strictly more
  permissive than before.

### (2) Adoption and replay, f3ba53b

| Case | Result |
|---|---|
| `/clear` | The new file is written after the switch, so all of it is new. Correct. |
| A prompt typed in the second after the switch | Its timestamp is later than `onIdSinceMs`, the last tick on the old id, so it isn't a replay. Not swallowed. |
| `/resume` X (an old conversation) | X's records are older than `onIdSinceMs − 1 s`, so they're replays: no dispatch, reply, delivery, prompt or usage-limit event. Correct. |
| `/resume` back to the launch id | Its records were emitted while it was being read and are older than the switch, so they're replays. Not emitted again. |
| `/branch` | Copies carry `forkedFrom`, so they're replays. Correct. |
| Records without timestamps | Judged by offset below the file's size at the switch. In `/clear`'s new file the size is about 0, so they count as new, which is right. |
| Clock skew | Same machine and clock, 1 s slack. Not a risk. |
| Derived state after the switch | `resetForReread`, then a full re-read: phase, narration and tasks describe the new conversation. Outbound queues already parsed are kept, as before. |
| Drain-before-switch | It stalls only while another writer keeps appending to the old file (D1). After `/clear` the old file gets a single `cost-state` record. |
| `continued-in` move | Now uses the replay rule with the record's timestamp. The only change: copied directives that the seen-list used to drop are no longer emitted. |
| Woken lane | Resumed on its key: no replay rule, behaviour unchanged. Resumed via `resumeInto`: records before the spawn are replays, and the wake message (passed as a CLI argument) is recorded after the spawn, so it isn't swallowed. No missed deliveries found. |
| Ready-for-review toast, chime, needs-you, lane alerts | These follow phase changes in sessions. A switch re-derives phase from the new file once, which can produce one phase transition, for example a `/resume` into a conversation whose last turn ended. That is one chime or toast at most. Not a replayed event. |

### (3) Resume target, 85df9e2

- **Paths that pass `resumeInto`:** suspend (taken from the live session's `resumeId`), wake (checks
  `hasConversation(resumeInto ?? key)`), restart, restart-on-CLI-update and the held Restart (from the
  live session, or from the saved row when there's no live session), saved-row resume, re-dispatch
  to a suspended lane (`suspendedToResume` → `resume.resumeInto`), and crash resume (from
  `last-run`).
- **Deliberately left out:** retire → fresh launch.
- **Lane returns to its launch id:** `continuedIn` becomes null, so `resumeTarget()` is undefined.
  The saved row takes `hook.resumeId` (undefined), so it clears.
- **Stale target:** wake and saved-row resume check `hasConversation`. Restart doesn't, as before.
  If the conversation was deleted, the resume fails and there is no fallback to the key. Acceptable.
- **A conversation from another project picked in `/resume`:** if Claude Code switches in place to a
  conversation stored under another project folder, `hasConversation(..., projectId)` and
  `--resume <id>` in the lane's cwd would both fail, and the lane couldn't be woken or restarted. I
  think Claude Code prints a command instead of switching in place for those, but that's unverified.
  Low.
- **A conversation another live lane is in:** D1.

### (4) 6b02fe5

- **Not at a startup screen.** `heldRestartOffered` returns false when `startupScreen` is set.
- **Not for a settling lane.** A settling hold clears within about 1.5 s, because the next write goes
  through, and so never reaches the 10 s mark.
- **Small window.** A write refused as `not-started` in the first second of a launch (from a path
  that doesn't wait for `laneReady`) reaches 10 s at about spawn + 11 s. That's around when
  `startupScreen` is set (spawn + 10 s plus a tick), so for up to about a second the menu can offer
  Restart at a startup screen. Low (D5).
- **Wording.** It matches each reason: "can't read this lane's state", "has not reported its state
  yet", "a state Operator does not know", "shows a prompt", and, for settling, the old "has just
  closed a prompt", which is accurate there.

### (5) 5ab44d1, e2f6c96

- **F2.** Every parked write now wakes on a divert. A submission is handed over; `attachImages`,
  `clearComposer` and `draft` return without writing, so the submissions behind them move.
  - **Nit:** `draft` is also the replay of the person's own keys held at a suspended pane. A divert
    there drops what they typed with no notice. Rare.
- **F4.** Correct: `stranded` is a needs-you kind (rail word, ⌘J, notification), and the clear on a
  keystroke is heard through `onStrandedChange`.

## Follow-ups (not blocking)

- **D3 (Low):** `/branch` renames the session, so the lane's bus name (`<slug>--<role>`) is lost and
  sends to it by name miss. Code lists this as open.
- **D4 (Low):** clear the pin when the pinned pid is dead and re-run rule 1, so a wrong or stale pin
  can't hold the lane forever.
- **D5 (Low):** in `heldRestartOffered`, also require `nowMs − spawn ≥ STARTUP_SCREEN_MS + a tick`
  before offering Restart for a `not-started` hold.
- **Nit:** the chat store keyed by the launch id is overwritten after a switch. Code notes this, and
  it was already true of the `continued-in` path.
