import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { installMockBridge } from '../../dev/mock-bridge'
import type { SavedSession } from '../shared/types'
import App from './App'

// Closing a lane with a worktree, in the whole app: its unsaved work is committed before the folder is
// removed, and a git that does not say whether there is any keeps the folder.

let host: HTMLDivElement
let root: Root
let calls: string[]
let status: () => Promise<unknown>
const saved: Record<string, unknown> = {}
const settle = (ms = 100) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click() }); await settle() }

beforeEach(async () => {
  const g = globalThis as Record<string, unknown>
  for (const k of ['ResizeObserver', 'fetch', 'matchMedia']) saved[k] = g[k]
  saved.scrollIntoView = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = () => {}
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  g.fetch = async () => { throw new Error('refused') }
  localStorage.clear()
  installMockBridge()
  calls = []
  const bridge = window.operator as unknown as Record<string, unknown>
  const loadSessions = window.operator.loadSessions
  bridge.loadSessions = async () => (await loadSessions() as SavedSession[]).map((s) => (
    s.terminalId === 't1' ? { ...s, cwd: '/w/t1', sourceCwd: s.cwd, worktreeBranch: 'operator/t1', worktreeBase: 'main' } : s))
  bridge.sessionPorts = async () => []
  bridge.pendingReleases = async () => []
  bridge.worktreeStatus = () => status()
  bridge.worktreeCommit = async (path: string) => { calls.push(`commit ${path}`); return { ok: true } }
  bridge.worktreeRemove = async (path: string) => { calls.push(`remove ${path}`); return { ok: true } }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(h(App)) })
  await settle(1500)
}, 30_000)
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  const { scrollIntoView, ...globals } = saved
  Object.assign(globalThis, globals)
  Element.prototype.scrollIntoView = scrollIntoView as typeof Element.prototype.scrollIntoView
  delete (window as { operator?: unknown }).operator
  localStorage.clear()
})

/** Closes the lane from the palette, at the end of its turn. */
async function closeLane() {
  await click(host.querySelector('[data-rail-session="s-code"]')!)
  await act(async () => { (window as unknown as { __mockPhase: (id: string, p: object) => void }).__mockPhase('s-code', { phase: 'waiting' }) })
  await settle()
  calls = []
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })) })
  await settle()
  await click([...host.querySelectorAll('[data-command-palette] [data-row]')].find((r) => r.textContent!.startsWith('Close this session'))!)
  await settle(1000)
}

describe('closing a lane with a worktree', () => {
  it('commits unsaved work, then removes the folder', async () => {
    status = async () => ({ valid: true, branch: 'operator/t1', changes: 2 })
    await closeLane()
    expect(calls).toEqual(['commit /w/t1', 'remove /w/t1'])
  }, 30_000)

  it('keeps the folder, and says so, when git does not answer (Review #6495 D2)', async () => {
    status = () => Promise.reject(new Error('git took longer than 30 seconds'))
    await closeLane()
    expect(calls).toEqual([])
    // A toast binds its last words with non-breaking spaces.
    const toasts = host.querySelector('[data-toast-stack]')!.textContent!.replace(/\u00a0/g, ' ')
    expect(toasts).toContain('Kept the worktree folder for operator/t1')
    expect(toasts).toContain('Git did not say whether it has unsaved work.')
  }, 30_000)
})
