# Review 2: notify-on-decision fixes, operator/a96e00 34dc3cc..c3e3fbe (2026-12-11)

Review lane. Commits ea73208, 57bc96a, e2d9462, 918920d, 94f0958 and e2ab349, plus the result file
c3e3fbe, checked against review #3718; main @ 8c87fbf. Read only, in a temporary detached worktree,
since removed. No GUI launched, no live lane touched, port 1429 not used.

## Verdict: MERGE

M1 and M2 are fixed, and so are L1 to L4. I found no regression. The re-measure on my 7-day corpus
recovers 46 of the 50 missed questions; 1 of the 46 newly caught endings is a false positive. Three
Low items below, none blocking.

## Checks (c3e3fbe)

| Check | Result |
|---|---|
| `electron: npm run typecheck` | exit 0 |
| root `npx tsc --noEmit -p tsconfig.json` | exit 0 |
| renderer `npx vitest run` | 155 files, 2580 passed |
| `electron: npx vitest run` | 73 files, 1218 passed |

## Each finding

### M1 (ea73208): fixed

- **The change.** The tailer tags the `user` narration entry it pushes for a compaction re-prime
  with `aside: 'compaction'`, and a local command's echo with `aside: 'echo'`
  (`electron/src/main/transcript.ts:956`). `turnEndQuestion` skips any entry with `aside`, as it
  skips thinking (`src/renderer/lib/needs-you.ts`, the `m.aside` check).
- **The question survives the idle compaction with no second notification.**
  - The stall keeps its kind (`decision`), so it keeps `shown`. The badge and the ⌘J place stay, and
    `notifyStep` sends nothing new for a stall whose kind doesn't change.
- **Code's open point: can the phase read busy during a live idle compaction?** No.
  - Of 75 idle compactions in all transcripts on this Mac from the last 7 days, **75 of 75** come
    after a `turn_duration` record that follows the last assistant record. So `turnEnded` is true
    when the boundary arrives.
  - The tailer then returns before setting `compacting`.
  - The pty-activity override doesn't apply either, because `betweenTurns` is true.
  - The re-prime record doesn't set `lastWasUserPrompt`.
  - So the phase stays `waiting`, no busy sighting moves the turn floor, and the question stays above
    it.
- **A real prompt still ends it.** A real prompt has no `aside`, so it cancels the question, and the
  phase going busy drops the stall.
- **Other readers of `user` entries.** `aside` is optional and only `turnEndQuestion` reads it. The
  rest behave exactly as before:
  - delivery confirmation (`promptsSince` counts `user` entries, which can't match a submitted
    message here);
  - the reading surface;
  - the session label (taken in main from the first prompt);
  - dispatch and reply parsing (assistant text only).

### M2 (57bc96a): fixed

**Re-measured** on the same corpus (main-checkout transcripts from the last 7 days, 2,225 turn endings
with prose):

| Rule | Read as a question |
|---|---|
| Old rule | 179 |
| New rule | 223 |
| Gained | 46 |
| Lost | 2 |

- **The 50 earlier misses:** 46 are now caught. The 4 still missed each have a paragraph after the
  question longer than 300 characters (336, 464, 480 and 360/306), which the rule excludes by design.
- **The 2 lost** are both `¿…?` matches (L1): a blockquoted Spanish draft (correctly dropped) and an
  English question that sat in the middle of its paragraph and had only matched through a quoted
  Spanish line.
- **False positives among the 46 gained.** I read all 46.
  - **1** is a false positive: "I've sent it to a fresh Design lane with two questions: … Is the cause
    #610's fixed test clock …?" Those questions are addressed to another lane, not the person (L-a).
  - The rest are requests to the person: "Decisions for you", "Two calls for you", "Things to know: …
    Could you check that setting …?", "Keep it or remove it?", "you need to answer three questions".
  - A list item ending in "?" counted only where it was a request. I found no status report that
    merely contained an earlier question.

### L2 (e2d9462): fixed

`questionLine` takes the last line of the question paragraph that asks, after removing a heading,
quote or list marker and bold. The paragraph is never a fenced block or a table (both are marked
`block` and end the search), so the body can't carry code or a table row. Inline code and file names
in prose can still appear, as in an AskUserQuestion body. It is clipped to 160 characters.

### L1 (918920d): fixed

The mid-paragraph `¿…?` rule is gone. A Spanish question that ends its paragraph is still caught by
`?`.

### L3 (94f0958): fixed

`TRAILING` no longer strips closing quotes or backticks. Bold, italic, strikethrough and closing
brackets are still trimmed, so `**Should I merge?**`, `_…?_` and `(should I merge?)` still count. In
the corpus the narrower trim lost nothing; both losses were L1. See L-b for the one ending it now
misses.

### L4 (e2ab349): fixed

The Settings copy now names all five kinds that notify: a question or approval, a startup screen, an
unsent Operator message, and a coordinator that ends by asking. It is plain, accurate, and keeps the
non-breaking spaces.

## Low

- **L-a. Questions the coordinator sent to another lane read as asking the person**
  (`needs-you.ts`, `endingQuestion`). 1 of 46 newly caught endings: a paragraph that quotes the
  questions it dispatched, followed by short status lines. A lead-in like "sent it to … with two
  questions" is hard to tell apart by shape alone. Acceptable at this rate.
- **L-b. A question whose `?` sits inside a closing quote no longer counts** (`needs-you.ts`,
  `TRAILING`), for example `Should the label read "Pay now?"`. That is the price of L3. It didn't
  occur in 7 days of transcripts.
- **L-c. The clone time-cap test is flaky under load, not a product defect**
  (`electron/src/main/worktree.test.ts:898`, cap logic at `worktree.ts:214`).
  - The test sets `capMs: 50`. `cloneDependencies` starts its clock before awaiting
    `ignoredNodeModules`, which runs a `git` subprocess.
  - On a loaded machine that call alone can take more than 50 ms. The first directory then reads
    `left <= 0` and is skipped as "the 0s launch cap was reached" instead of "timed out", so
    `expect(r.skipped[0].reason).toMatch(/timed out/)` fails.
  - The 30 s product cap is unaffected. This file is not changed by the branch.
  - Fix for whoever owns the test: start the clock in a stub, or inject `ignoredNodeModules`.
