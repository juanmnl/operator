# Electron checks on every push to main

Branch `operator/ci-electron-checks`, from main 2279359. Not pushed. One workflow file changed:
`.github/workflows/build.yml`. No test and no application code changed.

## What changed

`build` has a second job, `electron`, on `macos-15` with Node 22. It runs beside the existing job
`test`, which is unchanged (same steps, names and Node 20). The new job:

1. installs the root dependencies (the electron typecheck uses the root's `tsc` and types),
2. installs `electron/` as the `test` job of `electron.yml` does (`npm ci --ignore-scripts`, then
   `npm rebuild better-sqlite3 node-pty esbuild`), and also downloads Electron
   (`npx --no install-electron`),
3. runs `npm run typecheck`, `npm run build:main` and the electron tests,
4. lists the skipped tests in the log and on the run's summary page.

It is a separate job so that a failure in one set of checks does not hide the other, and so that the
wait for a result grows less. `timeout-minutes: 20` ends a test that hangs.

## A defect found: Electron was downloaded during the tests

The `electron` package (43.4.1) has no install script. It downloads its binary when it is first
loaded. After a clean install that happens inside the test run, and several test files load the
package. When two do so at the same time, both unpack into the same folder and one fails with
"Electron failed to install correctly".

- My first run of the new job failed this way: `updater.test.ts` did not load, and its 25 tests did not run.
- With four loads at once, at least one failed in 6 of 6 rounds.
- The `test` job of `electron.yml` has the same weakness. All nine release logs I read (0.28.0 to
  0.31.1) contain "Downloading Electron binary" once, so it has not failed there yet.

The new job downloads Electron before the tests. I did not change `electron.yml`. **Recommended:** add
the same line, `npx --no install-electron`, to its step "Shell deps", so that a release cannot fail
for this reason. This belongs to Infra.

## The six questions

**1. Heavy-run tests with real locks.** The last step prints, for example, "Heavy-run tests with real
locks: 18 ran, 0 skipped", and names each skipped test with its reason. Checked locally with the
locks working, with the probe changed to report no usable `lockf` (0 ran, 18 skipped, reason shown,
job still passes), with a failing test (the job fails), and with no results file.

**2. Native modules.** `electron/` has two, better-sqlite3 13 and node-pty 1.1. The tests run under
Node, so they need modules that Node can load. An ordinary `npm ci` in `electron/` does rebuild them
for Electron, through the `postinstall` script. Both use Node-API, which does not depend on the Node
version: after that rebuild they still loaded under Node 22, and four test files that involve them
passed (97 tests). The crash described in `electron.yml` therefore did not occur with today's
versions. I kept the release workflow's method because it skips a compilation that the tests do not
need. On the runner that install step took 10 to 11 s in the last three releases. The Electron
download took 6 s here.

**3. Tests that need something from the machine.** None failed or was skipped in an environment like
the runner's: empty home folder, no git identity (and git told not to guess one), no `claude` on the
PATH, `/bin/bash` as the shell. The tests bring their own: the git tests set an identity in their
repositories, the usage tests write a stand-in `claude`, and the tests that touch the home folder
point it to a temporary one. This run was on a Mac with a display, so the lack of one was not tested
here. The suite has passed on the runner at each release from 0.28.2 to 0.31.1.

**4. Known flakes: no retry is warranted, and none was added.** Of 33 runs of the release workflow, two
failed in the test job: one from the native module crash in August, one from an APFS check in 0.28.1.
Neither was a flake.
- `last-run.test.ts`: the last five release logs show "[last-run] write failed: ENOENT", a write that
  arrives after the test's folder was removed. That is probably the race behind the ENOTEMPTY seen
  once, with the two steps in the other order. **Recommended for Code:** make the tests wait for that
  write, as two of them already do with `await run3.sync()`. A retry would hide it.
- `worktree.test.ts`: the file took 22 to 55 s on the runner. The slowest single test of any electron
  file in those nine logs took 13.5 s, and the limit is 30 s.

**5. Time and cost.**

| | Before | After (estimate) |
|---|---|---|
| Job `test` | 88 to 90 s | the same |
| Job `electron` | none | about 2.5 min |
| Wait for the result | 1.5 min | about 2.5 min |
| Runner time per push | 1.5 min | about 4 min |

The estimate adds the release job's step times (install 10 to 11 s, typecheck and tests 73 to 86 s) to
the Electron download and the 66 lock tests in the two shell files, which are newer than 0.31.1. The
repository is public, and GitHub does not charge public repositories for standard runners.

`setup-node` accepts both lockfiles, so npm's cache is on for the new job. Expect little from it: here
a full cache (113 MB) saved about 2 s on the root install and nothing measurable on `electron/`, and
the runner has to download the cache first. If the first runs show no gain, remove those four lines.

**6. The renderer tests** keep their step, their name and their job.

## Checked locally

I ran the job's own `run:` blocks, read from the workflow file, in order, in a new clone with an empty
npm cache and Node 22.24.0:

| Step | Result | Time here |
|---|---|---|
| Install root deps | passed | 6.5 s |
| Install electron deps | passed | 27.9 s |
| Electron typecheck | passed | 30.4 s |
| Electron main build | passed | 0.7 s |
| Electron tests | 88 files, 1727 tests passed | 61.3 s |
| Skipped electron tests | 18 lock tests ran, 0 skipped | 0.0 s |

An earlier run with two test workers also passed all 1727 tests, in 137 s. The Mac was busy, so these
times say little about the runner. Two comments in the workflow were reworded after the full run.

## Only a run on the runner can confirm

- whether `lockf` on `macos-15` takes a descriptor, and so whether the 18 lock tests run there,
- whether the lock tests' timing holds on the runner's slower machine,
- the real duration, and whether the npm cache helps,
- that the summary page shows the list as intended.

`build` also has a manual trigger (`workflow_dispatch`), so once the branch is pushed it can be run
there before the merge: `gh workflow run build.yml --ref operator/ci-electron-checks`. Pushing needs
the user's approval.
