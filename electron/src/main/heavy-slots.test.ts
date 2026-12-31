import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SLOTS, HEAVY_LOG_MAX_BYTES, heavyRunLog, hookOutput, hookScript, MAX_SLOTS, prepareHeavySlots, readHeavyRunLimit, writeHeavyRunLimit } from './heavy-slots'
import { buildSessionSettings } from './session-settings'
import { shellQuote } from './shell-quote'
import type { HeavyDeps } from './heavy-run'

let root: string
let dir: string
const deps: HeavyDeps = { readPackage: () => ({ scripts: { test: 'vitest run' } }), listDirs: () => [] }

beforeEach(() => {
  // A space and a quote in the path, because OPERATOR_DIR can be anywhere.
  root = realpathSync(mkdtempSync(join(tmpdir(), "op slots' ")))
  dir = join(root, 'heavy-slots')
  prepareHeavySlots('/nonexistent/node', '/nonexistent/entry.cjs', dir)
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const event = (command: string, more: Record<string, unknown> = {}, input: Record<string, unknown> = {}) =>
  ({ tool_name: 'Bash', permission_mode: 'auto', cwd: '/app', tool_input: { command, description: 'd', ...input }, ...more })
const rewrite = (command: string, more = {}, input = {}, env = {}) => {
  const out = hookOutput(event(command, more, input), dir, deps, env)
  return out ? JSON.parse(out).hookSpecificOutput : null
}
const prefix = (args = 'vitest') => `. ${shellQuote(join(dir, 'wait.sh'))} ${args}\n`

describe('the hook answer', () => {
  it('puts one line in front and keeps every other input field', () => {
    const h = rewrite('npm test', {}, { timeout: 60_000, extra: [1] })
    expect(h.hookEventName).toBe('PreToolUse')
    expect(h.updatedInput).toEqual({ command: `${prefix()}npm test`, description: 'd', extra: [1], timeout: 360_000 })
  })
  it('names the kind of run, and never anything from the command', () => {
    expect(rewrite('npx tsc -b && npx vite build --outDir secret').updatedInput.command).toBe(`${prefix('tsc+vite')}npx tsc -b && npx vite build --outDir secret`)
    expect(rewrite('npx vitest run', {}, { run_in_background: true }).updatedInput.command).toBe(`${prefix('vitest bg')}npx vitest run`)
  })
  it('never decides the permission', () => {
    expect(rewrite('npm test')).not.toHaveProperty('permissionDecision')
  })
  it('answers only in the two modes where the rewritten line is not refused', () => {
    expect(rewrite('npm test', { permission_mode: 'bypassPermissions' })).not.toBeNull()
    for (const m of ['default', 'acceptEdits', 'plan', 'dontAsk', undefined]) expect(rewrite('npm test', { permission_mode: m })).toBeNull()
  })
  it('gives the wait on top of the timeout, up to the maximum', () => {
    expect(rewrite('npm test').updatedInput.timeout).toBe(420_000)
    expect(rewrite('npm test', {}, { timeout: 500_000 }).updatedInput.timeout).toBe(600_000)
    expect(rewrite('npm test', {}, {}, { BASH_DEFAULT_TIMEOUT_MS: '10000', BASH_MAX_TIMEOUT_MS: '200000' }).updatedInput.timeout).toBe(200_000)
    expect(rewrite('npm test', {}, { timeout: 900_000 }).updatedInput.timeout).toBe(900_000)
    expect(rewrite('npm test', {}, { run_in_background: true }).updatedInput).not.toHaveProperty('timeout')
  })
  it('takes a background command only when it is known to end', () => {
    expect(rewrite('npx vitest run', {}, { run_in_background: true })).not.toBeNull()
    expect(rewrite('npx vitest')).not.toBeNull()
    expect(rewrite('npx vitest', {}, { run_in_background: true })).toBeNull()
  })
  it('answers for a subagent the same way', () => {
    expect(rewrite('npm test', { agent_id: 'a1', agent_type: 'general-purpose' })).not.toBeNull()
  })
  it('leaves the command alone when wait.sh is missing or unreadable', () => {
    chmodSync(join(dir, 'wait.sh'), 0)
    expect(rewrite('npm test')).toBeNull()
    rmSync(join(dir, 'wait.sh'))
    expect(rewrite('npm test')).toBeNull()
  })
  it('leaves everything else alone, and malformed events too', () => {
    expect(rewrite('ls')).toBeNull()
    expect(rewrite(`${prefix()}npm test`)).toBeNull()
    for (const e of [null, 3, 'x', {}, { tool_name: 'Bash' }, event('npm test', { tool_name: 'Read' }), event('npm test', { cwd: 4 }), event('npm test', { tool_input: { command: 7 } })]) {
      expect(hookOutput(e, dir, deps)).toBeNull()
    }
  })
})

describe('the setting', () => {
  it('defaults to 2, is stored, and is clamped', () => {
    expect(readHeavyRunLimit(join(root, 'none'))).toBe(DEFAULT_SLOTS)
    expect(DEFAULT_SLOTS).toBe(2)
    expect(writeHeavyRunLimit(3, dir)).toBe(3)
    expect(readHeavyRunLimit(dir)).toBe(3)
    expect(writeHeavyRunLimit(0, dir)).toBe(0)
    expect(readHeavyRunLimit(dir)).toBe(0)
    expect(MAX_SLOTS).toBe(4) // what Preferences offers
    expect(writeHeavyRunLimit(99, dir)).toBe(MAX_SLOTS)
    writeFileSync(join(dir, 'limit'), '6\n')
    expect(readHeavyRunLimit(dir)).toBe(MAX_SLOTS)
    expect(writeHeavyRunLimit(NaN, dir)).toBe(DEFAULT_SLOTS)
    writeFileSync(join(dir, 'limit'), 'nonsense')
    expect(readHeavyRunLimit(dir)).toBe(DEFAULT_SLOTS)
  })
  it('survives the next lane launch', () => {
    writeHeavyRunLimit(0, dir)
    prepareHeavySlots('/x', '/y', dir)
    expect(readHeavyRunLimit(dir)).toBe(0)
  })
})

describe('the hook in the lane settings', () => {
  it('is a Bash PreToolUse hook with a short timeout, next to the other keys', () => {
    const hooks = prepareHeavySlots('/x', '/y', dir)!
    expect(buildSessionSettings({ tui: 'default', hooks })).toEqual({ tui: 'default', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `/bin/sh ${shellQuote(join(dir, 'hook.sh'))}`, timeout: 10 }] }] } })
    expect(buildSessionSettings({ tui: 'default' })).not.toHaveProperty('hooks')
  })
  it('is left out when the directory cannot be written', () => {
    const closed = join(root, 'closed')
    writeFileSync(closed, '')
    expect(prepareHeavySlots('/x', '/y', join(closed, 'heavy-slots'))).toBeNull()
  })
})

describe('the shell stage of the hook', () => {
  const run = (command: string, exec = process.execPath, entry = join(root, 'entry.cjs')) => {
    writeFileSync(join(dir, 'hook.sh'), hookScript(dir, exec, entry))
    return spawnSync('/bin/sh', [join(dir, 'hook.sh')], { input: JSON.stringify(event(command)), encoding: 'utf8' })
  }
  beforeEach(() => { writeFileSync(join(root, 'entry.cjs'), `process.stdout.write('ran ' + process.argv[2] + ' ' + JSON.parse(require('fs').readFileSync(0,'utf8')).tool_input.command)`) })

  it('starts Node only for a line that could match, and passes the event through unchanged', () => {
    expect(run('ls -la').stdout).toBe('')
    expect(run(`npm test "a\\b" $'x'`).stdout).toBe(`ran ${dir} npm test "a\\b" $'x'`)
  })
  it('does nothing while the setting is off', () => {
    writeHeavyRunLimit(0, dir)
    expect(run('npm test').stdout).toBe('')
  })
  it('exits 0 with no output when Node or the script is missing or fails', () => {
    writeFileSync(join(root, 'bad.cjs'), 'console.error("x"); process.exit(2)')
    for (const r of [run('npm test', '/nonexistent/node'), run('npm test', process.execPath, '/nonexistent.cjs'), run('npm test', process.execPath, join(root, 'bad.cjs'))]) {
      expect([r.status, r.stdout, r.stderr]).toEqual([0, '', ''])
    }
  })
})

it('keeps the files private', () => {
  expect(statSync(join(dir, 'limit')).mode & 0o777).toBe(0o600)
  expect(statSync(dir).mode & 0o777).toBe(0o700)
})

it('makes the log next to the others, private, and drops its older half when it is large', () => {
  const log = heavyRunLog(dir)
  expect(log).toBe(join(root, 'logs', 'heavy-runs.log'))
  expect(statSync(log).mode & 0o777).toBe(0o600)
  const line = (n: number) => `{"start":${n}}\n`
  writeFileSync(log, Array.from({ length: Math.ceil(HEAVY_LOG_MAX_BYTES / 18) + 1 }, (_, i) => line(1_000_000_000 + i)).join(''))
  prepareHeavySlots('/x', '/y', dir)
  const lines = readFileSync(log, 'utf8').trim().split('\n')
  expect(JSON.parse(lines[0]).start).toBeGreaterThan(1_000_000_000)
  expect(JSON.parse(lines.at(-1)!).start).toBe(1_000_000_000 + Math.ceil(HEAVY_LOG_MAX_BYTES / 18))
  expect(statSync(log).size).toBeLessThanOrEqual(HEAVY_LOG_MAX_BYTES / 2)
})
