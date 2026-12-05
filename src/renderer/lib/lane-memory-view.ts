import type { LaneMemory, MemorySnapshot } from '../../shared/types'

/** What the view knows about a lane that `ps` does not: its name, and why it is still running. */
export interface MemoryLaneInfo {
  terminalId: string
  name: string
  project: string
  /** Why the idle rules keep it running, in the rules' own words (lib/idle-suspend). */
  kept: string
  /** The lane menu's Suspend would be offered for it now. */
  canSuspend: boolean
}

export interface MemoryLaneRow extends LaneMemory, Omit<MemoryLaneInfo, 'terminalId'> {}

/** `1.3 GB` from 1024 MB up, `412 MB` below. */
export function formatMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`
}

/** How long a process has run: `42 s`, `17 min`, `5 h`, `8 d`. */
export function formatElapsed(sec: number): string {
  if (sec < 60) return `${sec} s`
  if (sec < 3600) return `${Math.floor(sec / 60)} min`
  if (sec < 86400) return `${Math.floor(sec / 3600)} h`
  return `${Math.floor(sec / 86400)} d`
}

/** The snapshot's lanes joined with what the view knows, largest first. A lane the view does not
 *  know (its tab closed between the two reads) is left out: there is nothing to call it. */
export function memoryRows(snapshot: MemorySnapshot, info: readonly MemoryLaneInfo[]): MemoryLaneRow[] {
  const byId = new Map(info.map((i) => [i.terminalId, i]))
  const rows: MemoryLaneRow[] = []
  for (const lane of snapshot.lanes) {
    const i = byId.get(lane.terminalId)
    if (i) rows.push({ ...lane, name: i.name, project: i.project, kept: i.kept, canSuspend: i.canSuspend })
  }
  return rows.sort((a, b) => b.totalMb - a.totalMb)
}

/** The page's totals: the app's own processes, and the lanes split three ways. */
export function memoryTotals(snapshot: MemorySnapshot): { appMb: number; cliMb: number; serverMb: number; processesMb: number; totalMb: number } {
  const appMb = snapshot.app.mainMb + snapshot.app.rendererMb + snapshot.app.helpersMb
  let cliMb = 0, serverMb = 0, processesMb = 0
  for (const l of snapshot.lanes) { cliMb += l.cliMb; serverMb += l.serverMb; processesMb += l.processesMb }
  return { appMb, cliMb, serverMb, processesMb, totalMb: appMb + cliMb + serverMb + processesMb }
}
