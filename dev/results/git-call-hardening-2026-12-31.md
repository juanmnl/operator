# Git commands that ran a program named by a repository

2026-12-31. Branch `operator/git-call-hardening`, from main `11db0c4`, with main `5cb7eaa` merged in. Not merged into main, not pushed. Not run in the Electron app. Follows the third review of `worktree-loss-followups`.

**Still open, and it needs a decision: opening the project page can still run a filter** from the settings of a project that was unpacked from an archive with its `.git`. No file has to be changed for that: git takes every file of a fresh unpack as possibly changed, and hands it to the filter. I tested it in a temporary folder. The file monitor and the `ext::` download no longer run there. See "For the user to decide".

| Part | Commit | Now |
|---|---|---|
| 1. One helper for every command that only reads | `2f16471` | No file monitor, no hooks, no `ext::`, no download, no question on a terminal |
| 2. Repositories inside a lane's worktree | `ae69f5a` | Their settings are read first; otherwise the status is "not known" |
| 3. Review Y1 and Y2 | `263ec67` | More harmless settings; a submodule cannot name a foreign folder |
| 4. SwiftPM | `4f9ed8a` | A worktree with a `.build` can go after a confirmation |

## 1. The helper

`readOnly` in `electron/src/main/worktree.ts` makes the arguments and the environment. It is used by the project page, the Diff tab, the lane status, the overview, the Work tab, the checks for unpushed commits, `inspectRepo`, the report's commit stamp, and the smaller questions around them.

It is not used inside `commitAll` and `mergeBranch`, where the same programs run a moment later in the command that writes. The questions that `createWorktree` asks first do use it; its `git worktree add` does not.

**The Diff tab and partial clones.** The diff against the base can need a file that a partial clone never downloaded, so the download stays possible there, and only there:

- It is allowed when the repository is a partial clone and its own settings, with any files they include, name no program that a download uses. `ssh`, credential helpers and `<helper>::` addresses are such programs. The user's own global settings may name them.
- The same is asked of its submodules, because git goes into them with the same permission.
- If a setting forbids it, the diff still shows when nothing is missing. When something is, the Diff tab names the setting. **This affects a partial clone with its own `core.sshCommand`**, which some people set to choose an SSH key.

**Other effects:**

- The project page shows nothing about the folder when git cannot read its status. It said "no changes" before.
- In a partial clone the overview no longer downloads files to find out whether a branch was merged by squash. It then says "not merged".

## 2. Repositories inside a lane's worktree

Before git looks at the files of a lane's worktree, Operator reads the settings of every submodule and every repository tracked as a link, against the list from X1. When one is not on it:

- the status is not known, so closing the lane keeps the worktree;
- the Diff tab names the submodule and the setting;
- a commit from Operator stops before it adds anything, also for a new repository that `git add` would make a link of;
- a merge is done, and the worktree is kept;
- a person can still remove the folder in Settings, after the question that says its state is not known.

The check costs two git commands, about 20 ms together in this project.

**Limits:**

- A submodule that is a partial clone, or that has Git LFS in its own settings, is refused as well.
- The project's own folder is not covered. A filter in a submodule there still runs, like one in the project itself.
- A lane that replaces its own `.git` still has its filters run. This was in the earlier list and not in this task.

## 3. Y1 and Y2

- Added to the list: `advice.*`, `gc.auto`, `fetch.prune`, `core.abbrev`, `core.sparseCheckout`, `lfs.repositoryformatversion`, `http.sslVerify` and about 30 more that hold only a number, yes or no.
- `core.hooksPath` and `remote.<name>.partialclonefilter` stay refused: they are neither.
- A submodule whose `core.worktree` leads to another folder than its own is refused.

## 4. SwiftPM

The checkout goes after the confirmation when all of these hold:

- it has no change;
- its `.git/objects` has no file outside `info`;
- HEAD's log has only `clone` and `checkout` lines;
- its only remote is a mirror in the same folder, and it borrows its objects from that mirror;
- all the mirror's own remotes are outside the folder.

The confirmation is the existing one: it lists the paths and says "They have no changes and no commits of their own", which is true here. The tests make the folders with the git commands from SwiftPM's source, not with SwiftPM itself.

**Limit, as Review said:** a commit that another clone, deleted since, pushed to the mirror is not seen.

## For the user to decide

These run programs from the project's own folder. They are not changed, because Git LFS is a filter and hooks are the user's.

| Where | What runs |
|---|---|
| Project page, Diff tab, lane status, overview | Filters |
| Saving a lane's work (`commitAll`) | Filters, hooks, the file monitor, an `ext::` download |
| Launch of a lane (`createWorktree`) | Filters, hooks, the file monitor, an `ext::` download |
| Merge (`mergeBranch`) | Filters, hooks, the file monitor |

Turning filters off for reading is not a solution: Git LFS files then show as changed when they are not (tested with a filter that stores something else than the file).

**Proposal: ask once, when a project is added.** The question appears when the project's `.git/config`, or a file it includes, names a program, or when `.git/hooks` has an active hook. It does not appear when the only programs are Git LFS's own commands. Until it is answered, Operator runs no git in that folder.

> **This project's git settings run programs**
>
> Git runs these when Operator reads, commits or merges in this folder:
>
> `filter.x.clean`: `./tools/clean.sh`
> `core.fsmonitor`: `./tools/watch.sh`
> `hooks/pre-commit`
>
> A project you cloned has only the ones that you or your tools added. If you unpacked it from an archive, they came with it. Continue only if you trust where it came from.
>
> [Cancel] [Trust and add]

Two points to settle with it:

- **Projects that are already added.** I suggest asking at the next opening of the project page, with "Trust and open".
- **Settings that change later.** I suggest storing which names and values were accepted, and asking again only for new ones.

Recommended for Design (the question) and Code (the check), if the user wants it.

## Checks

- Root and electron typechecks: pass, on the final code.
- Full electron suite, once, with main `5cb7eaa` merged in: 2,156 of 2,157 passed. The failure was a mistake of mine: the new check gave the overview a time limit that it deliberately does not have. Corrected; the suite was not run again.
- After the correction: every electron test file that loads the worktree code passes.
- New tests: 14 with marker programs, for the project page, the Diff tab, the status, the overview, the Work tab, a report and a lane's submodules; 12 for parts 3 and 4. Of the first 10, 7 fail on main's code, and the other 3 are cases that must keep working.
- No conflict with main `5cb7eaa`. The one with the merged process graph work, in the imports of `mcp-serve.ts`, is resolved.
- Not run: the full renderer suite (no renderer file changed), and the Electron app.
