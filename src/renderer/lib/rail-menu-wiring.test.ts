import { describe, it, expect } from 'vitest'

// The rail's project ⋯ menu in DashboardView (Review of scale-back batch 1, 2026-12-07). DashboardView
// has no unit tests of its own, so the wiring is pinned against its source, as
// lifecycle-wiring.test.ts does.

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

describe('M3: at 70 the project ⋯ menu carries "Add an agent…" first', () => {
  const items = bodyOf('railMenuItems')

  it('lists it before every other item, only while the rail is collapsed', () => {
    const add = items.indexOf("label: 'Add an agent…'")
    expect(add).toBeGreaterThan(-1)
    expect(add).toBeLessThan(items.indexOf("label: 'Reveal in Finder'"))
    expect(items).toMatch(/\.\.\.\(railCollapsed && at[^?]*\? \[\{\s*id: 'add-agent'/)
  })

  it('does what the 264 `+` does: the agents menu with idle lanes, the roster without', () => {
    expect(items).toMatch(/if \(idleRoles\(project, allSidebarSessions\)\.length\) setLaneMenu\(\{ projectId: project\.id, \.\.\.at \}\)\s*else handleAddLane\(project\.id\)/)
  })

  it('the rail is told the same collapsed state the menu reads', () => {
    expect(src).toMatch(/collapsed=\{railCollapsed\}/)
    expect(bodyOf('railCollapsed')).toContain("contentMode === 'gallery' || sidebarCollapsed")
  })
})

describe('L2: nothing offers to add an agent to a project that is closing', () => {
  it('the ⋯ menu leaves the entry out while the project is closing', () => {
    expect(bodyOf('railMenuItems')).toMatch(/railCollapsed && at && !closingProjects\.has\(project\.id\) \? \[\{\s*id: 'add-agent'/)
  })
})
