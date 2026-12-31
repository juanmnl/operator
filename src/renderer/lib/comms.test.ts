import { describe, it, expect } from 'vitest'
import type { AgentSession, ArtifactReport, DispatchRecord } from '../../shared/types'
import { REPORTS_WAITING_NOTE_AFTER_MS, REPORTS_PENDING_LONG_MS, ANNOUNCE_IN_FLIGHT_MAX_MS, ANNOUNCE_IN_FLIGHT_LOG_MS, dropStaleInFlight, inFlightLogDue, claimLine, releaseLine, ageText, reportsPendingLog, type InFlightEntry, reportsWaitingNote, waitingReportsFor, ANNOUNCE_MAX_UNCONFIRMED, announceConfirmed, announceUnconfirmed, announcement, announceSkip, canAnnounceTo, coordinatorsToAnnounce, headline, projectComms, reportsOfProject, reportState, reportStateLabel, rowKey, STALE_SUMMARY_MAX_IDS, staleSummary, toReportRow } from './comms'

const report = (over: Partial<ArtifactReport> = {}): ArtifactReport => ({
  id: 1, at: '2026-08-24T10:00:00Z', terminalId: 't3', projectId: 'p', roleId: 'code',
  taskId: null, summary: 'Did the thing', artifacts: '[]', ...over,
})

const record = (over: Partial<DispatchRecord> = {}): DispatchRecord => ({
  id: 'd1', at: '2026-08-24T09:00:00Z', fromRoleId: 'operator', toRoleId: 'code',
  task: 'Do the thing', outcome: 'sent', ...over,
})

describe('headline', () => {
  it('takes the first non-empty line', () => {
    expect(headline('\n\nFirst line\nsecond')).toBe('First line')
  })
  it('strips a leading markdown heading or bold wrapper — reports are written as prose', () => {
    expect(headline('## Result\nbody')).toBe('Result')
    expect(headline('**Done**')).toBe('Done')
  })
  it('truncates with an ellipsis, never mid-list-row', () => {
    expect(headline('x'.repeat(200), 10)).toBe(`${'x'.repeat(9)}…`)
  })
  it('is empty for an empty summary rather than throwing', () => {
    expect(headline('')).toBe('')
  })
})

// TWO STATES, and what each honestly claims. `written` means stored and seen by nobody — the
// state the whole audit is about. There is no third: the mailbox that produced `acked` is gone,
// and a value nothing can write is a label nobody can reach.
describe('reportState', () => {
  it('is written until something has shown it', () => {
    expect(reportState(report())).toBe('written')
  })
  it('is delivered once the recipient was told', () => {
    expect(reportState(report({ deliveredAt: 'x' }))).toBe('delivered')
  })
  it('reads a LEGACY acked row as delivered — it was opened, and opening required being shown', () => {
    expect(reportState(report({ ackedAt: 'y' }))).toBe('delivered')
    expect(reportState(report({ deliveredAt: 'x', ackedAt: 'y' }))).toBe('delivered')
  })
})

// One vocabulary, two surfaces. The dispatch half of this record was born with a second copy of
// its labels that disagreed with the shared one; the report half never gets the chance.
describe('reportStateLabel', () => {
  it('names both states, and never says "unread" — nothing reads, so nothing is unread', () => {
    expect(reportStateLabel('delivered')).toBe('reported')
    expect(reportStateLabel('written')).toBe('reached nobody')
  })
})

describe('toReportRow', () => {
  // 298 rows of real history predate the `toRole` column, and every one of them meant "the
  // coordinator". Reading them as addressed to nobody would blank the timeline on the machine
  // that has the most to show.
  it('gives a LEGACY row with no toRole to the coordinator', () => {
    expect(toReportRow(report({ toRole: undefined })).to).toBe('operator')
    expect(toReportRow(report({ toRole: 'qa' })).to).toBe('qa')
  })

  it('falls back to the terminal id when a report has no role', () => {
    expect(toReportRow(report({ roleId: null })).from).toBe('t3')
  })

  it('parses artifacts defensively — that JSON is written by another process', () => {
    expect(toReportRow(report({ artifacts: 'not json' })).artifacts).toEqual([])
    expect(toReportRow(report({ artifacts: '{"a":1}' })).artifacts).toEqual([])
    expect(toReportRow(report({ artifacts: '[{"name":"x"}]' })).artifacts).toEqual([{ name: 'x' }])
  })
})

describe('reportsOfProject', () => {
  it('keeps this project and drops another', () => {
    const rs = [report({ id: 1, projectId: 'p' }), report({ id: 2, projectId: 'other' })]
    expect(reportsOfProject('p', rs).map((r) => r.id)).toEqual([1])
  })

  // An unattributable row appears under every project, which is visible and correctable; a
  // silently missing report is neither, and silence-that-looks-like-success is the exact failure
  // this record exists to make checkable.
  it('KEEPS an unattributed row rather than hiding it', () => {
    expect(reportsOfProject('p', [report({ id: 9, projectId: null })]).map((r) => r.id)).toEqual([9])
  })

  // Ported from `forProject` in the deleted `inbox.test.ts` — the two lanes wrote the same scope
  // independently and this was the one case only the other copy pinned. `undefined` is what a
  // surface passes before it knows its project, and dropping everything there would read as "no
  // reports" rather than "not scoped yet".
  it('returns everything when there is no project to scope by', () => {
    const rs = [report({ id: 1, projectId: 'p' }), report({ id: 2, projectId: 'other' })]
    expect(reportsOfProject(undefined, rs).map((r) => r.id)).toEqual([1, 2])
  })
})

// D1: every dispatch label comes from `chipForOutcome`. A first version of this module had a
// second seven-entry vocabulary that DISAGREED with it — these two cases are exactly where.
describe('projectComms — labels come from the shared vocabulary, never a second copy', () => {
  const chipOf = (o: DispatchRecord['outcome']) => {
    const [row] = projectComms({ projectId: 'p', reports: [], records: [record({ outcome: o })] })
    if (row.kind !== 'dispatch') throw new Error('expected a dispatch row')
    return row.chip
  }

  it('calls `undelivered` "sent · never started", NOT held — it left and did not arrive', () => {
    expect(chipOf('undelivered').label).toBe('sent · never started')
  })

  it('keeps `rejected` and `unassigned` MUTED — nothing is wrong and nothing retries', () => {
    expect(chipOf('rejected').tone).toBe('muted')
    expect(chipOf('unassigned').tone).toBe('muted')
  })

  it('warns only on the outcomes that actually held something up', () => {
    for (const o of ['hop-limit', 'pair-brake', 'paused', 'pending-approval'] as const) {
      expect(chipOf(o).tone, o).toBe('warn')
    }
  })

  // Review #6540 G5.
  it('says "routed" of one sent over the bus until its delivery was seen', () => {
    const chip = (over: Partial<DispatchRecord>) => {
      const [row] = projectComms({ projectId: 'p', reports: [], records: [record({ outcome: 'sent', overBus: true, ...over })] })
      return row.kind === 'dispatch' ? row.chip : null
    }
    expect(chip({})).toEqual({ label: 'routed · delivery not seen', tone: 'muted' })
    expect(chip({ deliveredAt: '2026-12-31T10:00:00.000Z' })).toEqual({ label: 'delivered', tone: 'accent' })
    expect(chip({ outcome: 'undelivered' })!.label).toBe('sent · never started')
    expect(chip({ overBus: undefined })!.label).toBe('delivered')
  })

  // A surface deciding whether to offer Approve must branch on the ENUM. Carrying the raw
  // outcome next to its chip is what stops the next reader string-matching the label.
  it('carries the raw outcome alongside the chip', () => {
    const [row] = projectComms({ projectId: 'p', reports: [], records: [record({ outcome: 'pending-approval' })] })
    expect(row).toMatchObject({ kind: 'dispatch', outcome: 'pending-approval' })
  })

  it("carries the brake's OWN note through, rather than composing a new sentence", () => {
    const note = 'code → qa sent 6 messages in under a minute, so that pair is suspended.'
    const [row] = projectComms({ projectId: 'p', reports: [], records: [record({ outcome: 'pair-brake', note })] })
    expect(row.kind === 'dispatch' && row.note).toBe(note)
  })
})

describe('projectComms — one chronological timeline for the whole project', () => {
  it('merges reports and dispatches, newest first', () => {
    const rows = projectComms({
      projectId: 'p',
      reports: [report({ id: 1, at: '2026-08-24T10:00:00Z' })],
      records: [record({ id: 'd1', at: '2026-08-24T09:00:00Z' })],
    })
    expect(rows.map((r) => r.kind)).toEqual(['report', 'dispatch'])
  })

  // PROJECT-WIDE IS THE POINT. A cascade is lanes going quiet TOGETHER — the hop-limit budget is
  // one scalar per lane, so a brake in one starves the coordinator and the fleet stalls. Seen one
  // lane at a time, that shape is six unrelated quiet panels.
  it('shows every lane, not just one — a brake cascade is only visible side by side', () => {
    const rows = projectComms({
      projectId: 'p',
      reports: [report({ id: 1, roleId: 'qa', at: '2026-08-24T10:02:00Z' })],
      records: [
        record({ id: 'd1', at: '2026-08-24T10:01:00Z', fromRoleId: 'code', toRoleId: 'qa', outcome: 'hop-limit' }),
        record({ id: 'd2', at: '2026-08-24T10:00:00Z', fromRoleId: 'review', toRoleId: 'qa', outcome: 'hop-limit' }),
      ],
    })
    expect(rows.map((r) => r.from)).toEqual(['qa', 'code', 'review'])
  })

  it('scopes reports to the project — one app-wide poll feeds every project', () => {
    const rows = projectComms({
      projectId: 'p',
      reports: [report({ id: 1, projectId: 'p' }), report({ id: 2, projectId: 'elsewhere' })],
      records: [],
    })
    expect(rows).toHaveLength(1)
  })

  it('is empty rather than throwing with nothing to show', () => {
    expect(projectComms({ projectId: 'p', reports: [], records: [] })).toEqual([])
  })

  // A numeric report id and a string dispatch id can stringify the same way; the kind is what
  // keeps two rows from colliding on one React key.
  it('keys a report and a dispatch apart even when their ids stringify the same', () => {
    expect(rowKey(toReportRow(report({ id: 1 })))).not.toBe(
      rowKey(projectComms({ projectId: 'p', reports: [], records: [record({ id: '1' })] })[0]),
    )
  })
})

describe('announcement — the one pty line, and it is NOT the report', () => {
  it('names the id, the sender and the tool that reads the whole report', () => {
    expect(announcement(report({ id: 42, roleId: 'research', summary: 'Found the cause' })))
      .toBe('[Operator] report #42 from research: Found the cause — read it with mcp__operator__read_report(42)')
  })

  // The coordinator cannot see a task card or the Comms log; the line must point at something it can call.
  it('names the tool whether or not the report has a task, and points at no screen', () => {
    for (const r of [report({ id: 7, taskId: 'task-a' }), report({ id: 8 })]) {
      const line = announcement(r)
      expect(line).toContain(`read it with mcp__operator__read_report(${r.id})`)
      expect(line).not.toContain('task card')
      expect(line).not.toContain('Comms log')
    }
  })

  // Reports exist precisely BECAUSE typing a long paste into a live TUI races its composer.
  // An announcement that carried the report would reintroduce the failure it was built to avoid.
  it('stays short even for a long report', () => {
    const line = announcement(report({ summary: 'x'.repeat(500) }))
    expect(line.length).toBeLessThan(180)
  })

  it('is a single line — it is typed into a pty', () => {
    expect(announcement(report({ summary: 'a\nb\nc' })).includes('\n')).toBe(false)
  })
})


// Ported wholesale from the deleted `inbox.test.ts`. The mailbox was cut; the announce path it
// guards was not, and this guard is the one that stopped a batch typing into a lane it had just
// woken up.
describe('canAnnounceTo — the guard that has to be asked twice', () => {
  const at = (over: Partial<AgentSession> = {}) => ({ status: 'active', phase: 'idle', ...over } as AgentSession)

  it('allows a lane that is between turns', () => {
    expect(canAnnounceTo(at({ phase: 'idle' }))).toBe(true)
    expect(canAnnounceTo(at({ phase: 'waiting' }))).toBe(true)
  })

  it('refuses a lane mid-turn — the announcement would land in a live composer', () => {
    // This is the one the batch used to get wrong: announcement #1 wakes the lane, and #2 and #3
    // were pasted into it while it was still thinking.
    expect(canAnnounceTo(at({ phase: 'running' }))).toBe(false)
    expect(canAnnounceTo(at({ phase: 'compacting' }))).toBe(false)
  })

  it('refuses an ended lane and a tab with no session — there is nobody to tell', () => {
    expect(canAnnounceTo(at({ status: 'ended' }))).toBe(false)
    expect(canAnnounceTo(undefined)).toBe(false)
  })
})

describe('coordinatorsToAnnounce — every idle coordinator, each pass', () => {
  const sess = (terminalId: string, phase: AgentSession['phase'], status: AgentSession['status'] = 'active') =>
    ({ terminalId, phase, status })
  const tab = (id: string, roleId: string, projectId = 'p') => ({ id, roleId, projectId })

  it('serves all three idle coordinators in one pass, not only the first in tab order', () => {
    // 2026-10-02: one per pass starved the coordinators later in the tab list (D1).
    const terminals = [tab('t0', 'operator', 'fastrack'), tab('t1', 'operator', 'umbra'), tab('t2', 'Operator', 'operator')]
    const sessions = [sess('t0', 'waiting'), sess('t1', 'idle'), sess('t2', 'waiting')]
    expect(coordinatorsToAnnounce(terminals, sessions, new Set()).map((t) => t.id)).toEqual(['t0', 't1', 't2'])
  })

  it('leaves out a coordinator that is mid-turn and one already being served, and serves the rest', () => {
    const terminals = [tab('t0', 'operator', 'a'), tab('t1', 'operator', 'b'), tab('t2', 'orchestrator', 'c')]
    const sessions = [sess('t0', 'running'), sess('t1', 'waiting'), sess('t2', 'waiting')]
    expect(coordinatorsToAnnounce(terminals, sessions, new Set(['t1'])).map((t) => t.id)).toEqual(['t2'])
  })

  it('never serves a non-coordinator lane, an ended session, or a tab with no session', () => {
    const terminals = [tab('t3', 'code'), tab('t4', 'operator'), tab('t5', 'operator')]
    const sessions = [sess('t3', 'waiting'), sess('t4', 'waiting', 'ended')]
    expect(coordinatorsToAnnounce(terminals, sessions, new Set())).toEqual([])
  })

  it('skips an idle coordinator with unsent text in its composer, and says why (review F5)', () => {
    const terminals = [tab('t0', 'operator', 'a'), tab('t1', 'operator', 'b')]
    const sessions = [sess('t0', 'waiting'), sess('t1', 'waiting')]
    const drafts = (id: string) => id === 't0'
    expect(coordinatorsToAnnounce(terminals, sessions, new Set(), drafts).map((t) => t.id)).toEqual(['t1'])
    expect(announceSkip(tab('t0', 'operator'), sessions, new Set(), drafts)).toBe('unsent text in the composer')
  })

  it('names why a coordinator was skipped, for the announce log', () => {
    const sessions = [sess('t0', 'running'), sess('t1', 'waiting', 'ended'), sess('t3', 'asking')]
    expect(announceSkip(tab('t9', 'design'), sessions, new Set())).toBe('not a coordinator')
    expect(announceSkip(tab('t0', 'operator'), sessions, new Set())).toBe('phase running')
    expect(announceSkip(tab('t1', 'operator'), sessions, new Set())).toBe('phase ended')
    expect(announceSkip(tab('t2', 'operator'), sessions, new Set())).toBe('no session')
    expect(announceSkip(tab('t3', 'operator'), sessions, new Set())).toBe('phase asking')
    expect(announceSkip(tab('t4', 'operator'), [sess('t4', 'idle')], new Set(['t4']))).toBe('in flight')
    expect(announceSkip(tab('t4', 'operator'), [sess('t4', 'idle')], new Set())).toBeNull()
  })
})

describe('staleSummary — one line in place of reports too old to announce one by one', () => {
  it('lists every id grouped by lane, oldest first, and names the tool that reads them', () => {
    const line = staleSummary([
      report({ id: 1792, roleId: 'design' }),
      report({ id: 1788, roleId: 'review' }),
      report({ id: 1789, roleId: 'design' }),
    ])
    expect(line).toBe('[Operator] 3 reports older than 12 h were not announced while you were busy or away: '
      + 'review #1788; design #1789 #1792 — read each with mcp__operator__read_report(<id>)')
    expect(line).not.toContain('\n')
  })

  it('reads in the singular for one report, and falls back to the terminal when the lane has no role', () => {
    expect(staleSummary([report({ id: 7, roleId: null, terminalId: 't4' })]))
      .toBe('[Operator] 1 report older than 12 h was not announced while you were busy or away: t4 #7 — read each with mcp__operator__read_report(<id>)')
  })

  it('caps the ids it lists and counts the rest, so a long backlog stays one short line', () => {
    const many = Array.from({ length: STALE_SUMMARY_MAX_IDS + 13 }, (_, i) => report({ id: i + 1, roleId: 'code' }))
    const line = staleSummary(many)
    expect(line).toContain(`${STALE_SUMMARY_MAX_IDS + 13} reports`)
    expect(line).toContain(`#${STALE_SUMMARY_MAX_IDS} and 13 more`)
    expect(line).not.toContain(`#${STALE_SUMMARY_MAX_IDS + 1} `)
  })
})

describe('announceUnconfirmed: a line the transcript never shows is written a limited number of times', () => {
  it('leaves the first unconfirmed write for another pass and stops at the limit', () => {
    const counts = new Map<string, number>()
    const writes = Array.from({ length: ANNOUNCE_MAX_UNCONFIRMED }, () => announceUnconfirmed(counts, 't1', '[Operator] report #7'))
    expect(writes.slice(0, -1).every((reached) => reached === false)).toBe(true)
    expect(writes[writes.length - 1]).toBe(true)
    expect(counts.size).toBe(0)
  })

  it('counts each coordinator and each line on its own', () => {
    const counts = new Map<string, number>()
    expect(announceUnconfirmed(counts, 't1', 'line a')).toBe(false)
    expect(announceUnconfirmed(counts, 't2', 'line a')).toBe(false)
    expect(announceUnconfirmed(counts, 't1', 'line b')).toBe(false)
    expect(announceUnconfirmed(counts, 't1', 'line a')).toBe(true)
  })

  it('starts over once the line was confirmed', () => {
    const counts = new Map<string, number>()
    announceUnconfirmed(counts, 't1', 'line a')
    announceConfirmed(counts, 't1', 'line a')
    expect(announceUnconfirmed(counts, 't1', 'line a')).toBe(false)
  })
})

describe('waitingReportsFor: what the announce pass still owes a coordinator', () => {
  const report = (o: Partial<ArtifactReport>): ArtifactReport => ({ id: 1, at: '2026-12-01T15:00:00.000Z', terminalId: 't9', summary: 's', artifacts: '[]', projectId: 'p1', ...o })
  const coordinator = { id: 't1', roleId: 'operator', projectId: 'p1' }

  it('counts undelivered reports for this project addressed to a coordinator or to nobody', () => {
    const waiting = waitingReportsFor(coordinator, [
      report({ id: 1 }),
      report({ id: 2, toRole: 'orchestrator' }),
      report({ id: 3, projectId: null }),
      report({ id: 4, deliveredAt: '2026-12-01T15:00:05.000Z' }),
      report({ id: 5, projectId: 'p2' }),
      report({ id: 6, toRole: 'design' }),
    ])
    expect(waiting.map((r) => r.id)).toEqual([1, 2, 3])
  })

  it('is empty for a lane that is not a coordinator, and for a coordinator with no project', () => {
    expect(waitingReportsFor({ id: 't2', roleId: 'code', projectId: 'p1' }, [report({})])).toEqual([])
    expect(waitingReportsFor({ id: 't1', roleId: 'operator' }, [report({})])).toEqual([])
  })
})

describe('reportsWaitingNote: the line in a coordinator pane while its reports wait', () => {
  const at = '2026-12-01T15:00:00.000Z'
  const later = Date.parse(at) + REPORTS_WAITING_NOTE_AFTER_MS

  it('says how many wait and what for', () => {
    expect(reportsWaitingNote([{ at }], 'phase running', later)).toBe('1 report waits for this turn to end')
    expect(reportsWaitingNote([{ at }, { at }], 'unsent text in the composer', later)).toBe('2 reports wait until you send or clear what you typed')
    expect(reportsWaitingNote([{ at }], 'phase asking', later)).toBe('1 report waits until the question is answered')
  })

  it('says nothing until the oldest report has waited long enough', () => {
    expect(reportsWaitingNote([{ at }], 'phase running', later - 1)).toBeNull()
    expect(reportsWaitingNote([{ at: new Date(later).toISOString() }, { at }], 'phase running', later)).not.toBeNull()
  })

  it('says nothing when no report waits or the pass is serving the lane', () => {
    expect(reportsWaitingNote([], 'phase running', later)).toBeNull()
    expect(reportsWaitingNote([{ at }], null, later)).toBeNull()
    expect(reportsWaitingNote([{ at }], 'in flight', later)).toBeNull()
  })

  // 2026-12-17: seven reports waited 8 h 26 min for the enfant-terrible coordinator. A pass stuck in
  // flight, or one writing every few seconds with nothing delivered, showed nothing in the pane.
  describe('past REPORTS_PENDING_LONG_MS', () => {
    const long = Date.parse(at) + REPORTS_PENDING_LONG_MS + 2 * 60_000
    it('says how long, also while a pass serves the lane', () => {
      expect(reportsWaitingNote([{ at }], null, long)).toBe('1 report has waited 12 min. Operator\u00a0tries again every few seconds while this lane is idle')
      expect(reportsWaitingNote([{ at }, { at }], 'in flight', long)).toBe('2 reports have waited 12 min. Operator\u00a0is still writing an earlier line to this lane')
    })
    it('adds the wait to the reason the lane is skipped', () => {
      expect(reportsWaitingNote([{ at }, { at }], 'phase running', long)).toBe('2 reports wait for this turn to end (12 min)')
      expect(reportsWaitingNote([{ at }], 'dialog open', long)).toBe('1 report waits: dialog open (12 min)')
    })
    it('binds the word after each full stop to the next one', () => {
      for (const skip of [null, 'in flight']) expect(reportsWaitingNote([{ at }], skip, long)).not.toMatch(/\. \S+ /)
    })
  })
})

describe('the announce pass in flight (2026-12-17)', () => {
  it('drops an entry held past ANNOUNCE_IN_FLIGHT_MAX_MS, and only that one', () => {
    const now = 1_000_000
    const inFlight = new Map<string, InFlightEntry>([
      ['t101', { since: now - ANNOUNCE_IN_FLIGHT_MAX_MS, token: 1 }],
      ['t46', { since: now - 10_000, token: 2 }],
    ])
    expect(dropStaleInFlight(inFlight, now)).toEqual([{ id: 't101', ageMs: ANNOUNCE_IN_FLIGHT_MAX_MS }])
    expect([...inFlight.keys()]).toEqual(['t46'])
  })

  it('a Map of entries holds a coordinator the way the old set did', () => {
    const sessions = [{ terminalId: 't0', status: 'active' as const, phase: 'waiting' as const }]
    const inFlight = new Map<string, InFlightEntry>([['t0', { since: 0, token: 1 }]])
    expect(announceSkip({ id: 't0', roleId: 'operator' }, sessions, inFlight)).toBe('in flight')
    expect(coordinatorsToAnnounce([{ id: 't0', roleId: 'operator' }], sessions, inFlight)).toEqual([])
  })

  it('logs a held coordinator when it first blocks, then every ANNOUNCE_IN_FLIGHT_LOG_MS', () => {
    expect(inFlightLogDue(undefined, 5)).toBe(true)
    expect(inFlightLogDue(0, ANNOUNCE_IN_FLIGHT_LOG_MS - 1)).toBe(false)
    expect(inFlightLogDue(0, ANNOUNCE_IN_FLIGHT_LOG_MS)).toBe(true)
  })

  it('a line still being written by a dropped pass is not written again by the next one', () => {
    const claims = new Map<string, Set<string>>()
    expect(claimLine(claims, 't101', 'line #4194')).toBe(true)
    // The first pass's entry is dropped; the next pass reaches the same report.
    expect(claimLine(claims, 't101', 'line #4194')).toBe(false)
    expect(claimLine(claims, 't101', 'line #4195')).toBe(true)
    expect(claimLine(claims, 't46', 'line #4194')).toBe(true)
    // The first pass marks the report and lets go; only then can the line be claimed again.
    releaseLine(claims, 't101', 'line #4194')
    expect(claimLine(claims, 't101', 'line #4194')).toBe(true)
    releaseLine(claims, 't101', 'line #4194')
    releaseLine(claims, 't101', 'line #4195')
    expect(claims.has('t101')).toBe(false)
  })

  it('ageText', () => {
    expect(ageText(4_400)).toBe('4s')
    expect(ageText(12 * 60_000)).toBe('12m')
    expect(ageText(3 * 60_000 + 5_000)).toBe('3m05s')
  })
})

describe('reportsPendingLog: reports waiting REPORTS_PENDING_LONG_MS', () => {
  const at = '2026-12-17T06:15:00.000Z'
  const t0 = Date.parse(at)
  const waiting = [{ id: 4196, at: '2026-12-17T06:20:00.000Z' }, { id: 4195, at }]

  it('says nothing before REPORTS_PENDING_LONG_MS', () => {
    expect(reportsPendingLog(waiting, 'phase running', t0 + REPORTS_PENDING_LONG_MS - 1)).toBeNull()
  })

  it('names the oldest report, the wait and the reason', () => {
    const r = reportsPendingLog(waiting, 'phase running', t0 + REPORTS_PENDING_LONG_MS)
    expect(r?.line).toBe('reports pending=2 oldest=#4195 waited=10m reason=phase running')
  })

  it('with nothing skipping the lane, the reason is the pass\'s last outcome', () => {
    const r = reportsPendingLog(waiting, null, t0 + REPORTS_PENDING_LONG_MS, 'stale=0 pending=1 outcome=announced=none stopped=#4195 unconfirmed, left undelivered')
    expect(r?.line).toMatch(/reason=served, last stale=0 pending=1 outcome=announced=none stopped=#4195 unconfirmed/)
  })

  it('keeps the same key as the wait grows, and changes it with the reason or the oldest report', () => {
    const a = reportsPendingLog(waiting, 'phase running', t0 + REPORTS_PENDING_LONG_MS)!
    expect(reportsPendingLog(waiting, 'phase running', t0 + 3 * REPORTS_PENDING_LONG_MS)!.key).toBe(a.key)
    expect(reportsPendingLog(waiting, 'in flight', t0 + REPORTS_PENDING_LONG_MS)!.key).not.toBe(a.key)
    expect(reportsPendingLog(waiting.slice(0, 1), 'phase running', t0 + 3 * REPORTS_PENDING_LONG_MS)!.key).not.toBe(a.key)
  })
})
