# Review: operator/git-call-hardening

2026-12-31. Branch `operator/git-call-hardening` @ `d8dc815`, against main `5cb7eaa`. Report 6597.

**Verdict: HOLD, for one regression (G1).** It is a small fix with one test. The rest can merge as it is, and I do not need to see the branch again if the fix is only that.

It merges into main `5cb7eaa` without a conflict; main is already in the branch, so the result is the branch's own tree.

## Findings

### G1 (medium, new): Merge in the Diff tab stops the lane and then refuses

`electron/src/main/worktree.ts:1513` (`commitAll`), called at `:1643` (`mergeBranch`).

When a submodule in the lane's worktree has a setting that is not on the list, Merge in the Diff tab always fails with "Commit failed", also when the lane has committed everything and there is nothing to commit. The panel always sends a commit message, so `mergeBranch` always calls `commitAll`, which now refuses first.

The refusal comes after `stopLane`. The comment there says "Nothing refuses from here on", and that order was the fix of an earlier review (N1). The lane is stopped for a merge that does not happen.

Reproduced with 16 settings in a submodule, all work committed: main merges in 16 of 16; the branch refuses in 16 of 16, with the lane stopped. The write-up says "a merge is done, and the worktree is kept". That is true only when `mergeBranch` is called without a commit message, as the new test does. The app never does that from the Diff tab.

No work is lost, and the message names the submodule and the setting. The ways out are to let the lane or a coordinator merge with git, or to remove the setting.

Fix, for Code: ask `plainInside(worktreePath, { adding: true })` with the other refusals, before `stopLane`. Better, when it refuses, merge what is committed, keep the worktree and say so, since that is what the code after the merge already does. Test it with a commit message and a `stopLane`.

### G2 (low, new): some refused settings are written by tools, not by a person

These appear in a submodule without anyone choosing them, and each makes the status "not known":

| Setting | Written by |
|---|---|
| `lfs.<address>.access` | Git LFS itself, when a server asks for a password (its manual says so) |
| `lfs.<address>.locksverify` | Git LFS on push, for some servers |
| `submodule.<name>.update` | `git submodule update --init --recursive`, when a submodule has submodules and its `.gitmodules` sets `update` |
| `core.hooksPath` | husky, when `npm install` runs in the submodule |
| `maintenance.auto`, `maintenance.strategy` | `git maintenance start` |

I reproduced the third with plain git commands. For the others I set the value by hand; Git LFS is not installed here.

The two LFS settings and the two `maintenance` ones can go on the list. `submodule.<name>.update` can hold a command, so it needs a check of its value: `checkout`, `rebase`, `merge` or `none`. `core.hooksPath` must stay refused.

### G3 (low, not new): the Diff tab can still start a download helper named by the remote's name

`worktree.ts:467` (`NOT_FOR_FETCH`). The check looks for `<helper>::` in a remote's address only. Git also takes the name of the remote as an address. With `extensions.partialClone = zzh::x`, or `remote.zzh::x.promisor = true`, the Diff tab ran a program `git-remote-zzh`; main does too.

`ext::` stays blocked in this form, so a repository cannot give a command. It can only start a `git-remote-…` program that is already installed. Fix: refuse `::` in the value of `extensions.partialclone` and in the names of remotes.

### G4 (low): the project page still says nothing about two unreadable cases

`worktree.ts:418` (`folderStatus`). When git refuses the whole repository, because its settings file is damaged or another user owns the folder, the second question fails as well and the answer is still "0 changes". On screen this makes no difference, because the page shows a count only above zero, and then no branch either.

### G5 (low, older code, now wider): the message when a lane closes does not name the reason

`src/renderer/views/DashboardView.tsx:4366`. A closed lane with a refused submodule says "Git did not say whether it has unsaved work". The Diff tab names the setting; this message does not.

## 1. What must not break

I ran the same steps on main and on the branch for eight kinds of repository and compared the answers: ordinary, Git LFS in the user's settings (a stand-in filter), submodules, shallow, a partial clone without files, one without folders, `core.sshCommand` with a credential helper, and a partial clone with `core.sshCommand`. The steps were the project page, the Diff tab for the project and for a lane, status, commit, merge, `mergedHeads`, the overview and removal.

**All answers are the same but one:** the Diff tab against the base in a partial clone with its own `core.sshCommand`. It gave the diff on main and now names the setting. This is the effect that Code states. The ordinary partial clones still download.

**When the project page cannot read the status** it shows nothing at all: no branch, no count, no message. I got that in two cases: a damaged index, and a partial clone after `git reset --soft` to a commit whose file was never downloaded and was renamed with changes. In the second case main downloaded the file and showed the count. Opening the Diff tab downloads it, and the page is right again. Both are rare.

**Git commands and time** (small repository, median of 5, on a computer in use):

| | main | branch |
|---|---|---|
| Project page | 2 commands, 30 ms | 2 commands, 49 ms |
| Lane status | 3 commands, 39 ms | 5 commands, 103 ms |
| Lane close (status and removal) | 7 commands, 103 ms | 11 commands, 149 ms |
| Diff tab of a lane | 8 commands | 11 commands |
| Overview, one worktree | 12 commands | 14 commands |
| Project page, 40,000 files, the user's file monitor on | 110 ms | 139 ms |

The project page runs the same commands, so its difference is noise. With 40,000 files the file monitor saved nothing measurable, so turning it off costs nothing there.

## 2. What must not run

One repository with 17 settings that name a program, and six active hooks in `.git/hooks`. Thirteen read-only calls on it, filters aside (see part 6). **Nothing ran.** On main the file monitor ran in five of them. `ext::` did not run, whether it was in the address or in the name of the remote. Pagers, `diff.external` and `textconv` did not run.

**Calls outside the helper.** I looked at every place in `electron/src` that starts a program. Seven start git, the MCP server included. Five always use the helper, one (`worktree.ts:68`) takes both kinds, and one (`:1563`) serves only the merge. These calls only read and do not use the helper:

- `mergeBranch` and the checks before it (`:1581`, `:1585`, `:1599`, `:1628`, `:1634`, `:1658`). A refused merge can therefore run the file monitor and hooks although nothing is written. Code's reason, that the same programs run a moment later, does not hold for a refused merge.
- `createWorktree` at `:344` and `:369`, and `discardBranch` at `:1689` and `:1694`. They only look up a branch or a commit.

## 3. Repositories inside a lane's worktree

Confirmed: the settings are read first, the status is then not known, closing the lane keeps the worktree, a commit adds nothing, and a person can remove the folder after the confirmation. Discard works as well.

**How common is a refusal?** Rare. Operator does not check out submodules in a new lane, so the lane has to do it, and a fresh submodule has only settings from the list, except for the nested case in G2. Of the 14 repositories added to Operator on this computer, none has submodules.

**Can a lane be left unable to commit?** No. The lane commits with its own git, which this branch does not touch; I checked it with a refused submodule. Only Operator's own Commit and Merge refuse. Commit is a fair refusal. Merge is G1.

## 4. The longer list (Y1) and Y2

I went through every added name. Each holds a number, yes or no, or a fixed word. None can name a program or a path. `user.signingkey`, which was there before, can be a path, but git reads it only to sign, and nothing signs there.

Y2: a submodule whose `core.worktree` leads to another repository is refused, in the status and in the Diff tab. On main it was read.

## 5. SwiftPM

Tested with real `swift package resolve` and a local dependency:

| Checkout | After the confirmation |
|---|---|
| Untouched | Removed |
| Another branch checked out, no commit | Removed |
| A commit in it | Refused |
| A commit pushed to the mirror, then the local copy cleaned away | Refused |
| A stash | Refused |
| A changed file | Refused |
| HEAD's log deleted | Refused |
| A second remote inside the folder | Refused |

The rule is the one I wrote. Code's extra condition, that the checkout borrows its objects from that same mirror, is right: without it, "no objects of its own" would not say where they are.

## 6. The filter on the project page

**Confirmed.** A filter in the project's own settings runs when the page opens and one file looks changed. After unpacking an archive, every file does.

**The proposed question is sound, but I would not start with it.**

- It stops all git in the folder until it is answered, for every project with husky or an active hook. Those are common and harmless, so people will learn to press Trust. On this computer it would appear for none of the 14 repositories.
- Only the filter runs without anyone acting. Hooks run when the user commits, merges or launches a lane.

**Recommended instead, for Code:** before the project page and the Diff tab of a project ask for its status, read the settings. If the repository's own settings name a filter that is not one of Git LFS's own commands, do not ask for the status; show the branch and "changes not checked: this project's settings run `filter.x.clean`", with a button to check anyway. That closes the case where opening a page is enough, and needs no question when a project is added.

If the user prefers the question, two changes: leave hooks out of it, and ask it at the first launch of a lane or the first commit, not when the project is added. For projects already added, asking at the next opening is right. For settings that change later, storing the accepted names and values is right. The file that a command points to, such as `./tools/clean.sh`, can change without the setting changing; the text should not promise more than that.

## Checks

- Typechecks: root, electron, electron renderer pass.
- Full electron suite, once: 2,157 of 2,157 pass, 101 files. This includes the tests the branch touches.
- Not run: the renderer suite (no renderer file changed), the app, real Git LFS, an ssh or https server.

Source for G2: the Git LFS manual, https://sources.debian.org/src/git-lfs/3.7.1-1/docs/man/git-lfs-config.adoc
