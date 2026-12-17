# Phase, session id and announce fixes — 2026-12-17

Branch `operator/a96e00`, from main @ 67fbb24. Follows Research #4204
(`dev/results/context-and-comms-loss-2026-12-17.md` in the main checkout).

## Result

One fault caused A, B and the rail mismatch. At 06:12:25Z the enfant-terrible coordinator dispatched to
its suspended Code lane (session 90342050), and Operator woke it. That lane's transcript is 588,412,169
bytes. The tailer read a file's unread part into one buffer and decoded it as one string, and V8 cannot
build a string longer than 536,870,888 characters. That read threw `ERR_STRING_TOO_LONG` on every tick.
The throw left `Transcript.tick` before `emit('sessions')`, so from then on no lane's phase or session
reached the window.

Evidence:

- `~/.operator/logs/resources.log`: session updates were 0 in every 5-minute window from 06:14 through
  15:24. Tracks went from 128 to 130 at 06:14, when the two lanes were woken. Main memory went from
  about 400 MB to 922 MB at the same time.
- `announce.log`: the last t101 line is `skip=phase running` at 06:12:06Z. That was during the turn,
  and the window never received the turn end at 06:12:33.
- `node -e` on the real file: `Buffer.toString` throws `ERR_STRING_TOO_LONG`.

**Root cause A.** The coordinator's phase was frozen at the last `running` the window received (06:12:06),
not stuck in the tailer. Its records end the turn cleanly: every tool_use has a result, then `end_turn`,
then `turn_duration`. Fed to the tailer, they read `waiting`. Neither the pty override nor the
`queue-operation` notes is the cause.

**Root cause B.** mantel Code was woken at 14:22:13Z, 8 hours into the stall. Its tab learns its Claude
session id from the tailer's first update for it, which never came. So the tab had no id, the dispatch
bus found no address for it, and the rail showed a state 8 hours old. The wake path also has a gap of
its own:

- `spawnInPlace` clears the tab's `resumeSessionId`.
- The saved row is then written with `claudeSessionId` null until the first update arrives.
- That explains the null row at 14:22:13Z. A crash in that window would have left a row that cannot
  resume the lane.

## Commits

| Commit | What |
|---|---|
| 98773ba | Shared root cause. `read` takes 8 MB at a time and decodes each line on its own. The chunk doubles for a long line, up to 256 MB, and a longer line is skipped. A poll reads at most 64 MB, and a lane's first session is sent only once its file has been read to the end, so a half-read history (an old open question) is never sent. `tick` catches a failure per lane and logs it once, and the other lanes are still sent. The interval skips a tick while the previous one is still running. |
| 8aabb61 | A. The descriptor breaks a tie (`descriptorPhase`). If the turn has ended and the descriptor says `idle` or `shell`, the lane reads `waiting`, except in the 5 s after a Return. If the descriptor has said `busy` for 5 s while the transcript says `waiting` and shows no turn end, the lane reads `running`. A disagreement that lasts 30 s is logged once per lane and pair of values to `~/.operator/logs/phase.log`, with both values and what was shown. |
| 87d9e9c | B. Main `openDispatches` also returns each live lane's own descriptor, found by its pty pid (`lanesByPty`). dispatch-bus uses that address when the tab has no id. A refusal that still happens names the bus name the lane was started with, so the caller can SendMessage it. The saved row keeps the id it had until the session arrives. |
| 4131c26 | C. "in flight" is logged with its age when it first blocks, then every 5 min. An entry older than 3 min is dropped so the next pass serves the lane again. Lines are claimed until their reports are marked, so a dropped pass that confirms its write later is not followed by a second copy. Each pass has a token, so a dropped pass that ends late does not clear its successor's entry. Reports waiting more than 10 min are logged once per oldest report and reason. The pane notice says how long once reports have waited 10 min, also while a pass is in flight or serving the lane. |

### Two choices that differ from the brief

- **busy → running does not apply between turns.** Claude Code writes nothing during an idle compaction
  until it is done: 52.5 s in a real sample from the coordinator's transcript (12-11 22:17). A busy
  descriptor between turns can therefore be that compaction, and 0.28.3 requires it to read `waiting`.
  The rule applies only while the transcript shows no turn end. The phase log will record what the
  descriptor says during idle compactions.
- **The refusal names the launch bus name** (`laneBusName`), not a descriptor's name. A lane that has a
  descriptor also has an address, so the dispatch is sent and never reaches the refusal.

## Tests

- Both typechecks pass, and `build:main` passes.
- Root suite: 156 files, 2604 tests, all passing. The baseline at 67fbb24 was about 2580.
- Electron suite: 75 files, 1238 tests, all passing. The baseline was 1218.
- The clone time-cap test did not flake on this run.

New tests:

- `transcript-stuck-tick.test.ts`. The fixture is `__fixtures__/coordinator-turn-end-2026-12-17.jsonl`:
  the coordinator's real 06:05–06:15 records, text replaced. One lane's read throws as the 588 MB one
  did. The tests check that the coordinator's turn end is still sent, that the failing lane is read
  again once it can be, that a line longer than a chunk is read, and that a history over the budget is
  sent once, never half-read.
  - Run against main's `transcript.ts`, the three stuck-tick tests fail, and so does the budget test,
    which checks behaviour main does not have.
- `transcript-descriptor-phase.test.ts`. Covers `descriptorPhase` and `phaseDisagrees`, idle/shell after
  a turn end, no descriptor, busy between turns (the idle compaction stays `waiting`), busy with no turn
  end, and the 30 s log.
- `session-bus.test.ts` covers `lanesByPty` using the shape of the real `95555.json`.
  `dispatch-bus.test.ts` covers reaching a lane by its own process and the refusal naming its bus name.
  `resume-into.test.ts` covers the saved row keeping its id.
- `comms.test.ts` covers stale in-flight entries, the log cadence, line claims, the long-wait log and
  the long-wait notice. `announce-pass-wiring.test.ts` checks that the view uses them.

Checked against the real 588 MB file, read-only, with no writes outside a scratch `OPERATOR_DIR`:

- The new reader sends the lane's session after 8 ticks. The longest tick took 149 ms, and RSS was
  291 MB.
- The session's last record was 15:11:58Z, and the phase was `waiting`.

## Not verified

- No GUI run. The app was not launched, and no live lane was restarted or typed into. Whether the
  window shows the right phases after these changes has not been seen.
- What the descriptor says during an idle compaction. `phase.log` will show it.
- The skip path for a line over 256 MB, and the guard that keeps two ticks from running at once.
  Neither has a test.
- Whether a pass held in flight for 3 minutes happens in practice. On 12-17 the in-flight set was not
  the cause.

## Left out

- Waking a lane above 300K tokens, and compaction itself, as the brief said. Main still parses a
  588 MB history on wake, now spread over about 8 one-second ticks.
- The 588 MB and 649 MB transcripts on disk (enfant-terrible Code and Design) stay as they are.
