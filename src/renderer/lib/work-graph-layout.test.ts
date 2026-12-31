import { describe, it, expect } from 'vitest'
import { buildWorkGraph, chainOf, type WorkLane, type WorkReport, type WorkTask } from './work-graph'
import { alongColumn, chainPaths, layoutWork, roundedPath, rowTitled, titlesBeside, WORK_BESIDE_MIN, WORK_GUTTER, WORK_ROW_H, WORK_ROW_TITLED_H, type WorkLayout } from './work-graph-layout'

const ROLES = ['operator', 'research', 'code', 'review', 'design', 'infra', 'qa', 'docs', 'data', 'ops', 'extra']
const lanesOf = (n: number): WorkLane[] => ROLES.slice(0, n).map((roleId) => ({ roleId, name: roleId, phase: roleId === 'code' ? 'running' : undefined }))
const iso = (h: number, m = 0, day = 30) => new Date(2026, 11, day, h, m).toISOString()
const task = (id: string, over: Partial<WorkTask>): WorkTask => ({ id, text: id, roleId: 'code', status: 'done', fromRoleId: 'operator', createdAt: iso(9), ...over })
const report = (id: number, over: Partial<WorkReport> = {}): WorkReport => ({ id, at: iso(10), roleId: 'code', headline: `report ${id}`, ...over })

// research t1 → #412 → code t2 → #415 → review t3 (cites both, sent by code) → code t4 running.
const TASKS = [
  task('t1', { roleId: 'research', createdAt: iso(9, 2) }),
  task('t2', { createdAt: iso(9, 34), text: 'Key the list by lane (#412)' }),
  task('t3', { roleId: 'review', fromRoleId: 'code', createdAt: iso(10, 50), text: 'Review #415; #412 has the cause' }),
  task('t4', { createdAt: iso(11, 42), text: 'Keep the selection (#415)', status: 'running' }),
  task('self', { roleId: 'operator', fromRoleId: undefined, createdAt: iso(11, 50), text: 'Read #415' }),
]
const REPORTS = [report(412, { at: iso(9, 31), roleId: 'research' }), report(415, { at: iso(10, 47) })]
const graphOf = (lanes: number, tasks = TASKS, reports = REPORTS) => buildWorkGraph({ tasks, dispatches: [], reports, lanes: lanesOf(lanes), coordinator: 'operator', seenThrough: null })
const lay = (width: number, lanes = 6, over: Partial<Parameters<typeof layoutWork>[0]> = {}, g = graphOf(lanes)) =>
  layoutWork({ nodes: g.nodes, lanes: ROLES.slice(0, lanes), width, earlier: false, ...over })

const orthogonal = (pts: ReadonlyArray<readonly [number, number]>) => pts.every((p, k) => k === 0 || p[0] === pts[k - 1][0] || p[1] === pts[k - 1][1])

describe('the titles rule', () => {
  it('beside every row from 160 px of room, one pixel either side', () => {
    const at = WORK_GUTTER + 6 * 52 + WORK_BESIDE_MIN
    expect([titlesBeside(at - 1, 6), titlesBeside(at, 6), titlesBeside(at + 1, 6)]).toEqual([false, true, true])
  })
  it('at 360 and 426 px with six lanes under live rows only; at 603 and 903 px beside', () => {
    expect([360, 426, 603, 903].map((w) => titlesBeside(w, 6))).toEqual([false, false, true, true])
    expect([rowTitled({ open: true }, false), rowTitled({ open: false }, false), rowTitled({ open: false }, true)]).toEqual([true, false, true])
  })
  it('a live row is taller with its title under it, and no row is when titles are beside', () => {
    const narrow = lay(360)
    expect(narrow.rows.map((r) => [r.key, r.h, !!r.under])).toContainEqual(['t:t4', WORK_ROW_TITLED_H, true])
    expect(narrow.rows.filter((r) => r.key !== 't:t4').every((r) => r.h === WORK_ROW_H && !r.under)).toBe(true)
    expect(lay(603).rows.every((r) => r.h === WORK_ROW_H && !r.under)).toBe(true)
  })
  it('a title under a node starts at the node when 190 px are free to its right, and ends at the edge when not', () => {
    const g = graphOf(6, [task('a', { status: 'running', roleId: 'research' }), task('b', { status: 'running', roleId: 'infra', createdAt: iso(9, 5) })], [])
    const l = lay(360, 6, {}, g)
    expect(l.byKey.get('t:a')!.under).toEqual({ left: l.colX.research - 6, maxWidth: 360 - l.colX.research - 8 })
    expect(l.byKey.get('t:b')!.under).toEqual({ right: 8, maxWidth: 360 - WORK_GUTTER - 12 })
  })
})

describe('columns', () => {
  it.each([[360, 6, 51], [426, 6, 56], [603, 6, 52], [903, 6, 52], [360, 1, 52], [360, 9, 34]])('%i px, %i lanes: %i px a column, inside the panel', (width, lanes, colW) => {
    const l = lay(width, lanes)
    expect(l.colW).toBe(colW)
    expect(l.contentW).toBe(width)
    expect(Math.max(...Object.values(l.colX)) + colW / 2).toBeLessThanOrEqual(width)
  })
  it('ten and eleven lanes at 360 px do not fit at 32 px a column: the content is wider than the panel', () => {
    expect([lay(360, 10).colW, lay(360, 10).contentW]).toEqual([32, WORK_GUTTER + 10 * 32 + 8])
    expect([lay(360, 11).colW, lay(360, 11).contentW]).toEqual([32, WORK_GUTTER + 11 * 32 + 8])
  })
  it('the first lane is the first column, then the order given', () => {
    const l = lay(603)
    expect(ROLES.slice(0, 6).map((r) => l.colX[r])).toEqual([70, 122, 174, 226, 278, 330])
  })
})

describe('rows', () => {
  it('one node a row, oldest at the top, each in its lane\'s column', () => {
    const l = lay(603)
    expect(l.rows.map((r) => r.key)).toEqual(['t:t1', 'r:412', 't:t2', 'r:415', 't:t3', 't:t4', 't:self'])
    expect(new Set(l.rows.map((r) => r.y)).size).toBe(l.rows.length)
    for (const r of l.rows) expect(r.x).toBe(l.colX[r.node.lane])
  })

  it('a node added later moves no row that is there', () => {
    const before = lay(360)
    const g = graphOf(6, [...TASKS, task('new', { createdAt: iso(12), status: 'running', roleId: 'review' })])
    const after = lay(360, 6, {}, g)
    for (const r of before.rows) expect(after.byKey.get(r.key)!.y).toBe(r.y)
    expect(after.byKey.get('t:new')!.y).toBeGreaterThan(Math.max(...before.rows.map((r) => r.y)))
  })

  it('a task that ends keeps its row, and so does every row below it, while its row is kept tall', () => {
    const before = lay(360)
    const ended = graphOf(6, TASKS.map((t) => (t.id === 't4' ? { ...t, status: 'done' as const, doneAt: iso(11, 55) } : t)))
    const after = lay(360, 6, { tall: new Set(before.rows.filter((r) => r.under).map((r) => r.key)) }, ended)
    expect(after.rows.map((r) => [r.key, r.y, r.h])).toEqual(before.rows.map((r) => [r.key, r.y, r.h]))
    // Without it the rows above still hold, and the one below moves up.
    const loose = lay(360, 6, {}, ended)
    expect(loose.byKey.get('t:t4')!.y).toBe(before.byKey.get('t:t4')!.y)
    expect(loose.byKey.get('t:self')!.y).toBe(before.byKey.get('t:self')!.y - (WORK_ROW_TITLED_H - WORK_ROW_H))
  })

  it('a lane going from one turn to the next changes no row: the open task is titled either way', () => {
    const idle = buildWorkGraph({ tasks: TASKS, dispatches: [], reports: REPORTS, lanes: lanesOf(6).map((l) => ({ ...l, phase: 'waiting' })), coordinator: 'operator', seenThrough: null })
    expect(idle.byKey.get('t:t4')!.state).toBe('waiting')
    expect(lay(360, 6, {}, idle).rows.map((r) => [r.key, r.y, r.h])).toEqual(lay(360).rows.map((r) => [r.key, r.y, r.h]))
  })

  it('a day starts with a separator, and the Show button takes its room above the first', () => {
    const g = graphOf(6, [task('y', { createdAt: iso(22, 0, 29) }), ...TASKS])
    const l = lay(360, 6, { earlier: true }, g)
    expect(l.seps).toEqual([{ day: '2026-12-29', top: 30 }, { day: '2026-12-30', top: 30 + 24 + 22 }])
    expect([l.guidesTop, l.rows[0].top]).toEqual([54, 54])
    expect(lay(360, 6, {}, g).seps[0].top).toBe(0)
  })

  it('a time is shown ten minutes or more after the last one shown, on live rows and on the selected row', () => {
    const g = graphOf(6, [
      task('a', { createdAt: iso(9, 0) }), task('b', { createdAt: iso(9, 4) }), task('c', { createdAt: iso(9, 9) }), task('d', { createdAt: iso(9, 10) }),
      task('e', { createdAt: iso(9, 12), status: 'running' }), task('f', { createdAt: iso(9, 15) }),
    ], [])
    expect(lay(603, 6, {}, g).rows.map((r) => r.time)).toEqual(['09:00', null, null, '09:10', '09:12', null])
    expect(lay(603, 6, { selected: 't:b' }, g).rows.map((r) => r.time)).toEqual(['09:00', '09:04', null, null, '09:12', null])
  })
})

describe('lines', () => {
  const segments = (l: WorkLayout) => l.lines

  it.each([360, 426, 603, 903])('at %i px every line is along its own row, and no two share a row', (width) => {
    const l = lay(width)
    const ys = segments(l).map((s) => s.y)
    expect(new Set(ys).size).toBe(ys.length)
    for (const s of segments(l)) expect(l.byKey.get(s.key)!.y).toBe(s.y)
  })

  it('a task\'s line comes from its sender\'s column, a report\'s goes to the first column, and a node in that column has none', () => {
    const l = lay(603)
    const of = (key: string) => l.lines.find((s) => s.key === key)
    expect(of('t:t2')).toMatchObject({ x1: l.colX.operator, x2: l.colX.code, dashed: false })
    expect(of('t:t3')).toMatchObject({ x1: l.colX.code, x2: l.colX.review })
    expect(of('r:412')).toMatchObject({ x1: l.colX.operator, x2: l.colX.research })
    expect(of('t:self')).toBeUndefined()
  })

  it('a held dispatch has a dashed line', () => {
    const g = buildWorkGraph({ tasks: [], reports: [], lanes: lanesOf(6), coordinator: 'operator', seenThrough: null, dispatches: [{ id: 'h', at: iso(9), fromRoleId: 'review', toRoleId: 'infra', task: 'x', outcome: 'pending-approval' }] })
    expect(lay(360, 6, {}, g).lines[0]).toMatchObject({ dashed: true })
  })
})

describe('the lines of a chain', () => {
  it.each([360, 426, 603, 903])('at %i px every step is along a row or down a column', (width) => {
    const g = graphOf(6)
    const l = lay(width, 6, {}, g)
    for (const key of g.nodes.map((n) => n.key)) {
      for (const p of chainPaths(l, g, chainOf(g, key).links, 'operator')) {
        expect(orthogonal(p.points)).toBe(true)
        expect(p.points.length).toBeGreaterThan(1)
      }
    }
  })

  it('a report to the task that cites it: along its row to the sender\'s column, down it, along the task\'s row', () => {
    const g = graphOf(6)
    const l = lay(603, 6, {}, g)
    const [a, b] = chainPaths(l, g, chainOf(g, 't:t3').links, 'operator')
    const y = (k: string) => l.byKey.get(k)!.y
    // #415 is in Code's column, which is also the sender's: straight down, then along.
    expect(a.points).toEqual([[l.colX.code, y('r:415')], [l.colX.code, y('t:t3')], [l.colX.review - 12, y('t:t3')]])
    expect(b.points).toEqual([[l.colX.research, y('r:412')], [l.colX.code, y('r:412')], [l.colX.code, y('t:t3')], [l.colX.review - 12, y('t:t3')]])
    expect(a.arrow).toHaveLength(3)
  })

  it('a task in the sender\'s own column is reached from above', () => {
    const g = graphOf(6)
    const l = lay(603, 6, {}, g)
    const [p] = chainPaths(l, g, chainOf(g, 't:self').links, 'operator')
    expect(p.points[p.points.length - 1]).toEqual([l.colX.operator, l.byKey.get('t:self')!.y - 12])
    expect(orthogonal(p.points)).toBe(true)
  })

  it('a cited report of a day that is not shown: the line comes down the sender\'s column from the top', () => {
    const g = graphOf(6, [task('late', { createdAt: iso(9, 0, 31), text: 'After #415', roleId: 'review' })])
    const shown = g.nodes.filter((n) => n.day === '2026-12-31')
    const l = layoutWork({ nodes: shown, lanes: ROLES.slice(0, 6), width: 360, earlier: true })
    const [p] = chainPaths(l, g, chainOf(g, 't:late').links, 'operator')
    expect(p.points[0]).toEqual([l.colX.operator, l.guidesTop - 6])
    expect(orthogonal(p.points)).toBe(true)
  })

  it('later data: a task\'s run goes down its column to its own report, drawn with nothing selected and in the chain', () => {
    const reports = REPORTS.map((r) => ({ ...r, taskId: r.id === 412 ? 't1' : 't2' }))
    const g = graphOf(6, TASKS, reports)
    const l = lay(603, 6, {}, g)
    expect(l.runs.map((r) => [r.key, r.points])).toEqual([
      ['t:t1', [[l.colX.research, l.byKey.get('t:t1')!.y], [l.colX.research, l.byKey.get('r:412')!.y]]],
      ['t:t2', [[l.colX.code, l.byKey.get('t:t2')!.y], [l.colX.code, l.byKey.get('r:415')!.y]]],
    ])
    // The same rows as without the refs: the layout does not change when they arrive.
    expect(l.rows.map((r) => [r.key, r.x, r.y])).toEqual(lay(603).rows.map((r) => [r.key, r.x, r.y]))
    const own = chainPaths(l, g, chainOf(g, 't:t3').links, 'operator').filter((p) => !p.arrow)
    expect(own).toHaveLength(2)
    expect(lay(603).runs).toEqual([])
  })
})

describe('roundedPath', () => {
  it('goes through the ends and rounds each corner by 6 px, less on a short step', () => {
    expect(roundedPath([[0, 0], [20, 0], [20, 30]])).toBe('M0 0L14 0Q20 0 20 6L20 30')
    expect(roundedPath([[0, 0], [4, 0], [4, 30]])).toBe('M0 0L2 0Q4 0 4 2L4 30')
    expect(roundedPath([[0, 0], [0, 9]])).toBe('M0 0L0 9')
    expect(roundedPath([])).toBe('')
  })
})

describe('alongColumn', () => {
  it('the previous and next node of the same lane', () => {
    const l = lay(603)
    expect([alongColumn(l, 't:t2', 1), alongColumn(l, 'r:415', 1), alongColumn(l, 't:t4', 1), alongColumn(l, 't:t2', -1), alongColumn(l, 'r:415', -1), alongColumn(l, 'nope', 1)])
      .toEqual(['r:415', 't:t4', null, null, 't:t2', null])
  })
})
