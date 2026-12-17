// THE LANE IS ITS PROCESS (review F1, 2026-12-08; dev/results/in-lane-clear-probe-2026-12-08.md).
//
// `/clear`, `/resume`, `/branch` and plan approval with "clear context" give the same CLI process a
// new session id and write no `continued-in`. Found by id, the lane was lost: no descriptor, so the
// write gate held it for good and no prompt was seen. Found by its pty's pid, it is not.
import { describe, it, expect, afterAll, vi } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, appendFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BusSession } from './session-bus'
import { createSubmitWriter } from './write-gate'

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-follow-process-test-'))
process.env.HOME = SANDBOX
process.env.OPERATOR_DIR = join(SANDBOX, 'operator-home')
const { Transcript, Track, UNSENT_MAX_AGE_MS } = await import('./transcript')
const { SentPositions } = await import('./sent-positions')

const LAUNCH = '7a1c0000-0000-4000-8000-000000000001'
const CLEARED = '7a1c0000-0000-4000-8000-000000000002'
const dir = join(SANDBOX, '.claude', 'projects', '-Users-dev-thing')
mkdirSync(dir, { recursive: true })
const fileOf = (id: string) => join(dir, `${id}.jsonl`)
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))

const rec = (sessionId: string, o: Record<string, unknown>) => JSON.stringify({ sessionId, ...o }) + '\n'
const prompt = (id: string, text: string, ts: string) => rec(id, { type: 'user', timestamp: ts, message: { role: 'user', content: text } })
const say = (id: string, text: string, ts: string, o: Record<string, unknown> = {}) => rec(id, {
  type: 'assistant', timestamp: ts, ...o,
  message: { id: `msg_${ts}_${text.length}`, role: 'assistant', model: 'claude-x', stop_reason: 'end_turn', content: [{ type: 'text', text }] },
})
const sendCall = (id: string, useId: string, to: string, ts: string) => rec(id, {
  type: 'assistant', timestamp: ts,
  message: { id: `msg_send_${useId}`, role: 'assistant', model: 'claude-x', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: useId, name: 'SendMessage', input: { to, message: 'hi' } }] },
})
const sendResult = (id: string, useId: string, ts: string) => rec(id, {
  type: 'user', timestamp: ts, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: useId, content: 'Message sent' }] },
})
const usageLimit = (id: string, ts: string) => rec(id, {
  type: 'assistant', timestamp: ts, isApiErrorMessage: true, error: 'rate_limit',
  message: { id: `msg_limit_${ts}`, role: 'assistant', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'You have hit your limit' }] },
})
const turnEnd = (id: string, ts: string) => rec(id, { type: 'system', subtype: 'turn_duration', timestamp: ts, durationMs: 1000 })
const iso = (ms: number) => new Date(ms).toISOString()

const PTY = 4100
const desc = (o: Partial<BusSession>): BusSession => ({
  pid: PTY, sessionId: LAUNCH, socketPath: `/tmp/cc-socks/${o.pid ?? PTY}.sock`, status: 'idle', startedAt: Date.now(), kind: 'interactive', ...o,
})

function lane(terminalId: string) {
  writeFileSync(fileOf(LAUNCH), prompt(LAUNCH, 'first prompt', '2026-12-08T10:00:00.000Z'))
  const t = new Transcript()
  t.ptyPidOf = (id) => (id === terminalId ? PTY : undefined)
  t.register(terminalId, { claudeSessionId: LAUNCH, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340' })
  return t
}
const tick = (t: InstanceType<typeof Transcript>, all: BusSession[]) =>
  t.tick({ isAlive: () => true, isActive: () => false, busDescriptors: async () => all })

describe('identity by process', () => {
  it('after /clear the pty\'s descriptor is still the lane\'s, and its prompt is seen', async () => {
    const t = lane('t0')
    await tick(t, [desc({ sessionId: CLEARED, status: 'waiting', waitingFor: 'permission prompt' })])
    expect(t.sessions()[0].phase).toBe('approval')
    expect(t.gateLane('t0')?.ptyPid).toBe(PTY)
  })

  it('another process on the lane\'s id, a background one, is not the lane', async () => {
    const t = lane('t1')
    await tick(t, [desc({ pid: 4200, kind: 'bg', status: 'waiting', waitingFor: 'permission prompt' })])
    expect(t.sessions()[0].phase).not.toBe('approval')
    expect(t.sessions()[0].startupScreen).toBeFalsy()
  })

  it('a kind it does not know still finds the lane; no startup-screen mark (review D2)', async () => {
    const t = lane('t3')
    await tick(t, [desc({ kind: 'some-future-kind', status: 'waiting', waitingFor: 'permission prompt' })])
    expect(t.sessions()[0].phase).toBe('approval')
    const byId = lane('t4')
    byId.ptyPidOf = () => undefined
    await tick(byId, [desc({ pid: 4500, kind: 'some-future-kind', status: 'waiting', waitingFor: 'input needed' })])
    expect(byId.sessions()[0].phase).toBe('asking')
    expect(byId.sessions()[0].startupScreen).toBeFalsy()
  })

  it('a match by id on a pid that is not the pty\'s is pinned, for the gate too', async () => {
    const t = lane('t2')
    const startedAt = Date.now()
    await tick(t, [desc({ pid: 4300, startedAt })])
    expect(t.gateLane('t2')?.pinned).toEqual({ pid: 4300, startedAt })
    // Its /clear is still followed; a new process on the launch id is not.
    await tick(t, [desc({ pid: 4300, startedAt, sessionId: CLEARED, status: 'waiting', waitingFor: 'input needed' }), desc({ pid: 4400, status: 'idle' })])
    expect(t.sessions()[0].phase).toBe('asking')
  })
})

const EARLIER = '7a1c0000-0000-4000-8000-000000000003'
const CLEARED_2 = '7a1c0000-0000-4000-8000-000000000004'

/** Everything a lane's transcript makes main announce, recorded. */
function events(t: InstanceType<typeof Transcript>) {
  const e = { dispatch: [] as string[], reply: [] as string[], delivery: [] as string[], prompt: [] as string[] }
  t.on('dispatch', (d) => e.dispatch.push((d as { task: string }).task))
  t.on('reply', (r) => e.reply.push((r as { text: string }).text))
  t.on('delivery', (d) => e.delivery.push((d as { to: string }).to))
  t.on('prompt', (p) => e.prompt.push((p as { at: string }).at))
  return e
}
const texts = (t: InstanceType<typeof Transcript>) => (t.sessions()[0].messages as Array<{ text: string }>).map((m) => m.text)

describe('adoption: the tailer follows the process to its new id', () => {
  it('after /clear it reads the new file once it exists, and its first prompt is a new one', async () => {
    const t = lane('a0')
    const e = events(t)
    await tick(t, [desc({ sessionId: LAUNCH })])
    await tick(t, [desc({ sessionId: CLEARED })]) // read: the process is on another id
    await tick(t, [desc({ sessionId: CLEARED })]) // switched; the file is not written yet
    expect(t.gateLane('a0')?.sessionIds).toEqual([CLEARED, LAUNCH])
    expect(texts(t)).toEqual([])

    const at = iso(Date.now())
    writeFileSync(fileOf(CLEARED), prompt(CLEARED, 'after clear', at))
    await tick(t, [desc({ sessionId: CLEARED })])
    expect(texts(t)).toEqual(['after clear'])
    expect(e.prompt).toContain(at)
  })

  it('a /resume\'d conversation\'s old records rebuild its state and fire nothing again', async () => {
    const old = Date.now() - 3 * 86_400_000
    writeFileSync(fileOf(EARLIER),
      prompt(EARLIER, 'old work', iso(old))
      + say(EARLIER, 'OPERATOR-DISPATCH [qa] old task\nOPERATOR-REPLY [operator] old reply', iso(old + 1000))
      + sendCall(EARLIER, 'toolu_old', 'operator-a20b--qa', iso(old + 2000))
      + sendResult(EARLIER, 'toolu_old', iso(old + 3000))
      + usageLimit(EARLIER, iso(old + 4000))
      + turnEnd(EARLIER, iso(old + 5000)))
    const t = lane('a1')
    const e = events(t)
    await tick(t, [desc({ sessionId: LAUNCH })])
    const before = { ...e, prompt: [...e.prompt] }
    await tick(t, [desc({ sessionId: EARLIER })])
    await tick(t, [desc({ sessionId: EARLIER })])

    expect(texts(t)).toContain('old work')
    expect(e.dispatch).toEqual([])
    expect(e.reply).toEqual([])
    expect(e.delivery).toEqual([])
    expect(e.prompt).toEqual(before.prompt)
    expect(t.sessions()[0].usageLimitAt).toBeUndefined()

    // Only what is written after the switch counts.
    const now = Date.now()
    appendFileSync(fileOf(EARLIER),
      prompt(EARLIER, 'new work', iso(now))
      + say(EARLIER, 'OPERATOR-DISPATCH [qa] new task\nOPERATOR-REPLY [operator] new reply', iso(now + 1))
      + sendCall(EARLIER, 'toolu_new', 'operator-a20b--qa', iso(now + 2))
      + sendResult(EARLIER, 'toolu_new', iso(now + 3))
      + usageLimit(EARLIER, iso(now + 4)))
    await tick(t, [desc({ sessionId: EARLIER })])
    expect(e.dispatch).toEqual(['new task'])
    expect(e.reply).toEqual(['new reply'])
    expect(e.delivery).toEqual(['operator-a20b--qa'])
    expect(e.prompt.at(-1)).toBe(iso(now))
    expect(t.sessions()[0].usageLimitAt).toBe(iso(now + 4))
  })

  it('back to the launch id (/resume picks it): its records were seen already and stay quiet', async () => {
    const t = lane('a2')
    const e = events(t)
    appendFileSync(fileOf(LAUNCH), say(LAUNCH, 'OPERATOR-DISPATCH [qa] launch task', iso(Date.now() - 60_000)))
    await tick(t, [desc({ sessionId: LAUNCH })])
    expect(e.dispatch).toEqual(['launch task'])
    const prompts = e.prompt.length

    await tick(t, [desc({ sessionId: CLEARED_2 })])
    await tick(t, [desc({ sessionId: CLEARED_2 })])
    expect(t.gateLane('a2')?.sessionIds[0]).toBe(CLEARED_2)
    await tick(t, [desc({ sessionId: LAUNCH })])
    await tick(t, [desc({ sessionId: LAUNCH })])
    expect(t.gateLane('a2')?.sessionIds).toEqual([LAUNCH])
    expect(texts(t)).toContain('first prompt')
    expect(e.dispatch).toEqual(['launch task'])
    expect(e.prompt).toHaveLength(prompts)

    appendFileSync(fileOf(LAUNCH), say(LAUNCH, 'OPERATOR-DISPATCH [qa] after return', iso(Date.now())))
    await tick(t, [desc({ sessionId: LAUNCH })])
    expect(e.dispatch).toEqual(['launch task', 'after return'])
  })

  it('a /branch copy is old even with a fresh timestamp: it carries forkedFrom', async () => {
    const t = lane('a3')
    const e = events(t)
    await tick(t, [desc({ sessionId: LAUNCH })])
    await tick(t, [desc({ sessionId: CLEARED })])
    writeFileSync(fileOf(CLEARED), say(CLEARED, 'OPERATOR-DISPATCH [qa] copied', iso(Date.now()), { forkedFrom: { sessionId: LAUNCH, messageUuid: 'x' } }))
    await tick(t, [desc({ sessionId: CLEARED })])
    expect(texts(t)).toContain('OPERATOR-DISPATCH [qa] copied')
    expect(e.dispatch).toEqual([])
  })

  it('a message submitted just before the switch: its prompt reaches a session update before the reset', async () => {
    const t = lane('a4')
    const updates: string[][] = []
    t.on('sessions', (ss) => updates.push(((ss as Array<{ messages: Array<{ text: string; timestamp?: string }> }>)[0].messages).map((m) => m.text)))
    await tick(t, [desc({ sessionId: LAUNCH })])
    const submittedAt = Date.now()
    await tick(t, [desc({ sessionId: CLEARED })]) // the process moved on...
    appendFileSync(fileOf(LAUNCH), prompt(LAUNCH, 'the submitted message', iso(submittedAt + 50))) // ...after the old file took the prompt
    await tick(t, [desc({ sessionId: CLEARED })])
    expect(updates.at(-1)).toContain('the submitted message')
    await tick(t, [desc({ sessionId: CLEARED })])
    expect(t.gateLane('a4')?.sessionIds[0]).toBe(CLEARED)
  })

  it('an old turn with the same text in the adopted file is not proof of delivery', async () => {
    const old = Date.now() - 86_400_000
    writeFileSync(fileOf(EARLIER), prompt(EARLIER, 'same words', iso(old)))
    const t = lane('a5')
    const e = events(t)
    await tick(t, [desc({ sessionId: LAUNCH })])
    const submittedAt = Date.now()
    await tick(t, [desc({ sessionId: EARLIER })])
    await tick(t, [desc({ sessionId: EARLIER })])
    // The renderer confirms from prompts at or after the submission (delivery-confirm `promptsSince`,
    // 2 s slack). The old turn is in the messages with its own timestamp, and no prompt event fired.
    const msgs = t.sessions()[0].messages as Array<{ kind: string; text: string; timestamp: string }>
    const since = msgs.filter((m) => m.kind === 'user' && Date.parse(m.timestamp) >= submittedAt - 2000).map((m) => m.text)
    expect(msgs.map((m) => m.text)).toContain('same words')
    expect(since).toEqual([])
    expect(e.prompt.filter((at) => Date.parse(at) >= submittedAt - 2000)).toEqual([])
  })
})

describe('the resume target (review F1)', () => {
  it('the adopted id is what a suspend, restart or crash resume opens; the launch id stays the key', async () => {
    const t = lane('r0')
    await tick(t, [desc({ sessionId: LAUNCH })])
    expect(t.sessions()[0].resumeId).toBeUndefined()
    await tick(t, [desc({ sessionId: CLEARED })])
    await tick(t, [desc({ sessionId: CLEARED })])
    expect(t.sessions()[0].id).toBe(LAUNCH)
    expect(t.sessions()[0].resumeId).toBe(CLEARED)
    expect(t.resumeTarget('r0')).toBe(CLEARED)
    expect(t.identity('r0')?.claudeSessionId).toBe(LAUNCH)
    // Back on the launch id: nothing else to resume.
    await tick(t, [desc({ sessionId: LAUNCH })])
    await tick(t, [desc({ sessionId: LAUNCH })])
    expect(t.resumeTarget('r0')).toBeUndefined()
  })

  it('a lane woken into the post-/clear conversation reads it, keeps its key, and fires nothing old', async () => {
    const before = Date.now() - 60_000
    const WOKEN = '7a1c0000-0000-4000-8000-000000000005'
    writeFileSync(fileOf(WOKEN), prompt(WOKEN, 'after clear, before suspend', iso(before))
      + say(WOKEN, 'OPERATOR-DISPATCH [qa] sent before the suspend', iso(before + 1000)))
    const t = new Transcript()
    t.ptyPidOf = () => PTY
    t.register('r1', { claudeSessionId: LAUNCH, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340', resumeInto: WOKEN })
    const e = events(t)
    await tick(t, [desc({ sessionId: WOKEN })])
    expect(texts(t)).toEqual(['after clear, before suspend', 'OPERATOR-DISPATCH [qa] sent before the suspend'])
    expect(t.sessions()[0].id).toBe(LAUNCH)
    expect(t.sessions()[0].resumeId).toBe(WOKEN)
    expect(t.gateLane('r1')?.sessionIds).toEqual([WOKEN, LAUNCH])
    expect(e.dispatch).toEqual([])
    expect(e.prompt).toEqual([])
  })

  it('a lane resumed on its launch id re-emits nothing from before its spawn (review #4208 L2)', async () => {
    const old = Date.now() - 60_000
    const RESUMED = '7a1c0000-0000-4000-8000-000000000007'
    writeFileSync(fileOf(RESUMED),
      prompt(RESUMED, 'work before the suspend', iso(old))
      + say(RESUMED, 'OPERATOR-DISPATCH [qa] old task\nOPERATOR-REPLY [operator] old reply', iso(old + 1000))
      + sendCall(RESUMED, 'toolu_before', 'operator-a20b--qa', iso(old + 2000))
      + sendResult(RESUMED, 'toolu_before', iso(old + 3000))
      + usageLimit(RESUMED, iso(old + 4000))
      + turnEnd(RESUMED, iso(old + 5000)))
    const t = new Transcript()
    t.ptyPidOf = () => PTY
    t.register('r3', { claudeSessionId: RESUMED, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340', resumed: true })
    const e = events(t)
    await tick(t, [desc({ sessionId: RESUMED })])
    await tick(t, [desc({ sessionId: RESUMED })])
    // The history is read: the old turn is in the messages.
    expect(texts(t)).toContain('work before the suspend')
    expect(t.sessions()[0].id).toBe(RESUMED)
    expect(t.sessions()[0].resumeId).toBeUndefined()
    expect(e).toEqual({ dispatch: [], reply: [], delivery: [], prompt: [] })
    expect(t.sessions()[0].usageLimitAt).toBeUndefined()

    // What the resumed process writes fires as usual.
    const now = Date.now()
    appendFileSync(fileOf(RESUMED),
      prompt(RESUMED, 'new work', iso(now))
      + say(RESUMED, 'OPERATOR-DISPATCH [qa] new task\nOPERATOR-REPLY [operator] new reply', iso(now + 1))
      + sendCall(RESUMED, 'toolu_after', 'operator-a20b--qa', iso(now + 2))
      + sendResult(RESUMED, 'toolu_after', iso(now + 3)))
    await tick(t, [desc({ sessionId: RESUMED })])
    expect(e.dispatch).toEqual(['new task'])
    expect(e.reply).toEqual(['new reply'])
    expect(e.delivery).toEqual(['operator-a20b--qa'])
    expect(e.prompt).toEqual([iso(now)])
  })

  // REVIEW #4211 L-a: with the spawn time as the boundary, what the previous run wrote and never sent
  // (a directive in the second before a quit, or one a broken read never reached) was dropped for good.
  it('a relaunch sends once what the last run read and never sent, and nothing it sent (review #4211 L-a)', async () => {
    const store = join(SANDBOX, 'operator-home', 'transcript-sent-la.json')
    const S = '7a1c0000-0000-4000-8000-000000000009'
    const old = Date.now() - 60_000
    writeFileSync(fileOf(S), prompt(S, 'first', iso(old)) + say(S, 'OPERATOR-DISPATCH [qa] sent by the last run', iso(old + 1000)))
    const run1 = new Transcript(new SentPositions(store))
    run1.ptyPidOf = () => PTY
    run1.register('l1', { claudeSessionId: S, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340' })
    const e1 = events(run1)
    await tick(run1, [desc({ sessionId: S })])
    expect(e1.dispatch).toEqual(['sent by the last run'])

    // Written after that tick, before the quit: the last run never read it.
    appendFileSync(fileOf(S),
      say(S, 'OPERATOR-DISPATCH [qa] never sent\nOPERATOR-REPLY [operator] reply never sent', iso(old + 2000))
      + usageLimit(S, iso(old + 3000)))

    // The relaunch: a new store read from the same file, the lane resumed on its launch id.
    const run2 = new Transcript(new SentPositions(store))
    run2.ptyPidOf = () => PTY
    run2.register('l2', { claudeSessionId: S, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340', resumed: true })
    const e2 = events(run2)
    await tick(run2, [desc({ sessionId: S })])
    await tick(run2, [desc({ sessionId: S })])
    expect(e2).toEqual({ dispatch: ['never sent'], reply: ['reply never sent'], delivery: [], prompt: [] })
    // The old process's usage limit is still not this one's: ending it cancelled the wait.
    expect(run2.sessions()[0].usageLimitAt).toBeUndefined()

    // Another relaunch: everything was sent by now.
    const run3 = new Transcript(new SentPositions(store))
    run3.ptyPidOf = () => PTY
    run3.register('l3', { claudeSessionId: S, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340', resumed: true })
    const e3 = events(run3)
    await tick(run3, [desc({ sessionId: S })])
    await tick(run3, [desc({ sessionId: S })])
    expect(e3).toEqual({ dispatch: [], reply: [], delivery: [], prompt: [] })
  })

  // REVIEW #4215 M1 (probe P2): past the stored position, a record of any age fired. A conversation
  // continued outside Operator (`claude -c`) or by another instance leaves such records.
  it('past the stored position, only what was written within the limit before the spawn is sent; the rest is reported (review #4215 P2)', async () => {
    const store = join(SANDBOX, 'operator-home', 'transcript-sent-p2.json')
    const S = '7a1c0000-0000-4000-8000-00000000000b'
    const now = Date.now()
    const days5 = now - 5 * 86_400_000
    writeFileSync(fileOf(S), prompt(S, 'first', iso(now - 7 * 86_400_000)) + say(S, 'OPERATOR-DISPATCH [qa] sent by the last run', iso(now - 7 * 86_400_000 + 1000)))
    const run1 = new Transcript(new SentPositions(store))
    run1.ptyPidOf = () => PTY
    run1.register('p2a', { claudeSessionId: S, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340' })
    const e1 = events(run1)
    await tick(run1, [desc({ sessionId: S })])
    expect(e1.dispatch).toEqual(['sent by the last run'])

    // Written where no run of Operator read them: five days ago, ten minutes ago, and with no timestamp.
    appendFileSync(fileOf(S),
      prompt(S, 'outside Operator', iso(days5))
      + say(S, 'OPERATOR-DISPATCH [code] five days old\nOPERATOR-REPLY [operator] five days old', iso(days5 + 1000))
      + say(S, 'OPERATOR-DISPATCH [qa] ten minutes old', iso(now - 10 * 60_000))
      + JSON.stringify({ sessionId: S, type: 'assistant', message: { id: 'msg_nots', role: 'assistant', model: 'claude-x', stop_reason: 'end_turn', content: [{ type: 'text', text: 'OPERATOR-DISPATCH [qa] no timestamp' }] } }) + '\n')

    const run2 = new Transcript(new SentPositions(store))
    run2.ptyPidOf = () => PTY
    run2.register('p2b', { claudeSessionId: S, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340', resumed: true })
    const e2 = events(run2)
    const skipped: Array<{ kind: string; to: string; text: string; ageMs?: number; limitMs: number; projectId: string }> = []
    run2.on('skipped', (k) => skipped.push(k))
    await tick(run2, [desc({ sessionId: S })])
    await tick(run2, [desc({ sessionId: S })])
    expect(e2).toEqual({ dispatch: ['ten minutes old'], reply: [], delivery: [], prompt: [] })
    expect(skipped.map((k) => [k.kind, k.to, k.text])).toEqual([
      ['dispatch', 'code', 'five days old'],
      ['reply', 'operator', 'five days old'],
      ['dispatch', 'qa', 'no timestamp'],
    ])
    expect(Math.round((skipped[0].ageMs ?? 0) / 86_400_000)).toBe(5)
    expect(skipped[2].ageMs).toBeUndefined()
    expect(skipped.every((k) => k.limitMs === UNSENT_MAX_AGE_MS && k.projectId === 'p1')).toBe(true)

    // Reported once: a later resume finds them before the stored position.
    const run3 = new Transcript(new SentPositions(store))
    run3.ptyPidOf = () => PTY
    run3.register('p2c', { claudeSessionId: S, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340', resumed: true })
    const again: unknown[] = []
    run3.on('skipped', (k) => again.push(k))
    const e3 = events(run3)
    await tick(run3, [desc({ sessionId: S })])
    await tick(run3, [desc({ sessionId: S })])
    expect(again).toEqual([])
    expect(e3.dispatch).toEqual([])
  })

  // REVIEW #4215 L1 (probe P1): a restart in place registers the new track before the tick that finds
  // the old one dead. That tick sends what the old track read last and stores a newer position, and the
  // new track, holding the position from its registration, sent the same records again.
  it('a restart in place sends the records between the last tick and the restart once (review #4215 P1)', async () => {
    const S = '7a1c0000-0000-4000-8000-00000000000c'
    writeFileSync(fileOf(S), prompt(S, 'p', iso(Date.now() - 60_000)) + say(S, 'OPERATOR-DISPATCH [qa] one', iso(Date.now() - 59_000)))
    const t = new Transcript(new SentPositions(null))
    t.ptyPidOf = () => PTY
    const e = events(t)
    const dead = new Set<string>()
    const tickAll = () => t.tick({ isAlive: (id) => !dead.has(id), isActive: () => false, busDescriptors: async () => [desc({ sessionId: S })] })
    t.register('old', { claudeSessionId: S, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340' })
    await tickAll()
    appendFileSync(fileOf(S), say(S, 'OPERATOR-DISPATCH [qa] gap', iso(Date.now() - 5_000)))
    // restartLane: the pty is killed and its replacement spawned at once, resumed on the same id.
    t.register('new', { claudeSessionId: S, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340', resumed: true })
    dead.add('old')
    await tickAll()
    await tickAll()
    expect(e.dispatch).toEqual(['one', 'gap'])
  })

  it('a track that sends a record another track on the same conversation already sent drops it (review #4215 L1)', async () => {
    const S = '7a1c0000-0000-4000-8000-00000000000d'
    writeFileSync(fileOf(S), prompt(S, 'p', iso(Date.now() - 60_000)) + say(S, 'OPERATOR-DISPATCH [qa] one', iso(Date.now() - 59_000)))
    const t = new Transcript(new SentPositions(null))
    t.ptyPidOf = () => PTY
    const e = events(t)
    const tickAll = () => t.tick({ isAlive: () => true, isActive: () => false, busDescriptors: async () => [desc({ sessionId: S })] })
    t.register('old', { claudeSessionId: S, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340' })
    await tickAll()
    appendFileSync(fileOf(S), say(S, 'OPERATOR-DISPATCH [qa] gap', iso(Date.now() - 5_000)))
    t.register('new', { claudeSessionId: S, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340', resumed: true })
    // The old track's read fails this tick, so the new one reads the gap first and sends it.
    const poll = Track.prototype.poll
    const spy = vi.spyOn(Track.prototype, 'poll').mockImplementation(function (this: InstanceType<typeof Track>) {
      return this.terminalId === 'old' ? Promise.reject(new Error('busy disk')) : poll.call(this)
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await tickAll()
    spy.mockRestore()
    expect(e.dispatch).toEqual(['one', 'gap'])
    // The old track reads the gap now; it was sent, so it is dropped.
    await tickAll()
    expect(e.dispatch).toEqual(['one', 'gap'])
    vi.restoreAllMocks()
  })

  // REVIEW #4215 L2 (probe P3): the read that crosses a `continued-in` move stored no position, and
  // the moved file's position was written under the moved id and never read, so a resume sent the
  // last directive before the move and every one after it again.
  it('a resume after a continued-in move sends nothing either file already sent (review #4215 P3)', async () => {
    const store = join(SANDBOX, 'operator-home', 'transcript-sent-p3.json')
    const A = '7a1c0000-0000-4000-8000-00000000000e'
    const B = '7a1c0000-0000-4000-8000-00000000000f'
    const now = Date.now()
    writeFileSync(fileOf(A), prompt(A, 'p', iso(now - 120_000)) + say(A, 'OPERATOR-DISPATCH [qa] d0', iso(now - 110_000)))
    const run1 = new Transcript(new SentPositions(store))
    const opts = { isAlive: () => true, isActive: () => false }
    run1.register('m1', { claudeSessionId: A, cwd: '/Users/dev/thing', projectId: 'p1' })
    const e1 = events(run1)
    await run1.tick(opts)
    appendFileSync(fileOf(A), say(A, 'OPERATOR-DISPATCH [qa] d1 just before the move', iso(now - 40_000))
      + rec(A, { type: 'continued-in', timestamp: iso(now - 30_000), continuedInSessionId: B }))
    // The moved file opens with a copy of the history under the new id.
    writeFileSync(fileOf(B), prompt(B, 'p', iso(now - 120_000)) + say(B, 'OPERATOR-DISPATCH [qa] d2 in the moved file', iso(now - 20_000)))
    await run1.tick(opts)
    await run1.tick(opts)
    expect(e1.dispatch).toEqual(['d0', 'd1 just before the move', 'd2 in the moved file'])

    // A restart resumes the launch id (a move is not an adoption).
    const run2 = new Transcript(new SentPositions(store))
    run2.register('m2', { claudeSessionId: A, cwd: '/Users/dev/thing', projectId: 'p1', resumed: true })
    const e2 = events(run2)
    await run2.tick(opts)
    await run2.tick(opts)
    await run2.tick(opts)
    expect(run2.gateLane('m2')?.sessionIds[0]).toBe(B)
    expect(e2.dispatch).toEqual([])
  })

  // REVIEW #4218 L1 (probe Q4): with no stored position for the moved file, its window started at the
  // move's time, so a resume sent everything after an old move, however old.
  it('a resume across an old continued-in move with no stored position sends nothing from before the spawn (review #4218 Q4)', async () => {
    const A = '7a1c0000-0000-4000-8000-000000000010'
    const B = '7a1c0000-0000-4000-8000-000000000011'
    const days5 = Date.now() - 5 * 86_400_000
    writeFileSync(fileOf(A), prompt(A, 'p', iso(days5)) + rec(A, { type: 'continued-in', timestamp: iso(days5 + 1000), continuedInSessionId: B }))
    writeFileSync(fileOf(B), prompt(B, 'p', iso(days5)) + say(B, 'OPERATOR-DISPATCH [qa] five days old, after the move', iso(days5 + 2000)))
    const t = new Transcript(new SentPositions(null))
    t.register('q4', { claudeSessionId: A, cwd: '/Users/dev/thing', projectId: 'p1', resumed: true })
    const e = events(t)
    const opts = { isAlive: () => true, isActive: () => false }
    await t.tick(opts)
    await t.tick(opts)
    await t.tick(opts)
    expect(t.gateLane('q4')?.sessionIds[0]).toBe(B)
    expect(e.dispatch).toEqual([])

    // What the resumed process writes in the moved file still fires.
    appendFileSync(fileOf(B), say(B, 'OPERATOR-DISPATCH [qa] new', iso(Date.now() + 10)))
    await t.tick(opts)
    expect(e.dispatch).toEqual(['new'])
  })

  // REVIEW #4218 L2 (probe Q5): after a file was truncated or rewritten under the same path, every new
  // record below the old stored offset was dropped at emit as already sent.
  it('a transcript rewritten shorter under the same path sends its new records (review #4218 Q5)', async () => {
    const S = '7a1c0000-0000-4000-8000-000000000012'
    const store = new SentPositions(null)
    writeFileSync(fileOf(S), prompt(S, 'p', iso(Date.now() - 60_000)) + say(S, `OPERATOR-DISPATCH [qa] long ${'x'.repeat(4000)}`, iso(Date.now() - 59_000)))
    const t = new Transcript(store)
    t.register('q5', { claudeSessionId: S, cwd: '/Users/dev/thing', projectId: 'p1' })
    const e = events(t)
    const opts = { isAlive: () => true, isActive: () => false }
    await t.tick(opts)
    expect(e.dispatch).toHaveLength(1)
    writeFileSync(fileOf(S), say(S, 'OPERATOR-DISPATCH [qa] after the rewrite', iso(Date.now())))
    await t.tick(opts)
    expect(e.dispatch.slice(1)).toEqual(['after the rewrite'])
    expect(store.get(S)?.offset).toBe(statSync(fileOf(S)).size)
  })

  it('a stored position past the end of the file is not this file\'s: the spawn time is the boundary', async () => {
    const store = join(SANDBOX, 'operator-home', 'transcript-sent-lb.json')
    const S = '7a1c0000-0000-4000-8000-00000000000a'
    writeFileSync(fileOf(S), prompt(S, 'p', iso(Date.now() - 60_000)) + say(S, 'OPERATOR-DISPATCH [qa] old', iso(Date.now() - 59_000)))
    new SentPositions(store).set(S, fileOf(S), 1_000_000)
    const t = new Transcript(new SentPositions(store))
    t.ptyPidOf = () => PTY
    t.register('l4', { claudeSessionId: S, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340', resumed: true })
    const e = events(t)
    await tick(t, [desc({ sessionId: S })])
    await tick(t, [desc({ sessionId: S })])
    expect(e.dispatch).toEqual([])
  })

  it('without `resumed` the same file is a new lane\'s and its records fire (the window is only for a resume)', async () => {
    const old = Date.now() - 60_000
    const FRESH = '7a1c0000-0000-4000-8000-000000000008'
    writeFileSync(fileOf(FRESH), prompt(FRESH, 'p', iso(old)) + say(FRESH, 'OPERATOR-DISPATCH [qa] task', iso(old + 1000)))
    const t = new Transcript()
    t.ptyPidOf = () => PTY
    t.register('r4', { claudeSessionId: FRESH, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340' })
    const e = events(t)
    await tick(t, [desc({ sessionId: FRESH })])
    expect(e.dispatch).toEqual(['task'])
  })

  it('a continued-in move (a background session) is not a resume target', async () => {
    const MOVED = '7a1c0000-0000-4000-8000-000000000006'
    writeFileSync(fileOf(LAUNCH), prompt(LAUNCH, 'p', iso(Date.now() - 5000))
      + rec(LAUNCH, { type: 'continued-in', timestamp: iso(Date.now() - 4000), continuedInSessionId: MOVED }))
    const t = new Transcript()
    t.register('r2', { claudeSessionId: LAUNCH, cwd: '/Users/dev/thing', projectId: 'p1' })
    await t.tick({ isAlive: () => true, isActive: () => false })
    await t.tick({ isAlive: () => true, isActive: () => false })
    expect(t.gateLane('r2')?.sessionIds[0]).toBe(MOVED)
    expect(t.resumeTarget('r2')).toBeUndefined()
  })
})

describe('a pin is not for good (review D4)', () => {
  it('the tick drops a pin whose process died and finds the lane by its pty again', async () => {
    const t = lane('p0')
    // The pty's own descriptor is not there (a shell that did not exec, say): the match by id pins 4600.
    const startedAt = Date.now()
    await tick(t, [desc({ pid: 4600, startedAt })])
    expect(t.gateLane('p0')?.pinned).toEqual({ pid: 4600, startedAt })
    t.pidAlive = (pid) => pid !== 4600
    await tick(t, [desc({ status: 'waiting', waitingFor: 'permission prompt' })])
    expect(t.gateLane('p0')?.pinned).toBeUndefined()
    expect(t.sessions()[0].phase).toBe('approval')
  })
})

// REVIEW D1: `/resume` in one lane can pick the conversation another live lane is in (lanes in one
// checkout share a cwd, so `/resume` lists each other's conversations).
describe('a conversation another live lane follows is not adopted (review D1)', () => {
  const COORD = '7a1c0000-0000-4000-8000-0000000000c0'
  const REVIEW = '7a1c0000-0000-4000-8000-0000000000e0'
  const C_PID = 5100
  const R_PID = 5200

  function twoLanes() {
    writeFileSync(fileOf(COORD), prompt(COORD, 'coordinator work', iso(Date.now() - 60_000)))
    writeFileSync(fileOf(REVIEW), prompt(REVIEW, 'review work', iso(Date.now() - 60_000)))
    const t = new Transcript()
    t.ptyPidOf = (id) => (id === 'coord' ? C_PID : id === 'review' ? R_PID : undefined)
    t.register('coord', { claudeSessionId: COORD, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340' })
    t.register('review', { claudeSessionId: REVIEW, cwd: '/Users/dev/thing', projectId: 'p1', claudeVersion: '2.1.340' })
    const dispatched: Array<[string, string]> = []
    t.on('dispatch', (d) => { const x = d as { terminalId: string; task: string }; dispatched.push([x.terminalId, x.task]) })
    const reviewSession = () => t.sessions().find((s) => s.terminalId === 'review')!
    return { t, dispatched, reviewSession }
  }
  const coordDesc = () => desc({ pid: C_PID, sessionId: COORD })

  it('stays on its own file, emits none of the other lane\'s directives, and keeps no resume target', async () => {
    const { t, dispatched, reviewSession } = twoLanes()
    await tick(t, [coordDesc(), desc({ pid: R_PID, sessionId: REVIEW })])
    await tick(t, [coordDesc(), desc({ pid: R_PID, sessionId: COORD })]) // Review ran /resume, picked the coordinator's
    await tick(t, [coordDesc(), desc({ pid: R_PID, sessionId: COORD })])
    expect(t.gateLane('review')?.sessionIds).toEqual([REVIEW])
    expect(t.gateLane('review')?.sharedConversation).toBe(true)
    expect(reviewSession().sharedConversation).toBe(true)
    expect(reviewSession().resumeId).toBeUndefined()
    expect(t.resumeTarget('review')).toBeUndefined()

    appendFileSync(fileOf(COORD), say(COORD, 'OPERATOR-DISPATCH [qa] from the coordinator', iso(Date.now())))
    await tick(t, [coordDesc(), desc({ pid: R_PID, sessionId: COORD })])
    expect(dispatched).toEqual([['coord', 'from the coordinator']])
    expect((reviewSession().messages as Array<{ text: string }>).map((m) => m.text)).toEqual(['review work'])
  })

  it('main holds Operator\'s writes to it, from the first write after the switch', async () => {
    const { t } = twoLanes()
    await tick(t, [coordDesc(), desc({ pid: R_PID, sessionId: REVIEW })])
    // No tick since the /resume: the gate's own read finds it.
    const w = createSubmitWriter({
      isAlive: () => true, write: () => { throw new Error('written') },
      gateLane: (id) => t.gateLane(id),
      noteGateRead: (id, b, pin, unpin) => t.noteGateRead(id, b, pin, unpin),
      read: () => ({ bus: desc({ pid: R_PID, sessionId: COORD }) }),
      log: () => {},
    })
    expect(w('review', 'hello\r')).toEqual({ held: 'shared-conversation' })
  })

  it('back on its own conversation it is free again', async () => {
    const { t, reviewSession } = twoLanes()
    await tick(t, [coordDesc(), desc({ pid: R_PID, sessionId: REVIEW })])
    await tick(t, [coordDesc(), desc({ pid: R_PID, sessionId: COORD })])
    await tick(t, [coordDesc(), desc({ pid: R_PID, sessionId: REVIEW })])
    expect(reviewSession().sharedConversation).toBeUndefined()
    expect(t.gateLane('review')?.sharedConversation).toBeUndefined()
  })

  it('once the other lane has ended it adopts, and what that lane wrote meanwhile stays quiet', async () => {
    const { t, dispatched, reviewSession } = twoLanes()
    await tick(t, [coordDesc(), desc({ pid: R_PID, sessionId: REVIEW })])
    await tick(t, [coordDesc(), desc({ pid: R_PID, sessionId: COORD })])
    appendFileSync(fileOf(COORD), say(COORD, 'OPERATOR-DISPATCH [qa] while shared', iso(Date.now())))
    await tick(t, [coordDesc(), desc({ pid: R_PID, sessionId: COORD })])
    expect(dispatched).toEqual([['coord', 'while shared']])
    await new Promise((r) => setTimeout(r, 5))
    // The coordinator's pty ends.
    const alive = (id: string) => id !== 'coord'
    await t.tick({ isAlive: alive, isActive: () => false, busDescriptors: async () => [desc({ pid: R_PID, sessionId: COORD })] })
    await t.tick({ isAlive: alive, isActive: () => false, busDescriptors: async () => [desc({ pid: R_PID, sessionId: COORD })] })
    await t.tick({ isAlive: alive, isActive: () => false, busDescriptors: async () => [desc({ pid: R_PID, sessionId: COORD })] })
    expect(t.gateLane('review')?.sessionIds[0]).toBe(COORD)
    expect(reviewSession().sharedConversation).toBeUndefined()
    expect(dispatched).toEqual([['coord', 'while shared']])
    appendFileSync(fileOf(COORD), say(COORD, 'OPERATOR-DISPATCH [qa] now review\'s', iso(Date.now() + 10)))
    await t.tick({ isAlive: alive, isActive: () => false, busDescriptors: async () => [desc({ pid: R_PID, sessionId: COORD })] })
    expect(dispatched).toEqual([['coord', 'while shared'], ['review', 'now review\'s']])
  })
})

describe('the drain before a switch is bounded (review D1)', () => {
  it('switches after a few polls although the old file keeps growing', async () => {
    const t = lane('d0')
    await tick(t, [desc({ sessionId: LAUNCH })])
    await tick(t, [desc({ sessionId: CLEARED })])
    let polls = 0
    while (t.gateLane('d0')?.sessionIds[0] !== CLEARED && polls < 20) {
      appendFileSync(fileOf(LAUNCH), say(LAUNCH, `still written ${polls}`, iso(Date.now())))
      await tick(t, [desc({ sessionId: CLEARED })])
      polls++
    }
    expect(t.gateLane('d0')?.sessionIds[0]).toBe(CLEARED)
    expect(polls).toBeLessThanOrEqual(7)
  })
})
