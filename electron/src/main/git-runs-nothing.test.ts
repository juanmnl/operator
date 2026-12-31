// Git runs programs that a repository's own settings name. These tests put one in: a program that makes the
// file `ran`. Operator must not run it when it only reads. Each case first shows that plain git does.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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

  it('does not call a folder unchanged when its settings file is damaged', async () => {
    writeFileSync(join(repo, '.git', 'config'), '[core\n')
    await expect(wt.folderStatus(repo)).rejects.toThrow('could not read the status')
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

it('a merge that is refused runs no file monitor and no hook', async () => {
  const lane = await wt.createWorktree(repo)
  writeFileSync(join(lane.path, 's.txt'), 'two\n')
  await wt.commitAll(lane.path, 'two')
  monitor(repo)
  const hooks = join(repo, '.git', 'hooks')
  mkdirSync(hooks, { recursive: true })
  writeFileSync(join(hooks, 'post-index-change'), `#!/bin/sh\ntouch ${ran}\n`)
  chmodSync(join(hooks, 'post-index-change'), 0o755)
  const merge = () => wt.mergeBranch(lane.path, repo, lane.branch, 'main', { ptys: [] }, { commitMessage: 'm' })
  writeFileSync(join(repo, 's.txt'), 'mine\n')
  plainGit(repo, 'status')
  expect(didRun()).toBe(true)
  expect(await merge()).toMatchObject({ ok: false, message: expect.stringContaining('uncommitted changes (s.txt)') })
  git(repo, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', 'checkout', 's.txt')
  writeFileSync(join(repo, 'other.txt'), 'n') // untracked: what the merge writes is asked as well
  writeFileSync(join(lane.path, 'other.txt'), 'n')
  didRun()
  expect(await merge()).toMatchObject({ ok: false, message: expect.stringContaining('overwrite untracked file') })
  expect(didRun()).toBe(false)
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

  // Review #6606 G3: a helper that is installed, here one that makes the file `ran`.
  it.each<[string, string, Array<[string, string]>]>([
    ['an address', 'remote.origin.url', [['remote.origin.url', 'zzh::x']]],
    ['the scheme of an address', "transport 'zzh' not allowed", [['remote.origin.url', 'zzh://x/y']]],
    ['the name of the partial clone\'s remote', 'extensions.partialclone', [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'zzh::x']]],
    ['the name of a remote', 'remote.zzh::x.promisor', [['remote.zzh::x.promisor', 'true']]],
  ])('starts no download helper that %s names', async (_, says, settings) => {
    const at = clone()
    for (const k of ['promisor', 'partialclonefilter']) git(at, 'config', '--unset', `remote.origin.${k}`)
    for (const [k, v] of [...settings, ...(says.includes('origin') || says.includes('transport') ? [['remote.origin.promisor', 'true']] : [])]) git(at, 'config', k, v)
    const bin = mkdtempSync(join(SANDBOX, 'bin-'))
    writeFileSync(join(bin, 'git-remote-zzh'), `#!/bin/sh\ntouch ${ran}\nexit 1\n`)
    chmodSync(join(bin, 'git-remote-zzh'), 0o755)
    const { PATH } = process.env
    process.env.PATH = `${bin}:${PATH}`
    try {
      plainGit(at, 'diff', 'origin/start')
      expect(didRun()).toBe(true)
      expect((await wt.worktreeDiff(at, 'origin/start')).error).toContain(says)
      expect(didRun()).toBe(false)
    } finally {
      process.env.PATH = PATH
    }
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

describe('a repository inside a lane\'s worktree', () => {
  const NAMED = 'its git settings have "filter.x.clean"'
  const filter = (config: string) => appendFileSync(config, `[filter "x"]\n\tclean = "touch ${ran}; cat"\n`)
  const change = (at: string) => {
    writeFileSync(join(at, '.gitattributes'), '* filter=x\n')
    writeFileSync(join(at, 's.txt'), 'two\n')
  }
  const submodule = async (): Promise<{ lane: string; config: string }> => {
    git(repo, 'submodule', 'add', '-q', newRepo(), 'lib')
    git(repo, 'commit', '-qm', 'sub')
    const lane = (await wt.createWorktree(repo)).path
    git(lane, 'submodule', 'update', '-q', '--init')
    return { lane, config: join(git(lane, 'rev-parse', '--absolute-git-dir'), 'modules', 'lib', 'config') }
  }
  /** Everything that looks at the files of the lane answers "not known" and changes nothing. */
  const refused = async (lane: string, what = NAMED) => {
    const head = git(lane, 'rev-parse', 'HEAD')
    expect(await wt.worktreeStatus(lane)).toEqual({ valid: false, changes: 0, why: expect.stringContaining(what) })
    expect((await wt.worktreeDiff(lane, 'main')).error).toContain(what)
    expect((await reap.reapPlan({ withSizes: false })).entries).toMatchObject([{ path: lane, auto: false, unsavedKnown: false }])
    expect(await reap.workFingerprint(lane, undefined)).toBeNull()
    await expect(reap.rescueWorktree(lane)).rejects.toThrow('git could not report')
    await expect(wt.commitAll(lane, 'wip')).rejects.toThrow(what)
    await expect(reap.removeWorktreeDurably(lane, repo)).rejects.toThrow('Refusing to remove worktree')
    expect([git(lane, 'rev-parse', 'HEAD'), git(lane, 'diff', '--cached', '--name-only'), existsSync(lane)]).toEqual([head, '', true])
    expect(didRun()).toBe(false)
  }

  it('is not read when a submodule has a filter', async () => {
    const { lane, config } = await submodule()
    writeFileSync(join(lane, 's.txt'), 'mine\n')
    expect(await wt.worktreeStatus(lane)).toMatchObject({ valid: true, changes: 1 })
    filter(config)
    change(join(lane, 'lib'))
    git(lane, 'status')
    expect(didRun()).toBe(true)
    await refused(lane)
    // A person can still remove it, after the question that says it is not known.
    expect((await reap.removeSelected([lane], [lane])).removed).toEqual([lane])
    expect(didRun()).toBe(false)
  })

  it('is not read when a submodule downloads by a command', async () => {
    const { lane, config } = await submodule()
    const objects = join(config, '..', 'objects')
    const tree = git(join(lane, 'lib'), 'rev-parse', 'HEAD^{tree}')
    rmSync(join(objects, tree.slice(0, 2), tree.slice(2)))
    for (const [k, v] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true'], ['remote.origin.url', `ext::touch ${ran}`], ['protocol.ext.allow', 'always']]) git(SANDBOX, 'config', '--file', config, k, v)
    plainGit(lane, 'status')
    expect(didRun()).toBe(true)
    await refused(lane, 'the submodule lib was not read: its git settings have')
  })

  it('is not read when it is tracked as a link, and is not added when it is new', async () => {
    const lane = (await wt.createWorktree(repo)).path
    const inner = join(lane, 'inner')
    git(SANDBOX, 'clone', '-q', newRepo(), inner)
    filter(join(inner, '.git', 'config'))
    change(inner)
    // New: the status only names it.
    expect(await wt.worktreeStatus(lane)).toMatchObject({ valid: true, changes: 1 })
    await expect(wt.commitAll(lane, 'wip')).rejects.toThrow(NAMED)
    expect(git(lane, 'diff', '--cached', '--name-only')).toBe('')
    expect(didRun()).toBe(false)
    git(lane, 'add', 'inner')
    git(lane, 'commit', '-qm', 'link')
    git(lane, 'status')
    expect(didRun()).toBe(true)
    await refused(lane)
  })

  // Review #6606 G1. The Diff tab always sends a message, and the lane to stop.
  describe('and a merge from the Diff tab', () => {
    let lane = '', config = '', branch = '', stopped = 0, whenStopped = () => {}
    const merge = () => wt.mergeBranch(lane, repo, branch, 'main', { ptys: [] }, { commitMessage: 'from the panel', stopLane: async () => { stopped++; whenStopped() } })
    beforeEach(async () => {
      ({ lane, config } = await submodule())
      branch = git(lane, 'branch', '--show-current')
      stopped = 0
      whenStopped = () => {}
      writeFileSync(join(lane, 's.txt'), 'mine\n')
      await wt.commitAll(lane, 'mine')
      writeFileSync(join(repo, 'untracked.txt'), 'n') // the project's folder usually has some
    })
    const mergedAndKept = async () => {
      expect(await merge()).toEqual({ ok: true, message: `Merged ${branch} into main. The worktree was kept, because the submodule lib was not read: ${NAMED}, and Operator runs git only where every setting is known to be harmless: ${lane}` })
      expect([git(repo, 'show', 'HEAD:s.txt'), existsSync(lane), stopped, didRun()]).toEqual(['mine', true, 1, false])
    }

    it('merges what is committed, and keeps the worktree', async () => {
      filter(config)
      change(join(lane, 'lib'))
      await mergedAndKept()
    })

    it('does the same when the setting appears while the lane is stopped', async () => {
      whenStopped = () => filter(config)
      await mergedAndKept()
    })

    it.each<[string, string, () => void]>([
      ['a changed file', NAMED, () => writeFileSync(join(lane, 's.txt'), 'more\n')],
      ['a new file', NAMED, () => writeFileSync(join(lane, 'new.txt'), 'n')],
      ['another commit of the submodule', NAMED, () => { git(join(lane, 'lib'), 'commit', '-q', '--allow-empty', '-m', 'two') }],
      ['a new repository that must not be read', 'the repository inner was not read', () => {
        git(SANDBOX, 'clone', '-q', newRepo(), join(lane, 'inner'))
        filter(join(lane, 'inner', '.git', 'config'))
        git(SANDBOX, 'config', '--file', config, '--remove-section', 'filter.x')
      }],
    ])('is refused before the lane is stopped with %s to commit', async (_, what, set) => {
      filter(config)
      set()
      const head = git(repo, 'rev-parse', 'HEAD')
      const { ok, message } = await merge()
      expect(ok).toBe(false)
      expect(message).toContain('Nothing was merged, because the worktree has 1 uncommitted change that Operator cannot commit: ')
      expect(message).toContain(what)
      expect([git(repo, 'rev-parse', 'HEAD'), existsSync(lane), stopped, didRun()]).toEqual([head, true, 0, false])
    })

    it('commits, merges and removes the worktree when the settings are harmless', async () => {
      writeFileSync(join(lane, 's.txt'), 'more\n')
      expect(await merge()).toEqual({ ok: true })
      expect([git(repo, 'show', 'HEAD:s.txt'), existsSync(lane), stopped]).toEqual(['more', false, 1])
    })
  })
})
