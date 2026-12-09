# Review: typing hold follow-ups, operator/a96e00 (2026-12-08)

Review lane. `git diff main...operator/a96e00`, base main @ 6dadd6a. Commits 3c9e430, 3614f97,
170cf45, 2df00de, 2f20e9d and b0886ce, plus the result file ebf1cba. Read in a temporary worktree,
since removed.

## Verdict: MERGE

N1 through N5 and the ⌘K defect are fixed. I found no path where Operator now types into a prompt or
a startup dialog. The new risk N1 brings is the one the brief names: a healthy lane held forever.
I found no case of that on this Mac, but the person has no clear way out when it does happen (F1).
F1 is a follow-up, not a blocker.

## Checks

| Check | Result |
|---|---|
| `electron: npm run typecheck` | exit 0 |
| root `npx tsc --noEmit -p tsconfig.json` | exit 0 |
| renderer `npx vitest run` | 149 files, 2458 passed |
| `electron: npx vitest run` | 69 files, 1143 passed |

## (1) N1, b0886ce: can a healthy lane be held forever?

**How the gate decides now.** With no matching descriptor, main returns:

- `no-descriptor`, if a descriptor was seen for this lane before;
- `not-started`, if none was seen and the lane's CLI is expected to write one;
- `ok`, only when `descriptorExpected` is false: a CLI older than 2.1.337, or a `CLAUDE_CONFIG_DIR`
  that is not an absolute path.

There is no age limit. Research found that a startup dialog can stay open for hours with no
descriptor, so holding without a limit is the right call. The cost is that a lane whose descriptor
never matches is held for good.

**Each way a live lane can lack a matching descriptor:**

| Case | Result |
|---|---|
| `--session-id` and `--resume <id>` launches | Match. Research probed both. All 15 live lanes on this Mac carry the id Operator tracks (`~/.operator/sessions.json`). |
| Compaction | Keeps the id. This session's own descriptor (`38eba741`) is unchanged after a context compaction. |
| `continuedIn` | Both ids are tried (the followed one, then the launch id), in the tailer and in the gate. |
| `--fork-session`, `--continue` | Operator never passes them (`launch-args.ts`). |
| `/clear`, or `/resume <other>` typed into a lane | **Unverified.** If the CLI moves to a new session id without writing `continued-in`, the descriptor stops matching. The gate then answers `no-descriptor`, the rule since f160c0 (already on main), and the lane is held forever. See F1. I found no real `/clear` in the transcripts on this Mac to check against. |
| 60 s start-slack rule | Only rejects a process that started more than 60 s **before** this pty. Resumed, woken and restarted-in-place lanes each get a new track with a new `spawnedAtMs`, and their CLI starts after it. Not a risk. |
| pid reuse | `ours()` requires a live pid **and** a matching session id. A reused pid's file is skipped and the folder is scanned. Not a risk. |
| Lane relaunched in place | Same `terminalSpawn` → `register` path, so it gets `claudeVersion` and `sessionsDir`. Not a risk. |
| Plain shell terminal | `gateLane` is null → `ok`. Not a risk. |
| Project sets `CLAUDE_CONFIG_DIR` | Read from `<dir>/sessions` by both the tailer and the gate. A relative or `~` value → null → written through, as before (fails open, documented). An empty string → null, same. |
| `CLAUDE_CONFIG_DIR` set in the user's **shell profile** | Not covered (F3). Lanes start through `$SHELL -ilc`, so the profile applies to the lane's CLI, but `effectiveConfigDir` reads only Operator's own environment plus the project's. Such a lane would never match, would be held forever, and would show as "waiting at a startup screen". No profile on this Mac sets it. Transcript tailing would also be broken for such a lane, so it fails loudly. |
| CLI version unknown or unparseable | Unknown → expected → held, which is right for current CLIs. `"2.1.340 (Claude Code)"` parses, because the version is cut at the first space or `-`. A version string that does not parse is also treated as expected. |

**`startupScreen`:**

- It is recomputed every tick, and `descriptorSeen` forces it false, so it clears on the first tick
  after the descriptor appears. It can stick only while the folder cannot be read, when the last
  value is kept.
- A slow start (a descriptor more than 10 s late on a loaded machine) gets a few seconds of the
  notice and of being counted as a dialog.
- Being counted as a dialog keeps the lane from suspend, auto-close and retire. That is harmless
  for a lane that is starting up.
- The person can always type into the pane themselves: their keys use `terminalWrite`, which isn't
  gated.

## (2) N2, 3c9e430: divert wakes parked messages

- **Waking.** `divert` resolves every `nap` for the lane. A `submit` parked in
  `untilTypeable(id, true)`, on a draft, or on main's refusal then sees `diverted` and is handed to
  the restart with its options.
- **Old pty.** Nothing is written to it after the divert is set. A write already in flight at that
  moment goes to the old process, which is then killed, and is reported undelivered; it isn't moved,
  so it can't be written twice.
- **Order and duplicates.** The moved messages are resubmitted in chain order. Each old entry is
  settled with `written()` and each new one is owed afresh, so nothing is duplicated.
- **New lane state.** The resumed lane is protected twice before its state is known:
  `holdUntilKnown` in the renderer, and `not-started` in main until its descriptor appears.
- **Not woken (Low, F2).** `attachImages`, `clearComposer` and `draft` call `untilTypeable` without
  `divertable`. One of them parked at the head of the lane's chain keeps waiting, and the `submit`s
  queued behind it are not moved. After the kill and the 1.5 s settle they go to the old id, main
  answers `gone`, and they are reported undelivered. Nothing is lost silently, but those messages
  are not moved. It is rare: `draft` is the held-keys replay after a wake, and `attachImages` is
  little used.
- **Restart offer.** Restart is offered only when `holdsTyping(s)` is true and the lane isn't at a
  startup screen. The arming label warns when the lane is mid-turn. Correct.

## (3) N4, 170cf45: the ledger is settled at the write

- Main settles `ledgerKey` only after `d.write`. It does not settle on `held` (returned before) or
  on `gone` (returned before the gate runs).
- The key is the submission's own `entry.key`.
- A double settle is harmless: the renderer's later settle deletes an entry that is already gone.
- Main never settles without writing. `draft`, `attachImages` and `clearComposer` carry no key and
  are not in the ledger.

## (4) N3, 3614f97: `markStranded`

- **When it flags.** Only on a lane being tailed, not after `gone`, and not over the person's own
  draft:
  - on an idle lane, at the 30 s horizon;
  - on a working lane, at the undelivered verdict.
- **How it clears.** Enter, Ctrl+C, a double Esc, Deliver now, a key typed into it, or a later
  transcript record that matches the text. The pane says "an earlier message from Operator may still
  be in this lane's composer".
- **The coordinator's own lane (Low, F4).** Yes, it can be flagged; the code doesn't exclude it.
  Until the person acts in its pane, report announcements stop (`announceSkip`: unsent text) and so
  does everything else Operator sends it. The lane is also kept from suspend and auto-close. Nothing
  outside the pane says so: no needs-you signal, no rail mark. In practice this should be rare: since
  2026-12-01 the announce log shows 360 lines written and **0 unconfirmed**, and dispatch records
  show 4 `undelivered` out of about 240.

## (5) ⌘K, 2f20e9d

- A suspended lane is woken with the combined message as its opening prompt. Its tasks are marked
  running only once `handleLaunchRole` returns the tab. If the wake fails they stay queued, with a
  toast.
- Both ⌘K and Team's send skip tasks in `wakingTasksRef` until the wake settles, so there is no
  double start.
- The deliver path is unchanged.

## Follow-ups (none block the merge)

- **F1 (Medium): a main-only hold has no truthful notice and no way out.** This applies when the gate
  answers `no-descriptor` (seen, then lost, for example after an in-lane `/clear` or `/resume`), or
  `not-started` while `startupScreen` is false.
  - The renderer's session doesn't hold typing, so the pane reads "*N* messages wait: this lane has
    just closed a prompt. They are typed in once it closes." `heldWhy` falls back to that phrase.
  - Restart is not offered, since that needs `holdsTyping(s)`. The only way out is Close.
  - Fix direction:
    - return main's refusal reason along with `held`, and word the notice from it ("Operator can't
      read this lane's state");
    - offer the held Restart for a main-only hold that has lasted more than a few seconds;
    - have the gate follow `busPid`: a live descriptor with the same pid and a new session id is the
      same lane.
  - Research could probe what `/clear` and `/resume` inside a running lane do to the descriptor's
    session id and to `continued-in`.
- **F2 (Low):** wake `attachImages`, `clearComposer` and `draft` on a divert as well, so the
  `submit`s queued behind them move too.
- **F3 (Low):** `CLAUDE_CONFIG_DIR` from the user's shell profile is not seen. Either note that
  Operator supports it only as a project variable, or read the lane's real value.
- **F4 (Low):** a stranded paste on a coordinator could be a needs-you item, or a mark on the rail,
  since nothing reaches that lane until the person acts.
