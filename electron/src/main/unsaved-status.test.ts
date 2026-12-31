import { describe, it, expect, afterAll, afterEach, beforeEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// What decides that a worktree has nothing unsaved, on real git set to hide changes from `git status`,
// and on a git that fails. All in a temp OPERATOR_DIR, never ~/.operator.
const SANDBOX = realpathSync(mkdtempSync(join(tmpdir(), 'operator-unsaved-')))
process.env.OPERATOR_DIR = join(SANDBOX, 'home')
process.env.OPERATOR_TERMINAL_ID = 't4'
process.env.OPERATOR_PROJECT_ID = 'p1'
process.env.OPERATOR_ROLE_ID = 'code'
process.env.OPERATOR_APP_PID = String(process.pid)

const wt = await import('./worktree')
const reap = await import('./worktree-reap')
const { handle } = await import('./mcp-serve')
const { ArtifactStore } = await import('./chat-store')
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
let repo: string
let lane: string
let branch: string
beforeEach(async () => {
  repo = mkdtempSync(join(SANDBOX, 'repo-'))
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'user.name', 't')
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  writeFileSync(join(repo, '.gitignore'), 'build/\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-qm', 'seed')
  ;({ path: lane, branch } = await wt.createWorktree(repo))
})
const saved = { ...process.env }
afterEach(() => { for (const k of Object.keys(process.env)) if (k.startsWith('GIT_') && !(k in saved)) delete process.env[k] })

const hideNewFiles = () => git(repo, 'config', 'status.showUntrackedFiles', 'no')
const newFile = (name = 'only-new.txt') => writeFileSync(join(lane, name), 'unsaved work\n')
const facts = async () => (await reap.gatherFacts({ only: [lane] }))[0]
const entry = async () => reap.reapPlanFrom([await facts()]).entries[0]
const reapLane = () => reap.reap({ dryRun: false, confirmedPaths: [lane] })
/** Git can still name the commit and the branch, and cannot give a status. */
const breakStatus = () => writeFileSync(join(git(lane, 'rev-parse', '--absolute-git-dir'), 'index'), 'not an index')
async function worktreeDone() {
  process.env.OPERATOR_LANE_CWD = lane
  const res = await handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'worktree_done', arguments: {} } }) as { result: { content: Array<{ text: string }>; isError?: boolean } }
  return res.result
}

// Review #6517 U3. The git in front of the real one keeps what git says on stderr: it names every
// folder it could not open.
it('the project page reads only the project\'s folder when the repository is the home folder', async () => {
  const home = mkdtempSync(join(SANDBOX, 'home-'))
  git(home, 'init', '-q', '-b', 'main')
  const project = join(home, 'code', 'app')
  const documents = join(home, 'Documents')
  for (const dir of [project, documents]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(home, 'loose.txt'), 'x\n')
  writeFileSync(join(project, 'new.txt'), 'x\n')
  const bin = mkdtempSync(join(SANDBOX, 'bin-'))
  const said = join(bin, 'said')
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nexec '${realGit}' "$@" 2>>'${said}'\n`, { mode: 0o755 })
  const path = process.env.PATH
  chmodSync(documents, 0)
  process.env.PATH = `${bin}:${path}`
  try {
    await wt.worktreeStatus(project)
    expect(readFileSync(said, 'utf8')).toContain('Documents')
    writeFileSync(said, '')
    expect(await wt.folderStatus(project)).toMatchObject({ changes: 1 })
    git(home, 'config', 'status.showUntrackedFiles', 'no')
    expect(await wt.folderStatus(project)).toMatchObject({ changes: 0 })
    expect(readFileSync(said, 'utf8')).not.toContain('Documents')
  } finally {
    process.env.PATH = path
    chmodSync(documents, 0o755)
  }
})

// Review #6517 U4. The overview has no limit on `git status`, and the removal has one.
it('a clean worktree whose status takes too long is refused as unread, and goes once confirmed', async () => {
  const { timeoutMs } = wt.diffLimits
  wt.diffLimits.timeoutMs = 1
  try {
    expect(await entry()).toMatchObject({ needsUnsavedConfirm: false })
    expect(await reap.removeSelected([lane], [])).toEqual({
      removed: [], failed: [{ path: lane, error: expect.stringContaining('git could not say whether it has unsaved work'), unread: true }],
    })
    expect(existsSync(lane)).toBe(true)
    expect((await reap.removeSelected([lane], [lane])).removed).toEqual([lane])
  } finally {
    wt.diffLimits.timeoutMs = timeoutMs
  }
})

describe('new files that git is set to hide', () => {
  beforeEach(() => { hideNewFiles(); newFile(); expect(git(lane, 'status', '--porcelain')).toBe('') })

  it('are counted, whether the setting is in the configuration or in the environment', async () => {
    expect(await wt.worktreeStatus(lane)).toEqual({ valid: true, branch, changes: 1 })
    git(repo, 'config', '--unset', 'status.showUntrackedFiles')
    Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'status.showUntrackedFiles', GIT_CONFIG_VALUE_0: 'no' })
    expect(git(lane, 'status', '--porcelain')).toBe('')
    expect((await wt.worktreeStatus(lane)).changes).toBe(1)
  })

  it('refuse worktree_done, by name, until they are committed', async () => {
    const no = await worktreeDone()
    expect(no.isError).toBe(true)
    expect(no.content[0].text).toMatch(/Uncommitted files \(1\):\n {2}\?\? only-new\.txt/)
    await wt.commitAll(lane, 'work')
    expect((await worktreeDone()).isError).not.toBe(true)
  })

  it('keep a released worktree when they were written after the release', async () => {
    rmSync(join(lane, 'only-new.txt'))
    const store = new ArtifactStore()
    expect((await worktreeDone()).isError).not.toBe(true)
    newFile()
    expect(await reap.releaseWorktreeOnExit('t4', lane, store)).toBe('kept')
    expect(existsSync(join(lane, 'only-new.txt'))).toBe(true)
  })

  it('keep the folder out of the automatic clean-up, and are counted in the overview', async () => {
    const e = await entry()
    expect(e).toMatchObject({ cls: 'merged-dirty', auto: false, uncommitted: 1, needsUnsavedConfirm: true })
    expect(reap.wouldAutoRemove(await facts(), Date.now() + 30 * 86_400_000)).toBeNull()
    expect((await reapLane()).removed).toEqual([])
    await reap.queueRemoval({ path: lane, sourceRepo: repo, branch, requestedAt: 1, reason: 'lane close' })
    expect((await reap.drainPending(false, reap.userStartedRemoval)).held).toEqual([lane])
    await reap.clearPending(lane)
    expect((await reap.removeSelected([lane], [])).removed).toEqual([])
    expect(existsSync(join(lane, 'only-new.txt'))).toBe(true)
  })

  it('stop a clean-up whose plan was made before they were written', async () => {
    rmSync(join(lane, 'only-new.txt'))
    expect((await entry()).auto).toBe(true)
    // `reap` makes its plan and then asks again: the file is written between the two.
    const hook = join(SANDBOX, 'late-bin')
    mkdirSync(hook, { recursive: true })
    const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    writeFileSync(join(hook, 'git'), `#!/bin/sh\ncase "$*" in *" status "*) if [ "$PWD" = "${lane}" ]; then if [ -e "${hook}/asked" ]; then echo late > "${lane}/late.txt"; fi; : > "${hook}/asked"; fi;; esac\nexec "${real}" "$@"\n`)
    chmodSync(join(hook, 'git'), 0o755)
    const path = process.env.PATH
    process.env.PATH = `${hook}:${path}`
    try {
      const r = await reapLane()
      expect(r.removed).toEqual([])
      expect(r.failed[0].error).toMatch(/uncommitted changes since the plan/)
    } finally { process.env.PATH = path }
    expect(existsSync(join(lane, 'late.txt'))).toBe(true)
  })

  it('keep the worktree after a merge that did not take them', async () => {
    const r = await wt.mergeBranch(lane, repo, branch, 'main', { ptys: [] })
    expect(r.message).toMatch(/it has 1 uncommitted file:/)
    expect(existsSync(join(lane, 'only-new.txt'))).toBe(true)
  })
})

describe('other ways a change is hidden from git status', () => {
  it('a file monitor that reports nothing', async () => {
    const monitor = join(SANDBOX, 'monitor')
    writeFileSync(monitor, '#!/bin/sh\nprintf "token\\0"\n')
    chmodSync(monitor, 0o755)
    git(repo, 'config', 'core.fsmonitor', monitor)
    git(lane, 'status')
    writeFileSync(join(lane, 'a.txt'), 'two\n')
    expect(git(lane, 'status', '--porcelain')).toBe('')
    expect((await wt.worktreeStatus(lane)).changes).toBe(1)
    expect((await entry()).uncommitted).toBe(1)
    await wt.commitAll(lane, 'work')
    expect(git(lane, 'show', 'HEAD:a.txt')).toBe('two')
  })

  it('variables that name another repository', async () => {
    newFile()
    const other = mkdtempSync(join(SANDBOX, 'other-'))
    git(other, 'init', '-q', '-b', 'main')
    process.env.GIT_DIR = join(other, '.git')
    process.env.GIT_WORK_TREE = other
    expect(await wt.worktreeStatus(lane)).toEqual({ valid: true, branch, changes: 1 })
    expect((await entry()).uncommitted).toBe(1)
  })

  it('a rescue does not cover a later edit that an outside diff program does not show', async () => {
    git(repo, 'config', 'diff.external', 'true')
    writeFileSync(join(lane, 'a.txt'), 'two\n')
    expect((await reap.rescueWorktree(lane)).preserved).toBe(true)
    expect((await entry()).needsUnsavedConfirm).toBe(false)
    writeFileSync(join(lane, 'a.txt'), 'six\n')
    expect((await entry()).needsUnsavedConfirm).toBe(true)
  })
})

describe('ignored files', () => {
  it('are not counted, and do not stop a release or the clean-up', async () => {
    mkdirSync(join(lane, 'build'))
    writeFileSync(join(lane, 'build', 'out.js'), 'x')
    expect((await wt.worktreeStatus(lane)).changes).toBe(0)
    expect((await entry()).auto).toBe(true)
    expect((await worktreeDone()).isError).not.toBe(true)
  })
})

describe('a git status that fails', () => {
  beforeEach(() => { newFile(); breakStatus() })

  it('is never read as clean', async () => {
    expect(await wt.worktreeStatus(lane)).toEqual({ valid: false, changes: 0 })
    expect(await entry()).toMatchObject({ auto: false, uncommitted: undefined, needsUnsavedConfirm: true, reason: expect.stringMatching(/git could not say/) })
    expect((await reapLane()).removed).toEqual([])
    expect((await worktreeDone()).content[0].text).toMatch(/could not say whether/)
    await expect(reap.rescueWorktree(lane)).rejects.toThrow(/could not report/)
    await expect(wt.commitAll(lane, 'work')).rejects.toThrow()
    await expect(wt.removeWorktree(lane, repo)).rejects.toThrow(/could not say whether it has unsaved work/)
    expect(readFileSync(join(lane, 'only-new.txt'), 'utf8')).toBe('unsaved work\n')
  })

  it('makes commitAll fail when only the status after the add fails', async () => {
    git(repo, 'config', 'status.showUntrackedFiles', 'sometimes')
    rmSync(join(git(lane, 'rev-parse', '--absolute-git-dir'), 'index'))
    await expect(wt.commitAll(lane, 'work')).rejects.toThrow()
  })

  it('does not stop a removal that the user confirmed in Settings', async () => {
    expect((await reap.removeSelected([lane], [])).removed).toEqual([])
    expect(existsSync(lane)).toBe(true)
    expect((await reap.removeSelected([lane], [lane])).removed).toEqual([lane])
    expect(existsSync(lane)).toBe(false)
  })
})
