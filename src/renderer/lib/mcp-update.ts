// A LANE WHOSE MCP CONFIGURATION CHANGED SINCE IT STARTED, and what may be done about it.
//
// A running Claude Code keeps the MCP servers it started with: an added or edited server reaches it
// only by a restart, and a removed or disabled one stays connected until the process ends
// (dev/results/mcp-change-probe-2026-12-09.md). Main records each lane's servers at spawn and
// re-reads the same files about once a minute (electron/src/main/mcp-config.ts). These are the
// decisions the view makes from the two readings, pure so they are tested rather than clicked.
// The restart itself is the CLI update's (lib/cli-update `handleRestartLane` path, same rules).

import type { McpPrint } from '../../shared/types'
import { isOutOfDate } from './cli-update'

export interface McpChange {
  /** On now, and the lane does not have it. Needs no approval: a restart starts it with no dialog. */
  added: string[]
  /** A project `.mcp.json` server nobody approved yet. A restart stops at Claude Code's approval
   *  dialog, whose default drops it, so only the person can take this one. */
  needsApproval: string[]
  /** On at spawn and now, with a different definition. The lane runs the old one. */
  edited: string[]
  /** On at spawn and gone or off now. The lane keeps it connected until it restarts. */
  removed: string[]
}

/** What changed between the lane's spawn print and now, or null for nothing to act on.
 *
 *  UNKNOWN IS NOT A CHANGE. Either print missing or unreadable (a lane spawned before prints
 *  existed, a file half-written) gives null, never a guess.
 *
 *  Not changes, on purpose:
 *  - a plugin server that appears: a running session starts an enabled plugin's servers by itself
 *    within seconds (probe section 2);
 *  - a project server that was pending at spawn and is on now: the lane's own startup dialog most
 *    likely approved it, which writes the same setting;
 *  - anything about a server that is not on at spawn and not on now. */
export function diffMcp(spawn: McpPrint | null | undefined, now: McpPrint | null | undefined): McpChange | null {
  if (!spawn || !now) return null
  const change: McpChange = { added: [], needsApproval: [], edited: [], removed: [] }
  for (const name of Object.keys(now).sort()) {
    const n = now[name]
    const s = spawn[name] as McpPrint[string] | undefined
    if (n.state === 'on') {
      if (s?.state === 'on') {
        if (s.hash !== n.hash) change.edited.push(name)
      } else if (s?.state === 'pending') {
        // Approved since spawn, most likely in this lane's own startup dialog: it has it.
      } else if (n.scope !== 'plugin') {
        change.added.push(name)
      }
    } else if (n.state === 'pending' && s?.state !== 'on' && s?.state !== 'pending') {
      change.needsApproval.push(name)
    }
  }
  for (const name of Object.keys(spawn).sort()) {
    if (spawn[name].state === 'on' && now[name]?.state !== 'on') change.removed.push(name)
  }
  const any = change.added.length + change.needsApproval.length + change.edited.length + change.removed.length
  return any ? change : null
}

/** May auto-restart take this lane for its MCP change? Only for servers it lacks or runs an old
 *  definition of, and never when the restart would stop at an approval dialog. A removal alone is
 *  never automatic: the person decides when a connected server goes away. */
export function mcpAutoRestart(change: McpChange | null): boolean {
  return !!change && change.needsApproval.length === 0 && (change.added.length + change.edited.length) > 0
}

/** `github`, `github and linear`, `github, linear and 2 more`. */
function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return names.length === 3 ? `${names[0]}, ${names[1]} and ${names[2]}` : `${names[0]}, ${names[1]} and ${names.length - 2} more`
}

const server = (names: readonly string[]) => `MCP server${names.length === 1 ? '' : 's'} ${nameList(names)}`

/** One phrase per kind of change, for the header, the menus and the palette. */
export function mcpChangeParts(change: McpChange): string[] {
  const parts: string[] = []
  if (change.added.length) parts.push(`${server(change.added)} added`)
  if (change.edited.length) parts.push(`${server(change.edited)} changed`)
  if (change.needsApproval.length) {
    parts.push(`${server(change.needsApproval)} added, Claude Code will ask to approve ${change.needsApproval.length === 1 ? 'it' : 'them'}`)
  }
  if (change.removed.length) parts.push(`${server(change.removed)} removed, still connected in this lane`)
  return parts
}

/** Why this lane would restart, or null: a newer Claude Code installed (`cli`, the version), MCP
 *  changes since it started (`mcp`), or both. */
export interface LaneUpdate { cli: string | null; mcp: McpChange | null }

export function laneUpdate(
  lane: { claudeVersion?: string | null; mcpServers?: McpPrint | null; ended?: boolean },
  installedCli: string | null | undefined,
  mcpNow: McpPrint | null | undefined,
): LaneUpdate | null {
  if (lane.ended) return null
  const cli = installedCli && isOutOfDate(lane.claudeVersion, installedCli) ? installedCli : null
  const mcp = diffMcp(lane.mcpServers, mcpNow)
  return cli || mcp ? { cli, mcp } : null
}

/** The header affordance's text when the lane is out of date on the CLI, its MCP servers, or both.
 *  One restart takes both. */
export function laneUpdateLabel(u: LaneUpdate, stops?: string | null): string {
  return [
    ...(u.cli ? [`Claude Code ${u.cli} available`] : []),
    ...(u.mcp ? mcpChangeParts(u.mcp) : []),
    // What the click ends with the process (lib/cli-update `restartStops`), on the control itself.
    stops ? `Restart (${stops})` : 'Restart',
  ].join(' · ')
}

/** The verb: `Restart <lane> on Claude Code <v>`, as it read before MCP changes were offered, or
 *  `Restart <lane> to load MCP changes`. The palette shows the changes on its second line. */
export function laneUpdateHead(u: LaneUpdate, laneName?: string): string {
  const who = laneName ? `Restart ${laneName}` : 'Restart'
  return u.cli ? `${who} on Claude Code ${u.cli}` : `${who} to load MCP changes`
}

/** A menu item has no second line, so the MCP changes are named in the label. */
export function laneUpdateMenuLabel(u: LaneUpdate, laneName?: string): string {
  return [laneUpdateHead(u, laneName), ...(u.mcp ? mcpChangeParts(u.mcp) : [])].join(' · ')
}

/** The longer text: what changed and what the restart does. */
export function laneUpdateDetail(u: LaneUpdate, runningCli?: string | null, stops?: string | null): string {
  return [
    ...(u.cli && runningCli ? [`Running ${runningCli}`] : []),
    ...(u.mcp ? mcpChangeParts(u.mcp) : []),
    ...(stops ? [stops] : []),
    'resumes the same conversation',
  ].join(' · ')
}
