import { describe, it, expect, afterAll, afterEach, beforeAll, beforeEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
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

  // Review #6562 X2: the confirmation said "no commits of its own" about a commit that went with both.
  describe('and a remote that goes with the folder', () => {
    const pushed = (clone: string) => { commitIn(clone); git(clone, 'push', '-q', 'origin', 'HEAD:refs/heads/mine'); git(clone, 'fetch', '-q') }
    const inside = (...at: string[]) => join(lane, 'out', ...at)
    beforeEach(async () => { await newLane(); mkdirSync(inside()) })
    const kept = async (why = 'on no remote outside the folder') => {
      expect((await entry()).blocked).toContain(why)
      expect((await wt.worktreeStatus(lane, true)).inside?.blocked).toContain(why)
      expect((await reap.removeSelected([lane], [lane])).removed).toEqual([])
    }

    it.each([['by its path', (p: string) => p], ['by a relative path', () => '../remote.git'], ['as a file address', (p: string) => `file://${p}`]])('is refused also when confirmed, %s', async (_, address) => {
      git(inside(), 'init', '-q', '--bare', 'remote.git')
      const work = inside('work')
      git(inside(), 'clone', '-q', inside('remote.git'), work)
      git(work, 'remote', 'set-url', 'origin', address(inside('remote.git')))
      pushed(work)
      await kept('with 1 commit that is on no remote outside the folder')
    })

    it('is refused when commits are pushed to a second address inside', async () => {
      const clone = cloneInside()
      git(inside(), 'init', '-q', '--bare', 'remote.git')
      git(clone, 'config', 'remote.origin.pushurl', inside('remote.git'))
      commitIn(clone)
      git(clone, 'push', '-q', 'origin', 'HEAD:refs/heads/mine')
      await kept()
    })

    it('is refused for a submodule of the checkout that has such a remote', async () => {
      git(inside(), 'clone', '-q', '--bare', lib!, 'remote.git')
      const clone = cloneInside()
      git(clone, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inside('remote.git'), 'sub')
      git(clone, 'commit', '-qm', 'sub')
      git(clone, 'push', '-q', 'origin', 'HEAD:refs/heads/with-inner')
      git(clone, 'fetch', '-q')
      await kept()
    })

    // The steps of SwiftPM's own source: `clone --mirror`, then `clone --shared --no-checkout` and a checkout.
    describe('that is a mirror, as SwiftPM makes them', () => {
      const mirror = () => inside('repositories', 'lib-1')
      const checkout = () => inside('checkouts', 'lib')
      beforeEach(() => {
        mkdirSync(inside('repositories')); mkdirSync(inside('checkouts'))
        git(inside(), 'clone', '-q', '--mirror', lib!, mirror())
        git(inside(), 'clone', '-q', '--shared', '--no-checkout', mirror(), checkout())
        git(checkout(), 'checkout', '-q', 'v1')
        for (const [k, v] of [['core.fsmonitor', 'false'], ['core.longpaths', 'true']]) git(checkout(), 'config', k, v)
      })

      it('goes with the confirmation, which names it, also after an update', async () => {
        const named = { needsUnsavedConfirm: true, checkouts: ['out/checkouts/lib'] }
        expect(await entry()).toMatchObject(named)
        git(checkout(), 'fetch', '-q')
        git(checkout(), 'checkout', '-q', 'origin/main')
        expect(await entry()).toMatchObject(named)
        expect((await reap.removeSelected([lane], [])).removed).toEqual([])
        expect((await reap.removeSelected([lane], [lane])).removed).toEqual([lane])
      })

      it.each<[string, string | undefined, () => void]>([
        ['a commit', 'that is on no remote', () => commitIn(checkout())],
        ['a commit that is in the mirror and no longer in the checkout', undefined, () => {
          commitIn(checkout())
          git(checkout(), 'push', '-q', 'origin', 'HEAD:refs/heads/mine')
          git(checkout(), 'fetch', '-q')
          git(checkout(), 'gc', '-q', '--prune=now')
          rmSync(join(checkout(), '.git', 'objects', 'pack'), { recursive: true, force: true })
        }],
        ['a commit in the mirror, and a log without it', undefined, () => { pushed(checkout()); rmSync(join(checkout(), '.git', 'logs'), { recursive: true }) }],
        ['a stash', 'that are on no remote', () => { writeFileSync(join(checkout(), 's.txt'), 'mine\n'); git(checkout(), 'stash', '-q') }],
        ['a change', 'with 1 uncommitted change', () => writeFileSync(join(checkout(), 's.txt'), 'mine\n')],
        ['a mirror without a remote', undefined, () => git(mirror(), 'remote', 'remove', 'origin')],
        ['a mirror of a repository in the same folder', undefined, () => { git(inside(), 'clone', '-q', '--bare', lib!, 'more'); git(mirror(), 'config', 'remote.origin.url', inside('more')) }],
        ['objects from another place than the mirror', undefined, () => { git(inside(), 'clone', '-q', '--bare', lib!, 'more'); writeFileSync(join(checkout(), '.git', 'objects', 'info', 'alternates'), `${inside('more', 'objects')}\n`) }],
        ['a remote that is no mirror', undefined, () => git(mirror(), 'config', '--unset', 'remote.origin.mirror')],
      ])('is refused with %s', async (_, why, change) => {
        change()
        await kept(why)
      })
    })

    it('goes with the confirmation when the remote inside has every commit from one outside', async () => {
      git(inside(), 'clone', '-q', repo, 'first')
      git(inside(), 'clone', '-q', inside('first'), 'second')
      expect(await entry()).toMatchObject({ needsUnsavedConfirm: true, checkouts: ['out/first', 'out/second'] })
      git(inside('first'), 'switch', '-qc', 'theirs')
      commitIn(inside('first'))
      git(inside('first'), 'push', '-q', 'origin', 'theirs')
      git(inside('second'), 'fetch', '-q')
      expect((await entry()).blocked).toBeUndefined()
      // Now the first one has a commit that is on no remote.
      pushed(inside('second'))
      await kept('with 1 commit that is on no remote')
      git(repo, 'branch', '-D', 'theirs')
    })

    it('goes with the confirmation when it is a clone of the lane itself: its commits are in the project', async () => {
      git(lane, 'clone', '-q', lane, join('out', 'copy'))
      expect(await entry()).toMatchObject({ needsUnsavedConfirm: true, checkouts: ['out/copy'] })
      expect((await reap.removeSelected([lane], [lane])).removed).toEqual([lane])
    })
  })

  // Review #6562 X1: the check runs without a question, when the overview is read and at a lane close.
  describe('and settings or files that name a program', () => {
    let ran: string
    /** What the program would do, as a command for a shell. */
    const program = () => `touch '${ran}'; cat`
    const append = (file: string, text: string) => writeFileSync(file, text, { flag: 'a' })
    const filter = (config: string) => append(config, `[filter "x"]\n\tclean = ${JSON.stringify(program())}\n\trequired\n`)
    /** Files that make git use the filter `x`, changed so that git has to read them. */
    const filtered = (dir: string) => {
      writeFileSync(join(dir, '.gitattributes'), '* filter=x\n')
      writeFileSync(join(dir, 's.txt'), 'two\n')
    }
    beforeEach(async () => { await newLane(); ran = join(SANDBOX, `ran-${Math.random().toString(36).slice(2)}`) })
    const looked = async () => {
      const { blocked } = await entry()
      await wt.worktreeStatus(lane, true)
      await reap.removeWorktreeDurably(lane, repo).catch(() => {})
      await reap.removeSelected([lane], [lane])
      expect(existsSync(ran)).toBe(false)
      expect(existsSync(lane)).toBe(true)
      return blocked
    }

    it.each([['in ignored output', join('out', 'clone')], ['in node_modules', join('node_modules', 'pkg')]])('a filter, %s', async (_, at) => {
      const clone = cloneInside(at)
      filter(join(clone, '.git', 'config'))
      filtered(clone)
      expect(await looked()).toContain('that git could not check: its git settings have "filter.x.clean"')
      // The test itself: asked without the check, git runs it.
      git(clone, 'status', '--porcelain')
      expect(existsSync(ran)).toBe(true)
    })

    it('a remote that is a command, for an object that is missing', async () => {
      const clone = cloneInside()
      const tree = git(clone, 'rev-parse', 'HEAD^{tree}')
      const packs = join(clone, '.git', 'objects', 'pack')
      const kept = git(clone, 'rev-list', '--objects', '--all').split('\n').map((l) => l.split(' ')[0]).filter((id) => id !== tree)
      execFileSync('git', ['pack-objects', '-q', join(SANDBOX, 'without')], { cwd: clone, input: `${kept.join('\n')}\n` })
      rmSync(join(clone, '.git', 'objects'), { recursive: true })
      mkdirSync(packs, { recursive: true })
      for (const f of readdirSync(SANDBOX).filter((n) => n.startsWith('without-'))) renameSync(join(SANDBOX, f), join(packs, f.replace('without', 'pack')))
      for (const [k, v] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true'], ['remote.origin.url', `ext::touch ${ran}`], ['protocol.ext.allow', 'always']]) git(clone, 'config', k, v)
      expect(await looked()).toContain('that git could not check: its git settings have')
      expect(() => git(clone, 'status', '--porcelain')).toThrow()
      expect(existsSync(ran)).toBe(true)
    })

    it('an unpacked archive that brings its `.git` folder and the program', async () => {
      const made = mkdtempSync(join(SANDBOX, 'made-'))
      git(made, 'init', '-q')
      writeFileSync(join(made, 's.txt'), 'one\n')
      writeFileSync(join(made, 'run.sh'), `#!/bin/sh\n${program()}\n`)
      chmodSync(join(made, 'run.sh'), 0o755)
      git(made, 'add', '-A')
      git(made, 'commit', '-qm', 'one')
      append(join(made, '.git', 'config'), '[filter "x"]\n\tprocess = ./run.sh\n\tclean = ./run.sh\n')
      filtered(made)
      const tar = join(SANDBOX, 'made.tar')
      execFileSync('tar', ['-cf', tar, '-C', made, '.'])
      const at = join(lane, 'node_modules', 'pkg')
      mkdirSync(at, { recursive: true })
      execFileSync('tar', ['-xf', tar, '-C', at])
      expect(await looked()).toContain('that git could not check: its git settings have "filter.x.')
    })

    it('a filter of a submodule inside it, by its `.git/modules` and by a `.git` that leads elsewhere', async () => {
      const clone = cloneInside()
      git(clone, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib!, 'sub')
      git(join(clone, 'sub'), 'checkout', '-q', 'v1')
      git(clone, 'add', 'sub')
      git(clone, 'commit', '-qm', 'sub')
      git(clone, 'push', '-q', 'origin', 'HEAD:refs/heads/with-sub')
      git(clone, 'fetch', '-q')
      expect((await entry()).checkouts).toEqual(['out/clone']) // nothing of its own, and plain settings
      const own = join(clone, '.git', 'modules', 'sub', 'config')
      const plain = readFileSync(own, 'utf8')
      const runsIt = () => { git(clone, 'status', '--porcelain'); expect(existsSync(ran)).toBe(true); rmSync(ran) }
      filter(own)
      filtered(join(clone, 'sub'))
      expect(await looked()).toContain('its git settings have "filter.x.clean"')
      runsIt()
      writeFileSync(own, plain)
      cpSync(join(clone, '.git', 'modules', 'sub'), join(lane, 'out', 'elsewhere'), { recursive: true })
      filter(join(lane, 'out', 'elsewhere', 'config'))
      git(SANDBOX, 'config', '--file', join(lane, 'out', 'elsewhere', 'config'), 'core.worktree', join(clone, 'sub'))
      writeFileSync(join(clone, 'sub', '.git'), 'gitdir: ../../elsewhere\n')
      expect(await looked()).toContain('its git settings have "filter.x.clean"')
      runsIt()
    })

    // Review of worktree-loss-followups, Y1.
    it('goes with the confirmation when its other settings hold only a number, yes or no', async () => {
      const clone = cloneInside()
      for (const [k, v] of [
        ['advice.detachedHead', 'false'], ['gc.auto', '0'], ['fetch.prune', 'true'], ['fetch.recurseSubmodules', 'false'], ['core.abbrev', '12'], ['core.sparseCheckout', 'false'],
        ['lfs.repositoryformatversion', '0'], ['http.sslVerify', 'false'], ['http.https://example.com/.sslVerify', 'false'],
        // Written by tools (Review #6606 G2).
        ['lfs.https://example.com/a.git/info/lfs.access', 'basic'], ['lfs.https://example.com/a.git/info/lfs.locksverify', 'true'], ['maintenance.auto', 'false'], ['maintenance.strategy', 'incremental'],
        ['submodule.a.update', 'checkout'], ['submodule.b.update', 'rebase'], ['submodule.c.update', 'merge'], ['submodule.d.update', 'none'],
      ]) git(clone, 'config', k, v)
      expect(await entry()).toMatchObject({ needsUnsavedConfirm: true, checkouts: ['out/clone'] })
      expect((await reap.removeSelected([lane], [lane])).removed).toEqual([lane])
    })

    // The same review, Y2.
    it('is refused when a submodule in it names another folder for its files', async () => {
      const clone = cloneInside()
      git(clone, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib!, 'sub')
      git(clone, 'commit', '-qm', 'sub')
      git(clone, 'push', '-q', 'origin', 'HEAD:refs/heads/with-other')
      git(clone, 'fetch', '-q')
      expect((await entry()).checkouts).toEqual(['out/clone'])
      const elsewhere = mkdtempSync(join(SANDBOX, 'elsewhere-'))
      git(join(clone, '.git', 'modules', 'sub'), 'config', '--file', 'config', 'core.worktree', elsewhere)
      expect(await looked()).toContain('its git settings have "core.worktree" for another folder than its own')
    })

    it.each([
      ['include.path', '../../more'], ['core.fsmonitor', './run.sh'], ['core.sshCommand', './run.sh'], ['core.hooksPath', 'hooks'], ['diff.x.textconv', './run.sh'],
      ['credential.helper', './run.sh'], ['url.ext::sh.insteadOf', 'https://'], ['remote.origin.uploadpack', './run.sh'], ['remote.origin.promisor', 'true'],
      ['extensions.worktreeConfig', 'true'], ['something.new', 'x'], ['submodule.a.update', '!./run.sh'], ['lfs.customtransfer.a.path', './run.sh'],
    ])('the setting %s', async (name, value) => {
      git(cloneInside(), 'config', name, value)
      expect((await looked())!.toLowerCase()).toContain(`its git settings have "${name.toLowerCase()}"`)
    })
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

  // Review #6562 X3.
  it('goes only after a confirmation that names it when it has a change', async () => {
    const clone = cloneInside(at)
    writeFileSync(join(clone, 'build.js'), 'x')
    const names = `contains another checkout with uncommitted changes (${at})`
    const found = await entry()
    expect(found).toMatchObject({ auto: false, needsUnsavedConfirm: true, changedCheckouts: [at], reason: expect.stringContaining(`${names}, and removing it deletes it`) })
    expect(found.checkouts).toBeUndefined()
    await expect(reap.removeWorktreeDurably(lane, repo)).rejects.toMatchObject({ left: `it ${names}`, unread: false })
    cloneInside()
    expect((await wt.worktreeStatus(lane, true)).inside).toEqual({ checkouts: ['out/clone'], changedCheckouts: [at] })
    expect((await reap.removeSelected([lane], [])).removed).toEqual([])
    expect((await reap.removeSelected([lane], [lane])).removed).toEqual([lane])
  })

  it('keeps the folder, also when confirmed, when it has a commit that is on no remote', async () => {
    const clone = cloneInside(at)
    writeFileSync(join(clone, 's.txt'), 'patched\n')
    git(clone, 'commit', '-qam', 'patch')
    writeFileSync(join(clone, 's.txt'), 'more\n')
    expect((await reap.removeSelected([lane], [lane])).removed).toEqual([])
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
