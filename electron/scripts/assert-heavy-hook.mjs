// Does a packaged app contain the lanes' Bash hook, and does it answer when its own binary runs it as plain
// Node? Used by release.mjs. Without the bundle, or if it fails, lanes launch and nothing reports an error:
// the limit on heavy runs is simply gone (src/main/heavy-slots.ts).
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ENTRY = 'electron/src/main/heavy-run-hook-entry.ts'

/** Null when the hook answers, else what is wrong and where to look. `script` may be a path inside an asar. */
export function heavyHookProblem(exe, script, timeout = 30_000) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  const run = (args, input = '') => {
    try {
      return { out: execFileSync(exe, args, { encoding: 'utf8', env, timeout, input, stdio: ['pipe', 'pipe', 'pipe'] }) }
    } catch (e) { return { error: e } }
  }
  const late = `did not finish in ${timeout / 1000} seconds and was stopped.`

  const found = run(['-e', 'process.stdout.write(String(require("node:fs").existsSync(process.argv[1])))', script])
  if (found.error?.code === 'ETIMEDOUT') return `The packaged app, started as plain Node, ${late} The hook was not reached. Run the release again; if it repeats, start ${exe} by hand with ELECTRON_RUN_AS_NODE=1.`
  if (found.error) return `The packaged app does not start as plain Node, so the hook was not reached. Check that ${exe} exists and runs with ELECTRON_RUN_AS_NODE=1. ${found.error.message}`
  if (found.out !== 'true') return `${script} is not in the package. electron/scripts/build-main.mjs writes it to out/main: check that it still builds heavy-run-hook.cjs, and that release.mjs does not ignore it.`

  // The hook answers only when the script it refers to is there.
  const dir = mkdtempSync(join(tmpdir(), 'operator-hook-'))
  try {
    writeFileSync(join(dir, 'wait.sh'), ':\n')
    const event = { tool_name: 'Bash', permission_mode: 'auto', cwd: '/', tool_input: { command: 'npx tsc --noEmit' } }
    const { out, error } = run([script, dir], JSON.stringify(event))
    if (error?.code === 'ETIMEDOUT') return `The heavy-run hook ${late} Look in ${ENTRY} for something that keeps the process open or waits for more input.`
    if (error) return `The heavy-run hook ended with an error. Look in ${ENTRY}. ${error.message}`
    let command
    try { command = JSON.parse(out).hookSpecificOutput.updatedInput.command } catch { /* not the answer */ }
    if (command === `. '${dir}/wait.sh' tsc\nnpx tsc --noEmit`) return null
    return `The heavy-run hook gave a wrong answer to a sample typecheck: ${JSON.stringify(out)}. Look in ${ENTRY}, and in hookOutput in electron/src/main/heavy-slots.ts.`
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
