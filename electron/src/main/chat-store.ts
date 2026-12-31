// The durable chat store and the artifact plane — `~/.operator/chat.db` and
// `~/.operator/artifacts.db`. Mirrors `src-tauri/src/chatstore.rs` and `artifacts.rs`.
//
// A RETURN TRIP: `docs/tauri-migration.md` records this leaving `better-sqlite3` for `rusqlite`
// when the app moved to Tauri. The schema comes back unchanged, which is the point — an
// existing `chat.db` must open and read correctly under the new shell, so the DDL here is the
// Rust's DDL, column for column.
import Database from 'better-sqlite3'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { operatorDir } from './store'
import { percentile } from './usage'
import { givenTaskId, taskRef } from '../../../src/shared/task-ref'

// The renderer's own types — see the note in transcript.ts.
import type { NarrationEntry, ProjectReply, ArtifactReport, ReportHeadline, ArtifactStatusEvent, ToolOutputStats } from '../../../src/shared/types'
import { COORDINATOR_ROLE_IDS } from '../../../src/renderer/lib/dispatch'
export type { NarrationEntry, ProjectReply, ArtifactReport, ArtifactStatusEvent }

const SCHEMA_VERSION = 1

/** The same prefixes as `isInjectedTurn` in transcript.ts — keep the two lists in sync. Written
 *  as SQL patterns so the delete matches exactly what the parser and the renderer filter. */
const INJECTED_PREFIXES = [
  '<local-command-%', '<command-name>%', '<command-message>%', '<command-args>%',
  '<system-reminder>%', '<task-notification>%', '<synthetic>%',
]

function openDb(path: string): Database.Database {
  mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path)
  // WAL: the tailer writes once a second while the UI reads. Without it a read blocks a write
  // and the feed stutters exactly when a lane is busiest.
  db.pragma('journal_mode = WAL')
  return db
}

export class ChatStore {
  private readonly db: Database.Database

  constructor(path = join(operatorDir(), 'chat.db')) {
    this.db = openDb(path)
    // Schema identical to chatstore.rs. `IF NOT EXISTS` must be a no-op on an existing db —
    // that is what makes a Tauri-era chat.db open here rather than being rebuilt empty.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        session_id TEXT NOT NULL,
        seq        INTEGER NOT NULL,
        kind       TEXT NOT NULL,
        text       TEXT NOT NULL,
        ts         TEXT NOT NULL,
        images     TEXT,
        tool       TEXT,
        PRIMARY KEY (session_id, seq)
      );
      CREATE TABLE IF NOT EXISTS replies (
        id         TEXT PRIMARY KEY,
        project_id TEXT,
        session_id TEXT NOT NULL,
        to_target  TEXT NOT NULL,
        text       TEXT NOT NULL,
        ts         TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS replies_by_project ON replies (project_id, ts);
    `)
    // The two late-added columns, as ALTERs for a db created before they existed. They throw
    // on a db that already has them, which is the normal case — hence the swallow.
    for (const col of ['images', 'tool']) {
      try { this.db.exec(`ALTER TABLE messages ADD COLUMN ${col} TEXT`) } catch { /* already present */ }
    }
    this.purgeInjectedRows(path)
  }

  /** ONE-TIME cleanup of Claude Code's plumbing turns that were persisted before the parser
   *  learned to drop them (measured on a real store: 191 rows across 33 sessions).
   *
   *  Nothing renders these anyway now that the reading panel is gone, so this is about the
   *  store rather than about correctness on screen — both guards stay. Deleting them here means
   *  the rows stop being loaded, searched and shipped to the renderer on every session open.
   *
   *  Guarded by `PRAGMA user_version` so it runs exactly once per database, and it takes a FILE
   *  BACKUP first: this is the only destructive statement in the app, and a bad prefix would eat
   *  real conversation. The backup sits beside the db as `chat.db.pre-v1.bak` and is never
   *  cleaned up automatically — it is the user's undo.
   *
   *  Deleting rows leaves gaps in `seq`. That is safe: `load` orders by seq and never assumes it
   *  is dense, and the next seq comes from the tailer's own counter, not from the store. */
  private purgeInjectedRows(path: string): void {
    const version = Number((this.db.pragma('user_version', { simple: true }) as number) ?? 0)
    if (version >= SCHEMA_VERSION) return

    const where = INJECTED_PREFIXES.map(() => 'text LIKE ?').join(' OR ')
    // Count first — a backup is only worth writing if there is something to lose.
    const doomed = Number((this.db.prepare(`SELECT COUNT(*) c FROM messages WHERE ${where}`)
      .get(...INJECTED_PREFIXES) as { c: number }).c)

    if (doomed > 0 && path !== ':memory:') {
      // Checkpoint first, or the backup copy misses everything still sitting in the WAL.
      this.db.pragma('wal_checkpoint(TRUNCATE)')
      try {
        copyFileSync(path, `${path}.pre-v1.bak`)
      } catch {
        // NO BACKUP, NO DELETE. Leaving the rows is harmless (the renderer hides them);
        // deleting them without an undo is not.
        return
      }
    }
    if (doomed > 0) this.db.prepare(`DELETE FROM messages WHERE ${where}`).run(...INJECTED_PREFIXES)
    this.db.pragma(`user_version = ${SCHEMA_VERSION}`)
  }

  /** UPSERT on (session_id, seq). A tool call is written when it starts and rewritten when its
   *  result arrives, so the same seq is appended twice by design — an INSERT would throw on the
   *  second, losing every tool result in the store. */
  append(sessionId: string, entries: Array<[number, NarrationEntry]>): void {
    const stmt = this.db.prepare(
      `INSERT INTO messages (session_id, seq, kind, text, ts, images, tool)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id, seq) DO UPDATE SET
         kind = excluded.kind, text = excluded.text, ts = excluded.ts,
         images = excluded.images, tool = excluded.tool`,
    )
    const tx = this.db.transaction((rows: Array<[number, NarrationEntry]>) => {
      for (const [seq, e] of rows) {
        stmt.run(sessionId, seq, e.kind, e.text, e.timestamp,
          e.images?.length ? JSON.stringify(e.images) : null,
          e.tool ? JSON.stringify(e.tool) : null)
      }
    })
    tx(entries)
  }


  /** Tool-output distribution per session, for the Tuning page.
   *
   *  THE DISTRIBUTION IS THE FINDING, which is why this returns p50 AND p90 and never a mean. A
   *  lane at p50 2.1k and p90 96k is not "a bit chatty" — it is one turn in ten swallowing half a
   *  context window, and a mean of 12k would have described neither turn.
   *
   *  Read from the store rather than re-parsed from transcripts: `outputChars` is the ORIGINAL
   *  length, kept when the output itself was capped at 2000 chars on the way in, so the transcript
   *  no longer holds it and this table is the only place the true size survives.
   *
   *  `ts` is a text column of ISO timestamps, so a lexicographic `>=` against an ISO cutoff is a
   *  correct range filter — same encoding, same ordering.
   */
  toolOutputStats(sinceIso?: string): ToolOutputStats[] {
    const rows = this.db.prepare(
      sinceIso
        ? 'SELECT session_id, tool FROM messages WHERE kind = ? AND tool IS NOT NULL AND ts >= ?'
        : 'SELECT session_id, tool FROM messages WHERE kind = ? AND tool IS NOT NULL',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ).all(...(sinceIso ? ['tool', sinceIso] : ['tool'])) as Array<{ session_id: string; tool: string }>

    const acc = new Map<string, { chars: number[]; total: number; byTool: Map<string, number> }>()
    for (const row of rows) {
      let block: { name?: unknown; outputChars?: unknown; output?: unknown }
      try { block = JSON.parse(row.tool) } catch { continue }
      // `outputChars` is the true length; `output` is the capped copy. Falling back to the capped
      // string's length would silently floor every large result at 2000 and erase the p90 this
      // whole function exists to report.
      const chars = typeof block.outputChars === 'number'
        ? block.outputChars
        : typeof block.output === 'string' ? block.output.length : 0
      if (chars <= 0) continue
      const name = typeof block.name === 'string' ? block.name : 'unknown'
      let a = acc.get(row.session_id)
      if (!a) { a = { chars: [], total: 0, byTool: new Map() }; acc.set(row.session_id, a) }
      a.chars.push(chars)
      a.total += chars
      a.byTool.set(name, (a.byTool.get(name) ?? 0) + chars)
    }

    const out: ToolOutputStats[] = []
    for (const [session, a] of acc) {
      const sorted = [...a.chars].sort((x, y) => x - y)
      let topTool: string | undefined
      let topToolChars = 0
      for (const [name, c] of a.byTool) if (c > topToolChars) { topTool = name; topToolChars = c }
      out.push({
        session,
        p50: percentile(sorted, 50),
        p90: percentile(sorted, 90),
        totalChars: a.total,
        calls: a.chars.length,
        topTool,
        topToolChars,
      })
    }
    return out.sort((x, y) => y.totalChars - x.totalChars)
  }

  load(sessionId: string): NarrationEntry[] {
    const rows = this.db.prepare(
      'SELECT kind, text, ts, images, tool FROM messages WHERE session_id = ? ORDER BY seq',
    ).all(sessionId) as Array<{ kind: string; text: string; ts: string; images: string | null; tool: string | null }>
    return rows.map((r) => ({
      kind: r.kind as NarrationEntry['kind'],
      text: r.text,
      timestamp: r.ts,
      images: r.images ? (JSON.parse(r.images) as string[]) : [],
      tool: r.tool ? JSON.parse(r.tool) : undefined,
    }))
  }

  /** Replies are keyed by their CONTENT HASH (see directiveId), so re-reading a transcript
   *  after a relaunch reproduces the same id and this becomes a no-op rather than a duplicate. */
  appendReply(id: string, sessionId: string, projectId: string, to: string, text: string, ts: string): void {
    this.db.prepare(
      `INSERT INTO replies (id, project_id, session_id, to_target, text, ts)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
    ).run(id, projectId, sessionId, to, text, ts)
  }

  replies(projectId: string): ProjectReply[] {
    const rows = this.db.prepare(
      'SELECT id, session_id, to_target, text, ts FROM replies WHERE project_id = ? ORDER BY ts',
    ).all(projectId) as Array<{ id: string; session_id: string; to_target: string; text: string; ts: string }>
    return rows.map((r) => ({ id: r.id, sessionId: r.session_id, to: r.to_target, text: r.text, timestamp: r.ts }))
  }

  close(): void { this.db.close() }
}

/** Bumped when a one-time data migration is added to `ArtifactStore`. Tracked in
 *  `artifacts.db`'s own `PRAGMA user_version`, which is independent of `chat.db`'s. */
const ARTIFACTS_SCHEMA_VERSION = 1

/** THE ARTIFACT PLANE. Lanes write here from their own processes, through Operator's MCP
 *  server; the app reads. Phase 1 is lane→Operator only — nothing pushes into a lane. */
/** One `reports` row → the shape the renderer is typed against.
 *
 *  `artifacts` stays the RAW JSON STRING, not a parsed array: `ArtifactReport.artifacts` is
 *  declared as `string` in shared/types.ts and the renderer parses it itself. Handing it an array
 *  here would have it call JSON.parse on an object. */
function rowToReport(r: Record<string, unknown>): ArtifactReport {
  return {
    id: Number(r.id), at: String(r.at), terminalId: String(r.terminal_id),
    projectId: (r.project_id as string) ?? undefined, roleId: (r.role_id as string) ?? undefined,
    taskId: (r.task_id as string) ?? undefined, summary: String(r.summary),
    artifacts: String(r.artifacts ?? '[]'),
    toRole: (r.to_role as string) ?? undefined,
    deliveredAt: (r.delivered_at as string) ?? undefined,
    ackedAt: (r.acked_at as string) ?? undefined,
    branch: (r.branch as string) ?? undefined, head: (r.head as string) ?? undefined,
    verdict: r.verdict === 'pass' || r.verdict === 'changes' ? r.verdict : undefined,
  }
}

/** The first line that has text, cut at 200 characters. */
export function headlineOf(text: string): string {
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (t) return t.length > 200 ? `${t.slice(0, 199).trimEnd()}…` : t
  }
  return ''
}

/** The `to_role` values a queue for `role` accepts. A coordinator answers to EVERY coordinator id: a
 *  lane's report is addressed `operator`, and a coordinator still keyed by the pre-rename
 *  `orchestrator` id would otherwise never be told (review-xproject-devports, A4). */
function addresseesOf(role: string): string[] {
  return (COORDINATOR_ROLE_IDS as readonly string[]).includes(role) ? [...COORDINATOR_ROLE_IDS] : [role]
}

/** A report's task, read by its id. An MCP server started by an older build stores what the lane passed,
 *  which can be the ref: it is read as the one task of the report's own project that has it. */
const REPORT_TASK = `COALESCE((SELECT MAX(t.task_id) FROM task_refs t WHERE t.project_id = reports.project_id
  AND t.ref = LOWER(reports.task_id) HAVING COUNT(*) = 1), task_id) AS task_id`

/** A task as `task_refs` has it. The role and title are null for one that no app of this version has seen. */
export interface KnownTask { id: string; roleId: string | null; title: string | null }

export class ArtifactStore {
  private readonly db: Database.Database

  constructor(path = join(operatorDir(), 'artifacts.db')) {
    this.db = openDb(path)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS reports (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        at          TEXT NOT NULL,
        terminal_id TEXT NOT NULL,
        project_id  TEXT,
        role_id     TEXT,
        task_id     TEXT,
        summary     TEXT NOT NULL,
        artifacts   TEXT NOT NULL DEFAULT '[]',
        seen        INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS reports_seen ON reports (seen, id);
      -- One project's reports, newest first (listReportHeadlines, the Work tab). Without it a
      -- project with few reports scans the whole table. Created here, which runs at every open,
      -- so a store made before the index gets it the next time the app starts.
      CREATE INDEX IF NOT EXISTS reports_by_project ON reports (project_id, id);
      -- WORKTREE RELEASE ON EXIT: a lane called worktree_done while it was still running in the
      -- directory, so the removal waits for its pty to end. Main reads open rows when that pty
      -- exits, re-checks the directory, and writes the outcome. app_pid scopes a row to the run
      -- that spawned the lane, because terminal ids restart at t0 every run.
      CREATE TABLE IF NOT EXISTS worktree_release (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        at          TEXT NOT NULL,
        terminal_id TEXT NOT NULL,
        project_id  TEXT,
        app_pid     TEXT,
        path        TEXT NOT NULL,
        branch      TEXT NOT NULL,
        source_repo TEXT NOT NULL,
        handled_at  TEXT,
        outcome     TEXT
      );
      CREATE INDEX IF NOT EXISTS worktree_release_open ON worktree_release (terminal_id, handled_at);
      CREATE TABLE IF NOT EXISTS task_status (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        at          TEXT NOT NULL,
        terminal_id TEXT NOT NULL,
        project_id  TEXT,
        task_id     TEXT NOT NULL,
        status      TEXT NOT NULL,
        applied     INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS task_status_applied ON task_status (applied, id);
      -- DISPATCH OVER THE BUS: a request/verdict pair, because the two halves run in different
      -- processes. The MCP server is short-lived, one process per tool call, and cannot hold the
      -- delivery brakes -- those are a pure function over state living in the app's memory, and
      -- the app owns the roster, the tasks and the board. So the server ASKS and the app ANSWERS,
      -- through the same store the report path already uses.
      --
      -- One row, written by the server and updated by the app. answered_at is the flag the server
      -- polls on, and a verdict is never half-visible because SQLite gives the whole UPDATE or
      -- none of it.
      CREATE TABLE IF NOT EXISTS dispatch_requests (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        at          TEXT NOT NULL,
        terminal_id TEXT NOT NULL,
        project_id  TEXT,
        role_id     TEXT,
        kind        TEXT NOT NULL,          -- 'dispatch' | 'reply'
        lane        TEXT NOT NULL,
        body        TEXT NOT NULL,
        answered_at TEXT,
        outcome     TEXT,                   -- 'send' | 'launching' | 'refused'
        address     TEXT,
        text        TEXT,
        task_id     TEXT,
        reason      TEXT
      );
      CREATE INDEX IF NOT EXISTS dispatch_requests_open ON dispatch_requests (answered_at, id);
      -- WHICH TASKS A PROJECT HAS HAD, so that the MCP server can turn the ref a lane passes into a
      -- task id (resolveTask). The tasks themselves live in projects.json. A row stays after its task
      -- is removed there: a report on it can still arrive, and it names the right task then too.
      CREATE TABLE IF NOT EXISTS task_refs (
        project_id  TEXT NOT NULL,
        task_id     TEXT NOT NULL,
        ref         TEXT NOT NULL,
        role_id     TEXT,
        title       TEXT,
        PRIMARY KEY (project_id, task_id)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS task_refs_ref ON task_refs (project_id, ref);
    `)
    this.migrateReports()
    this.backfillDelivered()
  }

  /** THE BACKFILL, run exactly once per database.
   *
   *  `delivered_at` arrived long after the table did, so every row written before that migration
   *  has it NULL — 310 of them, back to 2026-08-06 — and `undeliveredFor` read the whole backlog
   *  as "never announced" and replayed it at the coordinator on every launch, one pty line per
   *  row. Those rows are not undelivered; they are from before anything recorded delivery.
   *
   *  `delivered_at = at` rather than a timestamp of the migration: the claim being written is
   *  "this one had its moment", and `at` is when that moment was. It also keeps the column
   *  honest for the Inbox, which shows the value.
   *
   *  WHY NOT A TIME CUTOFF (this shipped as one first, and it was wrong): "ignore anything older
   *  than app launch" also silences reports a lane files while the app is CLOSED, which is
   *  exactly when a lane is most likely to be working unattended. A one-time backfill divides on
   *  the migration, not on the clock, so history goes quiet and everything filed afterwards is
   *  still announced whenever the app next opens.
   *
   *  NOT AN ACK. These rows stay `acked_at IS NULL`, so the Inbox still shows them unread and
   *  still counts them — announced and read are different facts, and only a human opening one
   *  writes the second.
   *
   *  Guarded by `PRAGMA user_version`, the same mechanism `ChatStore.purgeInjectedRows` uses. No
   *  backup is taken here because nothing is destroyed: one NULL column becomes a timestamp that
   *  was already in the row next to it.
   *
   *  ONE TRANSACTION, AND IT MUST BE `immediate()`. Any process that opens this database may be
   *  the one to run it — the app, or any lane's `mcp-serve` — and they routinely open it at the
   *  same moment, on the same WAL file. Read-check, UPDATE and set-version as three loose
   *  statements can interleave: both processes read version 0, one runs the UPDATE and stamps 1,
   *  and the second's UPDATE — now running AFTER a report the first process's caller has already
   *  inserted — marks that fresh report delivered and it is never announced. `BEGIN IMMEDIATE`
   *  takes the write lock at the top, so the loser waits and then reads version 1 and does
   *  nothing, which is the whole contract this migration rests on. */
  private backfillDelivered(): void {
    this.db.transaction(() => {
      const version = Number((this.db.pragma('user_version', { simple: true }) as number) ?? 0)
      if (version >= ARTIFACTS_SCHEMA_VERSION) return
      this.db.prepare('UPDATE reports SET delivered_at = at WHERE delivered_at IS NULL').run()
      this.db.pragma(`user_version = ${ARTIFACTS_SCHEMA_VERSION}`)
    }).immediate()
  }

  /** THE LIFECYCLE COLUMNS, added rather than replacing anything.
   *
   *  A report row used to mean only "this exists in a table", which stood in for "it reached
   *  someone" — and for the whole life of the Electron shell nothing read the table at all, so the
   *  two were very far apart. `to_role` says who it is FOR (it used to implicitly mean "the
   *  coordinator" and nothing else); `delivered_at` is set when a human or the coordinator has
   *  actually been shown it; `acked_at` when someone opened it. written → delivered → acked.
   *
   *  `ALTER TABLE … ADD COLUMN` per column, each tolerated if it is already there: SQLite has no
   *  `IF NOT EXISTS` for columns, and this database has 298 rows of real history that a
   *  drop-and-recreate would throw away. */
  private migrateReports(): void {
    for (const col of ['to_role TEXT', 'delivered_at TEXT', 'acked_at TEXT', 'branch TEXT', 'head TEXT', 'verdict TEXT']) {
      try { this.db.exec(`ALTER TABLE reports ADD COLUMN ${col}`) } catch { /* already present */ }
    }
    // Whose task a ref names, and who sent a status (`mayMarkTask`).
    for (const add of ['task_refs ADD COLUMN role_id TEXT', 'task_refs ADD COLUMN title TEXT', 'task_status ADD COLUMN role_id TEXT']) {
      try { this.db.exec(`ALTER TABLE ${add}`) } catch { /* already present */ }
    }
  }

  insertReport(at: string, terminalId: string, projectId: string | null, roleId: string | null, taskId: string | null, summary: string, artifactsJson: string, toRole: string | null = null, git: { branch: string | null; head: string | null } = { branch: null, head: null }, verdict: ArtifactReport['verdict'] = null): number {
    const r = this.db.prepare(
      `INSERT INTO reports (at, terminal_id, project_id, role_id, task_id, summary, artifacts, to_role, branch, head, verdict)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(at, terminalId, projectId, roleId, taskId, summary, artifactsJson, toRole, git.branch, git.head, verdict ?? null)
    return Number(r.lastInsertRowid)
  }

  /** Mark a report as SHOWN to its recipient. Idempotent — the first delivery is the one that
   *  counts, and a second announcement of the same report is the noise this timestamp prevents.
   *
   *  DELIVERY ONLY. It does not touch `acked_at` or `seen`: announcing a report to a lane is not
   *  a human reading it, and writing the ack here would empty the Inbox's unread count for
   *  messages nobody has opened. The caller writes this AFTER the announcement has actually gone
   *  into the composer, so an announce that fails or is skipped leaves the row announceable.
   *
   *  `at` is an ISO-8601 UTC string, the same format `insertReport` is given for `at` (both come
   *  from `new Date().toISOString()` — the MCP server's for the row, `ipc.ts`'s for this). The
   *  column is only ever read back for display and for an IS NULL test, never compared against
   *  another timestamp, so the format is a display contract rather than an ordering one. */
  markReportDelivered(id: number, at: string): void {
    this.db.prepare('UPDATE reports SET delivered_at = ? WHERE id = ? AND delivered_at IS NULL').run(at, id)
  }

  /** Mark a report as OPENED. This is the only signal in the system that a report was actually
   *  read, as opposed to written, stored, or announced. */
  markReportAcked(id: number, at: string): void {
    this.db.prepare('UPDATE reports SET acked_at = ?, seen = 1 WHERE id = ?').run(at, id)
  }

  /** Undo an ack: clears `acked_at` AND `seen`, putting the row back exactly as
   *  `markReportAcked` found it. Delivery is left alone — it was still announced, and claiming
   *  otherwise would announce it again.
   *
   *  NO LONGER REACHABLE. It existed for the Inbox's `mark unread` control, which made
   *  ack-on-open safe to have; the mailbox — the ack, the unread dot and that control — was cut
   *  on 2026-08-29, and `artifactMarkUnread` went with it from the IPC surface. Kept because the
   *  column and its historical values are still in the store, so the write that undoes an ack
   *  should not have to be rewritten if anything ever reads them again. */
  markReportUnread(id: number): void {
    this.db.prepare('UPDATE reports SET acked_at = NULL, seen = 0 WHERE id = ?').run(id)
  }

  /** Reports written for `role` that have never been delivered, oldest first — the queue the
   *  idle announcement drains. Oldest first because a backlog should be read in the order it
   *  happened, not newest-first like a browsing list.
   *
   *  SCOPED BY PROJECT, because this database is not. `~/.operator/artifacts.db` is ONE global
   *  store for every project on the machine, and the queue was filtered by role alone — so a
   *  `code` lane reporting in `uwazi-app` was announced into the composer of the `operator` lane
   *  of whatever project happened to be open, with a summary about a repo that coordinator has
   *  never seen. Observed: reports #313/#316/#318, all stamped `project_id=uwazi-app-d9bb8dcc`,
   *  announced to a coordinator working in `operator`.
   *
   *  `project_id IS NULL` still passes. A row that could not name its project is unattributable,
   *  not foreign; dropping it from every queue would make it permanently unannounceable, which is
   *  the silence this whole plane exists to remove. A null-project row is the one case where
   *  showing it to the wrong coordinator beats showing it to nobody.
   *
   *  NO PROJECT, NO QUEUE (X3 in dev/results/lane-instances-and-message-mixing-2026-09-25.md). A
   *  caller with no project used to get the UNSCOPED queue: a coordinator tab that had lost its stamp
   *  announced every project's reports into its own composer, and because delivery is stamped once,
   *  their real coordinators then never heard of them. It now gets nothing; the caller logs it. */
  undeliveredFor(role: string, limit: number, projectId?: string | null): ArtifactReport[] {
    if (!projectId) return []
    const roles = addresseesOf(role)
    const rows = this.db.prepare(
      `SELECT id, at, terminal_id, project_id, role_id, ${REPORT_TASK}, summary, artifacts, to_role, delivered_at, acked_at, branch, head, verdict
         FROM reports WHERE delivered_at IS NULL AND (to_role IN (${roles.map(() => '?').join(', ')}) OR to_role IS NULL)
          AND (project_id = ? OR project_id IS NULL)
        ORDER BY id ASC LIMIT ?`,
    ).all(...roles, projectId, limit) as Array<Record<string, unknown>>
    return rows.map(rowToReport)
  }

  /** Undelivered reports filed before `before`, oldest first — the ones the announce pass folds
   *  into one summary line instead of announcing one by one.
   *
   *  The announce queue had no age limit, so a report filed while no coordinator was idle waited
   *  until one was — nine days, for operator #623 — and was then typed in ahead of the new ones.
   *  This used to mark them delivered right here and type nothing, which lost Design's #1789
   *  without a trace (2026-10-02). It now only reads: the caller types the summary and marks each
   *  row delivered after the line has gone in, the same order as a single announcement. Same filter
   *  as `undeliveredFor` (role, project scope), so these are exactly the rows that queue would have
   *  announced. */
  staleUndeliveredFor(role: string, before: string, projectId?: string | null): ArtifactReport[] {
    // No project, nothing: unscoped, this took other projects' reports (X3).
    if (!projectId) return []
    const roles = addresseesOf(role)
    const rows = this.db.prepare(
      `SELECT id, at, terminal_id, project_id, role_id, ${REPORT_TASK}, summary, artifacts, to_role, delivered_at, acked_at, branch, head, verdict
         FROM reports WHERE delivered_at IS NULL AND (to_role IN (${roles.map(() => '?').join(', ')}) OR to_role IS NULL) AND at < ?
          AND (project_id = ? OR project_id IS NULL)
        ORDER BY id ASC`,
    ).all(...roles, before, projectId) as Array<Record<string, unknown>>
    return rows.map(rowToReport)
  }

  /** Record that a lane released its worktree for removal when its pty ends. One open row per
   *  terminal + path + app run: a second call answers from the existing row. */
  insertRelease(r: { at: string; terminalId: string; projectId: string | null; appPid: string | null; path: string; branch: string; sourceRepo: string }): number {
    const open = this.db.prepare(
      `SELECT id FROM worktree_release WHERE terminal_id = ? AND path = ? AND app_pid IS ? AND handled_at IS NULL`,
    ).get(r.terminalId, r.path, r.appPid) as { id: number } | undefined
    if (open) return open.id
    const res = this.db.prepare(
      `INSERT INTO worktree_release (at, terminal_id, project_id, app_pid, path, branch, source_repo) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(r.at, r.terminalId, r.projectId, r.appPid, r.path, r.branch, r.sourceRepo)
    return Number(res.lastInsertRowid)
  }

  /** Open release rows for this pty, in this app run. */
  openReleases(terminalId: string, path: string, appPid: string): Array<{ id: number; branch: string; sourceRepo: string }> {
    return (this.db.prepare(
      `SELECT id, branch, source_repo FROM worktree_release
        WHERE terminal_id = ? AND path = ? AND app_pid = ? AND handled_at IS NULL ORDER BY id`,
    ).all(terminalId, path, appPid) as Array<{ id: number; branch: string; source_repo: string }>)
      .map((row) => ({ id: row.id, branch: row.branch, sourceRepo: row.source_repo }))
  }

  /** Every open release in this app run: lanes that called worktree_done and are still running.
   *  The renderer reads this to retire such a lane when work is dispatched to its role. */
  pendingReleases(appPid: string): Array<{ terminalId: string; projectId: string | null; path: string; at: string }> {
    return (this.db.prepare(
      `SELECT terminal_id, project_id, path, at FROM worktree_release
        WHERE app_pid = ? AND handled_at IS NULL ORDER BY id`,
    ).all(appPid) as Array<{ terminal_id: string; project_id: string | null; path: string; at: string }>)
      .map((row) => ({ terminalId: row.terminal_id, projectId: row.project_id, path: row.path, at: row.at }))
  }

  /** Releases filed by an earlier app run since it started, with how each ended. Read at boot to
   *  catch a lane that called worktree_done after that run last wrote last-run.json. */
  releasesOfRun(appPid: string, since: string): Array<{ terminalId: string; at: string; outcome: string | null }> {
    return (this.db.prepare(
      `SELECT terminal_id, at, outcome FROM worktree_release WHERE app_pid = ? AND at >= ? ORDER BY id`,
    ).all(appPid, since) as Array<{ terminal_id: string; at: string; outcome: string | null }>)
      .map((row) => ({ terminalId: row.terminal_id, at: row.at, outcome: row.outcome }))
  }

  /** Cancel this lane's open releases that are OLDER than `promptAt`: it took new work after
   *  `worktree_done`, so its directory is in use again and must not be removed at exit, and
   *  dispatch must not retire it. The lane calls `worktree_done` again when that work is done.
   *  Returns how many rows it settled. */
  cancelReleasesBefore(terminalId: string, appPid: string, promptAt: string, at: string): number {
    const r = this.db.prepare(
      `UPDATE worktree_release SET handled_at = ?, outcome = 'cancelled: new work after release'
        WHERE terminal_id = ? AND app_pid = ? AND handled_at IS NULL AND at < ?`,
    ).run(at, terminalId, appPid, promptAt)
    return Number(r.changes)
  }

  /** Cancel every open release for this lane in this run: Operator itself typed work into it. */
  cancelReleases(terminalId: string, appPid: string, at: string): number {
    const r = this.db.prepare(
      `UPDATE worktree_release SET handled_at = ?, outcome = 'cancelled: new work after release'
        WHERE terminal_id = ? AND app_pid = ? AND handled_at IS NULL`,
    ).run(at, terminalId, appPid)
    return Number(r.changes)
  }

  markReleaseHandled(id: number, at: string, outcome: string): void {
    this.db.prepare(`UPDATE worktree_release SET handled_at = ?, outcome = ? WHERE id = ? AND handled_at IS NULL`).run(at, outcome, id)
  }

  releaseOutcome(id: number): { handledAt: string | null; outcome: string | null } | undefined {
    const row = this.db.prepare(`SELECT handled_at, outcome FROM worktree_release WHERE id = ?`).get(id) as { handled_at: string | null; outcome: string | null } | undefined
    return row ? { handledAt: row.handled_at, outcome: row.outcome } : undefined
  }

  /** What this process has written to `task_refs`, by `project task`: the role and the start of the text. */
  private readonly notedTasks = new Map<string, string>()

  /** Record the tasks of `projects`, as the renderer just saved them. Called on every save, so only
   *  tasks that are new, or whose role or text changed, are written. Tolerant of shape: it is a file's
   *  content. */
  noteTasks(projects: readonly unknown[]): void {
    const fresh: Array<{ key: string; said: string; row: [string, string, string, string | null, string] }> = []
    for (const p of projects) {
      const { id: projectId, tasks } = (p ?? {}) as { id?: unknown; tasks?: unknown }
      if (typeof projectId !== 'string' || !projectId || !Array.isArray(tasks)) continue
      for (const t of tasks) {
        const { id: taskId, roleId, text } = (t ?? {}) as { id?: unknown; roleId?: unknown; text?: unknown }
        if (typeof taskId !== 'string' || !taskId) continue
        const role = typeof roleId === 'string' && roleId ? roleId : null
        const start = typeof text === 'string' ? text.slice(0, 400) : ''
        const key = `${projectId} ${taskId}`
        const said = `${role ?? ''}\n${start}`
        if (this.notedTasks.get(key) !== said) fresh.push({ key, said, row: [projectId, taskId, taskRef(taskId), role, headlineOf(start)] })
      }
    }
    if (!fresh.length) return
    const stmt = this.db.prepare(`INSERT INTO task_refs (project_id, task_id, ref, role_id, title) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (project_id, task_id) DO UPDATE SET role_id = excluded.role_id, title = excluded.title`)
    this.db.transaction(() => { for (const { row } of fresh) stmt.run(...row) })()
    for (const { key, said } of fresh) this.notedTasks.set(key, said)
  }

  /** The task `given` names, by its ref or its full id, among the tasks of ONE project. Null
   *  for a task of another project, an unknown one, a ref that two tasks share, and a caller with no
   *  project: the caller of this treats all four the same, so nothing is learned about other projects. */
  resolveTask(projectId: string | null, given: string): KnownTask | null {
    const id = givenTaskId(given)
    if (!projectId || !id) return null
    const columns = 'SELECT task_id AS id, role_id AS roleId, title FROM task_refs WHERE project_id = ?'
    const exact = this.db.prepare(`${columns} AND task_id = ?`).get(projectId, id) as KnownTask | undefined
    if (exact) return exact
    const byRef = this.db.prepare(`${columns} AND ref = ? LIMIT 2`).all(projectId, id.toLowerCase()) as KnownTask[]
    return byRef.length === 1 ? byRef[0] : null
  }

  insertStatus(at: string, terminalId: string, projectId: string | null, taskId: string, status: string, roleId: string | null = null): number {
    const r = this.db.prepare(
      'INSERT INTO task_status (at, terminal_id, project_id, task_id, status, role_id) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(at, terminalId, projectId, taskId, status, roleId)
    return Number(r.lastInsertRowid)
  }

  listReports(limit: number): ArtifactReport[] {
    const rows = this.db.prepare(
      `SELECT id, at, terminal_id, project_id, role_id, ${REPORT_TASK}, summary, artifacts, to_role, delivered_at, acked_at, branch, head, verdict
         FROM reports ORDER BY id DESC LIMIT ?`,
    ).all(limit) as Array<Record<string, unknown>>
    return rows.map(rowToReport)
  }

  /** One report by id, from any project — the caller decides whether it may see it. */
  getReport(id: number): ArtifactReport | undefined {
    const row = this.db.prepare(
      `SELECT id, at, terminal_id, project_id, role_id, ${REPORT_TASK}, summary, artifacts, to_role, delivered_at, acked_at, branch, head, verdict
         FROM reports WHERE id = ?`,
    ).get(id) as Record<string, unknown> | undefined
    return row ? rowToReport(row) : undefined
  }

  /** The latest `limit` reports of one project, newest first. */
  listProjectReports(projectId: string, limit: number): ArtifactReport[] {
    const rows = this.db.prepare(
      `SELECT id, at, terminal_id, project_id, role_id, ${REPORT_TASK}, summary, artifacts, to_role, delivered_at, acked_at, branch, head, verdict
         FROM reports WHERE project_id = ? ORDER BY id DESC LIMIT ?`,
    ).all(projectId, limit) as Array<Record<string, unknown>>
    return rows.map(rowToReport)
  }

  /** The newest `limit` reports of ONE project, newest first, without their text: the Work tab's
   *  read. The summary is cut in SQL, so a long report costs what a short one does, and the
   *  artifacts column is not read at all. The task is read through its ref (`REPORT_TASK`);
   *  branch, head and verdict are present only when recorded. No project, no rows: the store holds every project's. */
  listReportHeadlines(projectId: string, limit: number): ReportHeadline[] {
    if (!projectId) return []
    const rows = this.db.prepare(
      `SELECT id, at, role_id, ${REPORT_TASK}, branch, head, verdict, substr(summary, 1, 600) AS lead
         FROM reports WHERE project_id = ? ORDER BY id DESC LIMIT ?`,
    ).all(projectId, Math.max(1, Math.min(5000, Math.floor(limit) || 600))) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      id: Number(r.id), at: String(r.at),
      roleId: (r.role_id as string) ?? undefined, taskId: (r.task_id as string) ?? undefined,
      headline: headlineOf(String(r.lead ?? '')),
      ...(typeof r.branch === 'string' && r.branch ? { branch: r.branch } : {}),
      ...(typeof r.head === 'string' && r.head ? { head: r.head } : {}),
      ...(r.verdict === 'pass' || r.verdict === 'changes' ? { verdict: r.verdict } : {}),
    }))
  }

  /** One report of ONE project, with its text, for the Work tab's reading view. A report of
   *  another project is not returned. */
  getProjectReport(projectId: string, id: number): ArtifactReport | undefined {
    const r = this.getReport(id)
    return r && projectId && r.projectId === projectId ? r : undefined
  }

  /** Has a lane filed a report since `since`? One counts when it was filed under one of
   *  `terminalIds` (every id the lane has had this run: a resume in place changes it) or names
   *  `taskId` (or its ref, as an MCP server of an older build stores it), and its project is `projectId` or unrecorded. For the renderer's lane alerts
   *  (lib/lane-alerts), which must not answer from its newest-200 cache. */
  hasReportSince(q: { since: string; terminalIds: string[]; taskId?: string | null; projectId?: string | null }): boolean {
    const ids = q.terminalIds.filter((x) => typeof x === 'string' && x)
    const taskId = q.taskId || null
    if (!ids.length && !taskId) return false
    const byId = ids.length ? `terminal_id IN (${ids.map(() => '?').join(', ')})` : '0'
    const row = this.db.prepare(
      `SELECT 1 FROM reports WHERE at >= ? AND (${byId} OR task_id = ? OR LOWER(task_id) = ?)
          AND (? IS NULL OR project_id IS NULL OR project_id = ?) LIMIT 1`,
    ).get(q.since, ...ids, taskId, taskId && taskRef(taskId), q.projectId ?? null, q.projectId ?? null)
    return !!row
  }

  // ── dispatch over the bus ──────────────────────────────────────────────────────────────────

  /** Ask the app where a dispatch should go. Returns the row id to poll on. */
  openDispatch(r: { terminalId: string; projectId: string | null; roleId: string | null; kind: 'dispatch' | 'reply'; lane: string; body: string }): number {
    const info = this.db.prepare(
      `INSERT INTO dispatch_requests (at, terminal_id, project_id, role_id, kind, lane, body)
       VALUES (?,?,?,?,?,?,?)`,
    ).run(new Date().toISOString(), r.terminalId, r.projectId, r.roleId, r.kind, r.lane, r.body)
    return Number(info.lastInsertRowid)
  }

  /** The verdict for one request, or null while the app has not answered yet. */
  dispatchVerdict(id: number): { outcome: string; address?: string; text?: string; taskId?: string; reason?: string } | null {
    const row = this.db.prepare(
      'SELECT outcome, address, text, task_id, reason FROM dispatch_requests WHERE id = ? AND answered_at IS NOT NULL',
    ).get(id) as Record<string, unknown> | undefined
    if (!row) return null
    return {
      outcome: String(row.outcome ?? 'refused'),
      address: (row.address as string) ?? undefined,
      text: (row.text as string) ?? undefined,
      taskId: (row.task_id as string) ?? undefined,
      reason: (row.reason as string) ?? undefined,
    }
  }

  /** Everything the app has not yet ruled on. */
  /** How long an unanswered request is still worth acting on.
   *
   *  The MCP server gives up at 15s and tells its caller, in as many words, that nothing was sent
   *  and no task was created. Past that the answer can no longer reach anyone, so acting on the
   *  row would make that message retroactively false. 30s rather than 15 because the two are
   *  different processes reading different clocks, and expiring a request the lane is still
   *  waiting on would be the worse mistake. */
  static readonly DISPATCH_TTL_MS = 30_000

  /** Answer every request too old to be acted on, so downtime does not replay as a burst.
   *
   *  THE FAILURE THIS PREVENTS: the app is closed while lanes keep running — they are ptys, and
   *  `--mcp-serve` is spawned by `claude`, not by Operator. Each dispatch inserts a row, blocks
   *  15s, times out, and correctly reports that nothing happened. Without an age cutoff the next
   *  morning's first poll read every one of those rows and acted on all of them: tasks created
   *  and lanes launched for dispatches whose callers gave up hours earlier and whose context was
   *  gone.
   *
   *  Answered rather than deleted. The row is the only record that the request existed, and
   *  `refused` with a reason is a true statement about what happened to it. */
  expireDispatches(ttlMs = ArtifactStore.DISPATCH_TTL_MS): number {
    const cutoff = new Date(Date.now() - ttlMs).toISOString()
    return Number(this.db.prepare(
      `UPDATE dispatch_requests SET answered_at = ?, outcome = 'refused', reason = ?
       WHERE answered_at IS NULL AND at < ?`,
    ).run(new Date().toISOString(), 'expired: Operator was not running when this was sent, and the caller has long since stopped waiting', cutoff).changes)
  }

  /** Requests still worth answering. Expired ones are closed out first, in the same call, so no
   *  caller can read a stale row by forgetting to sweep. */
  openDispatches(): Array<{ id: number; at: string; terminalId: string; projectId?: string; roleId?: string; kind: string; lane: string; body: string }> {
    this.expireDispatches()
    const rows = this.db.prepare(
      'SELECT id, at, terminal_id, project_id, role_id, kind, lane, body FROM dispatch_requests WHERE answered_at IS NULL ORDER BY id',
    ).all() as Array<Record<string, unknown>>
    return rows.map((r) => ({
      id: Number(r.id), at: String(r.at), terminalId: String(r.terminal_id),
      projectId: (r.project_id as string) ?? undefined, roleId: (r.role_id as string) ?? undefined,
      kind: String(r.kind), lane: String(r.lane), body: String(r.body),
    }))
  }

  /** The app's answer. One UPDATE, so a verdict is never half-visible to the polling server. */
  answerDispatch(id: number, v: { outcome: string; address?: string; text?: string; taskId?: string; reason?: string }): void {
    this.db.prepare(
      `UPDATE dispatch_requests SET answered_at = ?, outcome = ?, address = ?, text = ?, task_id = ?, reason = ?
       WHERE id = ? AND answered_at IS NULL`,
    ).run(new Date().toISOString(), v.outcome, v.address ?? null, v.text ?? null, v.taskId ?? null, v.reason ?? null, id)
  }

  /** Drop answered rows older than a week. The table is a mailbox, not a log — the dispatch
   *  record that matters is the TASK, which lives in `projects.json`: a retry and the Work tab read
   *  that one. The week is for looking into a delivery that went wrong. */
  pruneDispatches(olderThanMs = 7 * 24 * 60 * 60 * 1000): number {
    const cutoff = new Date(Date.now() - olderThanMs).toISOString()
    return Number(this.db.prepare(
      'DELETE FROM dispatch_requests WHERE answered_at IS NOT NULL AND at < ?',
    ).run(cutoff).changes)
  }

  pendingStatus(): ArtifactStatusEvent[] {
    const rows = this.db.prepare(
      'SELECT id, at, terminal_id, project_id, task_id, status, role_id FROM task_status WHERE applied = 0 ORDER BY id',
    ).all() as Array<Record<string, unknown>>
    return rows.map((r) => ({
      id: Number(r.id), at: String(r.at), terminalId: String(r.terminal_id),
      projectId: (r.project_id as string) ?? undefined, taskId: String(r.task_id), status: String(r.status),
      ...(typeof r.role_id === 'string' && r.role_id ? { roleId: r.role_id } : {}),
    }))
  }

  /** Acked AFTER the task is written through, so a crash REPLAYS a status rather than dropping
   *  it. That ordering is the whole reason this is a two-step protocol. */
  markApplied(ids: number[]): void {
    if (!ids.length) return
    const stmt = this.db.prepare('UPDATE task_status SET applied = 1 WHERE id = ?')
    this.db.transaction((xs: number[]) => { for (const id of xs) stmt.run(id) })(ids)
  }

  close(): void { this.db.close() }
}
