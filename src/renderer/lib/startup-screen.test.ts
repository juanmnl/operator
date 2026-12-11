// A LANE WAITING AT A STARTUP SCREEN (review 2 N1, 2026-12-08). Main's tailer marks a lane
// `startupScreen` when no session descriptor has appeared 10 s after its spawn: Claude Code draws
// workspace trust, a `.mcp.json` server approval or a settings error before it writes one, and a
// paste plus Return answers them (dev/results/startup-dialog-probe-2026-12-08.md). Main's gate holds
// the lane; these pin the renderer's half: it holds too, says why, and raises a needs-you signal.
import { describe, it, expect } from 'vitest'
import type { AgentSession } from '../../shared/types'
import { holdsTyping, heldWhy, canAnnounceTo, heldRestartOffered } from './comms'
import { canRestartLane } from './cli-update'
import { needsYouKind, needsYouQueue, notifyStep, noticeFor, emptyNotifyBook, needsYouLanes, NEEDS_YOU_ORDER, type NeedsYouLane } from './needs-you'

type S = Pick<AgentSession, 'status' | 'phase' | 'dialogOpen' | 'startupScreen'>
const AT_STARTUP: S = { status: 'active', phase: 'idle', startupScreen: true }

describe('the hold', () => {
  it('holds a lane at a startup screen, whatever its phase reads', () => {
    expect(holdsTyping(AT_STARTUP)).toBe(true)
    expect(holdsTyping({ ...AT_STARTUP, phase: 'waiting' })).toBe(true)
    expect(holdsTyping({ status: 'ended', phase: 'idle', startupScreen: true })).toBe(false)
  })

  it('names it', () => {
    expect(heldWhy(AT_STARTUP)).toBe('is waiting at a startup screen')
  })

  it('announces nothing to it and does not restart it', () => {
    expect(canAnnounceTo(AT_STARTUP)).toBe(false)
    expect(canRestartLane(AT_STARTUP, false)).toBe(false)
  })
})

describe('the needs-you signal', () => {
  const lane = (o: Partial<NeedsYouLane> = {}): NeedsYouLane => ({
    terminalId: 't1', laneKey: 'k1', projectName: 'Proj', laneName: 'Code', status: 'active', phase: 'idle', ...o,
  })

  it('is its own kind, after a prompt and before a coordinator', () => {
    expect(needsYouKind(lane({ startupScreen: true }))).toBe('startup')
    expect(needsYouKind(lane({ startupScreen: true, status: 'ended' }))).toBeNull()
    expect(NEEDS_YOU_ORDER).toEqual(['asking', 'approval', 'startup', 'stranded', 'decision', 'coordinator'])
    const q = needsYouQueue([lane({ terminalId: 'c', roleId: 'operator', phase: 'waiting' }), lane({ terminalId: 's', startupScreen: true })])
    expect(q.map((l) => l.terminalId)).toEqual(['s', 'c'])
  })

  it('notifies at once when a lane moves to a startup screen while unfocused, once', () => {
    let book = emptyNotifyBook()
    book = notifyStep(book, [lane()], 0, false, true).book
    const step = notifyStep(book, [lane({ startupScreen: true })], 10_000, false, true)
    expect(step.notices).toHaveLength(1)
    expect(step.notices[0].body).toBe('Waiting at a startup screen')
    expect(step.badge).toBe(0) // counted once main says it showed it
    expect(notifyStep(step.book, [lane({ startupScreen: true })], 11_000, false, true).notices).toHaveLength(0)
  })

  it('the notice names the screen', () => {
    expect(noticeFor(lane({ startupScreen: true }), 'startup')).toMatchObject({ title: 'Proj · Code', body: 'Waiting at a startup screen' })
  })

  it('carries the mark from the session', () => {
    const s = { id: 's1', terminalId: 't1', status: 'active', phase: 'idle', startupScreen: true, projectName: 'P' } as unknown as AgentSession
    const [l] = needsYouLanes([{ id: 't1', key: 'k1' }], [s], [], () => 'Code')
    expect(l.startupScreen).toBe(true)
  })
})

describe('wiring', () => {
  const view = (import.meta.glob('../views/DashboardView.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../views/DashboardView.tsx']
  const notice = (import.meta.glob('../components/terminal/DraftHoldNotice.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../components/terminal/DraftHoldNotice.tsx']

  it('the pane says so even with no message waiting', () => {
    expect(notice).toMatch(/const startup = !!session\?\.startupScreen && session\.status !== 'ended'/)
    expect(notice).toMatch(/if \(!held && !onPrompt && !startup( && !shared)?\) return null/)
    expect(notice).toMatch(/This lane is waiting at a startup screen\./)
  })

  it('the lane menu does not offer the held restart for it: a restart shows the same screen', () => {
    expect(view).toMatch(/restartHeld: !!live && heldRestartOffered\(s, submitQueue\.mainHold\(live\.id\), Date\.now\(\)\),/)
    expect(heldRestartOffered({ status: 'active', phase: 'waiting', startupScreen: true }, { since: 0 }, 60_000)).toBe(false)
  })

  it('idle suspend, auto-close and retire treat it as a dialog that is open', () => {
    expect(view).toMatch(/dialogOpen: session\?\.dialogOpen \|\| session\?\.startupScreen,/)
    expect(view).toMatch(/dialogOpen: session\?\.status === 'ended' \? undefined : session\?\.dialogOpen \|\| session\?\.startupScreen,/)
    expect(view).toMatch(/\|\| !!session\?\.dialogOpen \|\| !!session\?\.startupScreen/)
  })
})
