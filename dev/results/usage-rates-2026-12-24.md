# Cost rates in `usage.ts` (2026-12-24)

Code lane. Branch `operator/usage-rates`, from main @ 556adcd. Code and tests: 63e5bda. Not merged, not pushed, not checked in the running app.

## Result

- The rates now match what Claude Code 2.1.357 charges. For Research's week (2026-12-16 21:41 to 2026-12-23 21:41 local), pricing every transcript gives **$4,596.58**, against $7,298.06 with the old rates and $4,597 from Research.
- **The app itself will show about $2,792 for that week, not $4,597.** A second defect, not fixed here, makes it skip every transcript over about 512 MB. There are four on this machine. See "The app cannot read four transcripts".

## Cause of the 59%

`rates()` matched family names as substrings. An id without its own row took its family's older price, and nothing said so. An id from no known family was charged at 5/25/0.50.

| Model | Was charged as | Old | New | Overstated by |
|---|---|---|---|---|
| Fable 5.2 | Fable 5, 10/50/1.00 | $2,595.59 | $1,128.53 | $1,467.06 |
| Opus 5.6 | Opus 5, 5/25/0.50 | $2,828.89 | $1,664.34 | $1,164.55 |
| Sonnet 5.6 | Sonnet 5, 2/10/0.20 | $227.94 | $158.07 | $69.87 |

Opus 5.5 ($1,454.99), Sonnet 5.5 ($190.42) and Haiku 5.5 ($0.24) were already right. These six are the only priced models in the last 8 days of transcripts. The only other value is `<synthetic>`, which is not a request and is skipped.

## Where the numbers come from

The price catalog can no longer be read from the binary. Claude Code ships compiled code since 2.1.339, and in 2.1.357 only names such as `tier_8_40_cache_read_0_20` are left. I ran the 2.1.357 binary against a local stand-in for the API that returned known token counts, and read what it charged for each token type. It used a dummy key and a temporary config, so no account and no usage. `dev/measure-claude-rates.mjs` repeats this for any installed version.

$ per million tokens, all measured from 2.1.357 except where noted:

| Model | Input | Output | Cache read | Write 5m | Write 1h | Fast: input / output / read |
|---|---|---|---|---|---|---|
| Fable 5.2, Mythos 5.2 | 8 | 40 | 0.20 | 10 | 16 | 16 / 80 / 0.40 |
| Fable 5.1, Mythos 5.1 | 10 | 50 | 0.25 | 12.50 | 20 | same as standard |
| Fable 5, Mythos 5 | 10 | 50 | 1.00 | 12.50 | 20 | same as standard |
| Opus 5.6, Opus 5.5 | 4 | 20 | 0.20 | 5 | 8 | 8 / 40 / 0.40 |
| Opus 5, Opus 4.8 | 5 | 25 | 0.50 | 6.25 | 10 | 10 / 50 / 1.00 |
| Opus 4.7, Opus 4.6 | 5 | 25 | 0.50 | 6.25 | 10 | 30 / 150 / 3.00 |
| Opus 4.5 | 5 | 25 | 0.50 | 6.25 | 10 | same as standard |
| Opus 4 (`claude-opus-4`) | 15 | 75 | 1.50 | 18.75 | 30 | same as standard |
| Opus 4.1, 4.0 | 15 | 75 | 1.50 | 18.75 | 30 | from the 2.1.300 catalog |
| Sonnet 5.6, Sonnet 5.5 | 2 | 10 | 0.10 | 2.50 | 4 | same as standard |
| Sonnet 5 | 2 | 10 | 0.20 | 2.50 | 4 | same as standard |
| Sonnet 4.6, 4.5, 4, 3.7, 3.5 | 3 | 15 | 0.30 | 3.75 | 6 | same as standard |
| Haiku 5.5, prompt up to 100,000 | 0.10 | 0.50 | 0.01 | 0.125 | 0.20 | same as standard |
| Haiku 5.5, prompt over 100,000 | 0.50 | 2.50 | 0.05 | 0.625 | 1 | not measured |
| Haiku 4.5 | 1 | 5 | 0.10 | 1.25 | 2 | same as standard |
| Haiku 3.5 | 0.80 | 4 | 0.08 | 1 | 1.60 | same as standard |

- Research's figures were right. They did not include cache writes or the fast price of Fable 5.2.
- Opus 4.1 and 4.0 could not be measured: 2.1.357 sends requests for them to Opus 5.6. Their price is unchanged from the 2.1.300 catalog.
- Two older ids also changed, and both were wrong before (found in Review #5115): `claude-opus-4-0` was charged 5/25 and is 15/75, and `claude-3-5-haiku` was charged 1/5 and is 0.80/4.
- Only Haiku 5.5 has a long-prompt price. `[1m]` has no price of its own.
- For Sonnet 4.x and 3.x and for Haiku 4.5 and 3.5, fast mode was measured on one model of each price group or not at all; no transcript from the last 8 days uses it.
- 2.1.358 was installed during this work. It charges the same standard and fast input rates for the six models in use.

**Check against real records.** Claude Code writes token counts and its own cost to `cost-state` records. All 977 totals for the five Opus, Fable and Sonnet models in the last 8 days match the new table to within rounding of the stored number. Haiku 5.5 totals cannot be checked this way, because they do not say which requests passed 100,000 tokens.

## What changed

- **Matching.** Rates are a table keyed by exact model id. A date, a provider prefix or suffix, and `[1m]` are removed first. `claude-opus-5-6` can no longer match `claude-opus-5`.
- **Unknown model.** It is charged at Opus 5.6 standard rates and marked `priceKnown: false`. The Tuning page then names the model and says its cost is an estimate. I chose this because Claude Code does the same (4/20/0.20, plus its own unknown-price flag), so the two totals stay close. Showing it as unpriced would leave its cost out of the total. The estimate can be wrong in either direction.
- **Aliases.** `opus`, `sonnet`, `haiku` and `fable` now mean the current models, as in 2.1.357. A bare `sonnet` used to be charged at 3/15.
- **Cache tokens.** Reads use their own rate; writes are 1.25 and 2 times input, which holds on every tier measured. A test uses uneven counts, so charging one type at another's rate fails.
- **Subagents.** They use the same table and are counted once. They are $78.25 of the $4,596.58.
- **Rounding.** Nothing is rounded before display.

## The app cannot read four transcripts

`load()` in `usage.ts` reads each file into one string. Node cannot make a string that long (`ERR_STRING_TOO_LONG`), and the error is swallowed, so the session disappears from the totals. 0.31.1 fixed the same limit in the lane tailer, but not here.

| Same week | Requests | Old rates | New rates |
|---|---|---|---|
| As the app reads it | 27,623 | $3,982.96 | $2,792.41 |
| Every transcript | 40,770 | $7,298.06 | $4,596.58 |

The four files are 588, 649, 697 and 1,102 MB. So the app was not showing $7,298: that figure is the old rates applied to every transcript. The app read $3,983 for this window, and the two errors partly cancelled. The page counts whole UTC days, so its own number differs a little.

**Recommendation (Code, separate task, before the next release):** read transcripts in parts in `load()`. I did not include it because this task was the rates. Until then the corrected rates make the app's total lower, and further from Claude Code's.

## Remaining difference from Claude Code's own records

$4,597 is Research's calculation from transcripts, not a total Claude Code stored. The stored figures are running totals per session, so I compared 1,743 sessions up to their last record in the window. Long sessions count from their last record before the window, or from their start.

| Same sessions, same span | |
|---|---|
| Recorded by Claude Code | $5,076.18 |
| `usage.ts`, every transcript, new rates | $4,852.36 |
| Difference | $223.82 (4.4%) |

- 1,705 of the 1,743 sessions agree within one cent.
- The rates do not cause the rest. For every model the records hold more tokens than the transcripts, so Claude Code made requests that it did not write there. For Haiku 5.5 that is 24M uncached input tokens, $10.54. I did not establish what the other requests were.
- 716 web searches at $0.01 are $7.16 of it. `usage.ts` does not count them.

## Checks

| Check | Result |
|---|---|
| Root tsc | exit 0 |
| Electron typecheck | exit 0 |
| Root vitest suite, one run | 164 files, 2783 passed, 0 failed |
| Electron vitest suite, one run | 79 files, 1342 passed, 0 failed |

New tests: one request per model with every token type, for 13 models including all six in use; one real recorded session ($3.94962); id variants; fast prices; four unknown ids; and the line on the Tuning page. Four existing tests were changed or removed because they asserted the family fallback.

## Left out

- `usage.inference_geo: "us"` costs 10% more (measured). Every request in the last 8 days is `global`.
- The Cache section of the Tuning page says cache reads cost "roughly a tenth of fresh input". On Opus 5.5, Opus 5.6, Sonnet 5.5 and Sonnet 5.6 it is a twentieth, and on Fable 5.2 a fortieth. The text was not changed.
