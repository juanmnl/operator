import { describe, it, expect } from 'vitest'

// Lane-alert wiring in DashboardView (needs-you review, 2026-12-07). DashboardView has no unit tests
// of its own, so these rules are pinned against its source, as lifecycle-wiring.test.ts does.

const SOURCES = import.meta.glob('../views/DashboardView.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const raw = Object.values(SOURCES)[0]

/** Comments stripped, so the checks read code and not the prose about it. */
const src = raw
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(Math.max(0, m.length - p1.length)))

/** The text of `const <name> = …` up to the next top-level `const` of the component. */
function bodyOf(name: string): string {
  const at = src.search(new RegExp(`const ${name}(: [^=]+)? = `))
  expect(at, `${name} is declared`).toBeGreaterThan(-1)
  const next = src.indexOf('\n  const ', at + 1)
  return src.slice(at, next === -1 ? undefined : next)
}

describe('queued dispatches keep who dispatched them (review M3)', () => {
  it('addProjectTask takes fromRoleId and stamps it on the task', () => {
    const add = bodyOf('addProjectTask')
    expect(add).toMatch(/source\?: ProjectTask\['source'\], fromRoleId\?: string, id\?: string\)/)
    expect(add).toContain('...(fromRoleId ? { fromRoleId } : {})')
  })

  it('every queue path in the dispatch delivery passes it', () => {
    const calls = src.match(/\baddTask\([^)]*\)/g) ?? []
    expect(calls.length).toBeGreaterThanOrEqual(2) // the plain queue/failed launch, and the retire's queued task
    for (const c of calls) expect(c).toMatch(/, taskFrom, taskId\)$/)
    // And the running ones take the same value, not the live tab's role.
    for (const c of src.match(/\baddRunning\([^\n]*/g) ?? []) expect(c).toMatch(/, taskFrom, taskId\)/)
  })

  it('the dispatcher comes from the record first, then the sending tab', () => {
    expect(src).toContain('const taskFrom = fromRoleId ?? srcTab?.roleId')
  })

  it('an approval, a retry and an assign pass the record’s fromRoleId, not only a live tab', () => {
    for (const name of ['approveDispatch', 'retryDispatch', 'assignDispatch']) {
      expect(bodyOf(name), name).toContain('fromRoleId: rec.fromRoleId')
    }
  })

  it('starting a queued task keeps its fields (markTasksRunning spreads the task)', () => {
    expect(bodyOf('markTasksRunning')).toMatch(/\{ \.\.\.t, status: 'running' as const/)
  })
})

describe('a notification click opens the lane by its key (review L5)', () => {
  it('looks the tab up by key, so a lane resumed in place since the notice still opens', () => {
    const at = src.indexOf('window.operator.onNeedsYouOpen?.(')
    expect(at).toBeGreaterThan(-1)
    const handler = src.slice(at, src.indexOf('}), [])', at))
    expect(handler).toContain('t.key === laneKey')
    expect(handler).not.toMatch(/t\.id === /)
  })
})

describe('a failed kill does not leave the lane marked handled (review L6)', () => {
  it('the close kills through killLane, which forgets the gone mark on a rejection', () => {
    const close = src.slice(src.indexOf('const killLane = '), src.indexOf('const finish = () => (tab?.projectId'))
    expect(close).toContain('.catch(')
    expect(close).toContain('forgetGone(terminalId)')
    expect(close).toContain('throw e')
    const after = src.slice(src.indexOf('const finish = () => (tab?.projectId'), src.indexOf('delete doneReportsRef.current[terminalId]'))
    expect(after).not.toContain('window.operator.terminalKill(')
    expect(after.match(/await killLane\(\)/g)).toHaveLength(2)
  })
})

describe('permission prompts reach the coordinator like questions (approval state, 2026-12-07)', () => {
  it('the stall timer writes the line for the lane’s own stall kind, not always `asking`', () => {
    const timer = src.slice(src.indexOf('askingDue(askingBookRef.current'), src.indexOf('}, ANNOUNCE_TICK_MS)', src.indexOf('askingDue(askingBookRef.current')))
    expect(timer).toContain('const kind = stallKindOf(lane)')
    expect(timer).toContain('alertLine(kind, lane)')
    expect(timer).not.toContain("kind: 'asking'")
  })

  it('the alert lane carries the tool waiting for approval', () => {
    expect(bodyOf('alertLaneOf')).toContain('approvalTool: session?.approvalTool')
  })
})
