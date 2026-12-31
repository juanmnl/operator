# Worktree removal: the follow-ups of Review #6533

2026-12-31. Branch `operator/worktree-loss-followups`, from main `249f8f1`. Not merged, not pushed. Not run in the Electron app. No real worktree was touched.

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

## Still open from the review

Resuming a lane whose folder was deleted outside Operator removes git's record of it, with unpushed submodule commits in it (point 6 of the review). It was not in this task. Recommended for Code: keep the old record when it holds such commits, and start on a new branch.

## Checks

- Root and electron typechecks: pass.
- Full electron suite, once, on the final code: 98 files, 1,933 tests, all pass.
- The touched renderer tests and the Settings and merge tests: 7 files, 88 tests, all pass.
- The V4 test went over its 30 second limit in its first version. I made it read less (`f733f8d`); it now takes about 5 seconds.
- The branch merges without a text conflict into main `5af7492` and with `operator/process-graph-data`.

New tests on real git in temporary folders: `submodule-loss.test.ts` (V1, V3) and `large-worktree.test.ts` (V2: 4,100 files, a folder that cannot be read, a clone in ignored output, Discard).

Not run: the full renderer suite and the Electron app. "Ready for review" was tested in the app with a mocked bridge and real git.
