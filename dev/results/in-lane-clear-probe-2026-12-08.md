# In-lane `/clear`, `/resume` and friends: what happens to the session id (review finding F1)

2026-12-08, Research. Probed on **Claude Code 2.1.340**, Operator read at `c816465`. No repo code
changed. Labels: **probed**, **binary** (2.1.337, the last build with readable source), **source**
(Operator code), **inferred**.

## Answer

Five actions give the running CLI a **new session id in the same process**: `/clear`, `/resume`,
`/branch`, plan approval with "clear context", and (a different case) `/background`. **None of the
first four writes `continued-in`.** Operator keeps looking for the old id, so the lane is held for
good and the tailer keeps reading the old transcript.

## What each action does (probed)

Launched with `--session-id <uuid>`; `/clear` was repeated in a `--resume <id>` lane with the same
result. In every row but `/background`, the descriptor file stays `<pid>.json` with the **same `pid`
and `startedAt`**.

| Action | Descriptor `sessionId` | Transcript | Gate keeps matching | Tailer reads the right file |
|---|---|---|---|---|
| `/compact` | unchanged | same file, `compact_boundary` | yes | yes |
| `/rewind` (restore conversation) | unchanged | same file | yes | yes |
| `/fork` | unchanged | the copy is a **separate background process**, with its own pid, id and file | yes | yes |
| `/clear` (also `/reset`, `/new`) | **new** | new file; old one gets only `cost-state`; no link record | **no** | **no** |
| `/resume`, pick another | **the chosen conversation's** | that file is appended to; no link record | **no** (yes if the launch id is picked) | **no** |
| `/branch` | **new** | new file, copied records carry `forkedFrom.sessionId` | **no** | **no** |
| Plan approval, "clear context" | **new** | new file; first prompt is "Implement the following plan: …" | **no** | **no** |
| `/background` | descriptor **removed**, CLI exits | old file gets `continued-in`; a new background process continues | lane ends | follows to the new file |

`continued-in` shape (probed; same as the one real record on this Mac):

```json
{"type":"continued-in","timestamp":"…","sessionId":"<old>","continuedInSessionId":"<new>"}
```

Per the binary it marks a move to a background session. It is not a general "new id" signal.

Two more observations (probed):

- **Records in the new files carry two ids:** `sessionId` is the current one, `session_id` is the id
  the *process was launched with*. It is undocumented and is copied into forks, so do not use it to
  identify a lane.
- **`/branch` renamed the session** from `lab-lane` (given with `--name`) to `/compact (Branch)`. A
  lane's bus name (`<slug>--<role>`) is lost the same way, so cross-session sends by name would miss
  it (inferred).
- The "clear context" option appears only with `showClearContextOnPlanAccept: true` (binary, default
  off). When on, it is **the highlighted option**.

## What today's code does after a switch (source)

- **Gate:** `readLaneDescriptorSync` accepts a descriptor only if its `sessionId` is `continuedIn` or
  the launch id. The `pidHint` file is read and rejected. Result: `no-descriptor`, held for good.
- **Prompts:** the tick looks the descriptor up by id too, so permission prompts and questions are no
  longer seen.
- **Tailer:** stays on the old file. Phase, `OPERATOR-DISPATCH` and `OPERATOR-REPLY` lines, delivery
  confirmation and the report flow all read a conversation that has stopped.
- **Resume:** saved rows and suspend keep the launch id, so a suspended or relaunched lane reopens
  the conversation from **before** `/clear` or `/resume` (inferred from `applyContinuedIn`'s comment
  and the `resumeSessionId` call sites).

## Recommendation for Code: follow the process, not the id

**Identity.** A lane's CLI is the process Operator spawned. On all 16 live lanes here, the CLI is the
direct child of Operator, so **descriptor `pid` == `pty.pid`** (the login shell execs `claude`).

**Rule.**

1. Read `<pty.pid>.json`. Accept it if its `pid` is the pty's, `kind` is `interactive`, and
   `startedAt` is not earlier than the spawn.
2. If that pid ever differs from the CLI's (a shell that does not exec), fall back to today's match by
   id, then remember that descriptor's `(pid, startedAt)` and require both to stay the same.
3. If the accepted descriptor carries a `sessionId` other than the one being followed, **adopt it**:
   the gate uses it, and the tailer switches file the same way `moveTo` does now (reset, read from the
   start; the file may take a tick to exist).
4. Adoption must work backwards too: `/resume` can return to an earlier id.
5. Store the adopted id as the lane's resume target (saved row, suspend, last-run), keeping the
   launch id as the key for the renderer and chat store.
6. After a switch, do not treat records already in the new file as new events: a resumed or branched
   file starts with old turns, and old `OPERATOR-DISPATCH` lines must not fire again. Check that the
   existing `resetForReread` path guards this; I did not verify it.

**Never adopt:**

- a descriptor with another pid, whatever links it to the lane (`/fork`, `/background`, `forkedFrom`,
  `session_id`, same `--name` or `cwd`);
- `kind: "bg"`;
- a descriptor whose `startedAt` differs from the one remembered for that pid.

This also covers the review's other F1 items for these cases: with the id followed, there is no
unexplained hold. The truthful notice and the way out are still worth having for any other
`no-descriptor` hold.

## Not tested

`/resume <id>` typed with an argument (same code path as the picker, inferred); picking a
conversation another live process holds; "Summarize from here" in `/rewind`; the fullscreen TUI;
a login shell other than zsh.

## Method and side effects

Same isolated lab as the startup-dialog probe (scratch `CLAUDE_CONFIG_DIR`, dummy key), plus a **mock
Messages API on `127.0.0.1:1420`** (this session's reserved port, nothing was serving it) that
answered "ok" and, for the plan case, wrote a plan file and called `ExitPlanMode`. **No request went
to Anthropic and no usage was spent.** Keystrokes were sent one at a time after reading the screen.

- `~/.claude/settings.json` identical; no lab path in `~/.claude.json`, history, projects or plans.
- `/fork` and `/background` each started a background daemon under the scratch config. I stopped both
  with `claude daemon stop` and killed one leftover pty host from each by pid. The mock server is
  stopped. No lab process remains.
- Left behind: 15 stale lab sockets in `/tmp/cc-socks/` (both probes), the daemon folders
  `/tmp/cc-daemon-501/` for the two lab configs if not already removed, and the scratch files in
  `/private/tmp/claude-501/s/979207124002/scratchpad/probe-1208/`.
- The "Make auto mode your default permission mode?" offer appeared twice in the lab. It reads
  `waiting` / `dialog open`, so Operator's gate holds it. I declined it with Esc. This adds one row to
  yesterday's offers table.
