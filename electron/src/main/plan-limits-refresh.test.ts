import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// WHAT A FAILED OR SLOW REFRESH DOES. Measured 2026-12-23: `claude -p '/usage'` took 59 s and 88 s
// on a loaded machine against a 30 s limit, so every fetch failed and each failure replaced the
// figures. `spawn` is replaced here, so a test decides when the CLI answers and with what. Real
// shells, and what the limit does to them, are in plan-limits-limit.test.ts.

type Answer = 'timeout' | Error | null
interface Run { options: { detached?: boolean }; answer: (a: Answer, stdout: string) => void }
const runs: Run[] = []
/** Set to spawn children without streams, as Node does when it cannot create the pipes. */
let noStreams = false
vi.mock('node:child_process', async () => {
  const { EventEmitter } = await import('node:events')
  const stream = () => Object.assign(new EventEmitter(), { setEncoding() { return this }, destroy() {} })
  return {
    spawn: (_file: string, _args: string[], options: Run['options']) => {
      // No pid, so the limit has no process to signal.
      const streams = noStreams ? {} : { stdout: stream(), stderr: stream() }
      const child: InstanceType<typeof EventEmitter> & { stdout?: InstanceType<typeof EventEmitter> } =
        Object.assign(new EventEmitter(), streams, { exitCode: null, signalCode: null })
      runs.push({
        options,
        answer: (a, stdout) => {
          if (stdout) child.stdout?.emit('data', stdout)
          if (a === 'timeout') vi.advanceTimersByTime(120_000)
          else if (a) child.emit('error', a)
          else child.emit('close', 0, null)
        },
      })
      return child
    },
  }
})

const usage = (week: number) => [
  'You are currently using your subscription to power your Claude Code usage',
  '',
  `Current week (all models): ${week}% used · day 2 of 7 · resets Dec 29 at 1am (America/Guayaquil)`,
  'Current week (Fable): 12% used · resets Dec 29 at 1am (America/Guayaquil)',
  '',
  "What's contributing to your usage?",
].join('\n')

const T0 = Date.parse('2026-12-23T18:00:00.000Z')
const MIN = 60_000
let fetchPlanLimits: typeof import('./plan-limits').fetchPlanLimits

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: T0 })
  runs.length = 0
  noStreams = false
  vi.resetModules() // the cache is module state
  ;({ fetchPlanLimits } = await import('./plan-limits'))
})
afterEach(() => { vi.useRealTimers() })

/** Start a fetch that must run the CLI, and answer it. */
async function fetchWith(err: Answer, stdout: string, force = false) {
  const before = runs.length
  const p = fetchPlanLimits(force)
  expect(runs).toHaveLength(before + 1)
  runs[before].answer(err, stdout)
  return p
}

describe('the time limit', () => {
  it('gives the CLI 120 s, in its own process group', async () => {
    let settled = false
    const p = fetchPlanLimits().finally(() => { settled = true })
    expect(runs[0].options.detached).toBe(true)
    await vi.advanceTimersByTimeAsync(119_999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect((await p).note).toContain("didn't answer within 120s")
  })

  it('reports a timeout as one even when the shell printed something first', async () => {
    const r = await fetchWith('timeout', 'Welcome back\n')
    expect(r.note).toContain("didn't answer within 120s")
    expect(r.refreshFailedAt).toBe(new Date().toISOString())
  })
})

describe('a failed refresh after a good one', () => {
  const failures: Array<[string, Answer, string, string]> = [
    ['a timeout', 'timeout', '', "didn't answer within 120s"],
    ['an error', new Error('spawn failed'), '', 'spawn failed'],
    ['an answer without figures', null, 'Could not load usage data', 'Could not load usage data'],
  ]
  for (const [name, err, stdout, reason] of failures) {
    it(`keeps the earlier figures and their time after ${name}`, async () => {
      const first = await fetchWith(null, usage(31))
      vi.setSystemTime(T0 + 10 * MIN)
      const r = await fetchWith(err, stdout)
      const failedAt = new Date() // a timeout has moved the clock by the limit
      expect(r.weekPct).toBe(31)
      expect(r.modelPct).toBe(12)
      expect(r.fetchedAt).toBe(first.fetchedAt)
      expect(r.refreshFailedAt).toBe(failedAt.toISOString())
      const when = failedAt.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      expect(r.note).toContain(`Refresh failed ${when}`)
      expect(r.note).toContain(reason)
    })
  }

  it('keeps them through a second failure, and a good answer then clears the failure', async () => {
    await fetchWith(null, usage(31))
    await fetchWith('timeout', '', true)
    expect((await fetchWith('timeout', '', true)).weekPct).toBe(31)
    const r = await fetchWith(null, usage(40), true)
    expect(r.weekPct).toBe(40)
    expect(r.note).toBeUndefined()
    expect(r.refreshFailedAt).toBeUndefined()
  })
})

describe('a child without streams (no file descriptors left)', () => {
  // `spawn` returns such a child and emits `error` on it afterwards (Review #4940 L1).
  it('settles with a note, and a later fetch can start', async () => {
    noStreams = true
    const r = await fetchWith(new Error('spawn /bin/zsh EMFILE'), '')
    expect(r.note).toBe('`claude -p "/usage"` failed: spawn /bin/zsh EMFILE')
    expect(r.refreshFailedAt).toBe(new Date().toISOString())
    expect(vi.getTimerCount()).toBe(0) // the limit's timer is gone with it

    noStreams = false
    expect((await fetchWith(null, usage(31), true)).weekPct).toBe(31)
  })

  it('settles at the limit if no error arrives', async () => {
    noStreams = true
    expect((await fetchWith('timeout', '')).note).toContain("didn't answer within 120s")
  })
})

describe('how long an answer is served', () => {
  it('serves a good one for 5 minutes', async () => {
    await fetchWith(null, usage(31))
    vi.setSystemTime(T0 + 5 * MIN - 1)
    expect((await fetchPlanLimits()).weekPct).toBe(31)
    expect(runs).toHaveLength(1)
    vi.setSystemTime(T0 + 5 * MIN)
    await fetchWith(null, usage(32))
  })

  it('asks again 2 minutes after a failure', async () => {
    await fetchWith('timeout', '')
    const failedAt = Date.now()
    vi.setSystemTime(failedAt + 2 * MIN - 1)
    await fetchPlanLimits()
    expect(runs).toHaveLength(1)
    vi.setSystemTime(failedAt + 2 * MIN)
    expect((await fetchWith(null, usage(31))).weekPct).toBe(31)
  })

  it('keeps the 5 minutes for an account that has never reported figures', async () => {
    const r = await fetchWith(null, 'You are using API billing')
    expect(r.refreshFailedAt).toBeUndefined()
    vi.setSystemTime(T0 + 5 * MIN - 1)
    await fetchPlanLimits()
    expect(runs).toHaveLength(1)
  })
})

describe('concurrent callers', () => {
  it('share one process, forced or not, and get the same answer', async () => {
    const all = [fetchPlanLimits(), fetchPlanLimits(true), fetchPlanLimits()]
    expect(runs).toHaveLength(1)
    runs[0].answer(null, usage(31))
    expect((await Promise.all(all)).map((r) => r.weekPct)).toEqual([31, 31, 31])
    // The next one after it ends is a new fetch.
    await fetchWith(null, usage(32), true)
  })

  it('get the current figures at once while a forced fetch runs', async () => {
    await fetchWith(null, usage(31))
    const forced = fetchPlanLimits(true)
    expect((await fetchPlanLimits()).weekPct).toBe(31)
    expect(runs).toHaveLength(2)
    runs[1].answer(null, usage(33))
    expect((await forced).weekPct).toBe(33)
  })
})
