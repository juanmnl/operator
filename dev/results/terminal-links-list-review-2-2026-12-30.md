# Second review: Artifacts tab (terminal links list)

Date: 2026-12-30. Branch `operator/terminal-links-list` @ `a0d3fd2`. I read only the fixes, `992b40c..a0d3fd2`, and checked them against main `118d907`.

## Verdict: HOLD

K1 is not fixed for real Claude Code output. When a reply lists addresses in a bulleted or numbered list, and a later one starts with an earlier one, the earlier one is usually missing from the tab. K2, K3, K4, K5 and the nits are fixed. The next review needs to cover only the change for K1.

## Findings

### K1, medium: addresses in a list are still dropped
`src/renderer/lib/lane-links.ts`, `completes()`.

I ran the installed Claude Code 2.1.358 in a pty, with its own config folder and a local stand-in for the API, and gave its output to the scanner. This reply is enough:

```
- http://localhost:5061
- http://localhost:5061/admin
```

The tab lists only `/admin`. The same happens with `1.` and `2.` in front.

| List in the reply | Lists that lost an address |
|---|---|
| Bullets | 12 of 14 |
| Numbers | 6 of 6 |
| Bullets with a label (`App:`, `Admin:`) | 0 of 6 |
| Table | 0 of 4 |

These are four captured sessions, at 80, 89 and 100 columns, with 178 printed addresses. 24 are missing.

**Why the new check does not help.** Claude Code draws the list marker in one frame and the address in the next. In the second frame it skips the marker with a cursor move, so the scanner sees only blanks before the address. Two rows then have the same text before the address, also when their markers differ. The write-up calls this a remaining case. It is the normal case for a list, and a list of local addresses is a likely thing for the tab to show.

**One effect the other way.** In two of the four sessions, one cut-off address now stays in the list. It was drawn after `Open` in the first frame and after blanks in the next, so the two no longer match. The code before this fix had none.

**Suggestion.** Cut-off addresses came only from addresses that do not fit on one row. An address is then half-written only if it and the text before it reach the right edge. I tried this in a scratch copy, in place of the check on the text before it:

| Check | Missing | Cut-off addresses listed |
|---|---|---|
| Now | 24 | 2 |
| No check at all | 0 | 36 |
| Only when it does not fit on one row | 0 | 0 |

Design should confirm it with the half-written address seen in the live lane.

The captures and the scripts are in `dev/results/terminal-links-list-review-2-2026-12-30/`. `score.cjs` there says how to run them, and can be used as a test for the fix.

### S1, low: the scanner needs more CPU time for output full of addresses
Measured in CPU time: a log with an address on every line went from 8.0-8.4 to 5.5-5.8 MB/s, and a list of image paths from 6.4-6.8 to 4.8-4.9 MB/s. Output without addresses went from 105-110 to about 96 MB/s. The 8 ms turns still limit what the UI feels.

It shows in the tests. "reads 2 MB of output … within four seconds" failed in 2 of 4 runs here (4.2 and 4.4 s), on a machine with a load of about 50. The commit that raised two time limits did not raise this one.

### S2, low: a link inside the lane's folder can point outside it (K5)
The check is on the text of the path, so a symlink in the lane's folder or in `/tmp` still leads to a read without asking. **This should not block.** Main accepts only a regular image file, the picture stays in the app, and whoever makes the link already runs as the user. The cost is a possible macOS privacy prompt. Main already resolves the real path, so it could be the one to refuse.

### Nits
- A thumbnail read for one lane is shown in another lane where the file is outside. It is not read again there, so it can be out of date.
- In `AppPreviewPanel.tsx`, the comment for `onVisitEnd` now stands above the new `visitReturnsToList`.

## The seven points in the brief

1. **K1:** not fixed, see above. My two reproductions from the first review now list both addresses.
2. **K2: fixed.** With my generator, 20,000 texts per width:

   | Columns | Right address missing, before | Now | Extra wrong address, now |
   |---|---|---|---|
   | 80 | 4.1% | 0 | 0 to 1.3% |
   | 120 | 2.6% | 0 | 0 to 0.8% |
   | 160 | 1.4% | 0 | 0 to 0.5% |

   The extra ones appear only when the text can fill the row to its last column. Two items for an address cut over two rows is acceptable: nothing printed is lost, and Claude Code writes its addresses as hyperlinks, which are read whole.
3. **K5: fixed, apart from S2.** `..`, `%2e%2e`, a sibling folder with the same beginning, `/tmpfoo`, `/tmp/../Users/…` and `/private/var/db` all need Show. Doubled slashes, a trailing slash on the lane's folder, `/private/tmp` and `/private/var/folders` are handled. A path in different upper or lower case needs Show, which is the safe side. By reading: the read on a repeated print and the rebuild after a reload go through the same check, and a reload forgets earlier Show presses.
4. **K3 and K4: fixed.** 24,000 characters of `../` take under 1 ms (1.4 s in the first review). 500 items keep 0.5 MB from 16 K chunks and 0.3 MB from 64 K chunks (16.9 and 65.8 MB before).
5. **Main:** only the file's modified time is added to the two answers. The 32 tests of `image-preview.test.ts` pass.
6. **Panel toggle:** the toggle works in every layout, by the tests, which go through all states. Nothing refers to the removed rule any more.
7. **Longer time limits:** both tests are slow by nature. One draws 500 rows in jsdom and took 2.2 s alone, against 3.8 s on the commit before the fixes. In Chromium the list scrolled well in the first review. The other reads 32 MB of text.

**`tildePath`:** confirmed. It replaces any `/Users/<name>` or `/home/<name>` with `~`, so `/Users/Shared/x` and another user's folder are shown wrongly. It is also used in the project rail, the project gallery, the worktree overview, the Environment settings and the Image tab. It only affects what is shown. It is older than this branch, so it is a separate small task.

## Merging into main `118d907`
One conflict, in `dev/mock-bridge.ts`. Keep the `terminalKeptOutput` line from this branch and the `captureLaneOutput` line from main, which returns an object. Resolved that way, all three typechecks pass, and so do 195 renderer tests in 10 files and 45 electron tests.

## What I ran
- Typechecks (root and both electron configurations) on the branch: pass.
- Touched tests on the branch: 175 renderer tests, all pass except the time limit in S1. 32 electron tests pass.
- Claude Code ran only against the local stand-in. `~/.claude/settings.json` is unchanged.

Not run: the full suites and the Electron app.
