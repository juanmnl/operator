import type { AgentSession, ArtifactReport, DispatchRecord, GateRefusal } from '../../shared/types'
import { chipForOutcome, type OutcomeChip } from './dispatch-outcome'
import { COORDINATOR_ROLE_IDS } from './dispatch'

// THE COMMS RECORD — what was sent, what came back, and what was blocked by which brake. Pure,
// so the timeline is one tested function rather than three filters spread across a component.
//
// WHY IT EXISTS. `dev/results/agent-comms-audit.md`, loss #2: a report that reached the database
// was exactly as invisible as one that was never sent. `artifactReports` was wired at the IPC
// layer and called from NOWHERE in the renderer. The audit is explicit that the fix is a durable
// list — "sent dispatches + their outcome, received reports, blocked replies + the specific brake
// that stopped them" — and not a toast on insert:
//
//   > a durable list … is what turns "silence means no report" from a claim the system can't back
//   > up into one it actually can.
//
// WHAT IT IS NOT, since 2026-08-29: a mailbox. This module used to carry `unreadCount`,
// `unreadByRole` and a third `ReportState` (`acked`) written when someone EXPANDED a row. All
// three are gone, and the reasons are worth keeping written down:
//   1. The reader is usually an AGENT, not the user. "Acked" recorded that an automated read
//      happened — it measured the wrong thing while looking authoritative.
//   2. It was a chore whose only reward was clearing itself. Precedent: undelivered dispatches
//      piled up seven deep and needed a Dismiss bolted on.
//   3. It duplicated task state. "Lane finished, here is the result" is a task moving to Done
//      carrying its output — recording it a second time as mail gave two places that could
//      disagree about one fact.
// `written` vs `delivered` STAYS. A `written` row is a report that reached nobody, and a surface
// that says so is the difference between an audit trail and a list.
//
// PROJECT-WIDE, not per-lane (settled here, 2026-08-29 — see dev/results/inbox-cut-the-mailbox.md
// for the full argument). The failure this repo has actually suffered is a CASCADE: the hop-limit
// budget is one scalar per lane, so a brake in one lane starves the coordinator and the fleet
// goes quiet together. You cannot see that shape one lane at a time. A per-lane record also
// forced its own triage loop — answering "did anything arrive?" meant opening six panels and
// remembering six answers, which is the mailbox chore wearing a navigation costume.
//
// EVERY OUTCOME LABEL COMES FROM `chipForOutcome`, imported, never rewritten here (D1). A first
// version of this module had a seven-entry copy that DISAGREED with the shared one — it put
// `undelivered` in the blocked set, so a row read "Not delivered — the bytes went out…", which
// contradicts itself in one sentence; and it inked `rejected`/`unassigned` as warnings, so a
// declined dispatch shouted as loudly as a hop limit. `dispatch-outcome.ts`'s own header records
// this exact failure happening once before.

/** The two states a report can honestly be in.
 *
 *  `written` should be RARE and short-lived: a row sitting there means the reader is broken, and
 *  the surface says so rather than smoothing it over. There is no third state — nothing in the
 *  system acks any more, so a value that could only ever be produced by the deleted mailbox would
 *  be a label nobody can reach. Legacy rows carrying `ackedAt` map to `delivered`, which is true
 *  of every one of them: they were opened, and opening required being shown. */
export type ReportState = 'written' | 'delivered'

/** THE WORD FOR A REPORT'S STATE, in one place. The dispatch half of this record learned the hard
 *  way that a second copy of a vocabulary disagrees with the first (see this file's header and
 *  `dispatch-outcome.ts`); the report half gets the same treatment before it can happen twice.
 *  Two surfaces print these — the project's Comms log and the task's own result card. */
export const reportStateLabel = (s: ReportState): string =>
  s === 'delivered' ? 'reported' : 'reached nobody'

/** A file a report carried back. `[{name, content}]` — CONTENT, never a path: a path lives in the
 *  reporting lane's own checkout and is unreadable from anywhere else. */
export interface ReportArtifact { name?: string; content?: string }

/** A report, as every surface reads it. One shape for the timeline and for the task card, so the
 *  two can never disagree about what a report says. */
export interface ReportRow {
  kind: 'report'
  id: number
  at: string
  /** The lane that reported. */
  from: string
  /** The lane it was addressed to. Absent on the column's legacy rows meant the coordinator. */
  to: string
  /** The task it answers, when the lane named one. */
  taskId?: string
  title: string
  summary: string
  artifacts: ReportArtifact[]
  state: ReportState
}

export interface DispatchRow {
  kind: 'dispatch'
  id: string
  at: string
  from: string
  to: string
  task: string
  title: string
  /** The RAW outcome, carried alongside its chip. Every LABEL comes from `chipForOutcome`, but a
   *  surface deciding whether to offer Approve must branch on the enum — string-matching the
   *  label is exactly how a second, disagreeing vocabulary gets born (see this file's header). */
  outcome: DispatchRecord['outcome']
  chip: OutcomeChip
  /** The brake's OWN sentence, persisted at block time. Shown as the `ⓘ` line. */
  note?: string
  /** Set on an agent↔agent reply delivery. Such a row is never retried or routed as a dispatch. */
  replyId?: string
}

/** One row in the merged timeline. `kind` selects which half of the union is populated. */
export type CommsRow = ReportRow | DispatchRow

/** A stable React key. Ids collide across the two halves (`1` is a report id and `d1` a dispatch
 *  id, but a numeric report id and a string dispatch id can still stringify the same way). */
export const rowKey = (r: CommsRow): string => `${r.kind}:${r.id}`

/** The first line of a summary, which is what a list row shows. Reports are written as prose and
 *  routinely open with a heading or a sentence; the rest belongs in the expanded body. */
export function headline(summary: string, max = 120): string {
  const first = summary.split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  const clean = first.replace(/^#+\s*/, '').replace(/^\*\*(.*)\*\*$/, '$1')
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

/** The record of a dispatch its sender carries over the bus: the first line only. */
export function busRecord(d: { id: string; at: string; fromRoleId?: string; toRoleId: string; task: string; taskId: string }): DispatchRecord {
  return { ...d, task: headline(d.task, 200), outcome: 'sent', overBus: true }
}

export function reportState(r: ArtifactReport): ReportState {
  return r.deliveredAt || r.ackedAt ? 'delivered' : 'written'
}

/** Parse the artifacts blob defensively — it is a JSON string written by another process. */
function parseArtifacts(raw: string): ReportArtifact[] {
  try {
    const v = JSON.parse(raw || '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

/** Absent `toRole` means the coordinator — which is what every one of the ~298 rows written
 *  before the column existed meant implicitly. */
export function toReportRow(r: ArtifactReport, coordinatorRole = 'operator'): ReportRow {
  return {
    kind: 'report',
    id: r.id,
    at: r.at,
    from: r.roleId || r.terminalId,
    to: r.toRole || coordinatorRole,
    taskId: r.taskId ?? undefined,
    title: headline(r.summary),
    summary: r.summary,
    artifacts: parseArtifacts(r.artifacts),
    state: reportState(r),
  }
}

/** Reports belonging to this project.
 *
 *  A row with NO `projectId` is kept rather than dropped: it cannot be attributed, and dropping
 *  it would make the timeline quietly shorter than the truth on exactly the machine with the most
 *  history. The cost is that an unattributable row appears under every project, which is visible
 *  and correctable; a silently missing report is neither. */
export function reportsOfProject(projectId: string | undefined, reports: readonly ArtifactReport[]): ArtifactReport[] {
  return reports.filter((r) => !r.projectId || !projectId || r.projectId === projectId)
}

/** THE TIMELINE, newest first: every report and every dispatch this project has, in one list.
 *
 *  Dispatches arrive already project-scoped (`project.dispatches`); reports come from one
 *  app-wide poll and are scoped here. */
export function projectComms(args: {
  projectId?: string
  reports: readonly ArtifactReport[]
  records: readonly DispatchRecord[]
  coordinatorRole?: string
}): CommsRow[] {
  const { projectId, reports, records, coordinatorRole = 'operator' } = args
  const rows: CommsRow[] = [
    ...reportsOfProject(projectId, reports).map((r) => toReportRow(r, coordinatorRole)),
    ...records.map((d): DispatchRow => ({
      kind: 'dispatch',
      id: d.id,
      at: d.at,
      from: d.fromRoleId ?? '—',
      to: d.toRoleId ?? '—',
      task: d.task ?? '',
      title: headline(d.task ?? ''),
      outcome: d.outcome,
      chip: chipForOutcome(d.outcome),
      note: d.note,
      ...(d.replyId ? { replyId: d.replyId } : {}),
    })),
  ]
  return rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
}

/** The one pty line an idle coordinator gets when a report lands.
 *
 *  SHORT ON PURPOSE, and it is not the report. The audit is emphatic that reports must keep the
 *  property `OPERATOR-REPLY` lacks — no racing a paste against the TUI's composer, no truncation
 *  cap standing in for a receipt — so this announces and points, and the coordinator pulls the
 *  text itself with `read_report`, which has no delivery race. */
/** How old an unannounced report may be and still be announced on its own line. Older ones are
 *  folded into ONE summary line (`staleSummary`) and then marked delivered, so a nine-day backlog
 *  does not come back as nine days of lines (the announce pass in DashboardView). Twelve hours
 *  covers a report filed overnight; the 2026-09-14 backlog was days. */
export const REPORT_ANNOUNCE_MAX_AGE_MS = 12 * 60 * 60 * 1000

/** The ISO cutoff for `artifactStaleUndelivered`: reports filed before it are summarised, not announced one by one. */
export function announceCutoff(now: number): string {
  return new Date(now - REPORT_ANNOUNCE_MAX_AGE_MS).toISOString()
}

export function announcement(report: ArtifactReport): string {
  const from = report.roleId || report.terminalId
  // NAMES THE TOOL. The task card and the Comms log are screens; the coordinator cannot see either,
  // so pointing it there left it with an 80-character headline and no way to the rest.
  return `[Operator] report #${report.id} from ${from}: ${headline(report.summary, 80)} — read it with ${readReportCall(report.id)}`
}

/** How a coordinator reads a report in full: `read_report` on Operator's MCP server. */
export function readReportCall(id: number | string): string {
  return `mcp__operator__read_report(${id})`
}

/** Is this lane BETWEEN TURNS, i.e. safe to paste one announcement line into?
 *
 *  `running`/`compacting` means a turn is in flight and the line would land mid-thought; `ended`
 *  means there is nobody to tell; no session at all means the tab is not a lane yet.
 *
 *  A function rather than an inline condition because it has to be asked TWICE — once before the
 *  announce pass starts, and again before EVERY line in it. Announcing wakes the lane, so by the
 *  second report of a batch the answer has usually changed: the first announcement is what put
 *  the lane into `running`, and the batch used to keep typing into it anyway.
 *
 *  Moved here from `inbox.ts` when the mailbox was cut. It is about the ANNOUNCE path, which
 *  survived the cut intact, not about the mailbox surface that did not — so it lands next to
 *  `announcement`, the line it guards. */
/** Is the lane between turns — free to receive a keystroke that means what it looks like?
 *
 *  ONE DEFINITION, because two surfaces now ask it and they must not drift: this gate, and the
 *  toolbar's model/effort chips, which type a slash command straight into the pty.
 *
 *  `idle` is in the set for completeness and is currently unreachable from a tracked lane —
 *  neither tailer emits it, `derive_phase` returns only running/compacting/waiting. That is what
 *  made the chips' first gate (`phase === 'idle'`) dead on arrival. It stays listed rather than
 *  removed because `SessionPhase` still declares it and a session with no transcript at all
 *  legitimately has no turn in flight. */
// `asking` is NOT between turns: the lane is mid-turn with a question dialog in the pty, and text
// typed into it would land in the dialog as an answer.
export function isBetweenTurns(phase: string | null | undefined): boolean {
  return phase === 'idle' || phase === 'waiting'
}

// A DIALOG OPEN IN THE LANE (`dialogOpen`), or a startup screen (`startupScreen`), is not between turns
// either, whatever the phase says: the dialog takes the keys.
export function canAnnounceTo(session: Pick<AgentSession, 'status' | 'phase' | 'dialogOpen' | 'startupScreen' | 'sharedConversation'> | undefined): boolean {
  if (!session || session.status === 'ended' || session.dialogOpen || session.startupScreen || session.sharedConversation) return false
  return isBetweenTurns(session.phase)
}

/** The phases in which a lane's pty takes a typed message as a message: between turns it starts a
 *  turn, mid-turn Claude Code queues it. Every other phase (`approval`, `asking`, and any phase
 *  added later that is not listed here) holds Operator's writes. Fail-closed on purpose: a phase
 *  this list does not know may be a prompt, and a Return typed into a prompt answers it.
 *
 *  `asking` is held (review M4): probed on 2.1.339, a paste plus Return into an AskUserQuestion
 *  dialog was submitted as the person's answer, and into an MCP form it pressed Decline or filled
 *  the field (dev/results/typing-hold-probes-2026-12-07.md, section 2). The coordinator still gets
 *  the stall line, so a held message costs only the wait. */
const TYPEABLE_PHASES: ReadonlySet<string> = new Set(['idle', 'waiting', 'running', 'compacting'])

/** Must every write Operator makes to this lane wait (lib/submit-queue `blocked`)? True while it
 *  shows a permission prompt (`approval`), a dialog (`dialogOpen`), a startup screen
 *  (`startupScreen`, review 2 N1), or a phase not in `TYPEABLE_PHASES`. An ended lane is never held:
 *  there is nothing to type into. */
export function holdsTyping(session: Pick<AgentSession, 'status' | 'phase' | 'dialogOpen' | 'startupScreen' | 'sharedConversation'>): boolean {
  if (session.status === 'ended') return false
  // In another lane's conversation (review D1): a message would land where two lanes read it.
  return !!session.dialogOpen || !!session.startupScreen || !!session.sharedConversation || !TYPEABLE_PHASES.has(session.phase)
}

/** Why a lane holds Operator's writes, as a phrase after its name ("Code is waiting for the user to
 *  approve a permission prompt"). For the dispatcher's note and the pane's held notice (review M3). */
export function heldWhy(session: Pick<AgentSession, 'status' | 'phase' | 'dialogOpen' | 'startupScreen' | 'sharedConversation'> | undefined): string {
  if (!session) return 'has not reported its state yet'
  if (session.startupScreen && session.status !== 'ended') return 'is waiting at a startup screen'
  if (session.sharedConversation && session.status !== 'ended') return 'has opened a conversation another lane is using'
  if (session.phase === 'approval') return 'is waiting for the user to approve a permission prompt'
  if (session.phase === 'asking') return 'is waiting on a question only the user can answer'
  if (session.dialogOpen) return 'has a dialog open'
  return holdsTyping(session) ? `is in a state Operator does not know (${session.phase})` : 'has just closed a prompt'
}

/** How long main must have refused a lane's writes before the held Restart is offered when the lane's
 *  session shows nothing that takes the keys (review F1). Long enough to outlast a prompt's settle
 *  period and the second before a session update shows a prompt main already saw. */
export const MAIN_HOLD_RESTART_MS = 10_000
/** Main marks a lane `startupScreen` `STARTUP_SCREEN_MS` (10 s, main/transcript) after its spawn, on
 *  the next tick, and the session reaches the renderer after that. A `not-started` hold waits this
 *  long before Restart is offered (review D5), so the mark has been set when the lane is at a startup
 *  screen. Measured from the hold, which began after the spawn: at least this long after it too. */
export const NOT_STARTED_RESTART_MS = 10_000 + 2_000

/** How long main's hold must have lasted before the held Restart is offered. */
export function mainHoldRestartMs(mainHold: { reason?: GateRefusal } | undefined): number {
  return mainHold?.reason === 'not-started' ? NOT_STARTED_RESTART_MS : MAIN_HOLD_RESTART_MS
}

/** Is the lane menu's held Restart offered (review 2 N2, review F1)? When the lane's session holds
 *  typing (a prompt, a question, a dialog), or main has refused its writes for `MAIN_HOLD_RESTART_MS`
 *  with nothing in the session to say why: the only other way out of either is Close. Never at a
 *  startup screen, where a restart shows the same screen again. */
export function heldRestartOffered(
  session: Pick<AgentSession, 'status' | 'phase' | 'dialogOpen' | 'startupScreen' | 'sharedConversation'> | undefined,
  mainHold: { since: number; reason?: GateRefusal } | undefined,
  nowMs: number,
): boolean {
  if (!session || session.status === 'ended' || session.startupScreen) return false
  if (holdsTyping(session)) return true
  return !!mainHold && nowMs - mainHold.since >= mainHoldRestartMs(mainHold)
}

/** The pane's line for messages held on a prompt or by main's gate (`DraftHoldNotice`). Worded from
 *  the lane's session when it shows what holds them, else from the reason main gave (review F1): a
 *  lane whose descriptor cannot be found or read is not "closing a prompt". */
export function heldNotice(
  count: string,
  session: Pick<AgentSession, 'status' | 'phase' | 'dialogOpen' | 'startupScreen' | 'sharedConversation'> | undefined,
  mainHold: { since: number; reason?: GateRefusal } | undefined,
  nowMs: number,
): string {
  const restart = heldRestartOffered(session, mainHold, nowMs)
  const shared = `${count}: this lane has opened a conversation another lane is using. They\u00a0are typed in once it leaves it.`
  if (session?.sharedConversation && session.status !== 'ended') {
    return `${shared}${restart ? ' Restart\u00a0it from its ⋯\u00a0menu to take it back to its own.' : ''}`
  }
  if (session && holdsTyping(session)) {
    return `${count}: this lane ${heldWhy(session)}. They\u00a0are typed in once it closes.${restart ? ' If\u00a0no prompt shows here, restart the lane from its ⋯\u00a0menu.' : ''}`
  }
  const way = restart ? ' If\u00a0it does not clear, restart the lane from its ⋯\u00a0menu.' : ''
  switch (mainHold?.reason) {
    case 'no-descriptor':
    case 'read-failed':
      return `${count}: Operator can’t read this lane’s state. They\u00a0are typed in once it can.${way}`
    case 'not-started':
      return `${count}: this lane has not reported its state yet. They\u00a0are typed in once it does.${way}`
    case 'unknown-status':
      return `${count}: this lane is in a state Operator does not know. They\u00a0are typed in once it leaves it.${way}`
    case 'waiting':
      return `${count}: this lane shows a prompt. They\u00a0are typed in once it closes.${way}`
    case 'shared-conversation':
      return `${shared}${way}`
    default:
      return `${count}: this lane ${heldWhy(session)}. They\u00a0are typed in once it closes.${way}`
  }
}

/** Is the lane mid-turn, for the submit queue's verdict (`busy`)? Anything not between turns,
 *  so a phase this app does not know reads busy, never idle. */
export function isMidTurnForDelivery(session: Pick<AgentSession, 'status' | 'phase'>): boolean {
  return session.status !== 'ended' && !isBetweenTurns(session.phase)
}

/** The tab fields the announce pass reads. */
export interface AnnounceTab { id: string; roleId?: string; projectId?: string }

/** Why the announce pass does NOT serve this tab right now, or `null` when it should.
 *
 *  `not a coordinator` is the common case and is never logged; the others are what the announce
 *  log records when a coordinator's reports wait (2026-10-02: nothing said why t2 went unserved
 *  for four hours while idle). */
export function announceSkip(
  tab: AnnounceTab,
  sessions: readonly Pick<AgentSession, 'terminalId' | 'status' | 'phase' | 'dialogOpen'>[],
  inFlight: Pick<ReadonlySet<string>, 'has'>,
  hasDraft: (terminalId: string) => boolean = () => false,
): string | null {
  if (!COORDINATOR_ROLE_IDS.includes((tab.roleId ?? '').toLowerCase())) return 'not a coordinator'
  // BETWEEN TURNS ONLY — see `canAnnounceTo`.
  const session = sessions.find((s) => s.terminalId === tab.id)
  if (!canAnnounceTo(session)) return session ? (session.status !== 'ended' && session.dialogOpen ? 'dialog open' : `phase ${session.status === 'ended' ? 'ended' : session.phase}`) : 'no session'
  if (inFlight.has(tab.id)) return 'in flight'
  // NOT INTO A DRAFT (review F5, 2026-10-24). The line would wait in the submit queue on the
  // person's text, holding this coordinator's in-flight entry with no sign outside its pane, and go
  // into the turn their Enter starts. Reports are durable, so they wait here instead, unannounced.
  if (hasDraft(tab.id)) return 'unsent text in the composer'
  return null
}

/** The coordinators one announce pass serves: EVERY idle coordinator not already being served.
 *
 *  It used to be one per pass — a single app-wide `announcingRef` plus a `break` after the first
 *  tab that passed the gates — so with several idle coordinators only the first in tab order was
 *  served, and coordinators later in the list waited for the next pass or were never reached
 *  (lane-signal-back research, 2026-10-02: mantel went from 65% of reports announced within five
 *  minutes to 14% once two coordinators were opened ahead of it). The in-flight set is per tab,
 *  so one coordinator's slow `submit` (up to 30 s a line) holds only that coordinator. */
export function coordinatorsToAnnounce<T extends AnnounceTab>(
  terminals: readonly T[],
  sessions: readonly Pick<AgentSession, 'terminalId' | 'status' | 'phase' | 'dialogOpen'>[],
  inFlight: Pick<ReadonlySet<string>, 'has'>,
  hasDraft?: (terminalId: string) => boolean,
): T[] {
  return terminals.filter((tab) => announceSkip(tab, sessions, inFlight, hasDraft) === null)
}

/** How often the announce pass re-runs on its own, besides on a session, tab or report change.
 *  A report that lands while its coordinator is already idle changes no session, so without a
 *  timer it waited for an unrelated update; on 2026-10-02 that was the next Mac wake, hours later. */
export const ANNOUNCE_TICK_MS = 5_000

/** How long one pass may hold a coordinator before its in-flight entry is dropped and the next pass
 *  serves it again. A pass waits on its writes, up to `RESCUE_AFTER_MS` (30 s) a line for three
 *  reports; past three minutes it is held by something else, and the entry used to stay for as long
 *  as that lasted, with nothing logged (`announceSkip` left "in flight" out of the log). */
export const ANNOUNCE_IN_FLIGHT_MAX_MS = 3 * 60_000
/** How often a coordinator still held by an in-flight pass is logged again after the first time. */
export const ANNOUNCE_IN_FLIGHT_LOG_MS = 5 * 60_000

/** One pass serving a coordinator: when it began, and a token so a pass whose entry was dropped
 *  does not clear its successor's when it ends. */
export interface InFlightEntry { since: number; token: number }

/** Remove the entries older than `ANNOUNCE_IN_FLIGHT_MAX_MS`, and say which, with their age. The
 *  pass they belonged to may still finish; the lines it is writing stay claimed (`claimLine`), so
 *  the next pass does not write them a second time. */
export function dropStaleInFlight(inFlight: Map<string, InFlightEntry>, now: number): Array<{ id: string; ageMs: number }> {
  const dropped: Array<{ id: string; ageMs: number }> = []
  for (const [id, e] of inFlight) {
    if (now - e.since >= ANNOUNCE_IN_FLIGHT_MAX_MS) { inFlight.delete(id); dropped.push({ id, ageMs: now - e.since }) }
  }
  return dropped
}

/** Is a coordinator held by an in-flight pass logged now? When it first blocks (`lastLoggedAt`
 *  undefined), then every `ANNOUNCE_IN_FLIGHT_LOG_MS` while it stays blocked. */
export function inFlightLogDue(lastLoggedAt: number | undefined, now: number): boolean {
  return lastLoggedAt === undefined || now - lastLoggedAt >= ANNOUNCE_IN_FLIGHT_LOG_MS
}

/** Claim `line` for `terminalId` while a pass writes it and marks its reports. False when another
 *  pass holds it: a pass whose in-flight entry was dropped can still be writing it, and a second
 *  copy would announce the same reports twice. Released with `releaseLine`. */
export function claimLine(claims: Map<string, Set<string>>, terminalId: string, line: string): boolean {
  const held = claims.get(terminalId) ?? new Set<string>()
  if (held.has(line)) return false
  held.add(line)
  claims.set(terminalId, held)
  return true
}

export function releaseLine(claims: Map<string, Set<string>>, terminalId: string, line: string): void {
  const held = claims.get(terminalId)
  if (!held) return
  held.delete(line)
  if (!held.size) claims.delete(terminalId)
}

/** Age, for the announce log: `45s`, `12m`, `3m05s`. */
export function ageText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const rest = s % 60
  return rest ? `${m}m${String(rest).padStart(2, '0')}s` : `${m}m`
}

/** How long reports may wait for a coordinator before the announce log says so with the reason,
 *  and its pane says how long. */
export const REPORTS_PENDING_LONG_MS = 10 * 60_000

/** The announce-log line for reports that have waited `REPORTS_PENDING_LONG_MS` for this coordinator,
 *  or null. `key` changes with the oldest report and the reason, so the caller logs each once.
 *  `lastOutcome` is the pass's last result for the lane, the reason when nothing skips it. */
export function reportsPendingLog(
  waiting: readonly Pick<ArtifactReport, 'id' | 'at'>[],
  skip: string | null,
  now: number,
  lastOutcome?: string,
): { key: string; line: string } | null {
  const oldest = oldestWaiting(waiting)
  if (!oldest || now - oldest.at < REPORTS_PENDING_LONG_MS) return null
  const reason = skip ?? `served${lastOutcome ? `, last ${lastOutcome}` : ''}`
  return {
    key: `${oldest.id}\n${reason}`,
    line: `reports pending=${waiting.length} oldest=#${oldest.id} waited=${ageText(now - oldest.at)} reason=${reason}`,
  }
}

function oldestWaiting(waiting: readonly Pick<ArtifactReport, 'id' | 'at'>[]): { id: number; at: number } | null {
  let best: { id: number; at: number } | null = null
  for (const r of waiting) {
    const at = Date.parse(r.at)
    if (!Number.isNaN(at) && (!best || at < best.at)) best = { id: r.id, at }
  }
  return best
}

/** How many times one announce line is written to a coordinator without the transcript showing
 *  it before its reports are marked delivered anyway.
 *
 *  An unconfirmed line leaves its reports undelivered so the next pass writes it again, which is
 *  right for a write that was lost. It had no limit: on 2026-11-20 a coordinator whose transcript
 *  Operator had stopped reading was typed the same line every 32 s for 14 hours, about 370 turns,
 *  each of which the lane answered. Two writes cover a lost one; past that the missing
 *  confirmation says the lane cannot be observed, not that the line did not arrive. */
export const ANNOUNCE_MAX_UNCONFIRMED = 2

/** Count one unconfirmed write of `line` to `terminalId`. True when the limit is reached: the
 *  caller marks the line's reports delivered and stops writing it. The count is dropped then, and
 *  by `announceConfirmed`. */
export function announceUnconfirmed(counts: Map<string, number>, terminalId: string, line: string): boolean {
  const key = `${terminalId}\n${line}`
  const n = (counts.get(key) ?? 0) + 1
  if (n >= ANNOUNCE_MAX_UNCONFIRMED) { counts.delete(key); return true }
  counts.set(key, n)
  return false
}

/** The transcript showed `line`: forget its unconfirmed writes. */
export function announceConfirmed(counts: Map<string, number>, terminalId: string, line: string): void {
  counts.delete(`${terminalId}\n${line}`)
}

/** How long a report may sit unannounced before its coordinator's pane says so. An idle
 *  coordinator is told within one tick (`ANNOUNCE_TICK_MS`), so anything shorter would flash on
 *  every report. */
export const REPORTS_WAITING_NOTE_AFTER_MS = 30_000

/** The reports the announce pass still owes this coordinator, from the reports the app already
 *  holds. The same rule as the store's `undeliveredFor`: not delivered, addressed to a coordinator
 *  or to nobody, in this project or in none. The app holds the newest 200 reports of all
 *  projects, so a very old backlog can count low. */
export function waitingReportsFor(tab: AnnounceTab, reports: readonly ArtifactReport[]): ArtifactReport[] {
  if (!tab.projectId || !COORDINATOR_ROLE_IDS.includes((tab.roleId ?? '').toLowerCase())) return []
  return reports.filter((r) => !r.deliveredAt
    && (!r.toRole || COORDINATOR_ROLE_IDS.includes(r.toRole))
    && (!r.projectId || r.projectId === tab.projectId))
}

/** The line a coordinator's pane shows while reports wait for it, or null when there is nothing to
 *  say: no report has waited `REPORTS_WAITING_NOTE_AFTER_MS`, or the pass is serving the lane and
 *  none has waited `REPORTS_PENDING_LONG_MS`.
 *
 *  `skip` is `announceSkip`'s answer for the lane. The reason was only ever written to the
 *  announce log, so a coordinator whose reports waited looked the same as one with none: from
 *  2026-11-10 to 2026-12-01, 54 reports waited more than two hours on a lane that read `running`
 *  while idle, and nothing on screen said so. */
export function reportsWaitingNote(waiting: readonly Pick<ArtifactReport, 'at'>[], skip: string | null, now: number): string | null {
  if (!waiting.length || skip === 'not a coordinator') return null
  const oldest = Math.min(...waiting.map((r) => Date.parse(r.at)).filter((t) => !Number.isNaN(t)))
  if (!(now - oldest >= REPORTS_WAITING_NOTE_AFTER_MS)) return null
  const n = waiting.length
  // PAST `REPORTS_PENDING_LONG_MS` THE PANE SAYS HOW LONG, and says it while a pass serves the lane
  // too. Those two cases showed nothing before: a pass stuck in flight, or one that wrote every few
  // seconds with nothing delivered, looked the same as a lane with no reports.
  const long = now - oldest >= REPORTS_PENDING_LONG_MS
  const mins = Math.floor((now - oldest) / 60_000)
  const waited = `${n === 1 ? '1 report has' : `${n} reports have`} waited ${mins} min`
  if (skip === null || skip === 'in flight') {
    if (!long) return null
    return skip === null
      ? `${waited}. Operator\u00a0tries again every few seconds while this lane is idle`
      : `${waited}. Operator\u00a0is still writing an earlier line to this lane`
  }
  const subject = n === 1 ? '1 report waits' : `${n} reports wait`
  const age = long ? ` (${mins} min)` : ''
  switch (skip) {
    case 'phase running': return `${subject} for this turn to end${age}`
    case 'phase asking': return `${subject} until the question is answered${age}`
    case 'phase compacting': return `${subject} until the compaction finishes${age}`
    case 'unsent text in the composer': return `${subject} until you send or clear what you typed${age}`
    case 'phase ended': return `${subject}: this session has ended${age}`
    case 'no session': return `${subject}: Operator has no session for this lane yet${age}`
    default: return `${subject}: ${skip}${age}`
  }
}

/** How many report ids `staleSummary` lists before it says "and N more". */
export const STALE_SUMMARY_MAX_IDS = 20

/** The one line a coordinator gets in place of reports too old to announce one by one.
 *
 *  Expiry used to mark them delivered and type NOTHING, so a coordinator that was starved or
 *  asleep for twelve hours lost the report without a trace (Design's #1789, 2026-10-02). One line
 *  keeps what the cutoff was for — no backlog replayed as a wall of lines — and still tells the
 *  coordinator which lanes reported and how to read them. Grouped by lane, oldest first. */
export function staleSummary(reports: readonly ArtifactReport[]): string {
  const byLane = new Map<string, number[]>()
  for (const r of [...reports].sort((a, b) => a.id - b.id).slice(0, STALE_SUMMARY_MAX_IDS)) {
    const lane = r.roleId || r.terminalId || 'unknown lane'
    byLane.set(lane, [...(byLane.get(lane) ?? []), r.id])
  }
  const listed = [...byLane].map(([lane, ids]) => `${lane} ${ids.map((id) => `#${id}`).join(' ')}`).join('; ')
  const more = reports.length > STALE_SUMMARY_MAX_IDS ? ` and ${reports.length - STALE_SUMMARY_MAX_IDS} more` : ''
  const n = reports.length
  const hours = REPORT_ANNOUNCE_MAX_AGE_MS / 3_600_000
  return `[Operator] ${n} ${n === 1 ? 'report' : 'reports'} older than ${hours} h ${n === 1 ? 'was' : 'were'} not announced while you were busy or away: ${listed}${more} — read each with ${readReportCall('<id>')}`
}
