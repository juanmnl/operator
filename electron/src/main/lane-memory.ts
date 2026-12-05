// What each lane's processes hold in memory, and what the app's own processes hold.
//
// Measured 2026-12-04 on 0.29.0 after ten days with 12 lanes: the process tree was about 9 GB, and
// the largest part was not Operator or the Claude CLIs but what lanes had started under them
// (test runners, dev servers, bundlers). Nothing in the app showed it. This reads one `ps`
// snapshot and groups it by lane, so the Tuning page can.
//
// One `ps -axo pid,ppid,rss,etime,command` for every lane together. Never one `ps` or `lsof` per
// pid: with a dozen lanes that is a dozen process spawns per poll.
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import type { LaneMemory, LaneProcess, MemorySnapshot } from '../../../src/shared/types'

export interface MemRow { pid: number; ppid: number; rssKb: number; elapsedSec: number; command: string }

/** `[[dd-]hh:]mm:ss` as `ps` prints elapsed time, in seconds. */
export function parseEtime(s: string): number {
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(s.trim())
  if (!m) return 0
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4])
}

/** Parse `ps -axo pid,ppid,rss,etime,command`. The header and malformed rows are skipped. */
export function parseMemTable(stdout: string): MemRow[] {
  const rows: MemRow[] = []
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)
    if (!m) continue
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), rssKb: Number(m[3]), elapsedSec: parseEtime(m[4]), command: m[5] })
  }
  return rows
}

/** Every descendant of `root`, not `root` itself. A seen-set guards a snapshot that is not one
 *  consistent instant. */
export function descendants(rows: readonly MemRow[], root: number): MemRow[] {
  const byParent = new Map<number, MemRow[]>()
  for (const r of rows) {
    const list = byParent.get(r.ppid)
    if (list) list.push(r); else byParent.set(r.ppid, [r])
  }
  const out: MemRow[] = []
  const seen = new Set<number>([root])
  const queue = [root]
  while (queue.length) {
    for (const k of byParent.get(queue.shift()!) ?? []) {
      if (seen.has(k.pid)) continue
      seen.add(k.pid)
      out.push(k)
      queue.push(k.pid)
    }
  }
  return out
}

/** The Claude CLI, or the shell line that starts it. Judged on the command up to its first
 *  Operator flag: the rest holds the system prompt and the MCP config, which name `--mcp-serve` and
 *  anything else a prompt mentions. */
export function isCli(command: string): boolean {
  const head = command.split(/\s--(?:settings|append-system-prompt|mcp-config|session-id|resume)\b/)[0].trimEnd()
  return /(?:^|[\s/])claude$/.test(head)
}
/** Operator's MCP server for the lane, and the helper processes it has when run as Electron. */
const SERVER_RE = /--mcp-serve|Operator Helper|Electron Helper/
const isServer = (command: string): boolean => !isCli(command) && SERVER_RE.test(command)

const mb = (kb: number): number => Math.round(kb / 1024)
const short = (command: string, home: string): string => {
  const c = home ? command.split(home).join('~') : command
  return c.length > 160 ? `${c.slice(0, 159)}…` : c
}

/** The processes a lane started under its CLI: everything in the pty's subtree that is not the
 *  CLI, not Operator's MCP server and not the pty's own shell. These are what "End processes"
 *  ends, so the rule is here once and the kill reuses it. */
export function backgroundOf(rows: readonly MemRow[], shellPid: number): MemRow[] {
  const all = descendants(rows, shellPid)
  const servers = new Set<number>()
  for (const r of all) if (isServer(r.command)) { servers.add(r.pid); for (const d of descendants(rows, r.pid)) servers.add(d.pid) }
  return all.filter((r) => !servers.has(r.pid) && !isCli(r.command))
}

/** One lane's memory from a snapshot. `shellPid` is the pty's process. */
export function laneMemoryOf(rows: readonly MemRow[], terminalId: string, shellPid: number, home = homedir()): LaneMemory {
  const all = descendants(rows, shellPid)
  const self = rows.find((r) => r.pid === shellPid)
  const background = new Set(backgroundOf(rows, shellPid).map((r) => r.pid))
  let cliKb = self?.rssKb ?? 0
  let serverKb = 0
  const processes: LaneProcess[] = []
  for (const r of all) {
    if (background.has(r.pid)) processes.push({ pid: r.pid, mb: mb(r.rssKb), elapsedSec: r.elapsedSec, command: short(r.command, home) })
    else if (isCli(r.command)) cliKb += r.rssKb
    else serverKb += r.rssKb
  }
  processes.sort((a, b) => b.mb - a.mb)
  const processesMb = processes.reduce((n, p) => n + p.mb, 0)
  return { terminalId, cliMb: mb(cliKb), serverMb: mb(serverKb), processesMb, processes, totalMb: mb(cliKb) + mb(serverKb) + processesMb }
}

/** Every lane, and the app's own processes (main, renderer, helpers), from one snapshot. */
export function memorySnapshot(rows: readonly MemRow[], lanes: ReadonlyArray<{ id: string; pid: number }>, appPid: number, home = homedir()): MemorySnapshot {
  const shellPids = new Set(lanes.map((l) => l.pid))
  let rendererKb = 0
  let helpersKb = 0
  for (const r of rows) {
    if (r.ppid !== appPid || shellPids.has(r.pid)) continue
    if (/--type=renderer/.test(r.command)) rendererKb += r.rssKb
    else if (/--type=/.test(r.command)) helpersKb += r.rssKb
  }
  const main = rows.find((r) => r.pid === appPid)
  return {
    at: new Date().toISOString(),
    app: { mainMb: mb(main?.rssKb ?? 0), rendererMb: mb(rendererKb), helpersMb: mb(helpersKb) },
    lanes: lanes.filter((l) => l.pid > 0).map((l) => laneMemoryOf(rows, l.id, l.pid, home)),
  }
}

/** One `ps` snapshot. Empty on failure: this is a reading, and a missing one shows as no data. */
export function readMemTable(): Promise<MemRow[]> {
  return new Promise((resolve) => {
    execFile('ps', ['-axo', 'pid,ppid,rss,etime,command'], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? [] : parseMemTable(stdout))
    })
  })
}

/** The pids among `asked` that are, right now, processes this lane started. The list the renderer
 *  holds is seconds old and pids are reused, so the kill is decided on a fresh snapshot. */
export function endable(rows: readonly MemRow[], shellPid: number, asked: readonly number[]): number[] {
  const mine = new Set(backgroundOf(rows, shellPid).map((r) => r.pid))
  return asked.filter((pid) => Number.isInteger(pid) && pid > 1 && mine.has(pid))
}
