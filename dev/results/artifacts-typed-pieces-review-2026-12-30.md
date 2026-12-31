# Review: pieces of typed addresses in the Artifacts list

Date: 2026-12-30. Branch `operator/artifacts-typed-pieces` @ `bff37d8`, code `a383778`, from main `49ed9bb`. It merges without conflicts into `49ed9bb` and into the current main, `e60b426`.

## Verdict: MERGE

The fix gives the figures I measured in #6469, and none of the captured replies lost an address. No finding blocks it.

## Findings

### T1, low: a program that redraws can lose a short address
A plain-text address is dropped when all of this is true: a longer address that starts with it follows within 10 s, the text before both is the same, the cursor moved up in between, and the short one is not drawn again. Only the list in the Artifacts tab loses it. The terminal still shows it, and it returns to the list when it is printed again.

I fed typical output to main's code and to the branch:

| Output | Listed on main | Listed on the branch |
|---|---|---|
| Vite: Local and Network | 2 | 2 |
| Vite clears the screen, then prints two Local addresses | 2 | 2 |
| Next.js: Local and Network | 2 | 2 |
| A list of pages, plain lines | 3 | 3 |
| Lines with a time in front, with a spinner under them | 2 | 2 |
| A list of pages with a spinner under it | 3 | 1 |
| `GET <a>`, then `GET <a>/api`, with a spinner under them | 2 | 1 |
| Bare addresses growing row by row in a Claude Code command result | 3 | 2 |

**How likely:** a dev server does not hit it. Its Local and Network addresses do not start with each other, and it does not move the cursor up between them. A tool that lists pages of one site above a spinner does. The last row can happen in a lane when a running command prints such a list. I wrote that output by hand from how Claude Code redraws; I have no capture of a running command.

It does not block: the pieces on main appear with ordinary typing, and this loss needs an unusual output.

### T2, note: the fixtures can stay as they are
The three files are about 500 KB on disk and 40 KB compressed, which is roughly what they add to the repository. Only the test loads them. Trimming them would risk removing the redraws that the test needs.

## The four points
1. **Captures.** All six reply captures were still in my scratch folder, so I ran all of them, read by read and all at once: 58, 58, 31, 31, 31 and 31 addresses, 0 missing and 0 cut off in each.

   | Typed or pasted, lane | Pieces on main | Pieces now | Missing on main | Missing now |
   |---|---|---|---|---|
   | Typed at 100 ms a key, working | 13 | 2 | 0 | 0 |
   | Typed at 2, 5 and 30 ms a key, working | 13 | 3 | 1 | 1 |
   | Pasted or sent by Operator, working | 4 | 1 | 0 | 0 |
   | Pasted or sent by Operator, idle | 0 | 0 | 0 | 0 |

   For the four captures typed into an idle lane, the lists are the same as on main.
2. **The stated cost:** see T1. Design describes it correctly.
3. **Privacy.** I searched the fixtures for user names, home and scratch folder paths, keys and email addresses, and found none. The folder path is replaced with `/tmp/xxx…`. The start screen still shows the Claude Code version and "Opus 5.6 · API Usage Billing", as in the two captures already in the repository.
4. **Memory and cost.** 40 lanes use 5.9 MB, against 5.8 MB on main. Processor time for 3.1 MB of output full of links rose by about 8 %, from 214 to 232 ms (middle of three runs). The existing cost test passes.

## What I ran
- Typechecks (root and both electron configurations): pass.
- Touched tests: 90 pass.
- The captures and my own output samples, with the scanner of main and of the branch.

Not run: the full suites and the Electron app.
