// CLAUDE CODE'S OWN SESSION BUS, as far as Operator needs to see it.
//
// Spike: `dev/results/session-bus-spike.md`. Each `claude` process listens on its own Unix domain
// socket and publishes a descriptor beside it; there is no broker. This module reads the
// descriptors. It does NOT speak the socket protocol, and must not: the wire framing and the
// peer token's role are unconfirmed, and the blast radius of guessing wrong is every live lane on
// the machine. The lane itself does the sending, with its native `SendMessage`; Operator only
// says who to send to.
//
// ADDRESSING BY `sessionId`, NOT BY PID. The brief takes the address as computable from the pid
// of the `claude` Operator spawned. That is true and it is the weaker key: Operator's pty pid is
// the login shell, which may or may not have exec'd into `claude` depending on the shell's own
// optimisation, so it is right by coincidence rather than by construction. The descriptor carries
// `sessionId`, and that IS the uuid Operator assigns with `--session-id` — verified against a
// live lane (pid 19287 ↔ `479123b8-…`, matching the `--settings` path Operator wrote). Matching
// on it is exact and needs no assumption about process shape.

import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** One live Claude Code session, as its own descriptor reports it. */
export interface BusSession {
  pid: number
  /** The Claude session uuid — Operator's `--session-id`, and the join key. */
  sessionId: string
  /** `/tmp/cc-socks/<pid>.sock`, taken from the descriptor rather than assembled. */
  socketPath: string
  /** Live: `idle` / `busy` / `waiting` / `shell`, updated in real time by the session itself. */
  status: string
  /** What a `waiting` session waits for: `permission prompt`, `input needed`, `sandbox request`,
   *  `worker request` or `dialog open` (documented for `claude agents --json`, the same field the
   *  descriptor carries; probed on 2.1.337). Absent when the descriptor has none. */
  waitingFor?: string
  /** The name the Claude phone app and `ListAgents` show. */
  name?: string
  cwd?: string
  /** Epoch ms the session started, from the descriptor. The tie-break when two descriptors claim
   *  the same session — see `preferSession`. */
  startedAt?: number
  /** `interactive` for a CLI in a terminal, `bg` for a background session (`/fork`, `/background`).
   *  Absent in a descriptor that does not carry it. */
  kind?: string
}

const sessionsDir = () => join(homedir(), '.claude', 'sessions')
/** Where Claude Code writes descriptors under the default config dir. A lane whose project sets
 *  `CLAUDE_CONFIG_DIR` writes them under `<that dir>/sessions` instead. */
export const defaultSessionsDir = sessionsDir

/** Parse one descriptor. Returns null rather than throwing for anything malformed — this reads
 *  files another program owns and rewrites constantly, so a half-written one is expected, not
 *  exceptional. */
export function parseBusSession(raw: string): BusSession | null {
  let d: Record<string, unknown>
  try { d = JSON.parse(raw) } catch { return null }
  const sessionId = typeof d.sessionId === 'string' ? d.sessionId : ''
  const socketPath = typeof d.messagingSocketPath === 'string' ? d.messagingSocketPath : ''
  const pid = typeof d.pid === 'number' ? d.pid : 0
  // All three are required. A descriptor without a socket path cannot be addressed, and one
  // without a session id cannot be attributed to a lane — either way there is nothing to return
  // that a caller could act on.
  if (!sessionId || !socketPath || !pid) return null
  return {
    pid,
    sessionId,
    socketPath,
    status: typeof d.status === 'string' ? d.status : 'unknown',
    waitingFor: typeof d.waitingFor === 'string' ? d.waitingFor : undefined,
    startedAt: typeof d.startedAt === 'number' ? d.startedAt : undefined,
    name: typeof d.name === 'string' ? d.name : undefined,
    cwd: typeof d.cwd === 'string' ? d.cwd : undefined,
    kind: typeof d.kind === 'string' ? d.kind : undefined,
  }
}

/** Is this process still there?
 *
 *  `kill(pid, 0)` sends no signal — it only asks. EPERM is a LIVE answer: the process exists and
 *  belongs to someone else, which is a distinction that matters because getting it backwards would
 *  drop a real lane from the registry.
 *
 *  Deliberately not `lsof`: a per-pid `lsof` fires a macOS TCC consent prompt per process, which is
 *  a rule this repo learned the expensive way. `kill(pid, 0)` and a `stat` are free and silent. */
export function pidAlive(pid: number): boolean {
  if (!pid || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Which of two descriptors for the same session is the one to address.
 *
 *  Operator's own restore path spawns with `--resume <same uuid>`, so a crashed process's leftover
 *  descriptor and the live one differ only by pid. Before this, `out.set(sessionId, …)` ran inside
 *  a `Promise.all` and the winner was whichever `readFile` happened to resolve last — nondeterministic,
 *  and free to be the dead one.
 *
 *  NEWEST `startedAt` WINS, with the higher pid breaking an exact tie. A descriptor with no
 *  `startedAt` loses to one that has it: an unstamped file is the older format, and the fallback has
 *  to be an order rather than a coin toss. */
export function preferSession(a: BusSession, b: BusSession): BusSession {
  if (a.startedAt !== b.startedAt) return (b.startedAt ?? 0) > (a.startedAt ?? 0) ? b : a
  return b.pid > a.pid ? b : a
}

/** Duplicate descriptor pairs already logged by `readBusSessions`, as `sessionId:pidA:pidB`. */
const duplicatesLogged = new Set<string>()

/** Every live session, by `sessionId`.
 *
 *  The directory is world-readable and holds one file per session; the owner-only `.key` siblings
 *  are never touched — the peer token is not ours to hold, and Operator never sends on the socket
 *  itself. An unreadable directory reads as "no sessions", because a router that refuses to answer
 *  is worse than one that says it can reach nobody. */
export async function readBusSessions(dir: string = sessionsDir()): Promise<Map<string, BusSession>> {
  return bySession(await readBusDescriptors(dir))
}

/** Every live descriptor in the folder, one per file, before any two for one session are reduced to
 *  one: a lane is found by its process (`laneDescriptor`), and the descriptor of its pid may be the
 *  one `bySession` drops. */
export async function readBusDescriptors(dir: string = sessionsDir()): Promise<BusSession[]> {
  let files: string[]
  try { files = await readdir(dir) } catch { return [] }
  const out: BusSession[] = []
  await Promise.all(files.map(async (f) => {
    if (!f.endsWith('.json')) return
    try {
      const s = parseBusSession(await readFile(join(dir, f), 'utf8'))
      if (!s) return
      // LIVENESS, because a descriptor outlives its process. A `claude` killed with SIGKILL never
      // gets to clean up, and the file it leaves behind makes a dead lane look addressable —
      // Operator would then answer `send` with a socket that refuses to connect. `addressOf`'s
      // own comment argued that null is a real answer; this is what makes null actually happen.
      // (Measured on a healthy machine: 20 of 20 descriptors live, so this is the crash path
      // rather than routine hygiene.)
      if (!pidAlive(s.pid) || !existsSync(s.socketPath)) return
      out.push(s)
    } catch { /* the file went away between readdir and read — ordinary here */ }
  }))
  return out
}

/** Each live terminal's own Claude Code process, found by its pty pid: the session it is on, its bus
 *  address and its name. A lane's CLI is its pty's process (`laneDescriptor`), so this needs no
 *  session id from the tailer or the window. */
export function lanesByPty(
  terminals: ReadonlyArray<{ id: string; pid: number; alive: boolean }>,
  descriptors: readonly BusSession[],
): Array<{ terminalId: string; sessionId: string; address: string; name?: string }> {
  const byPid = new Map(descriptors.map((s) => [s.pid, s]))
  return terminals.filter((t) => t.alive && t.pid).flatMap((t) => {
    const s = byPid.get(t.pid)
    return s ? [{ terminalId: t.id, sessionId: s.sessionId, address: `uds:${s.socketPath}`, ...(s.name ? { name: s.name } : {}) }] : []
  })
}

/** One descriptor per session id: of two for the same session, the one `preferSession` picks. */
export function bySession(descriptors: Iterable<BusSession>): Map<string, BusSession> {
  const out = new Map<string, BusSession>()
  for (const s of descriptors) {
    const prior = out.get(s.sessionId)
    if (prior) {
      const winner = preferSession(prior, s)
      // Logged rather than silent: two descriptors for one session means a process died in a
      // way that left its file, and that is worth being able to see afterwards. Once per pair:
      // the tailer reads this every second (review L4).
      const pair = `${s.sessionId}:${Math.min(prior.pid, s.pid)}:${Math.max(prior.pid, s.pid)}`
      if (!duplicatesLogged.has(pair)) {
        duplicatesLogged.add(pair)
        console.warn(`[bus] two descriptors for session ${s.sessionId} (pid ${prior.pid} and ${s.pid}); using ${winner.pid}`)
      }
      out.set(s.sessionId, winner)
      continue
    }
    out.set(s.sessionId, s)
  }
  return out
}

/** How much earlier than the lane's spawn its own process may say it started: both clocks are this
 *  machine's, so this only absorbs rounding. */
export const PID_START_SLACK_MS = 2_000

/** What identifies a lane's CLI among the descriptors (review F1, 2026-12-08). */
export interface LaneIdentity {
  /** The session ids it is followed by, preferred first (Transcript `gateLane`). */
  sessionIds: string[]
  /** When its pty was spawned. */
  spawnedAtMs: number
  /** The pid of its pty, once the pty has started. */
  ptyPid?: number
  /** The descriptor matched by id when its pid was not the pty's: from then on only that process,
   *  with that start time, is this lane. */
  pinned?: { pid: number; startedAt?: number }
}

/** THE LANE IS ITS PROCESS, NOT ITS SESSION ID (review F1; dev/results/in-lane-clear-probe-2026-12-08.md).
 *
 *  `/clear`, `/resume`, `/branch` and plan approval with "clear context" give the same CLI a new
 *  session id and write no `continued-in`. Matching by id lost the lane for good. On every live lane
 *  probed the CLI is the pty's own process (the login shell execs `claude`), so:
 *
 *  1. `<pty pid>.json` is the lane's, whatever session id it carries, if it started no earlier than
 *     the spawn. Its `kind` is not read: the pty's own process cannot be a background session, and a
 *     value a later CLI adds must not lose every lane (review D2).
 *  2. Otherwise today's match by id, and when the pty's pid is known and differs, `pin` names that
 *     process and start time; a pinned lane accepts only that pid with that `startedAt`.
 *  3. Never another pid by any other link (`/fork` and `/background` run as separate processes,
 *     `forkedFrom`, `session_id`, a shared `--name` or cwd), and the match by id never takes
 *     `kind: "bg"`. Any other `kind`, known or not, is taken. */
export function laneDescriptor(
  all: Iterable<BusSession>,
  lane: LaneIdentity,
  alive: (pid: number) => boolean = pidAlive,
): { bus?: BusSession; pin?: { pid: number; startedAt?: number }; unpin?: true } {
  const list = [...all]
  const background = (s: BusSession) => s.kind === 'bg'
  if (lane.pinned) {
    const p = lane.pinned
    const s = list.find((x) => x.pid === p.pid && x.startedAt === p.startedAt)
    if (s) return { bus: s }
    // A PIN IS NOT FOR GOOD (review D4). The pinned process is gone when its pid is dead, or carries
    // another start time (the pid was reused): drop the pin and apply rules 1 and 2 again, so a wrong
    // or stale pin cannot hold the lane forever. A live pinned process with no descriptor right now
    // is still the lane, and has none.
    const gone = !alive(p.pid) || list.some((x) => x.pid === p.pid)
    if (!gone) return {}
    return { ...laneDescriptor(list, { ...lane, pinned: undefined }, alive), unpin: true }
  }
  if (lane.ptyPid) {
    const s = list.find((x) => x.pid === lane.ptyPid)
    if (s && !(s.startedAt !== undefined && s.startedAt < lane.spawnedAtMs - PID_START_SLACK_MS)) return { bus: s }
  }
  const ids = lane.sessionIds.filter(Boolean)
  let best: BusSession | undefined
  for (const s of list) {
    if (!ids.includes(s.sessionId) || background(s)) continue
    // A process that started well before this pty is an earlier process on the same session.
    if (s.startedAt !== undefined && s.startedAt < lane.spawnedAtMs - DESCRIPTOR_START_SLACK_MS) continue
    if (!best) { best = s; continue }
    // The id the tailer follows wins over the launch id; within one id, the newest process.
    const rank = (x: BusSession) => ids.indexOf(x.sessionId)
    if (rank(s) !== rank(best)) best = rank(s) < rank(best) ? s : best
    else best = preferSession(best, s)
  }
  if (!best) return {}
  return lane.ptyPid && best.pid !== lane.ptyPid ? { bus: best, pin: { pid: best.pid, startedAt: best.startedAt } } : { bus: best }
}

/** The address a lane's peer should be sent to, or null when that lane is not on the bus.
 *
 *  Null is a real answer and the caller must render it as one: a lane Operator believes is open
 *  can be absent here because it has not finished starting, or because it exited without Operator
 *  noticing yet. Guessing `/tmp/cc-socks/<pid>.sock` from a pid Operator holds would produce an
 *  address that looks valid and refuses to connect. */
export function addressOf(sessions: Map<string, BusSession>, claudeSessionId: string | undefined): string | null {
  if (!claudeSessionId) return null
  const hit = sessions.get(claudeSessionId)
  return hit ? `uds:${hit.socketPath}` : null
}

/** What a lane's descriptor says it is waiting on, as the tailer applies it. `phase`, when set,
 *  replaces the derived phase; `dialogOpen` keeps the phase and marks the lane not safe to type into.
 *  Research check: `dev/results/approval-hook-and-limit-check-2026-12-07.md` ("Check 1"). */
export interface WaitingState { phase?: 'approval' | 'asking'; dialogOpen?: true }

/** How much earlier than the pty a descriptor's process may have started and still be the lane's.
 *  The CLI starts after Operator spawns its pty, so this only absorbs clock rounding. */
export const DESCRIPTOR_START_SLACK_MS = 60_000

/** The `waitingFor` values `waitingState` knows. */
export const KNOWN_WAITING_FOR: ReadonlySet<string> = new Set(['permission prompt', 'sandbox request', 'worker request', 'input needed', 'dialog open'])

/** Map a lane's descriptor to a `WaitingState`, or null for "today's behaviour".
 *
 *  `waitingFor` counts only while `status` is `waiting`: a value left next to any other status is
 *  out of date. A descriptor whose process started well before this lane's pty belongs to an
 *  earlier process on the same session (a resume whose own descriptor is not written yet), so it is
 *  not this lane's. `readBusSessions` has already dropped descriptors whose process is gone.
 *
 *  FAIL CLOSED ON `waiting` (review M2). A `waiting` with no `waitingFor`, or with a value this
 *  module does not know (a CLI update renaming `permission prompt`, say), is still something that
 *  takes the keys: it reads as a dialog, which holds Operator's writes and clears when the status
 *  leaves `waiting`. */
export function waitingState(bus: BusSession | undefined, spawnedAtMs?: number): WaitingState | null {
  if (!bus || bus.status !== 'waiting') return null
  if (spawnedAtMs !== undefined && bus.startedAt !== undefined && bus.startedAt < spawnedAtMs - DESCRIPTOR_START_SLACK_MS) return null
  switch (bus.waitingFor) {
    case 'permission prompt':
    case 'sandbox request':
    case 'worker request':
      return { phase: 'approval' }
    case 'input needed':
      return { phase: 'asking' }
    case 'dialog open':
    default:
      return { dialogOpen: true }
  }
}
