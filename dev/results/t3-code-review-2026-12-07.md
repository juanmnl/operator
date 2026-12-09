# T3 Code review, 2026-12-07

Research lane. Read-only. Nothing installed or run on this Mac.

**Evidence labels**

- **[src]** read in source (T3 Code or Operator).
- **[docs]** read only in documentation, release notes or issues.
- **[inf]** inferred.
- T3 Code source was read from a shallow clone of `github.com/pingdotgg/t3code` at `a4c988f`
  (2026-12-07) by two research subagents; I spot-checked the claims the recommendations rest on.
  Paths beginning `apps/` or `packages/` are in that repo. Paths beginning `src/` or `electron/`
  are Operator's.
- Nothing about how T3 Code looks, performs or behaves in use could be checked.

## Ranked recommendation

Ranked only by daily usefulness to one person running several Claude Code lanes with a
coordinator. Days are estimates for one Code lane. The first four are about not missing something
that is waiting, and total about 4 to 5 days.

### 1. Let the coordinator read a report in full (0.5 to 1 d)

- **Improves:** today the coordinator gets one line with an 80-character headline that points to
  screens it cannot see (`src/renderer/lib/comms.ts:221`), and the MCP server has no read tool
  (`electron/src/main/mcp-serve.ts:133-197`) **[src]**.
- **From T3:** its `task_status` returns a child's result and marks it delivered **[src]**.
- **Smallest version:** `read_report(id)` returning summary and artifacts, scoped to the caller's
  project, setting the existing `acked_at` column. Change the announcement to name the tool.
- **Depends on:** nothing.

### 2. macOS notification and Dock badge when a lane needs you (1 d)

- **Improves:** Operator has no OS notification. It has in-app toasts, a chime that is off by
  default (`src/renderer/lib/sounds.ts`) and the tray menu **[src]**.
- **From T3:** toast when the app is focused elsewhere, OS notification when unfocused, click opens
  the thread, badge cleared on focus, a short delay before announcing "finished" **[src]**.
- **Smallest version:** only when the window is unfocused: an open question from any lane, and the
  coordinator finishing its turn. Not every worker turn.
- **Depends on:** nothing for these two. Approval prompts need item 3.

### 3. A "waiting for approval" state (1.5 to 2 d)

- **Improves:** a lane stopped at a permission prompt reads **running**. Operator's own comment says
  so (`src/renderer/lib/idle-suspend.ts:119`). It is not counted in "needs you" **[src]**. Saved
  sessions here run in `auto` (47) and `default` (17) permission mode, so prompts can occur.
- **From T3:** "Pending Approval" is its highest-priority row status **[src]**.
- **Smallest version:** an async `PermissionRequest` hook in the per-session settings file that
  records the session id; a new phase that shows like `asking`; cleared by the next transcript
  record for that tool. You still answer in the terminal.
- **Depends on:** the hook exists **[docs]** ([hooks reference](https://code.claude.com/docs/en/hooks)).
  Not confirmed: that hooks passed through `--settings` merge with your own. Check that on the
  installed CLI first. `SessionSettings` is deliberately narrow
  (`electron/src/main/session-settings.ts`).
- **Direction:** fine. It uses the CLI's own hook. Do **not** answer the prompt from Operator.

### 4. Tell the coordinator when a dispatched lane is stuck or gone (0.75 to 1 d)

- **Improves:** the coordinator hears about reports, held dispatches and retiring lanes. I found no
  message for a lane stopped on a question or a prompt, or one that ended without reporting
  (`[Operator]` lines: `comms.ts`, `retire-watch.ts`, `DashboardView.tsx:2424,2674`) **[src]**.
- **From T3:** the same gap was filed as a bug there
  ([#15082](https://github.com/pingdotgg/t3code/issues/15082), closed) **[docs]**.
- **Smallest version:** one line through the existing announce queue, once per stall, after a
  minute or two: which lane, what kind, "only the user can answer".
- **Depends on:** item 3 for prompts. Questions work today.

### 5. Line comments in Review, sent to the lane (1.5 to 2 d)

- **Improves:** Review becomes the place to answer, not only to merge or discard.
- **From T3:** select lines, write a note; each becomes a chip with path, range, code and note, and
  several go in one message (`apps/web/src/reviewCommentContext.ts`) **[src]**.
- **Smallest version:** click a line or drag a range in `DiffBody`, collect notes, "Send to lane"
  through `submitQueue`. `src/renderer/lib/annotations.ts` already does this for Preview.
- **Depends on:** the base-branch fix from the scale-back (0.5 d). Without it committed work shows
  as "No changes".

### 6. Jump to the next lane that needs you (0.25 to 0.5 d)

- **Improves:** today it is ⌘1 to ⌘9 within a project, or the mouse. I found no such command
  **[src]**.
- **Smallest version:** one shortcut and palette entry that cycles asking, approval, then waiting
  coordinator, across projects.
- **Depends on:** nothing.

### 7. A per-project setup step for new worktrees (1 to 1.5 d)

- **Improves:** Operator clones `node_modules` into a new worktree but runs nothing and copies no
  ignored files such as `.env` (`electron/src/main/worktree.ts:314-336`) **[src]**.
- **From T3:** `t3.json` scripts with `runOnWorktreeCreate`, and a progress card **[docs]**.
- **Smallest version:** a list of ignored files to copy and one command, stored on the project, run
  after creation, failure shown in the lane's launch note.
- **Depends on:** only worth it if your lanes use worktrees in projects that need this.

### 8. Find in the terminal, ⌘F (0.5 d)

- **Improves:** no terminal search; `@xterm/addon-search` is not a dependency **[src]**.
- **Depends on:** nothing. In fullscreen TUI mode the CLI owns the scroll history, so this covers
  the default mode **[inf]**.

### 9. A soak test for renderer growth (1 to 2 d)

- **Improves:** Operator has had renderer memory failures. T3 fits heap, DOM node and listener
  growth per repeated action, and counts React renders per step, which is steadier than timing
  (`docs/internals/16_performance-regressions.md`) **[docs]**.
- **Smallest version:** a script that switches lanes and streams output N times against the mock
  bridge and fails on a growth slope.

## Not worth bringing

| Idea | Why not |
|---|---|
| Chat timeline instead of the terminal; its own composer, queue and steer | **Breaks the direction.** Needs the Agent SDK. The CLI already queues, recalls history, completes `@` and `/` |
| Driving Claude through the Agent SDK (`canUseTool`, `setModel`) | **Breaks the direction.** It is how T3 does approvals and model changes |
| Several providers, mid-thread provider handoff | **Breaks the direction** |
| Rewind with per-turn git checkpoints and per-turn diffs | The CLI has `/rewind`. T3 has an open timeout bug on large workspaces ([#26227](https://github.com/pingdotgg/t3code/issues/26227)) |
| Server plus web and mobile clients, push, relay | Large. Operator already offers Claude Code Remote Control per role (`terminals.ts:257`) |
| "Resume when the usage limit resets" | The CLI reportedly does this since 2.1.234 (secondary sources only, see below) |
| Commit/push/PR button, PR page, PR watch, issue trackers | Lanes and the coordinator run `git` and `gh` themselves |
| Built-in browser with agent tools, simulators | The CLI has browser tools |
| Workflows engine, scheduled tasks, webhooks, secrets vault, voice | Not part of running several lanes day to day |
| Idle release after 2 minutes | Operator suspends after 30 by default. T3 has an open complaint about slow first turns ([#42123](https://github.com/pingdotgg/t3code/issues/42123)) |
| Snooze, settle, pin on threads | Lanes are a fixed roster, not an inbox of threads |
| Shortcut editor | One user; add the missing shortcut instead |

**One thing to check, not from T3.** If the CLI auto-continues after a usage limit, a lane waiting
for the reset may read `waiting` and be idle-suspended after 30 minutes, which would end the
process that was going to continue. I found no limit handling in `transcript.ts` **[inf]**.

---

## 1. What T3 Code is

It is the product you meant: "The open-source control plane for coding agents", by T3 Tools, at
`github.com/pingdotgg/t3code` **[src]**.

- **Agents:** Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx and
  any ACP agent **[docs]**.
- **Claude:** through the Claude Agent SDK `query()` (`^0.3.321`, `apps/server/package.json:37`)
  running your own `claude` binary. **No pty and no TUI**: the conversation is drawn as chat. It
  also reads `~/.claude/projects/*.jsonl` to spot turns written by another process and to import
  existing CLI sessions **[src]**.
- **Other agents:** Codex through `codex app-server`; some through their SDKs; the rest through one
  ACP adapter **[src]**.
- **Process model:** one server owns agents, terminals, git and state; desktop, web and phone are
  clients **[docs]**. The desktop app starts the server as a child; an optional background service
  keeps it running without a window **[src/docs]**.
- **State:** SQLite at `~/.t3/userdata/statev2.sqlite`, event-driven with projections; the event log
  is pruned **[src]**.
- **Platforms:** macOS, Windows, Linux, web, iOS, Android **[docs]**.
- **Licence:** MIT for the code; name and logos are reserved **[src]**.
- **Maturity:** repository created 2026-02-08; first listed release `v0.0.0-alpha.3` on
  2026-03-02; `v0.1.0` on 2026-10-15 (a rewritten orchestrator); stable `v0.1.10` to `v0.1.14`
  between 2026-11-17 and 12-05; several nightlies a day; 924 releases; about 92,000 stars and 1,600
  open issues **[docs, GitHub API]**.

## 2 and 3. Features, and where Operator stands

Operator is judged **after** today's scale-back.

| Area | T3 Code | Operator |
|---|---|---|
| Sessions | Threads: pin, settle, snooze, archive, undo, text search, side chats **[src/docs]** | **Has, differently:** a role roster per project, saved and restored sessions. No message search |
| Row status | Approval, input, working, waiting, failed, plan ready, completed **[src]** | **Weaker:** running, asking, waiting, compacting. No approval or failed state (`transcript.ts`) |
| Projects | Folder, multi-repo, scratch; imports CLI sessions **[docs]** | **Has:** rail, gallery, shelf. No import |
| Worktrees | Per thread; setup scripts; progress card; cleanup rules **[docs]** | **Weaker on setup** (item 7). **Has** cleanup and rescue (`worktree-reap.ts`, `WorktreesSection.tsx`) |
| Dev servers | Lists ports started by a thread, with Stop. No per-worktree port **[src]** | **Has, stronger:** reserved port per lane (`port-alloc.ts`), attribution (`port-attribution.ts`) |
| Diff and review | Per turn, uncommitted, branch, commit; split view; search **[src/docs]** | **Weaker:** one diff against `HEAD` in Review (`DiffPanel.tsx:49`) |
| Review comments | Line comments into the next message **[src]** | **Lacks** (item 5). Preview annotations only |
| Git actions | One next-step button, model-written messages, PR page and watch **[src/docs]** | **Weaker:** commit, merge, discard (`DiffPanel.tsx`) |
| Approvals | Cards in the UI, four modes **[src]** | **Weaker:** answered in the terminal, which is right; **no signal** (item 3) |
| Questions | Same cards, attachments **[src/docs]** | **Has:** `asking` state and chime; answered in the terminal |
| Plan and todo | Task list; proposed-plan card **[src]** | **Removing** the Plan tab. The CLI shows both in the terminal |
| Model and effort | Changed on the live process **[src]** | **Has:** toolbar chips send `/model` and `/effort` (`SessionToolbar.tsx:398,458`) |
| Composer | Queue/steer, drafts, history, `@`, `/`, images, voice **[docs]** | **Provided by the CLI**; Operator adds image paste and drop (`paste-image.ts`) and holds messages while you type |
| Terminal | Extra shells per thread, splits, send selection to chat (libghostty) **[src]** | **Has:** the lane is the terminal, plus a scratch shell. **Lacks** search (item 8) |
| Notifications | OS, sound, badge, mobile push **[src/docs]** | **Weaker** (item 2) |
| Parallel and multi-agent | `delegate_task` to a child thread on any provider; thread tools; no standing coordinator **[src]** | **Has, stronger for this use:** persistent coordinator, roles, dispatch, reply, held approvals (`dispatch-bus.ts`) |
| Result delivery | Per-task states through to acknowledged; at least once; same id on retry **[src]** | **Weaker on reading** (item 1). **Has** delivery claims and confirmation (`comms.ts`, `delivery-confirm.ts`) |
| Usage and limits | Usage page, limit windows, resume at reset **[src/docs]** | **Has:** Tuning, plan limits (`usage.ts`, `plan-limits.ts`) |
| Remote and phone | Own apps, relay, LAN pairing, SSH **[docs]** | **Has, through the CLI:** Remote Control per role |
| Keyboard | Many chords, palette, editable bindings, F6 focus cycle **[src/docs]** | **Weaker:** ⌘K, ⌘N, ⌘W, ⌘1-9, ⌘B, ⌘E, ⌘⇧O |
| Instructions and memory | No `CLAUDE.md` or memory editor **[src, by search]** | **Has:** project Memory tab (`ProjectMemoryPanel.tsx`), lane instructions |
| Diagnostics | Logs, traces, process list with kill, resource monitor **[docs/src]** | **Has:** Tuning Memory, resource log (`lane-memory.ts`, `resource-log.ts`) |
| Performance | Virtualised timeline, ack-windowed streams, 50 ms update coalescing, diff workers, 2 min idle release **[src]** | **Has** comparable measures where they apply: pty batching, hidden-output holding, changes-only session updates, idle suspend |

## Not checked

- Anything that needs T3 Code running: appearance, speed, memory use, reliability of status,
  notifications and delivery, behaviour of imported sessions.
- Large files were read in sections, not in full. Features marked **[docs]** were not confirmed in
  source.
- The CLI usage-limit auto-continue comes from search results about third-party write-ups
  ([example](https://clauding.de/en/posts/claude-code-2-1-234/)), not from the official changelog or
  the installed binary.
- The Operator "Lacks" entries come from searching its source, not from using the app.
