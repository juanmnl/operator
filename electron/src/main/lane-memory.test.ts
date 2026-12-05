import { describe, it, expect } from 'vitest'
import { parseEtime, parseMemTable, laneMemoryOf, memorySnapshot, endable, backgroundOf } from './lane-memory'

// Shapes from this machine's `ps -axo pid,ppid,rss,etime,command` on 2026-12-04, paths shortened.
const PS = `  PID  PPID    RSS     ELAPSED COMMAND
 1435     1 205000 10-05:08:34 /Applications/Operator.app/Contents/MacOS/Operator
 1436  1435  54000 10-05:08:33 /Applications/Operator.app/Contents/Frameworks/Operator Helper.app/Contents/MacOS/Operator Helper --type=gpu-process
 1449  1435 1360000 10-05:08:33 /Applications/Operator.app/Contents/Frameworks/Operator Helper (Renderer).app/Contents/MacOS/Operator Helper (Renderer) --type=renderer
 2000  1435   2048    02:41:38 /bin/zsh -l -c claude --settings /Users/dev/.operator/sessions/a/settings.json
 2091  2000 256000    02:41:38 claude --settings /Users/dev/.operator/sessions/a/settings.json --mcp-config {"mcpServers":{"operator":{"command":"/Applications/Operator.app/Contents/MacOS/Operator","args":["--mcp-serve"]}}}
 2116  2091  35000    02:41:30 /Applications/Operator.app/Contents/MacOS/Operator --mcp-serve
 2133  2116  12000    02:41:30 /Applications/Operator.app/Contents/Frameworks/Operator Helper.app/Contents/MacOS/Operator Helper --type=gpu-process
 2200  2091   4096    02:41:15 /bin/zsh -c npm exec vite --port 1424 --strictPort
 2201  2200  51200    02:41:15 node /Users/dev/proj/node_modules/.bin/vite --port 1424 --strictPort
 2202  2201  20480    02:41:15 /Users/dev/proj/node_modules/@esbuild/darwin-arm64/bin/esbuild --service=0.25.0 --ping
 3000  1435   2048 08-07:00:44 /bin/zsh -l -c claude --settings /Users/dev/.operator/sessions/b/settings.json
 3001  3000 204800 08-07:00:44 claude --settings /Users/dev/.operator/sessions/b/settings.json
 9000     1 102400    00:10 node /Users/dev/unrelated/server.js
`

describe('lane memory from a ps snapshot', () => {
  const rows = parseMemTable(PS)

  it('reads elapsed time in every form ps prints', () => {
    expect(parseEtime('00:10')).toBe(10)
    expect(parseEtime('02:41:38')).toBe(2 * 3600 + 41 * 60 + 38)
    expect(parseEtime('10-05:08:34')).toBe(10 * 86400 + 5 * 3600 + 8 * 60 + 34)
    expect(parseEtime('ELAPSED')).toBe(0)
  })

  it('keeps a command with spaces whole and skips the header', () => {
    expect(rows).toHaveLength(13)
    expect(rows.find((r) => r.pid === 1449)?.command).toContain('Operator Helper (Renderer)')
  })

  it('splits a lane into the CLI, Operator\'s MCP server and what the lane started', () => {
    const m = laneMemoryOf(rows, 't1', 2000, '/Users/dev')
    expect(m.cliMb).toBe(252) // the pty shell and the CLI
    expect(m.serverMb).toBe(46) // the server and its helper
    expect(m.processes.map((p) => p.pid)).toEqual([2201, 2202, 2200]) // largest first
    expect(m.processesMb).toBe(50 + 20 + 4)
    expect(m.totalMb).toBe(252 + 46 + 74)
    expect(m.processes[0].command).toBe('node ~/proj/node_modules/.bin/vite --port 1424 --strictPort')
    expect(m.processes[0].elapsedSec).toBe(2 * 3600 + 41 * 60 + 15)
  })

  it('reports a lane with nothing under its CLI as having no processes', () => {
    const m = laneMemoryOf(rows, 't2', 3000)
    expect(m.processes).toEqual([])
    expect(m.cliMb).toBe(202)
  })

  it('counts the app\'s own processes apart from the lanes', () => {
    const s = memorySnapshot(rows, [{ id: 't1', pid: 2000 }, { id: 't2', pid: 3000 }, { id: 'dead', pid: 0 }], 1435)
    expect(s.app).toEqual({ mainMb: 200, rendererMb: 1328, helpersMb: 53 })
    expect(s.lanes.map((l) => l.terminalId)).toEqual(['t1', 't2'])
  })

  it('never offers the CLI, the MCP server or its helper for ending', () => {
    expect(backgroundOf(rows, 2000).map((r) => r.pid).sort()).toEqual([2200, 2201, 2202])
  })

  it('ends only pids that are this lane\'s own processes in the fresh snapshot', () => {
    // 2091 is the CLI, 2116 the server, 3001 another lane's CLI, 9000 unrelated, 1 is init.
    expect(endable(rows, 2000, [2201, 2202, 2091, 2116, 3001, 9000, 1, 424242])).toEqual([2201, 2202])
  })
})
