import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { IBuffer } from '@xterm/xterm'
import {
  attachLinkCard, closeLinkCard, getOpenLinkCard, onPanelRequest, openLink, resetLinkCardForTest, setLinkCardRect,
  type LinkCardAttachment, type LinkCardTerminal, type PanelRequest,
} from './terminal-link-card'
import { HOVER_REST_MS } from './hover-card-machine'
import { hoverCardStore } from './use-hover-card'
import type { TerminalMetrics } from './terminal-links'

// THE WIRING, with the real store and the real document listeners: a card that is open must
// close on each of the five things that take the link away from the pointer. A reducer test
// cannot show that a path reaches no listener, which is how hover cards stuck before.

/** A terminal with one screen of text and the three events the card listens to. */
function fakeTerminal(lines: string[]) {
  const listeners = { scroll: [] as (() => void)[], write: [] as (() => void)[], resize: [] as (() => void)[] }
  const on = (list: (() => void)[]) => (l: () => void) => {
    list.push(l)
    return { dispose: () => { list.splice(list.indexOf(l), 1) } }
  }
  const state = { lines, viewportY: 0 }
  const buffer = {
    get viewportY() { return state.viewportY },
    getNullCell: () => ({}),
    getLine: (y: number) => {
      const text = state.lines[y]
      if (text === undefined) return undefined
      return {
        isWrapped: false,
        length: text.length,
        getCell: (x: number) => ({ getChars: () => text[x] ?? '', getWidth: () => 1 }),
        translateToString: () => text.trimEnd(),
      }
    },
  } as unknown as IBuffer
  const term: LinkCardTerminal = {
    buffer: { active: buffer },
    onScroll: on(listeners.scroll),
    onWriteParsed: on(listeners.write),
    onResize: on(listeners.resize),
  }
  return { term, state, fire: (k: keyof typeof listeners) => { for (const l of [...listeners[k]]) l() }, listeners }
}

const METRICS: TerminalMetrics = { cell: { width: 10, height: 20 }, origin: { left: 0, top: 0 }, cols: 60, rows: 10, viewportY: 0 }
const LINE = '[image] /tmp/shot.png (151.2KB)'
// The link covers columns 8..20 of row 1: x 80..210, y 20..40.
const ON_LINK = { clientX: 120, clientY: 30 }

const move = (x: number, y: number) => document.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true }))

let fake: ReturnType<typeof fakeTerminal>
let pane: LinkCardAttachment

/** Hover the image link and wait out the rest delay: the card is open. */
function openCard() {
  pane.hover(ON_LINK, '/tmp/shot.png')
  vi.advanceTimersByTime(HOVER_REST_MS)
  expect(getOpenLinkCard()?.uri).toBe('/tmp/shot.png')
}

beforeEach(() => {
  vi.useFakeTimers()
  resetLinkCardForTest()
  move(0, 0) // a real pointer move: the pointer is in the window
  fake = fakeTerminal(['$ claude', LINE, 'more output'])
  pane = attachLinkCard(fake.term, 'term-1', () => ({ ...METRICS, viewportY: fake.state.viewportY }))
})
afterEach(() => {
  pane.dispose()
  resetLinkCardForTest()
  vi.useRealTimers()
})

describe('opening', () => {
  it('opens after the pointer has rested on the link, not before', () => {
    pane.hover(ON_LINK, '/tmp/shot.png')
    vi.advanceTimersByTime(HOVER_REST_MS - 1)
    expect(getOpenLinkCard()).toBeNull()
    vi.advanceTimersByTime(1)
    const card = getOpenLinkCard()!
    expect(card.target).toEqual({ kind: 'image', path: '/tmp/shot.png' })
    expect(card.terminalId).toBe('term-1')
    // Found from the text under the pointer when xterm gave no range.
    expect(card.rects).toEqual([{ left: 80, right: 210, top: 20, bottom: 40 }])
  })

  it('uses the range xterm gives', () => {
    pane.hover(ON_LINK, 'http://localhost:5173/', { start: { x: 3, y: 2 }, end: { x: 9, y: 2 } })
    vi.advanceTimersByTime(HOVER_REST_MS)
    expect(getOpenLinkCard()?.rects).toEqual([{ left: 20, right: 90, top: 20, bottom: 40 }])
    expect(getOpenLinkCard()?.target.kind).toBe('local-url')
  })

  it('shows no card for a link it has nothing to say about', () => {
    pane.hover(ON_LINK, 'mailto:a@b.co', { start: { x: 3, y: 2 }, end: { x: 9, y: 2 } })
    vi.advanceTimersByTime(HOVER_REST_MS)
    expect(getOpenLinkCard()).toBeNull()
  })

  it('a link reported again while its card waits or shows is not a new arrival', () => {
    pane.hover(ON_LINK, '/tmp/shot.png')
    vi.advanceTimersByTime(HOVER_REST_MS - 10)
    pane.hover(ON_LINK, '/tmp/shot.png') // xterm re-reports after a repaint
    vi.advanceTimersByTime(10)
    const card = getOpenLinkCard()
    expect(card).not.toBeNull()
    pane.hover(ON_LINK, '/tmp/shot.png')
    expect(getOpenLinkCard()).toBe(card)
  })

  it('is the one card in the app: it shares the sidebar cards store', () => {
    openCard()
    hoverCardStore.dispatch({ type: 'enter', id: 'orb:some-lane', now: 0 })
    expect(getOpenLinkCard()).toBeNull()
  })
})

describe('the card closes on each of the five triggers', () => {
  it('1. mouse leave: a pointer move off the link', () => {
    openCard()
    move(125, 32) // still on the link
    expect(getOpenLinkCard()).not.toBeNull()
    move(125, 70) // two rows down
    expect(getOpenLinkCard()).toBeNull()
  })

  it('1. mouse leave: the card keeps it, beyond the card it closes', () => {
    openCard()
    setLinkCardRect({ left: 100, top: 40, right: 372, bottom: 240 })
    move(125, 42) // off the link, onto the card's element
    move(300, 200) // on the card
    expect(getOpenLinkCard()).not.toBeNull()
    move(300, 260) // below the card
    expect(getOpenLinkCard()).toBeNull()
  })

  it('1. mouse leave: the pointer leaving the window', () => {
    openCard()
    document.dispatchEvent(new MouseEvent('mouseout', { relatedTarget: null, bubbles: true }))
    expect(getOpenLinkCard()).toBeNull()
  })

  it('1. mouse leave, before the card opened: it never opens', () => {
    pane.hover(ON_LINK, '/tmp/shot.png')
    move(125, 70)
    vi.advanceTimersByTime(HOVER_REST_MS * 2)
    expect(getOpenLinkCard()).toBeNull()
  })

  it('2. scroll: the terminal scrolling', () => {
    openCard()
    fake.fire('scroll')
    expect(getOpenLinkCard()).toBeNull()
  })

  it('2. scroll: a wheel turn, which the terminal turns into no DOM scroll event', () => {
    openCard()
    document.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, bubbles: true }))
    expect(getOpenLinkCard()).toBeNull()
  })

  it('2. scroll: a DOM scroll anywhere', () => {
    openCard()
    document.dispatchEvent(new Event('scroll'))
    expect(getOpenLinkCard()).toBeNull()
  })

  it('3. a terminal redraw that changes the link line', () => {
    openCard()
    fake.state.lines[1] = '[image] /tmp/other.png (2KB)'
    fake.fire('write')
    expect(getOpenLinkCard()).toBeNull()
  })

  it('3. a terminal redraw that moves the viewport', () => {
    openCard()
    fake.state.viewportY = 1
    fake.fire('write')
    expect(getOpenLinkCard()).toBeNull()
  })

  it('3. a redraw elsewhere on the screen leaves it open (a working lane repaints its status line)', () => {
    openCard()
    fake.state.lines[2] = 'Thinking… (12s)'
    fake.fire('write')
    expect(getOpenLinkCard()).not.toBeNull()
  })

  it('3. a resize of the terminal', () => {
    openCard()
    fake.fire('resize')
    expect(getOpenLinkCard()).toBeNull()
  })

  it('4. a lane switch: the pane goes inactive', () => {
    openCard()
    pane.setActive(true)
    expect(getOpenLinkCard()).not.toBeNull()
    pane.setActive(false)
    expect(getOpenLinkCard()).toBeNull()
  })

  it('4. a lane switch: the pane unmounts, and stops listening', () => {
    openCard()
    pane.dispose()
    expect(getOpenLinkCard()).toBeNull()
    expect(fake.listeners.scroll.length + fake.listeners.write.length + fake.listeners.resize.length).toBe(0)
  })

  it('4. another pane going inactive does not close this one', () => {
    const other = attachLinkCard(fakeTerminal([LINE]).term, 'term-2', () => METRICS)
    openCard()
    other.setActive(false)
    expect(getOpenLinkCard()).not.toBeNull()
    other.dispose()
    expect(getOpenLinkCard()).not.toBeNull()
  })

  // Review #4814: the Escape that closed the card also reached the terminal, where it interrupts
  // Claude Code. The terminal's key listener is on a textarea inside the document, as xterm's is.
  describe('Escape and the terminal', () => {
    let textarea: HTMLTextAreaElement
    let seen: string[]
    const onKey = (e: KeyboardEvent) => { seen.push(e.key) }
    const press = (key: string) => {
      const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      textarea.dispatchEvent(e)
      return e
    }
    beforeEach(() => {
      seen = []
      textarea = document.createElement('textarea')
      document.body.appendChild(textarea)
      textarea.addEventListener('keydown', onKey)
    })
    afterEach(() => { textarea.remove() })

    it('with a card open, Escape closes the card and does not reach the terminal', () => {
      openCard()
      const e = press('Escape')
      expect(getOpenLinkCard()).toBeNull()
      expect(seen).toEqual([])
      expect(e.defaultPrevented).toBe(true)
    })

    it('the next Escape, with no card, reaches the terminal', () => {
      openCard()
      press('Escape')
      const e = press('Escape')
      expect(seen).toEqual(['Escape'])
      expect(e.defaultPrevented).toBe(false)
    })

    it('with no card open, Escape reaches the terminal', () => {
      press('Escape')
      expect(seen).toEqual(['Escape'])
    })

    it('while the card is still waiting out its delay, Escape reaches the terminal', () => {
      pane.hover(ON_LINK, '/tmp/shot.png')
      press('Escape')
      expect(seen).toEqual(['Escape'])
      vi.advanceTimersByTime(HOVER_REST_MS)
      expect(getOpenLinkCard()).toBeNull()
    })

    it('any other key closes the card and still reaches the terminal', () => {
      openCard()
      const e = press('a')
      expect(getOpenLinkCard()).toBeNull()
      expect(seen).toEqual(['a'])
      expect(e.defaultPrevented).toBe(false)
    })
  })

  it('5. Escape', () => {
    openCard()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(getOpenLinkCard()).toBeNull()
  })

  it('every trigger also cancels a card that has not opened yet', () => {
    const triggers: (() => void)[] = [
      () => fake.fire('scroll'),
      () => { fake.state.lines[1] = 'gone'; fake.fire('write') },
      () => pane.setActive(false),
      () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
      () => document.dispatchEvent(new WheelEvent('wheel', { bubbles: true })),
    ]
    for (const trigger of triggers) {
      resetLinkCardForTest()
      fake.state.lines[1] = LINE
      pane.hover(ON_LINK, '/tmp/shot.png')
      trigger()
      vi.advanceTimersByTime(HOVER_REST_MS * 2)
      expect(getOpenLinkCard()).toBeNull()
    }
  })
})

describe('a closed card does not come back by itself', () => {
  // xterm reports the link under a resting pointer again after every repaint, from its last
  // mouse event. Without the dismissal the card closed by Escape reopened 150ms later.
  it('after Escape, the same link reported again shows nothing until the pointer has left it', () => {
    openCard()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    pane.hover(ON_LINK, '/tmp/shot.png')
    vi.advanceTimersByTime(HOVER_REST_MS * 2)
    expect(getOpenLinkCard()).toBeNull()

    move(125, 32) // a move within the link is not leaving it
    pane.hover(ON_LINK, '/tmp/shot.png')
    vi.advanceTimersByTime(HOVER_REST_MS * 2)
    expect(getOpenLinkCard()).toBeNull()

    move(125, 70) // off the link
    pane.hover(ON_LINK, '/tmp/shot.png')
    vi.advanceTimersByTime(HOVER_REST_MS)
    expect(getOpenLinkCard()).not.toBeNull()
  })

  it('after the pointer left, coming back opens it again', () => {
    openCard()
    move(125, 70)
    expect(getOpenLinkCard()).toBeNull()
    pane.hover(ON_LINK, '/tmp/shot.png')
    vi.advanceTimersByTime(HOVER_REST_MS)
    expect(getOpenLinkCard()).not.toBeNull()
  })

  it('a hover reported after the pointer left the window is ignored until the pointer moves again', () => {
    window.dispatchEvent(new Event('blur'))
    pane.hover(ON_LINK, '/tmp/shot.png')
    vi.advanceTimersByTime(HOVER_REST_MS * 2)
    expect(getOpenLinkCard()).toBeNull()
    move(120, 30)
    pane.hover(ON_LINK, '/tmp/shot.png')
    vi.advanceTimersByTime(HOVER_REST_MS)
    expect(getOpenLinkCard()).not.toBeNull()
  })

  it('a click that found no file opens the card at once, dismissed or not', () => {
    openCard()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    pane.hover(ON_LINK, '/tmp/shot.png', undefined, true)
    expect(getOpenLinkCard()).not.toBeNull()
  })

  it('closeLinkCard closes only the named terminal’s card', () => {
    openCard()
    closeLinkCard('term-2')
    expect(getOpenLinkCard()).not.toBeNull()
    closeLinkCard('term-1')
    expect(getOpenLinkCard()).toBeNull()
  })
})

describe('openLink', () => {
  const api = () => ({
    openExternal: vi.fn(),
    imageInfo: vi.fn(async (path: string) => (path === '/tmp/shot.png'
      ? { ok: true as const, name: 'shot.png', bytes: 10 }
      : { ok: false as const, reason: 'not-found' as const, name: 'x.png' })),
    imageOpenSystem: vi.fn(async (path: string) => path === '/tmp/shot.png'),
  })
  let requests: PanelRequest[]
  let off: () => void
  beforeEach(() => { requests = []; off = onPanelRequest((r) => requests.push(r)) })
  afterEach(() => off())

  it('a click on a local image asks the side panel for it, after main confirmed the file', async () => {
    const a = api()
    expect(await openLink({ kind: 'image', path: '/tmp/shot.png' }, false, a)).toBe('opened')
    expect(requests).toEqual([{ kind: 'image', path: '/tmp/shot.png' }])
    expect(a.imageOpenSystem).not.toHaveBeenCalled()
    expect(a.openExternal).not.toHaveBeenCalled()
  })

  it('a click on a missing image opens nothing and reports not-found', async () => {
    const a = api()
    expect(await openLink({ kind: 'image', path: '/tmp/gone.png' }, false, a)).toBe('not-found')
    expect(requests).toEqual([])
    expect(a.openExternal).not.toHaveBeenCalled()
  })

  it('⌘-click on a local image opens the system viewer, and reports not-found when main refuses', async () => {
    const a = api()
    expect(await openLink({ kind: 'image', path: '/tmp/shot.png' }, true, a)).toBe('opened')
    expect(a.imageOpenSystem).toHaveBeenCalledWith('/tmp/shot.png')
    expect(await openLink({ kind: 'image', path: '/tmp/gone.png' }, true, a)).toBe('not-found')
    expect(requests).toEqual([])
  })

  it('a click on a localhost URL asks the side panel’s Preview for it', async () => {
    const a = api()
    await openLink({ kind: 'local-url', url: 'http://localhost:5173/admin' }, false, a)
    expect(requests).toEqual([{ kind: 'preview', url: 'http://localhost:5173/admin' }])
    expect(a.openExternal).not.toHaveBeenCalled()
  })

  it('⌘-click on a localhost URL, and any click on another URL, go to the browser', async () => {
    const a = api()
    await openLink({ kind: 'local-url', url: 'http://localhost:5173/' }, true, a)
    await openLink({ kind: 'url', url: 'https://example.com/a' }, false, a)
    await openLink({ kind: 'url', url: 'https://example.com/b' }, true, a)
    expect(a.openExternal.mock.calls.map((c) => c[0])).toEqual(['http://localhost:5173/', 'https://example.com/a', 'https://example.com/b'])
    expect(requests).toEqual([])
  })

  it('with no side panel listening, a localhost URL still opens in the browser', async () => {
    off()
    const a = api()
    await openLink({ kind: 'local-url', url: 'http://localhost:5173/' }, false, a)
    expect(a.openExternal).toHaveBeenCalledWith('http://localhost:5173/')
  })

  it('an image link without the main-process methods is not found, not thrown', async () => {
    expect(await openLink({ kind: 'image', path: '/tmp/shot.png' }, false, { openExternal: vi.fn() })).toBe('not-found')
    expect(await openLink({ kind: 'image', path: '/tmp/shot.png' }, true, { openExternal: vi.fn() })).toBe('not-found')
  })
})
