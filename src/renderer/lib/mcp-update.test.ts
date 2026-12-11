import { describe, it, expect } from 'vitest'
import type { McpPrint, McpServerPrint } from '../../shared/types'
import {
  diffMcp, mcpAutoRestart, mcpChangeParts, laneUpdate, laneUpdateLabel, laneUpdateHead, laneUpdateMenuLabel, laneUpdateDetail,
} from './mcp-update'
import { pickAutoRestart, type RestartCandidate } from './cli-update'
import { laneActionItems } from './lane-actions'

const on = (hash: string, scope: McpServerPrint['scope'] = 'user'): McpServerPrint => ({ hash, scope, state: 'on' })
const pending = (hash: string): McpServerPrint => ({ hash, scope: 'project', state: 'pending' })
const off = (hash: string, scope: McpServerPrint['scope'] = 'project'): McpServerPrint => ({ hash, scope, state: 'off' })

describe('diffMcp', () => {
  const spawn: McpPrint = { remote: on('r1'), alpha: on('a1', 'project'), old: on('o1', 'local'), 'plugin:p1:pl': on('p1', 'plugin') }

  it('unknown on either side is no change, so nothing restarts on a guess', () => {
    expect(diffMcp(undefined, spawn)).toBeNull()
    expect(diffMcp(null, spawn)).toBeNull()
    expect(diffMcp(spawn, null)).toBeNull()
    expect(diffMcp(spawn, undefined)).toBeNull()
    expect(diffMcp(spawn, { ...spawn })).toBeNull()
  })

  it('names what was added, edited and removed, per server', () => {
    const now: McpPrint = { remote: on('r2'), alpha: on('a1', 'project'), added: on('n1', 'local') }
    expect(diffMcp(spawn, now)).toEqual({ added: ['added'], needsApproval: [], edited: ['remote'], removed: ['old', 'plugin:p1:pl'] })
  })

  it('a project server nobody approved is its own kind', () => {
    expect(diffMcp(spawn, { ...spawn, kappa: pending('k') })).toEqual({ added: [], needsApproval: ['kappa'], edited: [], removed: [] })
    // Taken off the rejected list: Claude Code asks again.
    expect(diffMcp({ ...spawn, kappa: off('k') }, { ...spawn, kappa: pending('k') })?.needsApproval).toEqual(['kappa'])
  })

  it('disabled or approval taken back is a removal: the lane keeps it connected', () => {
    expect(diffMcp(spawn, { ...spawn, alpha: off('a1') })?.removed).toEqual(['alpha'])
    expect(diffMcp(spawn, { ...spawn, alpha: pending('a1') })?.removed).toEqual(['alpha'])
  })

  it('no action: a plugin enabled since spawn, a server approved in the lane\'s own startup dialog, servers off both times', () => {
    expect(diffMcp(spawn, { ...spawn, 'plugin:p2:x': on('x', 'plugin') })).toBeNull()
    expect(diffMcp({ ...spawn, zeta: pending('z') }, { ...spawn, zeta: on('z', 'project') })).toBeNull()
    expect(diffMcp({ ...spawn, q: off('q1') }, { ...spawn, q: off('q2') })).toBeNull()
    expect(diffMcp({ ...spawn, q: pending('q1') }, { ...spawn, q: pending('q2') })).toBeNull()
  })
})

describe('what may restart on its own', () => {
  const c = (o: Partial<{ added: string[]; needsApproval: string[]; edited: string[]; removed: string[] }>) => ({ added: [], needsApproval: [], edited: [], removed: [], ...o })

  it('added or edited, with nothing to approve', () => {
    expect(mcpAutoRestart(c({ added: ['a'] }))).toBe(true)
    expect(mcpAutoRestart(c({ edited: ['a'] }))).toBe(true)
    expect(mcpAutoRestart(c({ edited: ['a'], removed: ['b'] }))).toBe(true)
  })

  it('never for a server that needs approval or a removal alone', () => {
    expect(mcpAutoRestart(c({ needsApproval: ['k'] }))).toBe(false)
    expect(mcpAutoRestart(c({ added: ['a'], needsApproval: ['k'] }))).toBe(false)
    expect(mcpAutoRestart(c({ removed: ['b'] }))).toBe(false)
    expect(mcpAutoRestart(null)).toBe(false)
  })
})

describe('auto-restart picks MCP lanes by the CLI rules, and a lane out of date on both restarts once', () => {
  const lane = (id: string, o: Partial<RestartCandidate> = {}): RestartCandidate => ({
    terminalId: id, claudeVersion: '2.1.340', session: { status: 'active', phase: 'waiting' }, pendingSubmission: false, resumable: true, ...o,
  })

  it('takes an MCP lane with no CLI update, between turns only, one at a time', () => {
    expect(pickAutoRestart([lane('t1', { mcpAuto: true })], null, false)).toBe('t1')
    expect(pickAutoRestart([lane('t1', { mcpAuto: true })], '2.1.340', false)).toBe('t1')
    expect(pickAutoRestart([lane('t1', { mcpAuto: true })], null, true)).toBeNull()
    expect(pickAutoRestart([lane('t1', { mcpAuto: true, session: { status: 'active', phase: 'running' } })], null, false)).toBeNull()
    expect(pickAutoRestart([lane('t1', { mcpAuto: true, pendingSubmission: true })], null, false)).toBeNull()
    expect(pickAutoRestart([lane('t1', { mcpAuto: true, resumable: false })], null, false)).toBeNull()
    expect(pickAutoRestart([lane('t1', { mcpAuto: true, ended: true })], null, false)).toBeNull()
    const limited = { status: 'active' as const, phase: 'waiting' as const, usageLimitAt: new Date(Date.now() - 60_000).toISOString() }
    expect(pickAutoRestart([lane('t1', { mcpAuto: true, session: limited })], null, false)).toBeNull()
    expect(pickAutoRestart([lane('t1')], null, false)).toBeNull()
  })

  it('never an MCP lane with background work: a restart would end its dev server or test run', () => {
    const bg = { status: 'active' as const, phase: 'waiting' as const, backgroundTasks: 1 }
    expect(pickAutoRestart([lane('t1', { mcpAuto: true, session: bg })], null, false)).toBeNull()
    expect(pickAutoRestart([lane('t1', { mcpAuto: true, claudeVersion: '2.1.339', session: bg }), lane('t2', { mcpAuto: true })], '2.1.340', false)).toBe('t2')
  })

  it('one pick for a lane with both reasons; the next tick sees a restart in flight', () => {
    const both = lane('t1', { claudeVersion: '2.1.339', mcpAuto: true })
    expect(pickAutoRestart([both, lane('t2', { mcpAuto: true })], '2.1.340', false)).toBe('t1')
    expect(pickAutoRestart([both], '2.1.340', true)).toBeNull()
  })
})

describe('the words', () => {
  const change = { added: ['github'], needsApproval: ['kappa'], edited: ['linear', 'serena', 'alpha'], removed: ['old'] }

  it('names the servers, says approval is asked for, says a removed one is still connected', () => {
    expect(mcpChangeParts(change)).toEqual([
      'MCP server github added',
      'MCP servers linear, serena and alpha changed',
      'MCP server kappa added, Claude Code will ask to approve it',
      'MCP server old removed, still connected in this lane',
    ])
    expect(mcpChangeParts({ added: [], needsApproval: [], edited: ['a', 'b', 'c', 'd'], removed: [] })).toEqual(['MCP servers a, b and 2 more changed'])
  })

  it('header, menu and palette; the CLI-only wording is unchanged', () => {
    const cliOnly = { cli: '2.1.341', mcp: null }
    expect(laneUpdateLabel(cliOnly)).toBe('Claude Code 2.1.341 available · Restart')
    expect(laneUpdateMenuLabel(cliOnly)).toBe('Restart on Claude Code 2.1.341')
    expect(laneUpdateHead(cliOnly, 'Code')).toBe('Restart Code on Claude Code 2.1.341')
    expect(laneUpdateDetail(cliOnly, '2.1.340')).toBe('Running 2.1.340 · resumes the same conversation')
    const mcpOnly = { cli: null, mcp: { added: ['github'], needsApproval: [], edited: [], removed: [] } }
    expect(laneUpdateLabel(mcpOnly)).toBe('MCP server github added · Restart')
    expect(laneUpdateMenuLabel(mcpOnly)).toBe('Restart to load MCP changes · MCP server github added')
    expect(laneUpdateHead(mcpOnly, 'Code')).toBe('Restart Code to load MCP changes')
    expect(laneUpdateLabel({ ...cliOnly, mcp: mcpOnly.mcp })).toBe('Claude Code 2.1.341 available · MCP server github added · Restart')
  })

  it('with something running, the header says what Restart stops, and the menu item arms first', () => {
    const u = { cli: '2.1.346', mcp: null }
    expect(laneUpdateLabel(u, 'stops the dev server on port 1428')).toBe('Claude Code 2.1.346 available · Restart (stops the dev server on port 1428)')
    expect(laneUpdateLabel(u, null)).toBe('Claude Code 2.1.346 available · Restart')
    expect(laneUpdateDetail(u, '2.1.345', 'stops 1 background command')).toBe('Running 2.1.345 · stops 1 background command · resumes the same conversation')
    const lane = { active: true, live: true, closable: true, canSuspend: false }
    const armed = laneActionItems({ ...lane, restart: { version: '2.1.346', canRestart: true, stops: 'stops 1 background command and the dev server on port 1428' } }).find((i) => i.action === 'restart')
    expect(armed).toMatchObject({ label: 'Restart on Claude Code 2.1.346', confirm: true, confirmLabel: 'Restart stops 1 background command and the dev server on port 1428 — click again', disabled: false })
    const plain = laneActionItems({ ...lane, restart: { version: '2.1.346', canRestart: true, stops: null } }).find((i) => i.action === 'restart')
    expect(plain?.confirm).toBeUndefined()
  })

  it('the lane menu takes the label; its CLI wording stays when no label is given', () => {
    const lane = { active: true, live: true, closable: true, canSuspend: false }
    const item = laneActionItems({ ...lane, restart: { label: 'Restart to load MCP changes · MCP server github added', canRestart: true } }).find((i) => i.action === 'restart')
    expect(item?.label).toBe('Restart to load MCP changes · MCP server github added')
    expect(laneActionItems({ ...lane, restart: { version: '2.1.341', canRestart: true } }).find((i) => i.action === 'restart')?.label).toBe('Restart on Claude Code 2.1.341')
  })
})

describe('laneUpdate', () => {
  const print: McpPrint = { remote: on('r1') }
  it('CLI, MCP, both, neither; never for an ended or suspended tab', () => {
    expect(laneUpdate({ claudeVersion: '2.1.340', mcpServers: print }, '2.1.341', print)).toEqual({ cli: '2.1.341', mcp: null })
    expect(laneUpdate({ claudeVersion: '2.1.341', mcpServers: print }, '2.1.341', { remote: on('r2') })?.mcp?.edited).toEqual(['remote'])
    expect(laneUpdate({ claudeVersion: '2.1.340', mcpServers: print }, '2.1.341', { remote: on('r2') })).toMatchObject({ cli: '2.1.341', mcp: { edited: ['remote'] } })
    expect(laneUpdate({ claudeVersion: '2.1.341', mcpServers: print }, '2.1.341', print)).toBeNull()
    expect(laneUpdate({ claudeVersion: '2.1.340', mcpServers: print, ended: true }, '2.1.341', { remote: on('r2') })).toBeNull()
    // A lane spawned before prints existed.
    expect(laneUpdate({ claudeVersion: '2.1.341' }, '2.1.341', { remote: on('r2') })).toBeNull()
  })
})

describe('wiring (DashboardView)', () => {
  const files = import.meta.glob(
    ['../views/DashboardView.tsx', '../../../electron/src/main/mcp-config.ts', '../../../electron/src/main/ipc.ts', '../../../electron/src/main/index.ts'],
    { query: '?raw', import: 'default', eager: true },
  ) as Record<string, string>
  const src = files['../views/DashboardView.tsx']

  it('the auto-restart tick no longer waits for a CLI version, and its candidates carry the MCP decision', () => {
    expect(src).toMatch(/useEffect\(\(\) => \{\n\s+if \(!reattachDone\) return\n\s+const tick = \(\) => \{\n\s+if \(!autoRestartEnabled\(\)\) return/)
    expect(src).toContain('mcpAuto: mcpAutoRestart(diffMcp(tab.mcpServers, mcpNowRef.current[tab.id]))')
  })

  it('a restart stores the new print with the new version', () => {
    expect(src).toMatch(/claudeVersion: result\.claudeVersion \?\? null,\n\s+\/\/ A restart reads the files again[^\n]*\n\s+mcpServers: result\.mcpServers \?\? null,/)
  })

  it('never runs `claude mcp list` or `get` (comments, which say not to, are left out)', () => {
    expect(Object.keys(files)).toHaveLength(4)
    for (const text of Object.values(files)) {
      const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
      expect(code).not.toMatch(/['"`]mcp['"`]\s*,\s*['"`](list|get)['"`]|mcp (list|get)/)
    }
  })
})
