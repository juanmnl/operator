import { describe, it, expect } from 'vitest'
import {
  needsYouKind, needsYouLanes, needsYouQueue, nextNeedsYou, notifyStep, noticeFor, emptyNotifyBook, notificationsEnabledFrom,
  markShown, badgeOf,
  COORDINATOR_SETTLE_MS, type NeedsYouLane, type NotifyBook,
} from './needs-you'

const lane = (terminalId: string, phase: string, extra: Partial<NeedsYouLane> = {}): NeedsYouLane => ({
  terminalId, laneKey: `k-${terminalId}`, projectId: 'p1', projectName: 'thing', laneName: terminalId, roleId: 'code', status: 'active', phase, ...extra,
})
const coord = (terminalId: string, phase: string, extra: Partial<NeedsYouLane> = {}) => lane(terminalId, phase, { roleId: 'operator', laneName: 'Operator', ...extra })

/** Run `notifyStep` over a sequence of (lanes, now, focused) and collect what it said. Main shows
 *  each notice unless the step says `shown: false`, and the badge is then re-read, as DashboardView
 *  does when main answers. */
function run(steps: Array<{ lanes: NeedsYouLane[]; now: number; focused?: boolean; enabled?: boolean; shown?: boolean }>) {
  let book: NotifyBook = emptyNotifyBook()
  const out: Array<{ notices: string[]; badge: number }> = []
  for (const s of steps) {
    const r = notifyStep(book, s.lanes, s.now, s.focused ?? false, s.enabled ?? true)
    book = r.book
    if (s.shown !== false) for (const n of r.notices) book = markShown(book, n.terminalId, book.stalls[n.terminalId]?.since)
    out.push({ notices: r.notices.map((n) => n.terminalId), badge: badgeOf(book, s.focused ?? false, s.enabled ?? true) })
  }
  return out
}

describe('needsYouKind', () => {
  it('any lane asking; a coordinator between turns; nothing else', () => {
    expect(needsYouKind(lane('a', 'asking'))).toBe('asking')
    expect(needsYouKind(coord('c', 'asking'))).toBe('asking')
    expect(needsYouKind(coord('c', 'waiting'))).toBe('coordinator')
    expect(needsYouKind(coord('c', 'waiting', { roleId: 'Orchestrator' }))).toBe('coordinator')
    expect(needsYouKind(lane('w', 'waiting'))).toBeNull()
    expect(needsYouKind(coord('c', 'running'))).toBeNull()
    expect(needsYouKind(lane('a', 'asking', { status: 'ended' }))).toBeNull()
  })
})

describe('notifyStep — when to notify', () => {
  it('a question opened while unfocused notifies at once, once', () => {
    const r = run([
      { lanes: [lane('a', 'running')], now: 0 },
      { lanes: [lane('a', 'asking')], now: 1000 },
      { lanes: [lane('a', 'asking')], now: 60_000 },
    ])
    expect(r.map((x) => x.notices)).toEqual([[], ['a'], []])
  })

  it('a worker finishing its turn never notifies', () => {
    const r = run([
      { lanes: [lane('w', 'running')], now: 0 },
      { lanes: [lane('w', 'waiting')], now: 1000 },
      { lanes: [lane('w', 'waiting')], now: 1000 + COORDINATOR_SETTLE_MS + 1 },
    ])
    expect(r.flatMap((x) => x.notices)).toEqual([])
  })

  it('a coordinator finishing its turn notifies only after it has settled', () => {
    const r = run([
      { lanes: [coord('c', 'running')], now: 0 },
      { lanes: [coord('c', 'waiting')], now: 1000 },
      { lanes: [coord('c', 'waiting')], now: 1000 + COORDINATOR_SETTLE_MS - 1 },
      { lanes: [coord('c', 'waiting')], now: 1000 + COORDINATOR_SETTLE_MS },
      { lanes: [coord('c', 'waiting')], now: 1000 + COORDINATOR_SETTLE_MS * 3 },
    ])
    expect(r.map((x) => x.notices)).toEqual([[], [], [], ['c'], []])
  })

  it('a coordinator turn that continues inside the settle window does not notify', () => {
    const r = run([
      { lanes: [coord('c', 'running')], now: 0 },
      { lanes: [coord('c', 'waiting')], now: 1000 },
      { lanes: [coord('c', 'running')], now: 2000 },
      { lanes: [coord('c', 'running')], now: 1000 + COORDINATOR_SETTLE_MS + 1 },
    ])
    expect(r.flatMap((x) => x.notices)).toEqual([])
  })

  it('nothing while the window has focus, and that stall is not notified later on blur', () => {
    const r = run([
      { lanes: [lane('a', 'running')], now: 0, focused: true },
      { lanes: [lane('a', 'asking')], now: 1000, focused: true },
      { lanes: [lane('a', 'asking')], now: 2000, focused: false },
    ])
    expect(r.flatMap((x) => x.notices)).toEqual([])
  })

  it('a lane already asking or waiting when first seen is not news', () => {
    const r = run([
      { lanes: [lane('a', 'asking'), coord('c', 'waiting')], now: 0 },
      { lanes: [lane('a', 'asking'), coord('c', 'waiting')], now: 60_000 },
    ])
    expect(r.flatMap((x) => x.notices)).toEqual([])
  })

  it('a new stall after the last one cleared notifies again', () => {
    const r = run([
      { lanes: [lane('a', 'running')], now: 0 },
      { lanes: [lane('a', 'asking')], now: 1 },
      { lanes: [lane('a', 'running')], now: 2 },
      { lanes: [lane('a', 'asking')], now: 3 },
    ])
    expect(r.map((x) => x.notices)).toEqual([[], ['a'], [], ['a']])
  })

  it('off means no notification and no badge', () => {
    const r = run([
      { lanes: [lane('a', 'running')], now: 0, enabled: false },
      { lanes: [lane('a', 'asking')], now: 1, enabled: false },
    ])
    expect(r).toEqual([{ notices: [], badge: 0 }, { notices: [], badge: 0 }])
  })
})

describe('notifyStep — the badge', () => {
  it('counts notified lanes that still need you, drops as each is answered, clears on focus', () => {
    const r = run([
      { lanes: [lane('a', 'running'), lane('b', 'running')], now: 0 },
      { lanes: [lane('a', 'asking'), lane('b', 'asking')], now: 1 },
      { lanes: [lane('a', 'running'), lane('b', 'asking')], now: 2 },
      { lanes: [lane('a', 'running'), lane('b', 'asking')], now: 3, focused: true },
      // Blurred again: b was seen, so it is not counted a second time.
      { lanes: [lane('a', 'running'), lane('b', 'asking')], now: 4 },
    ])
    expect(r.map((x) => x.badge)).toEqual([0, 2, 1, 0, 0])
  })

  it('a lane that ends or closes leaves the count', () => {
    const r = run([
      { lanes: [lane('a', 'running')], now: 0 },
      { lanes: [lane('a', 'asking')], now: 1 },
      { lanes: [lane('a', 'asking', { status: 'ended' })], now: 2 },
      { lanes: [], now: 3 },
    ])
    expect(r.map((x) => x.badge)).toEqual([0, 1, 0, 0])
  })
})

// Review L3.
describe('the badge counts only what main showed', () => {
  it('a notice main refused is never counted, on this pass or after the next blur', () => {
    const r = run([
      { lanes: [lane('a', 'running')], now: 0 },
      { lanes: [lane('a', 'asking')], now: 1, shown: false },
      { lanes: [lane('a', 'asking')], now: 2 },
    ])
    expect(r.map((x) => x.notices)).toEqual([[], ['a'], []])
    expect(r.map((x) => x.badge)).toEqual([0, 0, 0])
  })

  it('markShown marks only the stall it was sent for', () => {
    const book = notifyStep(emptyNotifyBook(), [lane('a', 'running')], 0, false, true).book
    const asking = notifyStep(book, [lane('a', 'asking')], 1, false, true).book
    expect(markShown(asking, 'a', 99)).toBe(asking)
    expect(markShown(asking, 'zz', 1)).toBe(asking)
    expect(markShown(asking, 'a', 1).stalls.a.shown).toBe(true)
  })
})

describe('noticeFor', () => {
  it('says project, lane and the question’s first line, nothing more', () => {
    const n = noticeFor(lane('t3', 'asking', { laneName: 'Code', question: 'Which branch?\nsecret file contents' }), 'asking')
    expect(n).toEqual({ terminalId: 't3', laneKey: 'k-t3', title: 'thing · Code', body: 'Which branch?' })
  })

  it('has fixed bodies when there is no question text, and for a coordinator', () => {
    expect(noticeFor(lane('t3', 'asking'), 'asking').body).toBe('Has a question for you')
    expect(noticeFor(coord('t0', 'waiting'), 'coordinator').body).toBe('Finished its turn and is waiting on you')
  })

  it('clips a long question', () => {
    expect([...noticeFor(lane('a', 'asking', { question: 'x'.repeat(400) }), 'asking').body]).toHaveLength(160)
  })
})

describe('the setting', () => {
  it('is on unless switched off', () => {
    expect(notificationsEnabledFrom(null)).toBe(true)
    expect(notificationsEnabledFrom('1')).toBe(true)
    expect(notificationsEnabledFrom('0')).toBe(false)
  })
})

describe('needsYouLanes', () => {
  it('takes role and project from the tab, phase and question from the session', () => {
    const tabs = [{ id: 't0', key: 'k0', projectId: 'p1', roleId: 'operator' }, { id: 't1', key: 'k1', projectId: 'p1', roleId: 'code', ended: true }, { id: 't2', key: 'k2' }]
    const sessions = [
      { terminalId: 't0', projectName: 'dir', status: 'active', phase: 'waiting' },
      { terminalId: 't1', projectName: 'dir', status: 'active', phase: 'asking', question: 'Q?' },
    ] as never
    const projects = [{ id: 'p1', name: 'Thing', roster: [{ id: 'operator', name: 'Operator' }, { id: 'code', name: 'Code' }] }]
    const lanes = needsYouLanes(tabs, sessions, projects, (_s, role) => role?.name ?? 'Session')
    expect(lanes).toEqual([
      { terminalId: 't0', laneKey: 'k0', projectId: 'p1', projectName: 'Thing', laneName: 'Operator', roleId: 'operator', status: 'active', phase: 'waiting', question: undefined },
      { terminalId: 't1', laneKey: 'k1', projectId: 'p1', projectName: 'Thing', laneName: 'Code', roleId: 'code', status: 'ended', phase: 'asking', question: 'Q?' },
    ])
  })
})

describe('the jump (⌘J)', () => {
  const lanes = [
    coord('c1', 'waiting', { projectId: 'p2' }),
    lane('w1', 'waiting'),
    lane('a2', 'asking', { projectId: 'p2' }),
    coord('c0', 'running'),
    lane('a1', 'asking'),
    coord('c2', 'waiting'),
  ]
  const queue = needsYouQueue(lanes, ['p1', 'p2'])

  it('lists askers first, then waiting coordinators, by project, across all projects', () => {
    expect(queue.map((l) => l.terminalId)).toEqual(['a1', 'a2', 'c2', 'c1'])
  })

  it('goes to the next one after the current lane, and wraps', () => {
    expect(nextNeedsYou(queue, 'a1')?.terminalId).toBe('a2')
    expect(nextNeedsYou(queue, 'c2')?.terminalId).toBe('c1')
    expect(nextNeedsYou(queue, 'c1')?.terminalId).toBe('a1')
  })

  it('starts at the first when the current lane needs nothing, or there is none', () => {
    expect(nextNeedsYou(queue, 'w1')?.terminalId).toBe('a1')
    expect(nextNeedsYou(queue, null)?.terminalId).toBe('a1')
  })

  it('is null when nothing needs you', () => {
    expect(nextNeedsYou(needsYouQueue([lane('w', 'running'), coord('c', 'running')]), 'w')).toBeNull()
  })
})
