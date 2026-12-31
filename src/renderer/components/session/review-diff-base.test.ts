import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { DiffPanel } from './DiffPanel'
import type { WorktreeDiff } from '../../../shared/types'

// REVIEW SHOWS COMMITTED WORK (2026-12-07). It called `worktreeDiff(path)` with no base, which
// diffs against HEAD, and lanes commit before they release a worktree, so a finished lane read as
// "0 files". It now passes the lane's base branch. The fake bridge answers like the real one:
// against HEAD a fully committed worktree has nothing; against the base it has the lane's files.

let host: HTMLDivElement
let root: Root
const saved: Record<string, unknown> = {}
const calls: Array<{ path: string; base?: string }> = []

const committed: WorktreeDiff = {
  branch: 'operator/abc123',
  files: [{ path: 'src/feature.ts', status: 'M ', added: 12, removed: 0 }],
  diff: 'diff --git a/src/feature.ts b/src/feature.ts\n--- a/src/feature.ts\n+++ b/src/feature.ts\n@@ -0,0 +1,1 @@\n+export const x = 1\n',
} as WorktreeDiff

beforeEach(() => {
  const g = globalThis as Record<string, unknown>
  saved.IS_REACT_ACT_ENVIRONMENT = g.IS_REACT_ACT_ENVIRONMENT
  saved.operator = (window as unknown as { operator?: unknown }).operator
  g.IS_REACT_ACT_ENVIRONMENT = true
  calls.length = 0
  ;(window as unknown as { operator: unknown }).operator = {
    worktreeDiff: async (path: string, base?: string) => {
      calls.push({ path, base })
      if (base === 'renamed-away') return { branch: committed.branch, files: [], diff: '', baseMissing: true }
      return base ? committed : { branch: committed.branch, files: [], diff: '' }
    },
    // Everything is committed: nothing left in `git status`.
    worktreeStatus: async () => ({ valid: true, branch: committed.branch, changes: 0 }),
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  const g = globalThis as Record<string, unknown>
  g.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT
  ;(window as unknown as { operator: unknown }).operator = saved.operator
})

const render = async (baseBranch?: string) => {
  await act(async () => {
    root.render(h(DiffPanel, {
      worktreePath: '/tmp/wt', branch: 'operator/abc123', baseBranch, sourceRoot: '/tmp/repo', onClose: () => {},
    }))
  })
  // The diff and status promises resolve after the first render.
  await act(async () => { await Promise.resolve() })
}

describe('Review on a worktree whose changes are all committed', () => {
  it('diffs against the lane\'s base branch and lists the committed files', async () => {
    await render('main')
    expect(calls).toEqual([{ path: '/tmp/wt', base: 'main' }])
    expect(host.querySelector('[data-file="src/feature.ts"]')).not.toBeNull()
    expect(host.textContent).toContain('1 file')
  })

  it('offers no commit when nothing is uncommitted, and still offers the merge', async () => {
    await render('main')
    const buttons = [...host.querySelectorAll('button')]
    const commit = buttons.find((b) => b.textContent === 'Commit')!
    const merge = buttons.find((b) => b.textContent?.startsWith('Merge'))!
    expect(commit.disabled).toBe(true)
    expect(merge.disabled).toBe(false)
  })
})

describe('Review when the lane\'s base branch cannot be found (Review M4)', () => {
  // merge-base failed (base renamed or deleted, unrelated history) and main fell back to HEAD. A
  // fully committed lane then shows "0 files" with Merge enabled, which is the symptom the base
  // diff fixed. The panel names the missing base instead.
  it('says the base was not found and that only uncommitted changes show', async () => {
    await render('renamed-away')
    const note = host.querySelector('[data-base-missing]')
    expect(note?.textContent).toBe('Base renamed-away not found: showing uncommitted changes only')
  })

  it('says nothing when the base resolves', async () => {
    await render('main')
    expect(host.querySelector('[data-base-missing]')).toBeNull()
  })
})

describe('Review when the diff cannot be read (Review #6475 M2)', () => {
  const answerWith = (worktreeDiff: () => Promise<WorktreeDiff>) => Object.assign((window as unknown as { operator: object }).operator, { worktreeDiff })
  const says = () => host.textContent!

  it('names the error and does not say "No changes" or "0 files"; Merge stays', async () => {
    for (const failing of [async () => ({ files: [], diff: '', error: 'git took longer than 30 seconds' }), () => Promise.reject(new Error('git took longer than 30 seconds'))]) {
      act(() => root.unmount())
      root = createRoot(host)
      answerWith(failing)
      await render('main')
      expect(host.querySelector('[data-read-error]')?.textContent).toBe('The changes could not be read: git took longer than 30 seconds')
      expect(says()).not.toMatch(/No changes|0 files|oading/)
      expect([...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Merge'))!.disabled).toBe(false)
    }
  })

  it('shows the failure of the diff while the status has not answered, and does not say "Nothing to commit" (Review #6495 D2)', async () => {
    let fail = (_e: Error) => {}
    answerWith(async () => ({ files: [], diff: '', error: 'git took longer than 30 seconds' }))
    Object.assign((window as unknown as { operator: object }).operator, { worktreeStatus: () => new Promise((_, reject) => { fail = reject }) })
    await render('main')
    const field = () => host.querySelector('input')!.placeholder
    expect(host.querySelector('[data-read-error]')?.textContent).toBe('The changes could not be read: git took longer than 30 seconds')
    expect(says()).not.toMatch(/oading/)
    expect(field()).toBe('Reading what is not committed…')
    await act(async () => { fail(new Error('git took longer than 30 seconds')) })
    expect(field()).toBe('Git did not say what is not committed')
    expect([...host.querySelectorAll('button')].find((b) => b.textContent === 'Commit')!.disabled).toBe(true)
  })

  it('names a missing repository, and offers nothing to do with it', async () => {
    answerWith(async () => ({ files: [], diff: '', noRepo: true }))
    await render('main')
    expect(host.querySelector('[data-no-repo]')?.textContent).toBe('This lane’s folder is not in a git\u00a0repository.')
    expect(says()).not.toMatch(/No changes|0 files|oading|Merge|Commit/)
  })

  it('says why nothing is listed when a committed change was taken back, or when new files are hidden', async () => {
    answerWith(async () => ({ files: [], diff: '', changedBack: 2, newHidden: 'setting' }))
    await render('main')
    expect(host.querySelector('[data-changed-back]')?.textContent).toBe('Committed changes to 2 files were taken back, and that is not committed\u00a0yet.')
    expect(host.querySelector('[data-new-hidden]')?.textContent).toBe('New files are not listed, because git is set to hide them\u00a0here. A commit adds them\u00a0too.')
  })

  it('the header counts the same files as the bar', async () => {
    answerWith(async () => ({ ...committed, moreFiles: 29_001 }))
    await render('main')
    expect(says().match(/1 of 29002 files/g)).toHaveLength(2)
  })

  it('the Discard confirmation counts the uncommitted files again when it opens (Review #6517 U5)', async () => {
    await render('main')
    Object.assign((window as unknown as { operator: object }).operator, { worktreeStatus: async (_: string, withInside?: boolean) => ({ valid: true, changes: 2, ...(withInside ? { inside: { unchecked: 'cannot read /w/x' } } : {}) }) })
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'Discard')!.click() })
    expect(says()).toContain('Also lost: 2 uncommitted files. Operator could not check whether another checkout is inside it (cannot read /w/x)')
  })
})
