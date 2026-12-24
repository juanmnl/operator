# Machine load and token measurements for three proposed changes

Research lane, 2026-12-23. Read only. No dev app, test suite or build was run.

## Ranked recommendations

| Rank | Change | Measured effect | Effort | Confidence |
|---|---|---|---|---|
| 1 | Allow 2 full test, typecheck or build runs machine-wide (PreToolUse hook plus `lockf` slots) | Machine load. 70% of memory-pressure samples followed 3 or more concurrent heavy runs. Full runs shorten by up to a third in the model. | Small to medium | Medium. The speed-up is modelled, not tested. |
| 2 | Cap test workers per lane with an environment variable | Machine load. Each run takes fewer cores. | Very small | Variables confirmed in the installed Vitest. Effect not measured. |
| 3 | Per lane, turn off claude.ai connectors and unused tools and skills | 18k to 23k tokens off every request, about 3% to 4% of weekly spend | Small | Token counts are estimates from character counts. |
| 4 | Compact at 250k instead of the current 364k | About 8% of lane spend in a simulation | Very small | Low to medium. Re-reading and quality loss are not modelled. |
| 5 | End a lane when its task is reported done and start a new one for the next task | About 12% of weekly spend after start-up and re-reading costs | Medium to large | Low to medium. It is a counterfactual. |
| 6 | Correct the model rates in `electron/src/main/usage.ts` | No saving. Its rates give 59% more cost than Claude Code records for this week. | Very small | High |

I do not recommend routing short follow-up turns to a cheaper model. They are 1% of Opus and Fable turn cost.

## Sources, window and units

- Window: 2026-12-16 21:41 to 2026-12-23 21:41 local time.
- Transcripts: 2,115 files changed in the last 8 days, 7.15 GB, the largest 1.08 GB. Every file was streamed line by line. No sampling.
- 40,772 requests fall in the window. `claude -p '/usage'` (run once) reports 40,769 for the last 7 days.
- `resources.log`: 2,017 samples in the window, one every 5 minutes.
- 38 lane sessions sent a request in the window. 19 of them started before it.
- Dollar figures are API list price equivalents, not what a subscription bills. Rates were solved from the `cost-state` records that Claude Code writes to transcripts (2,707 records, median error 0).
- "Coordinator" below is the lane whose role id is `operator`.
- Machine: 10 cores, 24 GB. Load average was 62 when this work started, with 4.9 GB of swap in use.

## A. Heavy commands

### Measured

5,229 Bash calls started a test, typecheck, build or Playwright run. 385 ran in the background. One call can contain more than one kind.

| Role | Calls | Test | Typecheck | Build | Playwright | Full runs | Run minutes |
|---|---|---|---|---|---|---|---|
| code | 2,654 | 1,590 | 1,425 | 225 | 3 | 1,798 | 3,057 |
| design | 829 | 434 | 494 | 85 | 49 | 604 | 2,038 |
| review | 716 | 523 | 162 | 187 | 0 | 317 | 896 |
| coordinator | 478 | 282 | 332 | 107 | 0 | 413 | 434 |
| infra | 466 | 299 | 263 | 51 | 0 | 309 | 672 |
| qa | 73 | 34 | 34 | 11 | 0 | 46 | 98 |
| research | 13 | 0 | 0 | 13 | 0 | 13 | under 1 |

| Project | Calls | Full runs | Run minutes |
|---|---|---|---|
| enfant-terrible | 3,662 | 2,361 | 3,840 |
| mantel | 1,306 | 1,005 | 3,069 |
| operator | 206 | 79 | 162 |
| web27 | 35 | 35 | 117 |
| uwazi-app | 19 | 19 | 6 |
| escriba | 1 | 0 | 0 |

Totals are 3,500 full runs and 101.6 full run-hours, out of 119.9 heavy run-hours.

Overlap:

- 46% of heavy runs started with no other heavy run active, 23% with one, 14% with two and 17% with three or more.
- At least one was active for 63.6 hours, at least two for 27.9 hours and at least three for 15.8 hours. The maximum was 9.
- Successful full runs, compared with the median for the same command: 0.65 times the median when alone, 1.07 times with about one other run, 2.65 times with 1.5 or more others. Running beside two others therefore took about 4 times as long as running alone.

Alignment with `resources.log`:

| Heavy runs active at the sample | Samples | processesMb p50 | processesMb p90 | Samples with pressure above 1 | Median live lanes |
|---|---|---|---|---|---|
| 0 | 1,261 | 179 | 1,301 | 1.0% | 9 |
| 1 | 402 | 1,409 | 3,765 | 4.0% | 10 |
| 2 | 166 | 3,718 | 5,637 | 14.5% | 12.5 |
| 3 or more | 188 | 4,751 | 6,333 | 29.3% | 13 |

- Correlation of processesMb with active heavy runs is 0.78, and with live lanes 0.66. The two rise together, so this does not separate them.
- Of 108 samples with pressure above 1, 76 had 3 or more concurrent heavy runs in the preceding 5 minutes, 22 had 2, 8 had 1 and 2 had none.
- Of the 101 samples in the top 5% of processesMb, 82 had 3 or more in the preceding 5 minutes.

### Repeated suite runs

Exact "same commit" attribution covers only 599 of 3,500 full runs (17%). The rest had uncommitted edits (1,270), ran in a scratch copy or removed worktree (1,598) or had no reflog entry (33).

- On the attributed subset there were 918 suite executions on 688 distinct tree and kind pairs, so 230 repeats (25%). 16 of them came from a different session. The other 214 were the same session.
- With a stricter test (the same command in the same directory, with no edit between), only 32 of 3,500 full runs (1.0 hour) repeated the previous run.
- No tree was run by both Code and Review in the attributed subset. 6 were run by both Code and the coordinator. Review mostly runs in scratch copies, so this undercounts Review.
- Upper bound for duplication across lanes: all full runs by Review (317, 8.4 hours) and by the coordinator (413, 6.9 hours) are 730 runs and 15.3 of 101.6 full run-hours (15%). Part of this is the one legitimate run on main after a merge.

The rules approved on 2026-12-23 (Review runs touched tests only, one full run on main after merge) address that 15%. This data predates them. The other 85% is authoring lanes running their own suites, so the rules alone will not remove the overlap.

### What a limit would have changed

This is a replay of the week's runs through a queue. Each session's later runs are delayed by the waits before them. "Unchanged" keeps measured durations (pessimistic). "Scaled" applies the duration ratios above (optimistic, and assumes concurrency caused the slowdown).

Full runs only (3,500):

| Limit | Durations | Runs that wait | Total wait hours | p90 wait | Total run hours |
|---|---|---|---|---|---|
| 1 | unchanged | 48% | 301 | 26 min | 101.6 |
| 1 | scaled | 36% | 49.5 | 6 min | 51.1 |
| 2 | unchanged | 29% | 68 | 9 min | 101.6 |
| 2 | scaled | 18% | 12.8 | 3 min | 68.5 |

With 2 slots and scaled durations, the median session ends the week no later than it did, and waiting (12.8 hours) is smaller than the run time saved (33 hours). With 1 slot the waits are about 4 times larger. I recommend 2.

The number of live lanes, model time and idle time are outside the replay. The effect on memory pressure cannot be simulated.

### Where Operator can enforce it

None of these writes to a pty.

| Option | How | Trade-off |
|---|---|---|
| PreToolUse hook (recommended) | Add `hooks` to the per-lane settings file (`electron/src/main/session-settings.ts`, written at `electron/src/main/terminals.ts:287`). The hook matches `Bash`, recognises heavy commands and returns `updatedInput` with a slot-taking prefix. | Applies without the lane choosing to. Command recognition needs maintenance. |
| Operator MCP tool | A `run_checks` tool in the Operator MCP server queues and runs the command. | Allows skipping a tree that already passed. Lanes can ignore it and use Bash. |
| Wrapper script named in the lane note | Lanes are told to prefix heavy commands. | Least work. Depends on every lane complying, and adds note tokens. |

The prefix can be plain shell:

```sh
mkdir -p ~/.operator/slots
until { exec 9>>~/.operator/slots/1 && lockf -s -t 0 9; } || { exec 9>>~/.operator/slots/2 && lockf -s -t 0 9; }; do sleep 5; done
<original command>
```

- I tested the descriptor form of `/usr/bin/lockf` in a scratch directory with bash and zsh. A second holder was refused, and the lock was free after the holding shell exited. I did not test the two-slot loop or the hook.
- Hold the lock in the shell that runs the command, not in the hook. The hook returns before the command starts.
- A child that outlives the command (a dev server started on the same line) inherits descriptor 9 and keeps the slot. The classifier must leave server commands alone.
- Time spent waiting counts against the Bash tool timeout. In one case today, a foreground command that passed its timeout was moved to the background and kept running.
- Docs (code.claude.com, hooks): command hooks default to a 600 s timeout, a timed-out PreToolUse hook does not block, and `updatedInput` replaces the whole input object. The docs do not say outright that hooks in a `--settings` file merge with user and project hooks, or whether permission rules are re-checked after a rewrite. Test both first.

Worker cap: the installed Vitest 4.1.11 (`electron/`) reads `VITEST_MAX_WORKERS`, and 3.2.6 (repo root) reads `VITEST_MAX_FORKS` and `VITEST_MAX_THREADS`. Operator already writes an `env` block to each lane's settings. I did not check other projects' versions or measure the effect.

### Not measured

CPU load per lane or per command is not logged, and processesMb is memory. Load history before today is unavailable. Durations are capped at 1 hour, and 34 unknown ones took the median. Commands started through scripts with other names are missed.

## B. Lane lifetime

### Measured

Figures cover each session's whole life, for sessions active in the window. Active hours count gaps between requests up to 5 minutes.

| Role | Sessions | Wall hours p50 / max | Active hours p50 / p90 | Requests p50 / max | Context per request p50 / p90 | Compactions |
|---|---|---|---|---|---|---|
| coordinator | 11 | 151 / 186 | 3.4 / 42 | 423 / 4,192 | 212k / 331k | 69 |
| code | 7 | 148 / 231 | 27 / 56 | 5,076 / 13,621 | 245k / 349k | 260 |
| design | 7 | 130 / 233 | 16 / 43 | 1,474 / 6,268 | 233k / 342k | 160 |
| research | 5 | 141 / 404 | 3.2 / 5.6 | 487 / 683 | 220k / 335k | 35 |
| review | 4 | 261 / 435 | 19 / 33 | 1,771 / 1,902 | 256k / 486k | 77 |
| infra | 2 | 384 / 384 | 45 / 45 | 5,367 / 5,367 | 235k / 339k | 71 |
| qa | 2 | 300 / 300 | 23 / 23 | 2,926 / 2,926 | 276k / 790k | 25 |

Mean input per request is almost all cache reads (215k to 353k by role), with 3k to 11k of cache creation and under 100 tokens uncached. First requests are about 47k to 54k.

Growth with session age:

| Request number in session | 1-10 | 11-25 | 26-50 | 51-100 | 101-200 | 201-400 | 401-800 | 801 and later |
|---|---|---|---|---|---|---|---|---|
| Mean context | 89k | 134k | 175k | 219k | 247k | 270k | 282k | 248k |

- Context triples over the first 400 requests, then compaction holds it level. Cost per request rises less (about $0.08 to $0.12), because early requests pay for cache writes.
- 72% of lane spend is on requests numbered 801 or later. 80% is in sessions more than 24 hours old.
- 69% of spend is on requests with more than 200k of context, and 35% on requests above 300k.
- Compactions happen at about 364k (p10 351k, p90 366k) and leave about 117k (p90 129k). No compaction window is set in the user's global settings.
- 204 requests rewrote most of the context after more than an hour idle, costing $351 (8% of lane spend).

### Tasks per lane

A new task is a dispatch, message or typed prompt that follows a `report` or `task_status done`. "Unrelated" is a proxy: under 20% overlap in file names.

- 24 of 27 non-coordinator sessions carried more than one task. In the window they held 497 tasks, with a median of 40 requests each.
- Compared with all earlier work in the session: 15 of 27 took at least one unrelated task (31 of 742 task boundaries).
- Compared with the previous task only: 23 of 27 had at least two unrelated switches (184 of 482 boundaries).

### Estimated saving from ending a lane at task done

Method: remove from each later task the context carried over from earlier ones, up to the next compaction.

| Non-coordinator lanes, 7 days | Saving | Share of their $3,968 |
|---|---|---|
| Carried context removed, nothing added back | $958 | 24% |
| Minus a new lane's first cache write at each boundary | $755 | 19% |
| Also minus re-reading (91k median added before the first file change) for related tasks | about $530 | 13% |
| Only at unrelated boundaries (previous-task definition), minus start-up | about $415 | 10% |

$530 is about 12% of all spend. It does not include the extra requests and minutes a new lane uses to get oriented. It also loses knowledge that is not in the files.

### Shorter compaction window

Simulated on the same requests, assuming compaction returns to 117k and context then grows as it did.

| Window | 150k | 200k | 250k | 300k |
|---|---|---|---|---|
| Net change in lane spend | 46% more | 0% | 8% less | 4% less |

The setting exists in 2.1.357 (`autoCompactWindow`, or `--autocompact`, minimum 100k).

### Recommendation

1. Try `autoCompactWindow` 250k on one authoring role for a week and compare. It is one settings key.
2. Then decide on ending lanes at task done. If built, start with Review and QA and leave the coordinator running. By this proxy 42% and 56% of their task switches are unrelated, against about a third for Code and Design.

## C. Fixed cost per request

### First request of a fresh lane

19 lane sessions started in the window with a recorded request shape. The median first request is 47.4k tokens (p10 39.6k, p90 52.0k). Parts are character counts scaled to the measured total (about 2.9 characters per token), so treat them as estimates.

| Part | All | coordinator | code | review | design | research |
|---|---|---|---|---|---|---|
| Built-in tool definitions | 16.2k | 13.0k | 15.8k | 26.1k | 17.8k | 19.3k |
| Skills list | 7.7k | 7.6k | 7.8k | 7.9k | 7.6k | 7.7k |
| Claude Code system prompt | 5.2k | 5.0k | 4.9k | 5.0k | 6.1k | 4.8k |
| `claude-artifacts` tool definitions | 4.8k | 6.5k | 5.0k | 0 | 3.9k | 3.2k |
| Memory index | 3.0k | 2.6k | 3.7k | 5.1k | 3.2k | 2.9k |
| Agent type list | 1.7k | 1.7k | 1.7k | 1.7k | 1.7k | 1.7k |
| Operator's appended note | 1.6k | 1.7k | 1.6k | 1.6k | 1.5k | 1.5k |
| CLAUDE.md files | 1.5k | 1.6k | 1.8k | 1.1k | 1.7k | 1.0k |
| MCP server instructions | 1.2k | 1.4k | 1.3k | 0.4k | 1.1k | 1.0k |
| Deferred tool names | 1.0k | 1.1k | 1.0k | 0.7k | 1.0k | 1.0k |
| Other attachments and first prompt | 2.2k | 1.9k | 2.6k | 2.2k | 2.5k | 2.4k |

Operator's own share is the appended note. Its MCP tools are deferred, so they add only their names.

### Added after the first request

claude.ai connectors connect after the first request and then stay in context.

- Deferred tool names plus MCP instructions grow from about 6.5k characters to 35k, roughly 12k tokens in total.
- Skills listed grow from 41 to 59. The extra 18 come from the Figma connector.
- By connector, names plus instructions in characters: Adobe 8.9k, Figma 6.5k, FLORA 4.8k, Drive 2.6k, Claude Docs 2.1k, Gmail 1.3k, Calendar 0.6k. Figma's skills add about 8.4k more.

### Use in 7 days

| Role | MCP servers called (calls) | Skills called |
|---|---|---|
| coordinator | operator 1,621, chrome 209, artifacts 109, FLORA 40 | dataviz 1, pdf 1, claude-in-chrome 2 |
| code | operator 384, chrome 380, artifacts 88 | none |
| design | chrome 478, operator 279, artifacts 60, FLORA 22 | artifact-design 1 |
| review | operator 387 | none |
| infra | operator 104, chrome 16 | none |
| qa | chrome 1,307, operator 63 | none |
| research | chrome 85, operator 33, artifacts 2, Adobe 1 | claude-in-chrome 1 |

- Figma, Gmail, Drive, Calendar, Claude Docs, Framer and the platform docs server: no calls from any lane.
- 6 skill calls in the week, with 41 to 59 skills listed on every request.
- Built-in tools with few or no calls: Workflow (0, about 2.0k tokens), ScheduleWakeup (2, 1.6k), ReportFindings (0, 0.9k), ReadNotifications (0, 0.75k, not in every session).
- 5 of the 19 sessions carry one built-in `Artifact` tool of 39.5k characters (about 13.7k tokens) instead of the `claude-artifacts` server. It was called twice.

### What Claude Code 2.1.357 offers

In `claude --help` of the installed binary: `--tools`, `--disallowedTools`, `--allowedTools`, `--strict-mcp-config`, `--mcp-config`, `--disable-slash-commands`, `--settings`, `--setting-sources`, `--safe-mode`, `--bare`, `--restricted`, `--autocompact`.

`--bare` does not read OAuth or the keychain, so it cannot be used with a subscription. `--safe-mode` also drops hooks, CLAUDE.md and MCP, so it does not suit lanes.

Settings keys found in the binary: `disableClaudeAiConnectors` (also env `ENABLE_CLAUDEAI_MCP_SERVERS`), `deniedMcpServers`, `disableBundledSkills`, `skillOverrides`, `enabledPlugins`, `disableArtifact`, `autoCompactWindow`. The settings docs describe `disableClaudeAiConnectors`, `deniedMcpServers`, `disableBundledSkills` and `skillOverrides`. The permissions docs say a deny rule naming a whole tool removes it from context. I did not test any of them in a running session.

### Recommendation, by saving against effort

1. Turn connectors off per lane unless the project or role needs one. Up to about 12k tokens. `disableClaudeAiConnectors` is all or nothing. To keep FLORA, deny the others individually with `deniedMcpServers`.
2. Deny Workflow, ScheduleWakeup, ReportFindings and `Artifact` where unused. About 4.5k tokens, plus 13.7k in the sessions that have `Artifact`. Workflow is then unavailable when you ask for one.
3. Set most skills to `name-only` or `off` for lanes. About 5k to 7k tokens, not counting Figma's skills (in item 1). Operator's settings file already supports `skillOverrides`.

Together this is about 18k to 23k tokens per request. At 40,772 requests that is 0.7 to 0.9 billion cache-read tokens a week, 7% to 9% of all cache reads and $135 to $175 (3% to 4% of spend).

## D. Model use

| Model | Requests | Cache read | Cache write | Output | Cost | Share |
|---|---|---|---|---|---|---|
| Opus 5.6 | 12,317 | 2,994M | 89.8M | 17.5M | $1,664 | 36% |
| Opus 5.5 | 16,147 | 4,135M | 50.8M | 11.4M | $1,455 | 32% |
| Fable 5.2 | 6,520 | 1,580M | 30.8M | 8.0M | $1,129 | 25% |
| Sonnet 5.5 | 3,365 | 952M | 18.2M | 2.9M | $190 | 4% |
| Sonnet 5.6 | 2,364 | 699M | 16.5M | 2.6M | $158 | 3% |
| Haiku 5.5 | 59 | 1M | 0.9M | 0.1M | under $1 | 0% |

Total: $4,597, with 10,361M cache read, 207M cache write, 42.4M output and 0.1M uncached input. 79% of cost is on the input side.

| Role | Requests | Cost | Share | Main models |
|---|---|---|---|---|
| code | 14,754 | $1,569 | 34% | Opus 5.5, Opus 5.6 |
| design | 7,843 | $1,279 | 28% | Fable 5.2 |
| coordinator | 6,971 | $555 | 12% | Opus 5.6, Opus 5.5 |
| review | 3,068 | $503 | 11% | Opus 5.6 |
| infra | 2,385 | $342 | 7% | Opus 5.6 |
| qa | 3,656 | $242 | 5% | Sonnet |
| research | 2,095 | $107 | 2% | Sonnet |

Subagents account for 1,779 requests (4%).

### Short follow-up turns

Definition: not a session's first turn, at most 2 requests, 1 tool call and 1,000 output tokens.

- 418 of 3,144 Opus and Fable turns (13%) were short. They cost $42, 1% of Opus and Fable turn cost.
- The coordinator had 383 of them in 1,810 turns (21%, 7% of its turn cost). Other roles had 2% to 3%.
- The mean context on a short turn was 214k and the mean cost $0.10.

Coordinator spend by what started the turn:

| Trigger | Turns | Short | Cost |
|---|---|---|---|
| Report announcement | 900 | 116 | $248 |
| Typed prompt or dispatch | 543 | 97 | $214 |
| Task notification | 149 | 34 | $43 |
| Operator notice | 164 | 119 | $30 |
| Lane replies, messages, subagent results | 54 | 17 | $15 |

### Recommendation

1. Do not route short turns to a cheaper model. The most it could save is under 1% of spend, and changing model mid-session rewrites a 214k cache, which costs more than the turn.
2. If coordinator cost matters, look at report announcements: 900 turns and 45% of its spend. Delivering several reports in one announcement would cut turns. I did not measure how often reports arrive close enough together to batch.
3. Whether Code, Review or Infra could use a cheaper model is a quality question these transcripts do not answer.

## Separate finding: Operator's cost figures

`rates()` in `electron/src/main/usage.ts` has no rows for three current models, so they fall through to older tiers. Per million tokens, input / output / cache read:

| Model | `usage.ts` | Claude Code's records |
|---|---|---|
| Opus 5.6 | 5 / 25 / 0.50 | 4 / 20 / 0.20 |
| Fable 5.2 | 10 / 50 / 1.00 | 8 / 40 / 0.20 |
| Sonnet 5.6 | 2 / 10 / 0.20 | 2 / 10 / 0.10 |

For this week that gives $7,298 against $4,597.

## Who would do what

The coordinator decides. Infra or Code: the slot hook and worker cap. Code: per-lane connector, tool, skill and compaction settings, and the `usage.ts` rates. Review: the permission re-check and hook merge behaviour of the slot hook. Nothing was dispatched.
