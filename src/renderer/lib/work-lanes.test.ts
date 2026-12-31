import { describe, it, expect } from 'vitest'
import { workLanesOf } from './work-lanes'

const ROSTER = [{ id: 'research', name: 'Research', accent: '#5ac8fa' }, { id: 'operator', name: 'Operator' }, { id: 'code', name: 'Code' }, { id: 'review', name: 'Review' }]

describe('workLanesOf', () => {
  it('the Operator lane\'s role first, then the roster\'s order', () => {
    expect(workLanesOf(ROSTER, 'operator', 'p1', [], []).map((l) => l.roleId)).toEqual(['operator', 'research', 'code', 'review'])
  })

  it('a role with no open lane has no phase and no lane to open', () => {
    expect(workLanesOf(ROSTER, 'operator', 'p1', [{ id: 't1', projectId: 'p1', roleId: 'code', ended: true }, { id: 't2', projectId: 'p2', roleId: 'code' }], [{ terminalId: 't1', phase: 'running' }, { terminalId: 't2', phase: 'running' }])[2])
      .toEqual({ roleId: 'code', name: 'Code', accent: undefined, phase: undefined, needsYou: false, terminalId: null, open: 0 })
  })

  it('several lanes of one role are one row: it asks when one asks, and is busy when one is busy', () => {
    const tabs = [{ id: 't1', projectId: 'p1', roleId: 'code' }, { id: 't2', projectId: 'p1', roleId: 'code' }, { id: 't3', projectId: 'p1', roleId: 'review' }, { id: 't4', projectId: 'p1', roleId: 'research' }]
    const rows = workLanesOf(ROSTER, 'operator', 'p1', tabs, [{ terminalId: 't1', phase: 'waiting' }, { terminalId: 't2', phase: 'running' }, { terminalId: 't3', phase: 'approval' }, { terminalId: 't4', phase: 'idle', startupScreen: true }])
    expect(rows.map((r) => [r.roleId, r.phase, r.needsYou, r.terminalId, r.open])).toEqual([
      ['operator', undefined, false, null, 0], ['research', 'idle', true, 't4', 1], ['code', 'running', false, 't1', 2], ['review', 'approval', true, 't3', 1],
    ])
  })
})
