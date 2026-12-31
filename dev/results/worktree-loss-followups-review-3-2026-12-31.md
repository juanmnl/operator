# Third review: operator/worktree-loss-followups @ 4ed34b9

Date: 2026-12-31. Reviewer: Review. Diff `80d078c..4ed34b9`. It merges into main `2dc06a7` without conflicts, and together with `operator/process-graph-followups` too. All probes ran on real git in temporary folders.

## Verdict: MERGE

X1, X2, X3 and X5 of #6562 are fixed. I could not make a found checkout run a program. The findings below are low and can wait.

## Findings

### Y1, low: the list of harmless settings is short, and a refusal cannot be confirmed
`electron/src/main/worktree.ts`, `PLAIN_SETTING`. A clone with any of these is refused, also after a confirmation: `advice.detachedHead`, `gc.auto`, `fetch.prune`, `core.abbrev`, `core.sparseCheckout`, `lfs.repositoryformatversion`, `http.sslVerify`, `remote.<name>.partialclonefilter`. All ten harmless settings that I tried were refused (`core.hooksPath` and `fetch.recurseSubmodules` are the other two). From memory, CMake writes the first one into every dependency it downloads; CMake is not installed here, so I did not check that.

In ignored output this is no worse than main, which refuses every clone there. In `node_modules` it is new, but no worktree here has such a clone. Suggested: add the settings that hold only a number or a yes/no value. Owner: Code.

### Y2, low: a submodule of a found checkout can send git to any folder
`core.worktree` is on the list, because git writes it for every submodule. In the found checkout itself it is overridden. In its submodules it is not, so `git status` reads whatever folder it names. In the test it read a folder outside the worktree. Nothing runs and nothing is changed. With the home folder there, git would read all of it at each check, for up to 30 seconds, and macOS could ask for access to private folders. Only a prepared archive would do this. Suggested: refuse when it does not lead to the submodule's own folder. Owner: Code.

### Y3, low: a remote that was inside the folder and then got another address
Reproduced: push to `out/remote.git`, then `git remote set-url origin <network address>`, and never push there. The commit still counts as pushed, because git keeps the old remote's branches under the same name. The confirmation says "no commits of its own", and the commit goes. Git itself gives the same wrong answer. No change needed.

## The points in the brief

### 1. X1: no program ran

I tried 25 different settings and 13 arrangements of folders. For each I read the check, the status and a lane close, and then confirmed the removal.

| Attempt | Result |
|---|---|
| Filter with other upper and lower case, or as `[filter.x]` | Refused |
| `core.fsmonitor` as a path, also before or after a second section with `false` | Refused |
| `includeIf`, pager, `pager.config`, alias for `config` and `status`, `gpg.program` | Refused; the listing runs nothing |
| `submodule.<name>.update = !command`, partial clone, promisor, damaged file | Refused |
| Address `ext::`, push address `ext::`, one that starts with a dash, one with ssh options | Did not run |
| Remote named with a dash or `*`, any `branch.*`, `user.signingkey` with `commit.gpgsign` | Did not run |
| `core.worktree` outside | Overridden in the checkout; see Y2 for submodules |
| Attributes file without a setting, hooks | Did not run |
| `commondir` that leads to other settings | Those settings are read, refused |
| Filter in a submodule: in `.git/modules`, in its own `.git`, two levels deep, in a repository no submodule uses | Refused |
| `.git` as a file or as a link, a bare repository | Not run, because not seen (known from #6544) |
| Filter in the user's own global settings | Runs, as intended |

Nothing asks git about the checkout before its settings are listed (by reading). The clones inside a clone are found and checked as well.

### 2. Cost: acceptable

| | Before | Now |
|---|---|---|
| One clone in the folder | about 0.10 s | about 0.19 s |
| 40 clones | about 1.0 s | about 2.2 s |

A folder without a clone costs nothing more. The time is spent waiting for git, not in the main process.

### 3. X2, and SwiftPM: a safe rule exists

X2 is correct. A remote through a link, a `file://` address with `%20` and a clone of a bundle file are all recognised as inside.

I resolved a real SwiftPM package in a temporary folder, and updated it. SwiftPM makes its checkouts with `--shared`: **the checkout has no git object of its own**, because it borrows all of them from the mirror. Anything committed or stashed there creates one.

| Step in `.build/checkouts/<name>` | Own objects | Log of HEAD |
|---|---|---|
| After `swift package resolve` | none | clone, checkout |
| After `swift package update` to a new release | none | clone, checkout, checkout |
| After an own commit | yes | a `commit` line |
| After pushing it to the mirror and `git gc --prune=now` | yes | a `commit` line |

**Suggested rule:** such a checkout may go after a confirmation when all of these hold:
- its `objects` folder has nothing except files in `info`;
- the log of HEAD has only `clone` and `checkout` lines;
- it has no change, as now;
- the mirror's own remote is outside the folder.

This is better than comparing the mirror's `packed-refs`, which git rewrites when it tidies the mirror. One gap stays: a commit pushed into the mirror from another clone that was deleted since. A bare repository alone already goes without a word today, so this adds no new loss.

Deleting `.build` first is a correct answer until then, and the refusal names the path. It is not a reason to hold the branch. Owner: Code, as a follow-up.

### 4. X3 and X5: correct

- **X3:** a changed clone in `node_modules` goes after a confirmation that names it. One with an own commit stays refused.
- **X5:** the branch is deleted and the record keeps the commit (Code's tests, and by reading). Pressing Discard a second time finds no branch and finishes normally.

## Code's table of other places on main

I ran main's functions again, with my own repositories.

**Confirmed:** `inspectRepo`, the report stamp, the Diff tab, the status of a lane, the overview, `commitAll` and the hooks column, and the lists for a submodule, a linked repository and an untracked one. `textconv` and external diff programs ran nowhere.

**To correct:**
- **Project page, `ext::` fetch:** the table says no. It runs when the missing object is the folder listing of HEAD.
- **Launch, filter:** not covered by Code's test. It runs, when git writes the files of the new worktree.
- **Merge is missing from the table.** Filter, file monitor and hooks all ran.
- **Lane close:** the status check before it also runs a filter in the project's settings.

**Not confirmed by me:** the Work tab with an `ext::` fetch, because my missing object was another one, and the `ext::` column for a lane's own folder.

**How content that the user did not write can get there, ranked:**

1. **High: a project folder unpacked from an archive with its `.git`.** Opening its project page is enough. The file monitor needs no changed file and no other preparation. This is the only route where the user does nothing that is known to run code.
2. **Medium: the same project, on launch, merge and saving a lane's work.** Hooks and filters run. These are also what git does for the user in a terminal, and projects use them on purpose.
3. **Low: an archive that a lane unpacks over a submodule or a linked repository.** A filter runs in the status, the overview, the Diff tab and at a lane close. The lane has to put it in a place that the project tracks.
4. **Low: an untracked repository in a lane's folder.** Only when Operator saves the lane's work.

**Not reachable by a clone.** `git clone` and `git submodule update` bring no settings, so a repository that a lane or the user clones from the network reaches no row. A bare repository inside the tracked files of a project ran nothing either.

I agree with Code's order, with one change: the file monitor on the project page and in the Diff tab should be done first, alone if needed. It is one setting that the other status calls already have.

## Checks run

- Typechecks: root, `electron/tsconfig.json` and `tsconfig.renderer.json` pass.
- The touched tests: 76 electron and 29 renderer tests pass.
- Not run: the full suites and the Electron app.
