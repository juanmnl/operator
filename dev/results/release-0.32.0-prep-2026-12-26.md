# Release 0.32.0: preparation and checklist

Branch `operator/release-0.32.0`, from main b1f6f96. Nothing was tagged, pushed or published, and no
workflow was started. Pushing main and pushing the tag each need the user's approval.

## What is on the branch

- **Version:** `electron/package.json`, 0.31.1 to 0.32.0. It is the only file that carries the version.
  `electron/package-lock.json` still says 0.20.0, as in every release since then. The root `package.json`
  (0.16.0) and `src-tauri/` belong to the old Tauri app and stay as they are.
- **Notes:** `electron/release-notes/0.32.0.md`. The workflow puts this file on both release pages and in
  `latest.json`.
- The updater code, the signing setup and the keys are unchanged since 0.31.1. In `electron.yml` the only
  change since then is the line `npx --no install-electron`.

**The 0.22.0 warning is back in the notes.** The update bug is in the code of every version I checked from
0.18.1 to 0.22.0, and an old copy cannot be fixed from outside. Such a copy is offered the newest release,
so the warning has to be in the newest notes. Only the 0.23.0 notes had it. Remove the last paragraph if
nobody can still have one of those versions.

**One point in the brief is worded differently.** An update restarts Operator, so lanes come back with the
new limit on tests and builds. The notes say that a lane has to be started or restarted in this version.

## Checked

| Check | Result |
|---|---|
| Root typecheck, electron typecheck, `build:main` (clean clone, Node 20 as in the release job) | exit 0 |
| Unsigned package built with `release.mjs`: version, icon, terminal start, MCP server as plain Node | passed, version 0.32.0 |
| `assert-heavy-hook.mjs` on that package | passed |
| The same check with a missing hook and with a wrong script | says what is wrong and where to look |
| The workflow's version gate, run locally | `electron-v0.32.0` publishes; `electron-v0.32.0-rc.1` does not; `electron-v0.32.1` is refused |
| The workflow's notes step, run locally | finds the file and builds the page |
| Tag or release 0.32.0 | does not exist yet on either repository |

The package was a check copy with another name and bundle id. I left out the one check that starts the app
in its own form (`--mcp-serve`), and stopped before notarization. I did not sign anything or run the full
suites. The first line of the notes was reworded after the package was built.

**Not verified:** the new features in the installed app, and the hook check on a signed package.

## Cutting the release

Run in the main checkout, `/Users/juanmnlcornejo/Developer/operator`.

1. Merge, and check that main holds the right version:
   ```
   git switch main && git fetch origin && git status -sb
   git merge --ff-only operator/release-0.32.0
   node -p "require('./electron/package.json').version"     # 0.32.0
   ```
   If main has moved on, use `git merge --no-ff` and check that the notes still describe what is on main.
2. **Needs approval.** Push main, and wait for the `build` workflow on that commit to pass:
   ```
   git push origin main
   gh run list --workflow build.yml --limit 1
   gh run watch <run id> --exit-status
   ```
3. **Needs approval. This publishes.** Every installed copy is offered the update, and that cannot be undone
   for a copy that has installed it. The tag is lightweight and is pushed by name:
   ```
   git tag electron-v0.32.0
   git push origin refs/tags/electron-v0.32.0
   gh run list --workflow electron.yml --limit 1
   gh run watch <run id> --exit-status
   ```
   Never `git push --tags`. The 0.31.1 run took about 9 minutes.
4. Check what was published. A green run alone does not prove it:
   ```
   gh release view v0.32.0 --repo juanmnl/operator-releases --json isDraft,assets --jq '.isDraft, .assets[].name'
   F=https://github.com/juanmnl/operator-releases/releases/latest/download
   curl -fsSL $F/latest-mac.yml | head -1
   curl -fsSL $F/latest.json | jq '{version, sig: (.platforms["darwin-aarch64"].signature | length)}'
   D=$(mktemp -d) && gh release download v0.32.0 --repo juanmnl/operator-releases --dir $D && (cd $D && shasum -a 256 -c SHA256SUMS.txt)
   ```
   Expected: not a draft, six assets, both feeds at 0.32.0, a signature that is not empty, three files OK.
5. Update `dev/HANDOFF.md` and the hub note. Installing the update on this Mac ends the running lanes, so the
   user chooses when.

**Do not start `electron.yml` by hand.** It has no dry run. A manual start signs, notarizes and creates a
release named `electron-v0.32.0` on `juanmnl/operator`, together with that tag, which then blocks the real one.
The only rehearsal is a tag such as `electron-v0.32.0-rc.1`. It does not reach installed copies, but it
creates a public pre-release on `juanmnl/operator`. I do not think it is needed here.

## What the release workflow runs for the first time

| New | Where | If it fails |
|---|---|---|
| `npx --no install-electron` | job `test`, step "Shell deps" | The step stops with the download error (`fetch failed`), or with "could not determine executable to run" if the command is gone. The job `release` does not start. It has passed in the `build` workflow. Usually a network fault: rerun |
| Tests for the limit on runs, 18 of them with real locks | job `test`, step "Shell typecheck + tests" | A test is named in the log. They have passed on the runner in `build` |
| `assert-heavy-hook.mjs` on a signed package | job `release`, step "Build, sign, notarize, package", before notarization | One `::error::` line with the file to look at: hook not in the package, wrong answer, ended with an error, or not finished in 30 seconds. Nothing is published |

## If the workflow fails after the tag

First see which step failed: `gh run view <run id> --log-failed`. Then:

**Before "Create the release on juanmnl/operator".** Nothing is published.
- Network, Apple or runner fault: `gh run rerun <run id> --failed`. No new tag is needed.
- Notarization answers 403 "A required agreement is missing or has expired": the Apple account holder has to
  accept the agreement at developer.apple.com/account. Then rerun; the first retry may still get 403.
- A real defect: fix it on main and release it as 0.32.1, with its own notes file. Do not move the pushed
  tag. 0.28.0 and 0.28.1 were skipped in the same way.

**In "Create the release on juanmnl/operator".** GitHub's upload sometimes fails with 500 or 504 on the large
files, and `gh` then deletes the release it was creating. Check with
`gh release view electron-v0.32.0 --repo juanmnl/operator`:
- not found: `gh run rerun <run id> --failed`;
- it exists with all seven files: continue as in the next case.

**In "Publish the swap release to operator-releases".** Do not rerun: the job would stop at the release that
already exists on `juanmnl/operator`. Finish by hand, with the user's approval, from the main checkout.
Create the release empty and upload one file at a time:
```
D=$(mktemp -d)
gh release download electron-v0.32.0 --repo juanmnl/operator --dir $D
(cd $D && shasum -a 256 -c SHA256SUMS.txt)
node scripts/verify-updater-signature.mjs $D/Operator.app.tar.gz $D/Operator.app.tar.gz.sig

gh release view v0.32.0 --repo juanmnl/operator-releases      # expected: release not found
gh release create v0.32.0 --repo juanmnl/operator-releases --title "Operator 0.32.0" \
  --notes-file electron/release-notes/0.32.0.md --latest=false --verify-tag=false

for f in Operator_0.32.0_aarch64.dmg Operator.app.tar.gz Operator-0.32.0-arm64-mac.zip SHA256SUMS.txt latest.json latest-mac.yml; do
  for try in 1 2 3 4 5; do
    gh release upload v0.32.0 --repo juanmnl/operator-releases --clobber "$D/$f" && break
    sleep 20
  done
done

gh release view v0.32.0 --repo juanmnl/operator-releases --json assets --jq '.assets[] | "\(.name) \(.size)"'
gh release edit v0.32.0 --repo juanmnl/operator-releases --latest
```
Run the last command only when all six files are there. Until then installed copies keep seeing 0.31.1. For
0.25.0 the release was marked latest from the start; keeping it back until the end is new and untested.
Allow about 10 minutes for each large file. Then do step 4 above.

**A bad release is already published.** With the user's approval, `gh release edit v0.31.1 --repo
juanmnl/operator-releases --latest` stops it from being offered. Copies that have updated stay on 0.32.0
and need a 0.32.1.

**Never generate a new updater key** (`TAURI_SIGNING_PRIVATE_KEY`), whatever the error says. Copies that still
use the old Tauri feed accept only the current one.

## Recommended, not done

- **Infra, after this release:** let `electron.yml` create both releases empty and upload each file with
  retries, so that one failed upload no longer needs the steps above.

## First checks in the installed app (for the user)

1. A lane in auto mode runs several full tests or typechecks in a row and is not asked for permission.
2. With three lanes starting a full test at once, the third prints "[Operator] Waited …".
3. The plan-limit figures appear in the footer, and the Tuning page's costs look right.
4. With the window closed to the menu bar, a lane's question gives a notification, and a click opens that lane.
5. An image path and a `localhost` address in a terminal show a card and open in the side panel.
