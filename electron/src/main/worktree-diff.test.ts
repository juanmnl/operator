import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as FsPromises from 'node:fs/promises'
import { parseDiff } from '../../../src/renderer/components/session/DiffBody'
import { DIFF_MAX_FILES, commitAll, createWorktree, diffLimits, worktreeDiff, worktreeStatus, type WorktreeDiff } from './worktree'

/** The files that were read whole, by their name. */
const readWhole: string[] = []
/** Reads of `hangs.txt` end only when this is called. */
let unhang = () => {}
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return { ...fs, readFile: (path: string, ...rest: []) => { readWhole.push(String(path).split('/').pop()!); if (path.endsWith('/hangs.txt')) return new Promise((r) => { unhang = () => r('late\n') }); return fs.readFile(path, ...rest) } }
})

// What the diff of a lane says beyond its base (worktree.test.ts): which changes are committed, names
// git would quote, and the limits that keep a large one from stopping the window.

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-diff-test-'))
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'maintenance.auto=false', ...args], { cwd, encoding: 'utf8' })

async function lane(seed: Record<string, string> = {}): Promise<string> {
  const repo = mkdtempSync(join(SANDBOX, 'repo-'))
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'user.name', 't')
  for (const [name, text] of Object.entries({ 'a.txt': 'one\n', ...seed })) writeFileSync(join(repo, name), text)
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'seed')
  return (await createWorktree(repo)).path
}
const files = (d: WorktreeDiff) => Object.fromEntries(d.files.map((f) => [f.path, f]))
/** The text of one file's block. */
const block = (d: WorktreeDiff, path: string) => d.diff.split(/\n(?=diff --git )/).find((b) => b.split('\n')[0].endsWith(` b/${path}`))

describe('where a change is', () => {
  it('says for each file whether it is committed, not committed, or both', async () => {
    const dir = await lane({ 'b.txt': 'b\n' })
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n')
    writeFileSync(join(dir, 'new.txt'), 'n\n')
    await commitAll(dir, 'work')
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n')
    writeFileSync(join(dir, 'b.txt'), 'b2\n')
    writeFileSync(join(dir, 'loose.txt'), 'x\n')
    const at = Object.values(files(await worktreeDiff(dir, 'main'))).map((f) => [f.path, f.status.trim(), !!f.committed, !!f.uncommitted])
    expect(at.sort()).toEqual([
      ['a.txt', 'M', true, true], ['b.txt', 'M', false, true], ['loose.txt', '??', false, true], ['new.txt', 'A', true, false],
    ])
  })

  it('lists a file once when the first line of git status is an unstaged change', async () => {
    const dir = await lane()
    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    expect((await worktreeDiff(dir, 'main')).files.map((f) => f.path)).toEqual(['a.txt'])
  })

  it('leaves out a committed change that was taken back, and counts it while that is not committed', async () => {
    const dir = await lane()
    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    await commitAll(dir, 'work')
    writeFileSync(join(dir, 'a.txt'), 'one\n')
    expect(await worktreeDiff(dir, 'main')).toMatchObject({ files: [], diff: '', changedBack: 1 })
    await commitAll(dir, 'back')
    expect((await worktreeDiff(dir, 'main')).changedBack).toBeUndefined()
  })

  it('puts a rename that is only staged under its new path', async () => {
    const dir = await lane({ 'old.txt': 'same\ncontent\nhere\nso\ngit\nsees\na\nrename\n' })
    renameSync(join(dir, 'old.txt'), join(dir, 'new name.txt'))
    git(dir, 'add', '-A')
    expect((await worktreeDiff(dir, 'main')).files).toMatchObject([{ path: 'new name.txt', status: 'R ', uncommitted: true, committed: false }])
  })
})

describe('names and settings', () => {
  it('names with spaces and accents, and a new folder, are listed file by file with their text', async () => {
    const dir = await lane({ 'menú.txt': 'uno\n' })
    mkdirSync(join(dir, 'nueva carpeta'))
    writeFileSync(join(dir, 'nueva carpeta', 'año.txt'), 'hola\n')
    writeFileSync(join(dir, 'menú.txt'), 'dos\n')
    const d = await worktreeDiff(dir, 'main')
    // APFS keeps the form a name was written in; both sides are compared as composed.
    expect(d.files.map((f) => f.path.normalize('NFC')).sort()).toEqual(['menú.txt', 'nueva carpeta/año.txt'])
    expect(d.diff.normalize('NFC')).toContain('diff --git a/menú.txt b/menú.txt')
    expect(d.diff.normalize('NFC')).toContain('b/nueva carpeta/año.txt\n@@ -0,0 +1,1 @@\n+hola')
  })

  // Quote, tab, backslash, ` b/` in a folder's name, and a line break: git tracks all of them.
  const ODD = ['q"uote.txt', 'ta\tb.txt', 'back\\slash.txt', 'x b/y.txt', 'line\nbreak.txt']
  const shownAs = (name: string) => name.replace('\n', '\\n')

  it('names with a quote, a tab or " b/" keep their letter, counts, dot and text (Review #6475 L3)', async () => {
    const dir = await lane()
    mkdirSync(join(dir, 'x b'))
    for (const name of ODD) writeFileSync(join(dir, name), 'one\n')
    const loose = await worktreeDiff(dir, 'main')
    expect(loose.files.map((f) => [f.path, f.status, f.added]).sort()).toEqual(ODD.map((n) => [shownAs(n), '??', 1]).sort())
    await commitAll(dir, 'odd names')
    writeFileSync(join(dir, ODD[0]), 'one\ntwo\n')
    const d = await worktreeDiff(dir, 'main')
    for (const [i, name] of ODD.entries()) {
      expect(files(d)[shownAs(name)]).toEqual({ path: shownAs(name), status: 'A ', added: i ? 1 : 2, removed: 0, committed: true, uncommitted: !i })
    }
    // As the renderer reads the text: each file once, under the name it is listed by.
    const parsed = parseDiff(d.diff)
    expect(parsed.map((f) => f.path).sort()).toEqual(ODD.map(shownAs).sort())
    expect(parsed.every((f) => f.lines.includes('+one'))).toBe(true)
  })

  it('a renamed file with such a name is under its new one', async () => {
    const text = 'same\ncontent\nhere\nso\ngit\nsees\na\nrename\n'
    const dir = await lane({ 'one.txt': text, 'two.txt': `${text}2\n` })
    mkdirSync(join(dir, 'x b'))
    renameSync(join(dir, 'one.txt'), join(dir, 'x b', 'y.txt'))
    renameSync(join(dir, 'two.txt'), join(dir, 'q"uote.txt'))
    await commitAll(dir, 'renames')
    const d = await worktreeDiff(dir, 'main')
    expect(d.files.map((f) => `${f.path} ${f.status}`).sort()).toEqual(['q"uote.txt R ', 'x b/y.txt R '])
    expect(parseDiff(d.diff).map((f) => [f.path, f.note]).sort()).toEqual([['q"uote.txt', 'Renamed from two.txt'], ['x b/y.txt', 'Renamed from one.txt']])
  })

  it('a file that became a link is listed once, with what went and what came', async () => {
    const dir = await lane()
    rmSync(join(dir, 'a.txt'))
    symlinkSync('elsewhere', join(dir, 'a.txt'))
    const d = await worktreeDiff(dir, 'main')
    expect(d.files).toMatchObject([{ path: 'a.txt', status: 'T ' }])
    const parsed = parseDiff(d.diff)
    expect(parsed).toHaveLength(1)
    expect(parsed[0].lines).toEqual(expect.arrayContaining(['-one', '+elsewhere']))
  })

  it('a moved submodule has a row of its own, and no textconv program runs, whatever the settings say', async () => {
    const dir = await lane({ '.gitattributes': '*.txt diff=shout\n' })
    git(dir, 'config', 'diff.submodule', 'log')
    git(dir, 'config', 'diff.shout.textconv', 'echo CONVERTED')
    const sub = join(dir, 'sub')
    mkdirSync(sub)
    const commit = () => git(sub, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x')
    git(sub, 'init', '-q')
    commit()
    git(dir, '-c', 'advice.addEmbeddedRepo=false', 'add', 'sub')
    git(dir, 'commit', '-q', '-m', 'sub')
    commit()
    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    const d = await worktreeDiff(dir)
    expect(d.files.map((f) => f.path)).toEqual(['a.txt', 'sub'])
    expect(block(d, 'a.txt')).toContain('+changed')
    expect(block(d, 'sub')).toContain('+Subproject commit ')
    expect(d.diff).not.toContain('CONVERTED')
  })

  it('does not depend on the user\'s diff settings', async () => {
    const dir = await lane()
    git(dir, 'config', 'diff.noprefix', 'true')
    git(dir, 'config', 'diff.external', '/usr/bin/false')
    git(dir, 'config', 'status.showUntrackedFiles', 'no')
    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    writeFileSync(join(dir, 'loose.txt'), 'x\n')
    const d = await worktreeDiff(dir, 'main')
    expect(d.files.map((f) => f.path)).toEqual(['a.txt', 'loose.txt'])
    expect(block(d, 'a.txt')).toContain('+changed')
  })
})

describe('what is not shown', () => {
  it('a binary file, new or committed, says so and holds none of its bytes', async () => {
    const dir = await lane()
    const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0, 1, 2]), Buffer.from('SECRETBYTES')])
    writeFileSync(join(dir, 'in.png'), bytes)
    await commitAll(dir, 'image')
    writeFileSync(join(dir, 'loose.png'), bytes)
    const d = await worktreeDiff(dir, 'main')
    expect(block(d, 'in.png')).toContain('Binary files /dev/null and b/in.png differ')
    expect(block(d, 'loose.png')).toContain('Binary files /dev/null and b/loose.png differ')
    expect(d.diff).not.toContain('SECRETBYTES')
  })

  it('a file over 1 MB is listed without its text; a small change in one is shown', async () => {
    const big = `${'0123456789\n'.repeat(100_000)}`
    const dir = await lane({ 'big.txt': big })
    writeFileSync(join(dir, 'loose.txt'), big)
    writeFileSync(join(dir, 'committed.txt'), big)
    git(dir, 'add', 'committed.txt')
    git(dir, 'commit', '-q', '-m', 'big')
    writeFileSync(join(dir, 'big.txt'), `${big}last\n`)
    const d = await worktreeDiff(dir, 'main')
    expect(block(d, 'loose.txt')).toBe('diff --git a/loose.txt b/loose.txt\nNot shown: the file is 1.0 MB.')
    expect(block(d, 'committed.txt')).toMatch(/^diff --git .*\nNot shown: the changes of this file are 1\.1 MB\.$|new file.*\nNot shown: the changes of this file are 1\.1 MB\.$/s)
    expect(block(d, 'big.txt')).toContain('+last')
    expect(files(d)['committed.txt'].added).toBe(100_000)
    expect(d.diff.length).toBeLessThan(5000)
  })

  it('stops the text at 8 MB for all files together, and still lists each', async () => {
    const dir = await lane()
    for (let i = 0; i < 12; i++) writeFileSync(join(dir, `f${String(i).padStart(2, '0')}.txt`), `${'x'.repeat(99)}\n`.repeat(9000))
    const d = await worktreeDiff(dir, 'main')
    expect(d.files).toHaveLength(12)
    expect(d.diff.length).toBeLessThan(8.1 * 1024 * 1024)
    expect(block(d, 'f00.txt')).toContain('+xxx')
    expect(block(d, 'f11.txt')).toBe('diff --git a/f11.txt b/f11.txt\nNot shown: all the changes together are over 8 MB.')
  })

  it('does not read new files once the 8 MB are reached, nor the whole of a binary one (Review #6475 L2)', async () => {
    const dir = await lane()
    for (let i = 0; i < 30; i++) writeFileSync(join(dir, `f${String(i).padStart(2, '0')}.txt`), `${'x'.repeat(99)}\n`.repeat(9000))
    writeFileSync(join(dir, 'a.png'), Buffer.concat([Buffer.from([1, 0]), Buffer.alloc(500_000, 65)]))
    writeFileSync(join(dir, 'z-small.txt'), 'fits\n')
    readWhole.length = 0
    const d = await worktreeDiff(dir, 'main')
    expect(d.files).toHaveLength(32)
    expect(readWhole).toEqual(['f00.txt', 'f01.txt', 'f02.txt', 'f03.txt', 'f04.txt', 'f05.txt', 'f06.txt', 'f07.txt', 'f08.txt', 'z-small.txt'])
    expect(block(d, 'a.png')).toContain('Binary files')
    expect(block(d, 'z-small.txt')).toContain('+fits')
  })

  it('lists at most 1000 files, tracked ones first, and counts the rest', async () => {
    const dir = await lane()
    for (let i = 0; i < DIFF_MAX_FILES + 50; i++) writeFileSync(join(dir, `new-${i}.js`), 'x\n')
    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    const d = await worktreeDiff(dir, 'main')
    expect(d.files).toHaveLength(DIFF_MAX_FILES)
    expect(d.files[0].path).toBe('a.txt')
    expect(d.moreFiles).toBe(51)
    expect(d.diff.split('diff --git ').length - 1).toBe(DIFF_MAX_FILES)
  })

  /** `count` new files in a new folder of the lane, some of them deeper. */
  const newFolder = (dir: string, name: string, count: number) => {
    mkdirSync(join(dir, name, 'deep'), { recursive: true })
    for (let i = 0; i < count; i++) writeFileSync(join(dir, name, i % 2 ? 'deep' : '', `${i}.js`), `${name}\n`)
  }
  const byFolder = (d: WorktreeDiff) => {
    const n: Record<string, number> = {}
    for (const f of d.files) if (!f.folderFiles) n[f.path.split('/')[0]] = (n[f.path.split('/')[0]] ?? 0) + 1
    return { listed: n, oneRow: d.files.filter((f) => f.folderFiles).map((f) => [f.path, f.folderFiles]), more: d.moreFiles }
  }

  it('a new folder that does not fit is one row, and does not push out the new files beside it (Review #6475 M1)', async () => {
    const dir = await lane()
    newFolder(dir, 'node_modules', 1200)
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src', 'mine.ts'), 'mine\n')
    const d = await worktreeDiff(dir, 'main')
    expect(d.files).toEqual([
      { path: 'node_modules/', status: '??', added: 0, removed: 0, committed: false, uncommitted: true, folderFiles: 1200 },
      { path: 'src/mine.ts', status: '??', added: 1, removed: 0, committed: false, uncommitted: true },
    ])
    expect(block(d, 'node_modules/')).toBe('diff --git a/node_modules/ b/node_modules/\nNot shown: a new folder with 1,200 files.')
    expect(block(d, 'src/mine.ts')).toContain('+mine')
    expect(d.diff).not.toContain('+node_modules')
  })

  it('a new folder of 120 files is listed file by file with its text, without what git ignores (Review #6482 M1b)', async () => {
    const dir = await lane({ '.gitignore': '*.log\n' })
    newFolder(dir, 'feature', 120)
    for (let i = 0; i < 20; i++) writeFileSync(join(dir, 'feature', `${i}.log`), 'x\n')
    const d = await worktreeDiff(dir, 'main')
    expect(byFolder(d)).toEqual({ listed: { feature: 120 }, oneRow: [], more: undefined })
    expect(block(d, 'feature/deep/119.js')).toContain('+feature')
  })

  it('of three large new folders only as many as needed are one row, the largest first', async () => {
    const dir = await lane()
    newFolder(dir, 'a-small', 300)
    newFolder(dir, 'b-large', 700)
    newFolder(dir, 'c-mid', 500)
    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    expect(byFolder(await worktreeDiff(dir, 'main'))).toEqual({ listed: { 'a.txt': 1, 'a-small': 300, 'c-mid': 500 }, oneRow: [['b-large/', 700]], more: undefined })
    newFolder(dir, 'c-mid', 698)
    // 1 changed file, 300 and 698 new ones and the row: exactly 1,000. One more does not fit.
    expect(byFolder(await worktreeDiff(dir, 'main')).listed['c-mid']).toBe(698)
    writeFileSync(join(dir, 'z.txt'), 'z\n')
    expect(byFolder(await worktreeDiff(dir, 'main'))).toEqual({ listed: { 'a.txt': 1, 'a-small': 300, 'z.txt': 1 }, oneRow: [['b-large/', 700], ['c-mid/', 698]], more: undefined })
  }, 30_000)

  it('inside a new folder the large folder is the row, and the files beside it are listed (Review #6495 D1)', async () => {
    const dir = await lane()
    newFolder(dir, 'app/node_modules', 1200)
    mkdirSync(join(dir, 'app', 'src'))
    for (const f of ['app/package.json', 'app/src/a.ts', 'app/src/b.ts']) writeFileSync(join(dir, f), 'mine\n')
    const d = await worktreeDiff(dir, 'main')
    expect(d.files.map((f) => [f.path, f.folderFiles])).toEqual([['app/node_modules/', 1200], ['app/package.json', undefined], ['app/src/a.ts', undefined], ['app/src/b.ts', undefined]])
    expect(block(d, 'app/node_modules/')).toContain('Not shown: a new folder with 1,200 files.')
    expect(block(d, 'app/src/b.ts')).toContain('+mine')
  }, 30_000)

  it('the same two folders deep, and with two large folders in one new folder', async () => {
    const deep = await lane()
    newFolder(deep, 'tools/web/node_modules', 1100)
    for (const f of ['tools/a.ts', 'tools/web/b.ts']) writeFileSync(join(deep, f), 'mine\n')
    expect((await worktreeDiff(deep, 'main')).files.map((f) => [f.path, f.folderFiles])).toEqual([['tools/a.ts', undefined], ['tools/web/b.ts', undefined], ['tools/web/node_modules/', 1100]])
    const two = await lane()
    newFolder(two, 'app/dist', 1050)
    newFolder(two, 'app/node_modules', 1050)
    writeFileSync(join(two, 'app/mine.ts'), 'mine\n')
    expect((await worktreeDiff(two, 'main')).files.map((f) => [f.path, f.folderFiles])).toEqual([['app/dist/', 1050], ['app/mine.ts', undefined], ['app/node_modules/', 1050]])
  }, 30_000)

  it('a large folder inside a small new one, beside a larger sibling: the sibling first, and only what is needed', async () => {
    const dir = await lane()
    newFolder(dir, 'data', 900)
    newFolder(dir, 'tools/cache', 500)
    writeFileSync(join(dir, 'tools/mine.ts'), 'mine\n')
    expect(byFolder(await worktreeDiff(dir, 'main'))).toEqual({ listed: { tools: 501 }, oneRow: [['data/', 900]], more: undefined })
    newFolder(dir, 'other', 498)
    // 1 row for data, 501 in tools and 498 in other: exactly 1,000. One more folds the next largest.
    expect(byFolder(await worktreeDiff(dir, 'main')).listed).toEqual({ tools: 501, other: 498 })
    writeFileSync(join(dir, 'z.txt'), 'z\n')
    expect(byFolder(await worktreeDiff(dir, 'main'))).toEqual({ listed: { tools: 1, other: 498, 'z.txt': 1 }, oneRow: [['data/', 900], ['tools/cache/', 500]], more: undefined })
  }, 30_000)

  it('without a single large folder: small new folders one by one, one of many small ones as a whole', async () => {
    const wide = await lane()
    for (let i = 0; i < 60; i++) newFolder(wide, `f${10 + i}`, 20)
    const w = byFolder(await worktreeDiff(wide, 'main'))
    // 1,200 files: each folder made one row saves 19, so 11 of the 60 are.
    expect([w.oneRow.length, Object.keys(w.listed).length, w.more]).toEqual([11, 49, undefined])
    const packages = await lane()
    for (let i = 0; i < 60; i++) newFolder(packages, `node_modules/p${10 + i}`, 20)
    expect(byFolder(await worktreeDiff(packages, 'main'))).toEqual({ listed: {}, oneRow: [['node_modules/', 1200]], more: undefined })
  }, 30_000)

  it('a link shows where it points and is not followed; a repository inside is named', async () => {
    const dir = await lane()
    writeFileSync(join(SANDBOX, 'outside.txt'), 'OUTSIDE\n')
    symlinkSync(join(SANDBOX, 'outside.txt'), join(dir, 'link'))
    mkdirSync(join(dir, 'nested'))
    git(join(dir, 'nested'), 'init', '-q')
    git(join(dir, 'nested'), '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x')
    const d = await worktreeDiff(dir, 'main')
    expect(d.diff).not.toContain('OUTSIDE')
    expect(block(d, 'link')).toContain(`+${join(SANDBOX, 'outside.txt')}`)
    expect(block(d, 'nested/')).toContain('Not shown: a git repository of its own.')
  })
})

describe('a folder that is not a worktree of its own', () => {
  it('from a subfolder, the whole checkout is read: names, text and counts are right (Review #6475)', async () => {
    const dir = await lane()
    mkdirSync(join(dir, 'app', 'node_modules'), { recursive: true })
    mkdirSync(join(dir, 'lib'))
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n')
    writeFileSync(join(dir, 'app', 'new.ts'), 'new\n')
    writeFileSync(join(dir, 'lib', 'other.ts'), 'other\nlane\n')
    git(dir, 'config', 'diff.relative', 'true')
    const d = await worktreeDiff(join(dir, 'app'))
    expect(d.files.map((f) => [f.path, f.status.trim(), f.added])).toEqual([['a.txt', 'M', 1], ['app/new.ts', '??', 1], ['lib/other.ts', '??', 2]])
    expect(block(d, 'app/new.ts')).toContain('+new')
    expect(block(d, 'lib/other.ts')).toContain('+lane')
    expect(d.root).toBe(git(dir, 'rev-parse', '--show-toplevel').trim())
  })

  it('a repository without a commit lists everything as new', async () => {
    const dir = mkdtempSync(join(SANDBOX, 'fresh-'))
    git(dir, 'init', '-q', '-b', 'main')
    writeFileSync(join(dir, 'staged.txt'), 's\n')
    git(dir, 'add', '-A')
    writeFileSync(join(dir, 'loose.txt'), 'l\n')
    const d = await worktreeDiff(dir)
    expect(d.files.map((f) => [f.path, f.status.trim(), f.added])).toEqual([['staged.txt', 'A', 1], ['loose.txt', '??', 1]])
    expect(d.error).toBeUndefined()
  })
})

describe('new files git is set to hide, and a home folder that is a repository (Review #6482 N1)', () => {
  const HOME = process.env.HOME
  afterEach(() => { process.env.HOME = HOME })

  /** A home folder kept in git, with new files in Documents and in two projects below it. The name
   *  of the first one would be a pattern to git. */
  function homeRepo(): { home: string; shop: string } {
    const home = mkdtempSync(join(SANDBOX, 'home-'))
    git(home, 'init', '-q', '-b', 'main')
    git(home, 'config', 'user.email', 't@t')
    git(home, 'config', 'user.name', 't')
    const shop = join(home, 'code', 'sh[o]p')
    for (const d of ['Documents', 'code/other', 'code/sh[o]p/sub']) mkdirSync(join(home, d), { recursive: true })
    writeFileSync(join(home, '.zshrc'), 'one\n')
    writeFileSync(join(shop, 'kept.txt'), 'one\n')
    git(home, 'add', '-A')
    git(home, 'commit', '-q', '-m', 'seed')
    writeFileSync(join(home, '.zshrc'), 'one\ntwo\n')
    writeFileSync(join(shop, 'kept.txt'), 'one\ntwo\n')
    for (const f of ['Documents/private.txt', 'code/other/o.ts', 'code/sh[o]p/new.ts', 'code/sh[o]p/sub/deep.ts']) writeFileSync(join(home, f), 'PRIVATE\n')
    process.env.HOME = home
    return { home, shop }
  }

  it('a project below the home folder gets only its own changes', async () => {
    const { home, shop } = homeRepo()
    const d = await worktreeDiff(shop)
    expect(d.files.map((f) => [f.path, f.status.trim(), f.added])).toEqual([['code/sh[o]p/kept.txt', 'M', 1], ['code/sh[o]p/new.ts', '??', 1], ['code/sh[o]p/sub/deep.ts', '??', 1]])
    expect(d.diff).not.toMatch(/Documents|other|zshrc/)
    expect([d.root, d.newHidden]).toEqual([join(realpathSync(home), 'code', 'sh[o]p'), undefined])
    git(home, 'config', 'status.showUntrackedFiles', 'no')
    expect(await worktreeDiff(shop)).toMatchObject({ files: [{ path: 'code/sh[o]p/kept.txt' }], newHidden: 'setting' })
  })

  it('for the home folder itself, the files git tracks are listed and new ones are not looked for', async () => {
    const { home } = homeRepo()
    const d = await worktreeDiff(home)
    expect(d.files.map((f) => f.path)).toEqual(['.zshrc', 'code/sh[o]p/kept.txt'])
    expect(d.newHidden).toBe('home')
  })

  it('the setting is followed in a shared folder, and not for a lane against its base', async () => {
    const dir = await lane()
    writeFileSync(join(dir, 'new.txt'), 'n\n')
    expect((await worktreeDiff(dir)).newHidden).toBeUndefined()
    git(dir, 'config', 'status.showUntrackedFiles', 'no')
    expect(await worktreeDiff(dir)).toMatchObject({ files: [], newHidden: 'setting' })
    const d = await worktreeDiff(dir, 'main')
    expect([d.files.map((f) => f.path), d.newHidden]).toEqual([['new.txt'], undefined])
  })
})

describe('a step that hangs (Review #6482 R1)', () => {
  // Long enough for the real git on a busy machine.
  const limit = diffLimits.timeoutMs
  beforeEach(() => { diffLimits.timeoutMs = 5000 })
  afterEach(() => { diffLimits.timeoutMs = limit })

  /** A `git` that never answers when its first argument is `hanging`, and is the real one otherwise. */
  async function withHanging<T>(hanging: string, run: () => Promise<T>): Promise<T> {
    const bin = mkdtempSync(join(SANDBOX, 'bin-'))
    const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in "${hanging}"*) exec sleep 60;; esac\nexec "${real}" "$@"\n`)
    chmodSync(join(bin, 'git'), 0o755)
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
    try { return await run() } finally { process.env.PATH = path }
  }

  it('merge-base and both questions about HEAD end at the limit, as a failed read and not as a missing base', async () => {
    const dir = await lane()
    for (const [hanging, base] of [['merge-base', 'main'], ['rev-parse --verify', undefined], ['rev-parse --abbrev-ref', 'main']] as const) {
      const d = await withHanging(hanging, () => worktreeDiff(dir, base))
      expect([hanging, d]).toEqual([hanging, { files: [], diff: '', error: 'git took longer than 5 seconds' }])
    }
    expect((await worktreeDiff(dir, 'main')).error).toBeUndefined()
  }, 40_000)

  it('a git status that hangs fails at the limit, and does not read as a clean or a missing worktree (Review #6495 D2)', async () => {
    const dir = await lane()
    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    for (const hanging of ['status', 'rev-parse --abbrev-ref']) {
      await expect(withHanging(hanging, () => worktreeStatus(dir))).rejects.toThrow('git took longer than 5 seconds')
    }
    expect(await worktreeStatus(dir)).toMatchObject({ valid: true, changes: 1 })
  }, 40_000)

  it('a new file whose read hangs leaves the rest of the diff, and no other new file is read until it ends', async () => {
    const dir = await lane()
    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    for (const name of ['b.txt', 'hangs.txt', 'z.txt']) writeFileSync(join(dir, name), 'text\n')
    const texts = async () => { const d = await worktreeDiff(dir, 'main'); return ['a.txt', 'b.txt', 'hangs.txt', 'z.txt'].map((f) => block(d, f)!.split('\n').pop()) }
    const slow = 'Not shown: reading the new files takes too long.'
    expect(await texts()).toEqual(['+changed', '+text', slow, slow])
    readWhole.length = 0
    expect(await texts()).toEqual(['+changed', slow, slow, slow])
    expect(readWhole).toEqual([])
    unhang()
    rmSync(join(dir, 'hangs.txt'))
    expect(block(await worktreeDiff(dir, 'main'), 'z.txt')).toContain('+text')
  }, 40_000)
})

describe('a diff that cannot be read', () => {
  it('names a bare repository', async () => {
    const dir = mkdtempSync(join(SANDBOX, 'bare-'))
    git(dir, 'init', '-q', '--bare')
    expect(await worktreeDiff(dir)).toEqual({ files: [], diff: '', error: 'this folder is a bare git repository, which has no working files' })
  })

  it('says that the folder is in no repository, or is gone, instead of "no changes"', async () => {
    const plain = mkdtempSync(join(SANDBOX, 'plain-'))
    expect(await worktreeDiff(plain, 'main')).toEqual({ files: [], diff: '', noRepo: true })
    expect(await worktreeDiff(join(plain, 'gone'), 'main')).toEqual({ files: [], diff: '', error: 'the folder no longer exists' })
  })

  it('leaves the index alone, so the lane\'s own git commands are not held up', async () => {
    const dir = await lane()
    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    const lock = join(git(dir, 'rev-parse', '--absolute-git-dir').trim(), 'index.lock')
    writeFileSync(lock, '')
    expect((await worktreeDiff(dir, 'main')).files).toHaveLength(1)
  })
})
