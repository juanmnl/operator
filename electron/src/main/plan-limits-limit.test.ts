import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// THE LIMIT, WITH A REAL SHELL. An interactive zsh ignores SIGTERM while it runs a startup file or
// waits for a command, so ending the shell that way did nothing, and the fetch waited with it.

const saved = { SHELL: process.env.SHELL, ZDOTDIR: process.env.ZDOTDIR }
let dir: string
const zshrc = (body: string) => writeFileSync(join(dir, '.zshrc'), `export PATH="${dir}/bin:$PATH"\n${body}\n`)
const claude = (body: string) => writeFileSync(join(dir, 'bin', 'claude'), `#!/bin/sh\n${body}\n`, { mode: 0o755 })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'operator-usage-limit-'))
  mkdirSync(join(dir, 'bin'))
  process.env.SHELL = '/bin/zsh'
  process.env.ZDOTDIR = dir
  vi.resetModules()
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  rmSync(dir, { recursive: true, force: true })
})

/** True once no process of the group is left. */
const gone = (pgid: number): boolean => {
  try { process.kill(-pgid, 0); return false } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH' }
}

describe('a shell that does not finish', () => {
  const cases: Array<[string, () => void]> = [
    ['a startup file that takes 60 s', () => { zshrc(`touch "${dir}/reached"\nsleep 60`); claude('exit 0') }],
    // With an EXIT trap zsh does not replace itself with `claude`, so both have to be ended.
    ['a shell that stays while `claude` takes 60 s', () => { zshrc('trap ":" EXIT'); claude(`touch "${dir}/reached"\nsleep 60\n:`) }],
  ]
  for (const [name, setUp] of cases) {
    it(`${name}: the fetch settles at the limit, nothing is left, and a later fetch works`, async () => {
      setUp()
      const { fetchPlanLimits } = await import('./plan-limits')
      const kill = vi.spyOn(process, 'kill')
      // A machine too slow to reach the 60 s wait inside the limit gets a longer one.
      for (let limit = 1000; ; limit *= 2) {
        kill.mockClear()
        const from = performance.now()
        const r = await fetchPlanLimits(true, limit)
        const took = performance.now() - from
        expect(r.note).toBe(`\`claude -p "/usage"\` didn't answer within ${limit / 1000}s.`)
        expect(kill.mock.calls).toEqual([[expect.any(Number), 'SIGKILL']])
        const pgid = -kill.mock.calls[0][0]
        expect(pgid).toBeGreaterThan(1)
        // Well short of the 60 s wait. The slack is for a loaded machine.
        expect(took).toBeLessThan(limit + 5000)
        await vi.waitFor(() => { expect(gone(pgid)).toBe(true) }, { timeout: 5000 })
        if (existsSync(join(dir, 'reached'))) break
      }

      zshrc('')
      claude('echo "Current week (all models): 31% used"')
      expect((await fetchPlanLimits(true)).weekPct).toBe(31)
    })
  }
})
