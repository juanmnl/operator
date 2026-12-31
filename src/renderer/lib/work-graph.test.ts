import { describe, it, expect } from 'vitest'
import { buildWorkGraph, cameFrom, cameOf, chainOf, citedIn, dayKey, dayLabel, firstLine, isLive, needsYou, nodeName, laneNotOpen, laneOfTask, shownDays, shownWork, stateWord, WORK_NODES_MAX, WORK_OLD_OPEN_MAX, WORK_TAB_LABEL, type WorkDispatch, type WorkInput, type WorkLane, type WorkReport, type WorkState, type WorkTask } from './work-graph'

const LANES: WorkLane[] = [
  { roleId: 'operator', name: 'Operator' }, { roleId: 'research', name: 'Research' }, { roleId: 'code', name: 'Code', lanes: [{ terminalId: 'tc', phase: 'running' }] }, { roleId: 'review', name: 'Review' },
]
// Local times, so that the day split is at local midnight on any machine.
const iso = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).toISOString()
const task = (id: string, over: Partial<WorkTask>): WorkTask => ({ id, text: id, roleId: 'code', status: 'done', fromRoleId: 'operator', createdAt: iso(30, 9), ...over })
const report = (id: number, over: Partial<WorkReport> = {}): WorkReport => ({ id, at: iso(30, 10), roleId: 'code', headline: `report ${id}`, ...over })
const graph = (over: Partial<WorkInput>) => buildWorkGraph({ tasks: [], dispatches: [], reports: [], lanes: LANES, coordinator: 'operator', seenThrough: null, ...over })
const states = (g: ReturnType<typeof graph>) => Object.fromEntries(g.nodes.map((n) => [n.key, n.state]))

describe('the tab\'s name', () => {
  it('is one constant', () => { expect(WORK_TAB_LABEL).toBe('Work') })
})

describe('citedIn', () => {
  it('reads report numbers and nothing else', () => {
    expect(citedIn('Review #415; #412 has the cause (#415 again)')).toEqual([415, 412])
    expect(citedIn('colour #ff9f45, #123456, issue#7, a#8, PR-#9x, &#39; and /#44')).toEqual([])
    expect(citedIn('#12\nsee (#13), "#14".')).toEqual([12, 13, 14])
    expect(citedIn('#0 and #')).toEqual([])
  })
})

describe('firstLine', () => {
  it('is the first line with text, without a delivery header', () => {
    expect(firstLine('\n\n  Build the tab  \nmore')).toBe('Build the tab')
    expect(firstLine('[Operator · message from Operator] Fix the list\nmore')).toBe('Fix the list')
    expect(firstLine('[x] not a header that long ' + 'y'.repeat(90))).toContain('not a header')
    expect(firstLine('   ')).toBe('')
  })
})

describe('nodes', () => {
  it('a task is in the column of the lane that received it, a report in the column of the lane that filed it', () => {
    const g = graph({ tasks: [task('a', { roleId: 'review', text: 'Review the change\nsecond line' })], reports: [report(7, { roleId: 'research', headline: 'Found it' })] })
    expect(g.nodes.map((n) => [n.key, n.kind, n.lane, n.from, n.title])).toEqual([['t:a', 'task', 'review', 'operator', 'Review the change'], ['r:7', 'report', 'research', null, 'Found it']])
  })

  it('a task the user sent has no sender, and so has one whose sender is not a lane of the project', () => {
    const g = graph({ tasks: [task('a', { fromRoleId: undefined }), task('b', { fromRoleId: 'gone' })] })
    expect(g.nodes.map((n) => n.from)).toEqual([null, null])
  })

  it('a task with no lane, or for a role the project does not have, is not drawn; nor is a report of such a role', () => {
    const g = graph({ tasks: [task('a', { roleId: undefined }), task('b', { roleId: 'gone' })], reports: [report(1, { roleId: 'gone' }), report(2, { roleId: null })] })
    expect(g.nodes).toEqual([])
  })

  it('are ordered by time, a report before a task of the same instant, whatever the order of the inputs', () => {
    const tasks = [task('late', { createdAt: iso(30, 12) }), task('same', { createdAt: iso(30, 10) }), task('early', { createdAt: iso(30, 8) })]
    const a = graph({ tasks, reports: [report(3)] }).nodes.map((n) => n.key)
    const b = graph({ tasks: [...tasks].reverse(), reports: [report(3)] }).nodes.map((n) => n.key)
    expect(a).toEqual(['t:early', 'r:3', 't:same', 't:late'])
    expect(b).toEqual(a)
  })

  it('a task is placed by when it was handed out, so one that waits in the queue keeps its row when it starts', () => {
    const queued = graph({ tasks: [task('a', { status: 'queued', createdAt: iso(29, 23) }), task('b', { createdAt: iso(30, 8) })] })
    const started = graph({ tasks: [task('a', { status: 'running', createdAt: iso(29, 23), startedAt: iso(30, 9, 5) }), task('b', { createdAt: iso(30, 8) })] })
    expect([queued.nodes[0].day, new Date(queued.nodes[0].ms).getHours()]).toEqual(['2026-12-29', 23])
    expect(started.nodes.map((n) => [n.key, n.ms])).toEqual(queued.nodes.map((n) => [n.key, n.ms]))
  })

  it('the day is the local day: one minute either side of midnight', () => {
    const g = graph({ tasks: [task('a', { createdAt: iso(29, 23, 59) }), task('b', { createdAt: iso(30, 0, 0) })] })
    expect(g.nodes.map((n) => n.day)).toEqual(['2026-12-29', '2026-12-30'])
    expect([dayKey(Date.parse(iso(30, 0))), dayLabel('2026-12-30'), dayLabel('2026-12-30', true)]).toEqual(['2026-12-30', 'Wed 30 Dec', '30 Dec'])
  })
})

describe('a task\'s state', () => {
  it('a finished task is ended, and not seen when it ended after the last look', () => {
    const tasks = [task('old', { doneAt: iso(30, 9) }), task('new', { doneAt: iso(30, 11) }), task('gone', { status: 'abandoned', doneAt: iso(30, 8) })]
    expect(states(graph({ tasks, seenThrough: Date.parse(iso(30, 10)) }))).toEqual({ 't:old': 'ended', 't:new': 'unseen', 't:gone': 'ended' })
    expect(states(graph({ tasks }))).toEqual({ 't:old': 'ended', 't:new': 'ended', 't:gone': 'ended' })
  })

  it('two open tasks in one lane: the newer is the one the lane is on, the older waits', () => {
    const tasks = [task('first', { status: 'running', startedAt: iso(30, 9) }), task('second', { status: 'running', startedAt: iso(30, 10) })]
    expect(states(graph({ tasks }))).toEqual({ 't:first': 'waiting', 't:second': 'running' })
  })

  it('the open task of a lane that asks needs you; of an idle or closed lane it waits', () => {
    const tasks = [task('a', { status: 'running', roleId: 'research' })]
    const lanes = (over: Partial<WorkLane>) => LANES.map((l) => (l.roleId === 'research' ? { ...l, ...over } : l))
    expect(states(graph({ tasks, lanes: lanes({ lanes: [{ terminalId: 'tr', phase: 'asking', asks: 'asking' }] }) }))['t:a']).toBe('needs-you')
    expect(states(graph({ tasks, lanes: lanes({ lanes: [{ terminalId: 'tr', phase: 'waiting' }] }) }))['t:a']).toBe('waiting')
    expect(states(graph({ tasks, lanes: lanes({}) }))['t:a']).toBe('waiting')
    expect(states(graph({ tasks, lanes: lanes({ lanes: [{ terminalId: 'tr', phase: 'compacting' }] }) }))['t:a']).toBe('running')
  })

  it('a queued task waits, and a blocked one is blocked whatever its lane does', () => {
    const tasks = [task('q', { status: 'queued' }), task('none', { status: undefined }), task('b', { status: 'running', blockedAt: iso(30, 9, 30) })]
    expect(states(graph({ tasks }))).toEqual({ 't:q': 'waiting', 't:none': 'waiting', 't:b': 'blocked' })
  })

  it('a restarted lane: its tasks stay in the role\'s column', () => {
    const g = graph({ tasks: [task('a', { status: 'done' }), task('b', { status: 'running', startedAt: iso(30, 11) })] })
    expect(g.nodes.map((n) => n.lane)).toEqual(['code', 'code'])
  })
})

describe('dispatch records', () => {
  const d = (id: string, outcome: string, over: Partial<WorkDispatch> = {}): WorkDispatch => ({ id, at: iso(30, 11), fromRoleId: 'review', toRoleId: 'code', task: `do ${id}`, outcome, ...over })

  it('held for approval and not delivered are nodes; one that reached a lane is not, nor is a reply\'s delivery', () => {
    const g = graph({ dispatches: [
      d('held', 'pending-approval'), d('und', 'undelivered'), d('rej', 'rejected'), d('stale', 'stale'), d('una', 'unassigned', { toRoleId: undefined }),
      d('hop', 'hop-limit'), d('pair', 'pair-brake'), d('paused', 'paused'),
      d('sent', 'sent'), d('launched', 'launched'), d('queued', 'queued'), d('held-typing', 'held'), d('retiring', 'retiring'), d('reply', 'undelivered', { replyId: 'x' }),
    ] })
    expect(Object.fromEntries(g.nodes.map((n) => [n.key, n.kind]))).toEqual({
      'd:held': 'held', 'd:und': 'stopped', 'd:rej': 'stopped', 'd:stale': 'stopped', 'd:una': 'stopped', 'd:hop': 'stopped', 'd:pair': 'stopped', 'd:paused': 'stopped',
    })
    expect(g.byKey.get('d:held')).toMatchObject({ lane: 'code', from: 'review', state: 'held', title: 'do held' })
  })

  it('a dispatch to a role the project does not have is in its sender\'s column', () => {
    const g = graph({ dispatches: [d('a', 'unassigned', { toRoleId: undefined }), d('b', 'unassigned', { toRoleId: 'nobody', fromRoleId: undefined })] })
    expect(g.nodes.map((n) => [n.lane, n.from])).toEqual([['review', 'review'], ['operator', null]])
  })
})

describe('citations', () => {
  const reports = [report(412, { at: iso(30, 9, 31), roleId: 'research' }), report(415, { at: iso(30, 10, 47) }), report(500, { at: iso(30, 13) })]

  it('a task cites the reports of this project that were filed before it, oldest first', () => {
    const g = graph({ reports, tasks: [task('a', { roleId: 'review', createdAt: iso(30, 10, 50), text: 'Review (#415); #412 has the cause. Not #500 (later), #999 (not ours).' })] })
    expect(g.byKey.get('t:a')!.cites).toEqual([412, 415])
  })

  it('a report of a role the project does not have is not cited', () => {
    const g = graph({ reports: [report(7, { roleId: 'gone', at: iso(30, 8) })], tasks: [task('a', { text: 'see #7' })] })
    expect(g.nodes.map((n) => [n.key, n.cites])).toEqual([['t:a', []]])
  })
})

describe('needsYou and isLive, the two rules', () => {
  const all: WorkState[] = ['running', 'waiting', 'ended', 'unseen', 'needs-you', 'blocked', 'filed', 'report-unseen', 'held', 'stopped']
  it('Needs you counts a lane that asks, a blocked task and a dispatch held for approval', () => {
    expect(all.filter((state) => needsYou({ state }))).toEqual(['needs-you', 'blocked', 'held'])
  })
  it('live rows are open work: a task handed to a lane and not finished, and a held dispatch', () => {
    const lanes = LANES.map((l) => (l.roleId === 'research' ? { ...l, lanes: [{ terminalId: 'tr', phase: 'asking', asks: 'asking' as const }] } : l))
    const g = graph({ lanes, tasks: [
      task('run', { status: 'running' }), task('ask', { status: 'running', roleId: 'research' }), task('blocked', { status: 'running', roleId: 'review', blockedAt: iso(30, 9) }),
      task('between', { status: 'running', roleId: 'operator' }), task('queued', { status: 'queued' }), task('done', {}),
    ], reports: [report(1)], dispatches: [
      { id: 'h', at: iso(30, 11), fromRoleId: 'review', toRoleId: 'code', task: 'x', outcome: 'pending-approval' },
      { id: 'u', at: iso(30, 11), fromRoleId: 'review', toRoleId: 'code', task: 'x', outcome: 'undelivered' },
    ] })
    expect(g.nodes.filter(isLive).map((n) => `${n.key} ${n.state}`).sort()).toEqual(['d:h held', 't:ask needs-you', 't:between waiting', 't:blocked blocked', 't:run running'])
  })
})

describe('the chain of a node', () => {
  // research task t1 → #412 → code task t2 → #415 → review task t3 (cites both) → #417 → code task t4.
  const tasks = [
    task('t1', { roleId: 'research', createdAt: iso(30, 9, 2) }),
    task('t2', { createdAt: iso(30, 9, 34), text: 'Key the list by lane (#412)' }),
    task('t3', { roleId: 'review', createdAt: iso(30, 10, 50), text: 'Review #415; #412 has the cause' }),
    task('t4', { createdAt: iso(30, 11, 42), text: 'Keep the selection (#417)', status: 'running' }),
    task('other', { createdAt: iso(30, 9, 5) }),
  ]
  const reports = [report(412, { at: iso(30, 9, 31), roleId: 'research' }), report(415, { at: iso(30, 10, 47) }), report(417, { at: iso(30, 11, 40), roleId: 'review' })]
  const withRefs = reports.map((r) => ({ ...r, taskId: { 412: 't1', 415: 't2', 417: 't3' }[r.id] }))
  const sorted = (s: Set<string>) => [...s].sort()

  it('version 1, no task knows its report: one step each way', () => {
    const g = graph({ tasks, reports })
    expect(g.nodes.every((n) => n.kind !== 'task' || n.reportId === undefined)).toBe(true)
    const c = chainOf(g, 't:t3')
    expect(sorted(c.keys)).toEqual(['r:412', 'r:415', 't:t3'])
    expect(c.links).toEqual([{ kind: 'cite', report: 'r:415', task: 't:t3' }, { kind: 'cite', report: 'r:412', task: 't:t3' }])
    expect(sorted(chainOf(g, 'r:412').keys)).toEqual(['r:412', 't:t2', 't:t3'])
    expect(sorted(chainOf(g, 't:other').keys)).toEqual(['t:other'])
    expect(chainOf(g, 'nothing')).toEqual({ keys: new Set(), links: [] })
  })

  it('with the report naming its task: the whole chain, both ways', () => {
    const g = graph({ tasks, reports: withRefs })
    expect(g.byKey.get('t:t3')!.reportId).toBe(417)
    const c = chainOf(g, 't:t3')
    expect(sorted(c.keys)).toEqual(['r:412', 'r:415', 'r:417', 't:t1', 't:t2', 't:t3', 't:t4'])
    expect(c.links).toContainEqual({ kind: 'own', task: 't:t3', report: 'r:417' })
    expect(c.links).toContainEqual({ kind: 'own', task: 't:t1', report: 'r:412' })
    expect(c.links).toContainEqual({ kind: 'cite', report: 'r:417', task: 't:t4' })
    // No link twice, though #412 is reached two ways.
    expect(new Set(c.links.map((l) => `${l.kind}:${l.report}:${l.task}`)).size).toBe(c.links.length)
  })

  it('with the task naming its report, the same', () => {
    const named = tasks.map((t) => ({ ...t, reportId: { t1: 412, t2: 415, t3: 417 }[t.id] }))
    expect(sorted(chainOf(graph({ tasks: named, reports }), 't:t1').keys)).toEqual(['r:412', 'r:415', 'r:417', 't:t1', 't:t2', 't:t3', 't:t4'])
  })

  it('a task does not cite its own report', () => {
    const g = graph({ tasks: [task('a', { text: 'Do it and file #1', createdAt: iso(30, 12) })], reports: [report(1, { at: iso(30, 11), taskId: 'a' })] })
    expect([g.byKey.get('t:a')!.cites, g.byKey.get('t:a')!.reportId]).toEqual([[], 1])
  })

  it('what a node came from and what came of it, nearest in time first', () => {
    const g = graph({ tasks, reports: withRefs })
    expect(cameFrom(g, g.byKey.get('t:t3')!).map((n) => n.key)).toEqual(['r:415', 'r:412'])
    expect(cameFrom(g, g.byKey.get('r:415')!).map((n) => n.key)).toEqual(['t:t2'])
    expect(cameOf(g, g.byKey.get('r:412')!).map((n) => n.key)).toEqual(['t:t2', 't:t3'])
    expect(cameOf(g, g.byKey.get('t:t3')!).map((n) => n.key)).toEqual(['r:417'])
  })
})

describe('a report\'s later fields', () => {
  it('branch, head and verdict are carried; the commit check is words beside the branch and never the state', () => {
    const g = graph({ base: 'main', seenThrough: 0, reports: [
      report(1, { branch: 'operator/x', head: '4c1d0aa', merged: true, verdict: 'pass' }), report(2, { branch: 'operator/y', head: '91be7f3', merged: false }), report(3),
      report(4, { branch: 'main', head: '77aa001', merged: true }), report(5, { head: '77aa002', merged: true }), report(6, { head: '77aa003', merged: false }), report(7, { branch: 'operator/z', head: '77aa004' }),
    ] })
    expect(g.nodes.map((n) => [n.state, n.branch, n.inBase, n.verdict])).toEqual([
      ['report-unseen', 'operator/x', 'in', 'pass'], ['report-unseen', 'operator/y', 'out', undefined], ['report-unseen', undefined, undefined, undefined],
      // True for the base branch itself, and with no branch: a lane in the main checkout, a lane with no commits.
      ['report-unseen', 'main', undefined, undefined], ['report-unseen', undefined, undefined, undefined], ['report-unseen', undefined, 'out', undefined],
      // Not asked, missing, or an error.
      ['report-unseen', 'operator/z', undefined, undefined],
    ])
  })

  it('a task with several reports has the newest of its own role; each report names its task', () => {
    const g = graph({ tasks: [task('a', {})], reports: [report(12, { roleId: 'review', taskId: 'a' }), report(11, { taskId: 'a' }), report(10, { taskId: 'a' }), report(9, { taskId: 'gone' })] })
    expect(g.byKey.get('t:a')!.reportId).toBe(11)
    expect([12, 11, 10, 9].map((n) => g.byKey.get(`r:${n}`)!.taskKey)).toEqual(['t:a', 't:a', 't:a', undefined])
    expect(cameFrom(g, g.byKey.get('r:10')!).map((n) => n.key)).toEqual(['t:a'])
  })
})

describe('which open lane holds a task', () => {
  const A = { terminalId: 't1', claudeSessionId: 's-a', phase: 'asking', asks: 'asking' as const }
  const B = { terminalId: 't2', claudeSessionId: 's-b', phase: 'running' }
  it('by the Claude session id first, then by the terminal id, then the only open lane, else none', () => {
    expect(laneOfTask({ claudeSessionId: 's-b', terminalId: 't1' }, [A, B])).toBe(B)
    expect(laneOfTask({ terminalId: 't2' }, [A, B])).toBe(B)
    expect(laneOfTask({}, [A])).toBe(A)
    expect(laneOfTask({ claudeSessionId: 's-x' }, [{ terminalId: 't9' }])).toEqual({ terminalId: 't9' })
    // The only open lane is not taken when both session ids are known and differ: the task's lane
    // is not open (suspended, for one), and this is another lane of the role.
    expect(laneOfTask({ claudeSessionId: 's-x' }, [A])).toBeNull()
    expect([laneNotOpen({ claudeSessionId: 's-x' }, [A]), laneNotOpen({ claudeSessionId: 's-x' }, []), laneNotOpen({}, []), laneNotOpen({}, [A, B]), laneNotOpen({ claudeSessionId: 's-x' }, [A, { terminalId: 't9' }])]).toEqual([true, true, true, false, false])
    expect(laneOfTask({}, [A, B])).toBeNull()
    expect(laneOfTask({}, [])).toBeNull()
  })
  it('after a restart has numbered the terminals again, the session id decides and a terminal id that now names another lane does not', () => {
    // The task was handed to session s-a in terminal t2. After the restart s-a is in t1 and t2 is s-b.
    expect(laneOfTask({ claudeSessionId: 's-a', terminalId: 't2' }, [A, B])).toBe(A)
    // Its session is not open any more: t2 is another lane now, and is not taken.
    expect(laneOfTask({ claudeSessionId: 's-gone', terminalId: 't2' }, [A, B])).toBeNull()
    // A lane whose session id is not known yet is taken by its terminal id.
    expect(laneOfTask({ claudeSessionId: 's-new', terminalId: 't3' }, [A, { terminalId: 't3' }])).toEqual({ terminalId: 't3' })
  })
  const two = LANES.map((l) => (l.roleId === 'code' ? { ...l, lanes: [A, B] } : l))
  it('two lanes of one role: each task takes the state of its own lane, and Open lane goes to it', () => {
    const g = graph({ lanes: two, tasks: [task('a', { status: 'running', claudeSessionId: 's-a', startedAt: iso(30, 9) }), task('b', { status: 'running', claudeSessionId: 's-b', startedAt: iso(30, 10) })] })
    expect(g.nodes.map((n) => [n.key, n.state, n.terminalId, n.guess, n.laneUnknown])).toEqual([['t:a', 'needs-you', 't1', undefined, undefined], ['t:b', 'running', 't2', undefined, undefined]])
    expect(g.asking).toEqual([])
  })
  it('a task that names neither of two open lanes waits, says its lane is not known, and never reads Needs you', () => {
    const g = graph({ lanes: two, tasks: [task('a', { status: 'running' })] })
    expect([g.nodes[0].state, g.nodes[0].terminalId, g.nodes[0].laneUnknown]).toEqual(['waiting', undefined, true])
    // The lane that asks holds no task that is known to be its own, so it is counted as a lane.
    expect(g.asking).toEqual([{ roleId: 'code', terminalId: 't1', asks: 'asking' }])
  })
  it('two open tasks of one lane: the one started last has the lane\'s state, both are marked as a guess', () => {
    const g = graph({ lanes: two, tasks: [task('a', { status: 'running', claudeSessionId: 's-b', startedAt: iso(30, 9) }), task('b', { status: 'running', claudeSessionId: 's-b', startedAt: iso(30, 10) }), task('c', { status: 'running', claudeSessionId: 's-a' })] })
    expect(g.nodes.map((n) => [n.key, n.state, n.guess])).toEqual(expect.arrayContaining([['t:a', 'waiting', true], ['t:b', 'running', true], ['t:c', 'needs-you', undefined]]))
  })
  it('a suspended lane\'s task is not shown on the role\'s other lane: it waits, its lane is not open, and the open lane keeps its own task', () => {
    // Lane A (s-a) is suspended and holds the newer task. Lane B (s-b) is open and asks about its own.
    const one = LANES.map((l) => (l.roleId === 'code' ? { ...l, lanes: [{ terminalId: 't2', claudeSessionId: 's-b', phase: 'asking', asks: 'asking' as const }] } : l))
    const g = graph({ lanes: one, tasks: [task('b', { status: 'running', claudeSessionId: 's-b', createdAt: iso(30, 9) }), task('a', { status: 'running', claudeSessionId: 's-a', createdAt: iso(30, 10) })] })
    expect(g.nodes.map((n) => [n.key, n.state, n.terminalId, n.laneClosed, n.laneUnknown, n.guess])).toEqual([['t:b', 'needs-you', 't2', undefined, undefined, undefined], ['t:a', 'waiting', undefined, true, undefined, undefined]])
    expect(g.asking).toEqual([])
  })

  it('a lane that waits on the user and holds no open task is listed, a lane with one is not', () => {
    const lanes = LANES.map((l) => (l.roleId === 'review' ? { ...l, lanes: [{ terminalId: 'tv', phase: 'approval', asks: 'approval' as const }] } : l.roleId === 'research' ? { ...l, lanes: [{ terminalId: 'tr', asks: 'stranded' as const }] } : l))
    const g = graph({ lanes, tasks: [task('a', { status: 'running', roleId: 'research' }), task('done', { roleId: 'review' })] })
    expect(g.asking).toEqual([{ roleId: 'review', terminalId: 'tv', asks: 'approval' }])
  })
  it('a task whose lane was closed before it finished says so, and a task with no sender has none', () => {
    const g = graph({ tasks: [task('a', { status: 'abandoned', doneAt: iso(30, 12), fromRoleId: undefined }), task('b', {})], seenThrough: Date.parse(iso(30, 11)) })
    expect(g.nodes.map((n) => [stateWord(n), n.from])).toEqual([['Lane closed, not seen', null], ['Turn ended', 'operator']])
    expect(nodeName(g.nodes[0], 'Code')).toContain('lane closed, not seen')
  })
})

describe('shownWork', () => {
  const mk = (tasks: WorkTask[], dispatches: WorkDispatch[] = []) => graph({ tasks, dispatches }).nodes
  it('a new day hides nothing that is open: the open work of the day before is drawn under its own day', () => {
    const before = mk([task('ended', { createdAt: iso(29, 23, 30) }), task('run', { status: 'running', createdAt: iso(29, 23, 40) }), task('blocked', { status: 'running', roleId: 'review', blockedAt: iso(29, 23, 50), createdAt: iso(29, 23, 45) })],
      [{ id: 'h', at: iso(29, 23, 58), fromRoleId: 'review', toRoleId: 'code', task: 'x', outcome: 'pending-approval' }])
    expect(shownWork(before, { extra: 0 }).nodes.map((n) => n.key)).toEqual(['t:ended', 't:run', 't:blocked', 'd:h'])
    const after = [...before, ...mk([task('new', { createdAt: iso(30, 0, 2) })])]
    const s = shownWork(after, { extra: 0 })
    expect(s.nodes.map((n) => n.key)).toEqual(['t:run', 't:blocked', 'd:h', 't:new'])
    expect(s.nodes.filter(needsYou).map((n) => n.key)).toEqual(['t:blocked', 'd:h'])
    expect([s.days, s.earlier, s.olderOpen]).toEqual([['2026-12-30'], { day: '2026-12-29', count: 1 }, 0])
  })
  it('the selected node is drawn whatever its day', () => {
    const nodes = mk([task('old', { createdAt: iso(28, 9) }), task('new', { createdAt: iso(30, 9) })])
    expect(shownWork(nodes, { extra: 0 }).nodes.map((n) => n.key)).toEqual(['t:new'])
    expect(shownWork(nodes, { extra: 0, selected: 't:old' }).nodes.map((n) => n.key)).toEqual(['t:old', 't:new'])
  })
  it('the bound: of many old open tasks the newest are drawn and the rest are folded; work that needs the user never is', () => {
    const old = Array.from({ length: WORK_OLD_OPEN_MAX + 5 }, (_, k) => task(`o${k}`, { status: 'running', createdAt: iso(1 + k, 9) }))
    const nodes = mk([...old, task('stuck', { status: 'running', roleId: 'review', blockedAt: iso(1, 8), createdAt: iso(1, 8) }), task('new', { createdAt: iso(30, 9) })])
    const s = shownWork(nodes, { extra: 0 })
    expect(s.olderOpen).toBe(5)
    expect(s.nodes.map((n) => n.key)).toEqual(['t:stuck', ...old.slice(5).map((t) => `t:${t.id}`), 't:new'])
    const all = shownWork(nodes, { extra: 0, allOpen: true })
    expect([all.olderOpen, all.nodes.length]).toEqual([0, WORK_OLD_OPEN_MAX + 7])
  })
  it('Show <day> names the nearest earlier day that has rows left, and passes a day whose rows are all drawn', () => {
    const nodes = mk([task('e28', { createdAt: iso(28, 9) }), task('e28b', { createdAt: iso(28, 10) }), task('open29', { status: 'running', createdAt: iso(29, 9) }), task('new', { createdAt: iso(30, 9) })])
    const s = shownWork(nodes, { extra: 0 })
    expect([s.nodes.map((n) => n.key), s.earlier]).toEqual([['t:open29', 't:new'], { day: '2026-12-28', count: 2 }])
    expect(shownWork(nodes, { extra: 2 }).earlier).toBeNull()
    expect(shownWork(mk([task('open29', { status: 'running', createdAt: iso(29, 9) }), task('new', { createdAt: iso(30, 9) })]), { extra: 0 }).earlier).toBeNull()
  })

  it('nothing at all gives nothing', () => {
    expect(shownWork([], { extra: 0 })).toEqual({ nodes: [], days: [], earlier: null, olderOpen: 0 })
  })
})

describe('shownDays', () => {
  const day = (d: number, n: number) => Array.from({ length: n }, (_, k) => task(`${d}-${k}`, { createdAt: iso(d, 9, k % 60) }))
  it('the last day with records, and one more for each day asked for', () => {
    const nodes = graph({ tasks: [...day(27, 2), ...day(29, 3), ...day(30, 4)] }).nodes
    expect(shownDays(nodes, 0)).toEqual({ shown: ['2026-12-30'], earlier: { day: '2026-12-29', count: 3 } })
    expect(shownDays(nodes, 1)).toEqual({ shown: ['2026-12-29', '2026-12-30'], earlier: { day: '2026-12-27', count: 2 } })
    expect(shownDays(nodes, 9)).toEqual({ shown: ['2026-12-27', '2026-12-29', '2026-12-30'], earlier: null })
    expect(shownDays([], 0)).toEqual({ shown: [], earlier: null })
  })
  it('past 300 nodes the oldest day asked for is folded away again, and the newest day is always whole', () => {
    const nodes = graph({ tasks: [...day(28, 200), ...day(29, 200), ...day(30, 90)] }).nodes
    expect(shownDays(nodes, 2)).toEqual({ shown: ['2026-12-29', '2026-12-30'], earlier: { day: '2026-12-28', count: 200 } })
    const big = graph({ tasks: day(30, WORK_NODES_MAX + 20) }).nodes
    expect(shownDays(big, 0).shown).toEqual(['2026-12-30'])
  })
})

describe('a node\'s name', () => {
  it('says what it is, its lane, its state and its time', () => {
    const g = graph({ tasks: [task('a', { status: 'running', createdAt: iso(30, 11, 18), text: 'Build the tab' })], reports: [report(416, { at: iso(30, 11, 15), headline: 'Spec' })] })
    expect(nodeName(g.byKey.get('t:a')!, 'Code')).toBe('Task to Code, running, 11:18: Build the tab')
    expect(nodeName(g.byKey.get('r:416')!, 'Code')).toBe('Report #416 from Code, 11:15: Spec')
  })
})
