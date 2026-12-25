# Review: operator/ci-electron-checks @ 31f771c

Date: 2026-12-25. Three commits from main @ 2279359. Only `.github/workflows/build.yml` changes, plus the write-up.

**Verdict: MERGE.** I found nothing that makes the job pass when a check fails, or that affects a release. The findings below are low and concern what the last step says when something else has already gone wrong. None has to be fixed first.

Before the merge, a run on GitHub from the branch is still useful, as Infra says: two facts can only be seen there (whether `lockf` on the runner takes a descriptor, and the real duration). It needs a push, which is the user's decision.

## Findings

### C1. Low: an error in `jq` leaves the step green and the list empty

`.github/workflows/build.yml`, step "Skipped electron tests", `jq … | tee -a`

GitHub runs a step without a `shell:` setting as `bash -e`, without `pipefail`, so the step takes the exit code of `tee`. With a report that was cut off, or that lacks a key the filter reads, the step exits 0. The summary page gets nothing, and the only trace is one `jq: error` line in the log.

**Failure scenario:** a vitest update changes the report format. The job stays green, and the summary no longer says whether the lock tests ran.

**Fix (Infra, optional):** end the `jq` command with `|| echo "Could not read the test report."` inside braces before `tee`. The step should still not fail the job.

### C2. Low: a test file that does not load is missing from the counts, and one message is then wrong

Same step. Vitest writes a file that fails to load as an entry with no tests. The filter counts tests only, so that file is not mentioned.

| Case | What the step prints |
|---|---|
| Both lock-test files do not load | "No test has "with real locks" in its name any more. Update this step." The names have not changed |
| Only the zsh file does not load, or only its tests are renamed | "9 ran, 0 skipped" instead of 18, with no warning |

The test step itself fails when a file does not load, so the job is red in that case. A rename of some of the tests is the only case where the lower count appears in a green job.

**Fix (Infra, optional):** also print the number of entries in `testResults` that have status `failed` and no tests.

### C3. Low, not new: the workflow has no `permissions` block

`build.yml` relies on the repository's setting. That setting is read-only today: the log of the last `build` run shows `Contents: read` and `Metadata: read`. If someone changes it to write, for example for another workflow, the tests and every npm install script in both jobs run with a token that can push.

**Fix (Infra, optional):** `permissions: contents: read` at the top of the file. It covers both jobs.

## The six risky cases

**1. The `jq` step.** I took the step's script out of the YAML and ran it on a real report from five electron test files (124 tests, the three reporters exactly as in the workflow), then on changed copies of it.

| Report | Result |
|---|---|
| Real | "18 ran, 0 skipped", "124 ran, 0 skipped" |
| Missing, or empty | "The tests did not run", exit 0 |
| Cut off, or a key missing | nothing listed, exit 0 (C1) |
| No usable `lockf` | "0 ran, 18 skipped", each one named with the reason |
| All lock tests renamed | says so, and asks to update the step |
| Quotes, backticks, `$(…)`, a backslash in a name | printed as they are, nothing is executed |
| A line break in a name | splits the list entry, cosmetic only |
| `todo` tests, and tests whose `beforeAll` failed | listed as skipped |

The step cannot fail the job, and it cannot hide a failed test step: that step has no `continue-on-error`, and its exit code decides the job. Vitest exited 1 with the JSON reporter on when I gave it failing files.

If the runner's `lockf` cannot be used, the job is green with 18 lock tests skipped. That is intended and stated on the summary page, so someone should read it on the first run.

**2. `--ignore-scripts`.** The lockfile has four packages with an install script: `better-sqlite3`, `node-pty`, `esbuild` (all rebuilt) and `fsevents`. `fsevents` is optional, ships its binary and is only used for file watching. The shell's own `postinstall` is skipped on purpose, as in the release workflow.

`install-electron` exists in the locked version, 43.4.1. It exits 0 at once when Electron is already there, and prints the error and exits 1 when the download fails. If a later version removes it, `npx --no` exits 1 and installs nothing, so the job stops there. The message is then a general npm one ("could not determine executable to run").

**3. Security and scope.** The triggers are unchanged: a push to main, or a manual start, which needs write access. **Nothing runs on a pull request, from a fork or from this repository.** The job uses no secrets. The actions are the same two, `@v4`, as in the existing job. They are pinned to a major version and not to a commit, as before.

**4. Cache.** The key is the system, the processor type and one hash over both lockfiles, with no fallback key. I read this in the `setup-node` version the runner uses. A change in either lockfile means a full download, never a wrong package, and `npm ci` also checks each package against the lockfile. Only npm's download cache is stored, and only after a job that passed. `electron.yml` uses no cache, so nothing from this job reaches a release.

**5. `timeout-minutes: 20`.** Reasonable. In the 0.31.1 release the matching steps took 11 s (install) and 75 s (typecheck and tests). Even four times the 2.5 min estimate fits, and a hang ends after 20 minutes and not six hours. The `test` job still has no limit, as before.

**6. `electron.yml`.** Identical to main, and it does not depend on `build`. A release that pushes main and a tag together now starts three macOS jobs and not two.

Infra's recommendation to add `npx --no install-electron` to the release workflow's "Shell deps" step is right: the release job installs the same way and does not have that line.

## What ran

- Both workflow files parse, with the `yaml` package in strict mode. `actionlint` is not installed here, so GitHub's own rules were checked by reading only.
- Five electron test files, for the report: 124 passed.
- Read-only queries to GitHub: the token setting, recent runs and their step times.

Not run: the full suites, the clean install, the job on a runner. I did not repeat Infra's test of several files downloading Electron at once.
