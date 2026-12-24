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
/** The menu as lines of text: headers flush left, lanes indented, a fold row with the key it opens. */
const text = (rows: TrayRow[]): string[] => rows.flatMap((r) =>
  r.kind === 'separator' ? ['---']
    : r.kind === 'header' ? [r.label]
    : r.kind === 'empty' ? [`(${r.label})`]
    : r.kind === 'fold' ? [`  ${r.label} [${r.count} lanes, opens ${r.laneKeys[0]}]`]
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

  it('two projects with the same name and the same parent folder name differ by the nearest folder that does', () => {
    const deep = [
      { id: 'a', name: 'mantel', path: '/Users/someone/Developer/clients/acme-corporation/apps/mantel', roster: [] },
      { id: 'b', name: 'mantel', path: '/Users/someone/Developer/clients/beta-industries/apps/mantel', roster: [] },
    ]
    const m = trayModel([lane('a', undefined, 'idle'), lane('b', undefined, 'asking')], deep)
    expect(text(m.rows)).toEqual([
      'Needs you',
      '  mantel (beta-industries) · Session · asking you',
      '---',
      'mantel (acme-corporation)',
      '  Session · idle',
    ])
  })

  it('a long name is cut, and what tells two such projects apart is kept whole', () => {
    const name = 'a-project-with-a-very-long-display-name-that-goes-on'
    const two = [{ id: 'a', name, path: `/x/one/${name}` }, { id: 'b', name, path: `/x/two/${name}` }]
    const headers = trayModel([lane('a', undefined, 'idle'), lane('b', undefined, 'idle')], two).rows.filter((r) => r.kind === 'header').map((r) => r.label)
    expect(headers).toEqual(['a-project-with-a…me-that-goes-on (one)', 'a-project-with-a…me-that-goes-on (two)'])
  })

  it('same-named projects with the same path, or with no path, show a short form of their id', () => {
    const same = [
      { id: 'f3a9c2d17b6e4a0c9d2e', name: 'mantel', path: '/w/mantel' },
      { id: '7b1e0d44c2a94f6e8a31', name: 'mantel', path: '/w/mantel' },
      { id: 'c0ffee1234567890abcd', name: 'mantel' },
    ]
    const headers = trayModel(same.map((p) => lane(p.id, undefined, 'idle')), same).rows.filter((r) => r.kind === 'header').map((r) => r.label)
    expect(headers).toEqual(['mantel (f3a9c2)', 'mantel (7b1e0d)', 'mantel (c0ffee)'])
  })

  it("ids that start alike, as Operator's own do, are told apart by their ends", () => {
    const same = [{ id: 'mantel-250c18f0', name: 'mantel', path: '/w/mantel' }, { id: 'mantel-59c0e07e', name: 'mantel', path: '/w/mantel' }]
    const headers = trayModel(same.map((p) => lane(p.id, undefined, 'idle')), same).rows.filter((r) => r.kind === 'header').map((r) => r.label)
    expect(headers).toEqual(['mantel (0c18f0)', 'mantel (c0e07e)'])
  })

  it('two different long names that share their first 31 characters get different headers', () => {
    const two = [
      { id: 'a', name: 'customer-portal-redesign-2026-web-app', path: '/w/a' },
      { id: 'b', name: 'customer-portal-redesign-2026-web-api', path: '/w/b' },
    ]
    const headers = trayModel([lane('a', undefined, 'idle'), lane('b', undefined, 'idle')], two).rows.filter((r) => r.kind === 'header').map((r) => r.label)
    expect(headers).toEqual(['customer-portal-…gn-2026-web-app', 'customer-portal-…gn-2026-web-api'])
    for (const h of headers) expect([...h].length).toBe(32)
  })

  it('two different long names that differ only in the part cut out are shown whole', () => {
    const two = [
      { id: 'a', name: 'customer-portal-ONE-redesign-2026-web-app', path: '/w/a' },
      { id: 'b', name: 'customer-portal-TWO-redesign-2026-web-app', path: '/w/b' },
    ]
    const headers = trayModel([lane('a', undefined, 'idle'), lane('b', undefined, 'idle')], two).rows.filter((r) => r.kind === 'header').map((r) => r.label)
    expect(headers).toEqual(['customer-portal-ONE-redesign-2026-web-app', 'customer-portal-TWO-redesign-2026-web-app'])
  })

  it('a folded row carries the keys of all its lanes, in row order, without the lanes that have none', () => {
    n = 400
    const lanes = [lane('p-op', undefined, 'idle', { laneKey: undefined }), ...Array.from({ length: 11 }, () => lane('p-op', undefined, 'idle'))]
    const fold = trayModel(lanes, projects).rows.find((r) => r.kind === 'fold')
    expect(fold).toMatchObject({ count: 12, laneKeys: Array.from({ length: 11 }, (_, i) => `k${402 + i}`) })
  })

  it('a role with no name in projects.json is shown by its id, and nothing throws', () => {
    const damaged = [
      { id: 'p', name: 'mantel', roster: [{ id: 'code' }, null, { id: 'review', name: 42 }, { id: 'design', name: '  ' }] },
      null,
      { name: 'no id' },
      { id: 'q', roster: 'not a list' },
    ] as unknown as TrayProject[]
    const lanes = [lane('p', 'code', 'idle'), lane('p', 'review', 'running'), lane('p', 'design', 'waiting'), lane('q', 'x', 'idle', { cwd: '/Users/x/q-folder' })]
    expect(() => trayModel(lanes, damaged)).not.toThrow()
    expect(text(trayModel(lanes, damaged).rows)).toEqual(['mantel', '  code · idle', '  review · running', '  design · your turn', '---', 'q', '  x · idle'])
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
    expect(text(rows)).toEqual(['a-project-with-a…me-that-goes-on', '  A role with a long desc… · your turn'])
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

  it("past the limit each project's lanes between turns are one row, and working lanes stay rows", () => {
    n = 100
    const m = trayModel(many(), projects)
    expect(text(m.rows)).toEqual([
      'Needs you',
      '  operator · Operator · asking you',
      '---',
      'mantel',
      // The row opens the first of the four, in roster order: the project's Operator.
      '  4 your turn [4 lanes, opens k101]',
      '---',
      'operator',
      '  Code · running',
      '  1 your turn, 3 idle [4 lanes, opens k107]',
      '---',
      'enfant-terrible',
      // One lane between turns stays a row: a row standing for one lane saves nothing.
      '  Operator · your turn',
      '  Infra · compacting',
    ])
  })

  it('the row for folded lanes says in its tooltip that it shows the project', () => {
    const fold = trayModel(many(), projects).rows.find((r) => r.kind === 'fold')
    expect(fold).toMatchObject({ title: 'Show mantel in Operator' })
  })

  it('every lane is counted exactly once: as its own row or in a folded row', () => {
    const lanes = many()
    const counted = trayModel(lanes, projects).rows.reduce((sum, r) => sum + (r.kind === 'lane' ? 1 : r.kind === 'fold' ? r.count : 0), 0)
    expect(counted).toBe(lanes.length)
  })

  it('no row holds other rows: the model has nothing a submenu could be made from', () => {
    // The only list a row holds is the tab keys of a folded row: text, not rows.
    for (const r of trayModel(many(), projects).rows) for (const v of Object.values(r)) if (Array.isArray(v)) expect(v.every((x) => typeof x === 'string')).toBe(true)
  })

  it('a project with one lane keeps that lane as a row, however many lanes there are elsewhere', () => {
    const lanes = [...Array.from({ length: 11 }, () => lane('p-op', undefined, 'idle')), lane('p-enfant', 'infra', 'waiting')]
    expect(text(trayModel(lanes, projects).rows).slice(-2)).toEqual(['enfant-terrible', '  Infra · your turn'])
  })

  it('eleven lanes in one project: the working ones are rows, the rest are one row', () => {
    n = 200
    const lanes = [lane('p-op', 'operator', 'running'), lane('p-op', 'code', 'compacting'), ...Array.from({ length: 9 }, () => lane('p-op', undefined, 'idle'))]
    expect(text(trayModel(lanes, projects).rows)).toEqual(['operator', '  Operator · running', '  Code · compacting', '  9 idle [9 lanes, opens k203]'])
  })

  it('eleven lanes in one project, all between turns, are one row', () => {
    n = 300
    const lanes = Array.from({ length: 11 }, () => lane('p-op', undefined, 'waiting'))
    expect(text(trayModel(lanes, projects).rows)).toEqual(['operator', '  11 your turn [11 lanes, opens k301]'])
  })

  it('when every lane needs the person, every lane is a row under "Needs you" and nothing is folded', () => {
    const lanes = Array.from({ length: 12 }, (_, i) => lane(i % 2 ? 'p-op' : 'p-mantel', undefined, i % 3 ? 'asking' : 'approval'))
    const m = trayModel(lanes, projects)
    expect(m.rows[0]).toEqual({ kind: 'header', label: 'Needs you' })
    expect(m.rows.filter((r) => r.kind === 'lane')).toHaveLength(12)
    expect(m.rows.filter((r) => r.kind === 'fold' || r.kind === 'separator')).toEqual([])
    expect(m.needsYou).toBe(12)
    // No two rows read the same.
    expect(new Set(m.rows.map((r) => ('label' in r ? r.label : ''))).size).toBe(13)
  })

  it('18 lanes take 6 lane and fold rows at the top level, where the flat menu took 18', () => {
    const lanes = [...many(), lane('p-mantel', undefined, 'idle'), lane('p-mantel', undefined, 'idle'), lane('p-enfant', undefined, 'idle'), lane('p-enfant', undefined, 'idle'), lane('p-enfant', undefined, 'waiting'), lane('p-op', undefined, 'idle')]
    expect(lanes).toHaveLength(18)
    const rows = trayModel(lanes, projects).rows
    expect(rows.filter((r) => r.kind === 'lane' || r.kind === 'fold')).toHaveLength(6)
  })
})
