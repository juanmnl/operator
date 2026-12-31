# Release 0.33.0: preparation

Date: 2026-12-31. Branch `operator/release-0.33.0`, from local main `3b56d07`. Release commit `5809c7e`. Not merged, not pushed, not tagged.

## Result

The branch is ready to merge. None of the three checks found a reason to stop the release.

- `electron/package.json` is at 0.33.0. The lockfiles are not changed: the 0.32.0 release did not change them either (`electron/package-lock.json` still says 0.20.0).
- `electron/release-notes/0.33.0.md` is written in the format of 0.32.0.
- The electron typecheck passes (exit 0). No test suite was run.

## One difference from the brief

The brief says "Diff tab back with Merge". The Diff tab has no Merge button. It is for reading, and Commit, Merge and Discard are in Review, in the bar below the terminal, as in 0.32.0 (`LaneDiffPanel.tsx`, `DiffPanel.tsx`). The notes say it that way.

## The three checks

### 1. Commit 6c9b241 is not in main

`git merge-base --is-ancestor 6c9b241 main` exits 1, so it is not an ancestor. The commit ("Zoom and pan for images in the side panel", 2026-12-28) still exists in the local repository, on no branch. Pushing main does not send it.

### 2. What the push adds to the public repository

`origin/main` is `4f335ea`. The push adds 285 commits; the diff has 406 files. I searched every version of every file in those commits (1,049 files, 55.5 MB), because a file that was later changed is still public in the history.

| Looked for | Found |
|---|---|
| Private keys, and keys or tokens of Anthropic, OpenAI, GitHub, AWS, Google and Slack; JWTs; assigned passwords; addresses with a password | none |
| The user's name, email address or home folder path in files | none |
| Machine names, private network addresses | none |
| Files over 0.8 MB | none |
| Plan usage, costs or account names in the screenshots | none |
| A lane footer or a model name in the screenshots | none |

- **The dummy key** in `terminal-links-list-review-2-2026-12-30/run.py` is built by joining strings. No key pattern matches the file.
- **Screenshots:** 100 PNG files in five folders. I read the text of all of them with text recognition and looked at all of them on overview sheets, not one by one at full size.

**Present, and harmless in my judgement:**

- Temporary folder paths (`/private/tmp/claude-501/…`) are in 5 Artifacts screenshots, 7 terminal recordings (`.bin`) and 2 test fixtures. They hold a user number and a session number, no name. Six files that are already public have such paths.
- The 7 recordings show Claude Code's start screen, with a model name and "API Usage Billing". They come from an isolated setup with the dummy key.
- Names of other projects of the user are in 5 files of the diff. One of the names is already in 19 public files; I did not count the others.
- 61 commit messages have a claude.ai session link. 305 public ones have one already.
- The commits carry the author's name and email address, like the public ones.

The patterns are my own. gitleaks and trufflehog are not installed here, and I did not install them.

### 3. The release workflow needs no change

- `.github` is the same as at `electron-v0.32.0`.
- The workflow requires that the tag matches `electron/package.json`, so the tag must be `electron-v0.33.0`. It reads the notes from `electron/release-notes/0.33.0.md`, which exists.
- Since 0.32.0 no dependency, lockfile or package script changed. The one changed release script is `electron/scripts/assert-heavy-hook.mjs` (one line), which now expects the new form of the hook's line.

## Not checked

- `assert-heavy-hook.mjs` has not run on a real package since that change. Its tests pass, but the release build is its first real run. If it fails, the build stops.
- The hook's new line has not been tried in a lane in auto mode with an installed build. Review ran such a line by hand in auto mode, and it was accepted. Try one lane after the update.
- The release has not been used as an installed app.

## Commands

```
git merge-base --is-ancestor 6c9b241 main                    exit 1
git branch -a --contains 6c9b241                             no output
git diff --shortstat origin/main..3b56d07                    406 files, +47,242 -1,479
git rev-list --objects origin/main..3b56d07                  every file version searched with a script
git diff --quiet electron-v0.32.0 3b56d07 -- .github         exit 0
git show --stat c2fb3dc                                      package.json and the notes only
npm run typecheck    (in electron/)                          exit 0
```
