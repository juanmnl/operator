# Review: operator/ci-followups @ a381cbd

Two commits from main 9672f3c. Reviewed 2026-12-26.

**Verdict: MERGE.** I found no defects. C1, C2 and C3 from review #5633 are fixed as asked, and the
release workflow differs from main by the one intended line.

## 1. electron.yml

- **Only difference:** `npx --no install-electron` in "Shell deps (Node ABI, no electron-rebuild)" of job
  `test` (`electron.yml:54`). The text diff shows one added line. After removing it, the parsed file is
  equal to main's.
- **Where it runs:** the step has `working-directory: electron`, and the line comes after
  `npm ci --ignore-scripts` and the rebuild. The electron package in the lockfile provides the command.
- **A failure stops the step:** neither the step nor the file sets a shell, so GitHub uses
  `/bin/bash -e`. The log of run 51956080346 shows that shell for the `run:` steps of build.yml, which
  set none either. I ran the step's text with `bash -e`, a stand-in for `npm` and the real `npx`:

  | Case | Result |
  |---|---|
  | Download address unreachable | `TypeError: fetch failed`, exit 1, the `node -e` line does not run |
  | Command missing | `could not determine executable to run`, exit 1, the `node -e` line does not run |

- **Nothing is released when `test` fails:** `release` has `needs: test` and no `if:`, and `test` has no
  `continue-on-error`. The two `if:` conditions on steps of `release` only choose between publishing the
  feed and the dry run. All signing, notarizing and publishing is in `release`.
- **The download cannot change the package:** the two jobs run on separate machines. The file uses no
  cache and passes no artifact between jobs. `release` checks out the repository and runs its own
  `npm ci` in both folders.
- **No new code runs in `test`:** the tests already started this download from the same package.

## 2. build.yml permissions

`contents: read` applies to both jobs, and neither job overrides it. It is enough:

- The only actions are `checkout@v4` and `setup-node@v4`. No step uses `gh`, a secret or the token.
- The npm cache and `$GITHUB_STEP_SUMMARY` do not use this token's permissions. In run 51956080346 the
  token had only read access (contents, metadata, packages), and the cache was saved.
- The block removes `packages: read`. Every address in both lockfiles is `registry.npmjs.org`, and the
  repository has no `.npmrc`.

Apart from this block, the comments and the summary step, the parsed file is equal to main's.

## 3. The summary step

I took the step from the branch and ran it on a real report (five electron test files, 124 tests, from
the previous review) and on 19 changed or missing copies, each with `bash -e` and with
`bash -eo pipefail`. It exited 0 in all 40 runs.

| Report | Output |
|---|---|
| Real | 18 ran, 0 skipped; both lock files named; 0 did not load |
| zsh lock file did not load | 9 ran, only the bash file named, 1 did not load (named) |
| Both lock files did not load | 0 ran, 2 did not load (named), no message about a rename |
| zsh lock tests renamed | 9 ran, only the bash file named |
| All lock tests renamed | asks to update the step |
| All renamed and another file did not load | "Files: none", the other file named, no message about a rename; the job is red already |
| All lock tests skipped | 0 ran, 18 skipped, each listed |
| One lock test failed | counted as ran |
| Todo and pending tests | counted and listed as skipped |
| Test name with `$(...)`, backticks and a line break | printed, nothing executed locally; on GitHub a new line that starts with `::error::` would show as an annotation, without failing the job |
| No test files in the report | 0 ran, asks to update the step |
| Cut off, only a line break, `null`, `testResults` missing, a test or file name missing | "Could not read the test report." in the log and on the summary page |
| A valid report followed by broken text | the list, then "Could not read the test report." |
| Empty or missing file | "The tests did not run" |

- **C1 is fixed:** a `jq` error is now reported, with and without pipefail.
- **C2 is fixed:** files that did not load are named, and a partial rename shows as a missing file name.
  The names are right on the real report: the tests are defined in `heavy-slots-shell-tests.ts`, but
  vitest records them under the two test files that call it, and those are the names printed.
- **A failed test step stays failed:** this step only reads the report, and the test step has no
  `continue-on-error`.

## Infra's write-up

The figures I checked against run 51956080346 are right: both jobs passed on 9672f3c, 18 lock tests ran
with 0 skipped, 1727 tests ran, and the job times match.

## Not run

- No test suites, no typechecks and no clean install. The real report is from the previous review.
- No workflow was started. The new `permissions` block and the cache restore are first confirmed by the
  next push to main, and the new line in electron.yml by the next release tag.
- The step ran here with jq 1.7.1; I did not check the runner's jq version.
