import { describe, it, expect } from 'vitest'
import { NOTIFYING_KINDS } from './needs-you'
import { laneAsks, workLanesOf } from './work-lanes'

const ROSTER = [{ id: 'research', name: 'Research', accent: '#5ac8fa' }, { id: 'operator', name: 'Operator' }, { id: 'code', name: 'Code' }, { id: 'review', name: 'Review' }]

describe('workLanesOf', () => {
  it('the Operator lane\'s role first, then the roster\'s order', () => {
    expect(workLanesOf(ROSTER, 'operator', 'p1', [], []).map((l) => l.roleId)).toEqual(['operator', 'research', 'code', 'review'])
  })

  it('a role with no open lane has no lanes and no lane to open; an ended lane and another project\'s are not counted', () => {
    expect(workLanesOf(ROSTER, 'operator', 'p1', [{ id: 't1', projectId: 'p1', roleId: 'code', ended: true }, { id: 't2', projectId: 'p2', roleId: 'code' }], [{ terminalId: 't1', phase: 'running' }, { terminalId: 't2', phase: 'running' }])[2])
      .toEqual({ roleId: 'code', name: 'Code', accent: undefined, lanes: [], terminalId: null, open: 0 })
  })

  it('several lanes of one role are one row that keeps each lane apart, with its session id, its phase and whether it asks', () => {
    const tabs = [{ id: 't1', projectId: 'p1', roleId: 'code' }, { id: 't2', projectId: 'p1', roleId: 'code' }, { id: 't3', projectId: 'p1', roleId: 'review' }, { id: 't4', projectId: 'p1', roleId: 'research' }]
    const rows = workLanesOf(ROSTER, 'operator', 'p1', tabs, [{ terminalId: 't1', phase: 'waiting' }, { terminalId: 't2', phase: 'asking' }, { terminalId: 't3', phase: 'approval' }, { terminalId: 't4', phase: 'idle', startupScreen: true }], (id) => `s-${id}`)
    expect(rows[2]).toEqual({
      roleId: 'code', name: 'Code', accent: undefined, terminalId: 't2', open: 2,
      lanes: [{ terminalId: 't1', claudeSessionId: 's-t1', phase: 'waiting', asks: null }, { terminalId: 't2', claudeSessionId: 's-t2', phase: 'asking', asks: 'asking' }],
    })
    expect(rows.map((r) => [r.roleId, r.terminalId, r.lanes.map((l) => l.asks)])).toEqual([['operator', null, []], ['research', 't4', ['startup']], ['code', 't2', [null, 'asking']], ['review', 't3', ['approval']]])
  })

  it('needs you is the app\'s rule: a composer that holds a message never sent counts, an ended lane does not', () => {
    const tabs = [{ id: 't1', projectId: 'p1', roleId: 'code' }, { id: 't2', projectId: 'p1', roleId: 'review' }]
    const rows = workLanesOf(ROSTER, 'operator', 'p1', tabs, [{ terminalId: 't1', phase: 'waiting' }, { terminalId: 't2', phase: 'asking', status: 'ended' }], undefined, (id) => id === 't1')
    expect([rows[2].lanes[0].asks, rows[3].lanes[0].asks]).toEqual(['stranded', null])
  })

  it('an Operator lane between two turns is not counted; one whose turn ended on a question is, as on the Dock badge', () => {
    const tabs = [{ id: 't0', projectId: 'p1', roleId: 'operator' }, { id: 't1', projectId: 'p1', roleId: 'code' }]
    const sessions = [{ terminalId: 't0', phase: 'waiting' }, { terminalId: 't1', phase: 'waiting' }]
    expect(workLanesOf(ROSTER, 'operator', 'p1', tabs, sessions)[0].lanes[0].asks).toBeNull()
    const asked = workLanesOf(ROSTER, 'operator', 'p1', tabs, sessions, undefined, undefined, () => 'Which of the two should ship?')
    // Only a coordinator's turn end is a question to the user; a worker's goes to its coordinator.
    expect([asked[0].lanes[0].asks, asked[2].lanes[0].asks]).toEqual(['decision', null])
    expect([laneAsks('coordinator'), laneAsks('decision'), laneAsks('asking'), laneAsks('approval'), laneAsks('startup'), laneAsks('stranded'), laneAsks(null)]).toEqual([null, 'decision', 'asking', 'approval', 'startup', 'stranded', null])
    // The kinds counted are the ones the app notifies for.
    expect((['asking', 'approval', 'startup', 'stranded', 'decision', 'coordinator'] as const).filter((k) => laneAsks(k))).toEqual([...NOTIFYING_KINDS])
  })
})
