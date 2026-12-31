import { describe, it, expect, afterAll, afterEach, beforeAll, beforeEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Removing a worktree with more files than the check for another checkout used to read (Review #6533
// V2), and what is said when that check has no answer. All in a temp OPERATOR_DIR, never ~/.operator.
const SANDBOX = realpathSync(mkdtempSync(join(tmpdir(), 'operator-large-')))
process.env.OPERATOR_DIR = join(SANDBOX, 'home')
process.env.GIT_CONFIG_GLOBAL = join(SANDBOX, 'gitconfig')

const wt = await import('./worktree')
const reap = await import('./worktree-reap')

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const NO_LANES = { ptys: [] }
const FILES = 4_100
let repo: string
let lane: string
let branch: string
let lib: string | undefined
let locked: string | undefined
const newLane = async () => { ({ path: lane, branch } = await wt.createWorktree(repo)) }
/** A project of `files` files, in 41 folders when it has many. */
const seed = (files: number): string => {
  const dir = mkdtempSync(join(SANDBOX, 'repo-'))
  git(dir, 'init', '-q')
  const folders = files === 1 ? 1 : 41
  for (let d = 0; d < folders; d++) {
    // Ten levels: the check also gave up below the eighth.
    const at = join(dir, `d${d}`, ...(d ? [] : ['1', '2', '3', '4', '5', '6', '7', '8', '9']))
    mkdirSync(at, { recursive: true })
    for (let f = 0; f < files / folders; f++) writeFileSync(join(at, `${f}.txt`), 'x')
  }
  writeFileSync(join(dir, '.gitignore'), 'out/\nnode_modules/\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'seed')
  return dir
}
beforeAll(() => {
  writeFileSync(join(SANDBOX, 'gitconfig'), '[user]\n\tname = t\n\temail = t@t\n[init]\n\tdefaultBranch = main\n')
  repo = seed(1)
})
afterEach(() => { if (locked) chmodSync(locked, 0o755); locked = undefined })
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))

const entry = async () => (await reap.reapPlan({ withSizes: true })).entries.find((e) => e.path === lane)!
const hasBranch = () => git(repo, 'branch', '--list', branch) !== ''
/** An ignored folder in the lane that cannot be read, so whether a checkout is in it is not known. */
const lockFolder = () => {
  locked = join(lane, 'out')
  mkdirSync(locked)
  chmodSync(locked, 0o000)
}
/** A dependency in the lane's ignored output, as a build downloads it: at a release tag that is on no
 *  branch. Git status in the lane does not show it. */
const cloneInside = (at = join('out', 'clone')) => {
  if (!lib) {
    lib = mkdtempSync(join(SANDBOX, 'lib-'))
    git(lib, 'init', '-q')
    git(lib, 'commit', '-q', '--allow-empty', '-m', 'one')
    git(lib, 'switch', '-q', '--detach')
    writeFileSync(join(lib, 's.txt'), 'one\n')
    writeFileSync(join(lib, '.gitignore'), 'built/\n')
    git(lib, 'add', '-A')
    git(lib, 'commit', '-qm', 'release')
    git(lib, 'tag', 'v1')
    git(lib, 'switch', '-q', 'main')
  }
  git(lane, 'clone', '-q', lib, at)
  const clone = join(lane, at)
  git(clone, 'checkout', '-q', 'v1')
  return clone
}
const commitIn = (dir: string) => git(dir, 'commit', '-q', '--allow-empty', '-m', 'mine')

describe(`a worktree of ${FILES} files`, () => {
  let small: string
  beforeAll(() => { small = repo; repo = seed(FILES) })
  afterAll(() => { repo = small })

  it('is safe to remove in the overview, and is removed by a lane close and in Settings', async () => {
    await newLane()
    expect(await entry()).toMatchObject({ auto: true, needsUnsavedConfirm: false })
    await reap.removeWorktreeDurably(lane, repo)
    expect(existsSync(lane)).toBe(false)
    await newLane()
    expect(await reap.removeSelected([lane], [])).toEqual({ removed: [lane], failed: [] })
  })

  it('goes with Discard, and so does its branch', async () => {
    await newLane()
    await wt.discardBranch(lane, repo, branch, NO_LANES)
    expect([existsSync(lane), hasBranch()]).toEqual([false, false])
  })
})

describe('a folder that cannot be checked for another checkout', () => {
  it('is said in the overview, and is removed once a person confirmed it', async () => {
    await newLane()
    lockFolder()
    expect(await entry()).toMatchObject({ auto: false, needsUnsavedConfirm: true, unchecked: expect.stringContaining('cannot read') })
    expect((await wt.worktreeStatus(lane, true)).inside).toEqual({ unchecked: expect.stringContaining('cannot read') })
    expect((await wt.worktreeStatus(lane)).inside).toBeUndefined()
    await expect(reap.removeWorktreeDurably(lane, repo)).rejects.toThrow(/could not check it for another checkout: cannot read/)
    const refused = await reap.removeSelected([lane], [])
    expect(refused.failed).toMatchObject([{ path: lane, unread: true }])
    expect(existsSync(lane)).toBe(true)
    expect((await reap.removeSelected([lane], [lane])).removed).toEqual([lane])
    locked = undefined
  })

  it('is refused without a confirmation when the walk takes too long, and passed with one', async () => {
    await newLane()
    const limit = wt.diffLimits.timeoutMs
    // Git has its own limit, which this one is too short for: only the check for checkouts is asked.
    wt.diffLimits.timeoutMs = -1
    try {
      expect(await wt.checkoutInside(lane)).toMatchObject({ kind: 'unknown', why: expect.stringContaining('took longer than') })
    } finally {
      wt.diffLimits.timeoutMs = limit
    }
    await reap.removeWorktreeDurably(lane, repo)
  })
})

// Review #6544 W4: a build's downloads made a folder impossible to remove.
describe('a folder with a downloaded dependency in its ignored output', () => {
  it('is removed only after a confirmation that names it', async () => {
    await newLane()
    cloneInside()
    cloneInside(join('out', 'clone', 'built', 'deeper'))
    const paths = ['out/clone', 'out/clone/built/deeper']
    const names = `contains 2 other checkouts (${paths.join(', ')})`
    expect(await entry()).toMatchObject({ auto: false, wouldRemove: undefined, needsUnsavedConfirm: true, checkouts: paths, reason: expect.stringContaining(names) })
    expect((await wt.worktreeStatus(lane, true)).inside).toEqual({ checkouts: paths })
    // The removals that nobody confirms: a lane close, the next start, the safe button, Merge, Settings.
    await expect(reap.removeWorktreeDurably(lane, repo)).rejects.toMatchObject({ left: `it ${names}`, unread: false })
    await reap.queueRemoval({ path: lane, sourceRepo: repo, requestedAt: Date.now(), reason: 'lane close' })
    expect((await reap.drainPending(false)).removed).toEqual([])
    await reap.clearPending(lane)
    expect((await reap.reap({ dryRun: false, withSizes: true, confirmedPaths: [lane] })).removed).toEqual([])
    expect(await wt.mergeBranch(lane, repo, branch, 'main', NO_LANES)).toMatchObject({ ok: true, message: expect.stringContaining(`The worktree was kept, because it ${names}`) })
    expect((await reap.removeSelected([lane], [])).removed).toEqual([])
    expect(existsSync(lane)).toBe(true)
    expect((await reap.removeSelected([lane], [lane])).removed).toEqual([lane])
  })

  it('goes with Discard, and so does its branch', async () => {
    await newLane()
    cloneInside()
    await wt.discardBranch(lane, repo, branch, NO_LANES)
    expect([existsSync(lane), hasBranch()]).toEqual([false, false])
  })

  it('names what was found also when another folder could not be read', async () => {
    await newLane()
    cloneInside()
    locked = join(lane, 'out', 'locked')
    mkdirSync(locked)
    chmodSync(locked, 0o000)
    expect(await entry()).toMatchObject({ checkouts: ['out/clone'], unchecked: expect.stringContaining('cannot read'), needsUnsavedConfirm: true })
  })
})

describe('a folder with another repository that holds something of its own', () => {
  const holds: Array<[string, string, (clone: string) => void]> = [
    ['a changed file', 'with 1 uncommitted change', (c) => writeFileSync(join(c, 's.txt'), 'mine\n')],
    ['a new file', 'with 1 uncommitted change', (c) => writeFileSync(join(c, 'new.txt'), 'mine\n')],
    ['a commit', 'with 1 commit that is on no remote', commitIn],
    ['a commit on another branch', 'with 1 commit that is on no remote', (c) => { git(c, 'switch', '-qc', 'mine'); commitIn(c); git(c, 'checkout', '-q', 'v1') }],
    ['a commit that only the log names', 'with 1 commit that is on no remote', (c) => { commitIn(c); git(c, 'checkout', '-q', 'v1') }],
    ['a stash', 'that are on no remote', (c) => { writeFileSync(join(c, 's.txt'), 'mine\n'); git(c, 'stash', '-q') }],
    ['no remote', 'with 2 commits that are on no remote', (c) => { git(c, 'remote', 'remove', 'origin'); git(c, 'tag', '-d', 'v1'); git(c, 'pack-refs', '--all') }],
    ['a worktree', 'that has worktrees of its own', (c) => git(c, 'worktree', 'add', '-q', '-b', 'w', join(SANDBOX, `w-${Date.now()}`))],
    ['a repository that git cannot read', 'that git could not check', (c) => writeFileSync(join(c, '.git', 'HEAD'), 'nothing\n')],
  ]
  it.each(holds)('is refused also when confirmed: %s', async (_, why, change) => {
    await newLane()
    change(cloneInside())
    const at = join(lane, 'out', 'clone', '.git')
    const { blocked } = await entry()
    expect(blocked).toContain(`it contains a nested checkout (${at}) `)
    expect(blocked).toContain(why)
    const r = await reap.removeSelected([lane], [lane])
    expect(r.removed).toEqual([])
    expect(r.failed[0].error).toContain(blocked)
    expect(existsSync(at)).toBe(true)
  })

  it('is refused also when confirmed: a clone in a folder that git does not ignore', async () => {
    await newLane()
    cloneInside('beside')
    expect((await entry()).blocked).toContain('that git does not ignore')
    expect((await reap.removeSelected([lane], [lane])).removed).toEqual([])
  })

  it('makes Discard fail with the reason, before the lane is stopped, and keeps the branch', async () => {
    await newLane()
    commitIn(cloneInside())
    let stopped = 0
    await expect(wt.discardBranch(lane, repo, branch, NO_LANES, { stopLane: async () => { stopped++ } })).rejects.toThrow(/it contains a nested checkout/)
    expect([stopped, existsSync(lane), hasBranch()]).toEqual([0, true, true])
  })
})

// Review #6544 W7.
describe('a clone in node_modules', () => {
  const at = join('node_modules', '@scope', 'patched')
  beforeEach(newLane)

  it('goes without a question when it holds nothing of its own, or is not a repository', async () => {
    cloneInside(at)
    mkdirSync(join(lane, 'node_modules', 'published', '.git'), { recursive: true })
    expect(await entry()).toMatchObject({ auto: true, needsUnsavedConfirm: false })
    await reap.removeWorktreeDurably(lane, repo)
    expect(existsSync(lane)).toBe(false)
  })

  it('keeps the folder when it has a commit that is on no remote, or a change', async () => {
    const clone = cloneInside(at)
    writeFileSync(join(clone, 's.txt'), 'patched\n')
    expect((await entry()).blocked).toContain(`${join(lane, at, '.git')}) with 1 uncommitted change`)
    git(clone, 'commit', '-qam', 'patch')
    expect(await entry()).toMatchObject({ auto: false, blocked: expect.stringContaining('with 1 commit that is on no remote') })
    await expect(reap.removeWorktreeDurably(lane, repo)).rejects.toThrow(/with 1 commit that is on no remote/)
    expect(git(clone, 'log', '-1', '--format=%s')).toBe('patch')
  })
})

it('Discard says that the branch was kept when git does not delete it', async () => {
  await newLane()
  await reap.removeWorktreeDurably(lane, repo)
  const elsewhere = join(SANDBOX, 'elsewhere')
  git(repo, 'worktree', 'add', '-q', elsewhere, branch)
  await expect(wt.discardBranch(lane, repo, branch, NO_LANES)).rejects.toThrow(`the branch ${branch} was kept`)
  git(repo, 'worktree', 'remove', elsewhere)
  await wt.discardBranch(lane, repo, branch, NO_LANES)
  expect(hasBranch()).toBe(false)
})
