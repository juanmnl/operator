// @vitest-environment node
// Nothing here uses a DOM, and jsdom's `URL` is JavaScript: most of the time went there.
import { describe, it, expect, beforeEach } from 'vitest'
import { createLaneLinksCollector, NOTIFY_MS, QUEUE_MAX_CHARS, QUIET_MS, SLICE_MS, type CollectorApi, type LaneLinksCollector } from './lane-links-collector'

// The collector with a clock and a scheduler the test drives: what is deferred runs only when
// the test says so, which is how "off the write path" is checked.

let clock: number
let timers: { at: number; fn: () => void }[]
let send: (id: string, data: string) => void
let kept: Record<string, { data: string; trimmed: boolean } | null>
let keptReads: string[]
let c: LaneLinksCollector
let stop: () => void

const b64 = (s: string) => btoa(s)
/** Run what is due until nothing is, moving the clock to each timer. */
const runAll = async () => {
  for (let guard = 0; guard < 100_000; guard++) {
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    if (!timers.length) { await new Promise((r) => setTimeout(r, 0)); if (!timers.length) return }
    timers.sort((a, b) => a.at - b.at)
    const t = timers.shift()!
    clock = Math.max(clock, t.at)
    t.fn()
  }
  throw new Error('timers never settled')
}
const keys = (lane: string) => c.view(lane).items.map((i) => i.key)

beforeEach(() => {
  clock = 1_000_000
  timers = []
  kept = {}
  keptReads = []
  const api: CollectorApi = {
    onTerminalData: (cb) => { send = cb; return () => { send = () => {} } },
    terminalKeptOutput: async (id) => { keptReads.push(id); return kept[id] ?? null },
  }
  c = createLaneLinksCollector({ now: () => clock, defer: (fn, ms) => { timers.push({ at: clock + ms, fn }) }, cols: () => 80, elapsed: () => 0 })
  stop = c.start(api)
})

describe('collecting from output as it arrives', () => {
  it('does no reading in the output handler: the text is queued and read in a later turn', async () => {
    c.setLanes([{ key: 'a', terminalId: 't1', cwd: '/w/a' }])
    await runAll()
    send('t1', 'see https://example.com/one\n')
    expect(keys('a')).toEqual([])
    expect(timers.length).toBeGreaterThan(0)
    await runAll()
    expect(keys('a')).toEqual(['url:https://example.com/one'])
  })

  it('keeps each lane its own list, by the lane key, and ignores terminals that are not lanes', async () => {
    c.setLanes([{ key: 'a', terminalId: 't1', cwd: '/w/a' }, { key: 'b', terminalId: 't2', cwd: '/w/b' }])
    send('t1', 'wrote shots/x.png\n')
    send('t2', 'wrote shots/x.png and http://localhost:3000/\n')
    send('scratch-shell', 'https://example.com/not-a-lane\n')
    await runAll()
    expect(keys('a')).toEqual(['image:/w/a/shots/x.png'])
    expect(keys('b')).toEqual(['url:http://localhost:3000/', 'image:/w/b/shots/x.png'])
    expect(c.view('nobody').items).toEqual([])
  })

  it('reads an address split across two chunks as one', async () => {
    c.setLanes([{ key: 'a', terminalId: 't1', cwd: null }])
    send('t1', 'Local: http://localhost:51')
    send('t1', '73/app\n')
    await runAll()
    expect(keys('a')).toEqual(['url:http://localhost:5173/app'])
  })

  it('reads an unfinished line once the lane has been quiet', async () => {
    c.setLanes([{ key: 'a', terminalId: 't1', cwd: null }])
    await runAll()
    send('t1', '> http://localhost:5173/')
    // Run the reading turn only; the quiet read is still ahead.
    while (timers.some((t) => t.at - clock < QUIET_MS)) { timers.sort((x, y) => x.at - y.at); const t = timers.shift()!; clock = t.at; t.fn() }
    expect(keys('a')).toEqual([])
    await runAll()
    expect(keys('a')).toEqual(['url:http://localhost:5173/'])
  })

  it('a lane printing thousands of links is read in turns of at most SLICE_MS, and readers hear of it in batches', async () => {
    let t = 0
    let turns = 0
    let longest = 0
    const timed = createLaneLinksCollector({
      now: () => clock,
      defer: (fn, ms) => { timers.push({ at: clock + ms, fn: () => { const t0 = t; fn(); if (t - t0 > 0) { turns++; longest = Math.max(longest, t - t0) } } }) },
      cols: () => 80,
      // Each look at the clock is one more millisecond of work.
      elapsed: () => t++,
    })
    let told = 0
    timed.subscribe(() => { told++ })
    let push: (id: string, data: string) => void = () => {}
    const off = timed.start({ onTerminalData: (cb) => { push = cb; return () => {} } })
    timed.setLanes([{ key: 'a', terminalId: 't1', cwd: '/w' }])
    const chunk = Array.from({ length: 200 }, (_, i) => `built https://example.com/build/${i} and /tmp/out/shot-${i}.png (12KB)\r\n`).join('')
    for (let i = 0; i < 40; i++) push('t1', chunk.split('build/').join(`build/${i}-`).split('shot-').join(`shot-${i}-`))
    expect(timed.view('a').items).toEqual([])
    await runAll()
    expect(turns).toBeGreaterThan(5)
    // The clock is looked at after each piece, so a turn ends within a couple of looks of SLICE_MS.
    expect(longest).toBeLessThanOrEqual(SLICE_MS + 3)
    expect(timed.view('a').items).toHaveLength(500)
    expect(timed.view('a').dropped).toBe(40 * 400 - 500)
    expect(told).toBeLessThan(turns)
    expect(NOTIFY_MS).toBeGreaterThanOrEqual(100)
    off()
  })

  it('bounds a lane\'s unread text and says items may be missing when it had to drop some', async () => {
    c.setLanes([{ key: 'a', terminalId: 't1', cwd: null }])
    await runAll()
    const big = `${'x'.repeat(1024 * 1024 - 1)}\n`
    send('t1', 'first https://example.com/dropped\n')
    for (let i = 0; i < 6; i++) send('t1', big)
    send('t1', 'last https://example.com/kept\n')
    await runAll()
    expect(QUEUE_MAX_CHARS).toBe(4 * 1024 * 1024)
    expect(keys('a')).toEqual(['url:https://example.com/kept'])
    expect(c.view('a').mayMissOlder).toBe(true)
  })

  it('gives the same view object until something changes', async () => {
    c.setLanes([{ key: 'a', terminalId: 't1', cwd: null }])
    send('t1', 'https://example.com/one\n')
    await runAll()
    const v = c.view('a')
    send('t1', 'plain text with no link\n')
    await runAll()
    expect(c.view('a')).toBe(v)
    send('t1', 'https://example.com/two\n')
    await runAll()
    expect(c.view('a')).not.toBe(v)
  })
})

describe('lanes that close, suspend and restart', () => {
  it('drops a closed lane\'s items and keeps the others', async () => {
    c.setLanes([{ key: 'a', terminalId: 't1', cwd: null }, { key: 'b', terminalId: 't2', cwd: null }])
    send('t1', 'https://example.com/a\n')
    send('t2', 'https://example.com/b\n')
    await runAll()
    c.setLanes([{ key: 'b', terminalId: 't2', cwd: null }])
    expect(keys('a')).toEqual([])
    expect(keys('b')).toEqual(['url:https://example.com/b'])
    // Output for the closed lane's terminal is no longer collected.
    send('t1', 'https://example.com/late\n')
    c.setLanes([{ key: 'b', terminalId: 't2', cwd: null }, { key: 'a', terminalId: 't1', cwd: null }])
    await runAll()
    expect(keys('a')).toEqual([])
  })

  it('keeps a lane\'s items while it is suspended and after it gets another terminal', async () => {
    c.setLanes([{ key: 'a', terminalId: 't1', cwd: null }])
    send('t1', 'https://example.com/before and an unfinished http://localhost:51')
    await runAll()
    c.setLanes([{ key: 'a', terminalId: 'suspended:a', cwd: null }])
    expect(keys('a')).toContain('url:https://example.com/before')
    c.setLanes([{ key: 'a', terminalId: 't9', cwd: null }])
    // The new terminal's first text does not continue the old terminal's last line.
    send('t9', '73/ https://example.com/after\n')
    await runAll()
    expect(keys('a')[0]).toBe('url:https://example.com/after')
    expect(keys('a')).toContain('url:https://example.com/before')
    expect(keys('a')).not.toContain('url:http://localhost:5173/')
  })
})

describe('after a window reload', () => {
  it('rebuilds a lane from the output main kept, under what is seen live, and says when older output was dropped', async () => {
    kept.t1 = { data: b64('old https://example.com/old-1\r\n[image] /tmp/shots/old.png (3KB)\r\nhttps://example.com/both\r\n'), trimmed: true }
    kept.t2 = { data: b64('https://example.com/whole\n'), trimmed: false }
    c.setLanes([{ key: 'a', terminalId: 't1', cwd: null }, { key: 'b', terminalId: 't2', cwd: null }])
    expect(c.view('a').rebuilding).toBe(true)
    send('t1', 'https://example.com/live and https://example.com/both\n')
    await runAll()
    expect(c.view('a')).toMatchObject({ rebuilding: false, mayMissOlder: true })
    expect(c.view('a').items.map((i) => [i.key, i.seenAt === null])).toEqual([
      ['url:https://example.com/both', false], ['url:https://example.com/live', false],
      ['image:/tmp/shots/old.png', true], ['url:https://example.com/old-1', true],
    ])
    expect(c.view('b')).toMatchObject({ rebuilding: false, mayMissOlder: false })
    expect(keys('b')).toEqual(['url:https://example.com/whole'])
  })

  it('asks main once per terminal, one lane at a time, and again for a new terminal', async () => {
    c.setLanes([{ key: 'a', terminalId: 't1', cwd: null }, { key: 'b', terminalId: 't2', cwd: null }])
    c.setLanes([{ key: 'a', terminalId: 't1', cwd: null }, { key: 'b', terminalId: 't2', cwd: null }])
    await runAll()
    expect(keptReads).toEqual(['t1', 't2'])
    c.setLanes([{ key: 'a', terminalId: 't3', cwd: null }, { key: 'b', terminalId: 't2', cwd: null }])
    await runAll()
    expect(keptReads).toEqual(['t1', 't2', 't3'])
  })

  it('a lane closed while its kept output is being read leaves nothing behind', async () => {
    kept.t1 = { data: b64('https://example.com/old\n'), trimmed: false }
    c.setLanes([{ key: 'a', terminalId: 't1', cwd: null }])
    c.setLanes([])
    await runAll()
    expect(keys('a')).toEqual([])
    stop()
  })
})
