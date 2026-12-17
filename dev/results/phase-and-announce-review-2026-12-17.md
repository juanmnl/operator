# Review: phase, session id and announce fixes, operator/a96e00 @ 50f8a86 (2026-12-17)

Review lane. 50f8a86 against main @ 67fbb24 (merge base 67fbb24). Commits 98773ba, 8aabb61, 87d9e9c
and 4131c26, plus the result file 50f8a86. Read only, in temporary detached worktrees at 50f8a86 and
98773ba, since removed. No GUI launched, no live lane touched, port 1429 not used.

## Verdict: MERGE

**The root cause is confirmed.** None of the four commits makes anything worse, and I found no High or
Medium defect. **98773ba alone is a safe minimal hotfix**: it builds and passes on its own and fixes
the outage. The other three are low risk and worth shipping with it. The Low items below are
follow-ups.

## Root cause: confirmed

From the 0.31.0 source (tag `electron-v0.31.0`, `electron/src/main/transcript.ts`):

- **The reader.** `Track.read` (`:690-693`) allocates the whole unread part of the file
  (`Buffer.alloc(size - offset)`) and decodes it with one `toString('utf8')`. There is no `catch` in
  `read`, only a `finally` that closes the file.
- **The tick.** `Transcript.tick` (`:1385-1494`) polls the tracks one after another and sends
  `emit('sessions', changed)` once, after the loop. A throw in any `t.poll()` leaves the tick, so no
  session update goes out for **any** lane. The offset never advances, so the same read throws again
  on every tick.
- **Why woken lanes got no session id.** A woken lane is a new track, added at the end of the map.
  Tracks after the failing one are never polled, so lanes woken later (mantel Code at 14:22) never
  produced a session.

Checked against the real file, read only, in a separate Node process: the 588,412,169-byte
transcript of session 90342050 throws `ERR_STRING_TOO_LONG` on `toString` (V8's limit is 536,870,888
characters).

`~/.operator/logs/resources.log` fits:

- At the window ending 06:14:21, tracks went from 128 to 130 and main memory from 400 MB to 922 MB:
  a 588 MB `Buffer.alloc` was made on every tick.
- From then on, `updates.count` and `updates.sessions` are 0 in every 5-minute window up to the last
  line (15:49), with 11 to 13 live lanes.
- Before 06:14 the zero windows are isolated quiet periods between non-zero ones.

## Checks (50f8a86)

| Check | Result |
|---|---|
| `electron: npm run typecheck` | exit 0 |
| `electron: npm run build:main` | done (`out/main/index.cjs`) |
| root `npx tsc --noEmit -p tsconfig.json` | exit 0 |
| renderer `npx vitest run` | 156 files, 2604 passed |
| `electron: npx vitest run` | 75 files, 1238 passed (the clone time-cap test passed this run) |
| **98773ba alone**: electron typecheck, `build:main`, electron suite | exit 0, done, 74 files, 1223 passed |

## (1) 98773ba: chunked reads, isolation per lane, no overlapping ticks

| Question | Finding |
|---|---|
| Multi-byte character split across a chunk | Can't happen. A line is decoded only between two `\n` bytes inside one buffer (`buf.toString('utf8', start, nl)`), and a UTF-8 continuation byte is never 0x0a. The tail after the last newline isn't consumed; the next read starts at its first byte. |
| A JSON line split across a chunk | It is re-read from its start in the next read, as above. |
| CRLF | `trimEnd()` removes the `\r`. |
| A line longer than the chunk | No newline in the chunk, so the chunk doubles (8 MB up to 256 MB) and the same offset is read again. |
| A line over 256 MB | `nextLineEnd` scans ahead in 8 MB pieces and the offset moves past the line. The record is lost. Only a lost `tool_result` would leave state wrong (an open tool reads `running`), and 8aabb61 turns that into `waiting` once the descriptor says idle after the turn end. See L3 for one cost. |
| Truncation or rotation mid-read | `size` is the size at the start of the poll. A shorter read returns fewer bytes or 0 and the loop stops. The next poll sees `size < offset` and resets, as before. |
| The file grows during the read | Reading stops at the starting size. The rest comes on the next tick. |
| How long a 650 MB file keeps a lane invisible | About 64 MB per poll, so about 11 one-second ticks; Code measured 8 ticks for the 588 MB file, the longest 149 ms. Meanwhile the renderer holds writes for a lane whose state is unknown, and 87d9e9c reaches the lane by its process. Acceptable. |
| Memory per track | Buffers are transient: an 8 MB chunk, rarely more. Narration queued during catch-up totals what one tick used to emit in 0.31.0. Code measured 291 MB RSS. |
| One lane blocking the others | No. `tickTrack` runs in a `try/catch` per lane, the error is logged once per message, and `emit('sessions')` follows the loop. |
| Can the overlapping-tick guard wedge for good? | Only if a tick never settles. All awaits are local file operations, so in practice they settle. A hung mount would silence the tailer with no log line, as in today's outage. L1. |
| Replayed records firing again | `isReplay` suppresses dispatch, reply, delivery, prompt and usage-limit events only for adoptions, `resumeInto` resumes and `continued-in` moves. A wake or relaunch on the launch id sets no replay window, so the whole history is re-applied. Old directives are then dropped only by the renderer's seen-list (last 500 ids). That was already true in 0.31.0 and is unchanged. Today it holds: 258 directive lines in 30 days of all transcripts, and 6 in the 588 MB file. L2. |

## (2) 8aabb61: `descriptorPhase`

- **No flapping.**
  - Rule 1 turns `running` into `waiting` only when `turnEnded`, the descriptor says `idle` or
    `shell`, and no Return was written in the last 5 s.
  - Rule 2 turns `waiting` into `running` only when the descriptor has said `busy` for 5 s
    **without a pause** and the transcript shows no turn end.
  - The phase changes only when the descriptor or the transcript changes. Neither rule feeds itself.
- **Never `waiting` with a prompt or question open.** A permission prompt has descriptor
  `waiting`, which neither rule touches; `waitingState` then maps it as before. An AskUserQuestion
  reads `asking`, not `running`.
- **No typing mid-turn.**
  - The write gate reads the descriptor itself, so its rules are unchanged.
  - The announce pass needs between turns, and rule 1 gives that only when Claude Code's own
    descriptor says idle after a turn end.
  - When a new turn starts without a Return (a task notification or a queued prompt), the
    descriptor turns `busy` before the first record, so rule 1 doesn't apply.
- **Idle compaction stays `waiting`.** Rule 2 requires `!turnEnded`, and every idle compaction
  follows a `turn_duration` (75 of 75 on this Mac, review #3722). Rule 1 doesn't touch `busy`.

## (3) 87d9e9c: addressing by pty pid, and the saved row

- **`lanesByPty` can't reach another lane, project or background session.** It maps a terminal
  only to the descriptor whose pid is that terminal's own pty pid; `/fork` and `/background` run
  under other pids.
  - The address is used when the tab has no session id, **or** when its id has no address, which
    is the post-`/clear` case. Both reach the lane's own process.
  - The refusal names `laneBusName(project, roleId, fanIndex)`. `fanIndex` reaches the lanes through
    `{ ...t }` (`DashboardView.tsx:2272`), so it names the right lane of a fanned role.
- **The saved row** (`DashboardView.tsx` saved-session effect) keeps the previous row's
  `claudeSessionId` for the same key until the first update. That's right:
  - keys are new (`crypto.randomUUID()`) for any launch that isn't a resume (`:3553`), so the
    fallback only restores the same lane's conversation;
  - after a `/clear`-style switch, the key stays the launch id and `resumeInto` carries the adopted
    id, as before.

## (4) 4131c26: in-flight drop and line claims

- **No double announcement.**
  - A pass that starts after a 3-minute drop runs alongside the old one. Both write through the same
    per-lane submit chain, so the order of typing is kept.
  - `claimLine` refuses a line another pass holds, and the claim is held until the line's reports
    are marked.
  - A second pass reads the pending list and claims with no `await` in between (`pending` IPC, then
    the loop).
  - I traced the window between the old pass marking a report and releasing its claim. IPC replies
    arrive in order, so the new pass's stale list is never followed by a claim after the old pass
    released it.
- **No dropped report.** A stopped pass leaves its reports undelivered for the next pass.
- **Clearing entries.** The token stops a late-finishing pass from clearing its successor's entry.
- **The pane wording is plain:** "1 report has waited 12 min. Operator tries again every few seconds
  while this lane is idle", "… is still writing an earlier line to this lane", "… for this turn to
  end (12 min)". The non-breaking space after the full stop follows the typography rule.

## Low

- **L1. No watchdog on the overlapping-tick guard** (`transcript.ts`, `start`).
  - If a tick ever hangs, every later tick is skipped with no log, which is this outage's symptom.
    Before this branch, a hung track also stopped every tick (the loop runs in order), so this is not
    worse.
  - Suggest logging a tick that runs more than about 30 s, and letting the next one start.
- **L2. Pre-existing: a resume on the launch id re-emits old directives, deliveries and the last
  prompt** (`transcript.ts:538-545`, the replay window only for `resumeInto`).
  - The only guard is the renderer's 500-entry seen-list. It holds today (258 directive lines in 30
    days).
  - It matters at the hotfix's own relaunch, which resumes every lane this way. Also, `appendReply`
    receives old replies again.
  - Suggest setting `replay = { sinceMs: spawnedAtMs, belowOffset: MAX }` for every track registered
    from a resume, not only `resumeInto`.
- **L3. A line over 256 MB that is still being written is re-read every tick**
  (`transcript.ts`, `read`). The chunk doubles again from 8 MB each tick and `nextLineEnd` finds no
  newline, so up to about 500 MB of I/O per tick until the line ends. The doubling reads aren't
  charged to the 64 MB budget. Pathological, but cheap to fix: remember the offset already scanned.
- **L4. Only a lane's first session waits for the full read** (`tickTrack`, the `!t.lastPhase` gate).
  After a rotation reset, or an adoption into a large conversation (`/resume` into the 588 MB one),
  sessions go out during the re-read. An old open question in the half-read history can then show as
  `asking` for a few ticks and notify. Adoption suppresses events, but not the phase.
- **L5. `lanesByPty` has no start-time check and reads only the default folder**
  (`session-bus.ts`).
  - A reused pid with a leftover socket file maps to a dead session. Then the send fails, so nothing
    is sent to a wrong lane.
  - Lanes under a project `CLAUDE_CONFIG_DIR` get no fallback.
  - `laneDescriptor`'s rule (`startedAt` no earlier than the spawn minus 2 s) could be reused.

## Recommended

1. Ship 50f8a86 as the hotfix. If the release must be minimal, 98773ba alone is enough to restore
   session updates, phases and session ids, and it is tested on its own.
2. Follow-up for Code: L2 first (it touches the hotfix's own relaunch), then L1, L4, L3, L5.
