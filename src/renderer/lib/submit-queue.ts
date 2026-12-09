// Serializes MESSAGE SUBMISSIONS into a session's pty, per terminal.
//
// Why this exists (measured, not guessed): Operator writes a message as a bracketed
// paste followed by CR — `ESC[200~ <text> ESC[201~ \r`. Claude Code's TUI commits a
// paste asynchronously (state update + re-render), so a CR that arrives while the
// previous paste is still being committed is SWALLOWED. Fire three dispatches
// back-to-back (which the coordinator's charter explicitly encourages — "prefer
// several precise dispatches over one vague one") and instead of three submissions
// you get one merged draft:
//
//   ❯ Reply with exactly: ALPHAReply with exactly: BRAVOReply with exactly: CIRCA
//
// i.e. the tasks pile up in the composer and never run as separate turns. Spacing the
// writes ~350ms apart made all three submit reliably in a real Claude session.
//
// Queues are PER TERMINAL: a dispatch to lane B never waits on lane A.

import { stripControlChars } from '../../shared/control-chars'
import type { GateRefusal, SubmitWriteResult } from '../../shared/types'
import { hasUnsentInput, clearUnsentInput, markStranded } from './lane-keystrokes'

/** Wrap text as a bracketed paste + CR — the "submit this message" byte sequence.
 *
 *  The text is stripped of control characters first (shared/control-chars). A message that
 *  carries its own `ESC[201~` would otherwise end the paste early and type the rest as keys into
 *  the lane: security audit 2026-10-01, H2. */
export function submitSequence(text: string): string {
  return `\x1b[200~${stripControlChars(text)}\x1b[201~\r`
}

/** A TYPED line — what a slash command needs, and the opposite of the paste above.
 *
 *  Claude Code treats a line as a slash command only when it was typed. Wrapped in the
 *  bracketed-paste sequence, `/effort high` arrives as a message that reads "/effort high" and
 *  the lane's effort silently never changes. See `lib/lane-tuning`, which owns the commands. */
export function typedSequence(text: string): string {
  return `${text}\r`
}

/** Clear a lane's composer — the bytes, as a pure function so they can be asserted.
 *
 *  WHY IT EXISTS: `retryDispatch` re-delivers a whole message, and if the original paste is still
 *  sitting unsubmitted in the composer the new one APPENDS to it — the lane then reads the task
 *  twice, concatenated. Clearing first removes the duplication.
 *
 *  THE BYTES, and why these three:
 *    `\x05` Ctrl+E  move to end of line   — so the kill below is not cursor-dependent
 *    `\x15` Ctrl+U  delete to line start  — readline's kill-to-start; the line is now empty
 *    `\x7f` DEL     backspace             — at column 0 this joins to the line above
 *  repeated per line, walking a multi-line paste upward one line at a time.
 *
 *  CHOSEN TO BE HARMLESS WHEN UNBOUND, which matters more than elegance here: these go into a
 *  LIVE agent's pty. All three are no-ops on an empty composer, none submits anything, and none
 *  can interrupt a turn or end a session. That rules out the sequences a person would reach for
 *  first — `Esc` interrupts a running turn, `Ctrl+C` twice exits the lane, `Ctrl+D` exits on an
 *  empty line. A clear that occasionally fails to clear is recoverable; one that kills a lane
 *  mid-turn is not.
 *
 *  BOUNDED BY WHAT WE PASTED, not by a guess at what is there now: the caller passes the line
 *  count of the message it originally sent, so the walk covers exactly the text this app is
 *  responsible for. If a human has since typed MORE lines than that, the excess survives and the
 *  retry appends to it — strictly better than the unbounded alternative, which would eat input
 *  nobody asked us to touch.
 *
 *  ⚠ UNVERIFIED AGAINST A LIVE TUI. Claude Code's composer is Ink-based with its own key
 *  handling, and its bindings are not discoverable from the shipped binary (the keybinding table
 *  embedded there is Node's REPL, not the composer — `Ctrl+D — Exit if line empty` gives it away).
 *  These are the readline conventions and the safe-when-unbound property is what makes shipping
 *  them acceptable before that check. See the RESULT for the one-command way to settle it. */
export function clearComposerSequence(lines = 1): string {
  const n = Math.max(1, Math.min(lines, MAX_CLEAR_LINES))
  // First (deepest) line, then walk up: join, clear, join, clear…
  return '\x05\x15' + '\x7f\x05\x15'.repeat(n - 1)
}

/** Ceiling on the walk. A pasted brief can be long, but every step is a write into a live pty and
 *  an unbounded loop driven by a stored string's line count is a denial-of-service on the lane if
 *  that string is ever wrong. 200 covers every real dispatch (the longest in the store is far
 *  under it) and bounds the damage if it is not. */
export const MAX_CLEAR_LINES = 200

/** How many lines a message occupies in the composer — the argument for the walk above. */
export function composerLines(text: string): number {
  return text.split('\n').length
}

/** Minimum gap between two submissions to the SAME terminal. 350ms was the smallest
 *  spacing that reliably submitted a 3-message burst in a live session; the cost of
 *  being generous here is only latency on bursts, while being too tight silently
 *  merges tasks. */
export const SUBMIT_GAP_MS = 350

/** Delay before the follow-up bare CR sent after every submission. Even with the gap,
 *  a single CR can still be swallowed when the TUI is busy (mid-commit or redrawing a
 *  running turn) — the task then sits in the composer as a draft and the lane looks
 *  "stuck": dispatched, but no turn ever starts. A lone CR after the commit window
 *  submits a stranded draft, and is a no-op on an empty composer, so re-firing it
 *  unconditionally is safe. (Narrow caveat: a human typing into that same lane within
 *  this window could have a partial message submitted — dispatch targets are almost
 *  always unattended, and losing dispatched tasks is the worse failure.) */
export const SUBMIT_NUDGE_MS = 800

/** Extra nudge delay per 1000 characters of message.
 *
 *  The 800ms floor was measured with SHORT strings ("Reply with exactly: ALPHA") and is a
 *  guess at how long the TUI needs to commit a paste. That cost is NOT constant: committing
 *  a paste means parsing it and re-rendering a composer that now wraps over N rows, so it
 *  grows with the message. Delivery does not — measured through a real pty, `write_all` of
 *  the whole submit sequence returns in ≤0.3ms at every size from 200 to 8000 chars (the
 *  kernel takes the entire payload; it never blocks), so every length-dependent millisecond
 *  is on the TUI's side of the wire.
 *
 *  When the fixed 800ms nudge lands INSIDE that window, the CR is read as input against a
 *  half-applied paste: the prefix submits as its own (truncated) turn and the remainder
 *  lands in the freshly-cleared composer behind the newline the CR left — which is exactly
 *  the reported artifact, an empty first line with the tail of the message on the second.
 *  See submit-queue.test.ts, which reproduces it against a model of that race.
 *
 *  1.5ms/char is deliberately generous: over-waiting only delays the RESCUE CR (a no-op when
 *  the message already went through), while under-waiting splits the message. */
export const SUBMIT_NUDGE_PER_1K_MS = 1500

/** Ceiling on the scaled nudge. Past this the rescue is simply late; a message long enough
 *  to hit the cap (~3.5k chars) is better served by the closed-loop delivery confirmation
 *  below, which this constant used to be the only stand-in for. */
export const SUBMIT_NUDGE_MAX_MS = 6000

/** How often the wait re-asks whether the turn has started.
 *
 *  The tailer polls the JSONL at 1s, so that is the floor on how fast a confirmation can
 *  possibly arrive; this is finer than the floor only so the wait ENDS promptly once it does. */
export const CONFIRM_POLL_MS = 250

/** How long a submission holds its lane's chain waiting for its turn before the next one goes in.
 *
 *  The rescue CR this once timed was removed on 2026-12-07 (see `submit`); the wait stays, so a
 *  second paste never lands on a first one the TUI is still committing. The history below is why
 *  the number is this large.
 *
 *  Deliberately far larger than any nudge constant above, and that is the whole trade the closed
 *  loop buys. An open-loop timer has to be small enough to rescue promptly AND large enough never
 *  to interrupt a commit — and no constant satisfies both, because commit time is set by machine
 *  load rather than by anything we can see. Once a confirmation ends the wait early, the common
 *  case stops depending on this number at all, so it can be sized for the only thing that still
 *  matters: never being early. Being late costs nothing (the CR is a no-op on an empty composer,
 *  and a stranded draft submitted thirty seconds late is still submitted); being early corrupts.
 *
 *  30s is ~27× the commit time behind the reported failure (>1.1s for 203 chars at load 4.0). It
 *  is reached in exactly one situation: nothing ever confirms — an untracked `local-` session with
 *  no transcript to watch. That degrades to the old open-loop behaviour, which is the honest
 *  floor: with no observation available there is no way to tell a slow commit from a swallowed
 *  CR, and the only choice left is how long to wait before guessing. */
export const RESCUE_AFTER_MS = 30_000

/** When to give up waiting and send the rescue.
 *
 *  Two regimes, and the difference is whether an observation is even available:
 *
 *  · `observable` — something is tailing this terminal's transcript, so a turn WILL be seen
 *    whenever it happens. The wait can be long because it almost never runs to completion:
 *    confirmation ends it, usually within the tailer's 1s poll.
 *  · not observable — no transcript to watch (a pty whose JSONL does not exist yet). There is
 *    nothing to wait FOR, so waiting 30s would just stall the lane for half a minute per
 *    message. Falls back to exactly today's open-loop timing: no better, but no worse either,
 *    and the honest answer when the loop cannot be closed.
 *
 *  Either way a very long paste keeps the extra grace `nudgeDelayFor` computes — the length term
 *  was never WRONG, it was just never the dominant one. */
export function rescueDelayFor(text: string, floorMs: number = SUBMIT_NUDGE_MS, observable = true): number {
  const open = nudgeDelayFor(text, floorMs)
  return observable ? Math.max(RESCUE_AFTER_MS, open) : open
}

/** How long to keep watching after the rescue CR before declaring a submission undelivered.
 *  Generous: this is the last word on a dispatch, and calling one lost when it merely started
 *  slowly would be worse than saying nothing — the whole point is that the report is true. */
export const CONFIRM_WINDOW_MS = 4000

/** How often the verdict re-asks whether the target lane is still mid-turn. Matched to the
 *  tailer's 1s poll: asking faster cannot learn anything sooner. */
export const BUSY_RECHECK_MS = 1000

/** How often a submission held on a person's draft re-asks whether the draft is gone.
 *
 *  The draft flag changes on a keydown in the same renderer, so this only bounds how long after
 *  Enter or Ctrl+C the held message goes out. A quarter second is under the 350 ms gap that
 *  follows it anyway. */
export const DRAFT_POLL_MS = 250

/** How often a write held on a lane's prompt or dialog (`blocked`) re-asks whether it closed. The
 *  flag changes on a session update, which the tailer sends at most once a second. */
export const DIALOG_POLL_MS = 250

/** How long a lane must read typeable after a hold before Operator writes to it again (review H2).
 *
 *  A turn with two tool calls that both need approval shows two prompts, and Claude Code's
 *  descriptor reads `busy` for about 80 ms between them. The tailer reads it once a second, so one
 *  "not waiting" read can fall in that gap; lifting the hold on it typed into the second prompt.
 *  1.5 s is more than one tick, so the second prompt's update arrives before the hold lifts. Main
 *  applies the same period at the write (electron/src/main/write-gate.ts `WAITING_SETTLE_MS`). */
export const DIALOG_SETTLE_MS = 1500

/** How long to wait before the watchdog CR for a message of this length. */
export function nudgeDelayFor(text: string, floorMs: number = SUBMIT_NUDGE_MS): number {
  return Math.min(SUBMIT_NUDGE_MAX_MS, floorMs + Math.round((text.length / 1000) * SUBMIT_NUDGE_PER_1K_MS))
}

/** Main's answer was a refusal carrying its reason (`SubmitWriteResult`). */
const isHeld = (r: unknown): r is { held: GateRefusal } =>
  !!r && typeof r === 'object' && typeof (r as { held?: unknown }).held === 'string'

export interface SubmitQueueDeps {
  /** Write Operator's bytes into the lane. The app's queue goes through main's gate
   *  (`terminalSubmitWrite`, electron/src/main/write-gate.ts), which answers `held` when the lane
   *  shows a prompt, question or dialog: nothing was written, and the queue keeps the write and asks
   *  again. Anything else, including no answer (a test's fake pty), counts as written: typed
   *  `unknown` so a fake can return whatever its push returns. `ledgerKey` is the submission's ledger
   *  key (`SubmissionLedger`), for main to settle at the write (review 2 N4). */
  write: (id: string, data: string, ledgerKey?: string) => SubmitWriteResult | Promise<SubmitWriteResult> | unknown
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** The loop's last step: this submission was never seen to become a turn, even after the
   *  rescue CR. Fires ONCE per submission and never retries on its own — a dispatch that
   *  re-sends itself unattended is how you get the same work done twice. The caller's job is to
   *  make it visible; see DashboardView, which marks the DispatchRecord `undelivered`. */
  onUndelivered?: (id: string, text: string) => void
  /** Called when a submission is ENQUEUED, before anything is written: the lane is about to get
   *  a prompt. DashboardView cancels a `worktree_done` release here, so a lane that is being
   *  handed work is never retired in the gap before its transcript shows the turn. */
  onSubmit?: (id: string, text: string) => void
  /** Whether a person has typed into this lane's composer and not sent it (lib/lane-keystrokes).
   *  A submission waits while it is true; see `submit`. Injected so the queue stays testable
   *  against a fake pty. Absent reads as "no draft", which is the queue's behaviour before
   *  2026-10-24. */
  hasUnsentInput?: (id: string) => boolean
  /** A submission ended unconfirmed (its verdict, `onUndelivered`) and its paste may still be in the
   *  composer (review 2 N3). The app flags the lane as holding a draft (lib/lane-keystrokes
   *  `markStranded`), so `hasUnsentInput` holds what follows instead of pasting it after the stranded
   *  text, where its Return would submit both as one turn. `at` is the write time. Not called when
   *  main answered `gone`: there is no composer left. */
  markUnsentInput?: (id: string, text: string, at: number) => void
  /** The draft was sent: a forced delivery (`deliverNow`) pasted into it and its CR submitted the
   *  whole composer. Called so the flag does not hold the next message for a draft that is gone. */
  clearUnsentInput?: (id: string) => void
  /** Where every submission not written yet is recorded, so a renderer crash or reload does not
   *  lose it (review F1). DashboardView sends these to main; see `SubmissionLedger`. */
  ledger?: SubmissionLedger
  /** Hold a terminal's writes until `blocked` has been told its state once (review H1). The app's
   *  queue sets it: after a renderer reload a lane already at a prompt sends no session update, so a
   *  lane nobody has described yet must read as held, not as free. Absent in tests of other rules. */
  holdUntilKnown?: boolean
}

/** The submissions a lane is still owed, as the queue tells them to whoever keeps them outside the
 *  renderer. `key` is unique per submission across reloads.
 *
 *  `owe` at the enqueue, `settle` once it is written (main also settles it at the write itself, from
 *  the key the write carries, review 2 N4: a renderer that dies before its settle arrives does not
 *  leave it owed, to be typed twice), handed to a divert, dropped by a failed
 *  write or refused by its `onlyIf`. `held` when the lane's draft starts holding it (`on`) and
 *  again at its settle (`off`), so a dispatch record can read `held` while it waits. */
export interface SubmissionLedger {
  /** `opts` are the submission's own, for the fields a re-submission after a reload needs. */
  owe(id: string, key: string, text: string, opts?: SubmitOptions): void
  settle(id: string, key: string): void
  /** `why`, on `on`: the person's unsent text (`draft`), or a prompt, question or dialog in the lane
   *  or a state not known yet (`prompt`, review M3). */
  held(id: string, key: string, text: string, on: boolean, why?: HoldReason): void
}

/** What a held submission waits on (`SubmissionLedger.held`). */
export type HoldReason = 'draft' | 'prompt'

/** Options for one `submit`. */
export interface SubmitOptions {
  /** Image paths pasted right before the text, in the same step and after any hold, so the two land
   *  in one prompt (the Preview's annotations, review F7). */
  images?: readonly string[]
  /** Asked right before the write, after any hold and the gap. `held` says whether the person's
   *  draft held this submission. False writes nothing, and `submit` resolves false. For a line
   *  that must only go into an idle lane (the announce pass, review F6): a person's Enter that
   *  released the hold has just started a turn that the session state does not show yet. */
  onlyIf?: (held: boolean) => boolean
  /** The reports an announce-pass line announces. The queue only hands them to the ledger, so a
   *  re-submission after a reload can mark them delivered (review S3, 2026-10-25). */
  reports?: readonly number[]
  /** Its dispatch record already reads `held`: a message re-submitted after a reload that the old
   *  queue held. Its settle turns the record back, as for one this queue held (review S5). */
  held?: boolean
}

export interface SubmitQueue {
  /** Enqueue a message for `id`; resolves once it has been written (true), or once it is known it
   *  will not be (false: refused by `onlyIf`, or the write failed). A divert counts as written. */
  submit(id: string, text: string, opts?: SubmitOptions): Promise<boolean>
  /** Paste image PATHS into the lane's composer, ordered with the submissions around it and with no
   *  Return, so the `submit` that follows goes out as one prompt carrying the images. Claude Code
   *  turns a pasted image path into an `[Image #N]` attachment only when it arrives as a paste of
   *  the path itself (see lib/paste-image `bracketedPaste`). */
  attachImages(id: string, paths: readonly string[]): Promise<void>
  /** A TYPED line, in the SAME per-terminal chain as `submit`.
   *
   *  Same chain because that is the whole point: the toolbar's `/model` and `/effort` writes used
   *  to go straight to `terminalWrite`, so a chip pressed while a dispatch paste was mid-flight
   *  could interleave a bare CR into it — which submits the half-pasted prompt. Chaining makes
   *  the two orderable.
   *
   *  NO NUDGE AND NO RESCUE, unlike `submit`. Those exist because a long paste can fail to
   *  commit, and the rescue is itself a keystroke; a slash command is one short line that either
   *  lands or does not, and a rescue CR fired after it would be a bare Return into whatever the
   *  lane shows next.
   *
   *  NOT OVER A DRAFT (review F8): typed after the person's text, its CR submits `their text/effort
   *  high` as a prompt and the command never runs. Resolves false then, with nothing written, so
   *  the toolbar does not record a change the lane never made. */
  submitTyped(id: string, text: string): Promise<boolean>
  /** Clear a lane's composer, in the SAME per-terminal chain as `submit`. Chained rather than
   *  written directly so a clear can never overtake — or be overtaken by — a submission already
   *  queued for that lane, which would clear the wrong text. */
  clearComposer(id: string, lines?: number): Promise<void>
  /** Paste `text` into the composer with NO Return, in the same per-terminal chain as `submit`.
   *
   *  For text a person typed that is theirs to send: the keys held at a suspended lane's pane
   *  (lib/idle-suspend `HeldKeys`, review N3). Chained, so it lands after a submission already
   *  queued for the lane instead of in front of it, where that submission's Return would have sent
   *  the person's text along with it. No confirmation window: there is no turn to wait for.
   *
   *  `onWrite` runs at the write, not at the enqueue (review F3): the held keys mark the lane's
   *  draft with it, and a draft marked earlier held the submissions queued ahead of this text, which
   *  then waited behind them forever. */
  draft(id: string, text: string, onWrite?: () => void): Promise<void>
  /** Hand every submission for `id` that is not written yet to `to` instead of writing it, from
   *  now on; `undefined` ends that.
   *
   *  For a lane whose pty is being ended in place to suspend it (lib/idle-suspend, review N1): a
   *  message queued for the old pty, or sent to it by a caller that read the tab a moment before it
   *  was suspended, is handed to the wake instead of being typed into a CLI that is being reaped.
   *  Checked right before the write, so a submission waiting out the gap is caught too. Only
   *  `submit`: a slash command, a clear or a draft into a dying pty loses nothing worth carrying.
   *
   *  Setting it wakes a submission parked on a prompt, a draft or main's refusal (review 2 N2): the
   *  restart of a lane stuck at a prompt sets it, and a message left waiting for that prompt to
   *  close would otherwise go to the old id once the divert is cleared. The new owner gets the
   *  submission's options too; it says so when it cannot carry them (`droppedByDivert`).
   *
   *  A `draft` it wakes writes nothing. That can be the person's own keys held at a suspended pane
   *  (lib/idle-suspend `typeHeldKeys`), so `onDraftDropped` is told its text, to say so. */
  divert(id: string, to: ((text: string, opts?: SubmitOptions) => void) | undefined, onDraftDropped?: (text: string) => void): void
  /** Disarm any watchdog CR still pending for THIS terminal.
   *
   *  Interrupting has to call this. Claude Code restores the draft text into the composer
   *  when it is interrupted, so a nudge that fires afterwards submits that restored draft and
   *  the agent starts the same work again — indistinguishable from "stop did nothing". The
   *  window used to be a fixed 800ms; length scaling widened it to as much as 6s, so the
   *  race went from narrow to routine on exactly the long prompts dispatch sends.
   *
   *  A HUMAN TYPING INTO THE LANE has to call it too, and that is the worse failure of the
   *  two: their half-written line is sitting in the same TUI composer the rescue CR submits,
   *  and the CR cannot tell a stranded dispatch from a person mid-sentence. It submits what
   *  is there — the agent then acts on a truncated instruction, which is worse than losing
   *  the text. The window is the full `RESCUE_AFTER_MS` on any observed terminal, so every
   *  dispatch used to open 30 seconds in which anything typed could be sent.
   *
   *  `reason` decides whether the disarmed submission is REPORTED. Stopping is deliberate, so
   *  there is nothing to report; typing is not a decision about the dispatch at all, and
   *  suppressing its CR may leave it stranded as a draft forever — that has to surface
   *  through `onUndelivered` rather than vanish.
   *
   *  Per terminal, like the queues themselves: stopping lane A must not disarm lane B. */
  cancelNudge(id: string, reason?: 'interrupt' | 'typing'): void
  /** CLOSE THE LOOP: the transcript has recorded a real user turn on this terminal, so whatever
   *  we last wrote there actually committed.
   *
   *  This is what turns the watchdog from a guess into a check. Everything before it was
   *  open-loop — wait N milliseconds and fire a CR at a TUI whose pace we can only estimate —
   *  and the estimate being wrong in either direction has its own bug: too early splits a long
   *  paste in half, too late leaves the task sitting in the composer. With a confirmation the
   *  timer stops being the decision and becomes only a deadline.
   *
   *  Called by whoever watches the transcript (DashboardView); the queue stays free of session
   *  shapes so it remains testable without one. */
  confirm(id: string): void
  /** What this terminal is currently waiting to have confirmed, and when we wrote it.
   *
   *  Exists so the watcher needs no cooperation from the fourteen call sites that submit: the
   *  queue already knows what it sent, and asking it beats threading a registry through every
   *  dispatch path. `at` is the write time, which is what lets the watcher ignore turns older
   *  than the submission — otherwise re-dispatching the same sentence would confirm itself
   *  against the previous send's turn. */
  /** Mark this terminal's turns as OBSERVABLE — its transcript is being tailed, so a
   *  confirmation will arrive whenever the turn does.
   *
   *  Sticky, and set by the same watcher that calls `confirm`. Without it the queue cannot tell
   *  "no turn yet" from "no way to ever see a turn", and would spend the full rescue horizon
   *  waiting on a terminal nobody is watching — half a minute of dead air per message on a pty
   *  whose transcript does not exist yet. */
  observable(id: string): void
  /** Whether this lane is MID-TURN right now — told by the same watcher that calls `confirm`,
   *  from the session's phase.
   *
   *  It is not a confirmation and must never be read as one: a lane is routinely already
   *  running when a dispatch is typed into it, so "busy" says nothing about whether OUR message
   *  landed. What it settles is the opposite question — whether the absence of a confirmation
   *  means anything yet. A working lane has not reached the boundary at which a queued prompt
   *  becomes visible, so declaring the message lost there is a guess, and it was a wrong one:
   *  every stacked "never started the task it was sent" toast in the 2026-08-06 report came
   *  from a lane that was working at the time and did the work afterwards.
   *
   *  Reporting is therefore deferred while this is true — and only while it is true. A lane that
   *  goes idle with no turn and nothing queued still gets named; see the verdict window. */
  busy(id: string, busy: boolean): void
  /** Whether the lane shows something that takes the keys: a permission prompt (`approval`), a
   *  dialog, or a phase this app does not know (lib/comms `holdsTyping`). Told by the same watcher.
   *
   *  NOTHING IS WRITTEN WHILE IT IS TRUE, unlike `busy`. A running lane takes a pasted message
   *  into its queue; a permission prompt takes the paste's Return as its answer, and its
   *  highlighted option is "Yes". `submit`, `attachImages`, `draft` and `clearComposer` wait for it
   *  to clear, in order, with no timeout; `submitTyped` refuses. Operator
   *  never answers the prompt: the person does, in the pane.
   *
   *  With `holdUntilKnown`, a terminal this was never called for is held as if blocked. A hold
   *  lifts only after the lane has read typeable for `DIALOG_SETTLE_MS`. */
  blocked(id: string, blocked: boolean): void
  /** How many submissions are waiting because the lane is `blocked`, its state is not known yet, or
   *  main refused the last write: `unwritten` while the chain is held on it, else 0. `onHoldChange`
   *  fires when it may have changed. */
  heldForDialog(id: string): number
  /** Main is refusing this lane's writes (`put`): since when, and the reason it gave (review F1).
   *  Undefined once a write goes through. `onHoldChange` fires when it changes. */
  mainHold(id: string): { since: number; reason?: GateRefusal } | undefined
  pending(id: string): { text: string; at: number } | undefined
  /** How many `submit`s for `id` are queued and not written yet, held or not.
   *
   *  `pending` starts at the write, so a message waiting on a draft (or on the gap) is not in it.
   *  Retire, restart and suspend read both: a lane with a message still owed to it is not idle. */
  unwritten(id: string): number
  /** How many messages are waiting on the person's draft in this lane: `unwritten` while the
   *  chain is held on it, else 0. What the pane's "N messages waiting" shows. */
  heldForDraft(id: string): number
  /** Deliver the message at the head of the hold now, the person's choice: it pastes into the
   *  draft and its CR sends both. Only that one (review F2): the next waits on a draft again, so a
   *  line the person starts typing right after is not merged with message 2. */
  deliverNow(id: string): void
  /** Called whenever `heldForDraft` may have changed, for any terminal. Returns the unsubscribe. */
  onHoldChange(fn: () => void): () => void
  /** Await every outstanding delivery VERDICT (not the writes — `submit` already resolves on
   *  those). The confirmation window runs detached so it can't hold up the next dispatch, which
   *  leaves tests with nothing to await; this is that handle. */
  idle(): Promise<void>
}

export function createSubmitQueue(deps: SubmitQueueDeps, gapMs: number = SUBMIT_GAP_MS, nudgeMs: number = SUBMIT_NUDGE_MS): SubmitQueue {
  const now = deps.now ?? (() => Date.now())
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  // Per-terminal promise chain + the last write time on that terminal.
  const chains = new Map<string, Promise<unknown>>()
  const lastAt = new Map<string, number>()
  // Bumped by cancelNudge. A nudge captures the value before its wait and only fires if it
  // still matches — so a cancel during the wait disarms it without needing a timer handle.
  const nudgeGen = new Map<string, number>()
  // Why the last cancel happened. Read only on the cancelled branch, to decide between
  // "deliberate, say nothing" and "a human walked in, so this dispatch is now in limbo".
  const cancelReason = new Map<string, 'interrupt' | 'typing'>()
  // Bumped by confirm(), read the same way: a submission captures it before writing and
  // compares afterwards, so "was this confirmed?" is a counter comparison rather than a
  // subscription the queue would have to own and tear down.
  const confirmGen = new Map<string, number>()
  // What each terminal is waiting on. Set at the write, cleared the moment the submission is
  // settled either way — a stale entry here would have the watcher confirming a message whose
  // window closed long ago.
  const awaiting = new Map<string, { text: string; at: number }>()
  // Terminals whose transcript is being tailed — see `observable`.
  const watched = new Set<string>()
  // Terminals currently mid-turn — see `busy`. Read only by the verdict window.
  const working = new Set<string>()
  // Terminals showing a prompt or dialog that takes the keys — see `blocked`.
  const dialogs = new Set<string>()
  // Terminals whose state `blocked` has been told at least once — see `holdUntilKnown`.
  const known = new Set<string>()
  // When each terminal's last hold was lifted — see `DIALOG_SETTLE_MS`.
  const clearedAt = new Map<string, number>()
  // Terminals whose submissions go elsewhere — see `divert`.
  const diverted = new Map<string, (text: string, opts?: SubmitOptions) => void>()
  // Told the text of a draft a divert stopped — see `divert`.
  const draftDropped = new Map<string, (text: string) => void>()
  // Waits in progress per terminal that a divert ends early — see `nap`.
  const wakers = new Map<string, Set<() => void>>()
  /** Sleep `ms`, or less if `divert` is set for `id` meanwhile. */
  const nap = (id: string, ms: number) => new Promise<void>((resolve) => {
    let set = wakers.get(id)
    if (!set) { set = new Set(); wakers.set(id, set) }
    const s = set
    const done = () => { s.delete(done); if (!s.size && wakers.get(id) === s) wakers.delete(id); resolve() }
    s.add(done)
    void sleep(ms).then(done)
  })
  /** Must Operator's writes to `id` wait? A prompt or dialog, a hold lifted less than
   *  `DIALOG_SETTLE_MS` ago, or (`holdUntilKnown`) no state yet. */
  const holds = (id: string) => {
    if (dialogs.has(id) || (!!deps.holdUntilKnown && !known.has(id))) return true
    const at = clearedAt.get(id)
    if (at === undefined) return false
    if (now() - at < DIALOG_SETTLE_MS) return true
    clearedAt.delete(id)
    return false
  }
  // Terminals whose chain is waiting on `dialogs` right now — see `heldForDialog`.
  const dialogHeld = new Set<string>()
  /** A dialog hold began or ended on `id`: its submissions read `held`, and the pane's notice redraws
   *  (review M3). Assigned below, once the ledger and listeners exist. */
  let dialogHoldChanged: (id: string, on: boolean) => void = () => {}
  /** Wait, in the chain, until `id` no longer shows a prompt or dialog, or its writes are diverted
   *  (a restart or wake is taking over). Every caller then checks `diverted`: a submission is handed
   *  over, the other writes are dropped, since they were for the composer that is going away. All of
   *  them wake on the divert, so nothing parked at the head of the chain keeps the submissions behind
   *  it from moving (review F2). */
  const untilTypeable = async (id: string) => {
    const waits = () => holds(id) && !diverted.has(id)
    if (!waits()) return
    dialogHeld.add(id)
    dialogHoldChanged(id, true)
    try { while (waits()) await nap(id, DIALOG_POLL_MS) } finally { dialogHeld.delete(id); dialogHoldChanged(id, false) }
    // The person's answer is the last thing that touched the pane, so the gap runs from it.
    lastAt.set(id, now())
  }
  // Terminals whose last write main refused, until one goes through — see `heldInMain`. With when
  // the refusals began and the last reason main gave (review F1).
  const mainHeld = new Map<string, { since: number; reason?: GateRefusal }>()
  /** One write through main's gate. False when main refused it (`held`): nothing reached the pty.
   *  `gone` when the pty had ended: nothing was written, and there is nothing to wait for. */
  const put = async (id: string, data: string, key?: string): Promise<false | 'written' | 'gone'> => {
    const r = await deps.write(id, data, key)
    if (r === 'held' || isHeld(r)) return refused(id, isHeld(r) ? r.held : undefined)
    if (mainHeld.delete(id)) dialogHoldChanged(id, false)
    return r === 'gone' ? 'gone' : 'written'
  }
  const refused = (id: string, reason?: GateRefusal): false => {
    const was = mainHeld.get(id)
    if (!was) { mainHeld.set(id, { since: now(), reason }); dialogHoldChanged(id, true) }
    else if (was.reason !== reason) { mainHeld.set(id, { since: was.since, reason }); holdChanged() }
    return false
  }
  /** Main refused a write: the lane shows a prompt the session updates have not reported yet, or its
   *  state cannot be read. Wait one poll, counted as held on a dialog (`heldForDialog`) until a write
   *  goes through, then the caller asks again. */
  const heldInMain = async (id: string) => {
    if (!mainHeld.has(id)) refused(id)
    await nap(id, DIALOG_POLL_MS)
    lastAt.set(id, now())
  }
  // Detached confirmation windows still in flight — see `idle`.
  const watches = new Set<Promise<void>>()
  const hasDraft = deps.hasUnsentInput ?? (() => false)
  // Per terminal: how many `submit`s were enqueued (each takes the next number), how many of
  // those are not written yet, the highest number `deliverNow` released, and whether the chain is
  // waiting on a draft right now.
  const enqueued = new Map<string, number>()
  const unwrittenCount = new Map<string, number>()
  const forced = new Map<string, number>()
  // The seq of the submission whose turn it is (the one at the hold), per terminal.
  const headSeq = new Map<string, number>()
  // Submissions not written yet, per terminal, in order: for the ledger's held marks.
  const owed = new Map<string, { key: string; text: string; held: boolean }[]>()
  const ledger = deps.ledger
  const instance = Math.random().toString(36).slice(2, 10)
  const markHeld = (id: string, why: HoldReason = 'draft') => {
    for (const e of owed.get(id) ?? []) {
      if (e.held) continue
      e.held = true
      try { ledger?.held(id, e.key, e.text, true, why) } catch { /* the ledger must never break the queue */ }
    }
  }
  const holding = new Set<string>()
  const holdListeners = new Set<() => void>()
  const holdChanged = () => {
    for (const fn of holdListeners) { try { fn() } catch { /* a listener must never break the queue */ } }
  }
  const setHolding = (id: string, on: boolean) => {
    if (on === holding.has(id)) return
    if (on) { holding.add(id); markHeld(id) }
    else holding.delete(id)
    holdChanged()
  }
  const onDialog = (id: string) => dialogHeld.has(id) || mainHeld.has(id)
  dialogHoldChanged = (id, on) => {
    if (on) markHeld(id, 'prompt')
    holdChanged()
  }

  return {
    attachImages(id, paths) {
      const prev = chains.get(id) ?? Promise.resolve()
      const next = prev.then(async () => {
        if (!paths.length) return
        for (;;) {
          await untilTypeable(id)
          if (diverted.has(id)) return
          // Stripped for the same reason as `submitSequence`: a path is text from outside the app.
          if (await put(id, `\x1b[200~${stripControlChars(paths.join(' '))}\x1b[201~`)) return
          await heldInMain(id)
        }
      })
      chains.set(id, next.catch(() => {}))
      return next
    },
    clearComposer(id, lines = 1) {
      const prev = chains.get(id) ?? Promise.resolve()
      // No gap wait and no confirmation window: this writes no CR, so there is no turn to wait
      // for and nothing to rescue. It only has to be ORDERED with respect to the submissions
      // around it.
      //
      // NEVER OVER A DRAFT. The walk assumes the composer holds only what this app pasted. With a
      // person's text in it, it deletes up to `lines` lines of theirs (2026-10-24 report, retry
      // variant). Checked when its turn in the chain comes, which is when the composer is read.
      const next = prev.then(async () => {
        for (;;) {
          await untilTypeable(id)
          if (diverted.has(id) || hasDraft(id)) return
          if (await put(id, clearComposerSequence(lines))) return
          await heldInMain(id)
        }
      })
      chains.set(id, next.catch(() => {}))
      return next
    },
    draft(id, text, onWrite) {
      const prev = chains.get(id) ?? Promise.resolve()
      const next = prev.then(async () => {
        if (!text) return
        for (;;) {
          await untilTypeable(id)
          if (diverted.has(id)) { draftDropped.get(id)?.(text); return }
          if (await put(id, `\x1b[200~${stripControlChars(text)}\x1b[201~`)) break
          await heldInMain(id)
        }
        onWrite?.()
      })
      chains.set(id, next.catch(() => {}))
      return next
    },
    divert(id, to, onDraftDropped) {
      if (!to) { diverted.delete(id); draftDropped.delete(id); return }
      diverted.set(id, to)
      if (onDraftDropped) draftDropped.set(id, onDraftDropped)
      else draftDropped.delete(id)
      for (const wake of [...(wakers.get(id) ?? [])]) wake()
    },
    submitTyped(id, text) {
      const prev = chains.get(id) ?? Promise.resolve()
      const next = prev.then(async () => {
        const last = lastAt.get(id)
        if (last !== undefined) {
          const since = now() - last
          if (since < gapMs) await sleep(gapMs - since)
        }
        // A slash command typed into a prompt is an answer to it: refused, like over a draft.
        if (hasDraft(id) || holds(id)) return false
        // Refused by main too: the lane shows a prompt the session updates have not reported yet.
        if (!(await put(id, typedSequence(text)))) return false
        lastAt.set(id, now())
        return true
      })
      chains.set(id, next.catch(() => {}))
      return next
    },

    submit(id, text, opts) {
      try { deps.onSubmit?.(id, text) } catch { /* a listener must never block a submission */ }
      const seq = (enqueued.get(id) ?? 0) + 1
      enqueued.set(id, seq)
      unwrittenCount.set(id, (unwrittenCount.get(id) ?? 0) + 1)
      const entry = { key: `${instance}-${id}-${seq}`, text, held: !!opts?.held }
      owed.set(id, [...(owed.get(id) ?? []), entry])
      try { ledger?.owe(id, entry.key, text, opts) } catch { /* the ledger must never break the queue */ }
      if (holding.has(id)) { markHeld(id); holdChanged() }
      else if (onDialog(id)) { markHeld(id, 'prompt'); holdChanged() }
      let settled = false
      // Written, diverted, refused or failed: this submission is no longer owed to the lane.
      const written = () => {
        if (settled) return
        settled = true
        const n = (unwrittenCount.get(id) ?? 1) - 1
        if (n > 0) unwrittenCount.set(id, n)
        else unwrittenCount.delete(id)
        const left = (owed.get(id) ?? []).filter((e) => e !== entry)
        if (left.length) owed.set(id, left)
        else owed.delete(id)
        try {
          if (entry.held) ledger?.held(id, entry.key, text, false)
          ledger?.settle(id, entry.key)
        } catch { /* the ledger must never break the queue */ }
        if (headSeq.get(id) === seq) headSeq.delete(id)
        if (holding.has(id) || onDialog(id)) holdChanged()
      }
      // HELD ON A PERSON'S DRAFT (2026-10-24). The paste lands at the cursor in the TUI's composer
      // and the CR in the same write submits everything there, so a message typed into a lane
      // where someone has half a sentence was merged into it and sent. Wait until the draft is
      // sent (Enter) or cleared (Ctrl+C), with no timeout: their text must never be merged, and a
      // late message is recoverable where a corrupted one is not. `deliverNow` is the way out.
      // Not while diverted: that message goes to a wake, not into this composer.
      const draftHolds = () => !diverted.has(id) && seq > (forced.get(id) ?? 0) && hasDraft(id)
      // HELD ON A PROMPT OR DIALOG (`blocked`). Not released by `deliverNow`: that forces past the
      // person's draft, and nothing may force past a prompt.
      const dialogHolds = () => !diverted.has(id) && holds(id)
      // Set once the bytes are written (or handed to a divert): a failure after that is not a lost
      // message, one before it is.
      let delivered = false
      const prev = chains.get(id) ?? Promise.resolve()
      const next = prev
        .then(async () => {
          headSeq.set(id, seq)
          let wasHeld = false
          let gen = 0
          let seen = 0
          let intoDraft = false
          let wentNowhere = false
          // MAIN HAS THE LAST WORD (write-gate.ts): a write it refuses comes back here and waits
          // again, with every check above it asked afresh.
          for (;;) {
            // The whole chain waits here, so what is queued behind this message keeps its order, and
            // the gap still separates each write. Asked again after the gap: a person can start
            // typing during it.
            for (;;) {
              if (draftHolds()) {
                wasHeld = true
                setHolding(id, true)
                while (draftHolds()) await nap(id, DRAFT_POLL_MS)
                setHolding(id, false)
                // Their Enter is the last thing that touched the composer, so the gap runs from it.
                lastAt.set(id, now())
              }
              if (dialogHolds()) await untilTypeable(id)
              // Diverted: nothing is typed into this lane, so there is no gap to keep.
              if (diverted.has(id)) break
              const last = lastAt.get(id)
              if (last !== undefined) {
                const since = now() - last
                if (since < gapMs) await sleep(gapMs - since)
              }
              // Asked again after the gap: a prompt can open during it.
              if (!draftHolds() && !dialogHolds()) break
            }
            // Everything below is timed from the write, never from the enqueue: a message that
            // waited ten minutes on a draft gets the same confirmation window as one sent at once.
            gen = nudgeGen.get(id) ?? 0
            // Captured BEFORE the write: a turn that started earlier (the lane was already busy
            // when we arrived) must not be read as confirmation of a message we hadn't sent yet.
            seen = confirmGen.get(id) ?? 0

            const away = diverted.get(id)
            if (away) {
              delivered = true
              written()
              try { away(text, opts) } catch { /* the new owner reports its own failures */ }
              return true
            }
            if (opts?.onlyIf && !opts.onlyIf(wasHeld)) { written(); return false }
            // Still a draft here only when `deliverNow` released this message over it.
            intoDraft = hasDraft(id)
            // ONE WRITE for the images and the text, so main's gate passes or holds them together.
            const images = opts?.images?.length ? `\x1b[200~${stripControlChars(opts.images.join(' '))}\x1b[201~` : ''
            const put1 = await put(id, images + submitSequence(text), entry.key)
            if (put1) { wentNowhere = put1 === 'gone'; break }
            await heldInMain(id)
          }
          const cancelled = () => (nudgeGen.get(id) ?? 0) !== gen
          const confirmed = () => (confirmGen.get(id) ?? 0) !== seen
          delivered = true
          written()
          if (intoDraft) deps.clearUnsentInput?.(id)
          const writtenAt = now()
          awaiting.set(id, { text, at: writtenAt })
          // THE CLOSED LOOP. Wait for the turn to START — re-asking, not sleeping a guessed
          // interval and then firing blind. Three things fall out of polling rather than
          // sleeping, and all three were bugs:
          //
          //  · a message that commits SLOWLY is still delivered whole, because the wait ends on
          //    the turn rather than on a deadline. The deadline model was falsified by a 203-char
          //    dispatch splitting on a loaded machine: commit time tracks CPU contention, not
          //    length, so no constant could have been right;
          //  · a message that commits QUICKLY unblocks the queue immediately, so a burst is
          //    spaced by what actually happened rather than by SUBMIT_GAP_MS — which is a
          //    stronger guarantee against the original merge bug than the gap ever was;
          //  · and the rescue CR, which is itself a keystroke and the thing that halves a
          //    half-applied paste, is only ever sent once we know no turn started.
          /** The paste may still be in the composer: flag it, so what follows is not appended to it
           *  (review 2 N3). Only where a turn could have been seen: on a terminal nobody tails,
           *  silence says nothing, and every message would hold the next. */
          const strand = () => {
            if (wentNowhere || !watched.has(id)) return
            try { deps.markUnsentInput?.(id, text, writtenAt) } catch { /* never break the queue */ }
          }
          const deadline = writtenAt + rescueDelayFor(text, nudgeMs, watched.has(id))
          while (!confirmed() && !cancelled() && now() < deadline) {
            await sleep(Math.min(CONFIRM_POLL_MS, deadline - now()))
          }
          // DETACHED, deliberately. Waiting for the verdict inside the chain would make every
          // submission hold its terminal for the whole confirmation window, so a burst of
          // dispatches to one lane — the exact thing the coordinator's charter encourages —
          // would crawl out four seconds apart. The chain ends at the write, as it always did;
          // only the reporting outlives it.
          //
          // `ignoreCancel` is for the typing case: the cancel is what STARTED this watch, so
          // the usual "a cancel means the user settled it deliberately" reading is wrong here.
          // Only a real turn clears it.
          const watchDelivery = (ignoreCancel = false) => {
            const watch = (async () => {
              await sleep(CONFIRM_WINDOW_MS)
              // BUSY IS NOT LOST. The window above is sized for a lane that is free to answer;
              // a lane that is MID-TURN cannot produce the boundary at which a queued prompt
              // becomes a turn, so the same silence means nothing about it. Keep watching —
              // `confirm` still ends this the moment the transcript shows the message, and
              // that is now also true while the lane works, since an enqueue is recorded on
              // arrival. Unbounded on purpose: a lane working for an hour on the message we
              // sent is not a failure, and there is no length of that hour at which saying
              // "it never started" becomes true.
              let held = false
              while (!confirmed() && working.has(id)) {
                held = true
                await sleep(BUSY_RECHECK_MS)
              }
              // Going idle is not instant proof either — the turn still has to reach us through
              // the tailer's poll. Give a lane that just stopped working the same window as one
              // that was never busy, so the verdict is made on the same evidence.
              if (held && !confirmed()) await sleep(CONFIRM_WINDOW_MS)
              const lost = (ignoreCancel || !cancelled()) && !confirmed()
              // Only clear if this submission is still the one being awaited: a newer send on
              // the same terminal owns the slot now, and dropping its entry would blind the
              // watcher.
              if (awaiting.get(id)?.at === writtenAt) awaiting.delete(id)
              if (lost) { strand(); deps.onUndelivered?.(id, text) }
            })().catch(() => { /* reporting must never break the queue */ })
            watches.add(watch)
            void watch.finally(() => watches.delete(watch))
          }

          // CONFIRMED FIRST. Both can be true — a turn started and then the user typed — and
          // delivered beats disarmed: the message is on the record, so there is nothing to
          // rescue and nothing to report.
          if (confirmed()) { awaiting.delete(id); lastAt.set(id, now()); return true }
          // Disarmed mid-wait — the CR must NOT go out.
          if (cancelled()) {
            lastAt.set(id, now())
            // Stop is deliberate: the user settled this submission themselves.
            if (cancelReason.get(id) !== 'typing' || !deps.onUndelivered) { awaiting.delete(id); return true }
            // Typing is not. We suppressed the only thing that would have submitted a stranded
            // draft, so this dispatch may now sit in that composer forever — and silence would
            // make it look delivered. Give it the same window (no CR) and then say so if no
            // turn ever appears. The entry stays in `awaiting` on purpose: the transcript
            // watcher can still confirm it, which is what keeps the report honest when the
            // paste committed on its own a moment after the keystroke.
            watchDelivery(true)
            return true
          }
          lastAt.set(id, now())
          // NO RESCUE RETURN (removed 2026-12-07). A bare Return sent after an unconfirmed paste
          // answered whatever the lane showed by then: it approved a Bash permission prompt and a
          // plan (ExitPlanMode), picked the highlighted AskUserQuestion option and pressed Accept on
          // an MCP form. In every probe the paste was submitted, queued or consumed without it
          // (dev/results/typing-hold-probes-2026-12-07.md, section 2). A message that really is
          // stranded in the composer is reported undelivered below, and the person sends it.
          //
          // An idle lane that showed no turn for the whole wait most likely has the paste in its
          // composer now, and the chain is about to move on to the next message: flag it here, not
          // only at the verdict a few seconds later. A working lane may still take it into its queue,
          // so it waits for the verdict.
          if (!working.has(id)) strand()
          if (!deps.onUndelivered) { awaiting.delete(id); return true }
          watchDelivery()
          return true
        })
        // A failed write must not break ordering for everything queued behind it. It is reported
        // (review 2 N5): a rejected `terminalSubmitWrite` (main threw) wrote nothing, and settling it
        // without a word made the message vanish.
        .catch(() => {
          written()
          awaiting.delete(id)
          if (!delivered) { try { deps.onUndelivered?.(id, text) } catch { /* reporting must never break the queue */ } }
          return false
        })
      chains.set(id, next)
      return next
    },
    idle() {
      return Promise.all([...watches]).then(() => { /* verdicts only, not the writes */ })
    },
    cancelNudge(id, reason = 'interrupt') {
      nudgeGen.set(id, (nudgeGen.get(id) ?? 0) + 1)
      cancelReason.set(id, reason)
      // Stop is deliberate, so nothing about this submission is a failure worth reporting.
      // Typing keeps the entry: the submission is now in limbo rather than settled, and the
      // transcript watcher needs it to be able to confirm a paste that lands anyway.
      if (reason !== 'typing') awaiting.delete(id)
    },
    confirm(id) {
      confirmGen.set(id, (confirmGen.get(id) ?? 0) + 1)
      awaiting.delete(id)
    },
    observable(id) {
      watched.add(id)
    },
    busy(id, busy) {
      if (busy) working.add(id)
      else working.delete(id)
    },
    blocked(id, blocked) {
      known.add(id)
      if (blocked) { dialogs.add(id); clearedAt.delete(id) }
      else if (dialogs.delete(id)) clearedAt.set(id, now())
    },
    heldForDialog(id) {
      return dialogHeld.has(id) || mainHeld.has(id) ? unwrittenCount.get(id) ?? 0 : 0
    },
    mainHold(id) {
      const h = mainHeld.get(id)
      return h ? { ...h } : undefined
    },
    pending(id) {
      return awaiting.get(id)
    },
    unwritten(id) {
      return unwrittenCount.get(id) ?? 0
    },
    heldForDraft(id) {
      return holding.has(id) ? unwrittenCount.get(id) ?? 0 : 0
    },
    deliverNow(id) {
      // The head only. Nothing at the hold (the pill is drawn from `holding`): release nothing.
      const head = headSeq.get(id)
      if (head === undefined || !holding.has(id)) return
      forced.set(id, Math.max(forced.get(id) ?? 0, head))
      holdChanged()
    },
    onHoldChange(fn) {
      holdListeners.add(fn)
      return () => { holdListeners.delete(fn) }
    },
  }
}

/** What a diverted submission loses when its new owner takes only its text: a restart's resumed lane
 *  is sent the text alone, and a wake starts the CLI with it as the opening prompt (review 2 N2).
 *  A phrase for the note that says so ("2 images and its idle-lane check"), or undefined when
 *  nothing is lost. */
export function droppedByDivert(opts: SubmitOptions | undefined): string | undefined {
  const parts: string[] = []
  const n = opts?.images?.length ?? 0
  if (n) parts.push(n === 1 ? 'its image' : `its ${n} images`)
  if (opts?.onlyIf) parts.push('its idle-lane check')
  return parts.length ? parts.join(' and ') : undefined
}

/** Whether `id` is still owed a message: written and not yet confirmed (`pending`), or queued and
 *  not written yet (`unwritten`, which includes a message held on the person's draft). Retire,
 *  restart and suspend read this, so a lane is not ended with a message still on its way. */
export function owesSubmission(q: Pick<SubmitQueue, 'pending' | 'unwritten'>, id: string): boolean {
  return !!q.pending(id) || q.unwritten(id) > 0
}

/** Where the app-wide queue reports a lost submission. Installed by the view that owns the
 *  dispatch log (DashboardView) rather than imported by this module, which must not learn what a
 *  project or a dispatch record is — the queue's whole value is that it can be tested against a
 *  fake pty and nothing else. Absent until then, and absent is fine: the loop's first two steps
 *  (skip the CR when confirmed, fire it when not) work without anyone listening. */
let undeliveredHandler: ((id: string, text: string) => void) | undefined
export function onUndeliveredSubmission(fn: (id: string, text: string) => void) {
  undeliveredHandler = fn
}

/** Where the app-wide queue announces a submission. Installed by DashboardView, for the same
 *  reason as `onUndeliveredSubmission`. */
let submitHandler: ((id: string, text: string) => void) | undefined
export function onSubmission(fn: (id: string, text: string) => void) {
  submitHandler = fn
}

/** Where the app-wide queue records what it owes each lane (`SubmissionLedger`). Installed by
 *  DashboardView, which knows the lane's project and sends it to main. */
let ledgerHandler: SubmissionLedger | undefined
export function onSubmissionLedger(l: SubmissionLedger) {
  ledgerHandler = l
}

/** The app-wide queue. Terminal writes already go through an ordered per-terminal write
 *  queue in the bridge (byte ordering); this adds the SUBMISSION spacing on top. */
export const submitQueue = createSubmitQueue({
  // Through main's gate, never `terminalWrite`: that one is the person's keys and is not checked.
  write: (id, data, ledgerKey) => window.operator.terminalSubmitWrite(id, data, ledgerKey),
  onUndelivered: (id, text) => undeliveredHandler?.(id, text),
  onSubmit: (id, text) => submitHandler?.(id, text),
  hasUnsentInput,
  clearUnsentInput,
  markUnsentInput: markStranded,
  holdUntilKnown: true,
  ledger: {
    owe: (id, key, text, opts) => ledgerHandler?.owe(id, key, text, opts),
    settle: (id, key) => ledgerHandler?.settle(id, key),
    held: (id, key, text, on, why) => ledgerHandler?.held(id, key, text, on, why),
  },
})
