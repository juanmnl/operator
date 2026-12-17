// The announce pass's in-flight and pending handling (2026-12-17), checked at the view's source, as
// resume-into.test.ts does: the logic is in lib/comms and tested there; this checks it is used.
import { describe, it, expect } from 'vitest'

const view = (import.meta.glob('../views/DashboardView.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../views/DashboardView.tsx']
const body = (name: string, len = 6000) => {
  const at = view.indexOf(`const ${name} = `)
  expect(at, name).toBeGreaterThan(-1)
  return view.slice(at, at + len)
}

describe('the announce pass', () => {
  const pass = body('announcePass', 4000)

  it('drops a stale in-flight entry and logs it', () => {
    expect(pass).toMatch(/for \(const \{ id, ageMs \} of dropStaleInFlight\(inFlight, now\)\)/)
  })

  it('logs "in flight" with its age, first and every few minutes', () => {
    expect(pass).toMatch(/inFlightLogDue\(inFlightLoggedRef\.current\.get\(tab\.id\), now\)/)
    expect(pass).toMatch(/skip=in flight age=\$\{ageText/)
  })

  it('logs long-pending reports once per oldest report and reason', () => {
    expect(pass).toMatch(/reportsPendingLog\(waitingReportsFor\(tab, reportsRef\.current\), skip, now, announceOutcomeRef\.current\.get\(tab\.id\)\)/)
    expect(pass).toMatch(/pendingLoggedRef\.current\.get\(tab\.id\) !== long\.key/)
  })

  it('a pass ending after its entry was dropped leaves its successor\'s', () => {
    expect(pass).toMatch(/if \(inFlight\.get\(tab\.id\)\?\.token === entry\.token\) inFlight\.delete\(tab\.id\)/)
  })
})

describe('every line the pass writes is claimed until its reports are marked', () => {
  const serve = body('serveCoordinator', 12000)
  it('the alert, the stale summary and each report', () => {
    expect(serve.match(/if \(!claimLine\(claims, tab\.id, line\)\)/g)).toHaveLength(3)
    expect(serve.match(/finally \{ releaseLine\(claims, tab\.id, line\) \}/g)).toHaveLength(3)
  })
  it('the resubmit after a reattach too', () => {
    expect(view).toMatch(/if \(!claimLine\(announceClaimsRef\.current, o\.terminalId, o\.text\)\) return/)
  })
})
