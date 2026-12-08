// A LANE WAITING AT A STARTUP SCREEN (review 2 N1, 2026-12-08).
//
// Claude Code draws its startup dialogs (workspace trust, a `.mcp.json` server, a settings error, the
// bypass warning) before it writes `~/.claude/sessions/<pid>.json`, so a lane at one has no
// descriptor at all (dev/results/startup-dialog-probe-2026-12-08.md). Main's gate now holds such a
// lane; these pin the tailer's half: the `startupScreen` mark 10 s after the spawn, and the
// descriptor read from the lane's own config dir.
import { describe, it, expect, vi, afterAll, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SANDBOX = mkdtempSync(join(tmpdir(), 'operator-startup-test-'))
process.env.HOME = SANDBOX
process.env.OPERATOR_DIR = join(SANDBOX, 'operator-home')
const { Transcript, STARTUP_SCREEN_MS } = await import('./transcript')
type BusSession = import('./session-bus').BusSession
type NewTrack = import('./transcript').NewTrack

const SESSION = 'aaaaaaaa-bbbb-cccc-dddd-efefefefefef'
const dir = join(SANDBOX, '.claude', 'projects', '-Users-dev-thing')
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, `${SESSION}.jsonl`), '')
afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }))
afterEach(() => { vi.restoreAllMocks() })

const descriptor = (): BusSession => ({ pid: process.pid, sessionId: SESSION, socketPath: '/tmp/x.sock', status: 'idle', startedAt: Date.now() })

function lane(track: Partial<NewTrack> = {}) {
  let now = 1_900_000_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const t = new Transcript()
  t.register('t0', { claudeSessionId: SESSION, cwd: '/Users/dev/thing', projectId: 'p1', ...track })
  const buses = new Map<string, Map<string, BusSession>>()
  const asked: Array<string | undefined> = []
  const tick = () => t.tick({
    isAlive: () => true,
    isActive: () => false,
    busSessions: async (d?: string) => { asked.push(d); return buses.get(d ?? '') ?? new Map() },
  })
  const setBus = (d: string, ...ds: BusSession[]) => { buses.set(d, new Map(ds.map((x) => [x.sessionId, x]))) }
  return { t, tick, setBus, asked, at: (ms: number) => { now = 1_900_000_000_000 + ms }, session: () => t.sessions()[0] }
}

describe('startupScreen', () => {
  it('is set when no descriptor has appeared 10 s after the spawn, not before', async () => {
    const l = lane({ claudeVersion: '2.1.340' })
    l.at(STARTUP_SCREEN_MS - 1)
    await l.tick()
    expect(l.session().startupScreen).toBeUndefined()
    l.at(STARTUP_SCREEN_MS)
    await l.tick()
    expect(l.session().startupScreen).toBe(true)
    expect(l.t.gateLane('t0')).toMatchObject({ descriptorSeen: false, descriptorExpected: true })
  })

  it('clears once the descriptor appears (the dialog was answered)', async () => {
    const l = lane({ claudeVersion: '2.1.340' })
    l.at(60_000)
    await l.tick()
    expect(l.session().startupScreen).toBe(true)
    l.setBus('', descriptor())
    await l.tick()
    expect(l.session().startupScreen).toBeUndefined()
    expect(l.t.gateLane('t0')?.descriptorSeen).toBe(true)
  })

  it('is never set for a CLI older than the first that writes descriptors', async () => {
    const l = lane({ claudeVersion: '2.1.300' })
    l.at(60_000)
    await l.tick()
    expect(l.session().startupScreen).toBeUndefined()
    expect(l.t.gateLane('t0')?.descriptorExpected).toBe(false)
  })

  it('is set for an unknown CLI version: held and told, not typed into', async () => {
    const l = lane({ claudeVersion: null })
    l.at(60_000)
    await l.tick()
    expect(l.session().startupScreen).toBe(true)
  })

  it('reads a lane under its project\'s CLAUDE_CONFIG_DIR from that folder', async () => {
    const l = lane({ claudeVersion: '2.1.340', sessionsDir: '/cfg/sessions' })
    // The descriptor is in the lane's folder, not in the default one.
    l.setBus('/cfg/sessions', descriptor())
    l.at(60_000)
    await l.tick()
    expect(l.asked).toContain('/cfg/sessions')
    expect(l.session().startupScreen).toBeUndefined()
    expect(l.t.gateLane('t0')).toMatchObject({ descriptorSeen: true, sessionsDir: '/cfg/sessions' })
  })

  it('a lane whose config dir cannot be told is written as before: no hold, no mark', async () => {
    const l = lane({ claudeVersion: '2.1.340', sessionsDir: null })
    l.at(60_000)
    await l.tick()
    expect(l.session().startupScreen).toBeUndefined()
    expect(l.t.gateLane('t0')?.descriptorExpected).toBe(false)
  })
})

describe('the spawn registers what the gate needs', () => {
  it('passes the CLI version and the lane\'s descriptor folder to the tailer', async () => {
    const { readFileSync } = await import('node:fs')
    const ipc = readFileSync(join(__dirname, 'ipc.ts'), 'utf8')
    expect(ipc).toMatch(/const configDir = effectiveConfigDir\(layers, process\.env\)/)
    expect(ipc).toMatch(/claudeVersion: spawned\.claudeVersion,\s+sessionsDir: descDir === defaultSessionsDir\(\) \? undefined : descDir,/)
  })
})
