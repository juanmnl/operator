// @vitest-environment jsdom
//
// The side panel's Diff tab on real git: the real panel, the real `worktreeDiff`, a worktree made the
// way a lane gets one. Here and not in the root suite, whose tests have no Node to run git with. What
// the tab does with its answers over time is in src/renderer/components/session/lane-diff-panel.test.ts.
import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import '../../../src/test-setup'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { act, createElement as h, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { CanvasPanel } from '../../../src/renderer/components/session/CanvasPanel'
import { DiffPanel } from '../../../src/renderer/components/session/DiffPanel'
import { LaneDiffPanel } from '../../../src/renderer/components/session/LaneDiffPanel'
import { createLaneDiffs } from '../../../src/renderer/lib/lane-diff'
import { commitAll, createWorktree, worktreeDiff, worktreeStatus } from './worktree'

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-diff-panel-'))
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'maintenance.auto=false', ...args], { cwd, encoding: 'utf8' })

let host: HTMLDivElement
let root: Root
let dir: string
let branch: string
const g = globalThis as Record<string, unknown>
beforeEach(async () => {
  g.IS_REACT_ACT_ENVIRONMENT = true
  ;(window as { operator?: unknown }).operator = { worktreeDiff, worktreeStatus }
  const repo = mkdtempSync(join(SANDBOX, 'repo-'))
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'user.name', 't')
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  writeFileSync(join(repo, 'old.txt'), 'same\ncontent\nhere\nso\ngit\nsees\na\nrename\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'seed')
  ;({ path: dir, branch } = await createWorktree(repo))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  delete (window as { operator?: unknown }).operator
  delete g.IS_REACT_ACT_ENVIRONMENT
})

/** The panel on its Diff tab, once git has answered. */
async function show(over: Partial<ComponentProps<typeof LaneDiffPanel>> = {}) {
  const diff = h(LaneDiffPanel, { lane: 'k', path: dir, branch, base: 'main', phase: 'waiting', visible: true, store: createLaneDiffs(), ...over })
  await act(async () => { root.render(h(CanvasPanel, { tabs: ['preview', 'diff'], mode: 'diff', onSelectMode: () => {}, diff })) })
  // One `act` per wait: React draws the answer when an `act` ends.
  for (const end = Date.now() + 15_000; /Reading the changes/.test(host.textContent!) && Date.now() < end;) {
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  }
}
/** The footer's Review of the same lane. */
async function review(over: Partial<ComponentProps<typeof DiffPanel>> = {}) {
  await act(async () => { root.render(h(DiffPanel, { worktreePath: dir, branch, baseBranch: 'main', sourceRoot: dir, onClose: () => {}, ...over })) })
  for (const end = Date.now() + 15_000; /Loading diff/.test(host.textContent!) && Date.now() < end;) {
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  }
}
const one = (sel: string) => host.querySelector(sel)?.textContent ?? null
/** Each listed file as `path status counts`, with `*` when it has changes that are not committed. */
const rows = () => [...host.querySelectorAll('[data-file]')].map((s) => {
  const spans = [...s.querySelector('button')!.children].slice(2).map((e) => e.textContent).filter(Boolean)
  return `${s.getAttribute('data-file')} ${spans.join(' ')}${s.querySelector('[data-file-uncommitted]') ? ' *' : ''}`
}).sort()

describe('Review with new files that git is set to hide', () => {
  it('offers Commit when they are the only change, and the commit has them', async () => {
    git(dir, 'config', 'status.showUntrackedFiles', 'no')
    writeFileSync(join(dir, 'only-new.txt'), 'work\n')
    ;(window as { operator?: unknown }).operator = {
      worktreeDiff, worktreeStatus, worktreeCommit: async (p: string, m: string) => ({ ok: true, sha: await commitAll(p, m) }),
    }
    await review()
    const commit = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Commit')!
    expect(commit.disabled).toBe(false)
    await act(async () => { commit.click() })
    const subject = () => git(dir, 'log', '-1', '--format=%s').trim()
    for (const end = Date.now() + 15_000; subject() === 'seed' && Date.now() < end;) {
      await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    }
    expect(git(dir, 'show', '--name-only', '--format=', 'HEAD').trim()).toBe('only-new.txt')
  })
})

describe('the Diff tab on a real worktree', () => {
  it('lists work that is all committed', async () => {
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n')
    writeFileSync(join(dir, 'new.txt'), 'n\n')
    renameSync(join(dir, 'old.txt'), join(dir, 'new name.txt'))
    await commitAll(dir, 'work')
    await show()
    expect(rows()).toEqual(['a.txt M +1', 'new name.txt R', 'new.txt A +1'])
    expect(one('[data-diff-base]')).toBe('Compared with main')
    expect(one('[data-diff-uncommitted]')).toBeNull()
    expect(host.querySelector('[data-diff-note]')).toBeNull()
    expect(one('[data-file="new name.txt"] [data-file-note]')).toBe('Renamed from old.txt')
  })

  it('lists work that is not committed', async () => {
    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    writeFileSync(join(dir, 'loose.txt'), 'x\ny\n')
    await show()
    expect(rows()).toEqual(['a.txt M +1 −1 *', 'loose.txt ?? +2 *'])
    expect(one('[data-diff-uncommitted]')).toBe('2 uncommitted')
  })

  it('lists both, and marks the files with something left to commit', async () => {
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n')
    writeFileSync(join(dir, 'new.txt'), 'n\n')
    await commitAll(dir, 'work')
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n')
    writeFileSync(join(dir, 'loose.txt'), 'x\n')
    await show()
    expect(rows()).toEqual(['a.txt M +2 *', 'loose.txt ?? +1 *', 'new.txt A +1'])
    expect(host.querySelector('[data-file="a.txt"] [data-file-uncommitted]')!.getAttribute('title')).toBe('Has committed and uncommitted changes')
    expect(host.querySelector('[data-file="loose.txt"] [data-file-uncommitted]')!.getAttribute('title')).toBe('Not committed')
    expect(host.textContent).toContain('+three')
  })

  it('a new folder that does not fit is one row with its count, in the tab and in Review', async () => {
    mkdirSync(join(dir, 'node_modules'))
    for (let i = 0; i < 1100; i++) writeFileSync(join(dir, 'node_modules', `${i}.js`), 'x\n')
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src', 'mine.ts'), 'mine\n')
    await show()
    expect(rows()).toEqual(['node_modules/ ?? 1,100 files *', 'src/mine.ts ?? +1 *'])
    expect(one('[data-diff-uncommitted]')).toBe('1101 uncommitted')
    expect(one('[data-file="node_modules/"]')).toContain('Not shown: a new folder with 1,100 files.')
    await review()
    expect(rows()).toEqual(['node_modules/ ?? 1,100 files', 'src/mine.ts ?? +1'])
  })

  it('Review says that a commit adds the new files git is set to hide, and it does (Review #6495 D3)', async () => {
    execFileSync('git', ['config', 'status.showUntrackedFiles', 'no'], { cwd: dir })
    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    writeFileSync(join(dir, 'hidden.txt'), 'new\n')
    await review({ baseBranch: undefined })
    expect(rows()).toEqual(['a.txt M +1 −1'])
    expect(one('[data-new-hidden]')).toBe('New files are not listed, because git is set to hide them\u00a0here. A commit adds them\u00a0too.')
    await commitAll(dir, 'work')
    expect(execFileSync('git', ['show', '--name-only', '--format=', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim().split('\n')).toEqual(['a.txt', 'hidden.txt'])
  })

  it('says that a committed change was taken back and that this is not committed', async () => {
    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    await commitAll(dir, 'work')
    writeFileSync(join(dir, 'a.txt'), 'one\n')
    await show()
    expect(one('[data-diff-empty]')).toContain('No changes')
    expect(one('[data-diff-note="changed-back"]')).toBe('A committed change to 1 file was taken back, and that is not committed\u00a0yet.')
  })

  it('says when the base cannot be found, and when there is none on record', async () => {
    writeFileSync(join(dir, 'new.txt'), 'n\n')
    await commitAll(dir, 'work')
    writeFileSync(join(dir, 'loose.txt'), 'x\n')
    await show({ base: 'renamed-away' })
    expect(one('[data-diff-note="base-missing"]')).toBe('Base renamed-away not found: showing uncommitted changes\u00a0only')
    expect(rows()).toEqual(['loose.txt ?? +1'])
    act(() => root.unmount())
    root = createRoot(host)
    await show({ base: undefined })
    expect(one('[data-diff-note="base-missing"]')).toBe('No base branch on record: showing uncommitted changes\u00a0only')
  })

  it('has nothing that changes the worktree: only open, close and refresh', async () => {
    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    await show()
    const buttons = [...host.querySelectorAll('[data-lane-diff] button')].map((b) => b.textContent)
    expect(buttons).toEqual(['Refresh', 'Collapse all', expect.stringContaining('a.txt')])
    expect(host.querySelector('[data-lane-diff] input')).toBeNull()
  })

  it('a lane without a worktree lists what is not committed in the whole project, from a subfolder of it', async () => {
    mkdirSync(join(dir, 'app'))
    await commitAll(dir, 'nothing')
    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    writeFileSync(join(dir, 'app', 'new.ts'), 'new\n')
    await show({ branch: undefined, base: undefined, path: join(dir, 'app') })
    expect(rows()).toEqual(['a.txt M +1 −1', 'app/new.ts ?? +1'])
    expect(host.textContent).toContain('+new')
    expect(one('[data-diff-base]')).toBe(`Uncommitted changes in ${basename(dir)}`)
    expect(one('[data-diff-note]')).toContain('also what other lanes or you\u00a0changed.')
    await commitAll(dir, 'work')
    act(() => root.unmount())
    root = createRoot(host)
    await show({ branch: undefined, path: dir })
    expect(one('[data-diff-empty]')).toBe('No changesEverything in this folder is\u00a0committed.')
    act(() => root.unmount())
    root = createRoot(host)
    await show({ branch: undefined, path: mkdtempSync(join(SANDBOX, 'plain-')) })
    expect(one('[data-diff-empty]')).toBe('No git repositoryThis lane’s folder is not in a git\u00a0repository.')
  })

  it('says so when nothing changed, and when the folder is in no repository', async () => {
    await show()
    expect(one('[data-diff-empty]')).toBe('No changesThis lane has changed nothing against\u00a0main.')
    const fresh = async (over: Partial<ComponentProps<typeof LaneDiffPanel>>) => {
      act(() => root.unmount())
      root = createRoot(host)
      await show(over)
      return one('[data-diff-empty]')
    }
    expect(await fresh({ path: mkdtempSync(join(SANDBOX, 'plain-')) })).toBe('No git repositoryThis lane’s folder is not in a git\u00a0repository.')
  })
})
