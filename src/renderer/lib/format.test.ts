import { describe, it, expect } from 'vitest'
import { relativeTime, fmtCost, fmtTokens, modelLabel, fmtDuration, fmtDur, isInjectedTurn, tildePath } from './format'

// relativeTime is anchored to Date.now(); build isos as offsets from "now" so the
// tests are deterministic regardless of wall-clock.
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const DAY = 86_400_000

describe('relativeTime', () => {
  it('defaults to "just now" under a minute', () => {
    expect(relativeTime(ago(5_000))).toBe('just now')
    expect(relativeTime(ago(0))).toBe('just now')
  })

  it('renders seconds under a minute when subMinuteSeconds is set', () => {
    expect(relativeTime(ago(5_000), { subMinuteSeconds: true })).toBe('5s ago')
  })

  it('clamps future timestamps to the floor', () => {
    expect(relativeTime(new Date(Date.now() + 10_000).toISOString())).toBe('just now')
  })

  it('steps through minutes, hours, and days', () => {
    expect(relativeTime(ago(5 * 60_000))).toBe('5m ago')
    expect(relativeTime(ago(3 * 3_600_000))).toBe('3h ago')
    expect(relativeTime(ago(2 * 86_400_000))).toBe('2d ago')
  })

  it('climbs to weeks, months and years for long spans', () => {
    expect(relativeTime(ago(6 * DAY))).toBe('6d ago')
    expect(relativeTime(ago(7 * DAY))).toBe('1w ago') // days stop at 7
    expect(relativeTime(ago(31 * DAY))).toBe('4w ago') // last week rung
    expect(relativeTime(ago(32 * DAY))).toBe('1mo ago') // …and the first month rung
    expect(relativeTime(ago(127 * DAY))).toBe('4mo ago') // the case that motivated this
    expect(relativeTime(ago(350 * DAY))).toBe('11mo ago') // months stop at 12
    expect(relativeTime(ago(365 * DAY))).toBe('1y ago')
    expect(relativeTime(ago(3 * 365 * DAY))).toBe('3y ago')
  })
})

describe('fmtCost', () => {
  it('scales precision to magnitude', () => {
    expect(fmtCost(0)).toBe('$0.000')
    expect(fmtCost(0.123)).toBe('$0.123')
    expect(fmtCost(12.345)).toBe('$12.35') // 2dp rounds
    expect(fmtCost(123.4)).toBe('$123')
  })
})

describe('fmtTokens', () => {
  it('applies SI suffixes', () => {
    expect(fmtTokens(999)).toBe('999')
    expect(fmtTokens(1_000)).toBe('1.0k')
    expect(fmtTokens(1_500_000)).toBe('1.5M')
    expect(fmtTokens(1_234_567_890)).toBe('1.23B')
  })
})

describe('modelLabel', () => {
  it('strips the claude- prefix and spaces dashes', () => {
    expect(modelLabel('claude-opus-4-8')).toBe('opus 4 8')
    expect(modelLabel('gpt-4o')).toBe('gpt 4o')
    expect(modelLabel('')).toBe('')
  })
})

describe('fmtDuration', () => {
  it('formats coarse durations with an em-dash floor', () => {
    expect(fmtDuration(0)).toBe('—')
    expect(fmtDuration(-5)).toBe('—')
    expect(fmtDuration(45_000)).toBe('45s')
    expect(fmtDuration(12 * 60_000)).toBe('12m')
    expect(fmtDuration(2 * 3_600_000 + 30 * 60_000)).toBe('2h 30m')
  })
})

describe('fmtDur', () => {
  it('formats fine durations across unit boundaries', () => {
    expect(fmtDur(999)).toBe('999ms')
    expect(fmtDur(1_500)).toBe('1.5s') // 1 decimal under 10s
    expect(fmtDur(35_000)).toBe('35s') // no decimal from 10s
    expect(fmtDur(60_000)).toBe('1m') // exact minute drops seconds
    expect(fmtDur(65_000)).toBe('1m 5s')
  })
})

describe('isInjectedTurn', () => {
  it('matches Claude Code plumbing turns by exact prefix', () => {
    expect(isInjectedTurn('<local-command-caveat>Caveat: …')).toBe(true)
    expect(isInjectedTurn('  <command-name>/model</command-name>')).toBe(true)
    // The command's OUTPUT is injected too — it rendered as a fourth "YOU" turn, ANSI and all.
    expect(isInjectedTurn('<local-command-stdout>Set model to \x1b[1mSonnet 5\x1b[22m</local-command-stdout>')).toBe(true)
    expect(isInjectedTurn('<system-reminder>…')).toBe(true)
    expect(isInjectedTurn('<synthetic>')).toBe(true)
  })
  it('does NOT match genuine prompts that merely start with markup', () => {
    expect(isInjectedTurn('<Modal> crashes on mount, why?')).toBe(false)
    expect(isInjectedTurn('fix the header')).toBe(false)
  })
})

describe('tildePath', () => {
  const HOME = '/Users/jane'

  it('shows the home folder and what is under it with ~', () => {
    expect(tildePath('/Users/jane', HOME)).toBe('~')
    expect(tildePath('/Users/jane/', HOME)).toBe('~/')
    expect(tildePath('/Users/jane/Developer/operator', HOME)).toBe('~/Developer/operator')
  })

  it('leaves every other path as it is', () => {
    for (const path of [
      '/Users/Shared/artifacts-test', '/Users/Shared', '/Users/john/app', '/Users',
      '/Users/janet/app', '/Users/janet', '/Users/jane.old/app', '/Users/Jane2',
      '/private/tmp/x', '/opt/tools/repo', '/Volumes/disk/Users/jane/app', 'Users/jane/app', '',
    ]) expect(tildePath(path, HOME)).toBe(path)
  })

  it('takes a home with a trailing slash, and one that is not in /Users', () => {
    expect(tildePath('/Users/jane/app', '/Users/jane/')).toBe('~/app')
    expect(tildePath('/Users/jane', '/Users/jane//')).toBe('~')
    expect(tildePath('/Volumes/work/jane/app', '/Volumes/work/jane')).toBe('~/app')
    expect(tildePath('/home/jane/src', '/home/jane')).toBe('~/src')
    expect(tildePath('/Users/jane/app', '/home/jane')).toBe('/Users/jane/app')
  })

  it('shows the full path when the home is empty, missing or no folder of its own', () => {
    for (const home of ['', '/', 'jane', undefined]) expect(tildePath('/Users/jane/app', home)).toBe('/Users/jane/app')
  })

  it('takes the home from the bridge, and works without one', () => {
    const w = window as { operator?: unknown }
    const before = w.operator
    try {
      w.operator = { homeDir: () => HOME }
      expect([tildePath('/Users/jane/app'), tildePath('/Users/Shared/app')]).toEqual(['~/app', '/Users/Shared/app'])
      w.operator = {}
      expect(tildePath('/Users/jane/app')).toBe('/Users/jane/app')
      delete w.operator
      expect(tildePath('/Users/jane/app')).toBe('/Users/jane/app')
    } finally {
      if (before === undefined) delete w.operator
      else w.operator = before
    }
  })

  it('is the only place that shortens a home folder: no component has a pattern of its own', () => {
    const sources = import.meta.glob('../**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
    const own = Object.entries(sources).filter(([path, text]) => !/\.test\.tsx?$/.test(path) && /\\\/(Users|home)\b|\(\?:Users\|/.test(text)).map(([path]) => path)
    expect(Object.keys(sources).length).toBeGreaterThan(100)
    expect(own).toEqual([])
  })
})
