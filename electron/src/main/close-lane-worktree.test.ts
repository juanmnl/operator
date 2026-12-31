// @vitest-environment jsdom
//
// Closing a lane in the whole app, on a real worktree: the real renderer, and the same functions main
// answers with. Here and not in the root suite, whose tests have no Node to run git with.
import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import '../../../src/test-setup'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { installMockBridge } from '../../../dev/mock-bridge'
import type { Project, SavedSession } from '../../../src/shared/types'

const SANDBOX = realpathSync(mkdtempSync(join(tmpdir(), 'operator-close-lane-')))
process.env.OPERATOR_DIR = join(SANDBOX, 'home')
const { UnsavedWorkError, commitAll, createWorktree, folderStatus, pathExists, worktreeStatus } = await import('./worktree')
const { removeWorktreeDurably } = await import('./worktree-reap')
const { default: App } = await import('../../../src/renderer/App')
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

let host: HTMLDivElement
let root: Root
let repo: string
let lane: string
let branch: string
const g = globalThis as Record<string, unknown>
const saved: Record<string, unknown> = {}
const inLane = () => ({ cwd: lane, sourceCwd: repo, worktreeBranch: branch, worktreeBase: 'main' })
const settle = (ms = 100) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

beforeEach(async () => {
  repo = mkdtempSync(join(SANDBOX, 'repo-'))
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'user.name', 't')
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-qm', 'seed')
  git(repo, 'config', 'status.showUntrackedFiles', 'no')
  ;({ path: lane, branch } = await createWorktree(repo))
  writeFileSync(join(lane, 'only-new.txt'), 'unsaved work\n')

  for (const k of ['ResizeObserver', 'fetch', 'matchMedia', 'IS_REACT_ACT_ENVIRONMENT']) saved[k] = g[k]
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  g.fetch = async () => { throw new Error('refused') }
  Element.prototype.scrollIntoView = () => {}
  localStorage.clear()
  installMockBridge()
  const bridge = window.operator as unknown as Record<string, unknown>
  const { loadSessions, loadProjects } = window.operator
  Object.assign(bridge, {
    loadSessions: async () => (await loadSessions() as SavedSession[]).map((s) => (
      s.terminalId === 't1' ? { ...s, ...inLane() }
        // A lane that was closed before this launch, in the same folder.
        : s.key === 'key-old-1' ? { ...s, ...inLane(), customName: 'lane-that-was-closed' } : s)),
    // Nothing held for the lane, which would keep it from being suspended.
    loadProjects: async () => (await loadProjects() as Project[]).map((p) => ({ ...p, dispatches: [] })),
    conversationsWithTurn: async (asked: Array<{ id: string }>) => ({ turn: asked.map((a) => a.id), none: [] }),
    sessionPorts: async () => [],
    pendingReleases: async () => [],
    pathExists, worktreeStatus,
    projectIdentity: (path: string) => folderStatus(path).then((s) => ({ branch: s.branch, dirty: s.changes, missing: false })),
    worktreeCommit: (path: string, message: string) => commitAll(path, message).then((sha) => ({ ok: true, sha }), (e) => ({ ok: false, error: String(e) })),
    worktreeRemove: (path: string, source: string) => removeWorktreeDurably(path, source).then(() => ({ ok: true }), (e) => ({ ok: false, error: String(e), left: e instanceof UnsavedWorkError ? e.left : undefined })),
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(h(App)) })
  await settle(1500)
}, 60_000)
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  Object.assign(globalThis, saved)
  delete (window as { operator?: unknown }).operator
  localStorage.clear()
})

/** Closes the lane from the palette, at the end of its turn, and waits until `done`. */
async function closeLane(done: () => boolean) {
  await act(async () => { (host.querySelector('[data-rail-session="s-code"]') as HTMLElement).click() })
  await act(async () => { (window as unknown as { __mockPhase: (id: string, p: object) => void }).__mockPhase('s-code', { phase: 'waiting' }) })
  await settle()
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })) })
  await settle()
  const row = [...host.querySelectorAll('[data-command-palette] [data-row]')].find((r) => r.textContent!.startsWith('Close this session'))!
  await act(async () => { (row as HTMLElement).click() })
  for (const end = Date.now() + 20_000; !done() && Date.now() < end;) await settle(50)
}
const toasts = () => (host.querySelector('[data-toast-stack]')?.textContent ?? '').replace(/\u00a0/g, ' ')

it('"Ready for review" counts a new file that git is set to hide, and nothing in a clean folder', async () => {
  const turnEnds = async () => {
    for (const phase of ['running', 'waiting']) {
      await act(async () => { (window as unknown as { __mockPhase: (id: string, p: object) => void }).__mockPhase('s-code', { phase, lastActivityAt: new Date().toISOString() }) })
      await settle(700)
    }
  }
  const file = join(lane, 'only-new.txt')
  rmSync(file)
  await turnEnds()
  expect(toasts()).not.toContain('Ready for review')
  writeFileSync(file, 'unsaved work\n')
  await turnEnds()
  expect(toasts()).toContain(`1 change on ${branch}`)
}, 60_000)

// Review #6533 point 6: git's record of the folder is the last place with the submodule commit.
describe('resuming a lane whose folder was deleted, with a submodule commit that is on no remote', () => {
  type Spawn = { fn: string; cwd: string; opts: { orchestrationNote?: string } }
  const spawned = () => (window as unknown as { __calls: Spawn[] }).__calls.filter((c) => c.fn === 'terminalSpawn')
  let rows: SavedSession[]
  const until = async (read: () => unknown) => { for (const end = Date.now() + 15_000; !read() && Date.now() < end;) await settle(50) }
  const command = async (label: string) => {
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })) })
    await settle()
    const row = [...host.querySelectorAll('[data-command-palette] [data-row]')].find((r) => r.textContent!.includes(label))
    expect(row, `${label} in ${[...host.querySelectorAll('[data-command-palette] [data-row]')].map((r) => r.textContent).join(' | ')}`).toBeTruthy()
    await act(async () => { (row as HTMLElement).click() })
  }
  beforeEach(() => {
    addSubmodule()
    git(join(lane, 'sub'), '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'in the submodule')
    git(lane, 'commit', '-qam', 'pointer')
    Object.assign(window.operator as unknown as Record<string, unknown>, {
      worktreeCreate: (cwd: string, reuse?: string, id?: string) => createWorktree(cwd, reuse, id).catch((e) => ({ error: String(e) })),
      saveSessions: (s: SavedSession[]) => { rows = s },
    })
  })
  const resumedOnNewBranch = async () => {
    await until(() => spawned().length)
    const [{ cwd, opts }] = spawned()
    const next = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD')
    expect(next).not.toBe(branch)
    expect(git(cwd, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', branch))
    const note = `This lane continues on the new branch ${next}, made from ${branch}.`
    expect(opts.orchestrationNote).toContain(note)
    await until(() => toasts().includes(note))
    expect(toasts()).toContain('Resumed on a new branch')
    expect(toasts()).toContain(note)
    await until(() => rows?.some((r) => r.worktreeBranch === next))
    expect(rows.filter((r) => r.cwd === cwd).map((r) => r.worktreeBranch)).toEqual([next])
  }

  it('continues a suspended lane on a new branch, and tells the person and the lane', async () => {
    await act(async () => { (host.querySelector('[data-rail-session="s-code"]') as HTMLElement).click() })
    await act(async () => { (window as unknown as { __mockPhase: (id: string, p: object) => void }).__mockPhase('s-code', { phase: 'waiting' }) })
    await settle()
    const row = host.querySelector('[data-rail-session="s-code"]')!
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })) })
    await settle()
    await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((e) => e.textContent!.includes('Suspend'))!.click() })
    await until(() => host.querySelector('[aria-label^="Suspended"]'))
    rmSync(lane, { recursive: true })
    await act(async () => { (host.querySelector('[aria-label^="Suspended"]') as HTMLElement).click() })
    await resumedOnNewBranch()
  }, 60_000)

  it('restores a closed lane on a new branch, and tells the person and the lane', async () => {
    rmSync(lane, { recursive: true })
    await command('Resume lane-that-was-closed')
    await resumedOnNewBranch()
  }, 60_000)
})

const addSubmodule = () => {
  const sub = mkdtempSync(join(SANDBOX, 'sub-'))
  git(sub, 'init', '-q', '-b', 'main')
  writeFileSync(join(sub, 's.txt'), 'one\n')
  git(sub, 'add', '-A')
  git(sub, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'sub')
  git(lane, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sub, 'sub')
  git(lane, 'commit', '-qm', 'add sub')
}

describe('closing a lane whose only change is a new file that git is set to hide', () => {
  it('commits the file on the branch, then removes the folder', async () => {
    await closeLane(() => !existsSync(lane))
    expect(existsSync(lane)).toBe(false)
    expect(git(repo, 'show', `${branch}:only-new.txt`)).toBe('unsaved work')
    expect(git(repo, 'log', '-1', '--format=%s', branch)).toBe('WIP preserved before reaping this worktree')
  }, 60_000)

  // Review #6606 G5.
  it('keeps the folder and names the submodule and the setting that stopped the check', async () => {
    addSubmodule()
    git(join(lane, 'sub'), 'config', 'filter.x.clean', 'cat')
    await closeLane(() => toasts().includes('Kept the worktree folder'))
    expect(toasts()).toContain('It was not checked for unsaved work, because the submodule sub was not read: its git settings have "filter.x.clean"')
    expect(existsSync(join(lane, 'only-new.txt'))).toBe(true)
  }, 60_000)

  // Review #6504 W1: git vouches for each of these worktrees and cannot give a status.
  const broken: Record<string, () => void> = {
    'a damaged index': () => writeFileSync(join(gitDir(), 'index'), 'not an index'),
    'a submodule whose .git file points nowhere': () => {
      const sub = mkdtempSync(join(SANDBOX, 'sub-'))
      git(sub, 'init', '-q', '-b', 'main')
      git(sub, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'sub')
      git(lane, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sub, 'sub')
      git(lane, 'commit', '-qm', 'add sub')
      writeFileSync(join(lane, 'sub', '.git'), 'gitdir: /nowhere\n')
    },
    'a damaged worktree configuration file': () => {
      git(repo, 'config', 'extensions.worktreeConfig', 'true')
      writeFileSync(join(gitDir(), 'config.worktree'), '[broken\n')
    },
    'a setting that git status rejects': () => git(repo, 'config', 'status.showUntrackedFiles', 'sometimes'),
  }
  const gitDir = () => git(lane, 'rev-parse', '--absolute-git-dir')
  for (const [name, breakIt] of Object.entries(broken)) {
    it(`keeps the folder and the file, and says so, with ${name}`, async () => {
      breakIt()
      expect(() => git(lane, 'status')).toThrow()
      await closeLane(() => toasts().includes('Kept the worktree folder') || !existsSync(lane))
      expect(existsSync(join(lane, 'only-new.txt'))).toBe(true)
      expect(toasts()).toContain(`Kept the worktree folder for ${branch}`)
      expect(toasts()).toContain(name.startsWith('a submodule') ? 'because the submodule sub was not read: fatal: not a git repository' : 'Git did not say whether it has unsaved work.')
      // Main refuses on its own, whatever the renderer asks.
      await expect(removeWorktreeDurably(lane, repo)).rejects.toThrow(/could not say whether it has unsaved work/)
      expect(existsSync(join(lane, 'only-new.txt'))).toBe(true)
    }, 60_000)
  }

  // Review #6517 U1.
  it('keeps the folder, and says what is left, when the commit cannot take an edit inside a submodule', async () => {
    addSubmodule()
    writeFileSync(join(lane, 'sub', 's.txt'), 'edited\n')
    await closeLane(() => toasts().includes('Kept the worktree folder') || !existsSync(lane))
    expect(readFileSync(join(lane, 'sub', 's.txt'), 'utf8')).toBe('edited\n')
    expect(git(repo, 'show', `${branch}:only-new.txt`)).toBe('unsaved work')
    expect(toasts()).toContain('Not removed, because it still has 1 uncommitted change (sub).')
  }, 60_000)

  // Review #6517 U2.
  it('keeps the folder, and says so, when a submodule has a commit that is on no remote', async () => {
    addSubmodule()
    writeFileSync(join(lane, 'sub', 's.txt'), 'edited\n')
    git(join(lane, 'sub'), '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'in the submodule')
    await closeLane(() => toasts().includes('Kept the worktree folder') || !existsSync(lane))
    expect(git(join(lane, 'sub'), 'log', '-1', '--format=%s')).toBe('in the submodule')
    expect(toasts()).toContain('Not removed, because it has 1 commit in the submodule sub that is on no remote.')
  }, 60_000)

  it('keeps the folder, and says what is left, when a file is written after the commit', async () => {
    writeFileSync(join(repo, '.git', 'hooks', 'post-commit'), '#!/bin/sh\necho late > late.txt\n', { mode: 0o755 })
    await closeLane(() => toasts().includes('Kept the worktree folder') || !existsSync(lane))
    expect(existsSync(join(lane, 'late.txt'))).toBe(true)
    expect(toasts()).toContain('Not removed, because it still has 1 uncommitted change (late.txt).')
  }, 60_000)

  it('keeps the folder, and says so, when the commit fails (Review #6504 W4)', async () => {
    writeFileSync(join(repo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    await closeLane(() => toasts().includes('Kept the worktree folder') || !existsSync(lane))
    expect(existsSync(join(lane, 'only-new.txt'))).toBe(true)
    expect(toasts()).toContain('Its unsaved work could not be committed and is still in the folder.')
  }, 60_000)
})
