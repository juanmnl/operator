import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { installMockBridge } from '../../dev/mock-bridge'
import type { SavedSession } from '../shared/types'
import App from './App'

// The Diff tab in the whole app: the panel's tab, the lane on screen and its worktree, a turn that
// ends, and a panel that is closed. The tab's own rules are in components/session/lane-diff-panel.test.ts.

let host: HTMLDivElement
let root: Root
let reads: Array<[string, string | undefined]>
const saved: Record<string, unknown> = {}
const settle = (ms = 100) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click() }); await settle() }
const one = (sel: string) => host.querySelector<HTMLElement>(sel)
const lane = (name: string) => one(`[data-rail-session="${name}"]`)!
/** The panel opens on another tab in a lane where it was not used yet. */
const showDiff = async () => {
  if (!one('[data-panel-tab]')) await click([...host.querySelectorAll('button')].find((b) => b.title.startsWith('Show side panel'))!)
  await click(one('[data-panel-tab="diff"]')!)
}
const phase = async (id: string, to: string) => {
  await act(async () => { (window as unknown as { __mockPhase: (id: string, p: object) => void }).__mockPhase(id, { phase: to }) })
  await settle()
}

beforeEach(async () => {
  const g = globalThis as Record<string, unknown>
  for (const k of ['ResizeObserver', 'fetch', 'matchMedia']) saved[k] = g[k]
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  g.fetch = async () => { throw new Error('refused') }
  localStorage.clear()
  installMockBridge()
  reads = []
  const bridge = window.operator as unknown as Record<string, unknown>
  const loadSessions = window.operator.loadSessions
  // Two of the lanes have a worktree of their own.
  bridge.loadSessions = async () => (await loadSessions() as SavedSession[]).map((s) => (
    s.terminalId === 't1' || s.terminalId === 't2' ? { ...s, cwd: `/w/${s.terminalId}`, worktreeBranch: `operator/${s.terminalId}`, worktreeBase: 'main' } : s))
  // The Preview, which the panel opens on, is not what is tested here.
  bridge.sessionPorts = async () => []
  bridge.worktreeDiff = async (path: string, base?: string) => {
    reads.push([path, base])
    return {
      files: [{ path: `${path.slice(3)}.ts`, status: 'M ', added: 1, removed: 0, committed: true }],
      diff: `diff --git a/${path.slice(3)}.ts b/${path.slice(3)}.ts\n@@ -0,0 +1 @@\n+x`,
    }
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(h(App)) })
  await settle(1500)
}, 30000)
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  Object.assign(globalThis, saved)
  delete (window as { operator?: unknown }).operator
  localStorage.clear()
})

describe('the Diff tab in the app', () => {
  it('shows the changes of the lane on screen, reads again when its turn ends, and nothing once closed', async () => {
    await click(lane('s-code'))
    expect(reads).toEqual([])
    await showDiff()
    expect(reads).toEqual([['/w/t1', 'main']])
    expect(one('[data-file]')!.dataset.file).toBe('t1.ts')

    await phase('s-code', 'waiting')
    expect(reads).toHaveLength(2)

    // Another lane has its own changes.
    await click(lane('s-res'))
    await showDiff()
    expect(reads[reads.length - 1]).toEqual(['/w/t2', 'main'])
    expect(one('[data-file]')!.dataset.file).toBe('t2.ts')

    // A lane in the project folder: what is not committed there.
    await click(lane('s-op'))
    await showDiff()
    expect(reads[reads.length - 1][1]).toBeUndefined()
    expect(reads[reads.length - 1][0]).not.toMatch(/^\/w\//)
    expect(one('[data-diff-base]')!.textContent).toMatch(/^Uncommitted changes in /)

    await click(lane('s-code'))
    const n = reads.length
    await click([...host.querySelectorAll('button')].find((b) => b.title.startsWith('Hide side panel'))!)
    await phase('s-code', 'running')
    await phase('s-code', 'waiting')
    expect(reads).toHaveLength(n)
  }, 20_000)
})
