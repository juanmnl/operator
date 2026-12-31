import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, createElement as h, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { CanvasPanel } from './CanvasPanel'
import { LaneDiffPanel, POLL_MS } from './LaneDiffPanel'
import { EXPAND_ALL_MAX_LINES, PAGE_LINES } from './DiffBody'
import { READ_LIMIT_MS, createLaneDiffs, type LaneDiffs } from '../../lib/lane-diff'
import type { WorktreeDiff } from '../../../shared/types'

// WHEN the side panel's Diff tab reads the diff, what it keeps for each lane, and a large diff. The
// panel is the real one; git is not (electron/src/main/lane-diff-panel.test.ts has it real).

// Drawing a thousand rows takes seconds here when other suites run at the same time.
vi.setConfig({ testTimeout: 20_000 })

type Props = ComponentProps<typeof LaneDiffPanel>
let host: HTMLDivElement
let root: Root
let store: LaneDiffs
let reads: string[]
let focused: boolean
let answer: (path: string) => Promise<WorktreeDiff>
let props: Props

/** A diff of `n` files with `lines` added lines each. */
const diffOf = (n: number, lines = 1, name = 'f'): WorktreeDiff => {
  const names = Array.from({ length: n }, (_, i) => `src/${name}${i}.ts`)
  return {
    files: names.map((path) => ({ path, status: 'M ', added: lines, removed: 0, committed: true, uncommitted: false })),
    diff: names.map((p) => `diff --git a/${p} b/${p}\n@@ -0,0 +1,${lines} @@\n${Array.from({ length: lines }, (_, i) => `+${p} ${i}`).join('\n')}`).join('\n'),
  }
}
const render = async (over: Partial<Props> = {}, tab: 'diff' | 'preview' = 'diff') => {
  props = { ...props, ...over }
  // Keyed as DashboardView keys it.
  const diff = tab === 'diff' ? h(LaneDiffPanel, { ...props, key: `${props.lane}|${props.path}|${props.base}` }) : undefined
  await act(async () => { root.render(h(CanvasPanel, { tabs: ['preview', 'diff'], mode: tab, onSelectMode: () => {}, diff })) })
}
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const one = (sel: string) => host.querySelector<HTMLElement>(sel)
const click = (el: Element) => act(async () => { (el as HTMLElement).click() })
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent!.startsWith(text))!
const openFiles = () => [...host.querySelectorAll('[data-file] > button[aria-expanded="true"]')].map((b) => b.parentElement!.dataset.file)
const lines = () => host.querySelectorAll('[data-diff-line]').length

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 30, 14, 32))
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  focused = true
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
  reads = []
  answer = async () => diffOf(1)
  ;(window as { operator?: unknown }).operator = { worktreeDiff: (path: string) => { reads.push(path); return answer(path) } }
  store = createLaneDiffs()
  props = { lane: 'a', path: '/w/a', branch: 'operator/a', base: 'main', phase: 'waiting', visible: true, store }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  delete (window as { operator?: unknown }).operator
  delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('when the diff is read', () => {
  it('when the tab is shown, then every 15 seconds, and it shows the time of the last read', async () => {
    await render()
    expect(reads).toHaveLength(1)
    expect(one('[data-diff-time]')!.textContent).toBe('Updated 14:32')
    await pass(POLL_MS - 1)
    expect(reads).toHaveLength(1)
    await pass(1)
    expect(reads).toHaveLength(2)
    await pass(POLL_MS * 3)
    expect(reads).toHaveLength(5)
    expect(one('[data-diff-time]')!.textContent).toBe('Updated 14:33')
  })

  it('never while another tab is shown, the panel is closed or closing, or the page is hidden', async () => {
    await render()
    await render({}, 'preview')
    await render({ phase: 'running' }, 'preview')
    await render({ phase: 'waiting' }, 'preview')
    await pass(POLL_MS * 4)
    expect(reads).toHaveLength(1)
    // Sliding out: still mounted. A turn that ends then reads nothing either.
    await render({ phase: 'running' })
    expect(reads).toHaveLength(2)
    await render({ visible: false })
    await render({ phase: 'waiting' })
    await pass(POLL_MS * 4)
    expect(reads).toHaveLength(2)
    // Shown again: read at once.
    await render({ visible: true })
    expect(reads).toHaveLength(3)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    await pass(POLL_MS * 4)
    expect(reads).toHaveLength(3)
  })

  it('not by the clock while the window has no focus, and once when it comes back', async () => {
    await render()
    focused = false
    await pass(POLL_MS * 4)
    expect(reads).toHaveLength(1)
    focused = true
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(reads).toHaveLength(2)
    // Back again within 15 seconds: the diff is recent enough.
    await pass(5000)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(reads).toHaveLength(2)
    await pass(POLL_MS - 5000)
    expect(reads).toHaveLength(3)
  })

  it('when the lane finishes a turn, and not when it starts one or stops at a question', async () => {
    await render()
    await render({ phase: 'running' })
    await render({ phase: 'asking' })
    await render({ phase: 'running' })
    expect(reads).toHaveLength(1)
    answer = async () => diffOf(2)
    await render({ phase: 'waiting' })
    expect(reads).toHaveLength(2)
    expect(host.querySelectorAll('[data-file]')).toHaveLength(2)
  })

  it('on Refresh', async () => {
    await render()
    await click(button('Refresh'))
    expect(reads).toHaveLength(2)
  })

  it('one at a time: a turn that ends during a slow read is followed by one more', async () => {
    let done: Array<(d: WorktreeDiff) => void> = []
    answer = () => new Promise((r) => { done.push(r) })
    await render({ phase: 'running' })
    expect(host.textContent).toContain('Reading the changes…')
    await render({ phase: 'waiting' })
    await render({ phase: 'running' })
    await render({ phase: 'waiting' })
    await pass(POLL_MS * 2)
    expect(reads).toHaveLength(1)
    // The rest of the panel works meanwhile.
    expect([...host.querySelectorAll('[data-panel-tab]')].map((b) => (b as HTMLButtonElement).disabled)).toEqual([false, false])
    await act(async () => { done[0](diffOf(1)) })
    expect(reads).toHaveLength(2)
    expect(host.querySelectorAll('[data-file]')).toHaveLength(1)
    await pass(1000)
    expect(one('[data-diff-time]')!.textContent).toBe('Reading…')
    await act(async () => { done[1](diffOf(2)) })
    expect(one('[data-diff-time]')!.textContent).toMatch(/^Updated /)
    expect(reads).toHaveLength(2)
  })

  it('a failure is named, keeps the last diff with its time, and goes away with the next good read', async () => {
    await render()
    answer = async () => ({ files: [], diff: '', error: 'git took longer than 30 seconds' })
    await pass(POLL_MS)
    expect(one('[data-diff-note="error"]')!.textContent).toBe('The changes could not be read: git took longer than 30 seconds')
    expect(host.querySelectorAll('[data-file]')).toHaveLength(1)
    expect(one('[data-diff-time]')!.textContent).toBe('Updated 14:32')
    answer = () => Promise.reject(new Error('no answer'))
    await click(button('Refresh'))
    expect(one('[data-diff-note="error"]')!.textContent).toBe('The changes could not be read: no answer')
    answer = async () => diffOf(1)
    await pass(POLL_MS)
    expect(one('[data-diff-note="error"]')).toBeNull()
  })

  it('at the same times for a lane without a worktree, which names its folder and has no base or dots', async () => {
    const bases: unknown[] = []
    Object.assign((window as unknown as { operator: object }).operator, { homeDir: () => '/Users/jane', worktreeDiff: async (path: string, base?: string) => {
      reads.push(path); bases.push(base)
      const d = diffOf(1)
      return { ...d, root: '/Users/jane/code/shop', files: d.files.map((f) => ({ ...f, uncommitted: true })) }
    } })
    await render({ branch: undefined, path: '/Users/jane/code/shop/app', phase: 'running' })
    expect(one('[data-diff-base]')!.textContent).toBe('Uncommitted changes in shop')
    expect(one('[data-diff-base]')!.title).toBe('~/code/shop')
    expect(one('[data-diff-note="shared-folder"]')!.textContent).toBe('This lane has no worktree. Everything not committed in this folder is listed, also what other lanes or you\u00a0changed.')
    expect([one('[data-diff-note="base-missing"]'), one('[data-file-uncommitted]')]).toEqual([null, null])
    await render({ phase: 'waiting' })
    await pass(POLL_MS)
    expect(reads).toHaveLength(3)
    expect(bases).toEqual([undefined, undefined, undefined])
  })
})

describe('each lane keeps its own place', () => {
  const scroller = () => one('[data-diff-scroll]')!
  const scrollTo = (y: number) => act(async () => { scroller().scrollTop = y; scroller().dispatchEvent(new Event('scroll', { bubbles: true })) })

  it('open files and scroll position come back after a lane switch and a tab switch', async () => {
    answer = async (path) => diffOf(3, 170, path.slice(-1))
    await render()
    expect(openFiles()).toEqual([])
    await click(button('▾src/a1'))
    await scrollTo(140)
    await render({ lane: 'b', path: '/w/b' })
    expect(host.querySelector('[data-file="src/b0.ts"]')).not.toBeNull()
    expect(openFiles()).toEqual([])
    expect(scroller().scrollTop).toBe(0)
    await click(button('▾src/b2'))
    await scrollTo(60)
    await render({ lane: 'a', path: '/w/a' })
    expect(openFiles()).toEqual(['src/a1.ts'])
    expect(scroller().scrollTop).toBe(140)
    await render({}, 'preview')
    await render({ lane: 'b', path: '/w/b' })
    expect(openFiles()).toEqual(['src/b2.ts'])
    expect(scroller().scrollTop).toBe(60)
  })

  it('shows the lane\'s last diff at once, with its time, while the new one is read', async () => {
    await render()
    await render({ lane: 'b', path: '/w/b' })
    await pass(120_000)
    answer = () => new Promise(() => {})
    await render({ lane: 'a', path: '/w/a' })
    expect(host.querySelectorAll('[data-file]')).toHaveLength(1)
    expect(one('[data-diff-time]')!.textContent).toBe('Updated 14:32')
  })

  it('an answer that comes after the switch does not reach the other lane', async () => {
    const done: Record<string, (d: WorktreeDiff) => void> = {}
    answer = (path) => new Promise((r) => { done[path] = r })
    await render()
    await render({ lane: 'b', path: '/w/b' })
    await act(async () => { done['/w/a'](diffOf(1, 1, 'a')) })
    expect(host.textContent).toContain('Reading the changes…')
    await act(async () => { done['/w/b'](diffOf(1, 1, 'b')) })
    expect(host.querySelector('[data-file]')!.getAttribute('data-file')).toBe('src/b0.ts')
  })

  it('quick switches leave one read running for a lane, and one more follows it (Review #6475 L1)', async () => {
    const done: Array<{ path: string; end: (d: WorktreeDiff) => void }> = []
    answer = (path) => new Promise((end) => { done.push({ path, end }) })
    await render()
    for (const l of ['b', 'a', 'b', 'c', 'a']) await render({ lane: l, path: `/w/${l}` })
    expect(reads.sort()).toEqual(['/w/a', '/w/b', '/w/c'])
    // The read that was running may have started before the lane's last edits.
    await act(async () => { done.find((d) => d.path === '/w/a')!.end(diffOf(1, 1, 'early')) })
    expect(host.querySelector('[data-file]')!.getAttribute('data-file')).toBe('src/early0.ts')
    expect(reads.filter((r) => r === '/w/a')).toHaveLength(2)
    await act(async () => { done[done.length - 1].end(diffOf(1, 1, 'late')) })
    expect(host.querySelector('[data-file]')!.getAttribute('data-file')).toBe('src/late0.ts')
    expect(reads.filter((r) => r === '/w/a')).toHaveLength(2)
  })

  it('a lane whose base changed waits for its running read before the new one starts', async () => {
    const ends: Array<() => void> = []
    answer = () => new Promise((r) => { ends.push(() => r(diffOf(1))) })
    await render()
    await render({ base: 'develop' })
    expect(reads).toHaveLength(1)
    await act(async () => { ends[0]() })
    expect(reads).toHaveLength(2)
    expect(host.textContent).toContain('Reading the changes…')
    await act(async () => { ends[1]() })
    expect(host.querySelectorAll('[data-file]')).toHaveLength(1)
  })

  it('says when new files are not listed, and does not call the folder committed', async () => {
    const texts: string[] = []
    for (const newHidden of ['setting', 'home'] as const) {
      answer = async () => ({ files: [], diff: '', newHidden })
      await render({ lane: newHidden, branch: undefined })
      texts.push(one('[data-diff-note="new-hidden"]')!.textContent!)
      expect(one('[data-diff-note="shared-folder"]')!.textContent).toContain('Every changed file that git tracks in this folder is listed')
      expect(one('[data-diff-empty]')!.textContent).toBe('No changesNo file that git tracks has uncommitted\u00a0changes.')
    }
    expect(texts).toEqual(['New files are not listed, because git is set to hide them\u00a0here.', 'New files are not listed, because this is your home\u00a0folder.'])
  })

  it('a read that never ends is given up after 2 minutes, and its late answer replaces nothing (Review #6482 R1)', async () => {
    const ends: Array<(d: WorktreeDiff) => void> = []
    answer = (path) => path === '/w/a' ? new Promise((r) => { ends.push(r) }) : Promise.resolve(diffOf(1))
    await render()
    await render({ lane: 'b', path: '/w/b' })
    await render({ lane: 'a', path: '/w/a' })
    await pass(READ_LIMIT_MS - 1)
    expect(ends).toHaveLength(1)
    await pass(1)
    expect(one('[data-diff-note="error"]')!.textContent).toBe('The changes could not be read: the read timed out after 2 minutes')
    // It had started before the panel was shown again, so one more follows it.
    expect(ends).toHaveLength(2)
    await act(async () => { ends[1](diffOf(1, 1, 'new')) })
    expect(one('[data-diff-note="error"]')).toBeNull()
    await act(async () => { ends[0](diffOf(1, 1, 'late')) })
    expect(one('[data-file]')!.dataset.file).toBe('src/new0.ts')

    await click(button('Refresh'))
    expect(button('Refresh').disabled).toBe(true)
    await pass(READ_LIMIT_MS)
    expect(one('[data-diff-note="error"]')!.textContent).toContain('timed out')
    expect(button('Refresh').disabled).toBe(false)
    expect(one('[data-file]')!.dataset.file).toBe('src/new0.ts')
    await click(button('Refresh'))
    expect(ends).toHaveLength(4)
  })

  it('a refresh keeps what is open, also when the diff has become large', async () => {
    await render()
    expect(openFiles()).toEqual(['src/f0.ts'])
    answer = async () => diffOf(300, 3)
    await pass(POLL_MS)
    expect(host.querySelectorAll('[data-file]')).toHaveLength(300)
    expect(openFiles()).toEqual(['src/f0.ts'])
  })

  it('the store forgets closed lanes, and keeps the diffs of only the last few', () => {
    const last = { diff: diffOf(1), at: 1 }
    const view = { open: new Map(), lines: new Map(), scrollTop: 5 }
    for (const l of ['a', 'b', 'c', 'd', 'e']) { store.setLast(l, last); store.setView(l, view) }
    expect(['a', 'b', 'c', 'd', 'e'].map((l) => !!store.last(l))).toEqual([false, true, true, true, true])
    expect(store.view('a')).toBe(view)
    store.keepOnly(['a', 'e'])
    expect(['a', 'b', 'e'].map((l) => [!!store.last(l), !!store.view(l)])).toEqual([[false, true], [false, false], [true, true]])
  })
})

describe('a large diff', () => {
  it('files of a small diff start open; past 10 files or 500 lines all start closed and draw no lines', async () => {
    answer = async () => diffOf(10, 40)
    await render()
    expect(openFiles()).toHaveLength(10)
    answer = async () => diffOf(11, 1, 'many')
    await render({ lane: 'b', path: '/w/b' })
    expect([openFiles(), lines()]).toEqual([[], 0])
    answer = async () => diffOf(1, 501, 'long')
    await render({ lane: 'c', path: '/w/c' })
    expect([openFiles(), lines()]).toEqual([[], 0])
  })

  it('an open file draws 1,000 lines at a time', async () => {
    answer = async () => diffOf(1, 2100)
    await render()
    await click(button('▾src/f0'))
    expect(lines()).toBe(PAGE_LINES)
    expect(one('[data-diff-more]')!.textContent).toBe('Show 1,000 more of 1,101 lines')
    await click(one('[data-diff-more]')!)
    await click(one('[data-diff-more]')!)
    expect(lines()).toBe(2101)
    expect(one('[data-diff-more]')).toBeNull()
  })

  it('Expand all is off when it would draw too many lines at once', async () => {
    answer = async () => diffOf(EXPAND_ALL_MAX_LINES / 100, 100)
    await render()
    expect(button('Expand all').disabled).toBe(true)
    answer = async () => diffOf(20, 100)
    await render({ lane: 'b', path: '/w/b' })
    await click(button('Expand all'))
    expect(openFiles()).toHaveLength(20)
    await click(button('Collapse all'))
    expect(openFiles()).toEqual([])
  })

  it('cuts a very long line, and says how many files are not listed', async () => {
    const d = diffOf(1)
    answer = async () => ({ ...d, diff: `diff --git a/src/f0.ts b/src/f0.ts\n@@ -0,0 +1 @@\n+${'x'.repeat(900_000)}`, moreFiles: 48_000 })
    await render()
    expect(one('[data-diff-line="add"]')!.textContent).toHaveLength(1 + 2000 + '… (898,000 more characters)'.length)
    expect(host.textContent).toContain('1 of 48001 files')
    expect(one('[data-diff-more-files]')!.textContent).toBe('48,000 more changed files are not listed.')
  })

  it('a refresh that finds the same changes draws no line again', async () => {
    await render()
    const line = one('[data-diff-line="add"]')!
    line.textContent = 'left alone'
    await pass(POLL_MS)
    expect(reads).toHaveLength(2)
    expect(store.last('a')!.at).toBe(Date.now())
    expect(one('[data-diff-line="add"]')!.textContent).toBe('left alone')
  })
})
