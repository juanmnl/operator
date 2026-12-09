// REVIEW F1 (2026-12-08): a hold only main's gate has. The session shows nothing that takes the keys,
// so the pane used to say "this lane has just closed a prompt" and offered no Restart; the only way
// out was Close. Main now says why it held, and the queue keeps that with when the refusals began.
import { describe, it, expect } from 'vitest'
import { createSubmitQueue } from './submit-queue'
import { heldNotice, heldRestartOffered, holdsTyping, heldWhy, canAnnounceTo, MAIN_HOLD_RESTART_MS, NOT_STARTED_RESTART_MS } from './comms'
import type { GateRefusal, SubmitWriteResult } from '../../shared/types'

function clock() {
  let t = 1_000
  return {
    now: () => t,
    sleep: (ms: number) => new Promise<void>((r) => setTimeout(() => { t += ms; r() }, 0)),
  }
}
const turns = (n = 20) => new Promise<void>(async (r) => { for (let i = 0; i < n; i++) await new Promise((x) => setTimeout(x, 0)); r() })

describe('the queue keeps main\'s reason and when it began', () => {
  it('records the first refusal\'s time, follows the reason, and clears at the next write', async () => {
    const c = clock()
    let answer: SubmitWriteResult = { held: 'no-descriptor' }
    const writes: string[] = []
    const q = createSubmitQueue({ write: (_id, d) => { if (answer !== 'written') return answer; writes.push(d); return 'written' }, ...c })
    let changes = 0
    q.onHoldChange(() => { changes++ })
    void q.submit('t1', 'hello')
    await turns()
    const first = q.mainHold('t1')
    expect(first?.reason).toBe('no-descriptor')
    expect(first?.since).toBe(1_000)
    const before = changes
    answer = { held: 'read-failed' }
    await turns(40)
    expect(q.mainHold('t1')).toEqual({ since: 1_000, reason: 'read-failed' })
    expect(changes).toBeGreaterThan(before)
    answer = 'written'
    await turns(40)
    expect(q.mainHold('t1')).toBeUndefined()
    expect(writes.some((w) => w.includes('hello'))).toBe(true)
  })

  it('a bare `held` (no reason) still holds', async () => {
    const q = createSubmitQueue({ write: () => 'held' as const, ...clock() })
    void q.submit('t1', 'x')
    await turns()
    expect(q.mainHold('t1')).toEqual({ since: 1_000, reason: undefined })
    expect(q.heldForDialog('t1')).toBe(1)
  })
})

const idle = { status: 'active' as const, phase: 'waiting' as const }
const hold = (reason: GateRefusal, since = 0) => ({ since, reason })

describe('the pane\'s line is worded from main\'s reason', () => {
  it('a lane whose state cannot be read is not "closing a prompt"', () => {
    for (const r of ['no-descriptor', 'read-failed'] as const) {
      const line = heldNotice('1 message waits', idle, hold(r), 1_000)
      expect(line).toBe('1 message waits: Operator can’t read this lane’s state. They are typed in once it can.')
      expect(line).not.toMatch(/closed a prompt/)
    }
    expect(heldNotice('2 messages wait', idle, hold('not-started'), 0)).toMatch(/has not reported its state yet/)
    expect(heldNotice('2 messages wait', idle, hold('unknown-status'), 0)).toMatch(/a state Operator does not know/)
    expect(heldNotice('2 messages wait', idle, hold('waiting'), 0)).toMatch(/this lane shows a prompt/)
    expect(heldNotice('2 messages wait', idle, hold('settling'), 0)).toMatch(/has just closed a prompt/)
  })

  it('names Restart once main alone has held the lane 10 s', () => {
    expect(heldNotice('1 message waits', idle, hold('no-descriptor', 0), MAIN_HOLD_RESTART_MS - 1)).not.toMatch(/restart/)
    expect(heldNotice('1 message waits', idle, hold('no-descriptor', 0), MAIN_HOLD_RESTART_MS)).toMatch(/If it does not clear, restart the lane from its ⋯ menu\.$/)
  })

  it('the session\'s own prompt still words the line, with the Restart as before', () => {
    expect(heldNotice('1 message waits', { status: 'active', phase: 'approval' }, hold('waiting'), 0))
      .toBe('1 message waits: this lane is waiting for the user to approve a permission prompt. They are typed in once it closes. If no prompt shows here, restart the lane from its ⋯ menu.')
  })
})

describe('the held Restart (heldRestartOffered)', () => {
  it('for a session that holds typing, at once', () => {
    expect(heldRestartOffered({ status: 'active', phase: 'asking' }, undefined, 0)).toBe(true)
  })
  it('for a hold main alone has, after 10 s; not before, not without one', () => {
    expect(heldRestartOffered(idle, { since: 0 }, MAIN_HOLD_RESTART_MS - 1)).toBe(false)
    expect(heldRestartOffered(idle, { since: 0 }, MAIN_HOLD_RESTART_MS)).toBe(true)
    expect(heldRestartOffered(idle, undefined, 60_000)).toBe(false)
  })
  it('never at a startup screen, for an ended lane, or with no session', () => {
    expect(heldRestartOffered({ ...idle, startupScreen: true }, { since: 0 }, 60_000)).toBe(false)
    expect(heldRestartOffered({ status: 'ended', phase: 'waiting' }, { since: 0 }, 60_000)).toBe(false)
    expect(heldRestartOffered(undefined, { since: 0 }, 60_000)).toBe(false)
  })
})

// Review D1: the lane's CLI `/resume`d a conversation another live lane follows. Main does not follow
// it there and holds Operator's writes.
describe('a lane in another lane\'s conversation', () => {
  const shared = { status: 'active' as const, phase: 'waiting' as const, sharedConversation: true }

  it('holds typing, takes no announcement, and is named', () => {
    expect(holdsTyping(shared)).toBe(true)
    expect(canAnnounceTo(shared)).toBe(false)
    expect(heldWhy(shared)).toBe('has opened a conversation another lane is using')
    expect(holdsTyping({ ...shared, status: 'ended' })).toBe(false)
  })

  it('offers the held Restart at once: it resumes the lane\'s own conversation', () => {
    expect(heldRestartOffered(shared, undefined, 0)).toBe(true)
  })

  it('the pane\'s line says so, from the session or from main\'s reason', () => {
    expect(heldNotice('1 message waits', shared, undefined, 0))
      .toBe('1 message waits: this lane has opened a conversation another lane is using. They\u00a0are typed in once it leaves it. Restart\u00a0it from its ⋯\u00a0menu to take it back to its own.')
    expect(heldNotice('1 message waits', idle, hold('shared-conversation'), 0)).toMatch(/^1 message waits: this lane has opened a conversation another lane is using\./)
  })

  it('the pane shows it with no message waiting too', () => {
    const notice = (import.meta.glob('../components/terminal/DraftHoldNotice.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../components/terminal/DraftHoldNotice.tsx']
    expect(notice).toMatch(/const shared = !!session\?\.sharedConversation && session\.status !== 'ended'/)
    expect(notice).toMatch(/if \(!held && !onPrompt && !startup && !shared\) return null/)
  })
})

// Review D5: a `not-started` hold reaches 10 s at about the moment main marks the lane `startupScreen`
// (spawn + 10 s, then a tick, then the session's trip to the renderer). Restart waits past that.
describe('a not-started hold offers Restart only after the startup-screen mark could be set', () => {
  const idleLane = { status: 'active' as const, phase: 'waiting' as const }
  it('not at 10 s; at 12 s, if no startup screen was marked by then', () => {
    const since = 1_000
    expect(heldRestartOffered(idleLane, { since, reason: 'not-started' }, since + MAIN_HOLD_RESTART_MS)).toBe(false)
    expect(heldRestartOffered(idleLane, { since, reason: 'not-started' }, since + NOT_STARTED_RESTART_MS)).toBe(true)
    expect(heldRestartOffered({ ...idleLane, startupScreen: true }, { since, reason: 'not-started' }, since + 60_000)).toBe(false)
  })
  it('other reasons keep the 10 s rule', () => {
    expect(heldRestartOffered(idleLane, { since: 0, reason: 'no-descriptor' }, MAIN_HOLD_RESTART_MS)).toBe(true)
  })
  it('the wait covers main\'s mark time plus a tick and the trip', () => {
    const transcript = (import.meta.glob('../../../electron/src/main/transcript.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../../../electron/src/main/transcript.ts']
    const mark = Number(/export const STARTUP_SCREEN_MS = ([\d_]+)/.exec(transcript)![1].replace(/_/g, ''))
    expect(NOT_STARTED_RESTART_MS).toBeGreaterThanOrEqual(mark + 1_000)
  })
})
