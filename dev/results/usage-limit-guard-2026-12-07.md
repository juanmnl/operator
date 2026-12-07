# Usage-limit guard for idle suspend (2026-12-07)

Branch `operator/a36940`, based on main @ 8195970. One commit, not merged or pushed.
Design source: "Check 2" in `dev/results/approval-hook-and-limit-check-2026-12-07.md` (main checkout, untracked).

## Result

A lane whose transcript ends in a usage-limit record is no longer ended by a timed idle-suspend pass,
or by restart-on-CLI-update, for 24 hours after that record. Memory pressure and "Suspend idle lanes"
still end it.

## What changed

| File | Change |
|---|---|
| `electron/src/main/transcript.ts` | `Track.usageLimitAt`. `applyAssistant`: a non-sidechain record with `isApiErrorMessage === true` and `error === 'rate_limit'` sets it to the record's timestamp; any other non-sidechain assistant record clears it. `applyUser`: a prompt (not a re-prime, not a local-command echo) clears it. Cleared on re-read. Emitted on the session as `usageLimitAt`. |
| `src/shared/types.ts` | `AgentSession.usageLimitAt?: string`. |
| `src/renderer/lib/idle-suspend.ts` | `SuspendCandidate.usageLimitAt`, `USAGE_LIMIT_WAIT_MS` (24 h), `waitingForUsageLimit()`. `suspendDecision`: when the threshold is not `'now'` and the record is under 24 h old, keep with "it is waiting for a usage limit to reset". Placed after the subagent rule, before the quiet-time rule, so Tuning › Memory shows this reason instead of "not idle long enough". |
| `src/renderer/lib/cli-update.ts` | `restartable(lane, installed, nowMs = Date.now())` is false while `waitingForUsageLimit(session.usageLimitAt)`. `RestartCandidate.session` now picks `usageLimitAt`. |
| `src/renderer/views/DashboardView.tsx` | The suspend candidate carries `session?.usageLimitAt`. The restart candidate already passes the whole session. |

`quotaLimits.resetsAt` is not read, as briefed.

## Record shape: from the binary, not from disk

No usage-limit record exists on this machine. The fixture in
`electron/src/main/transcript-usage-limit.test.ts` is built from the 2.1.337 binary strings, and its
header comment says so: `Pi()` calls `Orr()` with `isApiErrorMessage: true`, giving
`{type:"assistant", uuid, timestamp, message:{model:"<synthetic>", role:"assistant",
stop_reason:"stop_sequence", stop_sequence:"", type:"message", usage, content:[{type:"text", text}]},
apiError, apiErrorIsTransient, quotaLimits, error, isApiErrorMessage}`. The usage-limit branch of the
429 handler passes `error: "rate_limit"`, `quotaLimits` (`status: "rejected"`, …) and, in some cases,
`apiError: "usage_limit_reached"`.

The parser is tolerant: a record with no `message`, `quotaLimits` or `apiError` still sets the flag;
a record with no timestamp, a string `isApiErrorMessage`, or another `error` value sets nothing;
nothing throws.

## Finding: `error: "rate_limit"` is broader than the wait

In 2.1.337 the same `error: "rate_limit"` is also written for a transient 429 ("Request rejected
(429) · this may be a temporary capacity issue", `apiErrorIsTransient`), for "Usage credits required
for 1M context" (`apiError: "long_context_credits_required"`), for a per-model block, and for an
unanswered usage-credits consent (`apiError: "consent_unanswered"`). None of these starts the
auto-continue wait. A lane whose turn ended on one of them and that gets no further record or prompt
is now kept from timed suspend for up to 24 h. That errs toward keeping, which is the module's stated
direction, and memory pressure still ends it. Narrowing to `quotaLimits` being present, or to
`apiError === "usage_limit_reached"`, would fix it, but `apiError` is set only on some usage-limit
paths, so I left the briefed test as is until a real record is seen.

## Tests

- `electron/src/main/transcript-usage-limit.test.ts` (new, 7 tests): set by a main-thread limit
  record and phase reads `waiting`; cleared by the next answer; cleared by the next prompt, including
  the reset prompt; set again when that prompt hits the limit; sidechain records ignored both ways;
  both markers required; missing fields tolerated.
- `src/renderer/lib/idle-suspend.test.ts` (4 tests): kept by a timed pass within 24 h with the reason
  above; suspended at and after 24 h; still suspended under `'now'`; an unreadable timestamp is
  ignored.
- `src/renderer/lib/cli-update.test.ts` (3 tests): not restartable within 24 h; restartable with no
  record or one over 24 h old; `pickAutoRestart` passes over a waiting lane.

Runs:

```
electron: npm run typecheck          → exit 0 (both tsconfigs)
root:     npx tsc --noEmit -p .      → exit 0
root:     npx vitest run             → Test Files 140 passed (140), Tests 2237 passed (2237)
electron: npx vitest run             → Test Files 65 passed (65), Tests 1060 passed (1060)
electron: npm run build:main         → out/main/index.cjs 1.2mb, Done
```

## Unproven until a real limit is hit

- The exact record on disk, including whether `isApiErrorMessage` and `error` survive serialisation
  as read here.
- Whether a `turn_duration` follows it (it does not affect the flag, only the phase).
- Whether the wait notices or the reset prompt are written to the transcript, and in what form. The
  flag clears on the reset prompt only if it lands as a `user` text record.
- What the phase reads during the wait. By source it is `waiting`; if the CLI redraws the screen,
  pty activity could read `running` instead, which keeps the lane anyway.
- Nothing here is GUI-verified.

## Left out, deliberately

- **Manual Restart is disabled too.** `restartable` also gates the lane menu's Restart item and the
  lane-actions `canRestart`, so during the wait those are disabled, not only auto-restart. This
  follows the brief (the test lives in `restartable`). If the user should still be able to restart by
  hand, the test belongs in `pickAutoRestart` instead.
- **Lane auto-close** (`lib/lane-lifecycle`) does not look at `usageLimitAt`. It already keeps a live
  `waiting` lane ("waiting on you") unless the lane called `worktree_done`; a released lane waiting
  at a limit can still close there after the keep-warm window (10 min default). A lane that hit a
  limit after releasing its worktree is unlikely, so this was not touched.
- No UI badge for a lane waiting at a limit.
