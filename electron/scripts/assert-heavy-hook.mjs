// Does a packaged app contain the lanes' Bash hook, and does it answer when its own binary runs it as plain
// Node? Used by release.mjs. Without the bundle, or if it fails, lanes launch and nothing reports an error:
// the limit on heavy runs is simply gone (src/main/heavy-slots.ts).
import { execFileSync } from 'node:child_process'

/** Null when the hook answers, else what is wrong. `script` may be a path inside an asar. */
export function heavyHookProblem(exe, script) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  const opts = { encoding: 'utf8', env, timeout: 30_000, stdio: ['pipe', 'pipe', 'pipe'] }
  try {
    if (execFileSync(exe, ['-e', 'process.stdout.write(String(require("node:fs").existsSync(process.argv[1])))', script], opts) !== 'true') return `${script} is not in the package`
    const event = { tool_name: 'Bash', permission_mode: 'auto', cwd: '/', tool_input: { command: 'npx tsc --noEmit' } }
    const out = execFileSync(exe, [script, '/slots'], { ...opts, input: JSON.stringify(event) })
    const command = out ? JSON.parse(out).hookSpecificOutput?.updatedInput?.command : undefined
    return command === ". '/slots/wait.sh'\nnpx tsc --noEmit" ? null : `the hook answered ${JSON.stringify(out)}`
  } catch (e) {
    return `the hook did not run: ${e.message}`
  }
}
