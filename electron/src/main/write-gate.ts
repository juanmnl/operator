// THE LAST CHECK BEFORE OPERATOR'S OWN BYTES REACH A LANE (review M1, 2026-12-07).
//
// The renderer holds every write while a lane shows a permission prompt, a question or a dialog
// (src/renderer/lib/submit-queue `blocked`), but it learns of a prompt from the tailer, up to a tick
// and an IPC hop late. A paste plus Return written in that window answers the prompt, and its
// highlighted option is "Yes". This check runs where the byte goes out: Operator's writes arrive on
// their own IPC method (`terminalSubmitWrite`), and main reads the lane's session descriptor
// synchronously right before writing. The person's own keys keep plain `terminalWrite`.
//
// THE RULE: no byte Operator writes may reach a lane's pty while a prompt, question or dialog is
// open, and when Operator cannot tell, it holds. A refused write is not lost: the renderer keeps it
// queued and asks again.

import { readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { GateRefusal, SubmitWriteResult } from '../../../src/shared/types'
import { parseBusSession, pidAlive, laneDescriptor, type BusSession } from './session-bus'

/** What main knows about a lane when one of Operator's writes arrives (Transcript `gateLane`). */
export interface GateLane {
  /** The session ids its descriptor may carry, preferred first: the one the tailer follows
   *  (`continuedIn`), then the one it was launched with. */
  sessionIds: string[]
  /** When its pty was spawned: a descriptor from a process that started well before it is an
   *  earlier process on the same session, not this lane. */
  spawnedAtMs: number
  /** The pid of the descriptor matched last, so the common case reads one file. */
  pidHint?: number
  /** The pid of the lane's pty, once it has started: its `<pid>.json` is the lane's whatever session
   *  id it carries (session-bus `laneDescriptor`, review F1). */
  ptyPid?: number
  /** The process a match by id found when it was not the pty's; only it is the lane from then on. */
  pinned?: { pid: number; startedAt?: number }
  /** The lane's CLI is in a conversation another live lane follows (Transcript `Track.share`,
   *  review D1). Operator cannot tell which lane a message typed into it would reach: held. */
  sharedConversation?: boolean
  /** A descriptor has matched this lane before. A lane that had one and has none now cannot be
   *  read, so it is held; a lane that never had one (an older CLI, a missing sessions folder) is
   *  not, and the tailer logs it (session-bus M2). */
  descriptorSeen: boolean
  /** When the tailer or this gate last read the descriptor as `waiting`, ms since the epoch. */
  lastWaitingAt?: number
  /** Whether this lane's CLI writes a descriptor Operator can read (`descriptorExpected`). Only an
   *  explicit false lets a lane with no descriptor through; absent reads as expected, and holds. */
  descriptorExpected?: boolean
  /** The folder its descriptors are in, when its project sets `CLAUDE_CONFIG_DIR`. Absent: the
   *  default `~/.claude/sessions`. */
  sessionsDir?: string
}

/** Why a write was refused: for the log, and returned to the renderer with `held` (review F1). */
export type { GateRefusal }

export type GateVerdict =
  | { ok: true; bus?: BusSession }
  | { ok: false; reason: GateRefusal; bus?: BusSession }

/** The statuses a descriptor may carry that leave the composer free. `shell` is what a lane running
 *  a `!` command reports (seen on live coordinators, 2026-12-07); `waiting` is the only one that
 *  means a prompt, question or dialog. A status not listed here is held: it may be a new kind of
 *  wait. */
export const TYPEABLE_STATUSES: ReadonlySet<string> = new Set(['idle', 'busy', 'shell'])

/** How long after the lane last read `waiting` a write is still refused (review H2). Claude Code's
 *  descriptor reads `busy` for about 80 ms between two permission prompts of one turn, so a single
 *  "not waiting" read can fall between them. The renderer's queue waits as long before it writes
 *  (src/renderer/lib/submit-queue `DIALOG_SETTLE_MS`); this covers a prompt the renderer never saw. */
export const WAITING_SETTLE_MS = 1500

const sessionsDir = () => join(homedir(), '.claude', 'sessions')

/** The oldest Claude Code Operator has seen write session descriptors (2.1.337; 2.1.340 too,
 *  dev/results/startup-dialog-probe-2026-12-08.md). A lane on an older CLI never gets one, so it is
 *  written to without one, as before. */
export const DESCRIPTOR_MIN_CLI = '2.1.337'

/** `a` < `b` as dotted numeric versions, or undefined when either does not parse. */
function versionBelow(a: string, b: string): boolean | undefined {
  const parse = (v: string) => /^\d+(\.\d+)*$/.test(v) ? v.split('.').map(Number) : null
  const x = parse(a.trim().replace(/^v/, '').split(/[\s-]/)[0])
  const y = parse(b)
  if (!x || !y) return undefined
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d < 0
  }
  return false
}

/** Does a lane with this CLI and descriptor folder write a descriptor Operator can read? False only
 *  when that is known: a CLI older than `DESCRIPTOR_MIN_CLI`, or a `CLAUDE_CONFIG_DIR` whose folder
 *  cannot be told (`sessionsDir` null). An unknown version is expected to write one, so its lane is
 *  held, not typed into (review 2 N1). */
export function descriptorExpected(claudeVersion: string | null | undefined, sessionsDir?: string | null): boolean {
  if (sessionsDir === null) return false
  if (!claudeVersion) return true
  return versionBelow(claudeVersion, DESCRIPTOR_MIN_CLI) !== true
}

/** The lane's descriptor, read now and synchronously, by the rule the tailer uses
 *  (session-bus `laneDescriptor`): its pinned process's file, else the pty's own `<pid>.json`, else
 *  the hinted pid's file when it carries the followed id, else the whole folder. `pin` when the
 *  match by id found a process other than the pty's. `error` when the folder could not be read for a
 *  reason other than its absence. */
export function readLaneDescriptorSync(
  lane: Pick<GateLane, 'sessionIds' | 'pidHint' | 'spawnedAtMs' | 'sessionsDir' | 'ptyPid' | 'pinned'>,
  dir: string = lane.sessionsDir ?? sessionsDir(),
  alive: (pid: number) => boolean = pidAlive,
): { bus?: BusSession; pin?: { pid: number; startedAt?: number }; unpin?: true; error?: true } {
  const read = (f: string): BusSession | null => {
    try {
      const s = parseBusSession(readFileSync(join(dir, f), 'utf8'))
      return s && alive(s.pid) ? s : null
    } catch { return null }
  }
  const one = (pid: number | undefined) => {
    const s = pid ? read(`${pid}.json`) : null
    return s ? [s] : []
  }
  if (lane.pinned) {
    const r = laneDescriptor(one(lane.pinned.pid), { ...lane, ptyPid: undefined, sessionIds: [] }, alive)
    if (!r.unpin) return r
    // The pinned process is gone (review D4): the rules below, and the caller drops the pin.
    const rest = readLaneDescriptorSync({ ...lane, pinned: undefined }, dir, alive)
    return { ...rest, unpin: true }
  }
  if (lane.ptyPid) {
    const own = laneDescriptor(one(lane.ptyPid), { ...lane, sessionIds: [] }, alive)
    if (own.bus) return own
  }
  // The first id is the one the tailer follows now; a hit on it is final.
  if (lane.pidHint && lane.pidHint !== lane.ptyPid) {
    const hinted = laneDescriptor(one(lane.pidHint), { ...lane, sessionIds: lane.sessionIds.slice(0, 1) }, alive)
    if (hinted.bus) return hinted
  }
  let files: string[]
  try { files = readdirSync(dir) } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? {} : { error: true }
  }
  const all: BusSession[] = []
  for (const f of files) {
    if (!f.endsWith('.json')) continue
    const s = read(f)
    if (s) all.push(s)
  }
  return laneDescriptor(all, lane, alive)
}

/** May one of Operator's writes go into this lane now? `lane` is null for a terminal the tailer does
 *  not track (a plain shell): there is no descriptor to read, and no prompt of Claude Code's in it. */
export function gateVerdict(
  lane: GateLane | null,
  read: { bus?: BusSession; error?: true },
  nowMs: number = Date.now(),
): GateVerdict {
  if (!lane) return { ok: true }
  if (lane.sharedConversation) return { ok: false, reason: 'shared-conversation' }
  if (read.error) return { ok: false, reason: 'read-failed' }
  const bus = read.bus
  // NO DESCRIPTOR. One seen before and gone now cannot be read. One never seen means the CLI has not
  // finished starting: a startup dialog (workspace trust, a `.mcp.json` server, a settings error, the
  // bypass warning) is drawn before the descriptor is written, and a paste plus Return answers it:
  // trust and bypass exit Claude Code, a settings error starts a turn (review 2 N1, probed on
  // 2.1.340). Held with no age limit, since a dialog can stay open for hours; the tailer marks the
  // lane `startupScreen` after 10 s so the person is told. Only a lane known not to write one is let
  // through.
  if (!bus) {
    if (lane.descriptorSeen) return { ok: false, reason: 'no-descriptor' }
    return lane.descriptorExpected === false ? { ok: true } : { ok: false, reason: 'not-started' }
  }
  if (bus.status === 'waiting') return { ok: false, reason: 'waiting', bus }
  if (!TYPEABLE_STATUSES.has(bus.status)) return { ok: false, reason: 'unknown-status', bus }
  if (lane.lastWaitingAt !== undefined && nowMs - lane.lastWaitingAt < WAITING_SETTLE_MS) return { ok: false, reason: 'settling', bus }
  return { ok: true, bus }
}


export interface SubmitWriterDeps {
  isAlive(id: string): boolean
  write(id: string, data: string): void
  gateLane(id: string): GateLane | null
  /** `pin`: the match by id found a process other than the pty's (`readLaneDescriptorSync`).
   *  `unpin`: the pinned process is gone; drop the pin (before taking `pin`, if both). */
  noteGateRead(id: string, bus: BusSession | undefined, pin?: { pid: number; startedAt?: number }, unpin?: true): void
  /** Settle the ledger entry `key` (lane-holds.ts) once its bytes are written (review 2 N4). The
   *  renderer settles it too, after the invoke resolves; a renderer that dies between the two would
   *  otherwise leave it owed, and the next renderer would type it a second time. */
  settle?(key: string): void
  /** Injected for tests; the real one reads `~/.claude/sessions`. */
  read?: (lane: GateLane) => { bus?: BusSession; pin?: { pid: number; startedAt?: number }; unpin?: true; error?: true }
  log?: (line: string) => void
  now?: () => number
}

/** Operator's write path into a lane: `written` once the bytes went to the pty, `held` when the gate
 *  refused them (nothing was written; the renderer keeps the message and asks again), `gone` when the
 *  pty has ended (nothing to write into; the renderer's verdict reports the message). `ledgerKey`
 *  names the submission's ledger entry, settled here right after the write.
 *
 *  A refusal is logged once per lane and reason, then again only after a write went through, so a
 *  message held for an hour on a prompt is one line, not one every quarter second. */
export function createSubmitWriter(d: SubmitWriterDeps): (id: string, data: string, ledgerKey?: string) => SubmitWriteResult {
  const read = d.read ?? ((lane: GateLane) => readLaneDescriptorSync(lane))
  const log = d.log ?? ((line: string) => console.warn(line))
  const logged = new Map<string, GateRefusal>()
  return (id, data, ledgerKey) => {
    if (!d.isAlive(id)) return 'gone'
    const lane = d.gateLane(id)
    const r: { bus?: BusSession; pin?: { pid: number; startedAt?: number }; unpin?: true; error?: true } = lane ? read(lane) : {}
    const nowMs = (d.now ?? Date.now)()
    // Noted before the verdict: a `waiting` read now starts the settle period for the next write.
    if (r.bus || r.unpin) d.noteGateRead(id, r.bus, r.pin, r.unpin)
    // Asked again: the read may have found the lane in another lane's conversation (review D1).
    const v = gateVerdict(lane && (d.gateLane(id) ?? lane), r, nowMs)
    if (!v.ok) {
      if (logged.get(id) !== v.reason) {
        logged.set(id, v.reason)
        log(`[write-gate] held a write to ${id}: ${v.reason}${v.bus ? ` (status ${v.bus.status}${v.bus.waitingFor ? `, ${v.bus.waitingFor}` : ''})` : ''}`)
      }
      return { held: v.reason }
    }
    logged.delete(id)
    d.write(id, data)
    if (ledgerKey) {
      try { d.settle?.(ledgerKey) } catch (e) { log(`[write-gate] could not settle ${ledgerKey}: ${String(e)}`) }
    }
    return 'written'
  }
}
