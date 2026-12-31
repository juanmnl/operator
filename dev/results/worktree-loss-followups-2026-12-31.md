# Worktree removal: the follow-ups of Review #6533

2026-12-31. Branch `operator/worktree-loss-followups`, from main `249f8f1`. Not merged, not pushed. Not run in the Electron app. No real worktree was touched.

The last two sections change parts of what is above them: "After Review #6544" changes V1 and V2, and "After Review #6562" changes W2, W4 and W7.

## Result

V1 to V6 and the toast timer are fixed, one commit each, plus one small commit for a slow test.

| Point | Before | Now |
|---|---|---|
| V1 | An unchanged submodule with a release tag on no branch kept the worktree | It closes. A lane's own tagged commit still counts |
| V2 | A worktree with more than 4,000 files could never be removed; Discard reported success | It is removed. Discard fails with the reason |
| V3 | A submodule without a commit needed the confirmation | It counts as empty when it holds nothing |
| V4 | A rescue counted when its copy had been emptied | Its files are checked |
| V5 | No "Ready for review" for a lane with only new files, when git hides them | The notice appears |
| V6 | The unread mark stayed until the page was reopened | It clears when the overview is read again |
| Toast | The closing timer ran after unmount | It is cancelled |

## V1: what counts as the lane's

Decided without the network, from what git recorded when it checked the submodule out. All of this came from the remote and no longer counts:

- the tags that git wrote before that checkout (`packed-refs` is older than the checkout in HEAD's log);
- the commit it checked out, also when no branch or tag names it any more.

The second point goes a little further than the review asked. By reading, it also covers a shallow submodule pinned to an older commit; I did not test that case.

Everything else still counts, so the doubt is always on the side of keeping the folder:

- A tag that the lane fetched later and that is on no branch.
- All tags, once git has packed the submodule's refs again.
- Any submodule whose log does not start with a clone and a checkout.

`worktree_done` no longer says to push the commits. It says to push only commits the lane made in this session, and only if the task allows it.

## V2: the check for another checkout

- It reads every folder except `node_modules` and `target`, with no limit on entries or depth. Ignored folders are read too, because a clone can be in one. It stops after 30 seconds. About 12,000 entries took 0.3 s here.
- **No answer** (a folder that cannot be read, or too slow): refused, and a person's confirmation in Settings passes it.
- **A checkout was found:** refused, also when confirmed, as before.
- The overview runs the same check together with the sizes. A folder with a checkout inside says "Cannot be removed here" with the path, and cannot be selected. One that could not be checked needs the confirmation. Neither is in the "safe" button's list.
- Discard checks before it stops the lane. It fails when the folder is refused, and when the branch is still there afterwards. A folder that is already gone is not a failure.

**Not changed:** Merge still says nothing when a found checkout keeps the folder.

## V3 to V6 and the toast

- **V3:** the submodule's other branches are still counted, and a branch git cannot read still needs the confirmation.
- **V4:** each file in the manifest must be there with the size it has in the worktree, and so must the patch, the bundle and the manifest. A file with other content of the same size is not noticed.
- **V5:** only the notice changed. The project page still follows the user's git settings.
- **V6:** only the overview read right after the refused removal keeps the mark. "Refresh sizes" clears it.
- **Toast:** a card that newer ones push out of the stack while it closes is dismissed at once; with the timer only cancelled it would have come back. "Dismiss all" had the same timer and is fixed too.

## Checks

- Root and electron typechecks: pass.
- Full electron suite, once, on the final code: 98 files, 1,933 tests, all pass.
- The touched renderer tests and the Settings and merge tests: 7 files, 88 tests, all pass.
- The V4 test went over its 30 second limit in its first version. I made it read less (`f733f8d`); it now takes about 5 seconds.
- The branch merges without a text conflict into main `5af7492` and with `operator/process-graph-data`.

New tests on real git in temporary folders: `submodule-loss.test.ts` (V1, V3) and `large-worktree.test.ts` (V2: 4,100 files, a folder that cannot be read, a clone in ignored output, Discard).

Not run: the full renderer suite and the Electron app. "Ready for review" was tested in the app with a mocked bridge and real git.

## After Review #6544

Main `c4e9611` is merged in. One commit per point; W2 includes the open point 6 of #6533.

| Point | Now |
|---|---|
| W1 | A lane's own commit in a submodule it added keeps the folder |
| W2, point 6 | Discard finishes when the folder is already gone. A record with unpushed submodule commits is kept, and a resumed lane continues on a new branch |
| W3 | Discard's confirmation says when the check for another checkout was not made. A rescue with an empty bundle does not count |
| W4 | Downloaded checkouts can go after a confirmation that names them |
| W5 | A tag packed in the second of the checkout counts as the lane's |
| W6 | A commit that only HEAD's log names counts |
| W7 | A clone in `node_modules` with work of its own keeps the folder |

### W1: not decided by time

The checkout line must have the full commit id, as asked. In place of "within a few seconds of the clone" the id must be one that the project already pointed at when the worktree was made (the first line of the worktree's log).

- Git clones every submodule before it checks out the first, so with several submodules the time between the two lines can be long, and unchanged submodules would keep the folder again.
- The time rule also accepted a lane's own commit, checked out by its full id right after `git submodule add`. The new rule does not; there is a test for it.
- A submodule that came in later, by merging main into the lane, and is pinned to a commit on no branch and no tag still needs the confirmation.

### W2 and point 6 of #6533

- The record is deleted only when its submodules have nothing that is on no remote. When they do, or git cannot say, it is kept.
- **Resume:** the lane gets a new branch from the same commit. A toast and the lane's instructions name both branches and the folder of the record. This holds for a suspended lane and for a closed one.
- **Discard:** it fails, keeps the branch and the record, and names the folder of the record.
- **Limit:** git itself deletes the record of a missing folder after three months, or at once with `git worktree prune`.

### W4: which checkouts can go

All of these must hold for every checkout found; otherwise the folder is refused as before, also when confirmed:

- git ignores its path;
- it has no change and no new file;
- every commit and stash is on one of its remotes, by the same rule as for submodules, and so are those of its own submodules;
- it has no linked worktrees.

The confirmation in Settings and in Discard names every path. Lane close, the next start, the safe button, Merge and a release do not take such a folder. The removal checks again before it moves the folder.

SwiftPM's checkouts are refused since X2 below.

### W6

It covers more than the case V3 added: any commit on a detached HEAD that was left by a checkout or by a switch to a new branch. Commits replaced by an amend, a rebase or a reset are not counted. A commit that was copied to a branch with a cherry-pick and pushed still counts, so that folder needs the confirmation.

### W7

`node_modules` is now read. A clone with nothing of its own there goes without a question, as before. Four projects on this machine took 0.02 to 0.25 s; a fifth, with 560,000 entries, took 2 to 4 s. `target` is still skipped: there was none here to measure.

### Checks

- Root and electron typechecks: pass.
- Full electron suite, once, on the final code: 99 files, 1,974 tests, all pass.
- The touched renderer tests with the Settings and lane-close tests: 9 files, 97 tests, all pass.
- W1's main test fails without the fix.
- The branch merges without a text conflict into main `1537592` and with `operator/process-graph-build`.

New tests, on real git in temporary folders: `submodule-loss.test.ts` (W1, W2, W5, W6), `large-worktree.test.ts` (W3, W4, W7) and `close-lane-worktree.test.ts` (both ways to resume, in the mounted app).

Not run: the full renderer suite, the Electron app, and a real SwiftPM build; the tests make clones at a release tag in ignored output.

## After Review #6562

One commit per point. X4 is not done: the reviewer asked for no change, and I found no small fix.

| Point | Now |
|---|---|
| X1 | No program that a found checkout names is run |
| X2 | A remote that is deleted with the folder does not count as a remote |
| X3 | A changed clone in `node_modules` can go after a confirmation that names it |
| X5 | Discard finishes when git's record has to stay, and says what is left and where |

### X1

**The check.** Before git does anything else in a checkout found in a folder, its settings are listed, which runs nothing. If one is not on a list of harmless settings, git is asked nothing more and the folder is refused, also when confirmed. The message names the setting.

**I chose the allow-list.** A setting that a later git version adds is then refused, not run. The list has what `git clone`, `git submodule`, SwiftPM and common editors write. An `include` is refused and not followed. `core.fsmonitor` passes only with the value `false`, which SwiftPM writes.

**Submodules inside such a checkout.** The same check covers every repository in its `.git/modules`, and every submodule folder through the `.git` that git itself would follow. A `.git` file can lead somewhere else; that case has a test.

**Every command there** also gets `GIT_NO_LAZY_FETCH=1`, `GIT_TERMINAL_PROMPT=0`, `protocol.ext.allow=never`, `core.fsmonitor=false` and `core.hooksPath=/dev/null`. I added `GIT_ALLOW_PROTOCOL=none`, which blocks every kind of fetch, because none of these commands needs one. The questions to a lane's own submodules about unpushed commits use the same function, so they have this too.

**Limit:** a filter in the user's own global settings, such as Git LFS, still runs, as it does for any `git status`.

**Tests:** Review's three cases, a submodule in both ways, and 11 single settings. The program is a `touch` of a marker file that must not appear. For the filter, the `ext::` remote and the submodules, the test also runs plain `git status` afterwards and expects the marker, so the case is a real one. Without the fix 16 of these tests fail.

### X2

- A remote counts as inside when its address or push address is a path in the worktree or in git's record of it. Relative paths and `file://` are included.
- A clone of the lane's own folder counts as outside, because its commits go to the project's repository, which stays.
- A remote inside counts only for commits it has from a remote of its own outside, read from its remote-tracking branches.
- Otherwise the folder is refused, also when confirmed: "with 1 commit that is on no remote outside the folder".
- **Limit:** a submodule of the lane itself whose remote is in the lane's folder is not covered. Its commits still count as pushed.

**What a SwiftPM build looks like.** The one build folder on this machine is empty, so I read SwiftPM's source and resolved a small package of my own in a temporary folder:

- `.build/repositories/<name>-<hash>` is a mirror (`git clone --mirror`) of the network address.
- `.build/checkouts/<name>` is a clone of that mirror with `--shared`, at the release. Its only remote is the mirror, by an absolute path in the same `.build`.

A mirror has no remote-tracking branches, and it does not record whether a commit came from the network or was pushed into it. So the strict rule **refuses every worktree with a SwiftPM build inside**, also after a confirmation. This is the case W4 was meant to solve. The person can delete `.build` and then remove the worktree. The rule was not weakened.

**To decide:** the other option is Review's first one: allow it after a confirmation that says "its remote is in the same folder and is deleted too". That sentence would be true, and the risk is a commit pushed only into the mirror.

### X5

The branch is deleted. The record keeps the commit the branch was at, because that commit names the submodule's commit. The answer gives the record's folder and says that it can be deleted by hand, or that git does it after about three months. The Diff panel shows that and stays open, as after a merge that left something.

### Other places on main where Operator runs git in a repository it did not create

I ran each function of main `2dc06a7` against repositories made for this in a temporary folder, with a marker program in their settings. "Runs" means the marker appeared.

| Where | A filter | File monitor | `ext::` fetch of a missing object | Hooks |
|---|---|---|---|---|
| Project page: branch and change count | runs | runs | no | no |
| Diff tab, of a project or a lane | runs | runs | runs | no |
| Status of a lane's worktree, overview | runs | no | no | no |
| Lane close, saving the work (`commitAll`) | runs | runs | runs | runs |
| Launch of a lane (`git worktree add`) | not covered by the test | runs | runs | runs |
| Work tab: "is this commit in main" | no | no | runs | no |
| Report: branch and commit stamp | no | no | no | no |
| `inspectRepo` (is it a repository, which branch) | no | no | no | no |

A `textconv` or an external diff program did not run anywhere.

The same by the kind of repository:

- **The project's own folder.** Its settings are the user's, unless the project was unpacked from an archive with its `.git`. The project page and the Diff tab then run them without a question.
- **A submodule of a lane's worktree.** A filter in its settings runs in the status, the overview, the Diff tab, a lane close and `commitAll`. The `ext::` fetch also ran in the check for unpushed commits, the status and the overview. On this branch it no longer does, because of the shared settings.
- **A repository inside the lane's folder that is tracked as a link.** A filter runs in the lane's status, the overview, the Diff tab and `commitAll`.
- **An untracked repository in the lane's folder.** A filter runs only in `commitAll`, which adds it.
- **A lane that replaced its own `.git`.** A filter runs in the status, the overview, the Diff tab and `commitAll`.

None of this is fixed here. Suggested for Code, in this order:

1. Give the read-only commands (project page, Diff tab, overview, status, Work tab) the settings that turn off the file monitor and the `ext` protocol. The Diff tab must keep fetching for a project that is a real partial clone.
2. Read the settings of submodules and linked repositories first, as X1 does.
3. The project's own filters need a decision. Git LFS is one, so a list of harmless settings would refuse ordinary projects. Asking once, when a project is added whose own `.git/config` names a program, would cover it.

### Checks

- Root and electron typechecks: pass.
- Full electron suite, once, on the final code: 99 files, 1,999 tests, all pass.
- The touched renderer tests with the Settings and lane-close tests: 8 files, 65 tests, all pass.
- No text conflict with main `2dc06a7` or `operator/process-graph-followups`.
- Not run: the full renderer suite and the Electron app.
