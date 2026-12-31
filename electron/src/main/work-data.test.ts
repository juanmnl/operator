import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ArtifactStore } from './chat-store'
import { mergedHeads } from './worktree'
import { taskRef } from '../../../src/shared/task-ref'
import { buildWorkGraph, type WorkLane, type WorkReport, type WorkTask } from '../../../src/renderer/lib/work-graph'

// THE WORK TAB'S DATA, END TO END: reports written to the real store, read back as the tab reads
// them (`listReportHeadlines`), their commits checked in a real repository (`mergedHeads`), and
// the graph built from that as the panel builds it. Review #6540, G2 and G3: what the tab would
// state as fact from these fields.

let dir: string
let repo: string
let store: ArtifactStore
const at: Record<string, string> = {}
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: repo, encoding: 'utf8' }).trim()
const commit = (name: string) => { writeFileSync(join(repo, `${name}.txt`), name); git('add', '-A'); git('commit', '-q', '-m', name); return git('rev-parse', 'HEAD') }

const TASK_A = '3f9a2c1d-0000-4000-8000-000000000001'
const TASK_B = '7be41c22-0000-4000-8000-000000000002'
const LANES: WorkLane[] = [{ roleId: 'operator', name: 'Operator' }, { roleId: 'code', name: 'Code' }, { roleId: 'review', name: 'Review' }]
const TASKS: WorkTask[] = [
  { id: TASK_A, text: 'Build it', roleId: 'code', status: 'done', fromRoleId: 'operator', createdAt: '2026-12-31T09:00:00.000Z' },
  { id: TASK_B, text: 'Review it', roleId: 'review', status: 'done', fromRoleId: 'operator', createdAt: '2026-12-31T09:05:00.000Z' },
]
const none = { branch: null, head: null }

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'operator-work-data-')))
  repo = join(dir, 'repo')
  mkdirSync(repo)
  git('init', '-q', '-b', 'main')
  at.first = commit('first')
  for (const name of ['merged', 'squashed', 'open']) { git('checkout', '-q', '-b', name, at.first); at[name] = commit(name) }
  git('checkout', '-q', 'main')
  git('merge', '-q', '--no-ff', '-m', 'merge', 'merged')
  git('merge', '-q', '--squash', 'squashed')
  at.main = commit('squash')

  store = new ArtifactStore(join(dir, 'artifacts.db'))
  store.noteTasks([{ id: 'p1', tasks: TASKS }])
  const add = (minute: number, role: string, task: string | null, summary: string, g: { branch: string | null; head: string | null } = none, verdict: 'pass' | 'changes' | null = null) =>
    store.insertReport(`2026-12-31T10:${String(minute).padStart(2, '0')}:00.000Z`, 't1', 'p1', role, task, summary, '[]', null, g, verdict)
  add(1, 'code', TASK_A, 'Round one', { branch: 'merged', head: at.merged })            // 1: a merged lane branch
  add(2, 'review', taskRef(TASK_B), 'HOLD: two findings\nsecond line', { branch: 'main', head: at.main }, 'changes') // 2: Review, in the main checkout, by ref
  add(3, 'code', taskRef(TASK_A), 'Round two', { branch: 'squashed', head: at.squashed }) // 3: merged by squash
  add(4, 'code', TASK_A, 'Round three', { branch: 'open', head: at.open })              // 4: not merged
  add(5, 'review', TASK_A, 'PASS', { branch: null, head: at.first }, 'pass')            // 5: another role, under Code's task; detached
  add(6, 'code', null, 'No task, no git')                                               // 6: as every report before 2026-12-31
  add(7, 'code', null, 'A commit this repository does not have', { branch: 'gone', head: 'a'.repeat(40) })
})
afterAll(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })

/** What the panel does with the rows: ask main about the commits, fill `merged`, build the graph. */
async function shown(root = repo) {
  const rows = store.listReportHeadlines('p1', 100)
  const answer = await mergedHeads(root, rows.map((r) => r.head))
  const reports: WorkReport[] = rows.map((r) => (r.head && !answer.error && r.head in answer.merged ? { ...r, merged: answer.merged[r.head] } : r))
  const g = buildWorkGraph({ tasks: TASKS, dispatches: [], reports, lanes: LANES, coordinator: 'operator', seenThrough: Date.parse('2026-12-31T10:03:30.000Z'), base: answer.base })
  return { rows, answer, g, r: (id: number) => g.byKey.get(`r:${id}`)! }
}

describe('the headline read', () => {
  it('gives the task through its ref, the branch, the full commit id and the verdict, and only the fields that are recorded', () => {
    const rows = store.listReportHeadlines('p1', 100)
    expect(rows.map((r) => [r.id, r.taskId, r.branch, r.head, r.verdict])).toEqual([
      [7, undefined, 'gone', 'a'.repeat(40), undefined],
      [6, undefined, undefined, undefined, undefined],
      [5, TASK_A, undefined, at.first, 'pass'],
      [4, TASK_A, 'open', at.open, undefined],
      [3, TASK_A, 'squashed', at.squashed, undefined],
      [2, TASK_B, 'main', at.main, 'changes'],
      [1, TASK_A, 'merged', at.merged, undefined],
    ])
    // The summary's first line, not the commit: `head` was the alias of the cut summary before it was a column.
    expect(rows.map((r) => r.headline)).toEqual(['A commit this repository does not have', 'No task, no git', 'PASS', 'Round three', 'Round two', 'HOLD: two findings', 'Round one'])
    expect(Object.keys(rows[5]).sort()).toEqual(['at', 'branch', 'head', 'headline', 'id', 'roleId', 'taskId', 'verdict'])
    expect(Object.keys(rows[1]).sort()).toEqual(['at', 'headline', 'id', 'roleId', 'taskId'])
  })

  it('a verdict that is neither pass nor changes is left out', () => {
    const s = new ArtifactStore(join(dir, 'verdict.db'))
    s.insertReport('2026-12-31T10:00:00.000Z', 't1', 'p1', 'review', null, 'x', '[]', null, none, 'maybe' as unknown as 'pass')
    expect(Object.keys(s.listReportHeadlines('p1', 5)[0])).not.toContain('verdict')
    s.close()
  })
})

describe('what the graph says of a report\'s commit (Review #6540, G2)', () => {
  it('in main only for a branch that is not main; nothing for the main checkout and a detached commit; not in main for an open or squashed branch; nothing for a missing commit', async () => {
    const { answer, r } = await shown()
    expect(answer.base).toBe('main')
    expect([1, 2, 3, 4, 5, 6, 7].map((id) => r(id).inBase)).toEqual(['in', undefined, 'out', 'out', undefined, undefined, undefined])
    expect(r(1).base).toBe('main')
    expect([r(2).verdict, r(5).verdict, r(1).verdict]).toEqual(['changes', 'pass', undefined])
  })

  it('never replaces "not seen": the state is the report\'s own', async () => {
    const { r } = await shown()
    // Seen through 10:03:30. #1 is merged and seen; #4 and #5 came after.
    expect([1, 2, 3, 4, 5].map((id) => r(id).state)).toEqual(['filed', 'filed', 'filed', 'report-unseen', 'report-unseen'])
  })

  it('a folder that is not a repository, and no answer at all, say nothing', async () => {
    const plain = join(dir, 'plain')
    mkdirSync(plain)
    const { g } = await shown(plain)
    expect(g.nodes.filter((n) => n.kind === 'report').map((n) => n.inBase)).toEqual(Array(7).fill(undefined))
  })
})

describe('a task with several reports (Review #6540, G3)', () => {
  it('opens the newest report of its own role, not the oldest and not another role\'s newer one', async () => {
    const { g, r } = await shown()
    // Task A: #1, #3, #4 from Code and #5 from Review. Task B: #2.
    expect([g.byKey.get(`t:${TASK_A}`)!.reportId, g.byKey.get(`t:${TASK_B}`)!.reportId]).toEqual([4, 2])
    // Every one of them still names its task; a report with no task names none.
    expect([1, 3, 4, 5, 2, 6].map((id) => r(id).taskKey)).toEqual([`t:${TASK_A}`, `t:${TASK_A}`, `t:${TASK_A}`, `t:${TASK_A}`, `t:${TASK_B}`, undefined])
  })

  it('with only another role\'s reports under it, the newest of those', () => {
    const reports: WorkReport[] = [{ id: 12, at: '2026-12-31T10:12:00.000Z', roleId: 'review', headline: 'c', taskId: TASK_A }, { id: 10, at: '2026-12-31T10:10:00.000Z', roleId: 'review', headline: 'a', taskId: TASK_A }, { id: 11, at: '2026-12-31T10:11:00.000Z', roleId: 'review', headline: 'b', taskId: TASK_A }]
    const g = buildWorkGraph({ tasks: TASKS, dispatches: [], reports, lanes: LANES, coordinator: 'operator', seenThrough: null })
    expect(g.byKey.get(`t:${TASK_A}`)!.reportId).toBe(12)
  })
})
