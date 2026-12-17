// The phase log: one line when a lane's transcript phase and its Claude Code descriptor disagree for
// long enough to matter (transcript.ts `PHASE_DISAGREE_LOG_MS`).
//
// On 2026-12-17 the rail showed lanes as working whose descriptor had said idle for 45 minutes and
// for 7.8 hours, and nothing on disk said so (dev/results/context-and-comms-loss-2026-12-17.md).
// Packaged stderr is not kept, so the lines go to a file, kept small the way the announce log is.
import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { operatorDir } from './store'

export const phaseLogFile = (): string => join(operatorDir(), 'logs', 'phase.log')

export const PHASE_LOG_MAX_BYTES = 256 * 1024

let chain: Promise<void> = Promise.resolve()

/** Append one line, keeping the file under `PHASE_LOG_MAX_BYTES` by dropping the older half. Never
 *  throws. */
export function logPhase(line: string): Promise<void> {
  const text = String(line).replace(/[\r\n]+/g, ' ')
  chain = chain.then(async () => {
    try {
      const file = phaseLogFile()
      await mkdir(join(operatorDir(), 'logs'), { recursive: true })
      const size = await stat(file).then((st) => st.size, () => 0)
      if (size > PHASE_LOG_MAX_BYTES) {
        const kept = (await readFile(file, 'utf8')).slice(-PHASE_LOG_MAX_BYTES / 2)
        await writeFile(file, kept.slice(kept.indexOf('\n') + 1))
      }
      await appendFile(file, `${new Date().toISOString()} ${text}\n`)
    } catch { /* nothing to do */ }
  })
  return chain
}
