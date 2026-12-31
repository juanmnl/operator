import { describe, it, expect } from 'vitest'
import type { DispatchRecord, OwedSubmission, ProjectTask, SkippedDirective } from '../../shared/types'
import { canDismissDispatch, chipForOutcome, needsHuman, waitingCounts, flipHeld, settleUnreturnedHeld, splitOwed, wakeOrEnded, skippedDirectiveRecord, findDispatch, replyRecorded, withOutcome, skipLogged, logRecord, logDispatched, wasTypedAs, withWholeText, HELD_LOST_NOTE, type ChipTone } from './dispatch-outcome'
import { busRecord } from './comms'

// Ported from `project-channel.test.ts`, which was deleted whole with the channel. The claim at
// the time — "every describe tests a function that no longer exists" — was wrong about this one
// block: `chipForOutcome` moved to `lib/dispatch-outcome.ts` and survived, and its tests did not
// go with it. That matters more now than it did then, because this module is the single outcome
// vocabulary for the single surface where a `hop-limit` or a `pair-brake` is ever visible.

describe('chipForOutcome — derived, never invented', () => {
  it('maps each outcome to exactly one chip', () => {
    expect(chipForOutcome('sent')).toEqual({ label: 'delivered', tone: 'accent' })
    expect(chipForOutcome('launched')).toEqual({ label: 'delivered', tone: 'accent' })
    expect(chipForOutcome('rejected')).toEqual({ label: 'declined', tone: 'muted' })
    expect(chipForOutcome('unassigned')).toEqual({ label: 'no matching lane', tone: 'muted' })
  })

  it('names each agent↔agent brake, rather than saying only "not delivered"', () => {
    // These are the outcomes the dispatch log is now the ONLY surface for: a `replyId` record is
    // chat about work rather than work, so the board excludes every one of them by rule.
    expect(chipForOutcome('hop-limit')).toEqual({ label: 'held · chain limit reached', tone: 'warn' })
    expect(chipForOutcome('pair-brake')).toEqual({ label: 'held · pair sending too fast', tone: 'warn' })
    expect(chipForOutcome('paused')).toEqual({ label: 'held · agent↔agent paused', tone: 'warn' })
    expect(chipForOutcome('undelivered')).toEqual({ label: 'sent · never started', tone: 'warn' })
  })

  it('does NOT tell the human a dropped message is queued behind something', () => {
    // The label was `queued · behind current task`, which nothing does: the only writer is the
    // reply path when the target lane isn't running, where nothing was sent and nothing retries.
    // REPLY_PROTOCOL tells the agent the message is dropped — the two contradicted each other
    // about the same event.
    const chip = chipForOutcome('queued')
    expect(chip.label).not.toMatch(/behind current task/)
    expect(chip.label).toMatch(/not delivered/)
    expect(chip.tone).toBe('warn') // with the others that never arrived, not with `declined`
  })

  it('says which outcome is the one a human can resolve, and says it once', () => {
    // The original asserted an `actionable` flag on the chip. That flag is gone: nothing read it
    // (its reader died with the channel) and both surfaces key on `outcome === 'pending-approval'`
    // directly, which is correct — whether a row gets an Approve button is the approval gate's
    // business, not the ink's. What survives is the invariant that matters: exactly one outcome
    // reads as waiting on the human, and it names the human.
    expect(chipForOutcome('pending-approval').label).toMatch(/needs your approval/)
    const every: DispatchRecord['outcome'][] = [
      'sent', 'launched', 'queued', 'rejected', 'unassigned', 'hop-limit', 'pair-brake', 'paused', 'undelivered',
    ]
    for (const o of every) expect(chipForOutcome(o).label, o).not.toMatch(/your approval/)
  })

  it('lets a human clear every outcome the board can strand — including `undelivered`', () => {
    // The bug this covers: `undelivered` was missing from the guard, so the one outcome that is
    // already terminal and already known not to retry was the one nobody could clear. Seven of
    // them piled up in Waiting over three days and had to be edited out of projects.json by hand.
    expect(canDismissDispatch('undelivered')).toBe(true)
    expect(canDismissDispatch('pending-approval')).toBe(true)
    expect(canDismissDispatch('unassigned')).toBe(true)
  })

  it('refuses to re-close what is already closed or already delivered', () => {
    // Dismissing is terminal, so it must be a no-op on a record that has arrived (rewriting a
    // delivered dispatch to `declined` would be a lie about what happened) or one already
    // declined. The `replyId` brakes never reach a board card at all.
    for (const o of ['sent', 'launched', 'rejected', 'queued', 'hop-limit', 'pair-brake', 'paused'] as const) {
      expect(canDismissDispatch(o), o).toBe(false)
    }
  })

  it('shows an unknown future outcome verbatim rather than mislabelling it', () => {
    expect(chipForOutcome('something-new' as DispatchRecord['outcome']))
      .toEqual({ label: 'something-new', tone: 'muted' })
  })

  it('never returns an empty label, and only ever a tone the renderer handles', () => {
    // `CommsLog` renders one branch per tone. A tone outside this set renders as muted, which
    // is how `queued` spent a release drawn identically to `declined`.
    const TONES: ChipTone[] = ['accent', 'warn', 'muted', 'progress']
    const every: DispatchRecord['outcome'][] = [
      'sent', 'launched', 'queued', 'pending-approval', 'rejected', 'unassigned',
      'hop-limit', 'pair-brake', 'paused', 'undelivered', 'resent',
    ]
    for (const o of every) {
      const chip = chipForOutcome(o)
      expect(chip.label.length, o).toBeGreaterThan(0)
      expect(TONES, o).toContain(chip.tone)
      // …and nothing prints its own enum name, which is what the log did for four of these
      // before the vocabulary was shared.
      expect(chip.label, o).not.toBe(o)
    }
  })
})

// Review #6540 G4.
describe('logDispatched — a failed bus send whose task is dispatched again', () => {
  const task = (id: string, text: string) => ({ id, text, status: 'running', createdAt: '' }) as ProjectTask
  const TASKS = [task('a', 'Fix it\nthe header'), task('b', 'Fix it\nthe header'), task('c', 'Fix it\nthe footer')]
  const rec = (id: string, over: Partial<DispatchRecord> = {}): DispatchRecord =>
    ({ id, at: '', fromRoleId: 'operator', toRoleId: 'code', task: 'Fix it', taskId: id, outcome: 'sent', overBus: true, ...over })
  const failed = (over: Partial<DispatchRecord> = {}) => rec('a', { outcome: 'undelivered', ...over })
  const after = (first: DispatchRecord, next: DispatchRecord, tasks = TASKS) => logDispatched([first], next, tasks).map((d) => d.outcome)

  it('stops waiting for the person, by whichever way the new one goes', () => {
    expect(after(failed(), rec('b'))).toEqual(['resent', 'sent'])
    expect(waitingCounts(logDispatched([failed()], rec('b'), TASKS)).total).toBe(0)
    expect(after(failed(), rec('b', { overBus: undefined, task: 'Fix it\nthe header', outcome: 'launched' }))).toEqual(['resent', 'launched'])
    expect(after(failed(), rec('b', { overBus: undefined, task: 'Fix it\nthe header', outcome: 'pending-approval' }))).toEqual(['resent', 'pending-approval'])
  })

  it('keeps waiting when the new one is other work, from or to another lane, or was stopped', () => {
    expect(after(failed(), rec('c'))[0]).toBe('undelivered') // the same first line
    expect(after(failed(), rec('b', { toRoleId: 'design' }))[0]).toBe('undelivered')
    expect(after(failed(), rec('b', { fromRoleId: 'research' }))[0]).toBe('undelivered')
    expect(after(failed(), rec('b', { overBus: undefined, task: 'Fix it\nthe header', outcome: 'hop-limit' }))[0]).toBe('undelivered')
    expect(after(failed(), rec('b'), TASKS.slice(1))[0]).toBe('undelivered') // its task was removed
  })

  it('leaves a typed one, which may still be in the composer', () => {
    expect(after(failed({ overBus: undefined, task: 'Fix it\nthe header' }), rec('b'))[0]).toBe('undelivered')
  })
})

// R3-6: the retire's fallbacks leave the task queued while the lane WAS running, so they must not
// borrow `queued`'s "lane wasn't running".
describe('chipForOutcome — the retire outcomes', () => {
  it('each says the task is queued and why, never that the lane was not running', () => {
    expect(chipForOutcome('finishing')).toEqual({ label: 'not delivered · lane finishing', tone: 'warn' })
    expect(chipForOutcome('retiring')).toEqual({ label: 'queued · ending the released lane first', tone: 'warn' })
    expect(chipForOutcome('not-retired')).toEqual({ label: 'queued · lane could not be ended', tone: 'warn' })
    for (const o of ['retiring', 'not-retired'] as const) expect(chipForOutcome(o).label).not.toMatch(/wasn.t running/)
  })
})

describe('held on a draft, on the record (review F1/F5, 2026-10-24)', () => {
  const rec = (id: string, task: string, outcome: DispatchRecord['outcome'] = 'sent', toRoleId = 'code'): DispatchRecord =>
    ({ id, at: '2026-10-24T10:00:00Z', fromRoleId: 'operator', toRoleId, task, outcome })

  it('reads as held, not delivered', () => {
    expect(chipForOutcome('held')).toEqual({ label: 'held · not typed into the lane yet', tone: 'warn' })
  })

  it('flips the newest matching record to the lane, and back once written', () => {
    const list = [rec('a', 'check it'), rec('b', 'check it'), rec('c', 'check it', 'sent', 'design')]
    const held = flipHeld(list, '[from Operator] check it', 'code', true)!
    expect(held.map((d) => d.outcome)).toEqual(['sent', 'held', 'sent'])
    expect(flipHeld(held, 'check it', 'code', false)!.map((d) => d.outcome)).toEqual(['sent', 'sent', 'sent'])
  })

  it('changes nothing for a message no record carries', () => {
    expect(flipHeld([rec('a', 'check it')], '[Operator] Lanes running now: Code.', 'code', true)).toBeUndefined()
  })

  it('after a reload, a held record no message came back for reads undelivered', () => {
    const list = [rec('a', 'came back', 'held'), rec('b', 'lost', 'held'), rec('c', 'lost', 'sent')]
    const out = settleUnreturnedHeld(list, ['[from Operator] came back'])!
    expect(out.map((d) => d.outcome)).toEqual(['held', 'undelivered', 'sent'])
    expect(out[1].note).toBe(HELD_LOST_NOTE)
    expect(settleUnreturnedHeld([rec('a', 'came back', 'held')], ['came back'])).toBeUndefined()
  })
})

describe('what the old renderer owed, after a reload (review S3/S6, 2026-10-25)', () => {
  const owed = (key: string, terminalId: string, extra: Partial<OwedSubmission> = {}): OwedSubmission =>
    ({ key, terminalId, text: `msg ${key}`, at: 0, ...extra })

  it('re-submits to a running terminal, waits to see if a gone one was suspended, and drops a gone announcement', () => {
    const out = splitOwed([
      owed('a', 't1'),
      owed('b', 't1', { reports: [7] }),
      owed('c', 't2', { laneKey: 'lane-2' }),
      owed('d', 't2', { laneKey: 'lane-2', reports: [8] }),
      owed('e', 't3'),
    ], new Set(['t1']))
    expect(out.resubmit.map((o) => o.key)).toEqual(['a', 'b'])
    expect(out.toWake.map((o) => o.key)).toEqual(['c'])
    expect(out.ended.map((o) => o.key)).toEqual(['e'])
  })

  it('wakes a lane suspended across the reload, by its key, and reports the rest ended', () => {
    const tabs = [{ key: 'lane-2', id: 'suspended:lane-2', idleSuspendedAt: '2026-10-25T08:00:00Z' }, { key: 'lane-3', id: 't9' }]
    const out = wakeOrEnded([owed('c', 't2', { laneKey: 'lane-2' }), owed('f', 't4', { laneKey: 'lane-3' }), owed('g', 't5', { laneKey: 'lane-4' })], tabs)
    expect(out.map((x) => x.tab?.id)).toEqual(['suspended:lane-2', undefined, undefined])
  })
})

// THE RECORDS THAT WAIT ON A HUMAN (scale-back batch 2, 2026-12-07). One predicate for the Comms
// log's actions and header and for the rail's mark, so the two cannot disagree about whether a
// project has something waiting.
describe('needsHuman / waitingCounts', () => {
  const rec = (outcome: DispatchRecord['outcome'], over: Partial<DispatchRecord> = {}): DispatchRecord =>
    ({ id: `d-${outcome}`, at: '2026-12-07T10:00:00Z', task: 't', outcome, ...over }) as DispatchRecord

  it('is true for held, undelivered and unassigned dispatches only', () => {
    expect(needsHuman(rec('pending-approval'))).toBe(true)
    expect(needsHuman(rec('undelivered'))).toBe(true)
    expect(needsHuman(rec('unassigned'))).toBe(true)
    for (const o of ['sent', 'launched', 'queued', 'rejected', 'hop-limit', 'pair-brake', 'paused', 'finishing', 'held'] as const) {
      expect(needsHuman(rec(o))).toBe(false)
    }
  })

  it('never counts an agent-to-agent reply delivery, whatever its outcome', () => {
    expect(needsHuman(rec('undelivered', { replyId: 'r1' }))).toBe(false)
    expect(needsHuman(rec('pending-approval', { replyId: 'r1' }))).toBe(false)
  })

  it('counts per outcome and in total', () => {
    expect(waitingCounts(undefined)).toEqual({ held: 0, undelivered: 0, unassigned: 0, total: 0 })
    expect(waitingCounts([
      rec('pending-approval'), rec('pending-approval', { id: 'd2' }),
      rec('undelivered'), rec('undelivered', { id: 'r', replyId: 'x' }),
      rec('unassigned'), rec('sent'), rec('rejected'),
    ])).toEqual({ held: 2, undelivered: 1, unassigned: 1, total: 4 })
  })
})

describe('a directive found unsent at a resume and too old to send (review #4215 M1)', () => {
  const k = (o: Partial<SkippedDirective>): SkippedDirective => ({
    id: 'abc', kind: 'dispatch', sessionId: 's', terminalId: 't1', projectId: 'p1', to: 'code', text: 'fix it',
    writtenAt: '2026-12-12T10:00:00.000Z', ageMs: 5 * 86_400_000, limitMs: 30 * 60_000, ...o,
  })

  it('is a terminal record that names its age, sender and target, and offers nothing that would send it', () => {
    const r = skippedDirectiveRecord(k({}), 'operator', '2026-12-17T10:00:00.000Z')
    expect(r).toMatchObject({ id: 'stale:abc', skippedId: 'abc', outcome: 'stale', fromRoleId: 'operator', toRoleId: 'code', task: 'fix it' })
    expect(r.note).toContain('5 days before the resume')
    expect(r.note).toContain('from operator to code')
    expect(r.note).toContain('older than 30 min')
    expect(needsHuman(r)).toBe(false)
    expect(canDismissDispatch(r.outcome)).toBe(false)
    expect(chipForOutcome('stale')).toEqual({ label: 'not sent · too old when found', tone: 'warn' })
  })

  it('a reply carries no `replyId`, and an unknown age says so', () => {
    const r = skippedDirectiveRecord(k({ kind: 'reply', to: 'operator', ageMs: undefined }), undefined, '2026-12-17T10:00:00.000Z')
    expect(r.replyId).toBeUndefined()
    expect(r.toRoleId).toBeUndefined()
    expect(r.note).toContain('at an unknown time')
    expect(r.note).toContain('from a lane to operator')
  })
})

// REVIEW #4218 R1: the stale record carried the directive's own id (and a reply's as `replyId`), so the
// same directive sent live later, as its note asks, collided with it.
describe('a stale record and the same directive sent again live', () => {
  const now = '2026-12-17T10:00:00.000Z'
  const skip = (kind: 'dispatch' | 'reply'): SkippedDirective => ({
    id: 'dir1', kind, sessionId: 's', terminalId: 't1', projectId: 'p1', to: kind === 'reply' ? 'operator' : 'code',
    text: 'fix it', ageMs: 5 * 86_400_000, limitMs: 30 * 60_000,
  })

  it('a re-sent reply is not taken as already delivered', () => {
    const records = [skippedDirectiveRecord(skip('reply'), 'qa', now)]
    expect(replyRecorded(records, 'dir1')).toBe(false)
    // Once it is delivered, its own record is the guard.
    const delivered: DispatchRecord = { id: 'r-1', at: now, fromRoleId: 'qa', toRoleId: 'operator', task: 'fix it', replyId: 'dir1', outcome: 'sent' }
    expect(replyRecorded([...records, delivered], 'dir1')).toBe(true)
  })

  it('a re-sent coordinator dispatch changes its own row, never the stale one', () => {
    const stale = skippedDirectiveRecord(skip('dispatch'), 'operator', now)
    const live: DispatchRecord = { id: 'dir1', at: now, fromRoleId: 'operator', toRoleId: 'code', task: 'fix it', outcome: 'sent' }
    const after = withOutcome([stale, live], 'dir1', 'undelivered')
    expect(after.map((d) => d.outcome)).toEqual(['stale', 'undelivered'])
    expect(new Set(after.map((d) => d.id)).size).toBe(2)
    expect(findDispatch(after, 'dir1')?.outcome).toBe('undelivered')
  })

  it('a held dispatch is the one approve and dismiss find', () => {
    const stale = skippedDirectiveRecord(skip('dispatch'), 'qa', now)
    const held: DispatchRecord = { id: 'dir1', at: now, fromRoleId: 'qa', toRoleId: 'code', task: 'fix it', outcome: 'pending-approval' }
    expect(findDispatch([stale, held], 'dir1')).toBe(held)
    expect(findDispatch([stale], 'dir1')).toBeUndefined()
    expect(findDispatch([stale], stale.id)).toBeUndefined()
  })

  it('the same skip is logged once, by the directive id it would have carried', () => {
    const records = [skippedDirectiveRecord(skip('dispatch'), 'qa', now)]
    expect(skipLogged(records, 'dir1')).toBe(true)
    expect(skipLogged([{ id: 'dir1', at: now, task: 'fix it', outcome: 'sent' }], 'dir1')).toBe(false)
  })
})

describe('a dispatch its sender carried over the bus', () => {
  const at = '2026-12-31T10:00:00.000Z'
  const bus = (n: number, task = 'Fix it\n\nwith all the detail'): DispatchRecord => busRecord({ id: `bus-${n}`, at, fromRoleId: 'operator', toRoleId: 'code', task, taskId: `t${n}` })
  const typed = (n: number): DispatchRecord => ({ id: `d${n}`, at, toRoleId: 'code', task: 'Fix it', replyId: `d${n}`, outcome: 'sent' })

  it('is logged by its first line, and a long line is cut', () => {
    expect(bus(1)).toEqual({ id: 'bus-1', at, fromRoleId: 'operator', toRoleId: 'code', task: 'Fix it', taskId: 't1', outcome: 'sent', overBus: true })
    expect(bus(1, 'x'.repeat(900)).task).toHaveLength(200)
  })

  it('is never taken for a message Operator typed', () => {
    expect(wasTypedAs(bus(1, 'Fix it'), 'Please: Fix it')).toBe(false)
    expect(wasTypedAs(typed(1), 'Please: Fix it')).toBe(true)
    // The older, typed one is held, not the newer one with the same text.
    expect(flipHeld([typed(1), bus(2, 'Fix it')], 'Fix it', 'code', true)!.map((d) => d.outcome)).toEqual(['held', 'sent'])
  })

  it('does not push the records Operator delivers out of the log, nor they it', () => {
    let log: DispatchRecord[] = [typed(0), bus(0)]
    for (let n = 1; n <= 250; n++) log = logRecord(log, bus(n))
    expect(replyRecorded(log, 'd0')).toBe(true)
    expect(log.filter((d) => d.overBus).map((d) => d.id)).toEqual(Array.from({ length: 100 }, (_, i) => `bus-${i + 151}`))
    for (let n = 1; n <= 100; n++) log = logRecord(log, typed(n))
    expect(log).toHaveLength(200)
    expect(replyRecorded(log, 'd0')).toBe(false)
    expect(replyRecorded(log, 'd1')).toBe(true)
    expect(logRecord(undefined, typed(1))).toEqual([typed(1)])
  })

  it('is delivered again with the whole text of its task, and not at all once that is gone', () => {
    const task = { id: 't1', text: 'Fix it\n\nwith all the detail', status: 'abandoned' as const, createdAt: at }
    expect(withWholeText(bus(1), [task])).toEqual({ id: 'bus-1', at, fromRoleId: 'operator', toRoleId: 'code', task: task.text, taskId: 't1', outcome: 'sent' })
    expect(withWholeText(bus(1), [])).toBeUndefined()
    expect(withWholeText(typed(1), undefined)).toEqual(typed(1))
  })
})
