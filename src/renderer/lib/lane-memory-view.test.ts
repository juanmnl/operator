import { describe, it, expect } from 'vitest'
import { formatElapsed, formatMb, memoryRows, memoryTotals } from './lane-memory-view'
import type { MemorySnapshot } from '../../shared/types'

const snap: MemorySnapshot = {
  at: '2026-12-04T22:00:00.000Z',
  app: { mainMb: 200, rendererMb: 1300, helpersMb: 90 },
  lanes: [
    { terminalId: 't1', cliMb: 230, serverMb: 60, processesMb: 0, processes: [], totalMb: 290 },
    { terminalId: 't2', cliMb: 370, serverMb: 60, processesMb: 1568, processes: [{ pid: 9, mb: 1169, elapsedSec: 42, command: 'node vitest' }], totalMb: 1998 },
    { terminalId: 'gone', cliMb: 1, serverMb: 1, processesMb: 0, processes: [], totalMb: 2 },
  ],
}

describe('the memory section', () => {
  it('formats sizes and ages', () => {
    expect(formatMb(412)).toBe('412 MB')
    expect(formatMb(1998)).toBe('2.0 GB')
    expect([formatElapsed(42), formatElapsed(1020), formatElapsed(5 * 3600), formatElapsed(8 * 86400 + 5)]).toEqual(['42 s', '17 min', '5 h', '8 d'])
  })

  it('joins lanes with their names, largest first, and drops a lane the view no longer has', () => {
    const rows = memoryRows(snap, [
      { terminalId: 't1', name: 'Infra', project: 'mantel', kept: 'it has background tasks running', canSuspend: false },
      { terminalId: 't2', name: 'Design', project: 'mantel', kept: 'it is running', canSuspend: false },
    ])
    expect(rows.map((r) => r.name)).toEqual(['Design', 'Infra'])
    expect(rows[1].kept).toBe('it has background tasks running')
  })

  it('totals the app and the lanes', () => {
    expect(memoryTotals(snap)).toEqual({ appMb: 1590, cliMb: 601, serverMb: 121, processesMb: 1568, totalMb: 3880 })
  })
})
