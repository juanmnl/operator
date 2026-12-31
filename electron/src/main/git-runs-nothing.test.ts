// Git runs programs that a repository's own settings name. These tests put one in: a program that makes the
// file `ran`. Operator must not run it when it only reads. Each case first shows that plain git does.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SANDBOX = realpathSync(mkdtempSync(join(tmpdir(), 'operator-runs-nothing-')))
process.env.OPERATOR_DIR = join(SANDBOX, 'home')
process.env.GIT_CONFIG_GLOBAL = join(SANDBOX, 'gitconfig')
writeFileSync(join(SANDBOX, 'gitconfig'), [
  '[user]\n\tname = t\n\temail = t@t\n[init]\n\tdefaultBranch = main\n[protocol "file"]\n\tallow = always',
  '[uploadpack]\n\tallowFilter = true\n\tallowAnySHA1InWant = true\n',
].join('\n'))
const wt = await import('./worktree')
const reap = await import('./worktree-reap')
const { laneHead } = await import('./mcp-serve')
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const plainGit = (cwd: string, ...args: string[]) => { try { git(cwd, ...args) } catch { /* it fails after it ran the program */ } }
const ran = join(SANDBOX, 'ran')
const didRun = (): boolean => { const was = existsSync(ran); rmSync(ran, { force: true }); return was }

const newRepo = (): string => {
  const at = mkdtempSync(join(SANDBOX, 'repo-'))
  git(at, 'init', '-q')
  writeFileSync(join(at, 's.txt'), 'one\n')
  git(at, 'add', '-A')
  git(at, 'commit', '-qm', 'one')
  return at
}
const monitor = (repo: string) => appendFileSync(join(repo, '.git', 'config'), `[core]\n\tfsmonitor = "touch ${ran}; false"\n`)
/** Without the object `id`, and with a remote that is a command to download it. */
const missing = (repo: string, id: string) => {
  rmSync(join(repo, '.git', 'objects', id.slice(0, 2), id.slice(2)))
  for (const [k, v] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true'], ['remote.origin.url', `ext::touch ${ran}`], ['protocol.ext.allow', 'always']]) git(repo, 'config', k, v)
}

let repo = ''
beforeEach(() => {
  rmSync(ran, { force: true })
  rmSync(join(SANDBOX, 'home'), { recursive: true, force: true })
  repo = newRepo()
})

describe('the project page', () => {
  it('runs no file monitor', async () => {
    monitor(repo)
    writeFileSync(join(repo, 'new.txt'), 'n')
    plainGit(repo, 'status')
    expect(didRun()).toBe(true)
    expect(await wt.folderStatus(repo)).toEqual({ branch: 'main', changes: 1 })
    expect(await wt.inspectRepo(repo)).toEqual({ isRepo: true, root: repo, branch: 'main' })
    expect(didRun()).toBe(false)
  })

  it('downloads nothing by a command, and does not call the folder unchanged', async () => {
    missing(repo, git(repo, 'rev-parse', 'HEAD^{tree}'))
    plainGit(repo, 'status')
    expect(didRun()).toBe(true)
    await expect(wt.folderStatus(repo)).rejects.toThrow('could not read the status')
    expect(didRun()).toBe(false)
  })

  it('still answers for a folder that is no repository', async () => {
    expect(await wt.folderStatus(mkdtempSync(join(SANDBOX, 'plain-')))).toEqual({ changes: 0 })
  })
})

describe('a lane and its project', () => {
  it('run no file monitor in the Diff tab, the status, the overview, the Work tab and a report', async () => {
    const lane = await wt.createWorktree(repo)
    monitor(repo)
    writeFileSync(join(lane.path, 's.txt'), 'two\n')
    plainGit(lane.path, 'status')
    expect(didRun()).toBe(true)
    expect((await wt.worktreeDiff(lane.path, 'main')).files).toMatchObject([{ path: 's.txt', status: 'M ' }])
    expect((await wt.worktreeDiff(repo)).files).toEqual([])
    expect(await wt.worktreeStatus(lane.path, true)).toMatchObject({ valid: true, changes: 1 })
    expect((await reap.reapPlan({ withSizes: false })).entries).toHaveLength(1)
    const head = git(repo, 'rev-parse', 'HEAD')
    expect((await wt.mergedHeads(repo, [head])).merged).toEqual({ [head]: true })
    expect(laneHead(lane.path)).toEqual({ branch: lane.branch, head })
    expect(didRun()).toBe(false)
  })

  it('download nothing by a command in the Diff tab and the Work tab, and the Diff tab says why', async () => {
    const lane = await wt.createWorktree(repo)
    writeFileSync(join(lane.path, 's.txt'), 'two\n')
    missing(repo, git(repo, 'rev-parse', 'HEAD:s.txt'))
    plainGit(lane.path, 'diff')
    expect(didRun()).toBe(true)
    const { error, files } = await wt.worktreeDiff(lane.path, 'main')
    expect(files).toEqual([])
    expect(error).toMatch(/This is a partial clone, .* its git settings have "(remote\.origin\.url|protocol\.ext\.allow)"/)
    plainGit(repo, 'rev-list', '--ignore-missing', '--no-walk', 'b'.repeat(40))
    expect(didRun()).toBe(true)
    expect((await wt.mergedHeads(repo, ['b'.repeat(40)])).merged).toEqual({})
    await reap.reapPlan({ withSizes: false })
    expect(didRun()).toBe(false)
  })
})

describe('the Diff tab of a real partial clone', () => {
  // The base's `s.txt` was never downloaded: HEAD has another one.
  const clone = (): string => {
    git(repo, 'branch', 'start')
    writeFileSync(join(repo, 's.txt'), 'two\n')
    git(repo, 'commit', '-qam', 'two')
    const at = mkdtempSync(join(SANDBOX, 'partial-'))
    git(SANDBOX, 'clone', '-q', '--filter=blob:none', `file://${repo}`, at)
    return at
  }
  const left = (at: string) => git(at, 'rev-list', '--objects', '--all', '--missing=print').split('\n').filter((l) => l.startsWith('?')).length

  it.each<[string, (at: string) => void]>([
    ['as git makes it', () => {}],
    ['with Git LFS, a file monitor and a sparse checkout', (at) => {
      for (const [k, v] of [['filter.lfs.clean', 'cat'], ['core.fsmonitor', 'true'], ['alias.st', 'status']]) git(at, 'config', k, v)
      git(at, 'sparse-checkout', 'set', '--no-cone', '/*')
    }],
  ])('downloads the file at the base, %s', async (_, set) => {
    const at = clone()
    set(at)
    expect(left(at)).toBe(1)
    const { files, diff, error } = await wt.worktreeDiff(at, 'origin/start')
    expect(error).toBeUndefined()
    expect(files).toMatchObject([{ path: 's.txt', added: 1, removed: 1 }])
    expect(diff).toContain('-one\n+two')
    expect(left(at)).toBe(0)
  })

  it.each<[string, (at: string) => void]>([
    ['core.sshcommand', (at) => git(at, 'config', 'core.sshCommand', './run.sh')],
    ['core.gitproxy', (at) => { writeFileSync(join(at, '.git', 'more'), '[core]\n\tgitProxy = ./run.sh\n'); git(at, 'config', 'include.path', 'more') }],
    ['remote.origin.url', (at) => git(at, 'config', 'remote.origin.url', 'x::y')],
  ])('downloads nothing when its own settings have %s, and says so', async (name, set) => {
    const at = clone()
    set(at)
    expect((await wt.worktreeDiff(at, 'origin/start')).error).toContain(`its git settings have "${name}"`)
    // What is there can still be read.
    writeFileSync(join(at, 's.txt'), 'three\n')
    expect((await wt.worktreeDiff(at)).files).toMatchObject([{ path: 's.txt' }])
  })
})
