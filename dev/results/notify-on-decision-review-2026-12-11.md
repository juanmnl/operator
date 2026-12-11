# Review: notify for a coordinator only when its turn ends on a question (2026-12-11)

Review lane. `operator/a96e00` @ 34dc3cc against main @ 8c87fbf (merge base 8c87fbf). The code is in
3158aa0; 34dc3cc adds the result file. 8 files, +506/−37. Read only, in a temporary detached
worktree, since removed. No GUI launched, no live lane touched, port 1429 not used.

## Verdict: MERGE AFTER FIXES (M1)

The main rule is right: a plain coordinator turn end can't notify or badge on any path, and a turn
that ends on a question notifies once. Two Medium findings:

- **M1 (fix before merge):** an unanswered question loses its badge and its ⌘J place about 55
  minutes after it was asked, because Claude Code's idle compaction adds a narration entry after it.
- **M2 (fix soon after, not blocking):** about one in five real turn endings that ask the person
  something end with a closing line, so they don't notify.

## Checks (34dc3cc)

| Check | Result |
|---|---|
| `electron: npm run typecheck` | exit 0 |
| root `npx tsc --noEmit -p tsconfig.json` | exit 0 |
| renderer `npx vitest run` | 155 files, 2570 passed |
| `electron: npx vitest run` | 73 files, 1216 passed |

## Medium

### M1. Idle compaction drops an unanswered question to a plain turn end after about 55 minutes

The code involved is `src/renderer/lib/needs-you.ts:90-101` and `electron/src/main/transcript.ts`
around 920-958.

**How it happens.**

- Claude Code compacts an idle lane before its prompt cache expires. Measured on this Mac's
  main-checkout transcripts from the last 3 days: 25 idle compactions, each 53.8 to 55.3 minutes
  after the lane's last assistant text.
- Each one writes `compact_boundary`, then a `user` record with `isCompactSummary: true` ("This
  session is being continued from a previous conversation…"), then the "Compacted while idle"
  notice.
- `isInjectedTurn` doesn't match that text. The tailer's `user` path doesn't return for a re-prime:
  it only skips the prompt bookkeeping. So the summary is pushed to the narration as a `user` entry.
- The phase stays `waiting`, since idle compaction is treated as between turns. But
  `turnEndQuestion` now finds a `user` entry newer than the question and returns `undefined`. The
  stall moves from `decision` to `coordinator`.

**Effect.**

- The transition builds a new stall without `shown`, so the **Dock badge drops** for a question
  nobody has answered.
- ⌘J moves the lane from the `decision` group to the `coordinator` group.
- The notification already sent stays in Notification Center.
- This happens to every coordinator question left unanswered for about 55 minutes, which is when
  the badge matters most.

**Fix direction:** have `turnEndQuestion` skip compaction re-primes. That needs the tailer to mark
them (for example a flag on the entry, or not narrating `isCompactSummary` records, which are
`isVisibleInTranscriptOnly`). The same skip would also stop a local slash command's echo (`/cost`,
`!ls`) typed into the pane from cancelling the question.

### M2. A question followed by a closing paragraph is not seen

The rule is in `needs-you.ts:71-77`.

`endingQuestion` looks only at the last paragraph. I ran the same rule (ported to Python) over every
turn in this Mac's main-checkout transcripts from the last 7 days that ended on prose:

| Result | Count |
|---|---|
| Turn endings with prose | 2,212 |
| Read as a question | 177 |
| A question in one of the two paragraphs before a last paragraph that isn't one | **50** |

The sample includes non-coordinator lanes, so the rates are indicative only. Typical misses:

- "**Decisions for you:** 1. **Where do owners see it?** …" followed by "Answer those and I'll
  start v1 once PRs #639 and #640 have merged."
- "**Two calls for you:** - **M20:** do you want …?" followed by a status line about Code's work.
- "Two things to decide: …" followed by "If the screenshots look right, say "merge"."

These are the cases the requirement names: the coordinator can't go on without a decision. Today
they are plain turn ends, with no notification or badge.

**Fix direction:** accept a question in any of the last two or three prose paragraphs, stopping at a
code fence, when the paragraphs after it are short and ask nothing. Or treat a closing line that hands
over ("answer those", "say merge", "let me know") as part of the question. Then re-measure.

## Low

- **L1. The `¿…?` rule mostly adds quotes, not questions** (`needs-you.ts:76`).
  - A paragraph that ends in a Spanish question is already caught by `endsWith('?')`. The `¿…?` test
    only adds paragraphs where the question sits mid-paragraph or inside a quote.
  - In 7 days it matched 2 paragraphs. One was a blockquoted Spanish draft (a false positive). In the
    other, the paragraph's real question came earlier and only the quoted ad line `«¿Qué necesitas
    para abrir?»` matched, so it was right by accident.
  - For projects with Spanish UI copy, quoting a label in a summary's last paragraph would notify.
  - Suggest dropping the rule, or requiring the paragraph to end on `?`.
- **L2. The notification body is the first line of the paragraph, which may not be the question**
  (`needs-you.ts:100`). "Still waiting on you:", "Options:" or "**Two calls for you:**" becomes the
  body, and the question is on a later line. Prefer the last line that ends in `?`.
- **L3. A quoted question or an inline code span ending in `?` counts** (`needs-you.ts:43`, `:76`).
  `TRAILING` strips the closing quote or backtick, so `…the old wording was "Ready?"` or
  `` …the flag `--force?` `` reads as asking. Rare.
- **L4. The Settings copy leaves out two kinds that notify** (`PrefsView.tsx:624`). "That is a
  question or approval it is waiting on, or a coordinator that ends its turn by asking you something"
  omits the startup screen and the stranded message. Both still notify. The wording is otherwise
  plain; the non-breaking spaces follow the typography rule (no word left alone after a full stop or
  at the end), and "Clicking a notification opens that lane" is accurate.

## Checked and clean

### (1) `notifyStep`

- **A plain turn end never notifies or badges.** `if (!NOTIFYING_KINDS.has(kind)) s.decided = true`
  (`:348`) runs before the notify check on every path. A coordinator stall is never `notified` or
  `shown`, so `badgeOf` never counts it.
- **Coordinator, then decision one pass later.** The old coordinator stall carries `turnEnd: true`,
  so the new decision stall keeps `since` from the turn end. It notifies once, at `since` plus 4 s.
- **Decision, coordinator, decision.** After a notified or decided decision, `turnEnd` becomes false
  (`!(old.kind === 'decision' && old.decided)`), so the return doesn't notify. If the decision was
  still inside its 4 s settle, `turnEnd` carries over and it notifies once.
- **Launch and reload.** `prev` is undefined, so `fresh` is false and the stall is decided. A later
  question in the same stall doesn't notify either, because `turnEnd` is false.
- **Badge.** It is 0 while focused (`badgeOf`). The stall disappears while the lane is busy (kind
  null), so the badge drops when a turn starts.
- **Narrow race, not reachable in practice.** A `markShown` keyed by `since` could arrive after a
  decision-to-coordinator move and mark the coordinator stall shown. That needs a narration change in
  the milliseconds between the notice and its confirmation.

### (2) The turn floor

- **How it works.** `turnFloor` takes the last idle sighting when a turn is first seen busy. The
  prose that ends that turn is written after the turn starts, so after the floor. Prose from an
  earlier turn predates the floor.
- **A no-prose turn.** One started by a `<task-notification>`, which isn't narrated, makes the old
  question stale (`:327`).
- **The 1 s interval.** A turn too short to be seen busy keeps the old floor. The old stall is then
  still there with the same kind, so nothing new notifies, and a stale question can't look fresh.
  For a real question to look stale, its prose would have to predate an idle sighting taken while the
  turn was running, and the final prose is written at the end of the turn, so that can't happen.
- **Bookkeeping.** `idleAt` and `turnFloor` are rebuilt each pass from the lanes present, so lanes
  that are gone drop out. Both `needsYouLanes` callers (`DashboardView.tsx:6003`, `:6084`) pass
  `notifyBookRef.current.turnFloor`, so ⌘J and the notifier agree.

### (3) `turnEndQuestion` against the tailer

- **Entry kinds.** Narration kinds are `text`, `thinking`, `tool` and `user`; `queued` lives in its
  own list. Thinking is skipped. A `tool` or `user` entry after the prose cancels the question, as
  intended, though see M1 for the re-prime case.
- **Subagent prose.** The tailer's assistant path does push text without a sidechain check. But
  current Claude Code writes subagent records to `<session>/subagents/` (46 such folders here), and
  the 300 most recent main transcripts hold **no** `isSidechain: true` records. So subagent prose
  can't be the newest entry.

### (4) No file contents in the body

The body is the first line of the last prose paragraph, with list and heading markers and bold
removed, clipped to 160 characters. A fenced code block is never a question paragraph. Inline code
can still appear, as it can in an AskUserQuestion body today.

### (5) The other kinds and readers

- `asking`, `approval`, `startup` and `stranded` take the same paths as before. They are in
  `NOTIFYING_KINDS`, and `fresh` and `dueAt` treat them as before.
- The only readers of the kinds are DashboardView's notifier and ⌘J, both through `needsYouLanes`
  and `needsYouQueue`. `NEEDS_YOU_ORDER` places `decision` before `coordinator`.
- The rail doesn't read `NeedsYouKind`. Main's `needs-you-notify` has no kind-specific logic.

## Recommended

- **Code, before merge:** M1. Skip compaction re-primes (and local command echoes) in
  `turnEndQuestion`, with a marker from the tailer.
- **Code, soon:** M2, measured again on the same transcripts. Then L1, L2 and L4.
