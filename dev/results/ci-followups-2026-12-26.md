# Follow-ups to the electron checks in CI

Branch `operator/ci-followups`, from main 9672f3c. Not pushed, and no workflow was started. It answers
`ci-electron-checks-review-2026-12-25.md` (Review #5633). Only the two workflow files changed.

## Changes

**(a) `electron.yml`: one line added.** `npx --no install-electron` in the step "Shell deps (Node ABI, no
electron-rebuild)" of the job `test`, before the line that loads the native modules. Nothing else in the
file differs: triggers, secrets, permissions, job order and the job `release` are as they were.

- Affected directly: that step. It now downloads Electron, which the job already did later, inside the tests.
- Affected after it: the step "Shell typecheck + tests", which finds Electron in place.
- The job `release` has `needs: test`. If the download fails, it does not start, so nothing is signed,
  notarized or published. It installs its own copy of everything and takes nothing from `test`.

**(b) C1.** When `jq` fails, the last step of `build.yml` prints "Could not read the test report." in the
log and on the summary page. It does the same when the report holds no data.

**(c) C2.** The step prints "Test files that did not load: N" with their names. It also names the files
that contain lock tests, because the number alone does not show a partial rename: one of the two files is
then missing from the line. The message about a rename appears only if no lock test is found and every file loaded.

**(d) C3.** `permissions: contents: read` at the top of `build.yml`, for both jobs. Nothing in them needs more:

- `actions/checkout` reads the repository, and the README of `setup-node` v4 names `contents: read` as
  the permission it needs.
- The cache and the summary page do not use this token. The first run on the runner already had a
  read-only token (contents, metadata and packages) and saved the cache.
- The change removes `packages: read`. No package comes from GitHub's registry: every address in both
  lockfiles is `registry.npmjs.org`, and there is no `.npmrc`.

## Checked locally

Both files parse. The steps were read from the workflow files and run with `bash -e`, as GitHub does.

**`electron.yml`, clean clone, empty npm and Electron caches, Node 22.24.0:** "Install root deps" and "Shell
deps" passed. Nine test files (218 tests), among them four that load Electron and the lock tests, then
passed with no download during the tests. I did not run the whole suite again.

**Failed download** (Electron removed, download address unreachable): "Shell deps" fails with `TypeError:
fetch failed`, and the line after it does not run.

**The summary step**, on a real report and on changed copies. It exited 0 every time.

| Report | Result |
|---|---|
| Real | 18 ran, 0 skipped, both files named, 0 did not load |
| Cut off; only a line break; `testResults`, `assertionResults` or `fullName` missing | "Could not read the test report." in the log and the summary |
| zsh lock file did not load | 9 ran, only the bash file named, 1 did not load (named) |
| Both lock files did not load | 0 ran, 2 did not load (named), no message about a rename |
| zsh lock tests renamed | 9 ran, only the bash file named, 0 did not load |
| All lock tests renamed | asks to update the step |
| All lock tests skipped | 0 ran, 18 skipped, each one listed |
| No file | "The tests did not run" (log only, as before) |
| A file that really does not load | the test step exits 1, and the file is named |

The step only reads the report. The test step has no `continue-on-error`, so its failure still fails the job.

## What the first run on the runner showed

Run 51956080346, main 9672f3c, before this branch. Both jobs passed.

- **`lockf` on macos-15 takes a descriptor:** 18 lock tests ran, 0 skipped. All 1727 tests passed.
- `electron` took 2 min 16 s and `test` 1 min 18 s. The electron install took 15 s, the typecheck 17 s and
  the tests 83 s.
- The npm cache was empty and was saved in 5 s. Whether it saves time shows only from the second run on.
- `last-run.test.ts` again logged a write after its folder was removed. It passed. The recommendation for
  Code stands: make the tests wait for that write.

## Only a runner or a release can confirm

- On the next push to main: that both jobs pass with the new `permissions` block, and that the cache is
  restored (the job `electron` should print a cache hit).
- On the next release tag: that "Shell deps" passes on the runner and that "Downloading Electron binary" no
  longer appears among the tests. `electron.yml` can also be started by hand, but **that is not a test
  run**: it would sign, notarize and create a release on this repository.
