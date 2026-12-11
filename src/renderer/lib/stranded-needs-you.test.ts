// REVIEW F4 (2026-12-08): a lane whose composer may hold a message of Operator's that never became a
// turn receives nothing else until the person sends or clears it. On a coordinator that stops every
// report announcement, and only its own pane said so. It is now a needs-you item: the rail's phase
// word, ⌘J, and a notification while the window is unfocused.
import { describe, it, expect } from 'vitest'
import type { AgentSession } from '../../shared/types'
import { needsYouKind, needsYouLanes, needsYouQueue, noticeFor, notifyStep, emptyNotifyBook, type NeedsYouLane } from './needs-you'
import { markStranded, noteDraftKey, clearUnsentInput, onStrandedChange, strandedSubmission } from './lane-keystrokes'

const lane = (o: Partial<NeedsYouLane> = {}): NeedsYouLane => ({
  terminalId: 't1', laneKey: 'k1', projectName: 'Proj', laneName: 'Operator', roleId: 'operator', status: 'active', phase: 'waiting', ...o,
})

describe('the kind', () => {
  it('is its own, after a startup screen and before a coordinator between turns', () => {
    expect(needsYouKind(lane({ stranded: true }))).toBe('stranded')
    expect(needsYouKind(lane({ stranded: true, phase: 'running', roleId: 'code' }))).toBe('stranded')
    expect(needsYouKind(lane({ stranded: true, phase: 'asking' }))).toBe('asking')
    expect(needsYouKind(lane({ stranded: true, status: 'ended' }))).toBeNull()
    const q = needsYouQueue([lane({ terminalId: 'c' }), lane({ terminalId: 's', roleId: 'code', phase: 'running', stranded: true }), lane({ terminalId: 'u', startupScreen: true })])
    expect(q.map((l) => l.terminalId)).toEqual(['u', 's', 'c'])
  })

  it('is read from lane-keystrokes for each tab', () => {
    const tabs = [{ id: 't1', key: 'k1', projectId: 'p', roleId: 'operator' }, { id: 't2', key: 'k2', projectId: 'p', roleId: 'code' }]
    const sessions = tabs.map((t) => ({ id: `s-${t.id}`, terminalId: t.id, status: 'active', phase: 'waiting', projectName: 'P' })) as unknown as AgentSession[]
    const lanes = needsYouLanes(tabs, sessions, [{ id: 'p', name: 'P', roster: [] }], () => 'x', (id) => id === 't1')
    expect(lanes.map((l) => [l.terminalId, l.stranded])).toEqual([['t1', true], ['t2', undefined]])
  })

  it('notifies once when a lane becomes stranded while the window is unfocused, and says what it is', () => {
    let r = notifyStep(emptyNotifyBook(), [lane({ roleId: 'code', phase: 'running' })], 0, false, true)
    r = notifyStep(r.book, [lane({ roleId: 'code', phase: 'running', stranded: true })], 1000, false, true)
    expect(r.notices).toEqual([{ terminalId: 't1', laneKey: 'k1', title: 'Proj · Operator', body: 'A message from Operator may be stuck in its composer' }])
    r = notifyStep(r.book, [lane({ roleId: 'code', phase: 'running', stranded: true })], 2000, false, true)
    expect(r.notices).toEqual([])
    expect(noticeFor(lane(), 'stranded').body).toBe('A message from Operator may be stuck in its composer')
  })
})

describe('the rail hears every change to the flag', () => {
  it('set, made the person\'s by a key, and cleared', () => {
    const heard: string[] = []
    const off = onStrandedChange((id) => heard.push(id))
    markStranded('f4-a', 'the task', 1)
    expect(heard).toEqual(['f4-a'])
    // A key typed into it makes the text the person's: still a draft, no longer stranded.
    noteDraftKey('f4-a', { key: 'x' })
    expect(strandedSubmission('f4-a')).toBeUndefined()
    expect(heard).toEqual(['f4-a', 'f4-a'])
    markStranded('f4-b', 'other', 1)
    clearUnsentInput('f4-b')
    expect(heard).toEqual(['f4-a', 'f4-a', 'f4-b', 'f4-b'])
    off()
  })
})

describe('wiring', () => {
  const view = (import.meta.glob('../views/DashboardView.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../views/DashboardView.tsx']
  const item = (import.meta.glob('../components/sidebar/SessionItem.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../components/sidebar/SessionItem.tsx']

  it('the notifier and ⌘J both read the flag', () => {
    expect(view.match(/needsYouLanes\([^;]*\(id\) => !!strandedSubmission\(id\),/g)).toHaveLength(2)
  })

  // Notify on decision (2026-12-11): both callers pass the turn floor, so a coordinator's stale
  // question from an earlier turn reads the same in the notifier and in ⌘J.
  it('the notifier and ⌘J both pass the turn floor from the notify book', () => {
    expect(view.match(/needsYouLanes\([^;]*\(id\) => notifyBookRef\.current\.turnFloor\?\.\[id\]\)/g)).toHaveLength(2)
  })

  it('the rail row shows it as a needs-you word', () => {
    expect(item).toMatch(/useSyncExternalStore\(onStrandedChange, \(\) => !!session\.terminalId && !!strandedSubmission\(session\.terminalId\)\)/)
    expect(item).toMatch(/unsent \? 'unsent message'/)
    expect(item).toMatch(/const needsYou = status === 'asking' \|\| status === 'approval' \|\| unsent/)
  })
})
