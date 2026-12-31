# Review: lane capture fixes

Date: 2026-12-30. Branch `operator/lane-capture-fixes` @ `074558f`, last code commit `1c0ffac`. From main `a96fd71`.

## Verdict: MERGE

L1 to L4 are fixed, except for a very small window left in L4 (C3). No finding below blocks the merge. C1 is worth a small follow-up by Code.

## Findings

### C1, low: the size history has no limit while a lane prints little
`electron/src/main/terminals.ts`, `noteSize` and `keptOutput`.

Old sizes are removed only when a new size arrives, and only if they are older than the oldest kept output. A lane that prints nothing while its window is resized keeps every size.

- 5,000 resizes with no output kept 5,001 entries.
- After 5 MB more output with no resize, a capture still listed all 5,001, each with `fromByte: 0`. Only the last of them applies.
- The next resize brought the list back to 2 entries.

The effect is small. An entry is a few numbers, a panel drag resizes the lane only when released, and the list is freed with the lane. The comment "Only as far back as the kept output" is not true in this state, and the long list makes `capture.json` harder to read.

Suggestion: when no output arrived since the last size, replace that entry instead of adding one. Remove old sizes in `keptOutput` too.

### C2, low: closing the lane during the wait loses the capture and gives a wrong message
`src/renderer/lib/lane-capture.ts`, `captureLane`. The pane is looked up again after the wait of up to 2 seconds. If the lane was closed meanwhile, there is nothing to write, and the message says "This lane has had no terminal since Operator started". That is not true for this lane. The wait itself ends correctly, after its limit. The user has to close the lane within 2 seconds of asking for the capture.

### C3, low: a link swapped in after the check is still followed
`electron/src/main/lane-capture.ts`, between `lstat` and `chmod`. I replaced the folder with a link at that point: the capture was written in the link's target, and the target's mode changed from 755 to 700. This needs a program that already runs as the user and hits a very short window, and such a program can read the captures anyway. The case from L4, a link that is already there, is refused and its target is not touched. A second check just before writing would make the window smaller, but would not close it.

### Nits
- The `sizePx` test accepts any number. It passes when the size is always 1 × 1.
- `fromByte` can be greater than the length of `history.bin`, when the newest output has not left main's batcher yet (by reading). The README and `capture.json` do not say so.
- README: "Other users of this Mac cannot open the folder" is true for ordinary users. An administrator can.

## The six cases in the brief

1. **The wait (L2).** It reads a counter and listens to one xterm event. I recorded calls to write, resize, focus, scroll, refresh and clear on the terminal during the wait: none. With the terminal disposed during the wait, it ended after 1,504 ms with a 1,500 ms limit, and no timer was left. In the normal case it ended after 91 ms for 30,000 rows. It does not hold up output or the UI while it waits. The buffers, the held output and `unparsedChars` are read together after the wait, so they agree with each other, also at the limit.
2. **Size history.** See C1. Offsets stay right after older output is dropped: 29 checked with mixed output and resizes, 0 wrong. The entry is added after the pty was resized, so it cannot delay or reorder a resize. A resize that fails is not recorded.
3. **Suspended lane (L1).** The message and `history.gone` are right.
4. **Linked folder (L4).** See C3.
5. **README (L3).** Accurate, apart from the nit above.
6. **64 MB and shape check.** 10,200 rows of 500 letters are 4.9 M characters. The same number of rows, each with 250 family emoji (500 columns), is 26.8 M. The limit is 67.1 M (64 Mi), so an ordinary full capture is not refused.

**The tests that Code did not check:** I broke each field and ran the tests. `mouseTracking` always `none`, `atBottom` always true and `sizePx` always null each fail a test. `sizePx` always 1 × 1 does not.

## Merging

| With | Result |
|---|---|
| main `a96fd71` | Clean |
| `operator/terminal-scroll-hold` | Clean. All three typechecks pass on the merge. |
| `operator/terminal-links-list` | One conflict, in `dev/mock-bridge.ts`. |

For the conflict, keep the `terminalKeptOutput` line from the links branch and the `captureLaneOutput` line from this branch, which returns an object. Resolved that way, all three typechecks and 41 related tests pass.

## What I ran
- Typechecks (root and both electron configurations): pass.
- Touched tests: 35 electron tests (with the batcher's) and 12 renderer tests pass.

Not run: the Electron app, a capture of a real lane, and the full test suites.
