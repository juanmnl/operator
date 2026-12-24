// The needs-you pass over the real tailer (review #5182 H1): a lane is announced for a question its own
// process asked, never for one an earlier process left in a resumed transcript. The watch, notifier,
// lane rules and Transcript are the real ones; only the window, the ptys and Notification are not.
import { describe, it, expect, afterAll, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Project } from '../../../src/shared/types'
import type { BusSession } from './session-bus'
import { createNeedsYouNotifier } from './needs-you-notify'
import { createNeedsYouWatch, needsYouLanesNow } from './needs-you-watch'

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-needs-you-resumed-test-'))
process.env.HOME = SANDBOX
process.env.OPERATOR_DIR = join(SANDBOX, 'operator-home')
const { Transcript, Track, READ_BUDGET_BYTES } = await import('./transcript')

const CWD = '/Users/dev/thing'
const dir = join(SANDBOX, '.claude', 'projects', '-Users-dev-thing')
mkdirSync(dir, { recursive: true })
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))
afterEach(() => { vi.restoreAllMocks() })

let n = 0
const newId = () => `dddddddd-0000-4000-8000-${String(++n).padStart(12, '0')}`
const file = (id: string) => join(dir, `${id}.jsonl`)
/** Written by an earlier process, or by this one. */
const OLD = '2026-12-10T10:00:00.000Z'
const later = () => new Date(Date.now() + 1000).toISOString()

const rec = (o: Record<string, unknown>) => JSON.stringify(o) + '\n'
const assistant = (ts: string, stop: string, content: unknown[]) => rec({ type: 'assistant', timestamp: ts, message: { id: `m${++n}`, role: 'assistant', model: 'claude-x', stop_reason: stop, content } })
const prompt = (ts: string) => rec({ type: 'user', timestamp: ts, message: { role: 'user', content: 'do it' } })
const ask = (ts: string, q: string, id = 'toolu_q') => assistant(ts, 'tool_use', [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: q }] } }])
const result = (ts: string, text: string, id = 'toolu_q') => rec({ type: 'user', timestamp: ts, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } })
const end = (ts: string, text: string) => assistant(ts, 'end_turn', [{ type: 'text', text }]) + rec({ type: 'system', subtype: 'turn_duration', timestamp: ts, durationMs: 1 })
/** More than one poll reads, so what is before it is read a tick or more ahead of what follows. */
const filler = () => {
  const piece = 6 * 1024 * 1024
  return Array.from({ length: Math.ceil(READ_BUDGET_BYTES / piece) + 1 }, () => result(OLD, 'x'.repeat(piece), 'toolu_x'))
}

function setUp() {
  const project = { id: 'p1', path: CWD, name: 'thing', roster: [{ id: 'code', name: 'Code' }, { id: 'operator', name: 'Operator' }] } as unknown as Project
  const t = new Transcript()
  const tabs: Array<{ terminalId: string; key: string; cwd: string; projectId: string; roleId: string }> = []
  const shown: string[] = []
  const badges: number[] = []
  let now = Date.now()
  const notifier = createNeedsYouNotifier({
    isSupported: () => true,
    create: (o) => ({ on: () => {}, close: () => {}, show: () => { shown.push(o.body) } }),
    looking: () => false, showWindow: () => {}, rendererListening: () => true, opened: () => {}, setBadge: (b) => { badges.push(b) },
  })
  const watch = createNeedsYouWatch({
    // As index.ts wires it.
    lanes: (context, floor) => needsYouLanesNow({ tabs, sessions: t.reportedSessions(), projects: [project], askedHere: (id) => t.askedHere(id) }, context, floor),
    looking: () => false, notifier, now: () => now,
  })
  watch.setContext({ enabled: true, names: {}, stranded: [] })
  const lane = (terminalId: string, claudeSessionId: string, roleId = 'code', resumed = true) => {
    t.register(terminalId, { claudeSessionId, cwd: CWD, projectId: 'p1', resumed })
    tabs.push({ terminalId, key: `k-${terminalId}`, cwd: CWD, projectId: 'p1', roleId })
  }
  const pass = (times = 1) => { for (let i = 0; i < times; i++) { now += 1000; watch.pass() } }
  let bus: BusSession[] = []
  /** The lane's descriptor, as its CLI writes it. */
  const descriptor = (sessionId: string, o: Partial<BusSession>) => { bus = [{ pid: process.pid, sessionId, socketPath: '/tmp/cc-socks/1.sock', status: 'idle', startedAt: Date.now(), kind: 'interactive', ...o }] }
  const read = () => t.tick({ isAlive: () => true, isActive: () => false, busDescriptors: async () => bus })
  const phase = (id: string) => t.reportedSessions().find((s) => s.terminalId === id)?.phase
  /** The timers side by side until the lane is reported, then long past the settle time. */
  const settle = async (id: string) => {
    let reads = 0
    while (!phase(id) && reads < 6) { await read(); reads++; pass() }
    for (let i = 0; i < 8; i++) { await read(); pass() }
    return reads
  }
  return { t, lane, pass, read, phase, settle, descriptor, shown, badges }
}

describe('a resumed lane', () => {
  it('that ends on an open question is not announced when the pass runs before the first read', async () => {
    const s = setUp(); const id = newId()
    writeFileSync(file(id), prompt(OLD) + ask(OLD, 'Old question?'))
    s.lane('t1', id)
    s.pass(3)
    await s.settle('t1')
    expect(s.phase('t1')).toBe('asking')
    expect(s.shown).toEqual([])
    expect(s.badges).toEqual([0])
  })

  it('nor when the first read comes before the pass', async () => {
    const s = setUp(); const id = newId()
    writeFileSync(file(id), prompt(OLD) + ask(OLD, 'Old question?'))
    s.lane('t1', id)
    await s.read()
    s.pass(3)
    expect(s.phase('t1')).toBe('asking')
    expect(s.shown).toEqual([])
    expect(s.badges).toEqual([0])
  })

  it('is not announced for a question answered later in a transcript read in parts', async () => {
    const s = setUp(); const id = newId()
    writeFileSync(file(id), [prompt(OLD), ask(OLD, 'Old question?'), ...filler(), result(OLD, 'B'), end(OLD, 'Done.')].join(''))
    s.lane('t1', id)
    s.pass()
    expect(await s.settle('t1')).toBeGreaterThan(1)
    expect(s.phase('t1')).toBe('waiting')
    expect(s.shown).toEqual([])
    expect(s.badges).toEqual([0])
  })

  it('in the Operator role is not announced for a last turn that ended on a question', async () => {
    const s = setUp(); const id = newId()
    writeFileSync(file(id), [prompt(OLD), ...filler(), end(OLD, 'Shall I merge it?')].join(''))
    s.lane('t1', id, 'operator')
    s.pass()
    expect(await s.settle('t1')).toBeGreaterThan(1)
    expect(s.phase('t1')).toBe('waiting')
    expect(s.shown).toEqual([])
    expect(s.badges).toEqual([0])
  })

  it('whose conversation had moved to another file is not announced for the old question in that file', async () => {
    const s = setUp(); const id = newId(); const moved = newId()
    writeFileSync(file(id), prompt(OLD) + rec({ type: 'continued-in', timestamp: OLD, sessionId: id, continuedInSessionId: moved }))
    writeFileSync(file(moved), prompt(OLD) + ask(OLD, 'Old question?'))
    s.lane('t1', id)
    s.pass()
    await s.settle('t1')
    expect(s.phase('t1')).toBe('asking')
    expect(s.shown).toEqual([])
    expect(s.badges).toEqual([0])
  })

  it('is announced once for a question it asks after it was resumed', async () => {
    const s = setUp(); const id = newId()
    writeFileSync(file(id), prompt(OLD) + ask(OLD, 'Old question?'))
    s.lane('t1', id)
    s.pass(); await s.settle('t1')
    appendFileSync(file(id), result(later(), 'B') + prompt(later()))
    await s.read(); s.pass()
    expect(s.shown).toEqual([])
    appendFileSync(file(id), ask(later(), 'New question?', 'toolu_2'))
    await s.read(); s.pass(5); await s.read(); s.pass(5)
    expect(s.shown).toEqual(['New question?'])
    expect(s.badges).toEqual([0, 1])
  })

  it('and a question asked while its long transcript was still being read is announced once', async () => {
    const s = setUp(); const id = newId()
    writeFileSync(file(id), [prompt(OLD), ...filler(), end(OLD, 'Done.')].join(''))
    s.lane('t1', id)
    await s.read(); s.pass()
    expect(s.phase('t1')).toBeUndefined()
    appendFileSync(file(id), prompt(later()) + ask(later(), 'New question?'))
    await s.settle('t1')
    expect(s.shown).toEqual(['New question?'])
    expect(s.badges).toEqual([0, 1])
  })
})

// `input needed` reads as `asking` with no question in the transcript when an MCP server asks for input,
// and a tick before the question's record when the lane asks one (review #5187 J1).
describe('a resumed lane with an old answered question whose descriptor then says `input needed`', () => {
  const resumedAtWork = async () => {
    const s = setUp(); const id = newId()
    writeFileSync(file(id), prompt(OLD) + ask(OLD, 'Old question?') + result(OLD, 'B') + end(OLD, 'Done.'))
    s.lane('t1', id)
    s.pass(); await s.settle('t1')
    appendFileSync(file(id), prompt(later()))
    s.descriptor(id, { status: 'busy' })
    await s.read(); s.pass()
    expect(s.phase('t1')).toBe('running')
    s.descriptor(id, { status: 'waiting', waitingFor: 'input needed' })
    await s.read(); s.pass()
    expect(s.phase('t1')).toBe('asking')
    expect(s.shown).toHaveLength(1)
    expect(s.badges).toEqual([0, 1])
    return { s, id }
  }

  it('is announced once when no question is recorded', async () => {
    const { s } = await resumedAtWork()
    for (let i = 0; i < 5; i++) { await s.read(); s.pass() }
    expect(s.shown).toEqual(['Has a question for\u00a0you'])
    expect(s.badges).toEqual([0, 1])
  })

  it('and not again when the question is recorded one read later', async () => {
    const { s, id } = await resumedAtWork()
    appendFileSync(file(id), ask(later(), 'New question?', 'toolu_2'))
    for (let i = 0; i < 5; i++) { await s.read(); s.pass() }
    expect(s.t.askedHere('t1')).toBe(true)
    expect(s.shown).toHaveLength(1)
    expect(s.badges).toEqual([0, 1])
  })
})

describe('a fresh lane', () => {
  it('whose first report is already a question is announced once', async () => {
    const s = setUp(); const id = newId()
    s.lane('t1', id, 'code', false)
    s.pass()
    writeFileSync(file(id), prompt(later()) + ask(later(), 'Which branch?'))
    await s.read()
    expect(s.phase('t1')).toBe('asking')
    s.pass(5); await s.read(); s.pass(5)
    expect(s.shown).toEqual(['Which branch?'])
    expect(s.badges).toEqual([0, 1])
  })

  it('that was reported before its transcript existed is announced once', async () => {
    const s = setUp(); const id = newId()
    s.lane('t1', id, 'code', false)
    await s.read(); s.pass()
    expect(s.phase('t1')).toBe('waiting')
    writeFileSync(file(id), prompt(later()) + ask(later(), 'Which branch?'))
    await s.read(); s.pass(5)
    expect(s.shown).toEqual(['Which branch?'])
  })
})

describe('a lane the tailer never reports', () => {
  it('does not hold back the other lanes, and is not in the badge', async () => {
    const s = setUp(); const bad = newId(); const good = newId()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const poll = Track.prototype.poll
    vi.spyOn(Track.prototype, 'poll').mockImplementation(function (this: InstanceType<typeof Track>) {
      return this.terminalId === 'bad' ? Promise.reject(new Error('unreadable')) : poll.call(this)
    })
    writeFileSync(file(bad), prompt(OLD) + ask(OLD, 'Old question?'))
    writeFileSync(file(good), prompt(later()))
    s.lane('bad', bad)
    s.lane('t1', good, 'code', false)
    await s.read(); s.pass()
    appendFileSync(file(good), ask(later(), 'Which branch?'))
    await s.read(); s.pass(3)
    expect(s.phase('bad')).toBeUndefined()
    expect(s.shown).toEqual(['Which branch?'])
    expect(s.badges).toEqual([0, 1])
  })

  it('a resumed lane with no transcript file does not hold them back either', async () => {
    const s = setUp(); const good = newId()
    writeFileSync(file(good), prompt(later()))
    s.lane('none', newId())
    s.lane('t1', good, 'code', false)
    await s.read(); s.pass()
    appendFileSync(file(good), ask(later(), 'Which branch?'))
    await s.read(); s.pass(3)
    expect(s.shown).toEqual(['Which branch?'])
    expect(s.badges).toEqual([0, 1])
  })
})

it('index.ts gives the watch the reported lanes and whose question it is, as here', () => {
  const index = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
  const wired = index.slice(index.indexOf('needsYouWatch = createNeedsYouWatch('), index.indexOf('needsYouWatch.start()'))
  expect(wired).toContain('sessions: transcript?.reportedSessions() ?? []')
  expect(wired).toContain('askedHere: (id) => transcript?.askedHere(id)')
})
