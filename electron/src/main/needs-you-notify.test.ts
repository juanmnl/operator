import { describe, it, expect } from 'vitest'
import { createNeedsYouNotifier, plainText, userIsLooking, LIVE_MAX, OPEN_MAX_AGE_MS, type NotifierDeps } from './needs-you-notify'

// Fakes only: a real Electron Notification would ask macOS for permission on first show.
function setup(over: Partial<NotifierDeps> & { focused?: boolean } = {}) {
  const shown: Array<{ title: string; body: string; handlers: Record<string, () => void>; closed: number }> = []
  const calls = { showWindow: 0, opened: [] as string[], badges: [] as number[] }
  const notifier = createNeedsYouNotifier({
    isSupported: () => true,
    create: (opts) => {
      const handlers: Record<string, () => void> = {}
      const entry = { ...opts, handlers, closed: 0 }
      return {
        on: (ev, cb) => { handlers[ev] = cb },
        show: () => { shown.push(entry) },
        close: () => { entry.closed += 1; handlers.close?.() },
      }
    },
    looking: () => !!over.focused,
    showWindow: () => { calls.showWindow += 1 },
    rendererListening: () => true,
    opened: (id) => { calls.opened.push(id) },
    setBadge: (n) => { calls.badges.push(n) },
    ...over,
  })
  return { notifier, shown, calls }
}

describe('needs-you notifier', () => {
  it('shows a notification while the window is unfocused, and a click focuses the window and opens the lane', () => {
    const { notifier, shown, calls } = setup()
    expect(notifier.notify({ laneKey: 't3', title: 'thing · Code', body: 'Which branch?' })).toBe(true)
    expect(shown).toHaveLength(1)
    expect(shown[0]).toMatchObject({ title: 'thing · Code', body: 'Which branch?' })
    shown[0].handlers.click()
    expect(calls.showWindow).toBe(1)
    expect(calls.opened).toEqual(['t3'])
    expect(notifier.held()).toBe(0)
  })

  // Review L5: the lane resumed in place since the notice, so its terminal id changed; its key did not.
  it('is keyed by the lane key, and the click opens that key', () => {
    const { notifier, shown, calls } = setup()
    notifier.notify({ laneKey: 'p1:code', title: 'a', body: 'first' })
    notifier.notify({ laneKey: 'p1:code', title: 'a', body: 'second' })
    expect(notifier.held()).toBe(1)
    shown[1].handlers.click()
    expect(calls.opened).toEqual(['p1:code'])
  })

  it('never shows one while the window has focus', () => {
    const { notifier, shown } = setup({ focused: true })
    expect(notifier.notify({ laneKey: 't3', title: 'a', body: 'b' })).toBe(false)
    expect(shown).toHaveLength(0)
  })

  it('does nothing where notifications are unsupported, or for a malformed notice', () => {
    const { notifier, shown } = setup({ isSupported: () => false })
    expect(notifier.notify({ laneKey: 't3', title: 'a', body: 'b' })).toBe(false)
    expect(setup().notifier.notify({ laneKey: '', title: 'a', body: 'b' })).toBe(false)
    expect(shown).toHaveLength(0)
  })

  it('clips to one short line whatever it is sent', () => {
    const { notifier, shown } = setup()
    notifier.notify({ laneKey: 't1', title: 'x'.repeat(500), body: `first\n${'secret '.repeat(50)}` })
    expect([...shown[0].title]).toHaveLength(120)
    expect(shown[0].body).toBe('first')
  })

  // Review L8.
  it('strips control, bidi and zero-width characters, keeps one line, and collapses whitespace', () => {
    expect(plainText('Which\tbranch\u0007  should\u00a0I   use?')).toBe('Which branch should I use?')
    expect(plainText('pay \u202Etxt.exe\u202C now')).toBe('pay txt.exe now')
    expect(plainText('a\u200Bb\u200Dc\uFEFFd\u2066e\u2069')).toBe('abcde')
    expect(plainText('first\rsecond')).toBe('first')
    expect(plainText('first\u2028second')).toBe('first')
    expect(plainText('  \u0000 ')).toBe('')
    const { notifier, shown } = setup()
    notifier.notify({ laneKey: 'k', title: 'thing\u202E · Code', body: 'Which\tbranch?\r\nmore' })
    expect(shown[0]).toMatchObject({ title: 'thing · Code', body: 'Which branch?' })
  })

  it('holds each notification until it is clicked or closed', () => {
    const { notifier, shown } = setup()
    notifier.notify({ laneKey: 't1', title: 'a', body: 'b' })
    notifier.notify({ laneKey: 't2', title: 'a', body: 'b' })
    expect(notifier.held()).toBe(2)
    shown[1].handlers.close()
    expect(notifier.held()).toBe(1)
  })

  // Review L1.
  it('a newer notification for the same lane closes the older one', () => {
    const { notifier, shown } = setup()
    notifier.notify({ laneKey: 't1', title: 'a', body: 'first' })
    notifier.notify({ laneKey: 't1', title: 'a', body: 'second' })
    expect(shown[0].closed).toBe(1)
    expect(shown[1].closed).toBe(0)
    expect(notifier.held()).toBe(1)
    // The old one's late close does not drop the new one.
    shown[0].handlers.close()
    expect(notifier.held()).toBe(1)
  })

  it('holds at most LIVE_MAX, closing the oldest', () => {
    const { notifier, shown } = setup()
    for (let i = 0; i < LIVE_MAX + 3; i++) notifier.notify({ laneKey: `t${i}`, title: 'a', body: 'b' })
    expect(notifier.held()).toBe(LIVE_MAX)
    expect(shown.slice(0, 3).map((x) => x.closed)).toEqual([1, 1, 1])
    expect(shown[3].closed).toBe(0)
  })

  // Review L4: the window was closed, so the click creates it and the renderer has not subscribed.
  it('a click that creates the window opens the lane once the new renderer is ready', () => {
    let t = 1000
    const { notifier, shown, calls } = setup({ showWindow: () => true, now: () => t })
    notifier.notify({ laneKey: 't3', title: 'a', body: 'b' })
    shown[0].handlers.click()
    expect(calls.opened).toEqual([])
    t += 5000
    notifier.rendererReady()
    expect(calls.opened).toEqual(['t3'])
    notifier.rendererReady()
    expect(calls.opened).toEqual(['t3'])
  })

  it('holds the click while the renderer is reloading, and drops one held too long', () => {
    let t = 1000
    const { notifier, shown, calls } = setup({ rendererListening: () => false, now: () => t })
    notifier.notify({ laneKey: 't3', title: 'a', body: 'b' })
    shown[0].handlers.click()
    t += OPEN_MAX_AGE_MS + 1
    notifier.rendererReady()
    expect(calls.opened).toEqual([])
  })

  it('sets the badge only when the count changes, and never below zero', () => {
    const { notifier, calls } = setup()
    notifier.badge(2)
    notifier.badge(2)
    notifier.badge(0)
    notifier.badge(-1)
    notifier.badge(Number.NaN)
    expect(calls.badges).toEqual([2, 0])
  })

  it('keeps the badge at zero while the window has focus', () => {
    const { notifier, calls } = setup({ focused: true })
    notifier.badge(3)
    expect(calls.badges).toEqual([0])
  })
})

describe('userIsLooking', () => {
  const win = (over: Partial<Record<'isDestroyed' | 'isFocused' | 'isVisible' | 'isMinimized', boolean>> = {}) => {
    const v = { isDestroyed: false, isFocused: true, isVisible: true, isMinimized: false, ...over }
    return { isDestroyed: () => v.isDestroyed, isFocused: () => v.isFocused, isVisible: () => v.isVisible, isMinimized: () => v.isMinimized }
  }
  it('is true only for a focused window that is on screen', () => {
    expect(userIsLooking(win())).toBe(true)
    expect(userIsLooking(win({ isFocused: false }))).toBe(false)
    expect(userIsLooking(null)).toBe(false)
    expect(userIsLooking(win({ isDestroyed: true }))).toBe(false)
  })
  it('a hidden or minimized window is not looked at, whatever its focus says', () => {
    expect(userIsLooking(win({ isVisible: false }))).toBe(false)
    expect(userIsLooking(win({ isMinimized: true }))).toBe(false)
  })
})

describe('opening a lane from the menu bar menu', () => {
  it('shows the window and tells the renderer which lane, like a notification click', () => {
    const { notifier, calls } = setup()
    notifier.open('k2')
    expect(calls).toMatchObject({ showWindow: 1, opened: ['k2'] })
  })

  it('works while the window has focus, where a notification is never shown', () => {
    const { notifier, calls } = setup({ focused: true })
    notifier.open('k2')
    expect(calls.opened).toEqual(['k2'])
  })

  it('is held for a window that had to be created, until its renderer is ready', () => {
    const { notifier, calls } = setup({ showWindow: () => true })
    notifier.open('k2')
    expect(calls.opened).toEqual([])
    notifier.rendererReady()
    expect(calls.opened).toEqual(['k2'])
  })

  it('ignores an empty key', () => {
    const { notifier, calls } = setup()
    notifier.open('')
    expect(calls).toMatchObject({ showWindow: 0, opened: [] })
  })
})

describe('the body in Notification Center', () => {
  it('keeps its last two words together, so a wrapped body never ends on a single word', () => {
    const { notifier, shown } = setup()
    notifier.notify({ laneKey: 'k', title: 'mantel · Review', body: 'Waiting for you to approve Bash' })
    expect(shown[0].body).toBe('Waiting for you to approve\u00a0Bash')
  })
})
