import { describe, it, expect, afterAll, afterEach, beforeAll } from 'vitest'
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
let locked: string | undefined
const newLane = async () => { ({ path: lane, branch } = await wt.createWorktree(repo)) }
beforeAll(() => {
  writeFileSync(join(SANDBOX, 'gitconfig'), '[user]\n\tname = t\n\temail = t@t\n[init]\n\tdefaultBranch = main\n')
  repo = mkdtempSync(join(SANDBOX, 'repo-'))
  git(repo, 'init', '-q')
  for (let d = 0; d < 41; d++) {
    // Ten levels: the check also gave up below the eighth.
    const dir = join(repo, `d${d}`, ...(d ? [] : ['1', '2', '3', '4', '5', '6', '7', '8', '9']))
    mkdirSync(dir, { recursive: true })
    for (let f = 0; f < FILES / 41; f++) writeFileSync(join(dir, `${f}.txt`), 'x')
  }
  writeFileSync(join(repo, '.gitignore'), 'out/\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-qm', 'seed')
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
/** Another repository in the lane's ignored output, which git status does not show. */
const cloneInside = () => {
  mkdirSync(join(lane, 'out'))
  git(join(lane, 'out'), 'init', '-q', 'clone')
}

describe(`a worktree of ${FILES} files`, () => {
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

describe('a folder with another repository in its ignored output', () => {
  it('is refused by every removal, also when confirmed, and the overview says why', async () => {
    await newLane()
    cloneInside()
    const at = join(lane, 'out', 'clone', '.git')
    expect(await entry()).toMatchObject({ auto: false, blocked: `it contains a nested checkout (${at})` })
    const r = await reap.removeSelected([lane], [lane])
    expect(r.removed).toEqual([])
    expect(r.failed[0].error).toContain(`it contains a nested checkout (${at})`)
    expect(existsSync(at)).toBe(true)
  })

  it('makes Discard fail with the reason, before the lane is stopped, and keeps the branch', async () => {
    await newLane()
    cloneInside()
    let stopped = 0
    await expect(wt.discardBranch(lane, repo, branch, NO_LANES, { stopLane: async () => { stopped++ } })).rejects.toThrow(/it contains a nested checkout/)
    expect([stopped, existsSync(lane), hasBranch()]).toEqual([0, true, true])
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
