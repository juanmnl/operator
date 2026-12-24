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

function Harness({ first }: { first: ToastMessage[] }) {
  const [list, setList] = useState(first)
  push = (m) => setList((prev) => [...prev, m])
  shown = () => list
  return h(Toasts, {
    messages: list,
    onDismiss: (id: string) => setList((prev) => prev.filter((t) => t.id !== id)),
    onDismissAll: (ids: string[]) => setList((prev) => prev.filter((t) => !ids.includes(t.id))),
  })
}

const mount = (first: ToastMessage[]) => act(async () => { root.render(h(Harness, { first })) })
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const cards = () => [...host.querySelectorAll<HTMLElement>('[data-toast]')]
const sourceOf = (card: HTMLElement) => card.querySelector('[data-toast-source]')?.textContent ?? null
const textOf = (card: HTMLElement) => card.querySelector('[data-toast-text]')?.textContent ?? null

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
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
