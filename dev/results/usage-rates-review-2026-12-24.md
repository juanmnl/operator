# Review: cost rates in `usage.ts`

Branch `operator/usage-rates` @ `09ad40b` (code and tests in `63e5bda`), from main @ `556adcd`.
The app was not launched.

## Verdict: MERGE

The rates are right. I repeated the measurement with the branch's script and got the same numbers for
every model you listed. I found four low defects, and none affects a model in this machine's
transcripts.

## Defects, by severity

### L1. Some id forms that Claude Code recognises now have no row

`electron/src/main/usage.ts:73-79`

I ran these ids through Claude Code 2.1.357 and through the old and new `rates()`. Figures are input
rates in $ per million tokens.

| Id | Old | New | Claude Code |
|---|---|---|---|
| `claude-3-5-sonnet-v2@20241022` (Vertex) | 3 | 4, unknown | 3 |
| `anthropic/claude-opus-4.6` (version with a dot) | 15 | 4, unknown | 5 |
| `claude-opus-5-6-fast`, `claude-opus-5-6-preview`, fast request | 10 | 4, unknown | 8 |

- The Vertex id is the only one that was right before. The code removes `-v2` only at the end of the
  id, and here the date follows it.
- For these ids the Tuning page says that Claude Code uses Opus 5.6 rates for them. That is not true,
  because Claude Code recognises them.
- It is Low because the page flags each one as an estimate, and none is in the transcripts here.

Fix: remove `-v2` before `@date` as well, and accept a dot in the version. Suffixes can wait until
one appears.

### L2. No test covers the unknown-model flag on the path the Tuning page uses

`electron/src/main/usage.ts:533`

The tests check `priceKnown` from `computeUsage`. The page reads `computeTuning`. I changed that line
to `priceKnown: true` and all 84 tests still passed, so the warning could stop appearing unnoticed.
The code is correct today. Fix: one assertion on `tuning.byModel`.

### L3. The script does not record the exact Haiku boundary

`dev/measure-claude-rates.mjs:32`

The write-up gives the lower tier "up to 100,000", but the script only sends 100,001 tokens. I
measured the boundary with a copy of the script, and the code is right:

| Haiku 5.5 prompt | Charged at |
|---|---|
| 100,000 input | 0.10, lower tier |
| 1 input + 99,999 cache read | lower tier |
| 1 input + 100,000 cache read | higher tier |
| 50,000 + 50,001 cache writes | higher tier |
| 100,001 input, fast | 0.50, the same as standard; the write-up says not measured |

Fix: add the 100,000 case to the script.

### L4. The script leaves an empty folder outside its temporary config

`dev/measure-claude-rates.mjs:68`

It passes the real home folder to the binary, which creates `~/.local/state/claude/locks` if it is
missing. Nothing goes into `~/.claude`. The default port, 1433, is one Operator reserves for a lane;
if it is busy the script stops before it starts Claude Code. Fix: set `HOME` to the temporary folder.

## The points you listed

- **Id matching.** Dates with `-` or `@`, Bedrock prefixes and `-v1:0`, a Bedrock ARN, `[1m]` in
  either case, and `-latest` all find the right row.
- **Claude 3 Opus, Sonnet and Haiku** have no row and change to 4/20, flagged. Claude Code charges
  the same for them.
- **Aliases** `opus`, `sonnet`, `haiku` and `fable` resolve as in Claude Code.
- **Cache writes.** The 5-minute and 1-hour counts come from their own fields, and the total is used
  only when the split is absent. They are not added to input. Claude Code also charges the total at
  the 5-minute rate when there is no split.
- **Fast pricing** needs `usage.speed` to be exactly `fast`. Every request on this machine is
  `standard`.
- **Subagents.** This commit does not change how they are read or de-duplicated. One index covers
  parent and subagent files, so each request counts once.
- **The unknown flag** reaches the page, and nothing is shown when every model is known.
- **Totals for models whose rates did not change:** identical for 21 current and older full ids, at
  standard, fast and over 100,000 tokens. Two older ids changed, and both are corrections:
  `claude-opus-4-0` from 5/25 to 15/75 and `claude-3-5-haiku` from 1/5 to 0.80/4. The write-up does
  not mention that these two changed.

## Can the script make a real API call or touch `~/.claude`?

No, from what I read and ran.

- It passes a fixed list of environment variables with a dummy key and a local address, so a real key
  in the user's shell is not passed on.
- I ran it with all network access except localhost blocked, reads of `~/.claude` and
  `~/.claude.json` blocked, and writes to the home folder blocked. It completed with the same rates.
- With an empty stand-in home folder, the only thing it created there was the `locks` folder in L4.
- It removes its temporary folders.

I could not list every connection the binary attempted, only show that it needs none.

## Are the measured rates supported?

- **Yes for Fable 5.2, Opus 5.6 and 5.5, Sonnet 5.6 and 5.5, Haiku 5.5, Opus 5, Opus 4.7 and Opus 4:**
  every token type, standard and fast, matches the table.
- **Unknown ids** are charged at 4/20/0.20 with fast ignored, as the code does.
- **Opus 4.1** is redirected to Opus 5.6, as the write-up says, so 15/75 remains from the older
  catalog.
- **2.1.358** charges the same standard and fast input rates for the six models in use.
- **`inference_geo: us`** costs 10% more, as stated.
- **Recorded costs.** The last `cost-state` record of each recent session gave 64 totals for the five
  Opus, Fable and Sonnet models. All 64 match the new rates. I did not repeat Code's count of 977, or
  the weekly totals in dollars.
- **Not re-measured:** Fable 5.1 and 5, the Mythos models, Opus 4.8, 4.6 and 4.5, Sonnet 5 and 4.6,
  Haiku 4.5 and 3.5. For Sonnet 4.5, 3.7 and 3.5 I measured input, output, cache read and fast input.

## Already there before this commit

- `load()` skips transcripts over about 512 MB, as Code reported. The app's total stays well below
  the real figure until that is fixed.
- The Cache section still says reads cost "roughly a tenth of fresh input". For the current Opus and
  Sonnet models it is a twentieth, and for Fable 5.2 a fortieth.

## Checks run

| Check | Result |
|---|---|
| Typecheck, root and electron | exit 0 |
| `electron/src/main/usage.test.ts` | 84 passed |
| `src/renderer/components/tuning/tuning-plan-reading.test.ts` | 6 passed |

I did not run the full suites or the build. No touched test failed and no shared test setup changed.

## Recommendation

Merge. Code should add the L2 assertion and the Vertex and dotted forms from L1, for example in the
large-transcript task, which matters more for the total the user sees.
