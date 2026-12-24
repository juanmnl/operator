import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Toasts, type ToastMessage } from './Toast'

// THE REAL TOAST STACK, rendered and clicked. Held the way DashboardView holds it: a list in state,
// `onDismiss` removing one id.

let host: HTMLDivElement
let root: Root
let push: (m: ToastMessage) => void
let shown: () => ToastMessage[]

function Harness({ first, bottom }: { first: ToastMessage[]; bottom?: number }) {
  const [list, setList] = useState(first)
  push = (m) => setList((prev) => [...prev, m])
  shown = () => list
  return h(Toasts, {
    messages: list,
    bottom,
    onDismiss: (id: string) => setList((prev) => prev.filter((t) => t.id !== id)),
    onDismissAll: (ids: string[]) => setList((prev) => prev.filter((t) => !ids.includes(t.id))),
  })
}

const mount = (first: ToastMessage[], bottom?: number) => act(async () => { root.render(h(Harness, { first, bottom })) })
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const cards = () => [...host.querySelectorAll<HTMLElement>('[data-toast]')]
const sourceOf = (card: HTMLElement) => card.querySelector('[data-toast-source]')?.textContent ?? null
/** The card's text, with the non-breaking space that binds its last two words read as a space. */
const textOf = (card: HTMLElement) => card.querySelector('[data-toast-text]')?.textContent?.replace(/\u00a0/g, ' ') ?? null

/** What `prefers-reduced-motion: reduce` answers in this test. */
let reduceMotion = false
const savedMatchMedia = globalThis.matchMedia

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  reduceMotion = false
  ;(globalThis as Record<string, unknown>).matchMedia = (query: string) => ({
    matches: /prefers-reduced-motion/.test(query) && reduceMotion, media: query,
    addEventListener: () => {}, removeEventListener: () => {},
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  ;(globalThis as Record<string, unknown>).matchMedia = savedMatchMedia
})

describe('a toast names where it is from', () => {
  it('shows the project first and the role second, above what happened', async () => {
    await mount([{ id: 'a', source: { project: 'mantel', role: 'Review' }, text: 'Review did not get its message', kind: 'error' }])
    const [card] = cards()
    expect(sourceOf(card)).toBe('mantel · Review')
    expect(textOf(card)).toBe('Review did not get its message')
    // The source comes before the text in the card.
    const source = card.querySelector('[data-toast-source]')!
    const text = card.querySelector('[data-toast-text]')!
    expect(source.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a toast about the project alone shows only the project', async () => {
    await mount([{ id: 'a', source: { project: 'mantel' }, text: '2 stale tasks held back' }])
    expect(sourceOf(cards()[0])).toBe('mantel')
  })

  it('a toast about the app shows no project at all', async () => {
    await mount([{ id: 'a', text: 'Update 0.32.0 available', action: { label: 'Install & Restart', run: () => {} } }])
    const [card] = cards()
    expect(card.querySelector('[data-toast-source]')).toBeNull()
    expect(textOf(card)).toBe('Update 0.32.0 available')
  })

  it('the source stays on one line, cut with an ellipsis, so a long name leaves no single word on a last line', async () => {
    await mount([{ id: 'a', source: { project: 'a-project-with-a-very-long-display-name-indeed', role: 'Review' }, text: 'x' }])
    const style = cards()[0].querySelector<HTMLElement>('[data-toast-source]')!.style
    expect(style.whiteSpace).toBe('nowrap')
    expect(style.textOverflow).toBe('ellipsis')
    expect(style.overflow).toBe('hidden')
  })

  it('the source is in the full text colour, with no opacity on it', async () => {
    await mount([{ id: 'a', source: { project: 'mantel', role: 'Review' }, text: 'x' }])
    const style = cards()[0].querySelector<HTMLElement>('[data-toast-source]')!.style
    expect(style.color).toBe('var(--fg)')
    expect(style.opacity).toBe('')
  })

  it('the same sentence from two projects is two cards; from one lane it is one counted card', async () => {
    await mount([
      { id: 'a', source: { project: 'mantel', role: 'Review' }, text: 'Restart failed', kind: 'error' },
      { id: 'b', source: { project: 'operator', role: 'Review' }, text: 'Restart failed', kind: 'error' },
      { id: 'c', source: { project: 'mantel', role: 'Review' }, text: 'Restart failed', kind: 'error' },
    ])
    expect(cards().map(sourceOf)).toEqual(['mantel · Review', 'operator · Review'])
    expect(cards()[0].textContent).toContain('×2')
    expect(cards()[1].textContent).not.toContain('×')
  })
})

describe('clicking a toast', () => {
  it('runs its click once and takes the card down', async () => {
    const opened: string[] = []
    await mount([{ id: 'a', source: { project: 'mantel', role: 'Review' }, text: 'Ready for review', action: { label: 'Show', run: () => {} }, onClick: () => opened.push('t2') }])
    await act(async () => { cards()[0].click() })
    expect(opened).toEqual(['t2'])
    await wait(250)
    expect(shown()).toEqual([])
    expect(cards()).toEqual([])
  })

  it('the dismiss button does not run the click', async () => {
    const opened: string[] = []
    await mount([{ id: 'a', source: { project: 'mantel', role: 'Review' }, text: 'Ready for review', action: { label: 'Show', run: () => {} }, onClick: () => opened.push('t2') }])
    await act(async () => { cards()[0].querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!.click() })
    await wait(250)
    expect(opened).toEqual([])
    expect(cards()).toEqual([])
  })

  it('a card with a click says where it goes; one without does not look clickable', async () => {
    await mount([
      { id: 'a', source: { project: 'mantel', role: 'Review' }, text: 'one', action: { label: 'Show', run: () => {} }, onClick: () => {} },
      { id: 'b', text: 'two', action: { label: 'Undo', run: () => {} } },
    ])
    expect(cards()[0].title).toBe('Go to this lane')
    expect(cards()[0].style.cursor).toBe('pointer')
    expect(cards()[1].title).toBe('')
    expect(cards()[1].style.cursor).toBe('default')
  })

  it('a toast pushed later is added to the stack', async () => {
    await mount([{ id: 'a', text: 'one', action: { label: 'Undo', run: () => {} } }])
    await act(async () => { push({ id: 'b', source: { project: 'operator', role: 'Code' }, text: 'two', action: { label: 'Show', run: () => {} } }) })
    expect(cards().map(textOf)).toEqual(['one', 'two'])
  })
})

describe('the wrapped text', () => {
  it('keeps its last two words together, so the last line never holds one word', async () => {
    await mount([{ id: 'a', source: { project: 'mantel', role: 'Review' }, text: 'Closed Review and released its worktree', action: { label: 'Undo', run: () => {} } }])
    expect(cards()[0].querySelector('[data-toast-text]')!.textContent).toBe('Closed Review and released its\u00a0worktree')
  })
})

describe('where the stack sits', () => {
  const stack = () => host.querySelector<HTMLElement>('[data-toast-stack]')!
  const sticky = (id: string, text: string): ToastMessage => ({ id, text, action: { label: 'Show', run: () => {} } })

  it('is fixed to the bottom right, above the footer height it is given', async () => {
    await mount([sticky('a', 'one')], 74)
    const s = stack().style
    expect(s.position).toBe('fixed')
    expect(s.right).toBe('16px')
    // 74px of footer and banner, and the 8px gap above them.
    expect(s.bottom).toBe('82px')
    expect(s.top).toBe('')
    expect(s.zIndex).toBe('var(--z-toast)')
  })

  it('without a footer height it clears the window frame and the footer', async () => {
    await mount([sticky('a', 'one')])
    expect(stack().style.bottom).toBe('50px')
  })

  it('a card is never wider than the window', async () => {
    await mount([sticky('a', 'one')])
    expect(cards()[0].style.maxWidth).toBe('min(360px, calc(100vw - 32px))')
    expect(cards()[0].style.minWidth).toBe('min(260px, calc(100vw - 32px))')
  })

  it('stacks upward: the newest card is last, nearest the corner, with the earlier count above the cards', async () => {
    await mount(['one', 'two', 'three', 'four', 'five', 'six'].map((t, i) => sticky(`t${i}`, t)))
    expect(cards().map(textOf)).toEqual(['three', 'four', 'five', 'six'])
    const children = [...stack().children] as HTMLElement[]
    expect(children[0].textContent).toBe('+2 earlier')
    expect(children[children.length - 1].textContent).toBe('Dismiss all')
    // A column anchored by its bottom edge grows upward as cards are added.
    expect(stack().style.flexDirection).toBe('column')
    await act(async () => { push(sticky('t9', 'seven')) })
    expect(cards().map(textOf)).toEqual(['four', 'five', 'six', 'seven'])
    expect(children[0].textContent).toBe('+3 earlier')
  })

  it('does not take clicks meant for what is under it: only the cards and Dismiss all do', async () => {
    await mount([sticky('a', 'one'), sticky('b', 'two')])
    expect(stack().style.pointerEvents).toBe('none')
    expect(cards()[0].style.pointerEvents).toBe('auto')
  })
})

describe('motion', () => {
  it('a card rises into place from below, and sinks when it leaves', async () => {
    await mount([{ id: 'a', text: 'one', action: { label: 'Show', run: () => {} } }])
    await wait(40)
    const card = cards()[0]
    expect(card.style.transform).toBe('translateY(0)')
    expect(card.style.transition).toContain('transform')
    await act(async () => { card.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!.click() })
    expect(card.style.transform).toBe('translateY(8px)')
    expect(card.style.opacity).toBe('0')
  })

  it('with reduced motion on, a card only fades: it never moves', async () => {
    reduceMotion = true
    await mount([{ id: 'a', text: 'one', action: { label: 'Show', run: () => {} } }])
    const card = cards()[0]
    expect(card.style.transform).toBe('translateY(0)')
    expect(card.style.transition).not.toContain('transform')
    expect(card.style.transition).toContain('opacity')
    await wait(40)
    await act(async () => { card.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!.click() })
    expect(card.style.transform).toBe('translateY(0)')
    expect(card.style.opacity).toBe('0')
  })
})
