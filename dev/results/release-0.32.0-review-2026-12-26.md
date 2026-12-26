# Review: release 0.32.0

Branch `operator/release-0.32.0` @ `072408c`, two commits from main `b1f6f96`. I read the code, the workflow, the
old tags and the write-ups. I ran no suite, build or app, and used `gh` and `git` only to read. "Not tested" below
means judged from the source or the command's help text.

## Verdict: MERGE

The version is right, the notes are true, and nothing but the version, the notes and the write-up changed.
Four points in the checklist (C1 to C4) should be followed when cutting the release. They are about how the commands
are run, so they do not block the merge. Infra can correct the write-up, or whoever cuts the release can apply them.

## Findings, by severity

### C1. The tag goes on whatever main is at that moment (low)

Write-up, step 3: `git tag electron-v0.32.0`

The command names no commit. The main checkout is shared, and other lanes commit write-ups to main there.

**Scenario:** main is pushed and `build` runs. Meanwhile a lane commits to local main. The tag then points at a commit
that was not pushed or checked by `build`. The version gate does not notice, because the version is the same. The
release workflow still runs its own tests, which limits the damage.

**Fix:** keep the commit that was pushed and tag that one:

```
SHA=$(git rev-parse HEAD)            # in step 2, right after the push
git tag electron-v0.32.0 "$SHA"      # in step 3
```

### C2. `gh run list --limit 1` can return the previous run (low)

Write-up, steps 2 and 3.

A new run takes a few seconds to appear. Until then the command returns the last one, which has already passed.

**Scenario:** the id of the previous `build` run is given to `gh run watch`, which has nothing to wait for. The tag is
then pushed before the new commit has passed.

**Fix:** add `--commit "$SHA"` to both `gh run list` commands. An empty answer then means "not started yet".

### C3. The upload recovery can mark an incomplete release as latest (low)

Write-up, "In 'Publish the swap release to operator-releases'".

The upload loop goes on to the next file after five failed tries, and prints no summary. The command that marks the release
latest is in the same block. The text below the block says to run it only when all six files are there, but a pasted
block runs it at once. The check before it prints names and sizes, not whether each upload finished.

**Scenario:** the zip fails five times and `latest-mac.yml` succeeds. The release becomes latest. Every installed copy is
offered 0.32.0 and the download fails.

**Fix:** put the last command in a block of its own. Before it, print `.state` for each asset (all six must say
`uploaded`), then download `v0.32.0` and run `shasum -a 256 -c SHA256SUMS.txt`, as step 4 does. That check works by tag,
so it does not need the release to be latest.

### C4. A release left half made is not covered (low, not tested)

Write-up, "In 'Create the release on juanmnl/operator'" and the section after it.

The two cases are "not found" and "exists with all seven files". If the runner stops during the uploads, or `gh` fails to
delete its own draft, a draft with some of the files can remain. A rerun would then stop at the existing release.
The same can happen on `operator-releases`, where the write-up expects "release not found" and gives no other case.

**Fix:** add the case: if the release is a draft or lacks files, delete that release with the user's approval, never its
tag, then rerun. On `operator-releases`, an incomplete release can be kept and only the missing files uploaded.

### N1. The updater warning is not exact for the oldest versions (nit)

Notes, last item. "Can close every lane and then not install the update" is true for 0.18.1 to 0.22.0. In 0.17.0 to 0.18.0 the
download fails before anything is closed, so those copies only stay on their version. Installing by hand is right
for all of them, so the wording can stay.

### N2. "Their costs were too high" has one exception (nit)

Notes, "Costs on the Tuning page". 0.31.1 ignored fast mode for Fable 5.2 and charged 10/50 dollars per million tokens. The
right fast price is 16/80, so input and output in fast mode were too low. It is true for standard use and for the
other two models.

## 1. The notes

Every statement was compared with main.

| Note | Result |
|---|---|
| Plan limits: 30 s before, 120 s now, retry after 2 minutes, nothing older than an hour | true (`plan-limits.ts`, both copies). The time and reason of a failure are shown |
| Costs: three models at older prices, unknown models at Opus 5.6 prices, the page says so | true, with N2 |
| Transcripts over about 512 MB counted, unreadable ones reported | true |
| Two runs at once, 5 minutes, "Tests and builds at once", "No limit", auto and bypass permissions mode | true; the names match Preferences. The setting is read on every command, so running lanes follow it |
| "A lane has to be started or restarted in this version" | true. The hook is written when a lane starts, a resumed lane included |
| Links: image card, address card, side panel, Preview with a way back, ⌘-click | true |
| Toasts: project and lane named, click opens the lane, bottom right | true. A toast whose lane has closed is not clickable |
| Needs-you notifications and the Dock badge with the window closed | true. In 0.31.1 closing the window ended both |
| No notice for a question from before a resume | true, but rare in 0.31.1: only when the conversation had moved to another file |
| Menu bar menu, ten lanes, "5 your turn" | true. Only lanes between turns are put together, and only from two up |
| Unsent dispatches and replies, 30 minutes, "not sent · too old when found" | true, and the label is exact |
| Hover cards, and links in a redrawn line | true |
| Known limits | true: `-w`, servers that look like something else, the raised time limit, the slow first load, the first start after the update |

- **Left out:** nothing important. The changes not mentioned are tests, CI and small internal fixes.
- **Not checked in the real app:** the sentence is there, in the same words as in 0.31.0 and 0.31.1.
- **Prose:** plain. No mannered wording found.

**The updater fault is in the old tags.** `updater.ts` is the same file in 0.18.1, 0.19.0, 0.20.0, 0.21.0 and 0.22.0. It
turns `autoInstallOnAppQuit` on after the download, but `MacUpdater.js` hands the update to macOS only if it was on
during it. It then ends the lanes and calls `quitAndInstall`, which has nothing to install. 0.23.0 fixes the order.

## 2. The version

`electron/package.json` is the only place. `release.mjs` takes the bundle version, the file names and `latest-mac.yml` from it. The
workflow's gate and `latest.json` read it too, and the app shows the version of its own bundle.
`electron/package-lock.json` stays at 0.20.0, as before. The root `package.json` and `src-tauri/` stay at 0.16.0 and are not read
for this. The gate accepts `electron-v0.32.0` and refuses a tag with another version. The notes file has the name both
workflow steps look for.

## 3. The checklist

- **Correct:** the tag name and the push by full ref, a lightweight tag like 0.31.1, both repository names, six files on one
  and seven on the other, three checksums, the feed addresses, and the warning about starting `electron.yml` by hand.
- **Checked on GitHub:** neither repository has a 0.32.0 release. The 0.31.1 run took just under 9 minutes.
- **Failure points:** right for a failure before the first release, for Apple's 403, for a real defect (0.32.1, tag not moved)
  and for a bad published release. C3 and C4 are the gaps.

**The new upload order is sound; keep it.** Installed copies always ask `releases/latest/download`. With the old order the new
release is latest while it is still empty, so update checks fail for as long as the uploads take. With the new order they
keep getting 0.31.1. Both options, `--latest=false` on create and `--latest` on edit, are in the installed `gh` 2.106.0.
The effect on GitHub is not tested. One check covers that: right after creating the empty release, `gh release list --repo
juanmnl/operator-releases --limit 2` must still show 0.31.1 as Latest. If it does not, continue with the uploads;
that is the old situation.

## 4. Files changed

Only the three files named in the request. No application, workflow, updater or signing file changed on the branch. Since
0.31.1, `updater.ts`, the dependencies and the signing part of `release.mjs` are unchanged, and `electron.yml` has one new line,
`npx --no install-electron`, as the write-up says.

## Not verified

The new features in the installed app, a signed package, and any command that writes to GitHub. I did not repeat Infra's
package build or its local runs of the workflow steps.
