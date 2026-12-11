# Notify only when a lane cannot go on without the person (2026-12-11)

Branch `operator/a96e00`, from main @ 8c87fbf. Not merged or pushed. No GUI launched, no live lane
restarted or typed into, port 1429 not used.

## Result

A coordinator that ends its turn no longer notifies unless that turn ends on a question to the
person. A coordinator that dispatched and is waiting for a report, or that finished its work, is
still in the ⌘J queue and the rail as before. It raises no macOS notification and does not count in
the Dock badge. A question, an approval, a startup screen and a stranded message notify as before.

Commit 3158aa0. Code is in `src/renderer/lib/needs-you.ts`, the wiring in `DashboardView.tsx`, and
the copy in `PrefsView.tsx`.

## Design choice for the split: a new kind, `decision`

`NeedsYouKind` gains `decision`, placed before `coordinator`:

```
NEEDS_YOU_ORDER = ['asking', 'approval', 'startup', 'stranded', 'decision', 'coordinator']
NOTIFYING_KINDS = every kind but 'coordinator'
```

`needsYouKind` returns `decision` for a coordinator in phase `waiting` whose `NeedsYouLane.decision`
holds a question, and `coordinator` otherwise.

I chose a kind over a flag on the stall for three reasons:
- The ⌘J order has to put an asking coordinator ahead of an idle one. The queue sorts by kind.
- `noticeFor` picks its body by kind.
- The badge and notification rule becomes "notifying kinds only".

How the rest stays consistent:

- **`fresh()`**: both kinds count only on a busy → waiting transition, as `coordinator` did before.
- **`dueAt()`**: both use `since + COORDINATOR_SETTLE_MS`. A queued prompt that starts the next turn
  within the settle time cancels the stall, as before.
- **Badge**: a `coordinator` stall is decided at once with `notified: false`. Since the badge counts
  only stalls main has shown, it never counts one.
- **Late question**: the turn's last message can reach the renderer a pass after the phase does. The
  stall then moves from `coordinator` to `decision` and keeps its `since`, so the settle time still
  runs from the turn end. The new `Stall.turnEnd` field records whether the stall began at a turn
  end, so a coordinator already waiting when Operator first sees it is still not news. A question
  already announced is not announced again if the kind moves away and back.
- **Notification body**: the question's first line, clipped to 160 characters like `asking`, with
  heading, quote and list markers and `**` removed. With no line it falls back to "Is waiting on your
  decision". The `coordinator` body is never sent; it now reads "Finished its turn".

## Did the turn end on a question

`endingQuestion(text)` and `endsWithQuestion(text)` are pure.

- **Which paragraph**: the last non-empty one. Paragraphs are split on blank lines, and a fenced code
  block is a paragraph of its own.
- **When it is a question**:
  - it ends with `?` once trailing whitespace, closing quotes (`" ' ” ’ »`), brackets (`) ] }`),
    emphasis (`* _ ~`) and backticks are trimmed;
  - or it holds a Spanish `¿…?` pair. A paragraph like "¿Hago el merge? Dime y sigo." counts.
- **Never a question**: a paragraph that is a code block, whether or not the fence is closed, even
  with `?` inside the code.

`turnEndQuestion(messages, turnFloor)` reads `AgentSession.messages`. Main keeps that list in
transcript order, oldest first: user prompts, assistant `text`, `thinking` and `tool` entries. It
leaves out injected turns such as `<task-notification>`, slash-command echoes and system reminders.
The function walks from the newest entry backwards:

- **Thinking** is skipped, so a question only thought does not count.
- **The first `text` entry** is the candidate.
- **A `tool` or `user` entry** before any text means no question: the turn went on after the text, or
  a new turn began.
- **A stale question**: when a turn begins with something the narration leaves out (a
  `<task-notification>`) and writes no prose, the previous turn's question is still the newest
  entry. `AgentSession` has no turn-start time, so the notifier records one:
  - `NotifyBook.idleAt` is the last pass that saw the lane not busy;
  - `NotifyBook.turnFloor` is `idleAt` as it stood when the lane was first seen busy;
  - prose stamped at or before the floor belongs to an earlier turn and is ignored.
  - Both `needsYouLanes` callers pass the floor (`turnFloorOf`): the 1 s notifier pass and ⌘J.
- **Workers**: the flag is read for coordinators only. A worker's question goes to its coordinator.

## The chime and the copy

- **Your-turn chime**: the behaviour is unchanged; it plays on every turn end. Its Settings text said
  "when a session finishes its turn and is waiting on you". It now reads "A soft chime whenever a
  session finishes its turn, so you can look away."
- **Notifications switch**: the Settings text now reads "…a macOS notification and a Dock badge when
  a lane cannot go on without you. That is a question or approval it is waiting on, or a coordinator
  that ends its turn by asking you something. A coordinator that is simply done does not notify; ⌘J
  still finds it. Clicking a notification opens that lane." Sentence starts are bound with `&nbsp;`,
  as elsewhere on the page.
- **Release notes**: no release note or help text says that a coordinator finishing its turn
  notifies. The 0.31.0 notes list questions, approvals and stuck messages only, and there is no
  draft for the next release.

## Other readers checked

- **`needsYouKind` and `NeedsYouKind`**: used only in `needs-you.ts` and its tests.
- **DashboardView**: reads `needsYouLanes`, `needsYouQueue`, `notifyStep`, `badgeOf` and
  `markShown`. It does not compare kinds.
- **Rail** (`SessionItem.tsx`): it has its own `needsYou` (asking, approval, unsent) and does not read
  the kinds, so the rail is unchanged.
- **Main** (`electron/src/main/needs-you-notify.ts`): it gets only `{ laneKey, title, body }`, with
  no kind.
- **Tests updated**: three existing tests pinned the old `NEEDS_YOU_ORDER`
  (`approval-display.test.ts`, `startup-screen.test.ts`) or the old `needsYouLanes` call shape
  (`stranded-needs-you.test.ts`). They now include `decision`, or the new last argument.

## Tests

In `needs-you.test.ts`:

- **Notification timing**:
  - a question turn end notifies after the settle time, once, and counts in the badge;
  - a statement turn end does not notify, does not badge, and is in the ⌘J queue;
  - a question that arrives a pass after the phase still notifies, timed from the turn end;
  - a turn continued inside the settle window (a queued prompt) does not notify;
  - a coordinator already waiting on a question when first seen is not news.
- **Kinds**:
  - order and notifying kinds: only `coordinator` does not notify, and `decision` sits just before
    it;
  - queue order: asking, then decision, then coordinator;
  - a worker with a question is not a kind;
  - body: the first line, clipped to 160, with the fallback text.
- **`endsWithQuestion`**:
  - trailing quotes, brackets, bold, italics and backticks;
  - only the last paragraph counts;
  - statements and inline `?` are not questions;
  - code-fence endings, including an unclosed fence and `?` inside code;
  - the Spanish forms.
- **`turnEndQuestion`**:
  - thinking after the text is skipped;
  - a thinking-only turn does not count;
  - a tool call or prompt after the text means no question;
  - a stale question from an earlier turn, by timestamp, does not count;
  - markers and bold are dropped from the line.
- **End to end** (sessions → `needsYouLanes` → `notifyStep`, with the floor from the book):
  - a fresh question notifies with its first line;
  - a stale question that is still the newest entry after a prose-less turn does not notify.

In `stranded-needs-you.test.ts`: both callers pass the turn floor.

## Checks

```
electron: npm run typecheck        -> exit 0
electron: npx vitest run           -> Test Files 73 passed (73), Tests 1216 passed (1216)
electron: npm run build:main       -> exit 0
root:     npx tsc --noEmit -p .    -> exit 0
root:     npx vitest run           -> Test Files 155 passed (155), Tests 2570 passed (2570)
```

`approval-gates.test.ts` is unchanged and passes.

## Not verified

- **Nothing was run in the app**:
  - real notifications, the Dock badge, and the ⌘J order with a decision lane;
  - the new Settings text in place, including where its lines break.
- **Turn floor resolution**: the floor comes from the 1 s notifier pass. If a turn ends on a
  question and a prose-less turn starts less than a second later, before any pass sees the lane
  idle, the old question can still count at that second turn's end. That needs a task notification
  within a second of the question and a turn that writes no prose and calls no tool. The other side
  of the rule: prose written in the first moments of a turn, before a pass sees it busy, is still
  newer than the floor, because the floor is the last idle pass.
- **First turn seen busy**: when Operator first sees a lane already busy, the floor is "now". A
  question written in that turn before Operator started does not count. It needs the app to start
  during the turn's last seconds.
- **Subagent prose**: main's narration does not filter subagent (sidechain) text. Current Claude
  Code writes subagents to their own files, and a Task call is a `tool` entry, which stops the walk.
  A turn that ends on a subagent's prose with no main-thread text after it would read that prose.
  I did not reproduce this.
- **Detection is textual**: a coordinator that asks without a question mark ("Let me know which you
  prefer.") does not notify. One that ends on a rhetorical question does.
