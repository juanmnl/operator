import { describe, it, expect, vi, afterEach } from 'vitest'
import { createNeedsYouNotifier, userIsLooking, type WindowLike } from './needs-you-notify'
import { createNeedsYouWatch, needsYouLanesNow, parseContext, PASS_MS } from './needs-you-watch'
import { COORDINATOR_SETTLE_MS, notifyStep, type NeedsYouLane } from '../../../src/renderer/lib/needs-you'
import type { AgentSession, NeedsYouContext, Project } from '../../../src/shared/types'

// The real pass, the real notifier and the real lane rules over a fake window, fake lanes and a fake
// Notification. The window states are the ones measured on Electron 43
// (dev/results/notify-when-hidden-2026-12-24.md).
type WindowState = { focused: boolean; visible: boolean; minimized: boolean } | null
const FOCUSED: WindowState = { focused: true, visible: true, minimized: false }
const BEHIND: WindowState = { focused: false, visible: true, minimized: false }
const HIDDEN: WindowState = { focused: false, visible: false, minimized: false }
const MINIMIZED: WindowState = { focused: false, visible: false, minimized: true }
const CLOSED: WindowState = null

const ON: NeedsYouContext = { enabled: true, names: {}, stranded: [] }
const project = { id: 'p1', path: '/r/thing', name: 'thing', roster: [{ id: 'code', name: 'Code' }, { id: 'operator', name: 'Operator' }] } as unknown as Project

function setup(state: WindowState = FOCUSED) {
  const s = {
    window: state,
    now: 0,
    lanes: [
      { terminalId: 't1', key: 'k1', cwd: '/r/thing', projectId: 'p1', roleId: 'code', phase: 'running', question: undefined as string | undefined, messages: [] as AgentSession['messages'] },
      { terminalId: 't2', key: 'k2', cwd: '/r/thing', projectId: 'p1', roleId: 'operator', phase: 'running', question: undefined as string | undefined, messages: [] as AgentSession['messages'] },
    ],
    shown: [] as Array<{ title: string; body: string }>,
    badge: 0,
    failShow: false,
  }
  const win = (): WindowLike | null => {
    const w = s.window
    return w && { isDestroyed: () => false, isFocused: () => w.focused, isVisible: () => w.visible, isMinimized: () => w.minimized }
  }
  const looking = () => userIsLooking(win())
  const notifier = createNeedsYouNotifier({
    isSupported: () => true,
    create: (o) => ({ on: () => {}, close: () => {}, show: () => { if (s.failShow) throw new Error('no'); s.shown.push(o) } }),
    looking, showWindow: () => {}, rendererListening: () => true, opened: () => {}, setBadge: (n) => { s.badge = n },
  })
  const watch = createNeedsYouWatch({
    lanes: (context, floor) => needsYouLanesNow({
      tabs: s.lanes, projects: [project],
      sessions: s.lanes.map((l) => ({ id: `s-${l.terminalId}`, terminalId: l.terminalId, status: 'active', projectName: 'thing', phase: l.phase, question: l.question, messages: l.messages }) as unknown as AgentSession),
    }, context, floor),
    looking, notifier, now: () => s.now,
  })
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { s.now += PASS_MS; watch.pass() } }
  const ask = (q = 'Which branch?') => { s.lanes[0].phase = 'asking'; s.lanes[0].question = q }
  watch.setContext(ON)
  tick()
  return { s, watch, tick, ask }
}

describe('when a question is announced', () => {
  it('never while the user is looking at the window, and not later either', () => {
    const { s, tick, ask } = setup(FOCUSED)
    ask(); tick(3)
    expect(s).toMatchObject({ shown: [], badge: 0 })
    s.window = HIDDEN; tick(3)
    expect(s).toMatchObject({ shown: [], badge: 0 })
  })

  it.each([['behind another app', BEHIND], ['hidden', HIDDEN], ['minimized', MINIMIZED], ['closed', CLOSED]])('once while the window is %s, and in the badge', (_name, state) => {
    const { s, tick, ask } = setup(FOCUSED)
    s.window = state; tick()
    ask(); tick()
    expect(s.shown).toEqual([{ title: 'thing · Code', body: 'Which branch?' }])
    expect(s.badge).toBe(1)
    tick(120)
    expect(s.shown).toHaveLength(1)
  })

  it('also when a hidden window still says it has focus', () => {
    const { s, tick, ask } = setup({ focused: true, visible: false, minimized: false })
    ask(); tick()
    expect(s.shown).toHaveLength(1)
  })

  it('not twice after focus moves back and forth', () => {
    const { s, tick, ask } = setup(BEHIND)
    ask(); tick()
    for (const w of [FOCUSED, HIDDEN, FOCUSED, CLOSED, BEHIND]) { s.window = w; tick(2) }
    expect(s).toMatchObject({ badge: 0 })
    expect(s.shown).toHaveLength(1)
  })

  it('a second question on the same lane is announced again', () => {
    const { s, tick, ask } = setup(BEHIND)
    ask('First?'); tick()
    s.lanes[0].phase = 'running'; tick()
    ask('Second?'); tick()
    expect(s.shown.map((n) => n.body)).toEqual(['First?', 'Second?'])
  })
})

describe('with the renderer gone or new', () => {
  it('a reload neither repeats a question nor loses one asked during it', () => {
    const { s, watch, tick, ask } = setup(HIDDEN)
    ask(); tick()
    // The new renderer's first message, with its tabs not back yet.
    watch.setContext({ ...ON }); tick(2)
    expect(s.shown).toHaveLength(1)
    s.lanes[1].phase = 'approval'; tick()
    expect(s.shown).toHaveLength(2)
    expect(s.badge).toBe(2)
  })

  it('a closed window keeps the last setting: notifications off stays off', () => {
    const { s, watch, tick, ask } = setup(FOCUSED)
    watch.setContext({ ...ON, enabled: false })
    s.window = CLOSED
    ask(); tick(2)
    expect(s).toMatchObject({ shown: [], badge: 0 })
  })

  it('decides nothing before the first message, and ignores a malformed one', () => {
    const lanes = vi.fn(() => [] as NeedsYouLane[])
    const watch = createNeedsYouWatch({ lanes, looking: () => false, notifier: { notify: () => true, badge: () => {} } })
    watch.pass()
    for (const bad of [null, 'x', {}, { enabled: 'yes' }]) watch.setContext(bad)
    watch.pass()
    expect(lanes).not.toHaveBeenCalled()
    expect(parseContext({ enabled: true, names: { a: 'x', b: 2 }, stranded: ['t1', 3] })).toEqual({ enabled: true, names: { a: 'x' }, stranded: ['t1'] })
  })
})

describe('only a decision is announced', () => {
  const turn = (s: ReturnType<typeof setup>['s'], text: string) => {
    s.lanes[1].phase = 'waiting'
    s.lanes[1].messages = [{ kind: 'text', text, timestamp: new Date(s.now + 500).toISOString() }] as unknown as AgentSession['messages']
  }
  it('a finished turn that asks nothing, and a worker finishing, stay silent', () => {
    const { s, tick } = setup(HIDDEN)
    turn(s, 'Merged and pushed.'); s.lanes[0].phase = 'waiting'
    tick(COORDINATOR_SETTLE_MS / PASS_MS + 3)
    expect(s).toMatchObject({ shown: [], badge: 0 })
  })
  it('a turn that ends on a question is announced once it has settled', () => {
    const { s, tick } = setup(HIDDEN)
    turn(s, 'Done. Shall I merge it?')
    tick(COORDINATOR_SETTLE_MS / PASS_MS)
    expect(s.shown).toEqual([])
    tick(5)
    expect(s.shown.map((n) => n.body)).toEqual(['Done. Shall I merge\u00a0it?'])
  })
})

describe('the badge', () => {
  it('drops as each lane is answered and clears on focus', () => {
    const { s, tick, ask } = setup(HIDDEN)
    ask(); s.lanes[1].phase = 'approval'; tick()
    expect(s.badge).toBe(2)
    s.lanes[0].phase = 'running'; tick()
    expect(s.badge).toBe(1)
    s.window = FOCUSED; tick()
    expect(s.badge).toBe(0)
    s.window = HIDDEN; tick()
    expect(s.badge).toBe(0)
  })
  it('does not count a notification that failed, and the pass goes on', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { s, tick, ask } = setup(HIDDEN)
    s.failShow = true
    ask(); s.lanes[1].phase = 'approval'; tick()
    expect(s.badge).toBe(0)
    expect(err).toHaveBeenCalledTimes(2)
    err.mockRestore()
  })
})

describe('what the renderer supplies', () => {
  it('a custom name and a stranded message are used', () => {
    const { s, watch, tick } = setup(HIDDEN)
    watch.setContext({ enabled: true, names: { 's-t1': 'Fixer' }, stranded: ['t1'] }); tick()
    expect(s.shown[0].title).toBe('thing · Fixer')
    expect(s.shown[0].body).toMatch(/^A message from Operator may be stuck/)
  })
  it('hands out a copy of its turn floors', () => {
    const { watch } = setup(HIDDEN)
    const floors = watch.turnFloors()
    expect(Object.keys(floors)).toEqual(['t1', 't2'])
    floors.t1 = -1
    expect(watch.turnFloors().t1).not.toBe(-1)
  })
})

describe('the timer', () => {
  afterEach(() => { vi.useRealTimers() })
  it('runs once a second, however often it is started, until it is stopped', () => {
    vi.useFakeTimers()
    const badge = vi.fn()
    const watch = createNeedsYouWatch({ lanes: () => [], looking: () => false, notifier: { notify: () => true, badge } })
    watch.setContext(ON); watch.start(); watch.start()
    vi.advanceTimersByTime(3 * PASS_MS)
    expect(badge).toHaveBeenCalledTimes(3)
    watch.stop()
    vi.advanceTimersByTime(3 * PASS_MS)
    expect(badge).toHaveBeenCalledTimes(3)
  })
})

// The defect as reported: the renderer's answer was wrong, and the question was lost for good.
it('a pass told "focused" about a hidden window drops the question, which is why the answer comes from main', () => {
  const lane = (phase: string): NeedsYouLane => ({ terminalId: 't', laneKey: 'k', projectName: 'p', laneName: 'l', roleId: 'code', status: 'active', phase })
  let book = notifyStep({ phase: {}, stalls: {} }, [lane('running')], 0, true, true).book
  const wrong = notifyStep(book, [lane('asking')], 1000, true, true); book = wrong.book
  const later = notifyStep(book, [lane('asking')], 60_000, false, true)
  expect([wrong.notices, later.notices]).toEqual([[], []])
})
