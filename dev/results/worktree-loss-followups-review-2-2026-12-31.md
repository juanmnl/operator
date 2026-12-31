# Second review: operator/worktree-loss-followups @ 80d078c

Date: 2026-12-31. Reviewer: Review. Diff from `c6efcef` without the merge of main. It merges into main `7b1ec57` without conflicts. All probes ran on real git in temporary folders. On the real worktrees and projects I only timed the check.

## Verdict: HOLD, for X1 only

W1 to W7 of #6544 are fixed as described, and I found no new way to lose a lane's commit without a word in ordinary use. The new check for clones has a security problem: it can run a program that a downloaded folder names. The fix is small.

## Findings

### X1, high, new: opening the overview or closing a lane can run a program from a downloaded folder
`electron/src/main/worktree.ts`, `keepsCheckout` (W4 and W7).

The check now runs `git status` and `git rev-list` inside every clone it finds in `node_modules` and in ignored folders. Git then follows the settings in that clone's own `.git/config`, and some of them name programs to run. Until `c6efcef` Operator only noted that a `.git` folder was there and ran nothing in it.

Reproduced with the overview (`gatherFacts` with sizes) and, for the first row, also with a lane close:

| What the clone contains | Result |
|---|---|
| A filter (`filter.x.clean` or `filter.x.process`) for its files | **The program ran** |
| A missing object and a remote of the kind `ext::<program>` | **The program ran** |
| An unpacked archive with a `.git` folder and the program inside it | **The program ran** |
| `core.fsmonitor`, or a hook | Did not run |

No question is asked, and nobody has to touch the folder. The check runs by itself when the overview is read and when a lane closes.

**How it could happen:** `git clone` does not copy these settings from a remote, so an ordinary clone is safe. The folder has to arrive with its `.git` folder, for example in an archive that a lane unpacks into an ignored folder. `npm pack` leaves `.git` out, but npm's own code for unpacking (read in the installed version) does not filter it, so a package made by hand could contain one. A package with an install script can already run programs, so for npm this matters most where install scripts are off.

**Suggested fix**, checked by hand on git:
1. Before the first command in such a clone, list its settings with `git config --local --includes --name-only --get-regexp '^filter\.'`. That runs nothing and also follows included files. When there is a filter, keep the folder ("git could not check").
2. Set `GIT_NO_LAZY_FETCH=1` for these commands. The program of the second row then does not run. It also keeps the check off the network for partial clones.
3. Do the same for the clone's own submodules: the filter of a submodule inside it ran too.

Add a test for each row. Owner: Code.

### X2, medium, new: the confirmation says "no commits of its own" about commits that exist nowhere else
W4, a checkout whose only remote is a folder in the same worktree. Reproduced: a bare repository `out/remote.git`, a clone of it in `out/work`, one commit, pushed. Discard says "Also deleted: another checkout (out/work), with no changes and no commits of its own." The commit went with the folder.

So real work can be lost this way. It needs somebody who works against a bare repository in ignored output, for example a test project for git itself. The confirmation names the path but says something untrue about it, and Settings uses the same sentence.

**Suggested fix:** when a remote's address is a folder inside the worktree, say "its remote is in the same folder and is deleted too" in place of "no commits of its own". A stricter rule is possible: refuse when that inner remote has no remote itself. SwiftPM's copies should have one, because they are mirrors of the network address, but I did not check that on a real build. Owner: Code.

### X3, low, new: a clone in `node_modules` with any change makes the folder impossible to remove
A dependency kept as a clone, with a build output that its own `.gitignore` does not name, counts as "1 uncommitted change". The folder is then refused also after a confirmation, in Settings and in Discard. Before, it went without a word. This is W4 of #6544 again in another place. The message names the path, so the user can delete that folder by hand. Nothing on this machine is affected: none of the 12 worktrees and 7 projects has such a clone.

### X4, low: a commit that was fetched from another lane can go with its last copy
Lane A has an unpushed submodule commit X and is merged. Lane B starts from that commit. Its `submodule update` fails, so B fetches X from A's private repository and checks it out by its full id. For B it now counts as the project's own commit. If A is then removed with a confirmation, B closes without a word, and X is gone. While A exists, X is safe. It takes several unusual steps and one confirmation that names the commit. No change needed.

### X5, low: Discard has no way to finish when the record is kept
With the folder gone and an unpushed submodule commit in git's record, Discard fails every time, although a person confirmed. With the folder still there the same confirmation deletes the commit. The message names the record, which is enough to do it by hand. The sentence could add how: `git worktree prune`, then delete the branch.

## The points in the brief

**1. W1: fixed.**

| Attempt | Counted | Lane close |
|---|---|---|
| `submodule add`, own commit, checkout by branch | 1 | kept |
| The same, checkout by full id, branch deleted | 1 | kept |
| The lane amends the project's first commit to point at its own | 1 | kept |
| The submodule made again at the lane's own commit | 1 | kept |
| Worktree log missing, own commit | 1 | kept |
| Worktree log missing, unchanged | 0 | |
| Unchanged, pinned to a release tag on no branch (V1) | 0 | removed |
| A commit fetched from an earlier lane | 0 | see X4 |

The rule is better than the time I had suggested. A log that the lane rewrote normally starts with a line that is not a creation, and then nothing is taken as the project's (by reading). For submodules inside submodules I read the code and rely on Code's tests, which pass.

**2. W4: the rule holds, except X1 and X2.**

| Checkout | Answer |
|---|---|
| Ignored by the project, by the user's global file, or by an ignore file in a folder above it | Refused without a confirmation, goes with one |
| Only its own ignore file inside it | Refused, also when confirmed |
| Tracked path, or a gitlink that is also ignored | Refused, also when confirmed |
| Edit hidden by its own `status.showUntrackedFiles=no` | Seen, refused |
| Edit marked `assume-unchanged` | Not seen; goes with the confirmation |
| Its remote folder was deleted since | Counts as pushed; goes with the confirmation |
| Link to a repository outside | Not followed; the outside repository stays |

- An ignore rule that exists only in the global file is acceptable: a person still confirms, and the checkout holds nothing of its own.
- No automatic path takes one: lane close, the clean-up and Merge all left the folder. Merge says why.
- The removal asks again right before it moves the folder. The confirmation names every path.
- Still open from #6544, not changed here: a checkout whose `.git` is a link or a file, and a bare repository alone in ignored output, are not seen and go without a word. In the test a new file in a checkout made with `--separate-git-dir` was lost.

**3. W7: the time is acceptable.** Measured on this machine, reading only:

| Folder | Time | Longest stall of the main process |
|---|---|---|
| Six projects with `node_modules` | 0.13 to 0.35 s | 4 to 35 ms |
| The large project | 5.4 s | 364 ms |
| All 12 real worktrees, four at a time | 1.2 s, then 0.5 s | 36 ms, then 7 ms |

- The reading is asynchronous, but it runs in the main process, so the stall can be felt there as a short pause.
- It lands in the overview (once for each folder, all at the same time), in each removal (once), and in Discard (once for the confirmation, twice for the removal). For the large project that is about 16 s for one Discard.
- After 30 s the answer is "could not check", and an ordinary lane close then keeps the folder. A worktree of the large project on a busy machine could reach that. The result is an extra confirmation, not a loss.

**4. W2 and point 6: correct.**
- Discard with the folder gone finishes, and the branch is deleted.
- With a commit in the record it fails, and keeps the branch and the record (X5).
- The resumed lane gets a new branch from the same commit, and the note names both branches, the folder and the record. In the new folder `git submodule update` fails, because the commit is only in the record. The lane can fetch it from the path in the note; the note does not say that.

**5. W3, W5, W6: correct.**
- W3: Discard says when the check was not made or is not finished. An empty bundle no longer counts as a rescue (by reading).
- W5: a tag packed right after the checkout counts.
- W6: a commit left on a detached HEAD counts. A commit whose pointer the lane committed, then replaced with `git reset --hard`, counts 0. Code states this limit, and I agree with it.

## Checks run

- Typechecks: root, `electron/tsconfig.json` and `tsconfig.renderer.json` pass.
- The touched tests: 104 electron and 39 renderer tests pass.
- About 40 probes of my own.
- Not run: the full suites, the Electron app, and a real SwiftPM build.

## Who should do it

Code: X1 as the condition for the merge, X2 in the same round because it is one sentence. X3 to X5 can wait.
