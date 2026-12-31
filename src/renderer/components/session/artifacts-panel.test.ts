import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ArtifactsPanel, resetArtifactsPanelState, seenText } from './ArtifactsPanel'
import { createLaneLinksCollector, type LaneLinksCollector } from '../../lib/lane-links-collector'
import { onPanelRequest, type PanelRequest } from '../../lib/terminal-link-card'
import type { ImageInfo, ImagePreview } from '../../../shared/image-preview'

// THE REAL ARTIFACTS TAB, held the way DashboardView holds it: one panel that is NOT remounted when
// the shown lane changes, fed by a real collector. What is checked is what the user sees and what
// each click asks the app to do.

let host: HTMLDivElement
let root: Root
let c: LaneLinksCollector
let send: (id: string, data: string) => void
let showLane: (key: string | null) => void
let files: Record<string, ImagePreview>
let previewReads: string[]
/** Where a path leads through symlinks, when not to itself. */
let realPaths: Record<string, string>
/** The folders sent with each read: undefined for a read the user asked for. */
let withins: (readonly (string | null | undefined)[] | undefined)[]
let infoReads: string[]
let opened: string[]
let systemOpened: string[]
let revealed: string[]
let copied: string[]
let requests: PanelRequest[]
let fetches: number
let inView: (el: Element, on: boolean) => void
let timers: (() => void)[]
const saved: Record<string, unknown> = {}

const png = (name: string, width: number, height: number, bytes: number, mtimeMs = 1000): ImagePreview => ({ ok: true, name, bytes, dataUrl: `data:image/png;base64,${name}`, width, height, mtimeMs })
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)]
const rows = () => $$('[data-link-row]')
const text = (el: Element | null | undefined, sel: string) => el?.querySelector(sel)?.textContent ?? ''
const firsts = () => rows().map((r) => text(r, '[data-link-first]'))
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      const due = timers; timers = []
      for (const fn of due) fn()
      await Promise.resolve(); await Promise.resolve()
    })
  }
}
const print = async (terminalId: string, data: string) => { send(terminalId, data); await settle() }
const click = async (el: Element | null | undefined, init: MouseEventInit = {}) => {
  await act(async () => { el?.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init })) })
  await settle()
}

function Harness() {
  const [lane, setLane] = useState<string | null>('a')
  showLane = setLane
  return h(ArtifactsPanel, {
    laneKey: lane,
    folders: lane === 'b' ? ['/Users/me/other'] : ['/Users/me/proj', '/Users/me/src/proj'],
    collector: c,
    shrink: async (dataUrl: string) => `thumb:${dataUrl}`,
    api: {
      // As main: with `within`, what the path resolves to must be in one of the folders.
      imagePreview: async (path: string, within?: readonly (string | null | undefined)[]): Promise<ImagePreview> => {
        withins.push(within)
        const real = realPaths[path] ?? path
        if (within && !within.some((f) => !!f && real.startsWith(`${f}/`)) && !real.startsWith('/tmp/') && !real.startsWith('/private/tmp/') && !/^(\/private)?\/var\/folders\//.test(real)) return { ok: false, reason: 'outside', name: path.split('/').pop()! }
        previewReads.push(path)
        return files[path] ?? { ok: false, reason: 'not-found', name: path.split('/').pop()! }
      },
      imageInfo: async (path: string): Promise<ImageInfo> => { const f = files[path]; infoReads.push(path); return f ? (f.ok ? { ok: true, name: f.name, bytes: f.bytes, mtimeMs: f.mtimeMs } : f) : { ok: false, reason: 'not-found', name: '' } },
      imageOpenSystem: async (path: string) => { systemOpened.push(path); return true },
      openExternal: (url: string) => { opened.push(url) },
      revealPath: async (path: string) => { revealed.push(path) },
    },
  })
}

beforeEach(async () => {
  const g = globalThis as Record<string, unknown>
  g.IS_REACT_ACT_ENVIRONMENT = true
  resetArtifactsPanelState()
  files = {}; previewReads = []; realPaths = {}; withins = []; infoReads = []; opened = []; systemOpened = []; revealed = []; copied = []; requests = []; timers = []; fetches = 0
  // Rows are out of view until the test says otherwise.
  const watching = new Map<Element, (entries: unknown[]) => void>()
  saved.IntersectionObserver = g.IntersectionObserver
  g.IntersectionObserver = class {
    constructor(private cb: (entries: unknown[]) => void) {}
    observe(el: Element) { watching.set(el, this.cb) }
    unobserve(el: Element) { watching.delete(el) }
    disconnect() {}
  }
  inView = (el, on) => watching.get(el)?.([{ target: el, isIntersecting: on }])
  saved.fetch = g.fetch
  g.fetch = () => { fetches++; return Promise.reject(new Error('no network in this test')) }
  saved.clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => { copied.push(t) } } })
  onPanelRequest((r) => { requests.push(r) })

  c = createLaneLinksCollector({ now: () => new Date(2026, 11, 30, 14, 32, 5).getTime(), defer: (fn) => { timers.push(fn) }, cols: () => 80, elapsed: () => 0 })
  c.start({ onTerminalData: (cb) => { send = cb; return () => {} } })
  c.setLanes([{ key: 'a', terminalId: 't1', cwd: '/Users/me/proj' }, { key: 'b', terminalId: 't2', cwd: '/Users/me/other' }])
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(h(Harness)) })
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  const g = globalThis as Record<string, unknown>
  g.IntersectionObserver = saved.IntersectionObserver
  g.fetch = saved.fetch
  if (saved.clipboard) Object.defineProperty(navigator, 'clipboard', saved.clipboard as PropertyDescriptor)
  else delete (navigator as unknown as Record<string, unknown>).clipboard
})

describe('the list', () => {
  it('says what will appear while the lane has printed nothing', () => {
    expect(rows()).toHaveLength(0)
    expect(text(host, '[data-artifacts-empty]')).toContain('No artifacts\u00a0yet')
    expect(text(host, '[data-artifacts-empty]')).toContain('Image paths and web addresses that this lane’s terminal prints are listed\u00a0here.')
    expect(host.textContent).not.toMatch(/session/i)
  })

  it('lists images and links newest first, told apart, with counts on the filters', async () => {
    await print('t1', '[image] /tmp/shots/Screen Shot (2).png (77.5KB)\r\nLocal: http://localhost:5173/admin?x=1\r\nDocs: https://example.com/guide/start.\r\n')
    expect(rows().map((r) => r.dataset.linkRow)).toEqual(['link', 'link', 'image'])
    expect(firsts()).toEqual(['example.com', 'localhost:5173', 'Screen Shot (2).png'])
    expect(rows().map((r) => text(r, '[data-link-second]'))).toEqual(['/guide/start', '/admin?x=1', '/tmp/shots'])
    expect(text(rows()[0], '[data-link-third]')).toBe(`Opens in the browser · ${seenText(new Date(2026, 11, 30, 14, 32, 5).getTime(), new Date(2026, 11, 30, 15, 0).getTime())}`)
    expect(text(rows()[1], '[data-link-third]')).toContain('Opens in the Preview')
    expect($$('[data-artifacts-filter]').map((b) => b.textContent)).toEqual(['All 3', 'Images 1', 'Links 2'])
  })

  it('filters to images or to links, and says so when a filter has nothing', async () => {
    await print('t1', 'https://example.com/a\r\n/tmp/shots/a.png\r\n')
    await click(host.querySelector('[data-artifacts-filter="image"]'))
    expect(firsts()).toEqual(['a.png'])
    expect(host.querySelector('[data-artifacts-filter="image"]')?.getAttribute('aria-pressed')).toBe('true')
    await click(host.querySelector('[data-artifacts-filter="link"]'))
    expect(firsts()).toEqual(['example.com'])
    await showLane('b')
    await settle()
    await print('t2', 'https://example.com/only-links\r\n')
    await click(host.querySelector('[data-artifacts-filter="image"]'))
    expect(text(host, '[data-artifacts-empty]')).toContain('No images\u00a0yet')
  })

  it('a repeat moves the item up and is still one row', async () => {
    await print('t1', '/tmp/shots/a.png (1KB)\r\nhttps://example.com/b\r\n')
    await print('t1', '[image] /tmp/shots/a.png (2.5KB)\r\n')
    expect(firsts()).toEqual(['a.png', 'example.com'])
  })
})

describe('one panel for every lane', () => {
  it('shows each lane its own items and keeps each lane its own filter', async () => {
    await print('t1', 'https://example.com/lane-a\r\n/tmp/shots/a.png\r\n')
    await print('t2', 'http://localhost:3000/lane-b\r\n')
    await click(host.querySelector('[data-artifacts-filter="image"]'))
    expect(firsts()).toEqual(['a.png'])
    const panel = host.querySelector('[data-artifacts-panel]')
    await act(async () => { showLane('b') })
    // The same panel element: it was not remounted.
    expect(host.querySelector('[data-artifacts-panel]')).toBe(panel)
    expect(host.querySelector('[data-artifacts-filter="all"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(firsts()).toEqual(['localhost:3000'])
    await act(async () => { showLane('a') })
    expect(host.querySelector('[data-artifacts-filter="image"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(firsts()).toEqual(['a.png'])
  })

  it('a lane that is closed has an empty list', async () => {
    await print('t1', 'https://example.com/lane-a\r\n')
    c.setLanes([{ key: 'b', terminalId: 't2', cwd: '/Users/me/other' }])
    await settle()
    expect(rows()).toHaveLength(0)
  })

  it('a relative image path is shown under the folder of the lane that printed it', async () => {
    await print('t1', 'wrote dev/shots/01.png\r\n')
    await print('t2', 'wrote dev/shots/01.png\r\n')
    expect(rows()[0].dataset.linkKey).toBe('image:/Users/me/proj/dev/shots/01.png')
    await act(async () => { showLane('b') })
    expect(rows()[0].dataset.linkKey).toBe('image:/Users/me/other/dev/shots/01.png')
  })
})

describe('image rows', () => {
  it('read the file only when the row is in view, then show a thumbnail, pixel size and file size', async () => {
    files['/tmp/shots/a.png'] = png('a.png', 1280, 800, 154_829)
    files['/tmp/shots/b.png'] = png('b.png', 640, 480, 2048)
    await print('t1', '/tmp/shots/a.png\r\n/tmp/shots/b.png\r\nhttps://example.com/x\r\n')
    expect(previewReads).toEqual([])
    const a = rows().find((r) => text(r, '[data-link-first]') === 'a.png')!
    await act(async () => { inView(a, true) })
    await settle()
    expect(previewReads).toEqual(['/tmp/shots/a.png'])
    expect(a.querySelector('img')?.getAttribute('src')).toBe('thumb:data:image/png;base64,a.png')
    expect(text(a, '[data-link-third]')).toMatch(/^1280 × 800 · 151\.2 KB · /)
    // The other image was never in view and was never read.
    expect(rows().find((r) => text(r, '[data-link-first]') === 'b.png')!.querySelector('img')).toBeNull()
  })

  it('show a missing file and a refused file as such, and keep the row', async () => {
    files['/tmp/shots/huge.png'] = { ok: false, reason: 'too-large', name: 'huge.png', bytes: 30 * 1024 * 1024, limit: 20 * 1024 * 1024 }
    await print('t1', '/tmp/shots/gone.png\r\n/tmp/shots/huge.png\r\n')
    for (const r of rows()) await act(async () => { inView(r, true) })
    await settle()
    const [huge, gone] = rows()
    expect(text(huge, '[data-link-third]')).toMatch(/^Too large to preview \(limit 20.0 MB\) · /)
    expect(text(gone, '[data-link-third]')).toMatch(/^File not found · /)
    expect(rows().map((r) => r.dataset.linkState)).toEqual(['unavailable', 'unavailable'])
    expect(host.querySelector('img')).toBeNull()
  })

  it('read a file again when its path is printed again later, not on every repaint', async () => {
    let clock = new Date(2026, 11, 30, 14, 32, 5).getTime()
    c = createLaneLinksCollector({ now: () => clock, defer: (fn) => { timers.push(fn) }, cols: () => 80, elapsed: () => 0 })
    c.start({ onTerminalData: (cb) => { send = cb; return () => {} } })
    c.setLanes([{ key: 'a', terminalId: 't1', cwd: '/w' }])
    await act(async () => { root.render(h(Harness)) })
    await print('t1', '/tmp/shots/late.png\r\n')
    await act(async () => { inView(rows()[0], true) })
    await settle()
    expect(text(rows()[0], '[data-link-third]')).toMatch(/^File not found/)
    for (let i = 0; i < 20; i++) { clock += 100; await print('t1', '/tmp/shots/late.png\r\n') }
    expect(previewReads).toHaveLength(1)
    files['/tmp/shots/late.png'] = png('late.png', 10, 10, 100)
    clock += 60_000
    await print('t1', '/tmp/shots/late.png\r\n')
    expect(previewReads).toHaveLength(2)
    expect(text(rows()[0], '[data-link-third]')).toMatch(/^10 × 10 · 100 B/)
  })
})

describe('an image printed again and again (Review #6449)', () => {
  it('is read again only when its size or modified time has changed', async () => {
    let clock = new Date(2026, 11, 30, 14, 32, 5).getTime()
    c = createLaneLinksCollector({ now: () => clock, defer: (fn) => { timers.push(fn) }, cols: () => 80, elapsed: () => 0 })
    c.start({ onTerminalData: (cb) => { send = cb; return () => {} } })
    c.setLanes([{ key: 'a', terminalId: 't1', cwd: '/w' }])
    await act(async () => { root.render(h(Harness)) })
    files['/tmp/shots/big.png'] = png('big.png', 4000, 3000, 19_000_000, 5000)
    await print('t1', '/tmp/shots/big.png\r\n')
    await act(async () => { inView(rows()[0], true) })
    await settle()
    expect(previewReads).toHaveLength(1)
    // Ten repaints, a minute apart (the list hears of a repeat of its newest item once a
    // minute): the file is looked at each time and never read.
    for (let i = 0; i < 10; i++) { clock += 61_000; await print('t1', '/tmp/shots/big.png\r\n') }
    expect(previewReads).toHaveLength(1)
    expect(infoReads).toHaveLength(10)
    // Written again: read again, and the row shows the new size.
    files['/tmp/shots/big.png'] = png('big.png', 800, 600, 2048, 9000)
    clock += 61_000
    await print('t1', '/tmp/shots/big.png\r\n')
    expect(previewReads).toHaveLength(2)
    expect(text(rows()[0], '[data-link-third]')).toMatch(/^800 × 600 · 2\.0 KB/)
  })
})

describe('a file outside the lane\'s folders (Review #6449 K5)', () => {
  const show = async () => { for (const r of rows()) await act(async () => { inView(r, true) }); await settle() }
  const row = (first: string) => rows().find((r) => text(r, '[data-link-first]') === first)!

  it('is not read when its row comes into view: the row offers "Show preview"', async () => {
    files['/Users/me/Documents/tax.png'] = png('tax.png', 10, 10, 100)
    files['/Users/me/.ssh/key.png'] = png('key.png', 10, 10, 100)
    // An absolute path elsewhere, and a relative one that climbs out of the lane's folder.
    await print('t1', '/Users/me/Documents/tax.png\r\n../.ssh/key.png\r\n')
    expect(row('key.png').dataset.linkKey).toBe('image:/Users/me/.ssh/key.png')
    await show()
    expect(previewReads).toEqual([])
    expect(text(row('tax.png'), '[data-link-third]')).toMatch(/^Not read: outside this lane’s\u00a0folder · /)
    const control = row('tax.png').querySelector<HTMLElement>('[data-link-show-preview]')!
    expect(control.tagName).toBe('BUTTON')
    expect(control.getAttribute('aria-label')).toBe('Show preview')
    // Asked for: that file is read, and only that one.
    await click(control)
    expect(previewReads).toEqual(['/Users/me/Documents/tax.png'])
    expect(row('tax.png').querySelector('img')?.getAttribute('src')).toBe('thumb:data:image/png;base64,tax.png')
    expect(row('tax.png').querySelector('[data-link-show-preview]')).toBeNull()
    expect(row('key.png').querySelector('[data-link-show-preview]')).not.toBeNull()
  })

  it('a file in the lane\'s worktree, its project folder or a temporary folder is read without asking', async () => {
    const inside = ['/Users/me/proj/dev/a.png', '/Users/me/src/proj/b.png', '/tmp/c.png', '/private/tmp/x/d.png', '/var/folders/zz/T/e.png', '/private/var/folders/zz/T/f.png']
    for (const p of inside) files[p] = png(p.split('/').pop()!, 10, 10, 100)
    await print('t1', inside.map((p) => `${p}\r\n`).join(''))
    await show()
    expect([...previewReads].sort()).toEqual([...inside].sort())
    expect(host.querySelector('[data-link-show-preview]')).toBeNull()
  })

  // Review #6460 S2: the path's text is inside the lane's folder, and it is a link to a file
  // elsewhere. Main resolves it and refuses; the row then asks, like any file outside.
  it('a link inside the lane\'s folder that leads outside is not read until asked for', async () => {
    files['/Users/me/proj/shots/link.png'] = png('link.png', 10, 10, 100)
    realPaths['/Users/me/proj/shots/link.png'] = '/Users/me/Documents/tax.png'
    await print('t1', '/Users/me/proj/shots/link.png\r\n')
    await show()
    // Sent to main with the lane's folders, and refused there: the file was not opened.
    expect(withins).toEqual([['/Users/me/proj', '/Users/me/src/proj']])
    expect(previewReads).toEqual([])
    expect(text(row('link.png'), '[data-link-third]')).toMatch(/^Not read: outside this lane’s\u00a0folder · /)
    expect(row('link.png').dataset.linkState).toBeUndefined()
    await click(row('link.png').querySelector('[data-link-show-preview]'))
    // Asked for: read with no folders named.
    expect(withins[withins.length - 1]).toBeUndefined()
    expect(previewReads).toEqual(['/Users/me/proj/shots/link.png'])
    expect(row('link.png').querySelector('img')).not.toBeNull()
  })

  // Review #6460, nit: the cache of thumbnails was by path alone.
  it('a thumbnail read for one lane is not shown in a lane where the file is outside', async () => {
    files['/Users/me/proj/dev/a.png'] = png('a.png', 10, 10, 100)
    await print('t1', '/Users/me/proj/dev/a.png\r\n')
    await print('t2', '/Users/me/proj/dev/a.png\r\n')
    await show()
    expect(row('a.png').querySelector('img')).not.toBeNull()
    await act(async () => { showLane('b') })
    await show()
    expect(row('a.png').querySelector('img')).toBeNull()
    expect(row('a.png').querySelector('[data-link-show-preview]')).not.toBeNull()
    expect(previewReads).toHaveLength(1)
    // Asking in lane b reads it for lane b, and lane a's row is as it was.
    await click(row('a.png').querySelector('[data-link-show-preview]'))
    expect(previewReads).toHaveLength(2)
    await act(async () => { showLane('a') })
    expect(row('a.png').querySelector('img')).not.toBeNull()
    // And a press in lane a's list does not carry to lane b: covered by the keys being per lane.
  })

  it('which folders count follows the shown lane', async () => {
    files['/Users/me/proj/dev/a.png'] = png('a.png', 10, 10, 100)
    await print('t2', '/Users/me/proj/dev/a.png\r\n')
    await act(async () => { showLane('b') })
    await show()
    // Lane b's folder is /Users/me/other: lane a's file is outside it.
    expect(previewReads).toEqual([])
    expect(host.querySelector('[data-link-show-preview]')).not.toBeNull()
  })
})

describe('a click does what it does in the terminal', () => {
  beforeEach(async () => {
    files['/tmp/shots/a.png'] = png('a.png', 10, 10, 100)
    await print('t1', '/tmp/shots/a.png\r\nhttp://localhost:5173/admin\r\nhttps://example.com/docs\r\n')
  })
  const row = (first: string) => rows().find((r) => text(r, '[data-link-first]') === first)!

  it('an image opens in the Image tab, a localhost address in the Preview, another address in the browser', async () => {
    await click(row('a.png').querySelector('[data-link-open]'))
    await click(row('localhost:5173').querySelector('[data-link-open]'))
    await click(row('example.com').querySelector('[data-link-open]'))
    // `from: 'list'`: closing the image or leaving the visit goes back to this list.
    expect(requests).toEqual([{ kind: 'image', path: '/tmp/shots/a.png', from: 'list' }, { kind: 'preview', url: 'http://localhost:5173/admin', from: 'list' }])
    expect(opened).toEqual(['https://example.com/docs'])
  })

  it('⌘-click hands each to the system', async () => {
    await click(row('a.png').querySelector('[data-link-open]'), { metaKey: true })
    await click(row('localhost:5173').querySelector('[data-link-open]'), { metaKey: true })
    expect(requests).toEqual([])
    expect(systemOpened).toEqual(['/tmp/shots/a.png'])
    expect(opened).toEqual(['http://localhost:5173/admin'])
  })

  it('an image that is gone opens nothing and the row says so', async () => {
    delete files['/tmp/shots/a.png']
    await click(row('a.png').querySelector('[data-link-open]'))
    expect(requests).toEqual([])
    expect(text(row('a.png'), '[data-link-third]')).toMatch(/^File not found/)
  })

  it('copies the path or the address, and reveals a file in Finder', async () => {
    await click(row('a.png').querySelector('[data-link-copy]'))
    await click(row('example.com').querySelector('[data-link-copy]'))
    await click(row('a.png').querySelector('[data-link-reveal]'))
    expect(copied).toEqual(['/tmp/shots/a.png', 'https://example.com/docs'])
    expect(revealed).toEqual(['/tmp/shots/a.png'])
    expect(row('example.com').querySelector('[data-link-reveal]')).toBeNull()
  })

  it('every control is a button, and Down and Up move between rows', async () => {
    const opens = $$('[data-link-open]')
    expect(opens.every((b) => b.tagName === 'BUTTON')).toBe(true)
    expect($$('[data-link-copy], [data-link-reveal], [data-artifacts-filter]').every((b) => b.tagName === 'BUTTON' && !!b.getAttribute('aria-label'))).toBe(true)
    opens[0].focus()
    await act(async () => { opens[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(document.activeElement).toBe(opens[1])
    await act(async () => { opens[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })) })
    expect(document.activeElement).toBe(opens[0])
  })
})

describe('what the list does not do', () => {
  it('fetches nothing from the network and draws no remote picture for a web address', async () => {
    await print('t1', 'https://example.com/a.png?x=1 https://cdn.example.com/logo.svg http://localhost:3000/\r\n')
    for (const r of rows()) await act(async () => { inView(r, true) })
    await settle()
    expect(fetches).toBe(0)
    expect(previewReads).toEqual([])
    expect(host.querySelector('img')).toBeNull()
    expect(host.innerHTML).not.toMatch(/src="https?:/)
  })

  it('says when older items may be missing and when items were dropped', async () => {
    c = createLaneLinksCollector({ now: () => 1, defer: (fn) => { timers.push(fn) }, cols: () => 80, elapsed: () => 0 })
    c.start({
      onTerminalData: (cb) => { send = cb; return () => {} },
      terminalKeptOutput: async () => ({ data: btoa('https://example.com/old\n'), trimmed: true }),
    })
    c.setLanes([{ key: 'a', terminalId: 't1', cwd: '/w' }])
    await act(async () => { root.render(h(Harness)) })
    await settle()
    expect(text(host, '[data-artifacts-notes]')).toContain('Older artifacts may be missing')
    expect(firsts()).toEqual(['example.com'])
    expect(text(rows()[0], '[data-link-third]')).toBe('Opens in the browser · earlier')
    await print('t1', Array.from({ length: 510 }, (_, i) => `https://example.com/${i}\r\n`).join(''))
    expect(text(host, '[data-artifacts-notes]')).toContain('Showing the latest 500. 11 older artifacts were\u00a0dropped.')
    expect(rows()).toHaveLength(500)
    // 500 rows are rendered: about 2.5 s alone, and past 5 s when other suites run beside it.
  }, 20_000)
})
