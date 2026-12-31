/** Commits in a submodule of a worktree that no remote of the submodule has, stashes included. The
 *  submodule's repository is kept in git's record of the worktree and is deleted with it. */
export interface SubmoduleCommits { name: string; commits: number }

export const submoduleCommitCount = (subs: readonly SubmoduleCommits[]): number => subs.reduce((n, s) => n + s.commits, 0)

/** "2 commits in the submodule vendor/lib that are on no remote" */
export function submoduleCommitsText(subs: readonly SubmoduleCommits[]): string {
  const n = submoduleCommitCount(subs)
  return `${n} commit${n === 1 ? '' : 's'} in the submodule${subs.length === 1 ? '' : 's'} ${subs.map((s) => s.name).join(', ')} `
    + `that ${n === 1 ? 'is' : 'are'} on no remote`
}
