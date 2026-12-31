# Artifacts: pieces of an address typed into a working lane

Date: 2026-12-30. Branch `operator/artifacts-typed-pieces`, from main `49ed9bb`. Code commit
`a383778`. Not pushed. Fixes Review #6469 M1 and its two comment nits.

## Result

| Review's capture, 100 columns | Pieces on main | Pieces now | Review's figure |
|---|---|---|---|
| Typed at 100 ms a key, lane working (1 message) | 13 | 2 | 2 |
| Typed at 2, 5 and 30 ms a key, lane working (3 messages) | 13 | 3 | 3 |
| Pasted or sent by Operator, lane working (3 messages) | 4 | 1 | 1 |
| Pasted or sent by Operator, lane idle | 0 | not captured | 0 |

Counted with Review's `score.cjs` against a bundle of the changed `lane-links.ts`, and again by
the new test. The idle case has no capture in Review's folder, so I did not measure it; the rule
only removes addresses, so it cannot add pieces there.

Every whole address that was typed is still listed. One was missing before the change and is
still missing: `http://localhost:6030`, typed at 2 ms a key, was never on the screen whole in
any read.

## The rule

`src/renderer/lib/lane-links.ts`, `completes()`.

- **Hyperlinks:** unchanged. A new address is dropped only when it reached the right edge of
  its row and a later frame within 10 s brings a longer one that starts with it.
- **Plain text:** that rule, and also: a new address is dropped when a later frame within 10 s
  brings a longer one that starts with it and has the same text before it on its row. The
  scanner records up to 64 characters before each plain-text address (`FoundLink.before`).
- **Blanks count as the same text.** A message that wraps in the prompt box has its second row
  indented by two blanks, and most of the pieces were read there. A first version that required
  a label before the address left 8, 11 and 4 pieces.
- **A list marker alone does not count** (`-`, `*`, `+`, `•`, `·`, `1.`, `12)`), because every
  item of a list has the same one.

## The list case, where the two rules meet

- **Hyperlinks** (what Claude Code writes in its replies): both `http://localhost:5061` and
  `http://localhost:5061/admin` are kept, with the marker read or skipped. The test from
  Review #6460 K1 passes unchanged, and both reply captures stay at 0 missing and 0 cut off.
- **Plain text, marker read with the address** (`- http://localhost:5061`, then
  `- http://localhost:5061/admin` in a later frame): both kept. New test, five markers.
- **Plain text, marker skipped by a cursor move**, so that both rows read as blanks and an
  address: the Review #6460 test passes for plain text too, because its last frame draws the
  shorter address again. When the shorter one is not drawn again and the longer one comes in a
  later frame within 10 s, the shorter one is dropped. This is the cost of the rule: blanks
  before an address are also what a wrapped row of the prompt box has. A new test states this
  behaviour in both directions, so a later change to it is visible.

The same cost applies to a program that prints `Local: http://localhost:5061` and then, in a
later frame within 10 s, `Local: http://localhost:5061/admin` after the same label: only the
longer one is kept. Printed in the same frame, or more than 10 s apart, both are kept (test).

## The pieces that remain

- `http://l` in all three captures. Claude Code skips the characters already on the screen, so
  the row is never written whole. Review found it before the earlier fixes too.
- One piece per typed message at the moment the address moved to the next row of the prompt box
  (`…/2026/decembe`, `…/r31/reports`, `…/r32/reports/202`). The text before it changed with the
  row, and it did not count as at the edge. A rule for it would need the prompt box tracked,
  which Review advised against.

## Fixtures

Review's three typed captures are in `src/renderer/lib/__fixtures__/lane-links-typed/` as JSON
(`columns`, `typed`, `chunks`), 508 KB together. They are in a folder of their own because the
test allows them the pieces above, each written out, while the reply captures must hold none.

Privacy check, the same as for the reply captures: no user name, no home folder path, no key or
token, no account name. Each start screen held the capture's scratch folder path once; I
replaced it with `/tmp/xxx…` of the same length, so that no column moves. The model name with
"API Usage Billing" is still in the start screen, as in the two reply captures already in the
repository. The README in `__fixtures__/lane-links/` describes both sets.

## Review's six reply captures

Two of the six are in the repository and are run by `lane-links-captures.test.ts`: 62 addresses,
0 missing, 0 cut off, read as they arrived and read at once. The other four are not on disk
(Review wrote that only two were put in the folder), so I could not run them. Review
describes them as prose with addresses and markdown links. This change does not touch
hyperlinks; whether those four hold plain-text addresses that the new rule could drop is
not checked.

## Nits

- `src/shared/image-preview.ts`: the comment "The one line a card or the panel shows for a
  refusal" is above `imageRefusalText` again.
- The cost test's comment now says a rule three times slower still passes and one five times
  slower fails, as Review measured.

Not changed: Review's L1 (a short address at the right edge) and the column width of tabs and
some emoji, which Review said to leave.

## Checks

- Typechecks: root and both Electron configurations pass.
- `src/renderer/lib/lane-links*`: 4 files, 83 tests pass (75 before; 4 new in
  `lane-links.test.ts`, 4 new in `lane-links-captures.test.ts`). The cost test passes.
- `src/shared/image-preview.test.ts`: 7 pass.
- No full suite, as asked. Nothing was run in the Electron app: the change is in the scanner's
  store, and the captures are the evidence.

## Recommended next

Review of `a383778`, with the four reply captures that are not in the repository. Owner: Review.
