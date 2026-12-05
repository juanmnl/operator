import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-resource-log-test-'))
process.env.OPERATOR_DIR = SANDBOX
const { resourceLine, UpdateCounter, logResources, resourceLogFile, startResourceLog, RESOURCE_LOG_MAX_BYTES, UPDATE_SAMPLE_EVERY } = await import('./resource-log')
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))

const lane = (cliMb: number, processesMb: number, serverMb: number) => ({ terminalId: 't', cliMb, processesMb, serverMb, processes: [], totalMb: cliMb + processesMb + serverMb })
const input = {
  at: '2026-12-05T12:00:00.000Z', version: '0.30.0', uptimeSec: 9000,
  procs: [
    { type: 'Browser', cpuPercent: 4.84, memoryKb: 213 * 1024 },
    { type: 'Tab', cpuPercent: 13.21, memoryKb: 447 * 1024 },
    { type: 'GPU', cpuPercent: 8, memoryKb: 62 * 1024 },
    { type: 'Utility', cpuPercent: 0.1, memoryKb: 30 * 1024 },
    { type: 'Utility', cpuPercent: 0.1, memoryKb: 20 * 1024 },
  ],
  snapshot: { at: '', app: { mainMb: 0, rendererMb: 0, helpersMb: 0 }, lanes: [lane(230, 100, 61), lane(240, 0, 61)] },
  updates: { count: 280, sessions: 300, kb: 21000 },
  tracks: { total: 170, ended: 156 },
}

describe('the resource line', () => {
  it('sums each kind of process and the lanes', () => {
    expect(resourceLine(input)).toEqual({
      at: '2026-12-05T12:00:00.000Z', version: '0.30.0', upH: 2.5,
      main: { mb: 213, cpu: 4.8 }, renderer: { mb: 447, cpu: 13.2 }, gpu: { mb: 62, cpu: 8 }, otherMb: 50,
      lanes: { live: 2, cliMb: 470, processesMb: 100, serverMb: 122 },
      updates: { count: 280, sessions: 300, kb: 21000 },
      tracks: { total: 170, ended: 156 },
    })
  })

  it('carries the pressure level when there is one, and survives a failed lane reading', () => {
    const line = resourceLine({ ...input, snapshot: null, pressure: 'warn' })
    expect(line.pressure).toBe('warn')
    expect(line.lanes).toEqual({ live: 0, cliMb: 0, processesMb: 0, serverMb: 0 })
  })
})

describe('the update counter', () => {
  it('counts every update and estimates the size from one in ten', () => {
    const c = new UpdateCounter()
    const payload = [{ text: 'x'.repeat(1000) }]
    for (let i = 0; i < UPDATE_SAMPLE_EVERY * 3; i++) c.add(payload)
    const got = c.take()
    expect(got.count).toBe(30)
    expect(got.sessions).toBe(30)
    expect(got.kb).toBe(Math.round(JSON.stringify(payload).length * 30 / 1024))
    expect(c.take()).toEqual({ count: 0, sessions: 0, kb: 0 })
  })
})

describe('the file', () => {
  it('gets one JSON object per line', async () => {
    await logResources(resourceLine(input))
    await logResources(resourceLine({ ...input, at: '2026-12-05T12:05:00.000Z' }))
    const lines = readFileSync(resourceLogFile(), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(lines.map((l) => l.at)).toEqual(['2026-12-05T12:00:00.000Z', '2026-12-05T12:05:00.000Z'])
  })

  it('drops the older half once it is past the cap, on a line boundary', async () => {
    mkdirSync(join(SANDBOX, 'logs'), { recursive: true })
    const old = JSON.stringify({ at: 'old', pad: 'x'.repeat(1000) }) + '\n'
    writeFileSync(resourceLogFile(), old.repeat(Math.ceil(RESOURCE_LOG_MAX_BYTES / old.length) + 5))
    await logResources(resourceLine(input))
    const text = readFileSync(resourceLogFile(), 'utf8')
    expect(text.length).toBeLessThan(RESOURCE_LOG_MAX_BYTES / 2 + 2000)
    const lines = text.trim().split('\n').map((l) => JSON.parse(l))
    expect(lines[0].at).toBe('old')
    expect(lines.at(-1).at).toBe('2026-12-05T12:00:00.000Z')
  })

  it('is written by the recorder, and a failed reading writes nothing', async () => {
    rmSync(resourceLogFile(), { force: true })
    let n = 0
    const stop = startResourceLog(async () => { n += 1; if (n === 2) throw new Error('ps failed'); return resourceLine({ ...input, at: `r${n}` }) }, 20, 5)
    await new Promise((r) => setTimeout(r, 75))
    stop()
    await logResources(resourceLine({ ...input, at: 'last' }))
    const ats = readFileSync(resourceLogFile(), 'utf8').trim().split('\n').map((l) => JSON.parse(l).at)
    expect(ats[0]).toBe('r1')
    expect(ats).not.toContain('r2')
    expect(ats.at(-1)).toBe('last')
  })
})
