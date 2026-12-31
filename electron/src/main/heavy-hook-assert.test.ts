// The release check for the lanes' Bash hook (scripts/assert-heavy-hook.mjs), with small scripts in place of
// the packaged one. Each failure has to say where to look, because it is read in a CI log.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
// @ts-expect-error a plain script without types
import { heavyHookProblem as untyped } from '../../scripts/assert-heavy-hook.mjs'

const problem = untyped as (exe: string, script: string, timeout?: number) => string | null
let root: string
beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'hook-assert-')) })
afterAll(() => { rmSync(root, { recursive: true, force: true }) })
const script = (body: string) => { const p = join(root, 'hook.cjs'); writeFileSync(p, body); return p }
const ENTRY = 'src/main/heavy-run-hook-entry.ts'

it('passes when the hook rewrites the sample command', () => {
  const good = `const c = JSON.parse(require('fs').readFileSync(0, 'utf8')).tool_input.command
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { updatedInput: { command: ". '" + process.argv[2] + "/wait.sh' tsc\\n" + c } } }))`
  expect(problem(process.execPath, script(good))).toBeNull()
})
it('names the build script for a missing file', () => {
  expect(problem(process.execPath, join(root, 'none.cjs'))).toMatch(/none\.cjs is not in the package\. .*scripts\/build-main\.mjs/)
})
it('names the hook for a wrong answer, no answer and an error', () => {
  for (const body of ['', 'console.log("{}")', 'console.log("no json")']) expect(problem(process.execPath, script(body))).toMatch(new RegExp(`wrong answer.*${ENTRY}`, 's'))
  expect(problem(process.execPath, script('throw new Error("broken")'))).toMatch(new RegExp(`ended with an error.*${ENTRY}.*broken`, 's'))
})
it('says so when the hook does not finish', () => {
  // Long enough for Node to start twice on a busy machine; the script never ends.
  expect(problem(process.execPath, script('setInterval(() => {}, 1000)'), 4000)).toMatch(new RegExp(`hook did not finish in 4 seconds and was stopped\\..*${ENTRY}`))
}, 20_000)
it('says so when the app itself does not start or finish', () => {
  expect(problem('/nonexistent/app', join(root, 'x'))).toMatch(/does not start as plain Node.*\/nonexistent\/app/)
  expect(problem('/usr/bin/yes', join(root, 'x'), 300)).toMatch(/packaged app/)
})
