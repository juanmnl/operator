import { describe, it, expect, afterAll, beforeEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Work inside a submodule of a lane's worktree, on real git (Review #6517). All in a temp
// OPERATOR_DIR, never ~/.operator.
const SANDBOX = realpathSync(mkdtempSync(join(tmpdir(), 'operator-submodule-')))
process.env.OPERATOR_DIR = join(SANDBOX, 'home')
process.env.GIT_CONFIG_GLOBAL = join(SANDBOX, 'gitconfig')

const wt = await import('./worktree')
const reap = await import('./worktree-reap')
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
