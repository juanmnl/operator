// The resource log: one line every five minutes with what Operator and its lanes are using.
//
// Operator kept no memory or CPU readings over time, so each look at its memory use started from
// `ps` and `footprint` readings taken by hand, with nothing earlier to compare against (2026-12-05).
// The lines are JSON, one object per line, in `~/.operator/logs/resources.log`. The file stays on
// this machine and is never sent anywhere.
import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { operatorDir } from './store'
import type { MemorySnapshot } from '../../../src/shared/types'

export const resourceLogFile = (): string => join(operatorDir(), 'logs', 'resources.log')

/** About a month of lines at one every five minutes. The older half is dropped past this. */
export const RESOURCE_LOG_MAX_BYTES = 2 * 1024 * 1024
export const RESOURCE_LOG_INTERVAL_MS = 5 * 60_000
/** The first line, soon after launch, so a short run still leaves one. */
export const RESOURCE_LOG_FIRST_MS = 60_000
/** One session update in this many is measured. Measuring means serialising the payload a second
 *  time, and the log must not add to the cost it records. */
export const UPDATE_SAMPLE_EVERY = 10

/** One Electron process, as `app.getAppMetrics()` reports it. */
export interface ProcMetric { type: string; cpuPercent: number; memoryKb: number }

export interface ResourceLine {
  at: string
  version: string
  /** Hours since Operator started. */
  upH: number
  /** Memory in MB and CPU in percent of one core, averaged since the previous line. */
  main: { mb: number; cpu: number }
  renderer: { mb: number; cpu: number }
  gpu: { mb: number; cpu: number }
  /** Every other Electron helper together. */
  otherMb: number
  lanes: { live: number; cliMb: number; processesMb: number; serverMb: number }
  /** Session updates sent to the window since the previous line. `kb` is estimated from one update
   *  in `UPDATE_SAMPLE_EVERY`. */
  updates: { count: number; sessions: number; kb: number }
  /** Lanes the tailer holds, and how many of them have ended. */
  tracks: { total: number; ended: number }
  /** The kernel's memory-pressure level, when it has been read: 1 normal, 2 warning, 4 critical. */
  pressure?: string
}

const mb = (kb: number): number => Math.round(kb / 1024)
const pct = (n: number): number => Math.round(n * 10) / 10

/** Sum the processes of one type. Electron names the main process `Browser` and a window `Tab`. */
function sumOf(procs: readonly ProcMetric[], pick: (type: string) => boolean): { mb: number; cpu: number } {
  let kb = 0, cpu = 0
  for (const p of procs) if (pick(p.type)) { kb += p.memoryKb; cpu += p.cpuPercent }
  return { mb: mb(kb), cpu: pct(cpu) }
}

/** Counts session updates between lines. */
export class UpdateCounter {
  private count = 0
  private sessions = 0
  private sampled = 0
  private sampledBytes = 0

  /** `payload` is what is sent to the window. Its size is measured for one call in ten. */
  add(payload: readonly unknown[]): void {
    this.count += 1
    this.sessions += payload.length
    if (this.count % UPDATE_SAMPLE_EVERY === 1) {
      this.sampled += 1
      try { this.sampledBytes += JSON.stringify(payload).length } catch { /* not serialisable */ }
    }
  }

  /** The totals since the last call, and a reset. */
  take(): { count: number; sessions: number; kb: number } {
    const kb = this.sampled ? Math.round((this.sampledBytes / this.sampled) * this.count / 1024) : 0
    const out = { count: this.count, sessions: this.sessions, kb }
    this.count = this.sessions = this.sampled = this.sampledBytes = 0
    return out
  }
}

/** One line from the readings. Pure. */
export function resourceLine(o: {
  at: string
  version: string
  uptimeSec: number
  procs: readonly ProcMetric[]
  snapshot: MemorySnapshot | null
  updates: { count: number; sessions: number; kb: number }
  tracks: { total: number; ended: number }
  pressure?: string | null
}): ResourceLine {
  const known = new Set(['Browser', 'Tab', 'GPU'])
  const lanes = o.snapshot?.lanes ?? []
  const sum = (f: (l: MemorySnapshot['lanes'][number]) => number) => Math.round(lanes.reduce((n, l) => n + f(l), 0))
  return {
    at: o.at,
    version: o.version,
    upH: Math.round(o.uptimeSec / 360) / 10,
    main: sumOf(o.procs, (t) => t === 'Browser'),
    renderer: sumOf(o.procs, (t) => t === 'Tab'),
    gpu: sumOf(o.procs, (t) => t === 'GPU'),
    otherMb: sumOf(o.procs, (t) => !known.has(t)).mb,
    lanes: { live: lanes.length, cliMb: sum((l) => l.cliMb), processesMb: sum((l) => l.processesMb), serverMb: sum((l) => l.serverMb) },
    updates: o.updates,
    tracks: o.tracks,
    ...(o.pressure ? { pressure: o.pressure } : {}),
  }
}

let chain: Promise<void> = Promise.resolve()

/** Append one line, keeping the file under `RESOURCE_LOG_MAX_BYTES` by dropping the older half.
 *  Serialised so a trim never races an append. Never throws. */
export function logResources(line: ResourceLine): Promise<void> {
  chain = chain.then(async () => {
    try {
      const file = resourceLogFile()
      await mkdir(join(operatorDir(), 'logs'), { recursive: true })
      const size = await stat(file).then((st) => st.size, () => 0)
      if (size > RESOURCE_LOG_MAX_BYTES) {
        const kept = (await readFile(file, 'utf8')).slice(-RESOURCE_LOG_MAX_BYTES / 2)
        await writeFile(file, kept.slice(kept.indexOf('\n') + 1))
      }
      await appendFile(file, JSON.stringify(line) + '\n')
    } catch { /* a log that cannot be written must not disturb the app */ }
  })
  return chain
}

/** Start the recorder. `read` gathers one line's readings; a failed reading skips that line.
 *  Returns the function that stops it. The timers are unref'd so they never hold the app open. */
export function startResourceLog(read: () => Promise<ResourceLine>, intervalMs = RESOURCE_LOG_INTERVAL_MS, firstMs = RESOURCE_LOG_FIRST_MS): () => void {
  const once = () => { void read().then(logResources, () => { /* skipped */ }) }
  const first = setTimeout(once, firstMs)
  const timer = setInterval(once, intervalMs)
  first.unref?.()
  timer.unref?.()
  return () => { clearTimeout(first); clearInterval(timer) }
}
