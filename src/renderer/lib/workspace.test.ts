import { describe, it, expect } from 'vitest'
import { planRestore, coerceProjectTab, readWorkspace, describeRestore, carriedLaneKeys, snapshotLaneKeys, previousRunOffer, withLastRun, crashResumeLanes, describeCrashResume, NO_PENDING, WORKSPACE_VERSION, type Workspace } from './workspace'
import type { PreviousRunInfo, SavedSession } from '../../shared/types'

const saved = (over: Partial<SavedSession> & { key: string }): SavedSession => ({
  cwd: `/w/${over.key}`,
  projectName: 'operator',
  projectId: 'p1',
  claudeSessionId: `uuid-${over.key}`,
  lastActiveAt: '2026-08-03T10:00:00Z',
  ...over,
})

const ws = (over: Partial<Workspace> = {}): Workspace => ({
  v: WORKSPACE_VERSION,
  projectId: 'p1',
  mode: 'project',
  projectTab: 'team',
  liveKeys: [],
  at: '2026-08-03T12:00:00Z',
  ...over,
})

describe('readWorkspace', () => {
  it('treats absent, malformed and future-schema snapshots as no snapshot', () => {
    // Landing somewhere wrong is worse than landing at the gallery, so anything we do not
    // positively recognise is ignored rather than half-read.
    expect(readWorkspace(null)).toBeNull()
    expect(readWorkspace('{{{')).toBeNull()
    expect(readWorkspace(JSON.stringify({ v: 99, mode: 'project', liveKeys: [] }))).toBeNull()
    expect(readWorkspace(JSON.stringify(ws()))).toEqual(ws())
  })
})

describe('planRestore', () => {
  it('FIRST RUN: nothing persisted → the gallery, and it says so', () => {
    const plan = planRestore({ workspace: null, projectIds: ['p1'], savedSessions: [] })
    expect(plan).toMatchObject({ projectId: null, mode: 'gallery', lanes: [] })
    expect(plan.notes).toEqual([{ kind: 'first-run' }])
  })

  it('restores project scope, mode and tab', () => {
    const plan = planRestore({
      workspace: ws({ mode: 'project', projectTab: 'team' }),
      projectIds: ['p1'],
      savedSessions: [],
    })
    expect(plan).toMatchObject({ projectId: 'p1', mode: 'project', projectTab: 'team' })
  })

  it('restores a stored Moodboard tab (removed 2026-12-07) as Team', () => {
    const plan = planRestore({
      workspace: ws({ mode: 'project', projectTab: 'moodboard' as Workspace['projectTab'] }),
      projectIds: ['p1'],
      savedSessions: [],
    })
    expect(plan).toMatchObject({ projectId: 'p1', mode: 'project', projectTab: 'team' })
  })

  it('restores a stored Board tab (removed 2026-12-07) as Team, where a project opens', () => {
    const plan = planRestore({
      workspace: ws({ mode: 'project', projectTab: 'board' as Workspace['projectTab'] }),
      projectIds: ['p1'],
      savedSessions: [],
    })
    expect(plan).toMatchObject({ projectId: 'p1', mode: 'project', projectTab: 'team' })
  })

  it('coerceProjectTab keeps Team and Memory and turns anything else into Team', () => {
    expect(coerceProjectTab('team')).toBe('team')
    expect(coerceProjectTab('memory')).toBe('memory')
    expect(coerceProjectTab('board')).toBe('team')
    expect(coerceProjectTab('moodboard')).toBe('team')
    expect(coerceProjectTab(undefined)).toBe('team')
    expect(coerceProjectTab(42)).toBe('team')
  })

  it('PROJECT GONE: falls back to the gallery instead of scoping to nothing', () => {
    const plan = planRestore({ workspace: ws({ projectId: 'deleted' }), projectIds: ['p1'], savedSessions: [] })
    expect(plan).toMatchObject({ projectId: null, mode: 'gallery' })
    expect(plan.notes).toContainEqual({ kind: 'project-gone', projectId: 'deleted' })
    expect(describeRestore(plan)).toBe('That project is no longer on record')
  })

  it('A FOCUSED SESSION becomes Project Home — you cannot focus a dead pty', () => {
    // The app's session objects are derived from live terminals, so at launch there is no
    // session to focus and nothing for the chat view to render. It must not look live.
    const code = saved({ key: 'k-code', roleId: 'code' })
    const plan = planRestore({
      workspace: ws({ mode: 'session', focusedKey: 'k-code', liveKeys: ['k-code'] }),
      projectIds: ['p1'],
      savedSessions: [code],
    })
    expect(plan.mode).toBe('project')
    expect(plan.focused?.saved.key).toBe('k-code')
    expect(plan.notes).toContainEqual({ kind: 'session-not-live', name: 'code' })
    expect(describeRestore(plan)).toBe('You were in code. 1 agent ready to resume.')
  })

  it('offers THE ONES YOU HAD, not every session ever saved', () => {
    // `savedSessions` keeps everything never explicitly closed, including previous runs — which
    // is why the snapshot records the live set rather than trusting that list.
    const a = saved({ key: 'k-a', roleId: 'a', lastActiveAt: '2026-08-03T09:00:00Z' })
    const b = saved({ key: 'k-b', roleId: 'b', lastActiveAt: '2026-08-03T08:00:00Z' })
    const stale = saved({ key: 'k-old', roleId: 'old' })
    const plan = planRestore({
      workspace: ws({ liveKeys: ['k-a', 'k-b'] }),
      projectIds: ['p1'],
      savedSessions: [a, b, stale],
    })
    // Oldest first, matching handleResumeProject, so the sidebar comes back in its usual order.
    expect(plan.lanes.map((l) => l.saved.key)).toEqual(['k-b', 'k-a'])
  })

  it('SESSION GONE: a live key whose SavedSession has been forgotten just drops', () => {
    const plan = planRestore({
      workspace: ws({ liveKeys: ['k-a', 'k-vanished'], focusedKey: 'k-vanished', mode: 'session' }),
      projectIds: ['p1'],
      savedSessions: [saved({ key: 'k-a', roleId: 'a' })],
    })
    expect(plan.lanes.map((l) => l.saved.key)).toEqual(['k-a'])
    expect(plan.focused).toBeUndefined()
    // Still says the lane isn't live, without inventing a name for one it cannot identify.
    expect(plan.notes).toContainEqual({ kind: 'session-not-live', name: undefined })
  })

  it('FOLDER MISSING: the lane is listed but blocked, never silently skipped', () => {
    const dead = saved({ key: 'k-dead', roleId: 'fastrack', cwd: '/gone/FastTrack' })
    const plan = planRestore({
      workspace: ws({ liveKeys: ['k-dead'] }),
      projectIds: ['p1'],
      savedSessions: [dead],
      missingPaths: new Set(['/gone/FastTrack']),
    })
    expect(plan.lanes[0].blocked).toBe('folder-missing')
    expect(describeRestore(plan)).toBe('fastrack — folder gone')
  })

  it('NO claudeSessionId: says it would be FRESH before anything starts one', () => {
    const fresh = saved({ key: 'k-fresh', roleId: 'design', claudeSessionId: undefined })
    const plan = planRestore({ workspace: ws({ liveKeys: ['k-fresh'] }), projectIds: ['p1'], savedSessions: [fresh] })
    expect(plan.lanes[0].blocked).toBe('no-conversation')
    expect(describeRestore(plan)).toBe('design — no saved conversation, would start fresh')
  })

  it('scopes the resume offer to the restored project', () => {
    const mine = saved({ key: 'k-mine', roleId: 'mine' })
    const other = saved({ key: 'k-other', roleId: 'other', projectId: 'p2' })
    const plan = planRestore({
      workspace: ws({ liveKeys: ['k-mine', 'k-other'] }),
      projectIds: ['p1', 'p2'],
      savedSessions: [mine, other],
    })
    expect(plan.lanes.map((l) => l.saved.key)).toEqual(['k-mine'])
  })

  it('keeps a non-project mode that does not depend on a project', () => {
    for (const mode of ['agents', 'prefs', 'globalPrefs'] as const) {
      expect(planRestore({ workspace: ws({ mode }), projectIds: ['p1'], savedSessions: [] }).mode).toBe(mode)
    }
  })

  it('never returns `session` as a mode, whatever it is handed', () => {
    const plan = planRestore({
      workspace: ws({ mode: 'session', projectId: 'deleted' }),
      projectIds: ['p1'],
      savedSessions: [],
    })
    expect(plan.mode).toBe('gallery')
  })

  it('says nothing when there is nothing to say', () => {
    expect(describeRestore(planRestore({ workspace: ws(), projectIds: ['p1'], savedSessions: [] }))).toBeNull()
  })
})

// 2026-10-06: 33 lane keys across 7 projects became 5 four seconds after a relaunch, because the
// carried set was taken from a plan scoped to the focused project.
describe('the previous run\'s lanes are carried whole', () => {
  const a1 = saved({ key: 'a1', roleId: 'code', projectId: 'pA', lastActiveAt: '2026-10-06T10:00:00Z' })
  const a2 = saved({ key: 'a2', roleId: 'qa', projectId: 'pA', lastActiveAt: '2026-10-06T10:05:00Z' })
  const b1 = saved({ key: 'b1', roleId: 'code', projectId: 'pB', lastActiveAt: '2026-10-06T09:00:00Z' })
  const b2 = saved({ key: 'b2', roleId: 'design', projectId: 'pB', lastActiveAt: '2026-10-06T09:30:00Z' })
  const all = [a1, a2, b1, b2]
  const before = ws({ projectId: 'pA', mode: 'session', liveKeys: ['a1', 'a2', 'b1', 'b2', 'k-forgotten'] })
  const owed = (p: { lastRun: string[]; older: string[] }) => [...p.lastRun, ...p.older]

  it('a plan for project A leaves project B\'s carried keys intact', () => {
    const plan = planRestore({ workspace: before, projectIds: ['pA', 'pB'], savedSessions: all })
    // The plan is still scoped: it is "where you were".
    expect(plan.lanes.map((l) => l.saved.key)).toEqual(['a1', 'a2'])
    // The carried set is not, and the first snapshot after the launch keeps B's lanes.
    const carried = carriedLaneKeys(before, all, { relaunch: true })
    expect(carried).toEqual({ lastRun: ['a1', 'a2', 'b1', 'b2'], older: [] })
    expect(snapshotLaneKeys([], carried)).toEqual({ liveKeys: [], carriedKeys: ['a1', 'a2', 'b1', 'b2'], olderKeys: [] })
  })

  // Idle-lane suspension: a suspended lane is restored suspended from its saved row. Listed as one
  // that was running, the next launch would offer it on the card or resume it.
  it('a lane suspended while idle is not one of this run\'s running lanes', () => {
    expect(snapshotLaneKeys([{ key: 'a1' }, { key: 'a2', idleSuspendedAt: '2026-10-16T12:00:00Z' }], { lastRun: [], older: [] }).liveKeys).toEqual(['a1'])
  })

  it('relaunching again and again without resuming anything keeps every project\'s lanes', () => {
    // A run that started no lanes does not age the offer.
    let raw = JSON.stringify(before)
    for (let launch = 0; launch < 4; launch++) {
      const w = readWorkspace(raw)
      raw = JSON.stringify(ws({ projectId: null, mode: 'gallery', ...snapshotLaneKeys([], carriedLaneKeys(w, all, { relaunch: true })) }))
    }
    expect(owed(carriedLaneKeys(readWorkspace(raw), all, { relaunch: true }))).toEqual(['a1', 'a2', 'b1', 'b2'])
  })

  it('drops only keys with no saved row', () => {
    expect(carriedLaneKeys(ws({ liveKeys: ['a1', 'gone', 'a1', 'b1'] }), all, { relaunch: true }).lastRun).toEqual(['a1', 'b1'])
    expect(carriedLaneKeys(null, all, { relaunch: true })).toEqual(NO_PENDING)
  })

  it('resuming one lane keeps the others in the snapshot', () => {
    // "terminals, else pending" would write ['a1'] here, and a crash then loses b1 and b2.
    expect(snapshotLaneKeys([{ key: 'a1' }, { key: 'new' }], { lastRun: ['a1', 'b1', 'b2'], older: [] }))
      .toEqual({ liveKeys: ['a1', 'new'], carriedKeys: ['b1', 'b2'], olderKeys: [] })
  })

  it('a reload of the same run moves nothing between runs', () => {
    const w = ws({ liveKeys: ['a1'], carriedKeys: ['b1'], olderKeys: ['b2'] })
    // a1 reattached; b1 and b2 still owed exactly as before.
    expect(carriedLaneKeys(w, all, { relaunch: false, live: new Set(['a1']) })).toEqual({ lastRun: ['b1'], older: ['b2'] })
  })
})

// Review M1: a lane the user `/exit`ed, or that crashed, before the quit was offered and restarted.
describe('lanes that ended on their own are not carried', () => {
  it('leaves a self-exited tab out of the snapshot, and keeps tabs ended by the quit', () => {
    // QuitGuard ends every tab before the window closes, so a plain `!ended` filter would write
    // nothing. Only the pty that exited without Operator killing it is left out.
    const tabs = [
      { key: 'quit-killed', ended: true },
      { key: 'user-exited', ended: true, selfExited: true },
      { key: 'running' },
    ]
    expect(snapshotLaneKeys(tabs, NO_PENDING).liveKeys).toEqual(['quit-killed', 'running'])
  })

  it('a self-exited lane is not owed either, so it does not come back from the carried set', () => {
    // It was pending, the user resumed it, then /exit-ed it: its tab is here, so it is neither
    // this run's lane nor still owed.
    expect(snapshotLaneKeys([{ key: 'b1', selfExited: true }], { lastRun: ['b1', 'b2'], older: [] }))
      .toEqual({ liveKeys: [], carriedKeys: ['b2'], olderKeys: [] })
  })
})

// Review M2: the pending set grew with every lane ever live, under a title that said "last session".
describe('the offer covers two runs at most', () => {
  const lanes = ['A', 'B', 'C', 'D'].map((k) => saved({ key: k }))
  const relaunch = (raw: string, thisRun: string[]) => {
    const pending = carriedLaneKeys(readWorkspace(raw), lanes, { relaunch: true })
    const offered = [...pending.lastRun, ...pending.older]
    // The user ignores the card and starts `thisRun` from scratch.
    return { offered, raw: JSON.stringify(ws(snapshotLaneKeys(thisRun.map((key) => ({ key })), pending))) }
  }

  it('drops a lane after two relaunches that had lanes of their own', () => {
    let r = { offered: [] as string[], raw: JSON.stringify(ws({ liveKeys: ['A', 'B'] })) } // run 1: A, B
    r = relaunch(r.raw, ['C']) // run 2
    expect(r.offered).toEqual(['A', 'B'])
    r = relaunch(r.raw, ['D']) // run 3
    expect(r.offered).toEqual(['C', 'A', 'B'])
    r = relaunch(r.raw, []) // run 4
    // A and B were two runs back already: gone. The set does not grow.
    expect(r.offered).toEqual(['D', 'C'])
  })
})

describe('previousRunOffer', () => {
  const projects = [{ id: 'pA', name: 'Alpha' }, { id: 'pB', name: 'Beta' }]
  const a1 = saved({ key: 'a1', roleId: 'code', projectId: 'pA', lastActiveAt: '2026-10-06T10:00:00Z' })
  const b1 = saved({ key: 'b1', roleId: 'code', projectId: 'pB', lastActiveAt: '2026-10-06T09:00:00Z' })
  const b2 = saved({ key: 'b2', roleId: 'qa', projectId: 'pB', lastActiveAt: '2026-10-06T09:30:00Z' })
  const stale = saved({ key: 'stale', roleId: 'old', projectId: 'pB', lastActiveAt: '2026-08-01T09:30:00Z' })
  const all = [a1, b1, b2, stale]

  it('offers exactly the carried lanes, oldest first across projects, with a per-project count', () => {
    const offer = previousRunOffer({ keys: ['a1', 'b1', 'b2'], savedSessions: all, liveKeys: new Set(), projects })
    // Not `stale`: a saved row from an earlier run is not a lane from the last session.
    expect(offer?.resumable.map((s) => s.key)).toEqual(['b1', 'b2', 'a1'])
    expect(offer?.projects).toEqual([
      { projectId: 'pB', name: 'Beta', lanes: 2 },
      { projectId: 'pA', name: 'Alpha', lanes: 1 },
    ])
    expect(offer?.blocked).toEqual([])
  })

  it('leaves out lanes already live in this run, and offers nothing once all are', () => {
    const offer = previousRunOffer({ keys: ['a1', 'b1'], savedSessions: all, liveKeys: new Set(['a1']), projects })
    expect(offer?.resumable.map((s) => s.key)).toEqual(['b1'])
    expect(previousRunOffer({ keys: ['a1'], savedSessions: all, liveKeys: new Set(['a1']), projects })).toBeNull()
    expect(previousRunOffer({ keys: [], savedSessions: all, liveKeys: new Set(), projects })).toBeNull()
  })

  it('names the lanes it cannot resume instead of starting them fresh', () => {
    const fresh = saved({ key: 'fresh', roleId: 'design', projectId: 'pA', claudeSessionId: undefined })
    const gone = saved({ key: 'gone', roleId: 'review', projectId: 'pA', cwd: '/gone/review' })
    const offer = previousRunOffer({
      keys: ['a1', 'fresh', 'gone'], savedSessions: [...all, fresh, gone], liveKeys: new Set(), projects,
      missingPaths: new Set(['/gone/review']),
    })
    expect(offer?.resumable.map((s) => s.key)).toEqual(['a1'])
    expect(offer?.blocked).toEqual(expect.arrayContaining([
      { name: 'design', blocker: 'no-conversation' },
      { name: 'review', blocker: 'folder-missing' },
    ]))
  })

  it('a worktree lane whose folder is gone is still offered: the restore rebuilds it', () => {
    const wt = saved({ key: 'wt', roleId: 'code', projectId: 'pA', cwd: '/w/wt-gone', worktreeBranch: 'operator/abc', sourceCwd: '/repo' })
    const offer = previousRunOffer({ keys: ['wt'], savedSessions: [wt], liveKeys: new Set(), projects, missingPaths: new Set(['/w/wt-gone']) })
    expect(offer?.resumable.map((s) => s.key)).toEqual(['wt'])
  })

  // Review M1: a rebuild of a released worktree can land on a fresh branch with none of the work.
  it('never rebuilds a worktree its lane released with worktree_done', () => {
    const wt = saved({ key: 'wt', roleId: 'code', projectId: 'pA', cwd: '/w/wt-gone', worktreeBranch: 'operator/abc', sourceCwd: '/repo', releasedAt: '2026-10-06T11:00:00Z' })
    const offer = previousRunOffer({ keys: ['wt'], savedSessions: [wt], liveKeys: new Set(), projects, missingPaths: new Set(['/w/wt-gone']) })
    expect(offer?.resumable).toEqual([])
    expect(offer?.blocked).toEqual([{ name: 'code', blocker: 'released' }])
  })

  // Review L1: a resume would bring a forgotten project back, or lift a shelf, without being asked.
  it('leaves out lanes of forgotten and shelved projects and names their projects', () => {
    const orphan = saved({ key: 'o', roleId: 'code', projectId: undefined, cwd: '/w/gamma' })
    const shelvedLane = saved({ key: 's', roleId: 'qa', projectId: 'pS' })
    const offer = previousRunOffer({
      keys: ['a1', 'o', 's'], savedSessions: [...all, orphan, shelvedLane], liveKeys: new Set(),
      projects: [...projects, { id: 'pS', name: 'Shelf', archivedAt: '2026-10-01T00:00:00Z' }],
    })
    expect(offer?.resumable.map((s) => s.key)).toEqual(['a1'])
    expect(offer?.blocked).toEqual(expect.arrayContaining([
      { name: 'code in operator', blocker: 'project-forgotten' },
      { name: 'qa in Shelf', blocker: 'project-shelved' },
    ]))
  })

  // Review L2: a failed spawn left the lane offered with the same count and nothing said.
  it('names a lane whose spawn failed in this run instead of offering it again', () => {
    const offer = previousRunOffer({ keys: ['a1', 'b1'], savedSessions: all, liveKeys: new Set(), projects, failedKeys: new Set(['b1']) })
    expect(offer?.resumable.map((s) => s.key)).toEqual(['a1'])
    expect(offer?.blocked).toEqual([{ name: 'code', blocker: 'did-not-start' }])
  })
})

// ── main's last-run.json as the source of the previous run ──────────────────────────────────────

const run = (over: Partial<PreviousRunInfo> = {}): PreviousRunInfo => ({
  clean: true,
  lanes: [{ key: 'a', startedAt: '2026-10-01T00:00:00Z' }, { key: 'b', startedAt: '2026-10-02T00:00:00Z' }],
  released: [],
  endedAt: '2026-10-06T15:13:09Z',
  autoResume: false,
  ...over,
})

describe('withLastRun', () => {
  it('main\'s record replaces the snapshot\'s liveKeys and keeps the rest of the snapshot', () => {
    const stored = ws({ liveKeys: ['stale', 'a'], carriedKeys: ['c'], lastProjectId: 'p1' })
    expect(withLastRun(stored, run())).toEqual({ ...stored, liveKeys: ['a', 'b'] })
  })

  it('no record (first run with this build): the snapshot stands', () => {
    const stored = ws({ liveKeys: ['x'] })
    expect(withLastRun(stored, null)).toBe(stored)
    expect(withLastRun(null, null)).toBeNull()
  })

  it('a record with no snapshot still yields lanes to offer', () => {
    expect(withLastRun(null, run())).toMatchObject({ projectId: null, mode: 'gallery', liveKeys: ['a', 'b'] })
  })

  it('feeds carriedLaneKeys like a snapshot would: a record with no lanes does not age the offer', () => {
    const sessions = [saved({ key: 'a' }), saved({ key: 'b' }), saved({ key: 'c' })]
    const stored = ws({ liveKeys: ['a'], carriedKeys: ['c'] })
    expect(carriedLaneKeys(withLastRun(stored, run()), sessions, { relaunch: true })).toEqual({ lastRun: ['a', 'b'], older: ['c'] })
    expect(carriedLaneKeys(withLastRun(stored, run({ lanes: [] })), sessions, { relaunch: true })).toEqual({ lastRun: ['c'], older: [] })
  })
})

describe('crashResumeLanes: the clean/unclean decision', () => {
  const sessions = [
    saved({ key: 'b', lastActiveAt: '2026-10-05T00:00:00Z' }),
    saved({ key: 'a', lastActiveAt: '2026-10-04T00:00:00Z' }),
    saved({ key: 'other', lastActiveAt: '2026-10-01T00:00:00Z' }),
  ]
  const projects = [{ id: 'p1', name: 'operator' }]

  it('an unclean end resumes exactly the recorded lanes, oldest first', () => {
    const lanes = crashResumeLanes({ previous: run({ clean: false, autoResume: true }), kind: 'launch', savedSessions: sessions, projects })
    expect(lanes.map((s) => s.key)).toEqual(['a', 'b'])
  })

  it('a lane whose CLI had moved off its key resumes into that conversation, from main\'s record (review F1)', () => {
    const previous = run({ clean: false, autoResume: true, lanes: [{ key: 'a', startedAt: '2026-10-01T00:00:00Z', resumeInto: 'after-clear' }, { key: 'b', startedAt: '2026-10-02T00:00:00Z' }] })
    const lanes = crashResumeLanes({ previous, kind: 'launch', savedSessions: sessions, projects })
    expect(lanes.map((s) => [s.key, s.claudeSessionId, s.resumeInto])).toEqual([['a', 'uuid-a', 'after-clear'], ['b', 'uuid-b', undefined]])
  })

  it('a clean quit resumes nothing (the card offers them)', () => {
    expect(crashResumeLanes({ previous: run({ clean: true }), kind: 'launch', savedSessions: sessions, projects })).toEqual([])
  })

  it('nothing when main withholds the auto-resume (already handed out, or a crash loop), on a reload, or with no record', () => {
    expect(crashResumeLanes({ previous: run({ clean: false, autoResume: false }), kind: 'launch', savedSessions: sessions, projects })).toEqual([])
    expect(crashResumeLanes({ previous: run({ clean: false, autoResume: true }), kind: 'reload', savedSessions: sessions, projects })).toEqual([])
    expect(crashResumeLanes({ previous: null, kind: 'launch', savedSessions: sessions, projects })).toEqual([])
  })

  // Review M1 follow-up: lanes main carried from a clean quit (or whose auto-resume it already
  // handed out) are offered, not started.
  it('an offer-only lane stays on the card and is not resumed', () => {
    const previous = run({ clean: false, autoResume: true, lanes: [{ key: 'a', startedAt: '' }, { key: 'b', startedAt: '', offerOnly: true }] })
    expect(crashResumeLanes({ previous, kind: 'launch', savedSessions: sessions, projects }).map((s) => s.key)).toEqual(['a'])
    expect(carriedLaneKeys(withLastRun(ws({}), previous), sessions, { relaunch: true }).lastRun).toEqual(['a', 'b'])
  })

  it('leaves out what the card would: a released lane with its folder gone, a shelved project, no conversation', () => {
    const rows = [
      saved({ key: 'a', worktreeBranch: 'operator/x', sourceCwd: '/r' }),
      saved({ key: 'b', projectId: 'p2' }),
      saved({ key: 'c', claudeSessionId: undefined }),
      saved({ key: 'd' }),
    ]
    const lanes = crashResumeLanes({
      previous: run({ clean: false, autoResume: true, lanes: ['a', 'b', 'c', 'd'].map((key) => ({ key, startedAt: '' })), released: ['a'] }),
      kind: 'launch',
      savedSessions: rows,
      projects: [...projects, { id: 'p2', name: 'Shelf', archivedAt: '2026-10-01' }],
      missingPaths: new Set(['/w/a']),
    })
    expect(lanes.map((s) => s.key)).toEqual(['d'])
  })

  it('the toast names the lanes by project, and binds the sentence start to the next word', () => {
    const t = describeCrashResume([saved({ key: 'a', roleId: 'qa' }), saved({ key: 'b', roleId: 'code' })], projects)
    expect(t.text).toBe('Operator did not quit cleanly. Resuming\u00a02\u00a0lanes')
    expect(t.detail).toBe('operator: qa, code')
  })
})

describe('previousRunOffer with main\'s released lanes', () => {
  it('a lane main recorded as released is not rebuilt, even without releasedAt on its row', () => {
    const offer = previousRunOffer({
      keys: ['a'],
      savedSessions: [saved({ key: 'a', worktreeBranch: 'operator/x', sourceCwd: '/r' })],
      liveKeys: new Set(),
      projects: [{ id: 'p1', name: 'operator' }],
      missingPaths: new Set(['/w/a']),
      releasedKeys: new Set(['a']),
    })
    expect(offer?.resumable).toEqual([])
    expect(offer?.blocked.map((b) => b.blocker)).toEqual(['released'])
  })
})
