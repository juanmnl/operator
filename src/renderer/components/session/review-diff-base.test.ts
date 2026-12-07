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
