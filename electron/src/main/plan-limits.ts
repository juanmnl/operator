// The plan's session/weekly limits. Ported from `src-tauri/src/planlimits.rs`.
//
// There is no API for these and no derivation from the transcripts — but there IS a supported
// way to ASK: `claude -p "/usage"` prints them. So this shells out, parses prose, and caches.
// Parsing prose is fragile by nature, which is why an unexpected answer comes back as a `note`
// on an otherwise-empty result rather than as an error or, worse, as zeroes: an empty meter
// with no explanation is indistinguishable from a broken one.
import { spawn, type ChildProcess } from 'node:child_process'
import { loginShell } from './login-shell'

export interface PlanLimits {
  sessionPct?: number | null
  sessionResets?: string | null
  weekPct?: number | null
  weekResets?: string | null
  modelLabel?: string | null
  modelPct?: number | null
  modelResets?: string | null
  plan?: string | null
  /** When the figures were read. A failed refresh does not move it. */
  fetchedAt: string
  /** Set when the latest refresh failed: the figures, if any, are from an earlier fetch. */
  refreshFailedAt?: string | null
  note?: string | null
}

/** The number immediately before a `%`. Read backwards from the sign so "Current session: 47%"
 *  and "…(47%)" both work without a pattern per phrasing. */
export function percentIn(line: string): number | null {
  const idx = line.indexOf('%')
  if (idx < 0) return null
  const m = line.slice(0, idx).match(/(\d+)$/)
  if (!m) return null
  return Math.min(100, Number.parseInt(m[1], 10))
}

export function resetsIn(line: string): string | null {
  const at = line.indexOf('resets')
  if (at < 0) return null
  const rest = line.slice(at + 'resets'.length).trim()
  return rest || null
}

export function parenLabel(line: string): string | null {
  const open = line.indexOf('(')
  if (open < 0) return null
  const close = line.indexOf(')', open)
  if (close < 0) return null
  return line.slice(open + 1, close).trim() || null
}

export function parseUsage(stdout: string): PlanLimits {
  const out: PlanLimits = { fetchedAt: new Date().toISOString() }
  let sawAny = false

  for (const raw of stdout.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const lower = line.toLowerCase()

    if (out.plan == null && lower.includes('subscription') && !lower.includes('%')) {
      out.plan = line
      continue
    }
    // Everything past this heading is the breakdown, not the meters.
    if (lower.startsWith("what's contributing") || lower.startsWith('whats contributing')) break

    if (lower.includes('current session')) {
      sawAny = true
      out.sessionPct = percentIn(line)
      out.sessionResets = resetsIn(line)
    } else if (lower.includes('current week')) {
      sawAny = true
      const label = parenLabel(line)
      // An UNLABELLED weekly line is the overall one; a labelled one names whichever model the
      // plan meters separately — carried rather than hardcoded, because "Fable" today is not a
      // promise about tomorrow.
      const isAll = label == null || label.toLowerCase().includes('all model')
      if (isAll) {
        out.weekPct = percentIn(line)
        out.weekResets = resetsIn(line)
      } else {
        out.modelLabel = label
        out.modelPct = percentIn(line)
        out.modelResets = resetsIn(line)
      }
    }
  }

  if (!sawAny) {
    const head = stdout.trim().split('\n').slice(0, 2).join(' ')
    out.note = head ? `\`claude -p "/usage"\` said: ${head}` : '`claude -p "/usage"` returned nothing.'
  }
  return out
}

/** How long an answer is served before the next caller asks again. */
const TTL_MS = 5 * 60 * 1000
/** The same, after a failed refresh. Shorter, so the meters recover soon after the machine does, and
 *  long enough that a machine too slow to answer is not kept running `claude` without a pause. The
 *  renderer's `RETRY_MS` must stay equal, as `FRESH_MS` does with `TTL_MS`. */
const RETRY_MS = 2 * 60 * 1000
/** Measured 2026-12-23 at a load average of 35: 59 s and 88 s, both with a complete answer. */
const TIMEOUT_MS = 120_000

/** The result of the last fetch, and how long to serve it. */
let last: { at: number; ttl: number; value: PlanLimits } | null = null
/** The last answer that had figures. Only another answer with figures replaces it. */
let good: PlanLimits | null = null
/** The running fetch, shared by every caller that arrives before it ends. */
let inFlight: Promise<PlanLimits> | null = null

function hasFigures(l: PlanLimits): boolean {
  return l.sessionPct != null || l.weekPct != null || l.modelPct != null
}

/** Output past this ends the fetch, so a startup file that prints without end cannot fill memory. */
const MAX_OUTPUT = 4 * 1024 * 1024

/** End the shell and everything it started. `spawn` made the shell the leader of its own process
 *  group, so this reaches no process that some other code started. An interactive zsh or bash
 *  ignores SIGTERM while it runs a startup file or waits for a command, hence SIGKILL. Once the
 *  shell itself has exited there is nothing to end: what may remain is a background program the
 *  user's startup files left on purpose, and the group id is no longer ours to rely on. */
function killGroup(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  try { process.kill(-child.pid, 'SIGKILL') } catch { /* it exited just now */ }
}

/** Run the CLI once. `error` is set when it failed or timed out without printing any figures.
 *
 *  Settles at `limitMs` at the latest, from the timer here and not from the shell's exit, so a shell
 *  that cannot be ended does not hold `inFlight`. */
function askClaude(limitMs: number): Promise<{ value: PlanLimits; error?: string }> {
  return new Promise((resolve) => {
    // THE USER'S login shell, for the same reason terminals use one: `claude` is usually on a
    // PATH that only an interactive login shell sets up, and `/bin/sh` reads `~/.profile`
    // instead of `~/.zshrc` — which is how the shipped 0.17.0 got `claude: command not found`.
    //
    // No stdin, as `planlimits.rs:281` does with `Stdio::null()`. An interactive shell holding
    // an open pipe it can read from is a shell that can sit there until the timeout.
    //
    // Typed as `ChildProcess`, whose streams may be absent: when the process has no file descriptors
    // left (EMFILE), `spawn` returns a child without them and emits `error` afterwards.
    const child: ChildProcess = spawn(loginShell(), ['-ilc', "claude -p '/usage'"], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const finish = (error?: string) => {
      clearTimeout(timer)
      const value = parseUsage(stdout)
      resolve(error && !hasFigures(value) ? { value, error } : { value })
    }
    const stop = () => {
      killGroup(child)
      child.stdout?.destroy()
      child.stderr?.destroy()
    }
    // On a timeout, stdout can hold text the shell's startup files printed. That text is not the
    // CLI's answer, so the timeout is what gets reported.
    const timer = setTimeout(() => {
      stop()
      finish(`\`claude -p "/usage"\` didn't answer within ${limitMs / 1000}s.`)
    }, limitMs)
    child.on('error', (err) => finish(`\`claude -p "/usage"\` failed: ${err.message}`))
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk
      if (stdout.length > MAX_OUTPUT) { stop(); finish('`claude -p "/usage"` printed too much to read.') }
    })
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      if (stderr.length < 4000) stderr += chunk
    })
    child.on('close', (code, signal) => {
      // With output, what it printed says more than the exit code does (`parseUsage` quotes it).
      if ((code === 0 && !signal) || stdout) finish()
      else finish(`\`claude -p "/usage"\` failed: ${stderr.trim() || (signal ? `ended by ${signal}` : `exit code ${code}`)}`)
    })
  })
}

/** Turn one answer into what callers get, and record it. */
function settle({ value, error }: { value: PlanLimits; error?: string }): PlanLimits {
  const at = Date.now()
  if (hasFigures(value)) {
    good = value
    last = { at, ttl: TTL_MS, value }
    return value
  }
  // An account that has never reported figures (API billing) answers this way every time. That is
  // its normal answer and not a failure, so it keeps the full TTL.
  if (!error && !good) {
    last = { at, ttl: TTL_MS, value }
    return value
  }
  const reason = error ?? value.note ?? '`claude -p "/usage"` gave no percentages.'
  const refreshFailedAt = new Date(at).toISOString()
  const when = new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  const kept: PlanLimits = good
    ? { ...good, refreshFailedAt, note: `Refresh failed ${when}: ${reason}` }
    : { fetchedAt: refreshFailedAt, refreshFailedAt, note: reason }
  last = { at, ttl: RETRY_MS, value: kept }
  return kept
}

/** Never rejects. An unreadable answer comes back with a `note`, because the caller is a meter in
 *  the UI and a rejected promise there shows nothing at all. When an earlier answer had figures,
 *  a failed refresh returns those, with their original `fetchedAt` and `refreshFailedAt` set.
 *
 *  `force` skips the wait between fetches. It does not start a second process beside a running one.
 *  `limitMs` is for tests. */
export function fetchPlanLimits(force = false, limitMs = TIMEOUT_MS): Promise<PlanLimits> {
  if (!force && last && Date.now() - last.at < last.ttl) return Promise.resolve(last.value)
  inFlight ??= askClaude(limitMs).then(settle).finally(() => { inFlight = null })
  return inFlight
}
