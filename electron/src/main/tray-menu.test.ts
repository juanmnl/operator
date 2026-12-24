import { describe, it, expect } from 'vitest'
import { FULL_ROWS_MAX, modelKey, trayModel, type TrayLane, type TrayProject, type TrayRow } from './tray-menu'

const projects: TrayProject[] = [
  { id: 'p-mantel', name: 'mantel', path: '/Users/x/Developer/mantel', roster: [{ id: 'operator', name: 'Operator' }, { id: 'code', name: 'Code' }, { id: 'review', name: 'Review' }, { id: 'design', name: 'Design' }] },
  { id: 'p-op', name: 'operator', path: '/Users/x/Developer/operator', roster: [{ id: 'operator', name: 'Operator' }, { id: 'code', name: 'Code' }, { id: 'research', name: 'Research' }] },
  { id: 'p-enfant', name: 'enfant-terrible', path: '/Users/x/Developer/enfant-terrible', roster: [{ id: 'operator', name: 'Operator' }, { id: 'infra', name: 'Infra' }] },
]

let n = 0
const lane = (projectId: string | undefined, roleId: string | undefined, phase: string, over: Partial<TrayLane> = {}): TrayLane => {
  n += 1
  return { terminalId: `t${n}`, laneKey: `k${n}`, projectId, roleId, cwd: `/Users/x/Developer/${projectId ?? 'scratch'}`, phase, ...over }
}
/** The menu as lines of text: headers flush left, lanes indented, a fold with its lanes under it. */
const text = (rows: TrayRow[]): string[] => rows.flatMap((r) =>
  r.kind === 'separator' ? ['---']
    : r.kind === 'header' ? [r.label]
    : r.kind === 'empty' ? [`(${r.label})`]
    : r.kind === 'fold' ? [`  ${r.label} >`, ...r.lanes.map((l) => `    ${l.label}`)]
    : [`  ${r.label}`])

describe('trayModel', () => {
  it('groups lanes by project, with the project name as the header and role and state on each row', () => {
    const m = trayModel([
      lane('p-mantel', 'operator', 'waiting'),
      lane('p-mantel', 'code', 'running'),
      lane('p-op', 'operator', 'idle'),
    ], projects)
    expect(text(m.rows)).toEqual([
      'mantel',
      '  Operator · your turn',
      '  Code · running',
      '---',
      'operator',
      '  Operator · idle',
    ])
    expect(m.needsYou).toBe(0)
  })

  it("uses the rail's state words, not the raw phase", () => {
    const words = ['running', 'compacting', 'waiting', 'asking', 'approval', 'idle'].map((phase) => {
      const rows = trayModel([lane('p-op', 'code', phase)], projects).rows
      const row = rows.find((r) => r.kind === 'lane')
      return row?.kind === 'lane' ? row.label.split(' · ').pop() : undefined
    })
    expect(words).toEqual(['running', 'compacting', 'your turn', 'asking you', 'waiting for approval', 'idle'])
  })

  it('lists lanes that need the person first, with project and role, and not again under the project', () => {
    const m = trayModel([
      lane('p-mantel', 'operator', 'waiting'),
      lane('p-mantel', 'review', 'asking'),
      lane('p-op', 'code', 'approval'),
      lane('p-op', 'operator', 'running'),
    ], projects)
    expect(text(m.rows)).toEqual([
      'Needs you',
      '  mantel · Review · asking you',
      '  operator · Code · waiting for approval',
      '---',
      'mantel',
      '  Operator · your turn',
      '---',
      'operator',
      '  Operator · running',
    ])
    expect(m.needsYou).toBe(2)
  })

  it('a project whose every lane needs the person has no section of its own', () => {
    const m = trayModel([lane('p-mantel', 'review', 'asking')], projects)
    expect(text(m.rows)).toEqual(['Needs you', '  mantel · Review · asking you'])
  })

  it('a worktree lane is named by its project and role, never by its folder', () => {
    const m = trayModel([
      lane('p-enfant', 'infra', 'waiting', { cwd: '/Users/x/.operator/worktrees/enfant-terrible-e2b1c0' }),
      // No project id reached main: the folder's project part is the header.
      lane(undefined, undefined, 'idle', { cwd: '/Users/x/.operator/worktrees/mantel-7f5340' }),
    ], projects)
    expect(text(m.rows)).toEqual(['enfant-terrible', '  Infra · your turn', '---', 'mantel', '  Session · idle'])
    expect(JSON.stringify(m)).not.toMatch(/e2b1c0|7f5340/)
  })

  it('two projects with the same display name get different headers', () => {
    const two = [...projects, { id: 'p-mantel-2', name: 'mantel', path: '/Users/x/clients/mantel', roster: [{ id: 'operator', name: 'Operator' }] }]
    const m = trayModel([lane('p-mantel', 'operator', 'idle'), lane('p-mantel-2', 'operator', 'asking')], two)
    expect(text(m.rows)).toEqual([
      'Needs you',
      '  mantel (clients) · Operator · asking you',
      '---',
      'mantel (Developer)',
      '  Operator · idle',
    ])
  })

  it('a lane with no role is a "Session", and two of them in one project are numbered', () => {
    const m = trayModel([lane('p-op', undefined, 'idle'), lane('p-op', undefined, 'running'), lane('p-op', 'code', 'idle')], projects)
    expect(text(m.rows)).toEqual(['operator', '  Code · idle', '  Session 1 · idle', '  Session 2 · running'])
  })

  it('a role the roster no longer has is shown by its id; a lane with no project is grouped by its folder', () => {
    const m = trayModel([lane('p-op', 'infra', 'idle'), lane(undefined, undefined, 'running', { cwd: '/Users/x/scratch' })], projects)
    expect(text(m.rows)).toEqual(['operator', '  infra · idle', '---', 'scratch', '  Session · running'])
  })

  it('a project that was closed or forgotten no longer names its lanes: they fall back to the folder', () => {
    const m = trayModel([lane('p-gone', 'code', 'idle', { cwd: '/Users/x/Developer/gone' })], projects)
    expect(text(m.rows)).toEqual(['gone', '  code · idle'])
  })

  it('long names are cut to one line with an ellipsis', () => {
    const long = [{ id: 'p', name: 'a-project-with-a-very-long-display-name-that-goes-on', roster: [{ id: 'r', name: 'A role with a long descriptive name' }] }]
    const rows = trayModel([lane('p', 'r', 'waiting')], long).rows
    expect(text(rows)).toEqual(['a-project-with-a-very-long-disp…', '  A role with a long desc… · your turn'])
    for (const r of rows) if (r.kind === 'header' || r.kind === 'lane') expect(r.label).not.toMatch(/[\r\n]/)
  })

  it('an empty fleet says so', () => {
    expect(trayModel([], projects)).toEqual({ rows: [{ kind: 'empty', label: 'No lanes running' }], needsYou: 0 })
  })

  it('the same lanes in another order give the same rows', () => {
    const lanes = [lane('p-op', 'code', 'running'), lane('p-mantel', 'review', 'asking'), lane('p-mantel', 'operator', 'waiting'), lane('p-enfant', 'infra', 'idle')]
    expect(modelKey(trayModel([...lanes].reverse(), projects))).toBe(modelKey(trayModel(lanes, projects)))
  })

  it('a change of phase changes the key; a change the menu does not show does not', () => {
    const a = lane('p-op', 'code', 'running')
    const before = modelKey(trayModel([a], projects))
    expect(modelKey(trayModel([{ ...a }], projects))).toBe(before)
    expect(modelKey(trayModel([{ ...a, phase: 'waiting' }], projects))).not.toBe(before)
  })
})

describe('many lanes', () => {
  // The user's menu: 18 lanes, most of them between turns.
  const many = (): TrayLane[] => [
    lane('p-mantel', 'operator', 'waiting'), lane('p-mantel', 'code', 'waiting'), lane('p-mantel', 'review', 'waiting'), lane('p-mantel', 'design', 'waiting'),
    lane('p-op', 'operator', 'asking'), lane('p-op', 'code', 'running'), lane('p-op', 'research', 'idle'),
    lane('p-op', undefined, 'idle'), lane('p-op', undefined, 'waiting'), lane('p-op', undefined, 'idle'),
    lane('p-enfant', 'operator', 'waiting'), lane('p-enfant', 'infra', 'compacting', { cwd: '/Users/x/.operator/worktrees/enfant-terrible-e2b1c0' }),
  ]

  it('up to the limit every lane has its own row', () => {
    const lanes = many().slice(0, FULL_ROWS_MAX)
    const m = trayModel(lanes, projects)
    expect(m.rows.filter((r) => r.kind === 'fold')).toEqual([])
    expect(m.rows.filter((r) => r.kind === 'lane')).toHaveLength(FULL_ROWS_MAX)
  })

  it("past the limit each project's lanes between turns fold into one submenu, and working lanes stay rows", () => {
    const m = trayModel(many(), projects)
    expect(text(m.rows)).toEqual([
      'Needs you',
      '  operator · Operator · asking you',
      '---',
      'mantel',
      '  4 your turn >',
      '    Operator · your turn',
      '    Code · your turn',
      '    Review · your turn',
      '    Design · your turn',
      '---',
      'operator',
      '  Code · running',
      '  1 your turn, 3 idle >',
      '    Research · idle',
      '    Session 1 · idle',
      '    Session 2 · your turn',
      '    Session 3 · idle',
      '---',
      'enfant-terrible',
      // One lane between turns stays a row: a submenu of one saves nothing.
      '  Operator · your turn',
      '  Infra · compacting',
    ])
  })

  it('every lane is in the menu exactly once, folded or not', () => {
    const lanes = many()
    const ids = trayModel(lanes, projects).rows.flatMap((r) => (r.kind === 'lane' ? [r.terminalId] : r.kind === 'fold' ? r.lanes.map((l) => l.terminalId) : []))
    expect([...ids].sort()).toEqual(lanes.map((l) => l.terminalId).sort())
  })

  it('18 lanes take 6 lane and fold rows at the top level, where the flat menu took 18', () => {
    const lanes = [...many(), lane('p-mantel', undefined, 'idle'), lane('p-mantel', undefined, 'idle'), lane('p-enfant', undefined, 'idle'), lane('p-enfant', undefined, 'idle'), lane('p-enfant', undefined, 'waiting'), lane('p-op', undefined, 'idle')]
    expect(lanes).toHaveLength(18)
    const rows = trayModel(lanes, projects).rows
    expect(rows.filter((r) => r.kind === 'lane' || r.kind === 'fold')).toHaveLength(6)
  })
})
