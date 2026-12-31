import { describe, it, expect, beforeEach } from 'vitest'
import {
  compareVersions, isOutOfDate, canRestartLane, pickAutoRestart, restartable, restartLaunchOptions,
  restartGate, canRestartByHand, backgroundWork, servingRecently, DEV_SERVER_RECHECK_MS, restartStops, restartConfirmLabel,
  replaceTab, rekeyTasks, cliUpdateLabel, autoRestartEnabled, setAutoRestartEnabled, AUTO_RESTART_KEY,
  PendingManualRestarts, type RestartCandidate,
} from './cli-update'
import { findTask } from '../../shared/task-ref'
import { buildArgs } from './launch-args'
import { joinReattach } from './session-reattach'

describe('compareVersions', () => {
  it('compares numerically, not as strings', () => {
    expect(compareVersions('2.1.268', '2.1.269')).toBe(-1)
    expect(compareVersions('2.1.99', '2.1.100')).toBe(-1)
    expect(compareVersions('2.10.0', '2.9.9')).toBe(1)
    expect(compareVersions('2.1.269', '2.1.269')).toBe(0)
  })

  it('ranks a release above its own prerelease', () => {
    expect(compareVersions('2.2.0-beta.1', '2.2.0')).toBe(-1)
    expect(compareVersions('2.2.0', '2.2.0-beta.1')).toBe(1)
  })
})

describe('isOutOfDate', () => {
  it('is true only when the lane is on an older version than installed', () => {
    expect(isOutOfDate('2.1.267', '2.1.268')).toBe(true)
    expect(isOutOfDate('2.1.268', '2.1.268')).toBe(false)
    // A lane started on a newer binary than the link now names (a downgrade) is not offered a restart.
    expect(isOutOfDate('2.1.269', '2.1.268')).toBe(false)
  })

  it('is false when either side is unknown', () => {
    expect(isOutOfDate(undefined, '2.1.268')).toBe(false)
    expect(isOutOfDate(null, '2.1.268')).toBe(false)
    expect(isOutOfDate('2.1.267', null)).toBe(false)
  })
})

describe('canRestartLane — the idle-only gate', () => {
  const s = (phase: string, status = 'active') => ({ phase, status } as { phase: 'idle'; status: 'active' })

  it('allows a lane between turns', () => {
    expect(canRestartLane(s('waiting'), false)).toBe(true)
    expect(canRestartLane(s('idle'), false)).toBe(true)
  })

  it('refuses a lane mid-turn or compacting', () => {
    expect(canRestartLane(s('running'), false)).toBe(false)
    expect(canRestartLane(s('compacting'), false)).toBe(false)
  })

  it('refuses a lane blocked on a permission prompt, which derives as running', () => {
    // An unanswered tool_use keeps `openTools` non-empty, so derivePhase returns `running`.
    expect(canRestartLane(s('running'), false)).toBe(false)
  })

  it('refuses an ended lane, an untracked one, and one with a prompt still queued', () => {
    expect(canRestartLane(s('waiting', 'ended'), false)).toBe(false)
    expect(canRestartLane(undefined, false)).toBe(false)
    expect(canRestartLane(s('waiting'), true)).toBe(false)
  })
})

describe('restartable — a lane waiting for a usage limit to reset', () => {
  const NOW = Date.parse('2026-12-07T12:00:00Z')
  const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString()
  const lane = (usageLimitAt?: string): RestartCandidate => ({
    terminalId: 't1',
    claudeVersion: '2.1.267',
    session: { status: 'active', phase: 'waiting', usageLimitAt },
    pendingSubmission: false,
    resumable: true,
  })

  it('is not restartable while it waits: the restart would cancel the wait', () => {
    expect(restartable(lane(hoursAgo(1)), '2.1.268', NOW)).toBe(false)
    expect(restartable(lane(hoursAgo(23)), '2.1.268', NOW)).toBe(false)
  })

  it('is restartable with no limit record, or one older than 24 hours', () => {
    expect(restartable(lane(), '2.1.268', NOW)).toBe(true)
    expect(restartable(lane(hoursAgo(25)), '2.1.268', NOW)).toBe(true)
  })

  it('is passed over by auto-restart while it waits', () => {
    const recent = { ...lane(new Date(Date.now() - 60_000).toISOString()), terminalId: 'a' }
    const free = { ...lane(), terminalId: 'b' }
    expect(pickAutoRestart([recent, free], '2.1.268', false)).toBe('b')
  })
})

describe('pickAutoRestart', () => {
  const lane = (terminalId: string, over: Partial<RestartCandidate> = {}): RestartCandidate => ({
    terminalId,
    claudeVersion: '2.1.267',
    session: { status: 'active', phase: 'waiting' },
    pendingSubmission: false,
    resumable: true,
    ...over,
  })

  it('takes the first idle out-of-date lane, in rail order', () => {
    expect(pickAutoRestart([lane('t1'), lane('t2')], '2.1.268', false)).toBe('t1')
  })

  it('takes nothing while a restart is in flight', () => {
    expect(pickAutoRestart([lane('t1')], '2.1.268', true)).toBeNull()
  })

  it('skips running, queued, ended, unresumable and current lanes', () => {
    const lanes = [
      lane('running', { session: { status: 'active', phase: 'running' } }),
      lane('queued', { pendingSubmission: true }),
      lane('ended', { ended: true }),
      lane('blank', { resumable: false }),
      lane('current', { claudeVersion: '2.1.268' }),
      lane('unknown', { claudeVersion: undefined }),
      lane('ok'),
    ]
    expect(pickAutoRestart(lanes, '2.1.268', false)).toBe('ok')
    expect(lanes.filter((l) => restartable(l, '2.1.268')).map((l) => l.terminalId)).toEqual(['ok'])
  })

  it('takes nothing when the installed version is unknown', () => {
    expect(pickAutoRestart([lane('t1')], null, false)).toBeNull()
  })

  // dev/results/background-command-notice-2026-12-11.md: 17 notices in 11 lanes, each a restart that
  // ended a `run_in_background` dev server or test run between turns.
  it('passes over a lane with a background command or async agent running, and takes the next', () => {
    const busy = lane('bg', { session: { status: 'active', phase: 'waiting', backgroundTasks: 1 } })
    expect(pickAutoRestart([busy, lane('ok')], '2.1.268', false)).toBe('ok')
    expect(pickAutoRestart([busy], '2.1.268', false)).toBeNull()
    expect(restartable(busy, '2.1.268')).toBe(false)
    expect(restartGate(busy)).toBe(false)
    // Once its command finished, the counter is back to 0 and the lane is taken.
    expect(pickAutoRestart([lane('bg', { session: { status: 'active', phase: 'waiting', backgroundTasks: 0 } })], '2.1.268', false)).toBe('bg')
  })

  it('the person may still restart it by hand; the gate for that ignores background work only', () => {
    const busy = lane('bg', { session: { status: 'active', phase: 'idle', backgroundTasks: 2 } })
    expect(backgroundWork(busy)).toBe(2)
    expect(canRestartByHand(busy)).toBe(true)
    expect(canRestartByHand({ ...busy, session: { status: 'active', phase: 'running', backgroundTasks: 2 } })).toBe(false)
    expect(canRestartByHand({ ...busy, resumable: false })).toBe(false)
    expect(backgroundWork(lane('none', { session: undefined }))).toBe(0)
  })
})

describe('a lane found serving a dev server', () => {
  const NOW = Date.parse('2026-12-11T17:13:52Z')
  const lane = (terminalId: string, over: Partial<RestartCandidate> = {}): RestartCandidate => ({
    terminalId, claudeVersion: '2.1.345', session: { status: 'active', phase: 'waiting' }, pendingSubmission: false, resumable: true, ...over,
  })

  it('is passed over for DEV_SERVER_RECHECK_MS, so the lanes after it in the rail are reached', () => {
    expect(servingRecently(undefined, NOW)).toBe(false)
    expect(servingRecently(NOW - 60_000, NOW)).toBe(true)
    expect(servingRecently(NOW - DEV_SERVER_RECHECK_MS, NOW)).toBe(false)
    const serving = lane('mantel', { devServer: true })
    expect(restartGate(serving, NOW)).toBe(false)
    expect(pickAutoRestart([serving, lane('hub')], '2.1.346', false, NOW)).toBe('hub')
    // By hand it is still allowed.
    expect(canRestartByHand(serving, NOW)).toBe(true)
  })
})

describe('the automatic restart reads the rule and the ports again at the moment of acting (DashboardView)', () => {
  const view = (import.meta.glob('../views/DashboardView.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../views/DashboardView.tsx']
  const fn = (name: string) => {
    const at = view.indexOf(`const ${name} = `)
    expect(at).toBeGreaterThan(-1)
    return view.slice(at, view.indexOf('\n  }', at))
  }

  it('the tick marks its restart as automatic, and only that path re-checks', () => {
    expect(view).toContain('if (lane) void handleRestartLane(lane, { auto: true })')
    const body = fn('handleRestartLane')
    expect(body).toMatch(/if \(opts\?\.auto\) \{\n\s+const wanted = await autoRestartStillWanted\(terminalId\)\n\s+if \(!wanted\) return/)
  })

  it('re-picks with the automatic rule, reads the ports as suspend does, and picks again after the read', () => {
    const body = fn('autoRestartStillWanted')
    expect(body).toMatch(/pickAutoRestart\(\[restartCandidateOf\(tab\)\], installedClaudeVersionRef\.current, false\) === terminalId/)
    expect(body).toContain('servesDevServer(await window.operator.sessionPorts?.(terminalId) ?? [])')
    // Serving or unreadable: passed over for a while, not restarted.
    expect(body).toContain('if (serving !== false) autoServingRef.current.set(terminalId, Date.now())')
    expect(body.trimEnd().endsWith('return serving === false && picks()')).toBe(true)
  })

  // Review #3708 L1: a click during the automatic port read hit the in-flight mark and was dropped.
  it('a manual click during the read is kept, and runs once the read settles; the automatic restart stands down', () => {
    const wanted = fn('autoRestartStillWanted')
    // The in-flight mark is taken and cleared around the read, on every path (the read cannot throw
    // past its catch), and the kept click is collected right after.
    expect(wanted).toMatch(/restartingRef\.current\.add\(terminalId\)\n\s+pendingManualRef\.current\.begin\(terminalId\)/)
    expect(wanted).toMatch(/try \{ serving = [^\n]+ \} catch \{ serving = undefined \}\n\s+restartingRef\.current\.delete\(terminalId\)\n\s+const manual = pendingManualRef\.current\.settle\(terminalId\)/)
    // The kept click wins over the read's verdict.
    expect(wanted).toMatch(/if \(manual\) return \{ manual \}\n\s+return serving === false && picks\(\)/)
    const handle = fn('handleRestartLane')
    // A click (not the tick) defers when a read is in flight; the tick's call carries it on.
    expect(handle).toContain('} else if (pendingManualRef.current.defer(terminalId, askedHeld)) {\n      return\n    }')
    expect(handle).toContain('if (wanted !== true) askedHeld = wanted.manual.held')
    // Then the same checks as any click, with no await before the restart is marked in flight.
    const afterCheck = handle.slice(handle.indexOf('const tab = terminalsRef.current.find'), handle.indexOf('restartingRef.current.add(terminalId)'))
    expect(afterCheck).not.toContain('await ')
    expect(afterCheck).toContain('const held = askedHeld && heldRestartOffered(')
    expect(afterCheck).toContain('if (!held && !canRestartLane(session, owesSubmission(submitQueue, terminalId))) return')
  })

  it('every manual surface carries what the restart stops', () => {
    expect(view).toContain('label: laneUpdateLabel(u, restartStopsOf(tab)),')
    expect(view).toContain('detail: laneUpdateDetail(u, tab.claudeVersion, restartStopsOf(tab)),')
    expect(view).toContain('detail: laneUpdateDetail(update, t.claudeVersion, restartStopsOf(t)),')
    expect(view).toContain('...(stops ? { confirm: true, confirmLabel: restartConfirmLabel(stops) } : {}),')
    expect(view).toContain('stops: restartStopsOf(live) }')
    expect(fn('restartStopsOf')).toContain('restartStops(backgroundWork(restartCandidateOf(t)), offerServerPorts[t.id])')
  })

  it('the candidate carries the session (with backgroundTasks) and the serving mark', () => {
    const body = fn('restartCandidateOf')
    expect(body).toContain('devServer: servingRecently(autoServingRef.current.get(tab.id))')
    expect(body).toContain('session: sessionsRef.current.find((s) => s.terminalId === tab.id)')
  })
})

describe('PendingManualRestarts: a click during the automatic port read is kept, not dropped', () => {
  it('defers a click only while a read is in flight', () => {
    const p = new PendingManualRestarts()
    expect(p.defer('t1', false)).toBe(false)
    p.begin('t1')
    expect(p.defer('t2', false)).toBe(false)
    expect(p.defer('t1', false)).toBe(true)
  })

  it('hands back one click however many came in, and forgets the lane', () => {
    const p = new PendingManualRestarts()
    p.begin('t1')
    p.defer('t1', false)
    p.defer('t1', false)
    expect(p.settle('t1')).toEqual({ held: false })
    // Settled: nothing left to run a second time, and a later click goes ahead as usual.
    expect(p.settle('t1')).toBeNull()
    expect(p.defer('t1', false)).toBe(false)
  })

  it('a read with no click hands back nothing, so the automatic restart decides', () => {
    const p = new PendingManualRestarts()
    p.begin('t1')
    expect(p.settle('t1')).toBeNull()
  })

  it('a held restart asked for by any of the clicks stays held', () => {
    const p = new PendingManualRestarts()
    p.begin('t1')
    p.defer('t1', true)
    p.defer('t1', false)
    expect(p.settle('t1')).toEqual({ held: true })
  })
})

describe('a restart by hand says what it stops', () => {
  it('counts background commands and names the dev server, in plain words', () => {
    expect(restartStops(0)).toBeNull()
    expect(restartStops(0, undefined)).toBeNull()
    expect(restartStops(1)).toBe('stops 1 background command')
    expect(restartStops(3)).toBe('stops 3 background commands')
    expect(restartStops(0, 1428)).toBe('stops the dev server on port 1428')
    expect(restartStops(1, 1428)).toBe('stops 1 background command and the dev server on port 1428')
    expect(restartConfirmLabel('stops the dev server on port 1428')).toBe('Restart stops the dev server on port 1428 — click again')
  })
})

describe('restartLaunchOptions — the resume shape', () => {
  it('resumes the same session with the lane\'s own model, effort and permission mode', () => {
    const o = restartLaunchOptions(
      { model: 'opus', effort: 'high', permissionMode: 'acceptEdits', projectId: '/repo', roleId: 'code' },
      'uuid-a',
      { orchestrationNote: 'You are the Code lane.', remoteControl: false },
    )
    expect(o).toMatchObject({ resumeSessionId: 'uuid-a', model: 'opus', effort: 'high', permissionMode: 'acceptEdits', projectId: '/repo', roleId: 'code', orchestrationNote: 'You are the Code lane.', remoteControl: false })
    // What main builds from it: ipc passes a sessionId too, and resume must win over it.
    expect(buildArgs(o, 'uuid-a')).toEqual(['--resume', 'uuid-a', '--permission-mode', 'acceptEdits', '--model', 'opus', '--effort', 'high'])
    expect(buildArgs(o, 'uuid-a')).not.toContain('--session-id')
  })

  it('leaves out defaults and carries the remote-control name only when there is one', () => {
    const o = restartLaunchOptions({ permissionMode: 'default' }, 'uuid-b', { remoteControl: true, remoteControlName: 'operator · Code' })
    expect(o).toEqual({ resumeSessionId: 'uuid-b', remoteControl: true, remoteControlName: 'operator · Code' })
    expect(buildArgs(o, 'uuid-b')).toEqual(['--resume', 'uuid-b', '--remote-control', 'operator · Code'])
  })

  // Idle-lane suspension: the message that resumes a suspended lane rides the spawn, after `--`.
  it('carries an opening prompt for a resume, after the option terminator', () => {
    const o = restartLaunchOptions({}, 'uuid-c', { remoteControl: false, initialPrompt: '[Operator · message from Operator] go' })
    expect(buildArgs(o, 'uuid-c')).toEqual(['--resume', 'uuid-c', '--', '[Operator · message from Operator] go'])
  })
})

describe('restart in place', () => {
  it('swaps the tab in its own slot', () => {
    const tabs = [{ id: 't1', key: 'a' }, { id: 't2', key: 'b' }, { id: 't3', key: 'c' }]
    expect(replaceTab(tabs, 't2', { id: 't9', key: 'b' })).toEqual([{ id: 't1', key: 'a' }, { id: 't9', key: 'b' }, { id: 't3', key: 'c' }])
  })

  it('moves terminal-stamped tasks to the new terminal id, and returns the same array when none match', () => {
    const tasks = [{ id: 'x', terminalId: 't2' }, { id: 'y', terminalId: 't1' }, { id: 'z' }]
    expect(rekeyTasks(tasks, 't2', 't9')).toEqual([{ id: 'x', terminalId: 't9' }, { id: 'y', terminalId: 't1' }, { id: 'z' }])
    expect(rekeyTasks(tasks, 't7', 't9')).toBe(tasks)
  })

  it('leaves a task the ref its lane was given, whatever terminal the lane is in after the restart', () => {
    const tasks = [{ id: '3f9a2c1d-1', terminalId: 't2' }, { id: '77aa00ff-1', terminalId: 't2' }]
    const after = rekeyTasks(tasks, 't2', 't9')
    expect(findTask(after, '3f9a2c1d')).toEqual({ id: '3f9a2c1d-1', terminalId: 't9' })
    expect(findTask(after, '77aa00ff')).toEqual({ id: '77aa00ff-1', terminalId: 't9' })
  })

  // After a restart the pty has a NEW terminal id and the SAME Claude session id (`--resume`), while
  // the saved row can still carry the old terminal id. A renderer reload in that state must re-attach
  // the lane to its own record: same key, role and project, not a fresh unlabelled tab.
  it('a restarted lane re-attaches to its saved row by Claude session id', () => {
    const saved = [
      { key: 'lane-code', claudeSessionId: 'uuid-a', terminalId: 't3', roleId: 'code' },
      { key: 'lane-qa', claudeSessionId: 'uuid-b', terminalId: 't9', roleId: 'qa' },
    ]
    // t9 is the restarted Code lane; the recycled id belongs to QA's old row and must not win.
    const pairs = joinReattach([{ id: 't9', claudeSessionId: 'uuid-a' }], saved)
    expect(pairs[0].saved?.key).toBe('lane-code')
  })
})

describe('the header label and the auto-restart preference', () => {
  beforeEach(() => { localStorage.removeItem(AUTO_RESTART_KEY) })

  it('names the installed version', () => {
    expect(cliUpdateLabel('2.1.269')).toBe('Claude Code 2.1.269 available · Restart')
  })

  it('is on by default and remembers being turned off', () => {
    expect(autoRestartEnabled()).toBe(true)
    setAutoRestartEnabled(false)
    expect(autoRestartEnabled()).toBe(false)
    setAutoRestartEnabled(true)
    expect(autoRestartEnabled()).toBe(true)
  })
})
