// Find in a terminal pane (⌘F): key routing, the count, the colours, and the search addon's
// lifecycle against a real xterm.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { isFindChord, paneFindKey, findFieldKey, findCountLabel, decorationColor, findDecorations, requestFind, onFindRequest, FIND_HIGHLIGHT_LIMIT, type FindKeyEvent } from './terminal-find'
import { openFindSession } from './terminal-find-session'
import { isAppChord } from './key-routing'

const key = (k: string, mods: Partial<FindKeyEvent> = {}): FindKeyEvent => ({ key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods })
const cmd = (k: string, mods: Partial<FindKeyEvent> = {}) => key(k, { metaKey: true, ...mods })

describe('key routing', () => {
  it('⌘F opens; Ctrl+F, ⌥⌘F, ⇧⌘F and plain f do not', () => {
    expect(isFindChord(cmd('f'))).toBe(true)
    expect(isFindChord(cmd('F'))).toBe(true)
    expect(isFindChord(key('f', { ctrlKey: true }))).toBe(false)
    expect(isFindChord(cmd('f', { altKey: true }))).toBe(false)
    expect(isFindChord(cmd('f', { shiftKey: true }))).toBe(false)
    expect(isFindChord(key('f'))).toBe(false)
  })

  it('in the terminal: ⌘F opens; ⌘G / ⇧⌘G step only while open; Ctrl+G stays the pty\'s', () => {
    expect(paneFindKey(cmd('f'), false)).toBe('open')
    expect(paneFindKey(cmd('f'), true)).toBe('open')
    expect(paneFindKey(cmd('g'), false)).toBeNull()
    expect(paneFindKey(cmd('g'), true)).toBe('next')
    expect(paneFindKey(cmd('G', { shiftKey: true }), true)).toBe('prev')
    expect(paneFindKey(key('g', { ctrlKey: true }), true)).toBeNull()
    expect(paneFindKey(key('f', { ctrlKey: true }), true)).toBeNull()
    expect(paneFindKey(key('Enter'), true)).toBeNull()
  })

  it('⌘F is not an app chord, so the window handler and ⌘K are untouched', () => {
    expect(isAppChord(cmd('f'))).toBe(false)
    expect(paneFindKey(cmd('k'), true)).toBeNull()
  })

  it('in the field: Enter next, Shift+Enter previous, ⌘G / ⇧⌘G, Esc closes, ⌘F selects, the rest types', () => {
    expect(findFieldKey(key('Enter'))).toBe('next')
    expect(findFieldKey(key('Enter', { shiftKey: true }))).toBe('prev')
    expect(findFieldKey(cmd('g'))).toBe('next')
    expect(findFieldKey(cmd('g', { shiftKey: true }))).toBe('prev')
    expect(findFieldKey(key('Escape'))).toBe('close')
    expect(findFieldKey(cmd('f'))).toBe('select')
    for (const k of ['a', 'F', 'Backspace', 'ArrowLeft', ' ']) expect(findFieldKey(key(k))).toBeNull()
    // ⌘K and ⌘A are not the field's: they go on to the palette and the input's own select-all.
    expect(findFieldKey(cmd('k'))).toBeNull()
    expect(findFieldKey(cmd('a'))).toBeNull()
  })
})

describe('the count', () => {
  it('reads empty, No matches, "n of m", or the limit', () => {
    expect(findCountLabel('', { resultIndex: 0, resultCount: 3 })).toBe('')
    expect(findCountLabel('x', null)).toBe('No matches')
    expect(findCountLabel('x', { resultIndex: -1, resultCount: 0 })).toBe('No matches')
    expect(findCountLabel('x', { resultIndex: 2, resultCount: 17 })).toBe('3 of 17')
    expect(findCountLabel('x', { resultIndex: -1, resultCount: FIND_HIGHLIGHT_LIMIT })).toBe('1000+')
    expect(findCountLabel('x', { resultIndex: 4, resultCount: FIND_HIGHLIGHT_LIMIT })).toBe('1000+')
  })
})

describe('colours', () => {
  it('decorations take #RRGGBB: alpha dropped, short hex expanded, anything else refused', () => {
    expect(decorationColor('#ffffff3b')).toBe('#ffffff')
    expect(decorationColor('#FFEA16')).toBe('#FFEA16')
    expect(decorationColor('#abc')).toBe('#aabbcc')
    expect(decorationColor('rgba(0,0,0,0.5)')).toBeUndefined()
    expect(decorationColor(undefined)).toBeUndefined()
  })
  it('every theme gives valid colours', async () => {
    const themes = import.meta.glob(['../themes/*.ts', '!../themes/*.test.ts', '!../themes/index.ts'], { eager: true }) as Record<string, Record<string, unknown>>
    let n = 0
    for (const [file, mod] of Object.entries(themes)) {
      if (file.includes('.test.') || file.endsWith('index.ts')) continue
      for (const v of Object.values(mod)) {
        if (!v || typeof v !== 'object' || !('foreground' in v)) continue
        const d = findDecorations(v as { yellow?: string; foreground?: string })
        for (const c of [d.matchBorder, d.matchOverviewRuler, d.activeMatchBorder, d.activeMatchColorOverviewRuler]) expect(c).toMatch(/^#[0-9a-f]{6}$/i)
        n++
      }
    }
    expect(n).toBeGreaterThanOrEqual(6)
  })
})

describe('opening from the palette', () => {
  it('reaches the registered pane only, and not after it unregisters', () => {
    let opened = 0
    const off = onFindRequest('t1', () => { opened++ })
    expect(requestFind('t1')).toBe(true)
    expect(requestFind('t2')).toBe(false)
    off()
    expect(requestFind('t1')).toBe(false)
    expect(opened).toBe(1)
  })
})

// The addon against a real, opened xterm (DOM renderer). jsdom lacks `matchMedia`, a canvas
// context and character measurement; the same shims as terminal-activation.test.ts.
describe('the search addon in a terminal', () => {
  const saved: { matchMedia?: typeof window.matchMedia; getContext?: unknown; ow?: PropertyDescriptor; oh?: PropertyDescriptor } = {}
  beforeAll(() => {
    saved.matchMedia = window.matchMedia
    saved.getContext = HTMLCanvasElement.prototype.getContext
    saved.ow = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    saved.oh = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    window.matchMedia = ((media: string) => ({
      matches: false, media, onchange: null,
      addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext
    const measured = (el: HTMLElement) => el.classList.contains('xterm-char-measure-element')
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get(this: HTMLElement) { return measured(this) ? 8 * (this.textContent?.length ?? 0) : 0 } })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return measured(this) ? 16 : 0 } })
  })
  afterAll(() => {
    window.matchMedia = saved.matchMedia!
    HTMLCanvasElement.prototype.getContext = saved.getContext as typeof HTMLCanvasElement.prototype.getContext
    if (saved.ow) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', saved.ow)
    if (saved.oh) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', saved.oh)
  })

  type Internals = { _core: { _decorationService: { decorations: Iterable<unknown> } }; _addonManager: { _addons: unknown[] } }
  const decorations = (t: Terminal) => [...(t as unknown as Internals)._core._decorationService.decorations].length
  const addons = (t: Terminal) => (t as unknown as Internals)._addonManager._addons.length

  async function pane(lines: string[]) {
    const el = document.createElement('div')
    document.body.appendChild(el)
    const t = new Terminal({ cols: 40, rows: 6, scrollback: 1000, allowProposedApi: true })
    t.open(el)
    await new Promise<void>((r) => t.write(lines.join('\r\n'), r))
    const sent: string[] = []
    t.onData((d) => sent.push(d))
    return { t, sent, el }
  }
  const theme = { yellow: '#FFEA16', foreground: '#ffffff' }

  it('counts and steps through matches in the scrollback, case-sensitive when asked', async () => {
    const { t } = await pane(Array.from({ length: 40 }, (_, i) => (i % 10 === 0 ? `Alpha ${i}` : `alpha ${i}`)))
    const results: Array<{ resultIndex: number; resultCount: number }> = []
    const last = () => results[results.length - 1]
    const s = openFindSession(t, theme, (r) => results.push(r))
    s.find('alpha', 'next', false)
    expect(last()?.resultCount).toBe(40)
    const first = last().resultIndex
    s.find('alpha', 'next', false)
    expect(last().resultIndex).toBe((first + 1) % 40)
    s.find('alpha', 'prev', false)
    expect(last().resultIndex).toBe(first)
    s.refresh('Alpha', true)
    expect(last()?.resultCount).toBe(4)
    s.refresh('zzz', true)
    expect(last()).toEqual({ resultIndex: -1, resultCount: 0 })
    s.close()
    t.dispose()
  })

  it('a match above the fold scrolls the viewport to it', async () => {
    const { t } = await pane([...Array.from({ length: 5 }, (_, i) => `needle ${i}`), ...Array.from({ length: 60 }, (_, i) => `hay ${i}`)])
    expect(t.buffer.active.viewportY).toBeGreaterThan(50)
    const s = openFindSession(t, theme, () => {})
    s.find('needle', 'prev', false)
    expect(t.buffer.active.viewportY).toBeLessThan(10)
    s.close()
    t.dispose()
  })

  it('writes nothing to the pty, and close removes every decoration and the addon', async () => {
    const { t, sent } = await pane(Array.from({ length: 200 }, (_, i) => `row ${i} match`))
    const before = { decorations: decorations(t), addons: addons(t) }
    const s = openFindSession(t, theme, () => {})
    expect(addons(t)).toBe(before.addons + 1)
    s.find('match', 'next', false)
    s.find('match', 'next', false)
    s.refresh('row', false)
    expect(decorations(t)).toBeGreaterThanOrEqual(200)
    s.close()
    expect(decorations(t)).toBe(before.decorations)
    expect(addons(t)).toBe(before.addons)
    s.find('match', 'next', false) // after close: nothing
    expect(decorations(t)).toBe(before.decorations)
    expect(sent).toEqual([])
    t.dispose()
  })

  it('open and close many times leaves nothing behind', async () => {
    const { t } = await pane(Array.from({ length: 100 }, (_, i) => `x ${i}`))
    const base = { decorations: decorations(t), addons: addons(t) }
    for (let i = 0; i < 50; i++) {
      const s = openFindSession(t, theme, () => {})
      s.find('x', 'next', false)
      s.close()
    }
    expect({ decorations: decorations(t), addons: addons(t) }).toEqual(base)
    t.dispose()
  })
})

// The wiring in TerminalPane, the bar and DashboardView, read as source (the pattern of
// approval-gates.test.ts): these parts need the running app otherwise.
describe('wiring', () => {
  const src = import.meta.glob(['../components/terminal/TerminalPane.tsx', '../components/terminal/TerminalFindBar.tsx', '../views/DashboardView.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
  const pane = src['../components/terminal/TerminalPane.tsx']
  const bar = src['../components/terminal/TerminalFindBar.tsx']
  const view = src['../views/DashboardView.tsx']

  it('the terminal\'s key handler takes find keys first, before they count as typing', () => {
    const handler = pane.slice(pane.indexOf('term.attachCustomKeyEventHandler('))
    const find = handler.indexOf('paneFindKey(e, findOpenRef.current)')
    expect(find).toBeGreaterThan(0)
    expect(find).toBeLessThan(handler.indexOf('noteKeystroke(terminalId)'))
    expect(handler).toMatch(/if \(find\) \{ e\.preventDefault\(\); findKeyRef\.current\(find\); return false \}/)
  })

  it('the bar is a sibling of xterm\'s container, not inside it', () => {
    const ret = pane.slice(pane.lastIndexOf('return ('))
    expect(ret).toMatch(/ref=\{containerRef\}[\s\S]*?\/>\s*\{findOpen && \(\s*<TerminalFindBar/)
  })

  it('the addon goes before the terminal on unmount, and the bar closes when the pane is hidden', () => {
    const cleanup = pane.slice(pane.indexOf('unregisterTerminal(terminalId)'))
    expect(cleanup.indexOf('findSessionRef.current?.close()')).toBeLessThan(cleanup.indexOf('term.dispose()'))
    expect(pane).toMatch(/if \(!active && findOpenRef\.current\) closeFind\(false\)/)
  })

  it('the bar writes nothing and stops the keys it acts on', () => {
    expect(bar).not.toMatch(/terminalWrite|submitQueue|window\.operator/)
    expect(bar).toMatch(/if \(!a\) return\s+e\.preventDefault\(\)\s+e\.stopPropagation\(\)/)
    expect(bar).toMatch(/data-terminal-find=""/)
  })

  it('Esc in the scratch shell\'s find bar does not close the shell', () => {
    expect(view).toMatch(/if \(e\.target instanceof Element && e\.target\.closest\('\[data-terminal-find\]'\)\) return\s+if \(e\.key === 'Escape'\)/)
  })

  it('the palette offers "Find in this lane" with its key', () => {
    expect(view).toMatch(/id: 'find-in-lane', group: 'Session', label: 'Find in this lane',[\s\S]{0,120}hint: '⌘F',\s+run: \(\) => \{ requestFind\(findTab\.id\) \}/)
  })
})
