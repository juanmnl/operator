import { describe, it, expect, vi } from 'vitest'
import { installHoverCloseListeners, hoverCardStore, setHoverRegion, verifyPointer, isPointerGone, type HoverCloseTargets } from './use-hover-card'

// THE WIRING, not the reducer. `hover-card-machine.test.ts` proves that a `close` event closes a
// card; nothing proved that a pointer leaving the WINDOW ever produces one, and that is the exact
// shape of the defect these listeners exist for — a stuck card over the rail is a path that
// reached no listener, not a transition that went wrong.

type Registered = { type: string; handler: (e: unknown) => void; capture?: boolean }

function recorder() {
  const on: Registered[] = []
  const add = (type: string, handler: unknown, capture?: unknown) => {
    on.push({ type, handler: handler as (e: unknown) => void, capture: capture === true })
  }
  const targets = {
    win: { addEventListener: add },
    doc: { addEventListener: add, documentElement: { addEventListener: add } },
  } as unknown as HoverCloseTargets
  return { on, targets }
}

describe('every way a pointer stops being over a row closes the card', () => {
  it('registers every dismiss path, and the pointer check', () => {
    const { on, targets } = recorder()
    installHoverCloseListeners(targets, () => {})
    expect(on.map((r) => r.type).sort()).toEqual(
      ['blur', 'keydown', 'mouseleave', 'mousemove', 'mouseout', 'resize', 'scroll', 'visibilitychange', 'wheel'].sort(),
    )
  })

  // A wheel turn over something that scrolls itself and cancels the event (the terminal) is
  // followed by no DOM `scroll`, so `scroll` alone left the card up.
  it('closes on a wheel turn, in the CAPTURE phase', () => {
    const close = vi.fn()
    const { on, targets } = recorder()
    installHoverCloseListeners(targets, close)
    const wheel = on.find((r) => r.type === 'wheel')!
    expect(wheel.capture).toBe(true)
    wheel.handler({})
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('hands every mousemove to the pointer check, and closes nothing by itself', () => {
    const close = vi.fn()
    const move = vi.fn()
    const { on, targets } = recorder()
    installHoverCloseListeners(targets, close, move)
    const e = { clientX: 1, clientY: 2 }
    on.find((r) => r.type === 'mousemove')!.handler(e)
    expect(move).toHaveBeenCalledWith(e)
    expect(close).not.toHaveBeenCalled()
  })

  it('closes on window blur, resize and visibilitychange', () => {
    const close = vi.fn()
    const { on, targets } = recorder()
    installHoverCloseListeners(targets, close)
    for (const type of ['blur', 'resize', 'visibilitychange']) {
      on.find((r) => r.type === type)!.handler({})
    }
    expect(close).toHaveBeenCalledTimes(3)
  })

  // THE POINTER LEAVING THE WINDOW, which is the one the old hardening missed. `mouseout` fires
  // constantly while moving WITHIN the document, so the null-relatedTarget guard is the whole
  // test: without it the card would close on every internal move, with it inverted the card
  // survives the cursor leaving the app.
  it('closes on mouseout ONLY when the pointer left the document', () => {
    const close = vi.fn()
    const { on, targets } = recorder()
    installHoverCloseListeners(targets, close)
    const mouseout = on.find((r) => r.type === 'mouseout')!.handler

    mouseout({ relatedTarget: {} }) // moved onto another element — still inside
    expect(close).not.toHaveBeenCalled()

    mouseout({ relatedTarget: null }) // left the document
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('closes on documentElement mouseleave — the browsers that prefer that signal', () => {
    const close = vi.fn()
    const { on, targets } = recorder()
    installHoverCloseListeners(targets, close)
    on.find((r) => r.type === 'mouseleave')!.handler({})
    expect(close).toHaveBeenCalledTimes(1)
  })

  // Capture, or the sidebar scroller's own scroll never reaches it — and a scroll is precisely
  // what moves a row out from under a cursor that never moved.
  it('listens for scroll and keydown in the CAPTURE phase', () => {
    const { on, targets } = recorder()
    installHoverCloseListeners(targets, () => {})
    expect(on.find((r) => r.type === 'scroll')!.capture).toBe(true)
    expect(on.find((r) => r.type === 'keydown')!.capture).toBe(true)
  })
})

// THE CHECK, not one more event. Every close path above is an event that has to arrive. A card
// stayed up whenever none did, because nothing asked where the pointer was. The tracked card
// registers the region that keeps it, and each real pointer move is tested against it.
describe('a pointer move outside the tracked card’s region closes it', () => {
  const at = (inside: boolean) => ({ inside }) as unknown as MouseEvent
  const region = (e: MouseEvent) => (e as unknown as { inside: boolean }).inside
  const reset = () => hoverCardStore.dispatch({ type: 'close' })

  it('closes an open card, with no mouseleave from its row', () => {
    reset()
    setHoverRegion('row-a', region)
    hoverCardStore.dispatch({ type: 'enter', id: 'row-a', now: 0 })
    hoverCardStore.dispatch({ type: 'rest', id: 'row-a' })
    verifyPointer(at(true))
    expect(hoverCardStore.getState().openFor).toBe('row-a')
    verifyPointer(at(false))
    expect(hoverCardStore.getState().openFor).toBeNull()
  })

  it('cancels a card that is still waiting out its delay', () => {
    reset()
    setHoverRegion('row-a', region)
    hoverCardStore.dispatch({ type: 'enter', id: 'row-a', now: 0 })
    verifyPointer(at(false))
    hoverCardStore.dispatch({ type: 'rest', id: 'row-a' })
    expect(hoverCardStore.getState().openFor).toBeNull()
  })

  it('a region registered for another card decides nothing about this one', () => {
    reset()
    setHoverRegion('row-a', region)
    hoverCardStore.dispatch({ type: 'enter', id: 'row-b', now: 0 })
    hoverCardStore.dispatch({ type: 'rest', id: 'row-b' })
    verifyPointer(at(false))
    expect(hoverCardStore.getState().openFor).toBe('row-b')
    reset()
  })

  it('the pointer counts as gone after it leaves the window, until it next moves', () => {
    window.dispatchEvent(new Event('blur'))
    expect(isPointerGone()).toBe(true)
    verifyPointer(at(true))
    expect(isPointerGone()).toBe(false)
    document.dispatchEvent(new MouseEvent('mouseout', { relatedTarget: null, bubbles: true }))
    expect(isPointerGone()).toBe(true)
    verifyPointer(at(true))
  })
})
