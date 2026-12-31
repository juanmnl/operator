import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { ChatStore, ArtifactStore } from './chat-store'

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-db-test-'))
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))

describe('ChatStore', () => {
  let store: ChatStore
  beforeAll(() => { store = new ChatStore(join(SANDBOX, 'chat.db')) })

  it('round-trips a narration entry in seq order', () => {
    store.append('s1', [
      [1, { kind: 'user', text: 'hello', timestamp: '2026-01-01T00:00:00Z' }],
      [0, { kind: 'text', text: 'first', timestamp: '2026-01-01T00:00:00Z' }],
    ])
    expect(store.load('s1').map((e) => e.text)).toEqual(['first', 'hello'])
  })

  it('UPSERTS on (session, seq) — a tool row is written twice by design', () => {
    // Written when the call starts, rewritten when the result lands. An INSERT would throw on
    // the second write and every tool result in the store would be lost.
    store.append('s2', [[0, { kind: 'tool', text: '', timestamp: 't', tool: { name: 'Bash', output: '' } }]])
    store.append('s2', [[0, { kind: 'tool', text: '', timestamp: 't', tool: { name: 'Bash', output: 'done' } }]])
    const rows = store.load('s2')
    expect(rows).toHaveLength(1)
    expect((rows[0].tool as { output: string }).output).toBe('done')
  })

  it('keeps images as a list', () => {
    store.append('s3', [[0, { kind: 'user', text: 'look', timestamp: 't', images: ['/tmp/a.png'] }]])
    expect(store.load('s3')[0].images).toEqual(['/tmp/a.png'])
  })

  it('scopes by session', () => {
    expect(store.load('nobody')).toEqual([])
  })

  it('deduplicates replies by content-hash id, so a transcript re-read is a no-op', () => {
    store.appendReply('abc', 's1', 'p1', 'operator', 'done', '2026-01-01T00:00:00Z')
    store.appendReply('abc', 's1', 'p1', 'operator', 'done', '2026-01-01T00:00:00Z')
    expect(store.replies('p1')).toHaveLength(1)
  })

  it('returns replies for a project, oldest first', () => {
    store.appendReply('r2', 's1', 'p2', 'operator', 'second', '2026-01-02T00:00:00Z')
    store.appendReply('r1', 's1', 'p2', 'operator', 'first', '2026-01-01T00:00:00Z')
    expect(store.replies('p2').map((r) => r.text)).toEqual(['first', 'second'])
  })

  it('reopens an existing db without rebuilding it — CREATE IF NOT EXISTS is a no-op', () => {
    const path = join(SANDBOX, 'reopen.db')
    const a = new ChatStore(path)
    a.append('s', [[0, { kind: 'user', text: 'persisted', timestamp: 't' }]])
    a.close()
    const b = new ChatStore(path)
    expect(b.load('s')[0].text).toBe('persisted')
    b.close()
  })
})

describe('ArtifactStore', () => {
  let store: ArtifactStore
  beforeAll(() => { store = new ArtifactStore(join(SANDBOX, 'artifacts.db')) })

  it('lists reports newest first', () => {
    store.insertReport('2026-01-01T00:00:00Z', 't1', 'p1', 'code', 'task-1', 'older', '[]')
    store.insertReport('2026-01-02T00:00:00Z', 't1', 'p1', 'code', 'task-2', 'newer', '[{"name":"a","content":"b"}]')
    const rows = store.listReports(10)
    expect(rows.map((r) => r.summary)).toEqual(['newer', 'older'])
    // The RAW JSON string, not a parsed array: `ArtifactReport.artifacts` is declared `string`
    // in shared/types.ts and the renderer parses it itself. Returning an array here would have
    // it call JSON.parse on an object.
    expect(rows[0].artifacts).toBe('[{"name":"a","content":"b"}]')
  })

  it('honours the limit', () => {
    expect(store.listReports(1)).toHaveLength(1)
  })

  it('returns only UNAPPLIED status events, and marking is what removes them', () => {
    const id = store.insertStatus('2026-01-01T00:00:00Z', 't1', 'p1', 'task-9', 'done')
    expect(store.pendingStatus().map((s) => s.taskId)).toContain('task-9')
    store.markApplied([id])
    expect(store.pendingStatus().map((s) => s.taskId)).not.toContain('task-9')
  })

  it('an un-acked status REPLAYS — that is the point of the two-step protocol', () => {
    store.insertStatus('2026-01-01T00:00:00Z', 't1', 'p1', 'task-crash', 'blocked')
    // simulate a crash between reading and acking: read twice, never ack
    expect(store.pendingStatus().map((s) => s.taskId)).toContain('task-crash')
    expect(store.pendingStatus().map((s) => s.taskId)).toContain('task-crash')
  })

  it('markApplied with no ids is a no-op, not an error', () => {
    expect(() => store.markApplied([])).not.toThrow()
  })

  // Review M1: the lane alerts ask this rather than the renderer's newest-200 cache, with every
  // terminal id the lane has had (a resume in place changes it).
  it('hasReportSince: under any of the lane’s ids, or naming the task, since the task started', () => {
    const s = new ArtifactStore(join(SANDBOX, 'artifacts-has-report.db'))
    s.insertReport('2026-12-07T10:30:00.000Z', 't7', 'p1', 'code', null, 'before the resume', '[]')
    for (let i = 0; i < 250; i++) s.insertReport('2026-12-07T11:00:00.000Z', `t${100 + i}`, 'p2', 'code', null, 'noise', '[]')
    const q = { since: '2026-12-07T10:00:00.000Z', terminalIds: ['t7', 't12'], taskId: 'task-1', projectId: 'p1' }
    expect(s.hasReportSince(q)).toBe(true)
    expect(s.hasReportSince({ ...q, terminalIds: ['t12'] })).toBe(false)
    expect(s.hasReportSince({ ...q, since: '2026-12-07T10:31:00.000Z' })).toBe(false)
    expect(s.hasReportSince({ ...q, projectId: 'p9' })).toBe(false)
    s.insertReport('2026-12-07T10:40:00.000Z', 't40', 'p1', 'code', 'task-1', 'names the task', '[]')
    expect(s.hasReportSince({ ...q, terminalIds: [] })).toBe(true)
    expect(s.hasReportSince({ ...q, terminalIds: [], taskId: null })).toBe(false)
    s.insertReport('2026-12-07T10:30:00.000Z', 't40', 'p1', 'code', '3f9a2c1d', 'by its ref', '[]')
    expect(s.hasReportSince({ ...q, terminalIds: [], taskId: '3f9a2c1d-0000-4000-8000-000000000001' })).toBe(true)
    expect(s.hasReportSince({ ...q, terminalIds: [], taskId: '77aa00ff-0000-4000-8000-000000000001' })).toBe(false)
    s.close()
  })
})

describe('ArtifactStore — a store made before tasks had a role in it', () => {
  it('gets the role of a task from the next save, and reads a status that has none', () => {
    const path = join(SANDBOX, 'before-roles.db')
    const TASK = '3f9a2c1d-0000-4000-8000-000000000001'
    const raw = new Database(path)
    raw.exec(`CREATE TABLE task_refs (project_id TEXT NOT NULL, task_id TEXT NOT NULL, ref TEXT NOT NULL, PRIMARY KEY (project_id, task_id)) WITHOUT ROWID;
              CREATE TABLE task_status (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, terminal_id TEXT NOT NULL, project_id TEXT,
                task_id TEXT NOT NULL, status TEXT NOT NULL, applied INTEGER NOT NULL DEFAULT 0);
              INSERT INTO task_refs VALUES ('p1', '${TASK}', '3f9a2c1d');
              INSERT INTO task_status (at, terminal_id, project_id, task_id, status) VALUES ('2026-12-30T10:00:00.000Z', 't3', 'p1', '${TASK}', 'done');`)
    raw.close()
    for (const opened of ['first', 'again']) {
      const store = new ArtifactStore(path)
      expect(store.resolveTask('p1', '3f9a2c1d'), opened).toEqual({ id: TASK, roleId: opened === 'first' ? null : 'code', title: opened === 'first' ? null : 'Fix it' })
      expect(store.pendingStatus()).toEqual([{ id: 1, at: '2026-12-30T10:00:00.000Z', terminalId: 't3', projectId: 'p1', taskId: TASK, status: 'done' }])
      store.noteTasks([{ id: 'p1', tasks: [{ id: TASK, text: 'Fix it', roleId: 'code' }] }])
      store.close()
    }
  })
})

// The inbox replayed its whole history at the coordinator on every launch: `delivered_at` was
// added long after the table, so every older row read as "never announced".
//
// The FIRST fix here was a launch-time cutoff, and it was wrong in a way worth keeping written
// down: "older than this launch" also silences a report a lane files while the app is CLOSED,
// which is when a lane is most likely to be working unattended. The division belongs on the
// migration, not on the clock.
describe('ArtifactStore — the one-time delivered backfill', () => {
  /** A database in the pre-fix state: the lifecycle columns exist (0.18.0 migrated them in) and
   *  every row has `delivered_at` NULL, with no `user_version` marker. */
  const legacy = (name: string, rows: Array<{ at: string; summary: string }>) => {
    const path = join(SANDBOX, name)
    const raw = new Database(path)
    raw.exec(`CREATE TABLE reports (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL,
              terminal_id TEXT NOT NULL, project_id TEXT, role_id TEXT, task_id TEXT,
              summary TEXT NOT NULL, artifacts TEXT NOT NULL DEFAULT '[]',
              seen INTEGER NOT NULL DEFAULT 0, to_role TEXT, delivered_at TEXT, acked_at TEXT);`)
    const stmt = raw.prepare('INSERT INTO reports (at, terminal_id, summary) VALUES (?,?,?)')
    for (const r of rows) stmt.run(r.at, 't1', r.summary)
    raw.close()
    return path
  }

  it('marks every pre-migration row delivered, so history is never announced again', () => {
    const path = legacy('backfill.db', [
      { at: '2026-08-06T09:00:00Z', summary: 'ancient history' },
      { at: '2026-08-20T09:00:00Z', summary: 'less ancient' },
    ])
    const store = new ArtifactStore(path)
    expect(store.undeliveredFor('operator', 10, 'p')).toEqual([])
    // …and the rows are still there to read. Not announced is not deleted.
    expect(store.listReports(10).map((r) => r.summary)).toEqual(['less ancient', 'ancient history'])
    store.close()
  })

  it('backfills `delivered_at` from `at` — the moment it had, not the moment of the migration', () => {
    const store = new ArtifactStore(legacy('backfill-value.db', [{ at: '2026-08-06T09:00:00Z', summary: 'x' }]))
    expect(store.listReports(1)[0].deliveredAt).toBe('2026-08-06T09:00:00Z')
    store.close()
  })

  it('does NOT ack them — the Inbox still shows history unread, it just stops shouting', () => {
    const store = new ArtifactStore(legacy('backfill-ack.db', [{ at: '2026-08-06T09:00:00Z', summary: 'x' }]))
    const [row] = store.listReports(1)
    expect(row.ackedAt).toBeUndefined()
    store.close()
  })

  it('RUNS ONCE: a report filed while the app was closed is still announced on the next launch', () => {
    // The whole reason this is a migration and not a time cutoff. The lane writes through its own
    // MCP process while nothing is watching; the next launch must still hear about it.
    const path = legacy('backfill-once.db', [{ at: '2026-08-06T09:00:00Z', summary: 'history' }])
    const first = new ArtifactStore(path)
    first.close()

    const offline = new ArtifactStore(path)
    offline.insertReport('2026-08-25T02:00:00Z', 't9', 'p', 'code', null, 'filed while closed', '[]')
    offline.close()

    const next = new ArtifactStore(path)
    expect(next.undeliveredFor('operator', 10, 'p').map((r) => r.summary)).toEqual(['filed while closed'])
    next.close()
  })

  it('an UNMARKED announce stays announceable — a failed or skipped one is not swallowed', () => {
    // The renderer marks delivered only after the line has gone into the composer. This is the
    // store half of that contract: read the queue, mark nothing, read it again.
    const path = join(SANDBOX, 'announce-retry.db')
    const store = new ArtifactStore(path)
    store.insertReport('2026-08-25T10:05:00Z', 't1', 'p', 'code', null, 'announce me', '[]')
    expect(store.undeliveredFor('operator', 10, 'p').map((r) => r.summary)).toEqual(['announce me'])
    expect(store.undeliveredFor('operator', 10, 'p').map((r) => r.summary)).toEqual(['announce me'])
    store.close()

    const next = new ArtifactStore(path)
    expect(next.undeliveredFor('operator', 10, 'p').map((r) => r.summary)).toEqual(['announce me'])
    next.close()
  })

  it('lists reports older than the cutoff as STALE, and leaves them undelivered until marked', () => {
    // Audit 2026-09-14: operator #623 waited nine days and was then announced ahead of new work.
    // 2026-10-02: expiry marked #1789 delivered and typed nothing; reading no longer marks.
    const store = new ArtifactStore(join(SANDBOX, 'expire-old.db'))
    store.insertReport('2026-09-05T19:37:08.673Z', 't1', 'p', 'research', null, 'nine days old', '[]')
    store.insertReport('2026-09-14T14:14:18.284Z', 't1', 'p', 'design', null, 'fresh', '[]')
    store.insertReport('2026-09-05T19:40:00.000Z', 't1', 'other', 'code', null, 'another project', '[]')
    const stale = store.staleUndeliveredFor('operator', '2026-09-14T02:00:00.000Z', 'p')
    expect(stale.map((r) => r.summary)).toEqual(['nine days old'])
    // Reading is not delivering.
    expect(store.undeliveredFor('operator', 10, 'p').map((r) => r.summary)).toEqual(['nine days old', 'fresh'])
    // Another project's backlog is that project's coordinator's.
    expect(store.staleUndeliveredFor('operator', '2026-09-14T02:00:00.000Z', 'other').map((r) => r.summary)).toEqual(['another project'])
    store.markReportDelivered(stale[0].id, '2026-09-14T14:15:00.000Z')
    expect(store.undeliveredFor('operator', 10, 'p').map((r) => r.summary)).toEqual(['fresh'])
    expect(store.listReports(10).find((r) => r.summary === 'nine days old')?.deliveredAt).toBe('2026-09-14T14:15:00.000Z')
    // Nothing stale the second time.
    expect(store.staleUndeliveredFor('operator', '2026-09-14T02:00:00.000Z', 'p')).toEqual([])
    store.close()
  })

  // X3 (dev/results/lane-instances-and-message-mixing-2026-09-25.md): a caller with no project got
  // the UNSCOPED queue, announced other projects' reports and, delivery being stamped once, took
  // them from their real coordinators.
  it('with NO project, announces nothing and lists nothing stale, and other projects keep their reports', () => {
    const store = new ArtifactStore(join(SANDBOX, 'no-project.db'))
    store.insertReport('2026-09-05T19:00:00.000Z', 't1', 'uwazi', 'design', null, 'uwazi design report', '[]', 'operator')
    store.insertReport('2026-09-05T19:01:00.000Z', 't2', 'mantel', 'code', null, 'mantel code report', '[]', 'operator')
    expect(store.undeliveredFor('operator', 10)).toEqual([])
    expect(store.undeliveredFor('operator', 10, null)).toEqual([])
    expect(store.staleUndeliveredFor('operator', '2026-09-25T00:00:00.000Z', null)).toEqual([])
    expect(store.undeliveredFor('operator', 10, 'uwazi').map((r) => r.summary)).toEqual(['uwazi design report'])
    expect(store.undeliveredFor('operator', 10, 'mantel').map((r) => r.summary)).toEqual(['mantel code report'])
    store.close()
  })

  it('a coordinator still keyed \'orchestrator\' gets reports addressed to \'operator\' (review A4)', () => {
    const store = new ArtifactStore(join(SANDBOX, 'to-role-legacy.db'))
    store.insertReport('2026-09-05T19:00:00.000Z', 't1', 'p', 'design', null, 'for the coordinator', '[]', 'operator')
    expect(store.undeliveredFor('orchestrator', 10, 'p').map((r) => r.summary)).toEqual(['for the coordinator'])
    expect(store.staleUndeliveredFor('orchestrator', '2026-09-25T00:00:00.000Z', 'p').map((r) => r.summary)).toEqual(['for the coordinator'])
    store.close()
  })

  it('a report addressed to the coordinator is still in the coordinator\'s queue, and in no other role\'s', () => {
    const store = new ArtifactStore(join(SANDBOX, 'to-role.db'))
    store.insertReport('2026-09-05T19:00:00.000Z', 't1', 'p', 'design', null, 'for operator', '[]', 'operator')
    expect(store.undeliveredFor('operator', 10, 'p').map((r) => r.toRole)).toEqual(['operator'])
    expect(store.undeliveredFor('code', 10, 'p')).toEqual([])
    store.close()
  })

  it('marking delivered removes it from the queue and touches NOTHING else', () => {
    const store = new ArtifactStore(join(SANDBOX, 'delivered-only.db'))
    const id = store.insertReport('2026-08-25T10:05:00Z', 't1', 'p', 'code', null, 'announced', '[]')
    store.markReportDelivered(id, '2026-08-25T10:06:00Z')
    const [row] = store.listReports(1)
    expect(row.deliveredAt).toBe('2026-08-25T10:06:00Z')
    // Announced is not read: the Inbox must still count this one unread.
    expect(row.ackedAt).toBeUndefined()
    expect(store.undeliveredFor('operator', 10, 'p')).toEqual([])
    store.close()
  })

  it('keeps the FIRST delivery timestamp if it is announced twice', () => {
    const store = new ArtifactStore(join(SANDBOX, 'delivered-twice.db'))
    const id = store.insertReport('2026-08-25T10:05:00Z', 't1', 'p', 'code', null, 'once', '[]')
    store.markReportDelivered(id, '2026-08-25T10:06:00Z')
    store.markReportDelivered(id, '2026-08-25T10:09:00Z')
    expect(store.listReports(1)[0].deliveredAt).toBe('2026-08-25T10:06:00Z')
    store.close()
  })

  it('TWO PROCESSES, one WAL db: a report inserted between the backfills is still announceable', () => {
    // The app and a lane's `mcp-serve` open this file independently and routinely at the same
    // moment. Read-check / UPDATE / set-version as loose statements can interleave — both read
    // version 0, the first stamps 1 and its caller files a report, and the second's UPDATE then
    // marks that fresh report delivered and it is never announced. `BEGIN IMMEDIATE` is what
    // makes the loser read the stamped version and do nothing.
    const path = legacy('two-handles.db', [{ at: '2026-08-06T09:00:00Z', summary: 'history' }])

    // Handle A — the app. Runs the migration.
    const app = new ArtifactStore(path)
    expect(app.undeliveredFor('operator', 10, 'p')).toEqual([])
    // …and its caller files a report immediately afterwards, exactly in the window.
    app.insertReport('2026-08-25T02:00:00Z', 't9', 'p', 'code', null, 'filed in the window', '[]')

    // Handle B — a lane's MCP server, opening the SAME file while A is still open.
    const lane = new ArtifactStore(path)
    // B's constructor must have found the version stamped and left the new row alone.
    expect(lane.undeliveredFor('operator', 10, 'p').map((r) => r.summary)).toEqual(['filed in the window'])
    // And A agrees, reading through its own handle.
    expect(app.undeliveredFor('operator', 10, 'p').map((r) => r.summary)).toEqual(['filed in the window'])

    // History is still delivered, and still readable.
    expect(app.listReports(10).map((r) => r.summary)).toEqual(['filed in the window', 'history'])
    lane.close()
    app.close()
  })

  it('a report filed before the branch and commit columns has neither, and an older process can still file one', () => {
    const path = join(SANDBOX, 'no-head.db')
    const raw = new Database(path)
    raw.exec(`CREATE TABLE reports (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, terminal_id TEXT NOT NULL, project_id TEXT,
              role_id TEXT, task_id TEXT, summary TEXT NOT NULL, artifacts TEXT NOT NULL DEFAULT '[]', seen INTEGER NOT NULL DEFAULT 0);`)
    const insert = `INSERT INTO reports (at, terminal_id, project_id, summary) VALUES ('2026-12-01T00:00:00Z', 't1', 'p', ?)`
    raw.prepare(insert).run('before')
    const store = new ArtifactStore(path)
    raw.prepare(insert).run('from an older build')
    raw.close()
    expect(store.listProjectReports('p', 10).map((r) => [r.summary, r.branch, r.head]))
      .toEqual([['from an older build', undefined, undefined], ['before', undefined, undefined]])
    store.close()
  })

  it('a db already at user_version 1 is skipped SILENTLY — the migration never runs twice', () => {
    // The skip is the half that protects every report filed after the migration. If a second
    // open re-ran the UPDATE, every one of them would be marked delivered without ever being
    // announced — the original bug, inverted and permanent.
    const path = join(SANDBOX, 'already-migrated.db')
    const raw = new Database(path)
    raw.exec(`CREATE TABLE reports (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL,
              terminal_id TEXT NOT NULL, project_id TEXT, role_id TEXT, task_id TEXT,
              summary TEXT NOT NULL, artifacts TEXT NOT NULL DEFAULT '[]',
              seen INTEGER NOT NULL DEFAULT 0, to_role TEXT, delivered_at TEXT, acked_at TEXT);`)
    raw.prepare('INSERT INTO reports (at, terminal_id, summary) VALUES (?,?,?)')
      .run('2026-08-25T02:00:00Z', 't9', 'filed after the migration')
    raw.pragma('user_version = 1')
    raw.close()

    const store = new ArtifactStore(path)
    expect(store.undeliveredFor('operator', 10, 'p').map((r) => r.summary)).toEqual(['filed after the migration'])
    expect(store.listReports(1)[0].deliveredAt).toBeUndefined()
    store.close()
  })

  it('the undelivered queue is scoped to the receiving project, and keeps unattributable rows', () => {
    // One global `artifacts.db` serves every project on the machine. Filtered by role alone, the
    // `operator` lane of whatever project was idle first got announced another repo's work —
    // observed as #313/#316/#318, stamped `uwazi-app-d9bb8dcc`, announced in `operator`.
    const store = new ArtifactStore(join(SANDBOX, 'scoped.db'))
    store.insertReport('2026-08-25T10:00:00Z', 't2', 'uwazi-app-d9bb8dcc', 'review', null, 'theirs', '[]')
    store.insertReport('2026-08-25T10:01:00Z', 't2', 'operator-3cfdffb0', 'review', null, 'ours', '[]')
    store.insertReport('2026-08-25T10:02:00Z', 't2', null, 'review', null, 'unattributable', '[]')

    // A row with no project belongs to no project's queue, so it rides with every one — the
    // alternative is a report nobody is ever told about, which is the failure this plane exists
    // to remove.
    expect(store.undeliveredFor('operator', 10, 'operator-3cfdffb0').map((r) => r.summary))
      .toEqual(['ours', 'unattributable'])
    expect(store.undeliveredFor('operator', 10, 'uwazi-app-d9bb8dcc').map((r) => r.summary))
      .toEqual(['theirs', 'unattributable'])
    // No project asked for = NOTHING (X3). It used to be the unscoped queue, which announced
    // another project's reports and, delivery being stamped once, took them from their owner.
    expect(store.undeliveredFor('operator', 10)).toEqual([])
    store.close()
  })

  it('mark-unread clears the ack and the seen flag, and leaves delivery alone', () => {
    const store = new ArtifactStore(join(SANDBOX, 'unread.db'))
    const id = store.insertReport('2026-08-25T10:05:00Z', 't1', 'p', 'code', null, 'read then not', '[]')
    store.markReportDelivered(id, '2026-08-25T10:06:00Z')
    store.markReportAcked(id, '2026-08-25T10:07:00Z')
    store.markReportUnread(id)
    const [row] = store.listReports(1)
    expect(row.ackedAt).toBeUndefined()
    // Still delivered — it WAS announced, and saying otherwise would announce it again.
    expect(row.deliveredAt).toBe('2026-08-25T10:06:00Z')
    expect(store.undeliveredFor('operator', 10, 'p')).toEqual([])
    store.close()
  })
})

// Scenario parity with `src-tauri/src/chatstore.rs`'s test module — the durability contract.
describe('chatstore parity with the Rust store', () => {
  it('a row written BEFORE the tool column existed still loads', () => {
    // The pre-migration schema, written by hand, then opened by the current code.
    const path = join(SANDBOX, 'legacy.db')
    const raw = new Database(path)
    raw.exec(`CREATE TABLE messages (session_id TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL,
              text TEXT NOT NULL, ts TEXT NOT NULL, PRIMARY KEY (session_id, seq));`)
    raw.prepare('INSERT INTO messages VALUES (?,?,?,?,?)').run('s', 0, 'user', 'from before', 't')
    raw.close()

    const store = new ChatStore(path)
    expect(store.load('s')[0].text).toBe('from before')
    store.close()
  })

  it('opening a db that already has replies KEEPS its rows', () => {
    const path = join(SANDBOX, 'keep.db')
    const a = new ChatStore(path)
    a.appendReply('r1', 's', 'p', 'operator', 'kept', 't')
    a.close()
    const b = new ChatStore(path)
    expect(b.replies('p').map((r) => r.text)).toEqual(['kept'])
    b.close()
  })

  it('opening the store never deletes rows it did not write', () => {
    const path = join(SANDBOX, 'untouched.db')
    const a = new ChatStore(path)
    a.append('s', [[0, { kind: 'user', text: 'real conversation', timestamp: 't' }]])
    a.close()
    const b = new ChatStore(path)
    expect(b.load('s')).toHaveLength(1)
    b.close()
  })

  it('replies do not disturb the message seq space', () => {
    const path = join(SANDBOX, 'seqspace.db')
    const store = new ChatStore(path)
    store.append('s', [[0, { kind: 'user', text: 'a', timestamp: 't' }]])
    store.appendReply('r', 's', 'p', 'operator', 'a reply', 't')
    store.append('s', [[1, { kind: 'text', text: 'b', timestamp: 't' }]])
    expect(store.load('s').map((e) => e.text)).toEqual(['a', 'b'])
    store.close()
  })

  it('a reply with no project is stored unscoped', () => {
    const path = join(SANDBOX, 'unscoped.db')
    const store = new ChatStore(path)
    store.appendReply('r', 's', '', 'operator', 'no project', 't')
    expect(store.replies('').map((r) => r.text)).toEqual(['no project'])
    store.close()
  })

  it('load never assumes seq is dense — gaps are fine', () => {
    // The purge deletes rows, leaving holes. `load` orders by seq and must not care.
    const path = join(SANDBOX, 'sparse.db')
    const store = new ChatStore(path)
    store.append('s', [[0, { kind: 'user', text: 'a', timestamp: 't' }], [7, { kind: 'text', text: 'b', timestamp: 't' }]])
    expect(store.load('s').map((e) => e.text)).toEqual(['a', 'b'])
    store.close()
  })
})

// THE ONE DESTRUCTIVE STATEMENT IN THE APP. It runs once per database, and only after a backup.
//
// The rows it targets were written by an OLDER build, before the parser learned to drop them —
// so the fixture has to be a legacy db (user_version 0, rows already in it), not one this code
// created. A store this code opens stamps user_version at creation, which is exactly why a
// fresh db never gets purged.
describe('the one-time injected-row purge', () => {
  /** A db as an older Operator left it: schema present, plumbing rows in, user_version 0. */
  function legacyDb(path: string, texts: string[]): void {
    const raw = new Database(path)
    raw.exec(`CREATE TABLE messages (session_id TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL,
              text TEXT NOT NULL, ts TEXT NOT NULL, images TEXT, tool TEXT, PRIMARY KEY (session_id, seq));`)
    const st = raw.prepare('INSERT INTO messages (session_id, seq, kind, text, ts) VALUES (?,?,?,?,?)')
    texts.forEach((t, i) => st.run('s', i, 'user', t, 'ts'))
    raw.pragma('user_version = 0')
    raw.close()
  }

  it('deletes plumbing rows, keeps real conversation, and runs ONCE', () => {
    const path = join(SANDBOX, 'purge.db')
    legacyDb(path, [
      '<system-reminder>plumbing</system-reminder>',
      'real conversation',
      '<command-name>/foo</command-name>',
      '<local-command-stdout>out</local-command-stdout>',
      '<task-notification>done</task-notification>',
    ])

    const b = new ChatStore(path)
    expect(b.load('s').map((e) => e.text)).toEqual(['real conversation'])
    // It records that it ran, so a later write of a similar-looking row is NOT swept: the purge
    // is a one-time cleanup, not a standing filter.
    b.append('s', [[9, { kind: 'user', text: '<system-reminder>written after</system-reminder>', timestamp: 't' }]])
    b.close()
    const c = new ChatStore(path)
    expect(c.load('s').map((e) => e.text)).toEqual(['real conversation', '<system-reminder>written after</system-reminder>'])
    c.close()
  })

  it('writes a backup beside the db BEFORE deleting anything', () => {
    const path = join(SANDBOX, 'backup.db')
    legacyDb(path, ['<system-reminder>doomed</system-reminder>', 'kept'])
    new ChatStore(path).close()
    // The user's undo. Never cleaned up automatically.
    expect(existsSync(`${path}.pre-v1.bak`)).toBe(true)
    const backup = new Database(`${path}.pre-v1.bak`, { readonly: true })
    expect((backup.prepare('SELECT COUNT(*) c FROM messages').get() as { c: number }).c).toBe(2)
    backup.close()
  })

  it('writes NO backup when there is nothing to lose', () => {
    const path = join(SANDBOX, 'nobackup.db')
    legacyDb(path, ['all real', 'also real'])
    new ChatStore(path).close()
    expect(existsSync(`${path}.pre-v1.bak`)).toBe(false)
  })

  it('leaves a fresh db alone — nothing to purge, and it is stamped at creation', () => {
    const path = join(SANDBOX, 'fresh.db')
    const store = new ChatStore(path)
    store.append('s', [[0, { kind: 'user', text: '<system-reminder>x</system-reminder>', timestamp: 't' }]])
    store.close()
    const again = new ChatStore(path)
    expect(again.load('s')).toHaveLength(1)
    expect(existsSync(`${path}.pre-v1.bak`)).toBe(false)
    again.close()
  })
})

describe('toolOutputStats — the tool-output distribution the Tuning page reads', () => {
  /** A store of its own per test: these assert on ORDER and totals across sessions, so a shared
   *  store would have every earlier test's rows in the answer. */
  let n = 0
  const fresh = () => new ChatStore(join(SANDBOX, `tools-${n++}.db`))

  const tool = (name: string, outputChars: number, output = 'x') =>
    ({ kind: 'tool' as const, text: `${name} run`, timestamp: '2026-09-05T10:00:00.000Z',
       tool: { name, target: 't', caller: 'lead', id: `tu${outputChars}`, output, outputChars } })

  it('reports p50 and p90 rather than a mean — the distribution is the finding', () => {
    const store = fresh()
    // Nine small results and one enormous one: a mean of ~11.5k would describe neither.
    const entries = [...Array(9)].map((_, i) => tool('Bash', 2100 + i))
    entries.push(tool('Bash', 96_000))
    store.append('s1', entries.map((e, i) => [i, e] as [number, typeof e]))
    const [s] = store.toolOutputStats()
    expect(s.calls).toBe(10)
    expect(s.p50).toBe(2104)
    expect(s.p90).toBe(2108)
    expect(s.totalChars).toBeGreaterThan(96_000)
  })

  it('uses outputChars and NOT the capped output string', () => {
    // The store caps `output` at 2000 chars on the way in, so measuring the string would floor
    // every large result and erase the p90 this function exists to report.
    const store = fresh()
    store.append('s1', [[0, tool('Bash', 71_194, 'x'.repeat(2000))]])
    expect(store.toolOutputStats()[0].p50).toBe(71_194)
  })

  it('names the tool responsible for the most characters', () => {
    const store = fresh()
    store.append('s1', [[0, tool('Read', 1000)], [1, tool('Bash', 50_000)], [2, tool('Read', 2000)]])
    const [s] = store.toolOutputStats()
    expect(s.topTool).toBe('Bash')
    expect(s.topToolChars).toBe(50_000)
  })

  it('keeps sessions apart and orders by total characters', () => {
    const store = fresh()
    store.append('s1', [[0, tool('Bash', 100)]])
    store.append('s2', [[0, tool('Bash', 9000)]])
    expect(store.toolOutputStats().map((s) => s.session)).toEqual(['s2', 's1'])
  })

  it('ignores non-tool turns and zero-length output', () => {
    const store = fresh()
    store.append('s1', [
      [0, { kind: 'text', text: 'prose', timestamp: '2026-09-05T10:00:00.000Z' }],
      [1, tool('Bash', 0)],
    ])
    expect(store.toolOutputStats()).toEqual([])
  })

  it('filters by the window, since `ts` is ISO text and sorts lexicographically', () => {
    const store = fresh()
    store.append('s1', [[0, { ...tool('Bash', 5000), timestamp: '2026-08-01T10:00:00.000Z' }]])
    store.append('s2', [[0, { ...tool('Bash', 5000), timestamp: '2026-09-05T10:00:00.000Z' }]])
    expect(store.toolOutputStats('2026-09-01T00:00:00.000Z').map((s) => s.session)).toEqual(['s2'])
  })
})

describe('ArtifactStore — expiring unanswered dispatch requests', () => {
  // Finding 4. The app is closed while lanes keep running (they are ptys; `--mcp-serve` is spawned
  // by `claude`, not by Operator). Each dispatch inserts a row, blocks 15s, times out, and
  // correctly tells its caller nothing was sent and no task was created. Without an age cutoff the
  // next morning's first poll read all of those rows and acted on every one — creating tasks and
  // launching lanes for dispatches whose callers gave up hours earlier.
  let store: ArtifactStore
  beforeAll(() => { store = new ArtifactStore(join(SANDBOX, 'expire.db')) })

  /** Insert a request and backdate it, which is how a row from before a restart looks. */
  const aged = (lane: string, ageMs: number) => {
    const id = store.openDispatch({
      terminalId: 't1', projectId: 'p1', roleId: 'operator', kind: 'dispatch', lane, body: 'do it',
    })
    const at = new Date(Date.now() - ageMs).toISOString()
    ;(store as unknown as { db: { prepare(s: string): { run(...a: unknown[]): unknown } } })
      .db.prepare('UPDATE dispatch_requests SET at = ? WHERE id = ?').run(at, id)
    return id
  }

  it('leaves a request that is still inside the window alone', () => {
    const id = aged('code', 1_000)
    expect(store.openDispatches().some((r) => r.id === id)).toBe(true)
    expect(store.dispatchVerdict(id)).toBeNull()
  })

  it('answers one older than the TTL `refused`, and stops offering it', () => {
    const id = aged('code', ArtifactStore.DISPATCH_TTL_MS + 60_000)
    expect(store.openDispatches().some((r) => r.id === id)).toBe(false)
    const v = store.dispatchVerdict(id)
    expect(v?.outcome).toBe('refused')
    expect(v?.reason).toMatch(/expired/i)
  })

  it('answers rather than deletes, so the request still has a record', () => {
    // The row is the only evidence the request was ever made, and `refused` with a reason is a
    // true statement about what became of it.
    const id = aged('review', ArtifactStore.DISPATCH_TTL_MS + 1_000)
    store.openDispatches()
    expect(store.dispatchVerdict(id)).not.toBeNull()
  })

  it('prunes answered requests after a week, never an open one, and does not give an id out again', () => {
    const DAY = 24 * 60 * 60 * 1000
    const [old, recent, open] = [aged('code', 8 * DAY), aged('code', 6 * DAY), aged('code', 8 * DAY)]
    for (const id of [old, recent]) store.answerDispatch(id, { outcome: 'send' })
    store.pruneDispatches()
    expect([old, recent].map((id) => store.dispatchVerdict(id)?.outcome)).toEqual([undefined, 'send'])
    expect(store.openDispatches().map((r) => r.id)).not.toContain(open)
    expect(store.dispatchVerdict(open)?.outcome).toBe('refused')
    const last = aged('code', 8 * DAY)
    store.answerDispatch(last, { outcome: 'send' })
    store.pruneDispatches()
    expect(aged('code', 0)).toBeGreaterThan(last)
  })

  it('expires past the SERVER\'s timeout, never inside it', () => {
    // The lane blocks 15s. Expiring a request it is still waiting on would be the worse mistake,
    // so the TTL sits beyond that with room for two processes reading two clocks.
    expect(ArtifactStore.DISPATCH_TTL_MS).toBeGreaterThan(15_000)
  })

  it('never overwrites a request that was already answered properly', () => {
    // The sweep's own `answered_at IS NULL` is what guarantees this: a real verdict must survive
    // a sweep that would otherwise match the row on age alone. (A count assertion here would be
    // about whatever else the shared store still holds, not about this row.)
    const id = aged('code', 1_000)
    store.answerDispatch(id, { outcome: 'send', address: 'uds:/tmp/a.sock', text: 'go' })
    store.expireDispatches(0)
    expect(store.dispatchVerdict(id)?.outcome).toBe('send')
    expect(store.dispatchVerdict(id)?.address).toBe('uds:/tmp/a.sock')
  })
})

// The Work tab's reads (dev/results/process-graph-spec-2026-12-30.md, build commit 2).
describe('ArtifactStore — report headlines for the Work tab', () => {
  it('a store made before the index on (project_id, id) gets it when it is opened, and the headline read uses it', () => {
    const file = join(SANDBOX, 'artifacts-index.db')
    // A store as an earlier release left it: the table and no index on the project.
    const old = new Database(file)
    old.exec(`CREATE TABLE reports (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, terminal_id TEXT NOT NULL, project_id TEXT, role_id TEXT, task_id TEXT, summary TEXT NOT NULL, artifacts TEXT NOT NULL DEFAULT '[]', seen INTEGER NOT NULL DEFAULT 0)`)
    old.prepare('INSERT INTO reports (at, terminal_id, project_id, role_id, summary) VALUES (?, ?, ?, ?, ?)').run('2026-12-30T09:00:00.000Z', 't1', 'p1', 'code', 'kept')
    old.close()
    const s = new ArtifactStore(file)
    expect(s.listReportHeadlines('p1', 10).map((r) => r.headline)).toEqual(['kept'])
    s.close()
    const db = new Database(file, { readonly: true })
    expect((db.prepare(`PRAGMA index_list('reports')`).all() as Array<{ name: string }>).map((i) => i.name)).toContain('reports_by_project')
    const plan = (db.prepare('EXPLAIN QUERY PLAN SELECT id, at, role_id, task_id, substr(summary, 1, 600) AS head FROM reports WHERE project_id = ? ORDER BY id DESC LIMIT ?').all('p1', 10) as Array<{ detail: string }>).map((r) => r.detail).join(' ')
    expect(plan).toContain('reports_by_project')
    expect(plan).not.toContain('TEMP B-TREE')
    db.close()
  })

  it('one project only, newest first, the first line of the summary and no artifact text', () => {
    const s = new ArtifactStore(join(SANDBOX, 'artifacts-headlines.db'))
    s.insertReport('2026-12-30T09:00:00.000Z', 't1', 'p1', 'research', null, '\n  The cause is in the collector  \nsecond line', JSON.stringify([{ name: 'a.md', content: 'ARTIFACT-TEXT' }]))
    s.insertReport('2026-12-30T09:10:00.000Z', 't2', 'p2', 'code', null, 'another project', '[]')
    s.insertReport('2026-12-30T09:20:00.000Z', 't3', 'p1', 'code', 'task-7', 'x'.repeat(900), '[]')
    s.insertReport('2026-12-30T09:30:00.000Z', 't4', null, 'code', null, 'no project', '[]')
    const rows = s.listReportHeadlines('p1', 10)
    expect(rows.map((r) => [r.id, r.roleId, r.taskId])).toEqual([[3, 'code', 'task-7'], [1, 'research', undefined]])
    expect(rows[1].headline).toBe('The cause is in the collector')
    expect(rows[0].headline).toHaveLength(200)
    expect(JSON.stringify(rows)).not.toContain('ARTIFACT-TEXT')
    expect(Object.keys(rows[0]).sort()).toEqual(['at', 'headline', 'id', 'roleId', 'taskId'])
    // Branch, commit and verdict are there when recorded, and the headline is still the summary's first line.
    s.insertReport('2026-12-30T09:40:00.000Z', 't5', 'p1', 'review', null, 'HOLD\nrest', '[]', null, { branch: 'operator/x', head: 'c'.repeat(40) }, 'changes')
    const stamped = s.listReportHeadlines('p1', 1)[0]
    expect(Object.keys(stamped).sort()).toEqual(['at', 'branch', 'head', 'headline', 'id', 'roleId', 'taskId', 'verdict'])
    expect([stamped.headline, stamped.branch, stamped.head, stamped.verdict]).toEqual(['HOLD', 'operator/x', 'c'.repeat(40), 'changes'])
    expect(s.listReportHeadlines('p1', 2).map((r) => r.id)).toEqual([5, 3])
    expect(s.listReportHeadlines('', 10)).toEqual([])
    expect(s.listReportHeadlines('p9', 10)).toEqual([])
    s.close()
  })

  it('the reading view gets one report of its own project and none of another', () => {
    const s = new ArtifactStore(join(SANDBOX, 'artifacts-one-report.db'))
    s.insertReport('2026-12-30T09:00:00.000Z', 't1', 'p1', 'code', null, 'ours', '[]')
    s.insertReport('2026-12-30T09:10:00.000Z', 't2', 'p2', 'code', null, 'theirs', '[]')
    expect(s.getProjectReport('p1', 1)?.summary).toBe('ours')
    expect(s.getProjectReport('p1', 2)).toBeUndefined()
    expect(s.getProjectReport('', 1)).toBeUndefined()
    expect(s.getProjectReport('p1', 99)).toBeUndefined()
    s.close()
  })
})
