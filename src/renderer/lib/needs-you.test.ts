import { describe, it, expect, vi } from 'vitest'
import {
  needsYouKind, needsYouLanes, needsYouQueue, nextNeedsYou, notifyStep, noticeFor, emptyNotifyBook, notificationsEnabledFrom,
  notificationsEnabled, setNotificationsEnabled, onNotificationsChange,
  markShown, badgeOf, endsWithQuestion, endingQuestion, turnEndQuestion, NEEDS_YOU_ORDER, NOTIFYING_KINDS,
  CLOSING_PARAGRAPH_MAX, QUESTION_WINDOW, questionLine,
  COORDINATOR_SETTLE_MS, type NeedsYouLane, type NotifyBook,
} from './needs-you'
import type { AgentSession, NarrationEntry } from '../../shared/types'

const lane = (terminalId: string, phase: string, extra: Partial<NeedsYouLane> = {}): NeedsYouLane => ({
  terminalId, laneKey: `k-${terminalId}`, projectId: 'p1', projectName: 'thing', laneName: terminalId, roleId: 'code', status: 'active', phase, ...extra,
})
const coord = (terminalId: string, phase: string, extra: Partial<NeedsYouLane> = {}) => lane(terminalId, phase, { roleId: 'operator', laneName: 'Operator', ...extra })

/** Run `notifyStep` over a sequence of (lanes, now, focused) and collect what it said. Each
 *  notice is shown unless the step says `shown: false`, and the badge is then re-read, as main's
 *  needs-you-watch does. */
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
    expect(needsYouKind(coord('c', 'waiting', { decision: 'Merge it?' }))).toBe('decision')
    // A worker's question is not the person's to answer.
    expect(needsYouKind(lane('w', 'waiting', { decision: 'Merge it?' }))).toBeNull()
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

  it('a coordinator whose turn ends on a question notifies only after it has settled, once', () => {
    const asks = { decision: 'Merge it into main?' }
    const r = run([
      { lanes: [coord('c', 'running')], now: 0 },
      { lanes: [coord('c', 'waiting', asks)], now: 1000 },
      { lanes: [coord('c', 'waiting', asks)], now: 1000 + COORDINATOR_SETTLE_MS - 1 },
      { lanes: [coord('c', 'waiting', asks)], now: 1000 + COORDINATOR_SETTLE_MS },
      { lanes: [coord('c', 'waiting', asks)], now: 1000 + COORDINATOR_SETTLE_MS * 3 },
    ])
    expect(r.map((x) => x.notices)).toEqual([[], [], [], ['c'], []])
    expect(r.map((x) => x.badge)).toEqual([0, 0, 0, 1, 1])
  })

  // User report 2026-12-11: a notification every time a coordinator was simply done.
  it('a coordinator whose turn ends on a statement notifies nothing and is not in the badge, but is in the jump', () => {
    const r = run([
      { lanes: [coord('c', 'running')], now: 0 },
      { lanes: [coord('c', 'waiting')], now: 1000 },
      { lanes: [coord('c', 'waiting')], now: 1000 + COORDINATOR_SETTLE_MS },
      { lanes: [coord('c', 'waiting')], now: 1000 + COORDINATOR_SETTLE_MS * 3 },
    ])
    expect(r.flatMap((x) => x.notices)).toEqual([])
    expect(r.map((x) => x.badge)).toEqual([0, 0, 0, 0])
    expect(needsYouQueue([coord('c', 'waiting')]).map((l) => l.terminalId)).toEqual(['c'])
  })

  it('a turn on a question that continues inside the settle window does not notify (a queued prompt)', () => {
    const asks = { decision: 'Merge it into main?' }
    const r = run([
      { lanes: [coord('c', 'running')], now: 0 },
      { lanes: [coord('c', 'waiting', asks)], now: 1000 },
      { lanes: [coord('c', 'running')], now: 2000 },
      { lanes: [coord('c', 'running')], now: 1000 + COORDINATOR_SETTLE_MS + 1 },
    ])
    expect(r.flatMap((x) => x.notices)).toEqual([])
  })

  it('the question arriving a pass after the phase still notifies, timed from the turn end', () => {
    const asks = { decision: 'Merge it into main?' }
    const r = run([
      { lanes: [coord('c', 'running')], now: 0 },
      { lanes: [coord('c', 'waiting')], now: 1000 },
      { lanes: [coord('c', 'waiting', asks)], now: 2000 },
      { lanes: [coord('c', 'waiting', asks)], now: 1000 + COORDINATOR_SETTLE_MS },
    ])
    expect(r.map((x) => x.notices)).toEqual([[], [], [], ['c']])
  })

  it('a coordinator already waiting on a question when first seen is not news', () => {
    const asks = { decision: 'Merge it into main?' }
    const r = run([
      { lanes: [coord('c', 'waiting', asks)], now: 0 },
      { lanes: [coord('c', 'waiting', asks)], now: 60_000 },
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

  it('has fixed bodies when there is no question text', () => {
    expect(noticeFor(lane('t3', 'asking'), 'asking').body).toBe('Has a question for you')
    expect(noticeFor(coord('t0', 'waiting'), 'decision').body).toBe('Is waiting on your decision')
  })

  it('a coordinator\'s question: its first line, clipped like a question', () => {
    expect(noticeFor(coord('t0', 'waiting', { decision: 'Merge it into main?' }), 'decision').body).toBe('Merge it into main?')
    expect([...noticeFor(coord('t0', 'waiting', { decision: `${'x'.repeat(400)}?` }), 'decision').body]).toHaveLength(160)
  })

  it('only a plain coordinator turn end is a kind that does not notify; decision comes before it in the jump', () => {
    expect(NEEDS_YOU_ORDER.filter((k) => !NOTIFYING_KINDS.has(k))).toEqual(['coordinator'])
    expect(NEEDS_YOU_ORDER.indexOf('decision')).toBe(NEEDS_YOU_ORDER.indexOf('coordinator') - 1)
    const q = needsYouQueue([coord('c1', 'waiting'), coord('c2', 'waiting', { decision: 'Ship?' }), lane('a', 'asking')])
    expect(q.map((l) => l.terminalId)).toEqual(['a', 'c2', 'c1'])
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

  // The view sends main the new value from this call, before the window can be closed (#5182 H2).
  it('says so at once when it is switched, with the new value already in place', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } })
    const seen: boolean[] = []
    const off = onNotificationsChange(() => { seen.push(notificationsEnabled()) })
    setNotificationsEnabled(false)
    setNotificationsEnabled(true)
    expect(seen).toEqual([false, true])
    off()
    setNotificationsEnabled(false)
    expect(seen).toHaveLength(2)
    vi.unstubAllGlobals()
  })
})

// Main says whose question it is (review #5182 H1). Without it, a lane first seen asking is not news.
describe('whose question it is', () => {
  const step = (book: NotifyBook, l: NeedsYouLane, now: number) => notifyStep(book, [l], now, false, true)
  it('the lane\'s own question is news in its first report, once', () => {
    let r = step(emptyNotifyBook(), lane('a', 'asking', { question: 'Q?', askedHere: true }), 0)
    expect(r.notices).toHaveLength(1)
    r = step(r.book, lane('a', 'asking', { question: 'Q?', askedHere: true }), 1000)
    expect(r.notices).toEqual([])
  })
  it('an earlier process\'s question is not, even after another phase', () => {
    let r = step(emptyNotifyBook(), lane('a', 'waiting'), 0)
    r = step(r.book, lane('a', 'asking', { question: 'Q?', askedHere: false }), 1000)
    expect(r.notices).toEqual([])
    expect(step(r.book, lane('a', 'asking', { question: 'Q?', askedHere: false }), 9000).notices).toEqual([])
  })
  it('a question of unknown time follows the phase, as before', () => {
    expect(step(emptyNotifyBook(), lane('a', 'asking'), 0).notices).toEqual([])
    const r = step(emptyNotifyBook(), lane('a', 'running'), 0)
    expect(step(r.book, lane('a', 'asking'), 1000).notices).toHaveLength(1)
  })
  it('an approval is not a question: an old question does not silence it', () => {
    const r = step(emptyNotifyBook(), lane('a', 'running'), 0)
    expect(step(r.book, lane('a', 'approval', { askedHere: false }), 1000).notices).toHaveLength(1)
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

describe('the project a notification names', () => {
  const sessions = [{ terminalId: 't1', projectName: 'mantel-7f5340', status: 'active', phase: 'asking', question: 'Which branch?' }] as never
  const roster = [{ id: 'review', name: 'Review' }]

  it('a worktree lane is named by its project and role, not by its folder', () => {
    const tabs = [{ id: 't1', key: 'k1', cwd: '/Users/x/.operator/worktrees/mantel-7f5340', projectId: 'p1', roleId: 'review' }]
    const [lane] = needsYouLanes(tabs, sessions, [{ id: 'p1', name: 'mantel', path: '/Users/x/Developer/mantel', roster }], (_s, role) => role?.name ?? 'Session')
    expect(noticeFor(lane, 'asking')).toEqual({ terminalId: 't1', laneKey: 'k1', title: 'mantel · Review', body: 'Which branch?' })
  })

  it('a worktree lane whose project is not known is named by the project part of its folder', () => {
    const tabs = [{ id: 't1', key: 'k1', cwd: '/Users/x/.operator/worktrees/mantel-7f5340' }]
    const [lane] = needsYouLanes(tabs, sessions, [], () => 'Session')
    expect(noticeFor(lane, 'asking').title).toBe('mantel · Session')
  })

  it('two projects with the same name are told apart in the title', () => {
    const tabs = [{ id: 't1', key: 'k1', cwd: '/Users/x/clients/mantel', projectId: 'p2', roleId: 'review' }]
    const projects = [
      { id: 'p1', name: 'mantel', path: '/Users/x/Developer/mantel', roster },
      { id: 'p2', name: 'mantel', path: '/Users/x/clients/mantel', roster },
    ]
    const [lane] = needsYouLanes(tabs, sessions, projects, (_s, role) => role?.name ?? 'Session')
    expect(noticeFor(lane, 'asking').title).toBe('mantel (clients) · Review')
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

describe('endsWithQuestion: the last paragraph of the answer asks the person something', () => {
  it('a question mark at the end, after trailing space, brackets and emphasis', () => {
    expect(endsWithQuestion('Done. Should I merge it into main?')).toBe(true)
    expect(endsWithQuestion('Should I merge it?  \n\n')).toBe(true)
    expect(endsWithQuestion('**Should I merge it?**')).toBe(true)
    expect(endsWithQuestion('_Merge now?_')).toBe(true)
    expect(endsWithQuestion('Run `npm test` again?')).toBe(true)
    expect(endsWithQuestion('Should I name it "Ready"?')).toBe(true)
    expect(endsWithQuestion('¿Le pongo «Listo»?')).toBe(true)
    expect(endsWithQuestion('(merge it into main?)')).toBe(true)
  })

  it('the last paragraph that asks', () => {
    expect(endsWithQuestion('Merged.\n\nWant me to release it too?')).toBe(true)
    expect(endingQuestion('Merged.\n\nWant me to release it?\nOr leave it for now?')).toBe('Want me to release it?\nOr leave it for now?')
  })

  // Review #3718 M2: 56 of 2,785 real turn endings asked one or two paragraphs before a closing line.
  it('a question followed by up to two short closing paragraphs that ask nothing', () => {
    const decisions = '**Decisions for you:**\n1. **Where do owners see it?** Contabilidad only, or also home?\n2. Rename the badge?'
    expect(endingQuestion(`${decisions}\n\nAnswer those and I'll start v1 once PRs #639 and #640 have merged.`)).toBe(decisions)
    expect(endsWithQuestion('Two things to decide: cover A or B?\n\nIf the screenshots look right, say "merge".')).toBe(true)
    expect(endsWithQuestion('Should Code start it next?\n\nDesign is still on the mockups.\n\nFiles are in `dev/results/`.')).toBe(true)
  })

  it('not further back than the last three paragraphs', () => {
    expect(QUESTION_WINDOW).toBe(3)
    expect(endsWithQuestion('Should Code start it next?\n\nOne.\n\nTwo.\n\nThree.')).toBe(false)
  })

  it(`not past a closing paragraph longer than ${CLOSING_PARAGRAPH_MAX} characters`, () => {
    expect(CLOSING_PARAGRAPH_MAX).toBe(300)
    const at = (n: number) => `Should I merge it?\n\n${'x'.repeat(n - 1)}.`
    expect(endsWithQuestion(at(CLOSING_PARAGRAPH_MAX))).toBe(true)
    expect(endsWithQuestion(at(CLOSING_PARAGRAPH_MAX + 1))).toBe(false)
  })

  it('a code block or a table after the question cancels it', () => {
    expect(endsWithQuestion('Should I run it?\n\n```\nnpm test\n```\n\nDone.')).toBe(false)
    expect(endsWithQuestion('Which one?\n\n| a | b |\n|---|---|\n| 1 | 2 |')).toBe(false)
    expect(endsWithQuestion('Which one?\n\n| a | b |\n\nPick one.')).toBe(false)
  })

  // Review #3718 L3.
  it('a question mark inside a closing quote or code span is quoted, not asked', () => {
    expect(endsWithQuestion('The old wording was "Ready?"')).toBe(false)
    expect(endsWithQuestion('The old wording was “Ready?”')).toBe(false)
    expect(endsWithQuestion('The ad line stays «¿Qué necesitas para abrir?»')).toBe(false)
    expect(endsWithQuestion('Removed the flag `--force?`')).toBe(false)
  })

  it('a statement, or a question mark inside the text, is not a question', () => {
    expect(endsWithQuestion('Dispatched to Code. Waiting for its report.')).toBe(false)
    expect(endsWithQuestion('The flag `--resume?` is not valid.')).toBe(false)
    expect(endsWithQuestion('')).toBe(false)
  })

  it('a message that ends in a fenced code block is not a question, even with ? inside the code', () => {
    expect(endsWithQuestion('Here is the check:\n\n```ts\nconst ok = a?.b ?? c?\n```')).toBe(false)
    expect(endsWithQuestion('Is this right?\n```\nx?\n```')).toBe(false)
    // An unclosed fence still ends the message in code.
    expect(endsWithQuestion('Run this:\n```\nwhat?')).toBe(false)
    // A question after the block counts.
    expect(endsWithQuestion('```\nx\n```\nShall I commit it?')).toBe(true)
  })

  it('a Spanish question counts because it ends with ?; a ¿…? in mid-paragraph does not (review #3718 L1)', () => {
    expect(endsWithQuestion('Listo. ¿Hago el merge a main?')).toBe(true)
    expect(endsWithQuestion('Hice el merge. Listo.')).toBe(false)
    expect(endsWithQuestion('El anuncio dice «¿Qué necesitas para abrir?» en la primera lámina.')).toBe(false)
    expect(endsWithQuestion('¿Hago el merge a main? Dime y sigo.')).toBe(false)
  })
})

describe('turnEndQuestion: only the answer prose that ended the latest turn', () => {
  const at = (ms: number) => new Date(ms).toISOString()
  const text = (t: string, ms: number): NarrationEntry => ({ kind: 'text', text: t, timestamp: at(ms) })
  const thinking = (t: string, ms: number): NarrationEntry => ({ kind: 'thinking', text: t, timestamp: at(ms) })
  const tool = (ms: number): NarrationEntry => ({ kind: 'tool', text: 'Bash', timestamp: at(ms) })
  const user = (ms: number): NarrationEntry => ({ kind: 'user', text: 'go on', timestamp: at(ms) })

  it('the newest prose, with thinking after it skipped', () => {
    expect(turnEndQuestion([user(0), text('Merge it?\nOr wait for QA?', 10)])).toBe('Or wait for QA?')
    expect(turnEndQuestion([user(0), text('Merge it?', 10), thinking('should I wait?', 11)])).toBe('Merge it?')
  })

  // Review #3718 L2: the first line was often a lead-in.
  it('the line shown is the last one that asks, not the lead-in', () => {
    expect(turnEndQuestion([text('Still waiting on you:\n1. **#702:** should I merge it now?\n2. **Site builder:** should Code start it next?', 10)]))
      .toBe('Site builder: should Code start it next?')
    expect(turnEndQuestion([text('**Two calls for you:**\n- **M20:** segment or select everywhere?\n- **L16:** keep the boxed card?\n\nCode is rebasing.', 10)]))
      .toBe('L16: keep the boxed card?')
    expect(questionLine('### Ship it now?')).toBe('Ship it now?')
    expect(questionLine('> Ship it now?')).toBe('Ship it now?')
  })

  it('the line is plain text: markers and bold dropped', () => {
    expect(turnEndQuestion([text('Done.\n\n**Should I merge it?**', 10)])).toBe('Should I merge it?')
    expect(turnEndQuestion([text('- Release it now?', 10)])).toBe('Release it now?')
  })

  it('thinking does not count: a question only thought is not asked', () => {
    expect(turnEndQuestion([user(0), thinking('Should I ask them?', 10)])).toBeUndefined()
    expect(turnEndQuestion([user(0), text('Merged.', 10), thinking('Should I release?', 11)])).toBeUndefined()
  })

  it('a tool call after the question means the turn went on; a prompt after it began a new turn', () => {
    expect(turnEndQuestion([user(0), text('Merge it?', 10), tool(11)])).toBeUndefined()
    expect(turnEndQuestion([text('Merge it?', 10), user(20)])).toBeUndefined()
    expect(turnEndQuestion([])).toBeUndefined()
    expect(turnEndQuestion(undefined)).toBeUndefined()
  })

  // Review #3718 M1, entries in the shape the tailer gives the 2.1.299 idle compaction
  // (transcript-compact.test.ts): the summary is a `user` entry marked `aside: 'compaction'`.
  it('an idle compaction summary or a local command echo after the question does not end it', () => {
    const reprime: NarrationEntry = { kind: 'user', text: 'This session is being continued from a previous conversation…', timestamp: at(3_300_000), aside: 'compaction' }
    const echo: NarrationEntry = { kind: 'user', text: '<bash-input>ls</bash-input>', timestamp: at(3_400_000), aside: 'echo' }
    expect(turnEndQuestion([user(0), text('Merge it?', 10), reprime], 5)).toBe('Merge it?')
    expect(turnEndQuestion([user(0), text('Merge it?', 10), reprime, echo], 5)).toBe('Merge it?')
    // A real prompt after it still ends it.
    expect(turnEndQuestion([user(0), text('Merge it?', 10), reprime, user(3_500_000)], 5)).toBeUndefined()
  })

  it('a question older than the turn that just ended does not count', () => {
    // The last turn (begun by a task notification, which the narration leaves out) wrote no prose:
    // the question from the turn before is still the newest entry.
    expect(turnEndQuestion([user(0), text('Merge it?', 10)], 50)).toBeUndefined()
    expect(turnEndQuestion([user(0), text('Merge it?', 60)], 50)).toBe('Merge it?')
  })
})

describe('end to end: sessions → needsYouLanes → notifyStep, with the turn floor from the book', () => {
  const projects = [{ id: 'p1', name: 'thing', roster: [{ id: 'operator', name: 'Operator' }] }] as never
  const tabs = [{ id: 'c', key: 'k-c', projectId: 'p1', roleId: 'operator' }]
  const session = (phase: string, messages: NarrationEntry[]): AgentSession =>
    ({ id: 's', terminalId: 'c', phase, status: 'active', messages, projectName: 'thing' }) as unknown as AgentSession
  const text = (t: string, ms: number): NarrationEntry => ({ kind: 'text', text: t, timestamp: new Date(ms).toISOString() })

  function drive(steps: Array<{ phase: string; messages: NarrationEntry[]; now: number }>) {
    let book = emptyNotifyBook()
    const out: string[][] = []
    for (const st of steps) {
      const lanes = needsYouLanes(tabs, [session(st.phase, st.messages)], projects, () => 'Operator', () => false, (id) => book.turnFloor?.[id])
      const r = notifyStep(book, lanes, st.now, false, true)
      book = r.book
      out.push(r.notices.map((n) => n.body))
    }
    return out
  }

  it('a question written in the turn that ended notifies with its first line', () => {
    const q = [text('Merged.\n\nRelease it now?', 5_000)]
    const r = drive([
      { phase: 'waiting', messages: [], now: 0 },
      { phase: 'running', messages: [], now: 1_000 },
      { phase: 'waiting', messages: q, now: 6_000 },
      { phase: 'waiting', messages: q, now: 6_000 + COORDINATOR_SETTLE_MS },
    ])
    expect(r).toEqual([[], [], [], ['Release it now?']])
  })

  it('an unanswered question keeps its badge and its place across an idle compaction, and is not announced again', () => {
    const q = [text('Merged.\n\nRelease it now?', 5_000)]
    const reprime: NarrationEntry = { kind: 'user', text: 'This session is being continued from a previous conversation…', timestamp: new Date(3_305_000).toISOString(), aside: 'compaction' }
    let book = emptyNotifyBook()
    const step = (phase: string, messages: NarrationEntry[], now: number) => {
      const lanes = needsYouLanes(tabs, [session(phase, messages)], projects, () => 'Operator', () => false, (id) => book.turnFloor?.[id])
      const r = notifyStep(book, lanes, now, false, true)
      book = r.book
      for (const n of r.notices) book = markShown(book, n.terminalId, book.stalls[n.terminalId]?.since)
      return { notices: r.notices.length, badge: badgeOf(book, false, true), kind: book.stalls.c?.kind, queue: needsYouQueue(lanes).length }
    }
    step('waiting', [], 0)
    step('running', [], 1_000)
    step('waiting', q, 6_000)
    expect(step('waiting', q, 6_000 + COORDINATOR_SETTLE_MS)).toEqual({ notices: 1, badge: 1, kind: 'decision', queue: 1 })
    // About 55 minutes later Claude Code compacts the idle lane; the phase stays `waiting`.
    expect(step('waiting', [...q, reprime], 3_310_000)).toEqual({ notices: 0, badge: 1, kind: 'decision', queue: 1 })
    expect(step('waiting', [...q, reprime], 3_320_000)).toEqual({ notices: 0, badge: 1, kind: 'decision', queue: 1 })
  })

  it('a stale question from an earlier turn, still the newest entry, does not notify', () => {
    const q = [text('Release it now?', 500)]
    const r = drive([
      { phase: 'waiting', messages: q, now: 1_000 },
      // A turn the narration has no prose for (a task notification), then back to waiting.
      { phase: 'running', messages: q, now: 2_000 },
      { phase: 'waiting', messages: q, now: 3_000 },
      { phase: 'waiting', messages: q, now: 3_000 + COORDINATOR_SETTLE_MS },
    ])
    expect(r.flat()).toEqual([])
  })
})

// Review #3718 L4: the Settings copy names every kind that notifies, and says a plain coordinator
// turn end does not.
describe('the notifications setting says what notifies', () => {
  const prefs = (import.meta.glob('../components/prefs/PrefsView.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../components/prefs/PrefsView.tsx']
  const copy = prefs.slice(prefs.indexOf('While Operator is in the background'), prefs.indexOf('</p>', prefs.indexOf('While Operator is in the background')))

  it('names questions, approvals, the startup screen, the unsent message and a coordinator\'s question', () => {
    expect(copy).toContain('a question or approval it is waiting on')
    expect(copy).toContain('a screen it stopped at when it started')
    expect(copy).toContain('a message from Operator left unsent in its input box')
    expect(copy).toContain('a coordinator that ends its turn by asking you something')
    expect(copy).toContain('A&nbsp;coordinator that is simply done does not notify')
  })

  it('binds each sentence\'s first word and the last word', () => {
    // Every sentence after the first starts with a word bound to the next.
    for (const start of copy.split(/\.\s+/).slice(1).filter(Boolean)) expect(start).toMatch(/^\S+&nbsp;/)
    expect(copy.trimEnd()).toMatch(/&nbsp;\S+\.$/)
  })
})
