# Notify on decision: fixes for Review #3718 (2026-12-11)

Branch `operator/a96e00`, on top of 34dc3cc (main is 8c87fbf). Not merged or pushed. No GUI
launched, no live lane restarted or typed into, port 1429 not used. One commit per finding; all six
of M1, M2, L1–L4 are fixed.

| Finding | Commit | What changed |
|---|---|---|
| M1 | ea73208 | The tailer marks narration entries that start no turn; `turnEndQuestion` skips them |
| M2 | 57bc96a | A question may sit in the last three paragraphs, before short closing paragraphs that ask nothing (limit 300 characters) |
| L2 | e2d9462 | The notification shows the last line that asks, not the paragraph's first line |
| L1 | 918920d | The mid-paragraph `¿…?` rule is gone |
| L3 | 94f0958 | A `?` inside a closing quote or code span no longer counts |
| L4 | e2ab349 | The Settings copy names the startup screen and the unsent message |

## M1. An unanswered question survives an idle compaction

**What happened.** About 55 minutes into an idle wait, Claude Code compacts the lane and writes the
summary back as a `user` record (`isCompactSummary: true`, `isVisibleInTranscriptOnly: true`). The
tailer narrated it as a plain `user` entry. `turnEndQuestion` then read it as a new turn, so the
coordinator's question became a plain turn end: the Dock badge dropped and ⌘J demoted the lane.

**The fix.**

- **`NarrationEntry.aside`** is a new optional field in `src/shared/types.ts`.
- **The tailer** (`transcript.ts`, user path) sets it on `user` entries that start no turn:
  - `aside: 'compaction'` for the re-prime;
  - `aside: 'echo'` for the records of a local command that was never sent to the model, such as an
    unsent `!` command and its output.

  Slash-command echoes were already left out of the narration as injected turns. The entries stay in
  the narration for reading; they are only marked.
- **`turnEndQuestion`** skips marked entries, as it skips thinking. A real prompt after the question
  still ends it.
- **Why there is no second notification.** The phase stays `waiting` through an idle compaction, as
  the existing `transcript-compact` tests show. The stall's kind stays `decision`, so `notifyStep`
  keeps the same stall: no new notification, the `shown` mark kept, the badge kept.

**Tests.**

- `transcript-compact.test.ts`, run on the real 2.1.299 fixture `__fixtures__/compact-idle.jsonl`
  (Claude Code records with the text replaced: answer, `turn_duration`, `compact_boundary`, the
  `isCompactSummary` user record, attachments, the "Compacted while idle" notice):
  - the last narration entry is the re-prime, marked `aside: 'compaction'`, and the answer before it
    is unmarked.
- `transcript-compact.test.ts`, the `!` command records:
  - an unsent `!` command and its output are marked `echo`, and a real prompt after them is not.
- `needs-you.test.ts`:
  - `turnEndQuestion` returns the question past a compaction entry and an echo, and not past a real
    prompt;
  - end to end: a question notifies once with badge 1. Fifty-five minutes later a re-prime arrives
    with the phase still `waiting`. The kind is still `decision`, the badge 1, the queue holds it,
    and there are 0 new notifications.

I checked the real record shape from a 2.1.337 transcript on this Mac, reading its keys only, not
its text. It matches the fixture's.

## M2. A question one or two paragraphs before a short closing line

**The rule.** `endingQuestion` walks back over the last `QUESTION_WINDOW` (3) paragraphs:

- the first paragraph that asks is the question;
- a paragraph after it that asks nothing must be at most `CLOSING_PARAGRAPH_MAX` characters;
- a code block, or a paragraph holding a table row, at or after the question cancels it.

**The limit: 300 characters per closing paragraph.** I measured it on the same corpus as Review: 7
days of transcripts across every project directory on this Mac, main thread only, the last answer
text of each turn that ended on prose.

| | Count |
|---|---|
| Turn endings with prose | 2,785 |
| Last paragraph asks (old rule) | 175 |
| Question in one of the two paragraphs before a last one that asks nothing, with prose after it | 56 |

How many of the 56 each limit (longest closing paragraph) keeps:

| Limit | 120 | 160 | 200 | 240 | 300 | 400 |
|---|---|---|---|---|---|---|
| Kept | 25 | 33 | 45 | 48 | 51 | 54 |

I read every case with a closing paragraph over 110 characters. Up to 312 characters, each was a
real request to the person, followed by a status line, a file list or "say merge". The two longer
ones (404 and 464) end on a report section or a step-by-step test procedure. A limit of 300 keeps 51
of the 56. With the new rule, 226 of the 2,785 turn endings read as questions, against 175 before.
My numbers are close to Review's (177 and 50), and the corpus has the same mix of lanes.

**Tests:**

- Review's three shapes count:
  - "Decisions for you: …?" then "Answer those…";
  - "Two things to decide: …?" then "say merge";
  - a question then two short lines.
- Not past three paragraphs.
- The limit at exactly 300 counts, and at 301 does not.
- A code block or a table after the question cancels it.

One old test changed. "Should I merge it?" followed by "I went ahead and merged it." now counts as a
question, which is what this rule decides.

## L2. The line shown

- **`questionLine(paragraph)`** returns the last line of the matched paragraph that ends in "?",
  falling back to the first line. Leading heading, quote and list markers and `**`/`__` are removed.
  The 160-character clip stays in `noticeFor`.
- **Tests:** "Still waiting on you: / 1. …? / 2. **Site builder:** should Code start it next?" gives
  "Site builder: should Code start it next?". A "**Two calls for you:**" list gives its last
  question. Heading and quote markers are dropped. One old test now expects the last asking line.

## L1. `¿…?` rule removed

A Spanish question still counts because it ends with "?". A quoted Spanish label mid-paragraph no
longer counts. The cost: "¿Hago el merge? Dime y sigo." as a whole paragraph no longer counts
either, because it ends on a statement. It would count if "Dime y sigo." were its own paragraph.

## L3. Quoted questions and code spans

This was a small change, so I made it. The end-of-paragraph trim no longer removes closing quotes or
backticks; brackets and emphasis are still trimmed.

- **No longer a question:**
  - `The old wording was "Ready?"`;
  - the same with curly quotes;
  - a `«¿…?»` label;
  - `` `--force?` ``.
- **Still a question:**
  - `Should I name it "Ready"?`;
  - `¿Le pongo «Listo»?`;
  - ``Run `npm test` again?``.

## L4. Settings copy

The notifications paragraph now reads:

> While Operator is in the background: a macOS notification and a Dock badge when a lane cannot go
> on without you. That is a question or approval it is waiting on, a screen it stopped at when it
> started (such as trusting the folder), a message from Operator left unsent in its input box, or a
> coordinator that ends its turn by asking you something. A coordinator that is simply done does
> not notify; ⌘J still finds it. Clicking a notification opens that lane.

The first word of each sentence and the last word are bound with `&nbsp;`. A source-text test checks
that the copy names all five kinds and keeps those bindings.

## Kept, as Review listed them clean

- A plain coordinator turn end never notifies or badges: `NOTIFYING_KINDS` and the forced `decided`
  are unchanged.
- The settle is measured from the turn end.
- There is no double notification. M1 adds the compaction case to the tests.
- A lane seen for the first time at launch or reload does not notify.

All the earlier tests for these still pass unchanged.

## Checks

```
root:     npx tsc --noEmit -p .    -> exit 0
root:     npx vitest run           -> Test Files 155 passed (155), Tests 2580 passed (2580)
electron: npm run typecheck        -> exit 0
electron: npx vitest run           -> first run: 1 failed | 1217 passed;
                                      rerun: Test Files 73 passed (73), Tests 1218 passed (1218)
electron: npm run build:main       -> exit 0
```

**The one failure was unrelated.** In the first electron run, `worktree.test.ts` › "a clone that
hits the time cap is reported as a timeout…" failed. This branch does not touch `worktree.ts` or its
test. The file passed 3 of 3 runs on its own, and the whole suite passed on the rerun. It is a timing
test that failed under full-suite load.

## Not verified

- **Nothing was run in the app**: notifications, the badge across a real idle compaction, the
  Settings text in place.
- **The phase during a real idle compaction.** It stays `waiting` in the tailer tests on the real
  fixture, but I did not watch a live lane compact. If the session descriptor showed it busy for a
  pass, the stall would be rebuilt after it. The question would then fall below the turn floor and
  read as a plain turn end, which is the M1 symptom by another route.
- **The M2 limit** comes from one person's 7 days of transcripts, all lanes, not coordinators only.
- **Detection is still textual.** "Let me know which you prefer." does not notify, and a rhetorical
  question still does.
