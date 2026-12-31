import { describe, it, expect, afterAll, beforeEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Work inside a submodule of a lane's worktree, on real git (Review #6517). All in a temp
// OPERATOR_DIR, never ~/.operator.
const SANDBOX = realpathSync(mkdtempSync(join(tmpdir(), 'operator-submodule-')))
process.env.OPERATOR_DIR = join(SANDBOX, 'home')
process.env.OPERATOR_TERMINAL_ID = 't4'
process.env.OPERATOR_PROJECT_ID = 'p1'
process.env.OPERATOR_ROLE_ID = 'code'
process.env.OPERATOR_APP_PID = String(process.pid)
process.env.GIT_CONFIG_GLOBAL = join(SANDBOX, 'gitconfig')

const wt = await import('./worktree')
const reap = await import('./worktree-reap')
const { handle } = await import('./mcp-serve')
const { ArtifactStore } = await import('./chat-store')
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const NO_LANES = { ptys: [] }
let repo: string
let lane: string
let branch: string
let sub: string
beforeEach(async () => {
  writeFileSync(join(SANDBOX, 'gitconfig'), '[user]\n\tname = t\n\temail = t@t\n[protocol "file"]\n\tallow = always\n[init]\n\tdefaultBranch = main\n')
  const lib = mkdtempSync(join(SANDBOX, 'lib-'))
  git(lib, 'init', '-q')
  writeFileSync(join(lib, 's.txt'), 'one\n')
  git(lib, 'add', '-A')
  git(lib, 'commit', '-qm', 'lib')
  git(lib, 'switch', '-qc', 'elsewhere') // so that a push to main is accepted
  repo = mkdtempSync(join(SANDBOX, 'repo-'))
  git(repo, 'init', '-q')
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  git(repo, 'submodule', '--quiet', 'add', '-b', 'main', lib, 'vendor/lib')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-qm', 'seed')
  ;({ path: lane, branch } = await wt.createWorktree(repo))
  git(lane, 'submodule', '--quiet', 'update', '--init')
  sub = join(lane, 'vendor', 'lib')
})
const facts = async () => (await reap.gatherFacts({ only: [lane] }))[0]
const entry = async () => reap.reapPlanFrom([await facts()]).entries[0]
async function worktreeDone() {
  process.env.OPERATOR_LANE_CWD = lane
  const res = await handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'worktree_done', arguments: {} } }) as { result: { content: Array<{ text: string }>; isError?: boolean } }
  return res.result
}
const removeSelected = (confirmed: string[]) => reap.removeSelected([lane], confirmed)

describe('an edit inside a submodule, with an edit outside it (U1)', () => {
  beforeEach(async () => {
    writeFileSync(join(sub, 's.txt'), 'edited\n')
    writeFileSync(join(lane, 'a.txt'), 'edited\n')
    await wt.commitAll(lane, 'work') // takes a.txt only
  })
  const kept = () => expect(readFileSync(join(sub, 's.txt'), 'utf8')).toBe('edited\n')

  it('is refused by the removal, which names it', async () => {
    await expect(reap.removeWorktreeDurably(lane, repo)).rejects.toMatchObject({ left: 'it still has 1 uncommitted change (vendor/lib)' })
    kept()
    expect(await reap.loadPending()).toEqual([])
  })

  it('goes when the person confirmed the loss', async () => {
    expect((await removeSelected([])).removed).toEqual([])
    kept()
    expect((await removeSelected([lane])).removed).toEqual([lane])
  })

  it('goes with Discard', async () => {
    await wt.discardBranch(lane, repo, branch, NO_LANES)
    expect(existsSync(lane)).toBe(false)
  })
})

it('a new file inside a submodule is unsaved work when the user hides new files everywhere', async () => {
  git(repo, 'config', '--global', 'status.showUntrackedFiles', 'no')
  writeFileSync(join(sub, 'new.txt'), 'work\n')
  expect(git(lane, 'status', '--porcelain')).toBe('')
  expect((await wt.worktreeStatus(lane)).changes).toBe(1)
  await expect(wt.removeWorktree(lane, repo)).rejects.toThrow(/1 uncommitted change \(vendor\/lib\)/)
})

describe('a commit inside a submodule, with the pointer committed and merged (U2)', () => {
  beforeEach(async () => {
    writeFileSync(join(sub, 's.txt'), 'work\n')
    git(sub, 'commit', '-qam', 'in the submodule')
    await wt.commitAll(lane, 'pointer')
    git(repo, 'merge', '-q', '--ff-only', branch)
    expect(await wt.worktreeStatus(lane)).toMatchObject({ changes: 0, submoduleCommits: [{ name: 'vendor/lib', commits: 1 }] })
  })
  const text = '1 commit in the submodule vendor/lib that is on no remote'
  const kept = () => expect(git(sub, 'log', '-1', '--format=%s')).toBe('in the submodule')

  it('is unsaved work in the overview, and the clean-up leaves the folder', async () => {
    expect(await entry()).toMatchObject({ cls: 'merged-clean', auto: false, needsUnsavedConfirm: true, submoduleCommits: [{ name: 'vendor/lib', commits: 1 }] })
    expect((await entry()).reason).toContain(text)
    expect((await entry()).wouldRemove).toBeUndefined()
    expect((await reap.reap({ dryRun: false, confirmedPaths: [lane] })).removed).toEqual([])
    kept()
  })

  it('stops worktree_done, and the removal when a released lane exits', async () => {
    const r = await worktreeDone()
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toContain(text)
    const store = new ArtifactStore()
    store.insertRelease({ at: new Date().toISOString(), terminalId: 't4', projectId: 'p1', appPid: String(process.pid), path: lane, branch, sourceRepo: repo })
    expect(await reap.releaseWorktreeOnExit('t4', lane, store)).toBe('kept')
    kept()
  })

  it('stops a lane close, a removal started earlier, and Settings until it is confirmed', async () => {
    await expect(reap.removeWorktreeDurably(lane, repo)).rejects.toMatchObject({ left: `it has ${text}` })
    await reap.queueRemoval({ path: lane, sourceRepo: repo, requestedAt: Date.now(), reason: 'lane close' })
    expect((await reap.drainPending(false)).held).toEqual([lane])
    await reap.clearPending(lane)
    expect((await removeSelected([])).failed).toHaveLength(1)
    kept()
    expect((await removeSelected([lane])).removed).toEqual([lane])
  })

  it('keeps the folder after a merge, and says why', async () => {
    git(repo, 'submodule', '--quiet', 'deinit', '-f', 'vendor/lib') // its checkout is behind the merged pointer
    const r = await wt.mergeBranch(lane, repo, branch, 'main', NO_LANES)
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining(`The worktree was kept, because it has ${text}`) })
    kept()
  })

  it('is not covered by a rescue', async () => {
    writeFileSync(join(lane, 'a.txt'), 'edited\n')
    expect(await reap.rescueWorktree(lane)).toMatchObject({ preserved: false, skipped: ['vendor/lib'] })
  })

  it('stays unsaved work when the submodule is no longer checked out, and as a stash', async () => {
    git(sub, 'push', '-q', 'origin', 'HEAD:main')
    expect((await entry()).submoduleCommits).toBeUndefined()
    writeFileSync(join(sub, 's.txt'), 'stashed\n')
    git(sub, 'stash', '-q')
    git(lane, 'submodule', '--quiet', 'deinit', '-f', 'vendor/lib')
    expect(await entry()).toMatchObject({ needsUnsavedConfirm: true, submoduleCommits: [{ name: 'vendor/lib' }] })
  })

  it('needs the confirmation when git cannot read the submodule', async () => {
    writeFileSync(join(git(sub, 'rev-parse', '--absolute-git-dir'), 'HEAD'), 'nothing\n')
    expect((await facts()).submoduleCommits).toBeNull()
    expect(await entry()).toMatchObject({ auto: false, needsUnsavedConfirm: true, unsavedKnown: false })
    expect((await worktreeDone()).isError).toBe(true)
  })

  it('goes everywhere once it was pushed', async () => {
    git(sub, 'push', '-q', 'origin', 'HEAD:main')
    expect(await entry()).toMatchObject({ auto: true, needsUnsavedConfirm: false, reason: 'Merged and clean — safe to remove; the branch is kept.' })
    expect((await worktreeDone()).isError).toBeFalsy()
    await reap.removeWorktreeDurably(lane, repo)
    expect(existsSync(lane)).toBe(false)
  })
})

describe('changes that exist somewhere else', () => {
  it('do not stop the removal when they are copies of files in the source checkout', async () => {
    for (const dir of [repo, lane]) writeFileSync(join(dir, 'copy.txt'), 'same\n')
    await reap.removeWorktreeDurably(lane, repo)
    expect(existsSync(lane)).toBe(false)
  })

  it('do not stop it when they were rescued, until something changes again', async () => {
    writeFileSync(join(lane, 'a.txt'), 'edited\n')
    expect((await reap.rescueWorktree(lane)).preserved).toBe(true)
    writeFileSync(join(lane, 'a.txt'), 'edited again\n')
    await expect(reap.removeWorktreeDurably(lane, repo)).rejects.toThrow(/uncommitted change/)
    writeFileSync(join(lane, 'a.txt'), 'edited\n')
    expect((await removeSelected([])).removed).toEqual([lane])
  })
})

// A library that releases on tags: the release commit is on no branch (Review #6533 V1).
describe('a submodule whose remote has a release tag on no branch', () => {
  let lib: string
  let release: string
  beforeEach(() => {
    lib = git(sub, 'remote', 'get-url', 'origin')
    git(lib, 'switch', '-q', '--detach')
    writeFileSync(join(lib, 's.txt'), 'released\n')
    git(lib, 'commit', '-qam', 'release')
    git(lib, 'tag', '-a', 'v1', '-m', 'v1')
    release = git(lib, 'rev-parse', 'HEAD')
    git(lib, 'switch', '-q', 'elsewhere')
  })
  /** A new lane, whose submodule is cloned with that tag, at `commit`. */
  const newLane = async (commit = 'main') => {
    const source = join(repo, 'vendor', 'lib')
    git(source, 'fetch', '-q', '--tags')
    git(source, 'checkout', '-q', commit)
    git(repo, 'commit', '-q', '--allow-empty', '-am', 'pin')
    ;({ path: lane, branch } = await wt.createWorktree(repo))
    git(lane, 'submodule', '--quiet', 'update', '--init')
    sub = join(lane, 'vendor', 'lib')
  }
  const counted = async () => (await facts()).submoduleCommits
  const commitInSub = (text: string) => { writeFileSync(join(sub, 's.txt'), text); git(sub, 'commit', '-qam', text.trim()) }
  const point = () => { git(lane, 'commit', '-qam', 'point at it') }

  it('closes unchanged, on the branch and pinned to the tag', async () => {
    for (const commit of ['main', 'v1']) {
      await newLane(commit)
      expect(git(sub, 'tag')).toBe('v1')
      expect(git(sub, 'rev-parse', 'HEAD') === release).toBe(commit === 'v1')
      expect(await counted()).toEqual([])
      expect((await worktreeDone()).isError).toBeFalsy()
      await reap.removeWorktreeDurably(lane, repo)
      expect(existsSync(lane)).toBe(false)
    }
  })

  it('closes unchanged when it is pinned to a commit that no ref names any more', async () => {
    git(repo, 'config', '--global', 'uploadpack.allowAnySHA1InWant', 'true')
    await newLane('v1')
    git(lib, 'tag', '-d', 'v1')
    ;({ path: lane, branch } = await wt.createWorktree(repo))
    git(lane, 'submodule', '--quiet', 'update', '--init')
    sub = join(lane, 'vendor', 'lib')
    expect(git(sub, 'tag')).toBe('')
    expect(git(sub, 'rev-parse', 'HEAD')).toBe(release)
    expect(await counted()).toEqual([])
  })

  it('still counts the commit a lane made on it, tagged or not, and says to push only its own', async () => {
    await newLane('v1')
    commitInSub('mine\n')
    point()
    expect(await counted()).toEqual([{ name: 'vendor/lib', commits: 1 }])
    git(sub, 'tag', 'mine')
    git(sub, 'checkout', '-q', 'v1') // now only the lane's tag names it
    git(lane, 'commit', '-qam', 'back')
    expect(await counted()).toEqual([{ name: 'vendor/lib', commits: 1 }])
    await expect(reap.removeWorktreeDurably(lane, repo)).rejects.toMatchObject({ left: 'it has 1 commit in the submodule vendor/lib that is on no remote' })
    expect((await worktreeDone()).content[0].text).toContain('Push only commits that you made in this session')
  })

  it('counts the lane\'s tag also after git packed the tags, and then the remote\'s as well', async () => {
    await newLane()
    // The checkout's time is kept in whole seconds.
    await new Promise((r) => setTimeout(r, 1100))
    commitInSub('mine\n')
    git(sub, 'tag', 'mine')
    git(sub, 'checkout', '-q', 'main')
    git(sub, 'pack-refs', '--all')
    expect((await counted())![0].commits).toBe(2)
  })
})

describe('a submodule repository without a commit (V3)', () => {
  // `lane` has a second submodule repository in its record, as an interrupted download leaves it.
  let other: string
  beforeEach(() => {
    other = join(git(lane, 'rev-parse', '--absolute-git-dir'), 'modules', 'other')
    git(lane, 'init', '-q', '--bare', other)
  })

  it('needs no confirmation when it holds nothing', async () => {
    expect((await entry()).needsUnsavedConfirm).toBe(false)
    await reap.removeWorktreeDurably(lane, repo)
    expect(existsSync(lane)).toBe(false)
  })

  it('counts commits it has on another branch, and is not taken for empty when its branch cannot be read', async () => {
    const tree = git(other, 'hash-object', '-t', 'tree', '-w', '/dev/null')
    git(other, 'update-ref', 'refs/heads/kept', git(other, 'commit-tree', tree, '-m', 'kept'))
    expect((await facts()).submoduleCommits).toEqual([{ name: 'other', commits: 1 }])
    writeFileSync(join(other, 'refs', 'heads', 'main'), 'broken\n')
    expect((await facts()).submoduleCommits).toBeNull()
  })
})
