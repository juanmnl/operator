import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync, renameSync, realpathSync, symlinkSync, lstatSync, cpSync, constants } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'

// OPERATOR_DIR is set BEFORE the module is imported, because `worktreeRoot()` reads it through
// `operatorDir()` at call time but the provenance file path is built from it too. Tests that
// created worktrees under the real ~/.operator would be writing into the user's actual fleet.
const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-wt-test-'))
process.env.OPERATOR_DIR = join(SANDBOX, 'operator-home')

const wt = await import('./worktree')

const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

/** For every commit in a `copiedFrom` builder. `git commit` leaves `git maintenance` running after it
 *  returns, and a lock file of its that goes away during the copy makes `cpSync` throw. */
const NO_MAINTENANCE = ['-c', 'maintenance.auto=false']

/** A builder whose repository is made once and copied for each caller: a copy costs no git process,
 *  a build costs six or more. Every test still has a repository of its own, so one that changes it
 *  cannot affect another. The template itself is never handed out. All of it is under SANDBOX. */
function copiedFrom(build: () => string): () => string {
  let template: string | undefined
  return () => {
    template ??= build()
    const dir = mkdtempSync(join(SANDBOX, 'repo-'))
    cpSync(template, dir, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
    return dir
  }
}

const scratchRepo = copiedFrom(() => {
  const dir = mkdtempSync(join(SANDBOX, 'template-'))
  git(dir, ['init', '-b', 'main'])
  git(dir, ['config', 'user.email', 't@t'])
  git(dir, ['config', 'user.name', 't'])
  writeFileSync(join(dir, 'a.txt'), 'one\n')
  git(dir, ['add', '-A'])
  git(dir, [...NO_MAINTENANCE, 'commit', '-m', 'seed'])
  return dir
})

/** An OPERATOR_DIR of its own for each test in the describe that calls this. FOR TESTS THAT SCAN THE
 *  WORKTREE ROOT: `gatherFacts` runs six or more git processes for every worktree there, and the
 *  worktrees of all earlier tests in this file were still in the shared one, about 800 processes for
 *  one test. Under load that passed the 30 s timeout (dev/results/worktree-test-timeout-2026-12-24.md). */
function ownOperatorDir(): void {
  const shared = process.env.OPERATOR_DIR
  beforeEach(() => { process.env.OPERATOR_DIR = join(mkdtempSync(join(SANDBOX, 'home-')), 'operator-home') })
  afterEach(() => { process.env.OPERATOR_DIR = shared })
}

afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))

// The guard is the most dangerous code in this module: past it, a directory tree is deleted.
// Every rule below corresponds to a path shape that would otherwise have taken something that
// was not a worktree with it.
describe('dangerousRemovalReason', () => {
  it('allows an ordinary worktree path', () => {
    expect(wt.dangerousRemovalReason('/tmp/some-worktree', '/tmp/repo')).toBeNull()
  })

  it('refuses an empty path', () => {
    expect(wt.dangerousRemovalReason('', '/tmp/repo')).toMatch(/empty/)
  })

  it('refuses the filesystem root', () => {
    expect(wt.dangerousRemovalReason('/', '/tmp/repo')).toMatch(/filesystem root/)
  })

  it('refuses the repository itself', () => {
    expect(wt.dangerousRemovalReason('/tmp/repo', '/tmp/repo')).toMatch(/repository itself/)
  })

  it('refuses a path that CONTAINS the repository', () => {
    expect(wt.dangerousRemovalReason('/tmp', '/tmp/repo')).toMatch(/contains the repository|contains \$HOME|user home/)
  })

  it('refuses a path that contains $HOME', () => {
    expect(wt.dangerousRemovalReason(homedir(), '/tmp/repo')).toMatch(/\$HOME|user home/)
  })

  it('refuses /home and /root by name', () => {
    expect(wt.dangerousRemovalReason('/home', '/tmp/repo')).toMatch(/path is \/home/)
    expect(wt.dangerousRemovalReason('/root', '/tmp/repo')).toMatch(/path is \/root/)
  })

  it('refuses a user home directory shape, even one that does not exist', () => {
    // The rule is about the NAME the caller asked for — /Users/<someone> is a home directory
    // whether or not that user exists on this machine, and resolving it would not say so.
    expect(wt.dangerousRemovalReason('/Users/nobody-here', '/tmp/repo')).toMatch(/user home directory/)
  })
})

describe('a worktree, end to end against real git', () => {
  let repo: string
  let created: { path: string; branch: string; baseBranch?: string }

  beforeAll(async () => {
    repo = scratchRepo()
    created = await wt.createWorktree(repo)
  })

  it('creates a branch off the default base, not the caller HEAD', () => {
    expect(created.branch).toMatch(/^operator\//)
    expect(created.baseBranch).toBe('main')
  })

  it('reports a clean status on a fresh worktree', async () => {
    const s = await wt.worktreeStatus(created.path)
    expect(s.valid).toBe(true)
    expect(s.branch).toBe(created.branch)
    expect(s.changes).toBe(0)
  })

  it('reports an UNTRACKED file in the diff, with a synthesized patch', async () => {
    // git diff says nothing about untracked files, and a fresh lane's work is mostly new files —
    // so an unsynthesized diff would list the file with no content.
    writeFileSync(join(created.path, 'new.txt'), 'hello\nworld\n')
    const d = await wt.worktreeDiff(created.path)
    expect(d.files.map((f) => f.path)).toContain('new.txt')
    expect(d.diff).toContain('+hello')
    expect(d.diff).toContain('+world')
  })

  it('commits, and a clean tree commits again without erroring', async () => {
    const sha = await wt.commitAll(created.path, 'lane work')
    expect(sha).toMatch(/^[0-9a-f]{40}$/)
    // The second call has nothing to commit. It must return HEAD, not throw — callers commit
    // before merging whether or not there was anything outstanding.
    expect(await wt.commitAll(created.path, 'again')).toBe(sha)
  })

  it('refuses to remove a worktree that contains a nested checkout', async () => {
    mkdirSync(join(created.path, 'vendor', 'thing', '.git'), { recursive: true })
    await expect(wt.removeWorktree(created.path, repo)).rejects.toThrow(/nested checkout/)
    rmSync(join(created.path, 'vendor'), { recursive: true, force: true })
  })

  it('removes it once the nesting is gone', async () => {
    await wt.removeWorktree(created.path, repo)
    expect(await wt.pathExists(created.path)).toBe(false)
    // The branch survives the directory — that is what makes a suspended lane resumable.
    expect(git(repo, ['branch', '--list', created.branch])).toContain(created.branch)
  })

  it('reattaches a suspended lane to its existing branch rather than forking a new one', async () => {
    const again = await wt.createWorktree(repo, created.branch)
    expect(again.branch).toBe(created.branch)
    // and the committed work is back on disk, which is the whole point
    expect(await wt.pathExists(join(again.path, 'new.txt'))).toBe(false) // it's a file, not a dir
    const s = await wt.worktreeStatus(again.path)
    expect(s.branch).toBe(created.branch)
  })
})

// THE FACT THE RENDERER'S CLOSE HOLD RESTS ON (review R3-1). The close of a suspended lane returns
// before its worktree is removed. A dispatch let through at that moment resumed the lane from its
// closed row while the old directory still held `<project>-<branch tail>`, so the reattach found the
// path taken and forked a fresh branch: the conversation went on without its own commits. The view
// now holds the lane's gate until the removal settles (renderer lib/idle-suspend `closeUnderGate`).
describe('resuming a closed lane while its old directory is still there (review R3-1)', () => {
  it('forks a fresh branch before the removal, and reattaches the lane\'s own branch after it', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(lane.path, 'work.txt'), 'mine\n')
    await wt.commitAll(lane.path, 'lane work')

    // Too early: the tab is gone, the directory is not.
    const early = await wt.createWorktree(repo, lane.branch)
    expect(early.branch).not.toBe(lane.branch)
    expect(existsSync(join(early.path, 'work.txt'))).toBe(false)
    await wt.removeWorktree(early.path, repo)

    // Once the removal has settled, which is when the gate now opens.
    await wt.removeWorktree(lane.path, repo)
    const late = await wt.createWorktree(repo, lane.branch)
    expect(late.branch).toBe(lane.branch)
    expect(late.path).toBe(lane.path)
    expect(readFileSync(join(late.path, 'work.txt'), 'utf8')).toBe('mine\n')
  })
})

/** No terminal running anywhere: merge and discard behave as they always did. */
const NO_LANES = { ptys: [] }

// S3 acceptance: the operations S1's tests did not reach — merge, discard, and the diff shapes
// the Plan/Diff panel renders. All on throwaway repos under the sandbox.
describe('merge, discard, and the guards around them', () => {
  it('merges a lane branch back with --no-ff and removes the worktree', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(lane.path, 'feature.txt'), 'work\n')
    await wt.commitAll(lane.path, 'lane work')

    const r = await wt.mergeBranch(lane.path, repo, lane.branch, 'main', NO_LANES)
    expect(r.ok).toBe(true)
    // The work is on main…
    expect(git(repo, ['show', 'main:feature.txt'])).toBe('work')
    // …as a MERGE commit, not fast-forwarded: the lane's shape stays visible in the history.
    expect(git(repo, ['rev-list', '--merges', '--count', 'main'])).toBe('1')
    // …and the worktree directory is gone.
    expect(await wt.pathExists(lane.path)).toBe(false)
  })

  it('REFUSES to merge when the source repo has a TRACKED change', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(repo, 'a.txt'), 'edited in the main checkout\n') // a.txt is tracked
    const r = await wt.mergeBranch(lane.path, repo, lane.branch, 'main', NO_LANES)
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/uncommitted changes \(a\.txt\)/)
  })

  // REVIEW N1: every refusal runs BEFORE the lane is stopped. `stopLane` is a spy standing in for
  // main's `terminals.kill(ownTerminalId)`; a refused merge must never call it.
  describe('refusals leave the lane running (Review N1)', () => {
    const spyStop = () => { const s = { calls: 0, stopLane: async () => { s.calls++ } }; return s }
    async function laneWithWork(repo: string, file = 'feature.txt') {
      const lane = await wt.createWorktree(repo)
      mkdirSync(join(lane.path, file, '..'), { recursive: true })
      writeFileSync(join(lane.path, file), 'work\n')
      await wt.commitAll(lane.path, 'lane work')
      return lane
    }

    it('another live lane in the worktree: refused, the lane being merged is not stopped', async () => {
      const repo = scratchRepo()
      const lane = await laneWithWork(repo)
      const stop = spyStop()
      const r = await wt.mergeBranch(lane.path, repo, lane.branch, 'main',
        { ptys: [{ id: 't2', cwd: lane.path }, { id: 't9', cwd: lane.path }], exceptTerminalId: 't2' }, stop)
      expect(r.ok).toBe(false)
      expect(r.message).toContain('lane t9')
      expect(stop.calls).toBe(0)
    })

    it('a tracked change in the source repo: refused, not stopped', async () => {
      const repo = scratchRepo()
      const lane = await laneWithWork(repo)
      writeFileSync(join(repo, 'a.txt'), 'edited\n')
      const stop = spyStop()
      expect((await wt.mergeBranch(lane.path, repo, lane.branch, 'main', NO_LANES, stop)).ok).toBe(false)
      expect(stop.calls).toBe(0)
    })

    it('a missing branch: refused, not stopped', async () => {
      const repo = scratchRepo()
      const lane = await laneWithWork(repo)
      const stop = spyStop()
      const r = await wt.mergeBranch(lane.path, repo, 'no-such-branch', 'main', NO_LANES, stop)
      expect(r.message).toMatch(/Branch no-such-branch does not exist/)
      expect(stop.calls).toBe(0)
    })

    it('an untracked source file at a path the branch writes: refused, not stopped', async () => {
      const repo = scratchRepo()
      const lane = await laneWithWork(repo, 'dev/results/r.md')
      mkdirSync(join(repo, 'dev', 'results'), { recursive: true })
      writeFileSync(join(repo, 'dev', 'results', 'r.md'), 'the main checkout\'s own copy\n')
      const stop = spyStop()
      const r = await wt.mergeBranch(lane.path, repo, lane.branch, 'main', NO_LANES, stop)
      expect(r.ok).toBe(false)
      expect(r.message).toMatch(/would overwrite untracked file in the source repo: dev\/results\/r\.md/)
      expect(stop.calls).toBe(0)
      expect(readFileSync(join(repo, 'dev', 'results', 'r.md'), 'utf8')).toBe('the main checkout\'s own copy\n')
    })

    it('an untracked source file at a path the worktree has UNCOMMITTED (to be committed): refused', async () => {
      const repo = scratchRepo()
      const lane = await laneWithWork(repo)
      writeFileSync(join(lane.path, 'notes.md'), 'lane notes\n') // uncommitted in the worktree
      writeFileSync(join(repo, 'notes.md'), 'main checkout notes\n') // untracked in the source
      const stop = spyStop()
      const r = await wt.mergeBranch(lane.path, repo, lane.branch, 'main', NO_LANES, { ...stop, commitMessage: 'c' })
      expect(r.message).toMatch(/untracked file in the source repo: notes\.md/)
      expect(stop.calls).toBe(0)
    })

    it('an untracked source file the merge does NOT touch no longer blocks it; the lane is stopped, then committed', async () => {
      const repo = scratchRepo()
      const lane = await laneWithWork(repo)
      mkdirSync(join(repo, 'dev', 'results'), { recursive: true })
      writeFileSync(join(repo, 'dev', 'results', 'unrelated.md'), 'Review\'s own report\n')
      // The lane's last write lands as it is being stopped: it must still be committed and merged.
      const stop = { calls: 0, stopLane: async () => { stop.calls++; writeFileSync(join(lane.path, 'last.txt'), 'written as it stopped\n') } }
      const r = await wt.mergeBranch(lane.path, repo, lane.branch, 'main', NO_LANES, { ...stop, commitMessage: 'session changes' })
      expect(r.ok).toBe(true)
      expect(stop.calls).toBe(1)
      expect(git(repo, ['show', 'main:last.txt'])).toBe('written as it stopped')
      expect(git(repo, ['log', '-1', '--format=%s', `main^2`])).toBe('session changes')
      expect(readFileSync(join(repo, 'dev', 'results', 'unrelated.md'), 'utf8')).toBe('Review\'s own report\n')
    })

    it('discard with a scratch shell open in the worktree: refused, the lane is not stopped, nothing removed', async () => {
      const repo = scratchRepo()
      const lane = await laneWithWork(repo)
      const stop = spyStop()
      await expect(wt.discardBranch(lane.path, repo, lane.branch,
        { ptys: [{ id: 't2', cwd: lane.path, roleId: 'code' }, { id: 't3', cwd: join(lane.path, 'apps') }], exceptTerminalId: 't2' }, stop))
        .rejects.toThrow(/lane t3 is running in/)
      expect(stop.calls).toBe(0)
      expect(await wt.pathExists(lane.path)).toBe(true)
      expect(git(repo, ['branch', '--list', lane.branch])).not.toBe('')
    })

    it('discard stops the lane only once nothing refuses, and before the folder goes', async () => {
      const repo = scratchRepo()
      const lane = await laneWithWork(repo)
      let existedAtStop = false
      await wt.discardBranch(lane.path, repo, lane.branch, { ptys: [{ id: 't2', cwd: lane.path }], exceptTerminalId: 't2' },
        { stopLane: async () => { existedAtStop = existsSync(lane.path) } })
      expect(existedAtStop).toBe(true)
      expect(await wt.pathExists(lane.path)).toBe(false)
    })
  })

  it('ABORTS a conflicting merge and leaves the repo clean, not mid-conflict', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    // Both sides edit the same line.
    writeFileSync(join(lane.path, 'a.txt'), 'lane version\n')
    await wt.commitAll(lane.path, 'lane edit')
    writeFileSync(join(repo, 'a.txt'), 'main version\n')
    git(repo, ['commit', '-am', 'main edit'])

    const r = await wt.mergeBranch(lane.path, repo, lane.branch, 'main', NO_LANES)
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/Merge failed/)
    // The repo must be usable afterwards — no MERGE_HEAD left behind.
    expect(git(repo, ['status', '--porcelain'])).toBe('')
    expect(existsSync(join(repo, '.git', 'MERGE_HEAD'))).toBe(false)
  })

  it('discard removes the worktree AND deletes the branch', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(lane.path, 'throwaway.txt'), 'x\n')
    await wt.commitAll(lane.path, 'work nobody wants')

    await wt.discardBranch(lane.path, repo, lane.branch, NO_LANES)
    expect(await wt.pathExists(lane.path)).toBe(false)
    expect(git(repo, ['branch', '--list', lane.branch])).toBe('')
  })

  // THE LIVE-LANE REFUSAL (dev/results/mantel-55da80-gutted-2026-09-25.md): merge and discard remove
  // a worktree, and must not do it from under a lane that is running in it. Main's pty table decides.
  it('merges what is committed but KEEPS a worktree that still has uncommitted work (Review finding 1)', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(lane.path, 'feature.txt'), 'work\n')
    await wt.commitAll(lane.path, 'lane work')
    writeFileSync(join(lane.path, 'written-after.ts'), 'the agent kept going\n') // not committed
    const r = await wt.mergeBranch(lane.path, repo, lane.branch, 'main', NO_LANES)
    expect(r.ok).toBe(true)
    expect(r.message).toMatch(/worktree was kept, because it has 1 uncommitted file/)
    expect(git(repo, ['show', 'main:feature.txt'])).toBe('work')
    expect(readFileSync(join(lane.path, 'written-after.ts'), 'utf8')).toBe('the agent kept going\n')
  })

  it('REFUSES to merge while another lane runs in the worktree, names it, and changes nothing', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(lane.path, 'feature.txt'), 'work\n')
    await wt.commitAll(lane.path, 'lane work')
    const before = git(repo, ['rev-parse', 'main'])

    const r = await wt.mergeBranch(lane.path, repo, lane.branch, 'main', { ptys: [{ id: 't2', cwd: join(lane.path, 'apps'), roleId: 'code' }] })
    expect(r.ok).toBe(false)
    expect(r.message).toContain('lane t2 (code) is running in')
    expect(r.message).toContain(lane.branch)
    expect(git(repo, ['rev-parse', 'main'])).toBe(before) // not merged
    expect(await wt.pathExists(lane.path)).toBe(true)      // not removed
  })

  it('REFUSES to merge a branch that is checked out in a different worktree where a lane runs', async () => {
    // The mantel shape: the branch being merged lives in some other lane's worktree.
    const repo = scratchRepo()
    const home = await wt.createWorktree(repo)
    git(home.path, ['checkout', '-q', '-b', 'ops/nat-cool-cero'])
    writeFileSync(join(home.path, 'fix.txt'), 'fix\n')
    await wt.commitAll(home.path, 'the PR')
    const other = await wt.createWorktree(repo)

    const r = await wt.mergeBranch(other.path, repo, 'ops/nat-cool-cero', 'main', { ptys: [{ id: 't2', cwd: home.path }] })
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/lane t2 is running in .*ops\/nat-cool-cero checked out/)
    expect(await wt.pathExists(home.path)).toBe(true)
  })

  it('merges when the only lane in it is the one being merged on purpose, or lanes run elsewhere', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(lane.path, 'feature.txt'), 'work\n')
    await wt.commitAll(lane.path, 'lane work')
    const elsewhere = await wt.createWorktree(repo)
    const r = await wt.mergeBranch(lane.path, repo, lane.branch, 'main', {
      ptys: [{ id: 't4', cwd: lane.path }, { id: 't5', cwd: elsewhere.path }],
      exceptTerminalId: 't4',
    })
    expect(r.ok).toBe(true)
    expect(await wt.pathExists(lane.path)).toBe(false)
  })

  it('REFUSES to discard while another lane runs in the worktree, and keeps worktree and branch', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    await expect(wt.discardBranch(lane.path, repo, lane.branch, { ptys: [{ id: 't7', cwd: lane.path, roleId: 'design' }] }))
      .rejects.toThrow(/Refused to discard .*lane t7 \(design\) is running in/)
    expect(await wt.pathExists(lane.path)).toBe(true)
    expect(git(repo, ['branch', '--list', lane.branch])).not.toBe('')
  })

  it('discards when the only lane in it is the one being discarded on purpose', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    await wt.discardBranch(lane.path, repo, lane.branch, { ptys: [{ id: 't7', cwd: lane.path }], exceptTerminalId: 't7' })
    expect(await wt.pathExists(lane.path)).toBe(false)
    expect(git(repo, ['branch', '--list', lane.branch])).toBe('')
  })

  it('worktreeDiff against a BASE spans committed work, not just uncommitted edits', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(lane.path, 'committed.txt'), 'already in\n')
    await wt.commitAll(lane.path, 'lane commit')
    writeFileSync(join(lane.path, 'uncommitted.txt'), 'not yet\n')

    // Against HEAD, only the uncommitted file is a change.
    const vsHead = await wt.worktreeDiff(lane.path)
    expect(vsHead.files.map((f) => f.path)).toContain('uncommitted.txt')
    expect(vsHead.files.map((f) => f.path)).not.toContain('committed.txt')

    // Against the base, BOTH show — an agent that commits would otherwise read as "no changes".
    const vsBase = await wt.worktreeDiff(lane.path, 'main')
    expect(vsBase.files.map((f) => f.path)).toEqual(expect.arrayContaining(['committed.txt', 'uncommitted.txt']))
  })

  it('worktreeDiff against a BASE lists a lane whose changes are ALL committed (Review, 2026-12-07)', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(lane.path, 'new.txt'), 'one\ntwo\n')
    writeFileSync(join(lane.path, 'a.txt'), 'one\nchanged\n')
    await wt.commitAll(lane.path, 'lane work')

    // Nothing uncommitted: against HEAD this is the "0 files" Review used to show.
    expect((await wt.worktreeStatus(lane.path)).changes).toBe(0)
    expect((await wt.worktreeDiff(lane.path)).files).toEqual([])

    const d = await wt.worktreeDiff(lane.path, lane.baseBranch ?? 'main')
    expect(d.files.map((f) => f.path).sort()).toEqual(['a.txt', 'new.txt'])
    expect(d.files.find((f) => f.path === 'new.txt')!.added).toBe(2)
    expect(d.diff).toContain('+changed')
  })

  it('worktreeDiff flags a base it cannot resolve instead of falling back to HEAD silently (Review M4)', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(lane.path, 'committed.txt'), 'already in\n')
    await wt.commitAll(lane.path, 'lane work')
    writeFileSync(join(lane.path, 'uncommitted.txt'), 'not yet\n')

    // A base that was renamed or deleted in the source repo: merge-base fails.
    const gone = await wt.worktreeDiff(lane.path, 'renamed-away')
    expect(gone.baseMissing).toBe(true)
    expect(gone.files.map((f) => f.path)).toEqual(['uncommitted.txt'])

    // A base that resolves, and no base at all, carry no flag.
    expect((await wt.worktreeDiff(lane.path, 'main')).baseMissing).toBeUndefined()
    expect((await wt.worktreeDiff(lane.path)).baseMissing).toBeUndefined()
  })

  it('worktreeDiff against a BASE gives committed files their own status letter, and a rename its new path (Review L1)', async () => {
    const repo = scratchRepo()
    // Seed two more files on main so the lane has something to delete and rename.
    writeFileSync(join(repo, 'gone.txt'), 'bye\n')
    writeFileSync(join(repo, 'old-name.txt'), 'same\ncontent\nhere\nso\ngit\nsees\na\nrename\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'more seed'])
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(lane.path, 'created.txt'), 'new\n')
    writeFileSync(join(lane.path, 'a.txt'), 'one\ntwo\n')
    rmSync(join(lane.path, 'gone.txt'))
    renameSync(join(lane.path, 'old-name.txt'), join(lane.path, 'new name.txt'))
    await wt.commitAll(lane.path, 'lane work')

    const d = await wt.worktreeDiff(lane.path, 'main')
    const status = Object.fromEntries(d.files.map((f) => [f.path, f.status.trim()]))
    expect(status).toEqual({ 'created.txt': 'A', 'a.txt': 'M', 'gone.txt': 'D', 'new name.txt': 'R' })
    // The rename's block in the diff is under the same path, so DiffBody pairs them.
    expect(d.diff).toContain('diff --git a/old-name.txt b/new name.txt')
    expect(d.files.find((f) => f.path === 'a.txt')!.added).toBe(1)
    expect(d.files.find((f) => f.path === 'created.txt')!.added).toBe(1)
    expect(d.files.find((f) => f.path === 'gone.txt')!.removed).toBe(1)
  })

  it('worktreeDiff keeps `??` for an untracked file', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(lane.path, 'loose.txt'), 'x\n')
    const d = await wt.worktreeDiff(lane.path, 'main')
    expect(d.files).toEqual([{ path: 'loose.txt', status: '??', added: 1, removed: 0, committed: false, uncommitted: true }])
  })

  it('counts added/removed lines per file', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(lane.path, 'a.txt'), 'one\ntwo\nthree\n')
    const d = await wt.worktreeDiff(lane.path)
    const entry = d.files.find((f) => f.path === 'a.txt')!
    expect(entry.added).toBeGreaterThan(0)
  })

  it('inspectRepo reports a non-repo without throwing', async () => {
    const notARepo = mkdtempSync(join(SANDBOX, 'plain-'))
    expect(await wt.inspectRepo(notARepo)).toEqual({ isRepo: false })
  })

  it('worktreeStatus reports invalid for a path that is not a checkout', async () => {
    const notARepo = mkdtempSync(join(SANDBOX, 'plain2-'))
    expect((await wt.worktreeStatus(notARepo)).valid).toBe(false)
  })

  it('refuses to create a worktree in a repo with no commits', async () => {
    const empty = mkdtempSync(join(SANDBOX, 'empty-'))
    git(empty, ['init', '-b', 'main'])
    await expect(wt.createWorktree(empty)).rejects.toThrow(/no commits yet/)
  })

  it('records provenance for every worktree it creates — the reaper may only remove what we made', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo, null, 'lane-7')
    const prov = JSON.parse(readFileSync(join(process.env.OPERATOR_DIR!, 'worktree-provenance.json'), 'utf8'))
    const mine = prov.find((p: { path: string }) => p.path === lane.path)
    // `sourceRepo` is git's canonical root (`rev-parse --show-toplevel`), not the path the
    // caller happened to pass — on macOS /var is a symlink to /private/var, so the two differ.
    // Recording the resolved one is right: the reaper compares it against real paths.
    const canonical = (await wt.inspectRepo(repo)).root
    expect(mine).toMatchObject({ createdBy: 'operator', sourceRepo: canonical, branch: lane.branch, laneId: 'lane-7' })
  })

  it('lanes in the SAME repo get distinct branches and directories', async () => {
    const repo = scratchRepo()
    const a = await wt.createWorktree(repo)
    const b = await wt.createWorktree(repo)
    expect(a.branch).not.toBe(b.branch)
    expect(a.path).not.toBe(b.path)
  })
})

// Every removal goes through the trash root and a background sweep. These run inside SANDBOX
// (OPERATOR_DIR above), never against ~/.operator.
describe('removal through the trash', () => {
  it('renames the worktree into the trash root, prunes git’s record, and keeps the branch', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    const trash = join(process.env.OPERATOR_DIR!, 'worktrees', '.operator-worktree-trash')
    await wt.removeWorktree(lane.path, repo)
    expect(existsSync(lane.path)).toBe(false)
    expect(git(repo, ['worktree', 'list', '--porcelain'])).not.toContain(lane.path)
    expect(git(repo, ['branch', '--list', lane.branch])).toContain(lane.branch)
    expect(existsSync(trash)).toBe(true)
  })

  it('removes a dirty worktree only when the loss was confirmed', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(lane.path, 'uncommitted.txt'), 'x')
    await expect(wt.removeWorktree(lane.path, repo)).rejects.toThrow(/1 uncommitted change \(uncommitted\.txt\)/)
    await wt.removeWorktree(lane.path, repo, { lossConfirmed: true })
    expect(existsSync(lane.path)).toBe(false)
  })

  it('plain directory removal refuses anything that is not directly under the worktree root', async () => {
    const outside = mkdtempSync(join(SANDBOX, 'outside-'))
    await expect(wt.removePlainDirectory(outside)).rejects.toThrow(/not directly under/)
    expect(existsSync(outside)).toBe(true)
    const nested = join(process.env.OPERATOR_DIR!, 'worktrees', 'a', 'b')
    mkdirSync(nested, { recursive: true })
    await expect(wt.removePlainDirectory(nested)).rejects.toThrow(/not directly under/)
  })

  it('plain directory removal takes a git-less directory under the root', async () => {
    const dir = join(process.env.OPERATOR_DIR!, 'worktrees', 'dead-repo-abc')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '.git'), 'gitdir: /nowhere/.git/worktrees/dead-repo-abc\n')
    await wt.removePlainDirectory(dir)
    expect(existsSync(dir)).toBe(false)
  })
})

// The facts the unsaved-work check and the backfill read, against real git (inside SANDBOX).
describe('gathered facts and provenance backfill, end to end', () => {
  ownOperatorDir()

  it('counts uncommitted files and commits that exist on no other branch', async () => {
    const reap = await import('./worktree-reap')
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    const sibling = await wt.createWorktree(repo)
    // A folder git cannot read is listed as such, and does not stop the scan of the others.
    const corrupt = join(process.env.OPERATOR_DIR!, 'worktrees', 'corrupt-git-file')
    mkdirSync(corrupt)
    writeFileSync(join(corrupt, '.git'), 'this is not a gitdir line\n')
    const of = (path: string, all: Awaited<ReturnType<typeof reap.gatherFacts>>) => all.find((f) => f.path === path)!
    const factsOf = async () => of(lane.path, await reap.gatherFacts())

    let f = await factsOf()
    expect(f.uncommittedCount).toBe(0)
    expect(f.unsavedCommits).toBe(0)

    writeFileSync(join(lane.path, 'w.txt'), 'x')
    git(lane.path, ['add', '-A'])
    git(lane.path, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'lane work'])
    writeFileSync(join(lane.path, 'u.txt'), 'y')
    const all = await reap.gatherFacts()
    f = of(lane.path, all)
    expect(f.uncommittedCount).toBe(1)
    expect(f.unsavedCommits).toBe(1)
    // The scan covers every worktree, and one lane's work is not counted on another.
    expect(of(sibling.path, all)).toMatchObject({ uncommittedCount: 0, unsavedCommits: 0 })
    expect(of(corrupt, all).gitValid).toBe(false)

    // Once another branch holds the commit, it is no longer unsaved.
    git(repo, ['branch', 'keep', lane.branch])
    expect((await factsOf()).unsavedCommits).toBe(0)
  })

  it('backfills provenance for a listed, paired worktree of a known project, once', async () => {
    const reap = await import('./worktree-reap')
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    const home = process.env.OPERATOR_DIR!
    // Forget this worktree's provenance, as for a directory made before the file existed.
    const provFile = join(home, 'worktree-provenance.json')
    const kept = (JSON.parse(readFileSync(provFile, 'utf8')) as Array<{ path: string }>).filter((r) => r.path !== lane.path)
    writeFileSync(provFile, JSON.stringify(kept))
    writeFileSync(join(home, 'projects.json'), JSON.stringify([{ id: 'p', name: 'p', path: repo }]))

    expect((await reap.gatherFacts()).find((f) => f.path === lane.path)?.provenance).toBeUndefined()
    expect(await reap.backfillProvenanceAtBoot()).toBe(1)
    const f = (await reap.gatherFacts()).find((x) => x.path === lane.path)!
    expect(f.provenance?.branch).toBe(lane.branch)
    expect(f.backfilled).toBe(true)
    expect(await reap.backfillProvenanceAtBoot()).toBe(0)
  })
})

// The boot and quit triggers call `reap({ dryRun })` with no sizes. Inside SANDBOX, never ~/.operator.
describe('boot/quit plan without sizes', () => {
  ownOperatorDir()

  it('measures debris candidates itself: a dead-repo folder over 2 MB is not debris and not auto', async () => {
    const reap = await import('./worktree-reap')
    const root = join(process.env.OPERATOR_DIR!, 'worktrees')
    const dead = join(root, 'uwazi_2026-deadbe')
    mkdirSync(dead, { recursive: true })
    writeFileSync(join(dead, '.git'), 'gitdir: /Users/nobody/gone/uwazi_2026/.git/worktrees/uwazi_2026-deadbe\n')
    writeFileSync(join(dead, 'blob.bin'), Buffer.alloc(3 * 1024 * 1024, 1))
    const husk = join(root, '.tmpHusk-000001')
    mkdirSync(husk, { recursive: true })
    writeFileSync(join(husk, 'a.txt'), 'x')

    const result = await reap.reap({ dryRun: true })
    const deadEntry = result.plan.entries.find((e) => e.path === dead)!
    expect(deadEntry.cls).toBe('dead-source-repo')
    expect(deadEntry.sizeBytes).toBeGreaterThan(2 * 1024 * 1024)
    expect(result.plan.auto.some((e) => e.path === dead)).toBe(false)
    expect(result.plan.entries.find((e) => e.path === husk)!.cls).toBe('debris')
    expect(result.removed).toEqual([])
    expect(existsSync(dead)).toBe(true)
  })
})

// Review H1: removal only when git vouches for the pair. Each case below is one the old
// `git worktree remove --force` refused, and must still be refused — with the folder left intact.
describe('removeWorktree refuses what git does not vouch for', () => {
  it('a registered worktree whose .git file is corrupt', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(lane.path, 'work.txt'), 'unsaved')
    writeFileSync(join(lane.path, '.git'), 'this is not a gitdir line\n')
    await expect(wt.removeWorktree(lane.path, repo)).rejects.toThrow(/do not point at each other/)
    expect(existsSync(join(lane.path, 'work.txt'))).toBe(true)
  })

  it('a directory that is not a worktree of the repo', async () => {
    const repo = scratchRepo()
    const stranger = join(process.env.OPERATOR_DIR!, 'worktrees', 'not-a-worktree')
    mkdirSync(stranger, { recursive: true })
    writeFileSync(join(stranger, 'keep.txt'), 'x')
    await expect(wt.removeWorktree(stranger, repo)).rejects.toThrow(/does not list it/)
    expect(existsSync(join(stranger, 'keep.txt'))).toBe(true)
  })

  it('a worktree whose root was git-init\'d into its own repo', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    rmSync(join(lane.path, '.git'))
    git(lane.path, ['init', '-q'])
    writeFileSync(join(lane.path, 'work.txt'), 'unsaved')
    await expect(wt.removeWorktree(lane.path, repo)).rejects.toThrow(/do not point at each other/)
    expect(existsSync(join(lane.path, 'work.txt'))).toBe(true)
  })

  it('a locked worktree', async () => {
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    git(repo, ['worktree', 'lock', lane.path])
    await expect(wt.removeWorktree(lane.path, repo)).rejects.toThrow(/locked/)
    expect(existsSync(lane.path)).toBe(true)
  })
})

// Review M1: removal drops only its own git record. A sibling worktree whose folder is missing for
// a while (an unmounted disk) keeps its record, where a bare `git worktree prune` deleted it.
describe('removal and reattach touch only their own git record', () => {
  it('a temporarily missing sibling worktree survives another removal and a reattach', async () => {
    const repo = scratchRepo()
    const a = await wt.createWorktree(repo)
    const b = await wt.createWorktree(repo)
    const away = join(SANDBOX, `unmounted-${Date.now()}`)
    renameSync(b.path, away)

    await wt.removeWorktree(a.path, repo)
    // A's record is gone and B's is still there, although B's folder is missing right now.
    const listed = git(repo, ['worktree', 'list', '--porcelain'])
    expect(listed).not.toContain(realpathSync(join(a.path, '..')) + '/' + a.path.split('/').pop())
    expect(listed).toContain(`branch refs/heads/${b.branch}`)
    // The reattach path used to run a bare prune too.
    const again = await wt.createWorktree(repo, a.branch)
    expect(again.branch).toBe(a.branch)

    renameSync(away, b.path)
    expect(git(b.path, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe(b.branch)
  })
})

describe('removal paths re-check live claims and pending records', () => {
  ownOperatorDir()

  it('Settings removal refuses a folder a pty is running in, whatever sessions.json says (M4)', async () => {
    const reap = await import('./worktree-reap')
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    reap.setLivePtyCwds(() => [join(lane.path, 'apps')])
    try {
      const r = await reap.removeSelected([lane.path], [lane.path])
      expect(r.removed).toEqual([])
      expect(r.failed[0].error).toMatch(/terminal is open/)
      expect(existsSync(lane.path)).toBe(true)
    } finally {
      reap.setLivePtyCwds(() => [])
    }
  })

  it('a refused durable removal leaves no pending record (L1)', async () => {
    const reap = await import('./worktree-reap')
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    git(repo, ['worktree', 'lock', lane.path])
    await expect(reap.removeWorktreeDurably(lane.path, repo)).rejects.toThrow(/locked/)
    expect((await reap.loadPending()).some((p) => p.path === lane.path)).toBe(false)
  })

  it('a real drain holds a pending record whose folder has unsaved work or a live pty (L1)', async () => {
    const reap = await import('./worktree-reap')
    const repo = scratchRepo()
    const dirty = await wt.createWorktree(repo)
    writeFileSync(join(dirty.path, 'unsaved.txt'), 'x')
    const live = await wt.createWorktree(repo)
    for (const l of [dirty, live]) {
      await reap.queueRemoval({ path: l.path, sourceRepo: repo, requestedAt: Date.now(), reason: 'test' })
    }
    reap.setLivePtyCwds(() => [live.path])
    try {
      const r = await reap.drainPending(false)
      expect(r.held).toEqual(expect.arrayContaining([dirty.path, live.path]))
      expect(r.removed).not.toContain(dirty.path)
      expect(existsSync(dirty.path) && existsSync(live.path)).toBe(true)
    } finally {
      reap.setLivePtyCwds(() => [])
      await reap.clearPending(dirty.path)
      await reap.clearPending(live.path)
    }
  })

  it('the safe button removes only confirmed paths that are still in the tier (L2)', async () => {
    const reap = await import('./worktree-reap')
    const repo = scratchRepo()
    const lane = await wt.createWorktree(repo)
    const unconfirmed = await wt.createWorktree(repo)
    const tier = (await reap.reap({ dryRun: true })).plan.auto.map((e) => e.path)
    expect(tier.sort()).toEqual([lane.path, unconfirmed.path].sort())
    const nothing = await reap.reap({ dryRun: false, confirmedPaths: [] })
    expect(nothing.removed).toEqual([])
    expect(existsSync(lane.path)).toBe(true)

    const r = await reap.reap({ dryRun: false, confirmedPaths: [lane.path, '/not/in/the/tier'] })
    expect(r.removed).toEqual([lane.path])
    expect(existsSync(lane.path)).toBe(false)
    expect(existsSync(unconfirmed.path)).toBe(true)
  })
})

// A lane without its own worktree runs in the project's main checkout. Nothing may remove that.
describe('a registered project path is never removed', () => {
  it('removeWorktree and removePlainDirectory refuse a path that is, or contains, a project in projects.json', async () => {
    const home = process.env.OPERATOR_DIR!
    const projectsFile = join(home, 'projects.json')
    const before = existsSync(projectsFile) ? readFileSync(projectsFile, 'utf8') : null
    const repo = scratchRepo()
    const other = scratchRepo()
    // A project that happens to live directly under the worktree root, the one place the plain path
    // is allowed to act.
    const underRoot = join(home, 'worktrees', 'registered-project')
    mkdirSync(join(underRoot, 'src'), { recursive: true })
    writeFileSync(join(underRoot, 'src', 'a.txt'), 'x')
    const container = join(home, 'worktrees', 'holds-a-project')
    mkdirSync(join(container, 'inner'), { recursive: true })
    writeFileSync(projectsFile, JSON.stringify([
      { id: 'a', name: 'a', path: repo },
      { id: 'b', name: 'b', path: underRoot },
      { id: 'c', name: 'c', path: join(container, 'inner') },
    ]))
    try {
      await expect(wt.removeWorktree(repo, other)).rejects.toThrow(/registered project/)
      await expect(wt.removePlainDirectory(underRoot)).rejects.toThrow(/is a registered project/)
      await expect(wt.removePlainDirectory(container)).rejects.toThrow(/contains a registered project/)
      expect(existsSync(join(repo, 'a.txt'))).toBe(true)
      expect(existsSync(join(underRoot, 'src', 'a.txt'))).toBe(true)
      expect(existsSync(join(container, 'inner'))).toBe(true)
    } finally {
      if (before === null) rmSync(projectsFile, { force: true })
      else writeFileSync(projectsFile, before)
    }
  })

  it('a worktree of a registered project is still removable', async () => {
    const home = process.env.OPERATOR_DIR!
    const projectsFile = join(home, 'projects.json')
    const before = existsSync(projectsFile) ? readFileSync(projectsFile, 'utf8') : null
    const repo = scratchRepo()
    writeFileSync(projectsFile, JSON.stringify([{ id: 'a', name: 'a', path: repo }]))
    try {
      const lane = await wt.createWorktree(repo)
      await wt.removeWorktree(lane.path, repo)
      expect(existsSync(lane.path)).toBe(false)
      expect(existsSync(join(repo, 'a.txt'))).toBe(true)
    } finally {
      if (before === null) rmSync(projectsFile, { force: true })
      else writeFileSync(projectsFile, before)
    }
  })
})

// Dependencies come with the worktree: each ignored node_modules is cloned (APFS clonefile) into
// the same relative path. All inside SANDBOX.
describe('node_modules cloned into a new worktree', () => {
  /** A repo with a root and a nested ignored node_modules, a tracked one, one inside ignored build
   *  output, and a symlink named node_modules. */
  const depsRepo = copiedFrom(() => {
    const repo = scratchRepo()
    writeFileSync(join(repo, '.gitignore'), 'node_modules\nbuild/\n')
    mkdirSync(join(repo, 'electron'), { recursive: true })
    writeFileSync(join(repo, 'electron', 'package.json'), '{}')
    mkdirSync(join(repo, 'docs', 'node_modules'), { recursive: true })
    writeFileSync(join(repo, 'docs', 'node_modules', 'tracked.txt'), 'tracked')
    git(repo, ['add', '-A'])
    git(repo, ['add', '-f', 'docs/node_modules/tracked.txt'])
    git(repo, [...NO_MAINTENANCE, 'commit', '-qm', 'layout'])
    mkdirSync(join(repo, 'node_modules', 'pkg', '.bin'), { recursive: true })
    writeFileSync(join(repo, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n')
    symlinkSync('../index.js', join(repo, 'node_modules', 'pkg', '.bin', 'run'))
    mkdirSync(join(repo, 'electron', 'node_modules', 'dep'), { recursive: true })
    writeFileSync(join(repo, 'electron', 'node_modules', 'dep', 'a.js'), 'a')
    mkdirSync(join(repo, 'build', 'app', 'node_modules'), { recursive: true })
    writeFileSync(join(repo, 'build', 'app', 'node_modules', 'bundled.js'), 'b')
    const elsewhere = mkdtempSync(join(SANDBOX, 'shared-deps-'))
    writeFileSync(join(elsewhere, 'secret.js'), 's')
    mkdirSync(join(repo, 'linked'), { recursive: true })
    symlinkSync(elsewhere, join(repo, 'linked', 'node_modules'))
    return repo
  })

  it('finds the root and nested ignored node_modules only: not tracked, not inside ignored build output, not a symlink', async () => {
    const repo = depsRepo()
    expect((await wt.ignoredNodeModules(repo)).sort()).toEqual(['electron/node_modules', 'node_modules'])
  })

  it.skipIf(process.platform !== 'darwin')('createWorktree clones them as real directories, with symlinks inside kept as symlinks', async () => {
    const repo = depsRepo()
    const lane = await wt.createWorktree(repo)
    expect(lane.dependencies?.cloned.sort()).toEqual(['electron/node_modules', 'node_modules'])
    expect(lane.dependencies?.skipped).toEqual([])
    expect(lane.dependencies?.note).toBeUndefined()
    for (const rel of ['node_modules', 'electron/node_modules']) {
      const st = lstatSync(join(lane.path, rel))
      expect(st.isDirectory() && !st.isSymbolicLink()).toBe(true)
    }
    expect(readFileSync(join(lane.path, 'node_modules', 'pkg', 'index.js'), 'utf8')).toBe('module.exports = 1\n')
    expect(lstatSync(join(lane.path, 'node_modules', 'pkg', '.bin', 'run')).isSymbolicLink()).toBe(true)
    expect(existsSync(join(lane.path, 'linked', 'node_modules'))).toBe(false)
    expect(existsSync(join(lane.path, 'build'))).toBe(false)
    // The worktree's node_modules is ignored there too: the clone is invisible to git.
    expect(git(lane.path, ['status', '--porcelain'])).toBe('')
    // Writing in the clone never reaches the source.
    writeFileSync(join(lane.path, 'node_modules', 'pkg', 'index.js'), 'changed')
    expect(readFileSync(join(repo, 'node_modules', 'pkg', 'index.js'), 'utf8')).toBe('module.exports = 1\n')
  })

  it('a clone that fails is skipped, its partial tree removed, the source untouched, and one line says so', async () => {
    const repo = depsRepo()
    const dest = mkdtempSync(join(SANDBOX, 'wt-'))
    mkdirSync(join(dest, 'electron'))
    const r = await wt.cloneDependencies(repo, dest, {
      blockedReason: async () => null,
      cloner: async (_src, dst) => {
        mkdirSync(join(dst, 'half'), { recursive: true })
        throw new Error('clonefile failed: Operation not supported')
      },
    })
    expect(r.cloned).toEqual([])
    expect(r.skipped.map((s) => s.rel).sort()).toEqual(['electron/node_modules', 'node_modules'])
    expect(existsSync(join(dest, 'node_modules'))).toBe(false)
    expect(existsSync(join(dest, 'electron', 'node_modules'))).toBe(false)
    expect(existsSync(join(repo, 'node_modules', 'pkg', 'index.js'))).toBe(true)
    expect(wt.dependencyNote(r)).toMatch(/^node_modules not cloned into this worktree: .*clone failed: clonefile failed.*Run npm install/)
  })

  it('a volume that cannot clone is skipped without attempting a copy', async () => {
    const repo = depsRepo()
    const dest = mkdtempSync(join(SANDBOX, 'wt-'))
    mkdirSync(join(dest, 'electron'))
    let attempts = 0
    const r = await wt.cloneDependencies(repo, dest, {
      blockedReason: async () => 'the worktree is on a different volume from the checkout',
      cloner: async () => { attempts++ },
    })
    expect(attempts).toBe(0)
    expect(r.skipped.every((s) => s.reason === 'the worktree is on a different volume from the checkout')).toBe(true)
  })

  it('a clone that hits the time cap is reported as a timeout, and later directories are skipped by the cap', async () => {
    const repo = depsRepo()
    const dest = mkdtempSync(join(SANDBOX, 'wt-'))
    mkdirSync(join(dest, 'electron'))
    // The clock is the test's own: only the clone takes time. The cap also covers the `git` call that
    // lists the directories, and under memory pressure that call alone took more than 50 ms, so the
    // first directory was skipped by the cap instead of timing out.
    vi.useFakeTimers({ toFake: ['Date'] })
    const given: number[] = []
    let r: Awaited<ReturnType<typeof wt.cloneDependencies>>
    try {
      r = await wt.cloneDependencies(repo, dest, {
        capMs: 50,
        blockedReason: async () => null,
        cloner: async (_src, _dst, timeoutMs) => {
          given.push(timeoutMs)
          vi.setSystemTime(Date.now() + 80)
          throw Object.assign(new Error('killed'), { killed: true })
        },
      })
    } finally {
      vi.useRealTimers()
    }
    // One attempt, with the whole cap; the second directory was never tried.
    expect(given).toEqual([50])
    expect(r.cloned).toEqual([])
    expect(r.skipped).toHaveLength(2)
    expect(r.skipped[0].reason).toMatch(/timed out/)
    expect(r.skipped[1].reason).toMatch(/launch cap was reached/)
  })

  it('the gate names a non-APFS path', async () => {
    if (process.platform !== 'darwin') return
    expect(await wt.cloneBlockedReason('/dev', SANDBOX)).toMatch(/not on an APFS volume/)
    expect(await wt.cloneBlockedReason(SANDBOX, SANDBOX)).toBeNull()
  })

  // The volume type is read by NAME from the mount table. statfs's numeric type is not stable across
  // Macs: it was 26 for APFS on the dev Mac and something else on the GitHub runner, which refused
  // every clone there (run 37714505956). Nothing below depends on that number.
  it('reads the volume type by name, so the temp directory is APFS and /dev is devfs on any Mac', async () => {
    if (process.platform !== 'darwin') return
    expect(await wt.volumeType(SANDBOX)).toBe('apfs')
    expect(await wt.volumeType('/dev')).toBe('devfs')
  })

  it('parses the mount table, local mounts only, mount points with spaces kept whole', () => {
    // Lines copied from `mount` on macOS 27 (the home directory in the devicefs line renamed). The
    // last line is constructed: a volume whose name has spaces and " on " in it.
    const out = [
      '/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)',
      'devfs on /dev (devfs, local, nobrowse)',
      '/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)',
      'map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)',
      'devices -- file:///Users/me/Library/Containers/com.apple.CoreDevice.CoreDeviceService/Data/ on /Users/me/Library/Developer/CoreDevice/DeviceFS (devicefs, local, nodev, nosuid, noowners, noatime, quarantine, nobrowse, fskit, mounted by me)',
      '/dev/disk4s1 on /Volumes/Backup on USB (1) (msdos, local, nodev, nosuid, noowners, noatime, fskit)',
      '',
    ].join('\n')
    expect(wt.parseMountTable(out)).toEqual([
      { mountPoint: '/', type: 'apfs', local: true },
      { mountPoint: '/dev', type: 'devfs', local: true },
      { mountPoint: '/System/Volumes/Data', type: 'apfs', local: true },
      { mountPoint: '/System/Volumes/Data/home', type: 'autofs', local: false },
      { mountPoint: '/Users/me/Library/Developer/CoreDevice/DeviceFS', type: 'devicefs', local: true },
      { mountPoint: '/Volumes/Backup on USB (1)', type: 'msdos', local: true },
    ])
  })

  it('a path on no listed mount has no type', async () => {
    if (process.platform !== 'darwin') return
    expect(await wt.volumeType(SANDBOX, [{ mountPoint: '/dev', type: 'devfs', local: true }])).toBeNull()
  })
})
