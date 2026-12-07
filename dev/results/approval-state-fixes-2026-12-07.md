# Approval state and typing hold: Review fixes

2026-12-07, Code. Branch `operator/f160c0`, built on `operator/dd39c0` (2c8a532); main is still
f0e28a4. Not merged, not pushed, not GUI-verified.

Inputs: `dev/results/approval-state-review-2026-12-07.md` (Review) and
`dev/results/typing-hold-probes-2026-12-07.md` (Research, added mid-task by Operator).

The rule: no byte Operator writes may reach a lane's pty while a permission prompt, question or
dialog is open, and when Operator cannot tell, it holds.

## Commits, oldest first

| Commit | Finding | What |
|---|---|---|
| 5d3be91 | M1 | Operator's writes take a new IPC method, `terminalSubmitWrite`. Main reads the lane's descriptor synchronously before writing (`electron/src/main/write-gate.ts`) and answers `held` for `waiting`, an unknown status, an unreadable folder, or a descriptor that vanished after being seen; `gone` for an ended pty. The queue keeps a held write and asks again every 250 ms with every check repeated. Images and text are one write. The person's keys keep `terminalWrite`. |
| f4a68cd | H1 | The startup snapshot sets `busy` and `blocked`; the app's queue holds a lane until its state has been told once (`holdUntilKnown`). An exiting pty is released from the hold. |
| cc52ff6 | H2 | A hold lifts only after the lane has read typeable for 1.5 s (`DIALOG_SETTLE_MS`). Main refuses for 1.5 s after it last read `waiting`, by a tick or by the gate itself (`WAITING_SETTLE_MS`). |
| 8bc9401 | Probes 1 | `normalizeTurn` strips `<pasted_content id="…">` and its closing tag, each on its own, so long deliveries confirm. |
| 4984267 | Probes 2 | The rescue Return is removed. The chain still waits for the turn up to the old horizon before the next paste; an unconfirmed message is reported undelivered. |
| a298775 | Probes 4 | An ExitPlanMode prompt reads "approve its plan" in the coordinator line and the notification. |
| b9aa8e5 | M2 | `status: waiting` with a missing or unknown `waitingFor` reads as `dialogOpen` (held). The tailer logs once per lane for a live lane with no descriptor after 30 s, and once per lane and value for an unknown `waitingFor`. It matches on `continuedIn`, then on the launch session id. |
| 65b6cd6 | M4 | `asking` is dropped from `TYPEABLE_PHASES`; the gate tests run every hold case for `asking`. |
| 72935f5 | M3 | Prompt holds are marked `held` in the ledger with reason `prompt`; the pane's draft-hold notice shows them with the reason; the dispatcher gets one `[Operator]` line per hold; the lane menu offers "Restart — resume this conversation" while the lane holds writes. |
| 13724a6 | L1 | Source test: one `deps.write`, inside `put`; each of the five `put` calls follows a hold check; no alias of either write method in renderer code. |
| e70b730 | L4 | The duplicate-descriptor warning is logged once per session and pid pair. |

L3 and L5: no code, as asked.

## Checks

Run after every commit: `electron: npm run typecheck`, root `npx tsc --noEmit -p tsconfig.json`,
root `npx vitest run`, `electron: npx vitest run`, `electron: npm run build:main`. Both typechecks
and `build:main` exited 0 at every commit.

| After | Root vitest | Electron vitest |
|---|---|---|
| 5d3be91 M1 | 146 files, 2370 passed | 68 files, 1124 passed |
| f4a68cd H1 | 146, 2377 | 68, 1124 |
| cc52ff6 H2 | 146, 2381 | 68, 1126 |
| 8bc9401 pasted_content | 146, 2386 | 68, 1126 |
| 4984267 rescue removed | 146, 2385 | 68, 1126 |
| a298775 ExitPlanMode | 146, 2386 | 68, 1126 |
| b9aa8e5 M2 | 146, 2386 | 68, 1129 |
| 65b6cd6 M4 | 146, 2402 | 68, 1129 |
| 72935f5 M3 | 147, 2414 | 68, 1129 |
| 13724a6 L1 | 147, 2416 | 68, 1129 |
| e70b730 L4 | 147, 2416 | 68, 1130 |

Final:

```
electron: npm run typecheck                 exit 0
root:     npx tsc --noEmit -p tsconfig.json exit 0
root:     npx vitest run                    Test Files 147 passed (147)   Tests 2416 passed (2416)
electron: npx vitest run                    Test Files 68 passed (68)     Tests 1130 passed (1130)
electron: npm run build:main                exit 0
```

Mutation check for L1: removing the draft's `untilTypeable` failed the new source test and the three
draft behaviour tests (approval, dialog open, asking).

New test files: `electron/src/main/write-gate.test.ts`, `src/renderer/lib/write-gate-retry.test.ts`,
`src/renderer/lib/held-visible.test.ts`. Additions to `approval-gates.test.ts` (H1, H2, M4, L1),
`delivery-confirm.test.ts`, `session-bus.test.ts`, `transcript-approval.test.ts`,
`approval-display.test.ts`. The tests that pinned the rescue CR in `submit-queue.test.ts` (17) now
pin its absence.

## Write paths to a lane's pty, after these fixes

"Renderer" is the submit queue's hold (prompt, dialog, `asking`, unknown phase, state not known yet,
1.5 s settle). "Main" is the write gate at the moment of writing.

| Path | Route | Held where |
|---|---|---|
| Dispatch (`submitWhenReady`), approved held dispatch | `submitQueue.submit` | Both |
| Reply (`OPERATOR-REPLY`) | `submit` | Both |
| Report announcement, stale summary, lane alert | `submit` + `onlyIf`; `canAnnounceTo` refuses too | Both |
| Queued tasks started, Team launch to a live lane | `submit` | Both |
| Feedback and `[Operator]` notes to a dispatcher, including the new held note | `submit` | Both |
| Message to a suspended lane | resume (CLI argument), or `submit` to the woken lane | Resume: n/a. Submit: both |
| Resubmission after a renderer reload (ledger) | `submit` | Both, and held until the lane's state is known (H1) |
| Messages moved by the held restart | `submit` to the resumed lane | Both |
| Held keys replayed on wake (`typeHeldKeys`) | `submitQueue.draft` | Both |
| Images with a submit | same write as the text | Both |
| `attachImages`, `clearComposer` | queue | Both |
| `/model`, `/effort`, lane tuning | `submitTyped` | Refused in both (not held); chips off while `dialogOpen` |
| Rescue CR | removed | n/a |
| Launch with a brief, resume with a message, restart | CLI argument to a new process | n/a |
| Restart on CLI update, retire, auto-close, suspend | kill only | n/a; all refuse approval, asking, dialog |
| Interrupt Esc (`lib/interrupt.ts`) | `terminalWrite` | Not held. No callers today |
| Person's keys, paste, xterm replies (`TerminalPane`) | `terminalWrite` | Not held, by design |
| Image paste and drop on the pane, file dropped on the window | `terminalWrite`, no CR | Not held, the person's gesture |
| CLI-native bus messages (`SendMessage`) | Claude Code's socket | n/a |
| Dev drivers over CDP | `terminalWrite` | Not held; development only |

## Deliberate choices and deviations

- **Reload (M3).** The brief asked that a held message be reported undelivered after a reload. It is
  not lost today: every `submit` is owed in main's ledger (`lane-holds.ts`, review F1) from the
  enqueue until it is written, and the next renderer resubmits it with its `held` mark. With H1 it is
  then held until the lane's state is known. Only a message whose lane has ended is reported
  undelivered (existing `splitOwed`). I kept delivery rather than downgrade it to a manual Retry.
  The Review's "lost on a reload" did not account for the ledger.
- **Restart (M3).** A new lane-menu item, "Restart — resume this conversation", armed, shown while
  the lane holds Operator's writes. It waives the between-turns rule and moves what the old pty was
  owed to the resumed lane through `divert`; a moved message keeps its text but not its `images` or
  `onlyIf`. No "release held messages" control. Close was already available.
- **Record label.** The `held` chip now says "held · not typed into the lane yet", since it covers
  drafts and prompts; the pane says which. `HELD_LOST_NOTE` worded to match.
- **Dispatcher note.** Sent only when the target lane shows approval, asking, a dialog or an unknown
  phase; a lane whose state is not known yet (the first second after a launch) is held silently.
  One note per hold of the target lane.
- **Main gate, no descriptor.** A lane that never had a matching descriptor is written to (an older
  CLI, or a missing sessions folder); the tailer logs it once. A lane that had one and lost it is
  held. Matching uses session id only, never the pty pid, which is the login shell.
- **Rescue removed, wait kept.** The chain still waits up to 30 s (observable lanes) for a turn
  before the next paste to the same lane, as before, so bursts are spaced by real commits.

## Left out

- CLI offers on an idle screen, as instructed.
- `skillOverrides: {"auto-mode-setup": "off"}` (probes, recommendation 4): not in Operator's reply,
  so not done. One line in the per-lane settings file if wanted.
- The probes' untested cases: `text + \r` for `/model` against a dialog, multi-select dialogs,
  `sandbox request`, `worker request`.

## Needs the GUI

1. A lane at a Bash permission prompt; dispatch to it. The pane shows "1 message waits: this lane is
   waiting for the user to approve a permission prompt…", the dispatch chip reads `held`, the
   dispatcher gets one `[Operator]` line. Approve: the message goes in once, about 1.5 s later.
2. The same with an AskUserQuestion dialog (`asking`) and with `/config` open (`dialog open`).
3. A turn with two Bash calls that both need approval, with a message held: nothing is typed into
   the second prompt.
4. Renderer reload (or crash recovery) with a lane at a prompt and a dispatch held: still held after
   the reload, delivered once after approval.
5. A long dispatch (over 900 characters) to an idle lane: confirmed, no undelivered toast, no bare
   Return 30 s later.
6. Lane menu on a lane at a prompt: "Restart — resume this conversation" arms, restarts, and the
   held message reaches the resumed lane once it is idle.
7. Main's stderr (`console.warn`): one `[write-gate] held a write to …` line per hold, not one per
   poll.
