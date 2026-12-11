// The `approval` phase on every surface that shows a lane or signals the user: the rail mark and
// word, the guards, the needs-you notification and jump, and the coordinator's stall line. The
// rule throughout: shown and signalled like `asking`, a lane blocked on the user.
import { describe, it, expect } from 'vitest'
import { sessionWaveStatus } from './session-status'
import { chatSignal } from './chat-signal'
import { quitGuardRows, quitGuardCopy, phaseRank } from './quit-guard'
import { closeGuardRows } from './project-close-guard'
import { projectActivity } from './project-status'
import { isMidTurn, closePlan } from './project-shelf'
import { closeKeyAction } from './close-key'
import {
  needsYouKind, needsYouQueue, notifyStep, noticeFor, emptyNotifyBook, dueAt, NEEDS_YOU_ORDER, type NeedsYouLane,
} from './needs-you'
import {
  stallKindOf, alertLine, askingDue, alertStillTrue, ASKING_ALERT_AFTER_MS, type AlertLane, type AskingBook,
} from './lane-alerts'

describe('the rail mark and word', () => {
  it('draws the beacon, as for a question', () => {
    expect(sessionWaveStatus({ status: 'active', phase: 'approval' })).toBe('approval')
    expect(sessionWaveStatus({ status: 'ended', phase: 'approval' })).toBe('ended')
  })

  it('says "Waiting for approval", and offers no stop: its Esc would answer the prompt', () => {
    const s = chatSignal({ status: 'active', phase: 'approval', lastToolName: 'Bash', activeSubagents: 0 })
    expect(s).toEqual({ kind: 'approval', label: 'Waiting for approval', animate: true, interruptible: false })
  })
})

describe('quit guard', () => {
  const ql = (terminalId: string, phase: string) => ({ terminalId, project: 'thing', projectId: 'p1', phase, lastActivityAt: '' })

  it('sorts approval right after asking, ahead of working lanes', () => {
    expect(phaseRank('asking')).toBeLessThan(phaseRank('approval'))
    expect(phaseRank('approval')).toBeLessThan(phaseRank('running'))
    const { rows } = quitGuardRows({ lanes: [ql('a', 'running'), ql('b', 'approval')], idle: 0 })
    expect(rows.map((r) => r.terminalId)).toEqual(['b', 'a'])
    expect(rows[0]).toMatchObject({ state: 'Waiting for approval', phase: 'approval' })
  })

  it('a lane at a prompt is waiting on the person', () => {
    expect(quitGuardCopy({ lanes: [ql('a', 'approval')], idle: 0 }).title).toBe('1 agent is waiting on you')
  })
})

describe('project close and ⌘W', () => {
  it('the close dialog names it', () => {
    const { rows } = closeGuardRows([{ terminalId: 'a', name: 'Code', phase: 'approval', suspended: false, lastActivityAt: '' }])
    expect(rows[0]).toMatchObject({ state: 'waiting for approval', wave: 'approval' })
  })

  it('counts as mid-turn: the close counts it, ⌘W arms first', () => {
    expect(isMidTurn('approval')).toBe(true)
    expect(closePlan('p1', [{ id: 's', projectId: 'p1', status: 'active', phase: 'approval', terminalId: 'a' }]).running).toBe(1)
    expect(closeKeyAction({ terminalId: 'a', status: 'active', phase: 'approval' }, null, 0)).toBe('arm')
  })

  it('the project orb and its "needs you" count include it', () => {
    const a = projectActivity([{ status: 'active', phase: 'running' }, { status: 'active', phase: 'approval' }])
    expect(a.status).toBe('approval')
    expect(a.waiting).toBe(1)
  })
})

describe('needs you — notification and ⌘J', () => {
  const lane = (terminalId: string, phase: string, extra: Partial<NeedsYouLane> = {}): NeedsYouLane => ({
    terminalId, laneKey: `k-${terminalId}`, projectId: 'p1', projectName: 'thing', laneName: terminalId, roleId: 'code', status: 'active', phase, ...extra,
  })

  it('is its own kind, between asking and waiting coordinators', () => {
    expect(needsYouKind(lane('a', 'approval'))).toBe('approval')
    expect(needsYouKind(lane('a', 'approval', { status: 'ended' }))).toBeNull()
    expect(NEEDS_YOU_ORDER).toEqual(['asking', 'approval', 'startup', 'stranded', 'decision', 'coordinator'])
    const q = needsYouQueue([lane('c', 'waiting', { roleId: 'operator' }), lane('b', 'approval'), lane('a', 'asking')])
    expect(q.map((l) => l.terminalId)).toEqual(['a', 'b', 'c'])
  })

  it('notifies at once, like a question', () => {
    expect(dueAt({ kind: 'approval', since: 500 })).toBe(500)
    const book = notifyStep(emptyNotifyBook(), [lane('a', 'running')], 0, false, true).book
    const r = notifyStep(book, [lane('a', 'approval', { approvalTool: 'Bash' })], 1, false, true)
    expect(r.notices).toHaveLength(1)
    expect(r.notices[0].body).toBe('Waiting for you to approve Bash')
  })

  it('names an ExitPlanMode prompt as the lane\'s plan', () => {
    const book = notifyStep(emptyNotifyBook(), [lane('a', 'running')], 0, false, true).book
    const r = notifyStep(book, [lane('a', 'approval', { approvalTool: 'ExitPlanMode' })], 1, false, true)
    expect(r.notices[0].body).toBe('Waiting for you to approve its plan')
  })

  it('a lane already at a prompt when first seen is not news', () => {
    expect(notifyStep(emptyNotifyBook(), [lane('a', 'approval')], 0, false, true).notices).toEqual([])
  })

  it('a question followed by a prompt is a second stall, notified again', () => {
    let book = notifyStep(emptyNotifyBook(), [lane('a', 'running')], 0, false, true).book
    const asked = notifyStep(book, [lane('a', 'asking')], 1, false, true)
    book = asked.book
    const prompted = notifyStep(book, [lane('a', 'approval')], 2, false, true)
    expect(asked.notices).toHaveLength(1)
    expect(prompted.notices).toHaveLength(1)
  })

  it('says only the tool name, or a generic line when it is unknown', () => {
    expect(noticeFor(lane('a', 'approval'), 'approval').body).toBe('Waiting for your approval')
  })
})

describe('coordinator stall line', () => {
  const al = (phase: string, extra: Partial<AlertLane> = {}): AlertLane => ({ terminalId: 't3', laneName: 'Code', phase, status: 'active', ...extra })

  it('approval is a stall kind', () => {
    expect(stallKindOf(al('approval'))).toBe('approval')
    expect(stallKindOf(al('approval', { status: 'ended' }))).toBeNull()
  })

  it('names the tool when known', () => {
    expect(alertLine('approval', al('approval', { approvalTool: 'Bash' }))).toBe('[Operator] Code is waiting for the user to approve Bash.')
    expect(alertLine('approval', al('approval'))).toBe('[Operator] Code is waiting for the user to approve a permission request.')
    // ExitPlanMode's prompt is the lane's plan (2026-12-07 probes, section 4).
    expect(alertLine('approval', al('approval', { approvalTool: 'ExitPlanMode' }))).toBe('[Operator] Code is waiting for the user to approve its plan.')
  })

  it('is due after two minutes, once', () => {
    const book: AskingBook = new Map()
    expect(askingDue(book, [al('approval')], 0)).toEqual([])
    expect(askingDue(book, [al('approval')], ASKING_ALERT_AFTER_MS - 1)).toEqual([])
    expect(askingDue(book, [al('approval')], ASKING_ALERT_AFTER_MS)).toHaveLength(1)
    expect(askingDue(book, [al('approval')], ASKING_ALERT_AFTER_MS * 3)).toEqual([])
  })

  it('a question that turns into a prompt starts a new clock', () => {
    const book: AskingBook = new Map()
    askingDue(book, [al('asking')], 0)
    expect(askingDue(book, [al('approval')], ASKING_ALERT_AFTER_MS)).toEqual([])
    expect(askingDue(book, [al('approval')], ASKING_ALERT_AFTER_MS * 2)).toHaveLength(1)
  })

  it('a queued line is dropped once the prompt is decided, and is not kept by a question that follows', () => {
    const alert = { kind: 'approval' as const, laneTerminalId: 't3', line: 'x' }
    expect(alertStillTrue(alert, [al('approval')])).toBe(true)
    expect(alertStillTrue(alert, [al('running')])).toBe(false)
    expect(alertStillTrue(alert, [al('asking')])).toBe(false)
  })
})
