// A LANE ON AN OLDER CLAUDE CODE THAN THE ONE INSTALLED NOW, and what may be done about it.
//
// Claude Code updates itself underneath running lanes (`~/.local/share/claude/versions/<v>`, and
// the `claude` link moves). A lane keeps its old binary until its process restarts, and the only
// remedy was to end it and resume it by hand, once per lane. Main records the version each lane was
// spawned on and watches the installed one (electron/src/main/claude-version.ts). These are the
// decisions the view makes from those two readings, pure so they are tested rather than clicked.

import type { AgentSession } from '../../shared/types'
import { canAnnounceTo } from './comms'
import { waitingForUsageLimit } from './idle-suspend'

/** Compare `major.minor.patch` numerically; a release outranks its own prerelease. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const s = v.trim()
    const dash = s.indexOf('-')
    const core = dash < 0 ? s : s.slice(0, dash)
    return { nums: core.split('.').map((n) => Number.parseInt(n, 10) || 0), pre: dash < 0 ? '' : s.slice(dash + 1) }
  }
  const x = parse(a)
  const y = parse(b)
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0)
    if (d !== 0) return Math.sign(d)
  }
  if (x.pre === y.pre) return 0
  if (!x.pre) return 1
  if (!y.pre) return -1
  return x.pre < y.pre ? -1 : 1
}

/** Is this lane running an older Claude Code than the one installed?
 *
 *  Unknown on either side is NOT out of date. A lane spawned before versions were recorded, or a
 *  watcher that could not read the link, must not grow a Restart button on a guess. */
export function isOutOfDate(spawned: string | null | undefined, installed: string | null | undefined): boolean {
  if (!spawned || !installed) return false
  return compareVersions(spawned, installed) < 0
}

/** May this lane be restarted now?
 *
 *  BETWEEN TURNS ONLY, by the same predicate that gates a typed announcement (`canAnnounceTo`).
 *  That excludes a lane mid-turn or compacting, a lane blocked on a permission prompt (`approval`
 *  when Claude Code reports it, `running` otherwise: an unanswered `tool_use`), and a lane with a
 *  dialog open (`dialogOpen`). It also excludes a lane with a prompt still in the submit queue,
 *  which the restart would drop. */
export function canRestartLane(
  session: Pick<AgentSession, 'status' | 'phase' | 'dialogOpen' | 'startupScreen'> | undefined,
  pendingSubmission: boolean,
): boolean {
  return canAnnounceTo(session) && !pendingSubmission
}

export interface RestartCandidate {
  terminalId: string
  claudeVersion?: string | null
  ended?: boolean
  session?: Pick<AgentSession, 'status' | 'phase' | 'usageLimitAt' | 'dialogOpen' | 'startupScreen' | 'backgroundTasks'>
  pendingSubmission: boolean
  /** Has a Claude session id to `--resume`. A lane without one would restart into a blank session. */
  resumable: boolean
  /** Its MCP configuration changed in a way auto-restart may take (lib/mcp-update `mcpAutoRestart`). */
  mcpAuto?: boolean
  /** Auto-restart found a dev server on its ports, or could not read them, within
   *  `DEV_SERVER_RECHECK_MS` (`servingRecently`). */
  devServer?: boolean
}

/** How long a lane found serving a dev server is passed over before its ports are read again.
 *  Without it, auto-restart (one lane per tick, rail order) would pick the same serving lane every
 *  tick and never reach the lanes after it. */
export const DEV_SERVER_RECHECK_MS = 5 * 60_000

/** Was this lane found serving, or unreadable, recently enough to pass it over? */
export function servingRecently(foundAt: number | undefined, nowMs = Date.now()): boolean {
  return foundAt !== undefined && nowMs - foundAt < DEV_SERVER_RECHECK_MS
}

/** Manual restarts clicked while an automatic restart reads the lane's ports (review #3708 L1).
 *  The read marks the lane in flight, and a click then used to be dropped without a word. Now the
 *  click is kept, and when the read settles the automatic restart stands down and the click runs,
 *  once, however many came in (DashboardView `handleRestartLane`). */
export class PendingManualRestarts {
  /** Lanes whose port read is in flight, with the click that came in during it, if any. */
  private readonly reads = new Map<string, { held: boolean } | null>()

  begin(terminalId: string): void {
    this.reads.set(terminalId, null)
  }

  /** A click on a lane whose port read is in flight: kept, and true. False when no read is in
   *  flight, so the click goes ahead as usual. `held` sticks once any click asked for it. */
  defer(terminalId: string, held: boolean): boolean {
    if (!this.reads.has(terminalId)) return false
    this.reads.set(terminalId, { held: held || !!this.reads.get(terminalId)?.held })
    return true
  }

  /** The read settled: forgets the lane and hands back the click kept during the read, if any. */
  settle(terminalId: string): { held: boolean } | null {
    const click = this.reads.get(terminalId) ?? null
    this.reads.delete(terminalId)
    return click
  }
}

/** May the person restart this lane now, from the header, a menu or the palette? Not while it waits
 *  for a usage limit to reset: the restart ends the process, which cancels the wait
 *  (lib/idle-suspend). Background commands do not block it; the control says it stops them. */
export function canRestartByHand(lane: RestartCandidate, nowMs = Date.now()): boolean {
  return !lane.ended
    && lane.resumable
    && canRestartLane(lane.session, lane.pendingSubmission)
    && !waitingForUsageLimit(lane.session?.usageLimitAt, nowMs)
}

/** Background commands (`run_in_background`) and async agents the lane's CLI started and that have
 *  not finished, as main's transcript tracker counts them. */
export function backgroundWork(lane: Pick<RestartCandidate, 'session'>): number {
  return lane.session?.backgroundTasks ?? 0
}

/** What a restart by hand would stop, in words, or null when nothing: `stops 1 background command
 *  and the dev server on port 1428`. `backgroundTasks` also counts background agents, which are
 *  rare; they end with the process the same way. `serverPort` is a live port on the lane
 *  (`sessionPorts`). */
export function restartStops(backgroundTasks: number, serverPort?: number | null): string | null {
  const parts = [
    ...(backgroundTasks > 0 ? [`${backgroundTasks} background command${backgroundTasks === 1 ? '' : 's'}`] : []),
    ...(serverPort ? [`the dev server on port ${serverPort}`] : []),
  ]
  return parts.length ? `stops ${parts.join(' and ')}` : null
}

/** A menu's armed text for a restart that stops something: the click that follows ends it. */
export function restartConfirmLabel(stops: string): string {
  return `Restart ${stops} — click again`
}

/** May auto-restart take this lane now? The by-hand rules, and NO BACKGROUND WORK: ending the CLI
 *  ends a running `run_in_background` command (a dev server, a test run) with it, and the resumed
 *  session then reports "Background shell command didn't finish before the previous session ended"
 *  (dev/results/background-command-notice-2026-12-11.md). Suspend refuses the same lanes
 *  (lib/idle-suspend `suspendDecision`). A dev server the transcript does not track (`nohup … &`
 *  inside a foreground command) is read off the lane's ports at the moment of acting
 *  (DashboardView `autoRestartStillWanted`); a lane found serving carries `devServer`. */
export function restartGate(lane: RestartCandidate, nowMs = Date.now()): boolean {
  return canRestartByHand(lane, nowMs) && backgroundWork(lane) === 0 && !lane.devServer
}

/** Can this lane be restarted onto the installed version right now, automatically? */
export function restartable(lane: RestartCandidate, installed: string | null | undefined, nowMs = Date.now()): boolean {
  return isOutOfDate(lane.claudeVersion, installed) && restartGate(lane, nowMs)
}

/** The lane auto-restart takes next, or null: out of date on the CLI, or with an MCP change it may
 *  take. A lane that is both restarts once; the new process has the new version and the new servers.
 *
 *  ONE AT A TIME: nothing while a restart is in flight, so a fleet never restarts at once, and the
 *  first eligible lane in rail order goes next. */
export function pickAutoRestart(
  lanes: readonly RestartCandidate[],
  installed: string | null | undefined,
  restarting: boolean,
  nowMs = Date.now(),
): string | null {
  if (restarting) return null
  return lanes.find((l) => (isOutOfDate(l.claudeVersion, installed) || !!l.mcpAuto) && restartGate(l, nowMs))?.terminalId ?? null
}

/** How often auto-restart looks for a lane to take. One lane per tick at most. */
export const AUTO_RESTART_TICK_MS = 30_000

/** Launch options for a restart: the same lane, resumed. The same keys the launch and restore paths
 *  send, so `buildArgs` produces `--resume <id>` and the lane's own model, effort and permission
 *  mode; `projectId`/`roleId` keep its reports and replies stamped as that lane. */
export function restartLaunchOptions(
  lane: { model?: string; effort?: string; permissionMode?: string; projectId?: string; roleId?: string },
  claudeSessionId: string,
  extra: { orchestrationNote?: string; remoteControl: boolean; remoteControlName?: string; sessionName?: string; initialPrompt?: string },
): Record<string, unknown> {
  const o: Record<string, unknown> = { resumeSessionId: claudeSessionId }
  if (lane.permissionMode && lane.permissionMode !== 'default') o.permissionMode = lane.permissionMode
  if (lane.model) o.model = lane.model
  if (lane.effort) o.effort = lane.effort
  if (lane.projectId) o.projectId = lane.projectId
  if (lane.roleId) o.roleId = lane.roleId
  if (extra.orchestrationNote) o.orchestrationNote = extra.orchestrationNote
  o.remoteControl = extra.remoteControl
  if (extra.remoteControlName) o.remoteControlName = extra.remoteControlName
  // The same bus name it launched with (lib/bus-name), so a restart does not fall back to `<cwd>-<hex>`.
  if (extra.sessionName) o.sessionName = extra.sessionName
  // A suspended lane resumed by a message gets it as its opening prompt (lib/idle-suspend).
  if (extra.initialPrompt) o.initialPrompt = extra.initialPrompt
  return o
}

/** Swap a restarted lane's tab IN PLACE, so it keeps its slot in the rail. */
export function replaceTab<T extends { id: string }>(tabs: readonly T[], oldId: string, next: T): T[] {
  return tabs.map((t) => (t.id === oldId ? next : t))
}

/** Tasks stamped with the old terminal id follow the lane to the new one. Tasks keyed by Claude
 *  session id already match, because `--resume` keeps the id; this covers terminal-only stamps.
 *  Returns the same array when nothing changed, so a caller can skip the state update. */
export function rekeyTasks<T extends { terminalId?: string }>(tasks: readonly T[], oldId: string, newId: string): readonly T[] {
  if (!tasks.some((t) => t.terminalId === oldId)) return tasks
  return tasks.map((t) => (t.terminalId === oldId ? { ...t, terminalId: newId } : t))
}

/** The header affordance's text. */
export function cliUpdateLabel(installed: string): string {
  return `Claude Code ${installed} available · Restart`
}

export const AUTO_RESTART_KEY = 'operator.autoRestartOnCliUpdate'

/** Auto-restart idle lanes onto a new Claude Code or changed MCP servers. On unless the user turned it off: only a stored
 *  '0' disables it, so a copy that never touched the switch gets the default. */
export function autoRestartEnabled(): boolean {
  try { return localStorage.getItem(AUTO_RESTART_KEY) !== '0' } catch { return true }
}

export function setAutoRestartEnabled(on: boolean): void {
  try { localStorage.setItem(AUTO_RESTART_KEY, on ? '1' : '0') } catch { /* quota */ }
}
