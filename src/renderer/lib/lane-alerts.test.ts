import { describe, it, expect } from 'vitest'
import type { ProjectTask } from '../../shared/types'
import {
  owedTask, coordinatorTabFor, taskStateWords, alertLine, askingDue, alertStillTrue, enqueueAlert, dropAlert,
  ASKING_ALERT_AFTER_MS, type AskingBook, type LaneAlert,
} from './lane-alerts'

const task = (over: Partial<ProjectTask> = {}): ProjectTask => ({
  id: 'task-1', text: 'Fix the badge\nwith details', roleId: 'code', status: 'running', terminalId: 't3',
  claudeSessionId: 'S3', fromRoleId: 'operator', createdAt: '2026-12-07T10:00:00Z', startedAt: '2026-12-07T10:00:00Z', ...over,
})
const lane = { terminalId: 't3', projectId: 'p1', roleId: 'code', claudeSessionId: 'S3', laneName: 'Code' }

describe('owedTask', () => {
  it('is the lane’s newest task when a coordinator dispatched it and no report came since', () => {
    expect(owedTask(lane, [task()], [])?.id).toBe('task-1')
  })

  it('is owed whatever the status: a question ends the turn, and the turn end closes the task', () => {
    expect(owedTask(lane, [task({ status: 'done', doneAt: '2026-12-07T10:05:00Z' })], [])?.id).toBe('task-1')
  })

  it('nothing once the lane reported after the task started', () => {
    expect(owedTask(lane, [task()], [{ terminalId: 't3', projectId: 'p1', at: '2026-12-07T10:30:00Z' }])).toBeNull()
  })

  it('a report from before the task (or another project) does not count', () => {
    expect(owedTask(lane, [task()], [{ terminalId: 't3', projectId: 'p1', at: '2026-12-07T09:00:00Z' }])?.id).toBe('task-1')
    expect(owedTask(lane, [task()], [{ terminalId: 't3', projectId: 'p2', at: '2026-12-07T10:30:00Z' }])?.id).toBe('task-1')
  })

  it('nothing for a task the user started, or one another worker dispatched', () => {
    expect(owedTask(lane, [task({ fromRoleId: undefined })], [])).toBeNull()
    expect(owedTask(lane, [task({ fromRoleId: 'research' })], [])).toBeNull()
  })

  it('only the newest task counts: a later task from the user replaces the coordinator’s', () => {
    const later = task({ id: 'task-2', fromRoleId: undefined, startedAt: '2026-12-07T11:00:00Z' })
    expect(owedTask(lane, [task(), later], [])).toBeNull()
  })

  it('matches by session id, so a previous run’s t3 is not this lane', () => {
    expect(owedTask(lane, [task({ claudeSessionId: 'OLD' })], [])).toBeNull()
  })

  it('never for a coordinator’s own lane', () => {
    expect(owedTask({ ...lane, roleId: 'operator' }, [task()], [])).toBeNull()
  })
})

describe('coordinatorTabFor', () => {
  const tabs = [
    { id: 't0', key: 'k0', projectId: 'p1', roleId: 'operator' },
    { id: 't9', key: 'k9', projectId: 'p2', roleId: 'operator' },
    { id: 't3', key: 'k3', projectId: 'p1', roleId: 'code' },
  ]
  it('is the dispatching role’s tab in the lane’s project', () => {
    expect(coordinatorTabFor(lane, { fromRoleId: 'operator' }, tabs)?.id).toBe('t0')
  })
  it('never the lane itself, and nothing when that role has no tab there', () => {
    expect(coordinatorTabFor({ terminalId: 't0', projectId: 'p1' }, { fromRoleId: 'operator' }, tabs)).toBeNull()
    expect(coordinatorTabFor({ terminalId: 't3', projectId: 'p3' }, { fromRoleId: 'operator' }, tabs)).toBeNull()
  })
})

describe('the lines', () => {
  it('asking names the lane and the question’s first line', () => {
    expect(alertLine('asking', { laneName: 'Code', question: 'Which branch?\nlong text' }))
      .toBe('[Operator] Code is waiting on a question only the user can answer: Which branch?')
    expect(alertLine('asking', { laneName: 'Code' })).toBe('[Operator] Code is waiting on a question only the user can answer.')
  })

  it('gone names the lane, the task state and the task', () => {
    expect(alertLine('gone', { laneName: 'Code' }, task(), 'blocked'))
      .toBe('[Operator] Code ended without reporting; its task is blocked (task task-1: Fix the badge)')
  })

  it('task state words', () => {
    expect(taskStateWords({ status: 'running', blockedAt: 'x' }, false)).toBe('blocked')
    expect(taskStateWords({ status: 'running' }, false)).toMatch(/^unfinished/)
    expect(taskStateWords({ status: 'running' }, false, 'abandoned')).toBe('abandoned')
    expect(taskStateWords({ status: 'abandoned' }, false)).toBe('abandoned')
    expect(taskStateWords({ status: 'done' }, true)).toMatch(/task_status/)
    expect(taskStateWords({ status: 'done' }, false)).toMatch(/^closed by Operator/)
  })
})

describe('askingDue', () => {
  const asking = (phase: string, status = 'active') => [{ ...lane, phase, status }]
  it('once per stall, after the delay', () => {
    const book: AskingBook = new Map()
    expect(askingDue(book, asking('asking'), 0)).toEqual([])
    expect(askingDue(book, asking('asking'), ASKING_ALERT_AFTER_MS - 1)).toEqual([])
    expect(askingDue(book, asking('asking'), ASKING_ALERT_AFTER_MS).map((l) => l.terminalId)).toEqual(['t3'])
    expect(askingDue(book, asking('asking'), ASKING_ALERT_AFTER_MS * 5)).toEqual([])
  })

  it('an answer resets it, so the next question is a new stall', () => {
    const book: AskingBook = new Map()
    askingDue(book, asking('asking'), 0)
    askingDue(book, asking('asking'), ASKING_ALERT_AFTER_MS)
    askingDue(book, asking('running'), ASKING_ALERT_AFTER_MS + 1)
    expect(book.size).toBe(0)
    askingDue(book, asking('asking'), ASKING_ALERT_AFTER_MS + 2)
    expect(askingDue(book, asking('asking'), ASKING_ALERT_AFTER_MS * 2 + 2)).toHaveLength(1)
  })

  it('a question answered inside the delay is never due', () => {
    const book: AskingBook = new Map()
    askingDue(book, asking('asking'), 0)
    askingDue(book, asking('running'), 1000)
    expect(askingDue(book, asking('running'), ASKING_ALERT_AFTER_MS)).toEqual([])
  })

  it('an ended lane is not asking', () => {
    const book: AskingBook = new Map()
    askingDue(book, asking('asking', 'ended'), 0)
    expect(askingDue(book, asking('asking', 'ended'), ASKING_ALERT_AFTER_MS)).toEqual([])
  })
})

describe('the queue', () => {
  const a: LaneAlert = { kind: 'asking', laneTerminalId: 't3', line: 'x' }
  it('queues a line once per coordinator', () => {
    const q = new Map<string, LaneAlert[]>()
    expect(enqueueAlert(q, 'k0', a)).toBe(true)
    expect(enqueueAlert(q, 'k0', a)).toBe(false)
    expect(q.get('k0')).toHaveLength(1)
  })

  it('drops the written line by identity, keeping one queued while it was in flight', () => {
    const q = new Map<string, LaneAlert[]>()
    enqueueAlert(q, 'k0', a)
    const head = q.get('k0')![0]
    const b: LaneAlert = { kind: 'gone', laneTerminalId: 't4', line: 'y' }
    enqueueAlert(q, 'k0', b)
    dropAlert(q, 'k0', head)
    expect(q.get('k0')).toEqual([b])
    dropAlert(q, 'k0', b)
    expect(q.has('k0')).toBe(false)
  })

  it('drops an asking line whose question was answered before it went out', () => {
    expect(alertStillTrue(a, [{ terminalId: 't3', phase: 'asking', status: 'active' }])).toBe(true)
    expect(alertStillTrue(a, [{ terminalId: 't3', phase: 'running', status: 'active' }])).toBe(false)
    expect(alertStillTrue(a, [])).toBe(false)
    expect(alertStillTrue({ ...a, kind: 'gone' }, [])).toBe(true)
  })
})
