import { describe, it, expect, beforeEach } from 'vitest'
import type { MenuItemConstructorOptions } from 'electron'
import { createTray, trayTemplate, type MenuLike, type OperatorTray, type TrayLane, type TrayLike, type TrayProject } from './tray'
import { trayModel } from './tray-menu'

// THE TRAY ITSELF, with a stand-in for Electron's Tray and Menu. `refresh` runs on every session
// update from the tailer, so what is tested here is what the tray DOES with a stream of them: how
// many native menus it builds, what happens while the menu is open, and what a click reaches.

const projects: TrayProject[] = [
  { id: 'p-mantel', name: 'mantel', path: '/Users/x/Developer/mantel', roster: [{ id: 'operator', name: 'Operator' }, { id: 'review', name: 'Review' }] },
  { id: 'p-op', name: 'operator', path: '/Users/x/Developer/operator', roster: [{ id: 'code', name: 'Code' }] },
]
const lanes = (): TrayLane[] => [
  { terminalId: 't1', laneKey: 'k1', projectId: 'p-mantel', roleId: 'operator', cwd: '/Users/x/Developer/mantel', phase: 'waiting' },
  { terminalId: 't2', laneKey: 'k2', projectId: 'p-mantel', roleId: 'review', cwd: '/Users/x/.operator/worktrees/mantel-7f5340', phase: 'running' },
  { terminalId: 't3', laneKey: 'k3', projectId: 'p-op', roleId: 'code', cwd: '/Users/x/Developer/operator', phase: 'idle' },
]

interface FakeMenu extends MenuLike { template: MenuItemConstructorOptions[]; fire: (event: 'menu-will-show' | 'menu-will-close') => void }

let menus: FakeMenu[]
let set: FakeMenu[]
let titles: string[]
let destroyed: boolean
let shown: number
let opened: string[]
let quits: number
let errors: unknown[]
/** Set by a test: the next this-many menu builds throw. */
let failBuilds: number
let tray: OperatorTray

const labels = (m: FakeMenu): string[] => m.template.map((i) => (i.type === 'separator' ? '---' : String(i.label)))
const current = (): FakeMenu => set[set.length - 1]
const item = (m: FakeMenu, label: string): MenuItemConstructorOptions => {
  const found = m.template.find((i) => i.label === label)
  if (!found) throw new Error(`no item "${label}" in ${JSON.stringify(labels(m))}`)
  return found
}
const click = (m: FakeMenu, label: string) => (item(m, label).click as () => void)()
const tick = () => new Promise<void>((r) => setImmediate(r))

beforeEach(() => {
  menus = []; set = []; titles = []; destroyed = false; shown = 0; opened = []; quits = 0; errors = []; failBuilds = 0
  const fakeTray: TrayLike = {
    setToolTip: () => {},
    setContextMenu: (m) => { set.push(m as unknown as FakeMenu) },
    // Not part of what the tray may call: a title set by mistake would land here.
    ...({ setTitle: (t: string) => { titles.push(t) } } as object),
    setImage: () => {},
    isDestroyed: () => destroyed,
    destroy: () => { destroyed = true },
  }
  tray = createTray({
    showWindow: () => { shown += 1 },
    openLane: (key) => { opened.push(key) },
    quit: () => { quits += 1 },
    onError: (e) => { errors.push(e) },
    newTray: () => fakeTray,
    image: () => ({}) as Electron.NativeImage,
    buildMenu: (template) => {
      if (failBuilds > 0) { failBuilds -= 1; throw new Error('menu could not be built') }
      const handlers: Record<string, Array<() => void>> = {}
      const menu: FakeMenu = {
        template,
        on: (event, cb) => { (handlers[event] ??= []).push(cb) },
        fire: (event) => { for (const cb of handlers[event] ?? []) cb() },
      }
      menus.push(menu)
      return menu
    },
  })
})

describe('the menu it draws', () => {
  it('starts with no lanes, and keeps Show Operator and Quit Operator', () => {
    expect(labels(current())).toEqual(['No lanes running', '---', 'Show Operator', 'Quit Operator'])
    expect(item(current(), 'No lanes running').enabled).toBe(false)
  })

  it('draws the sections: headers that cannot be chosen, a row per lane', () => {
    tray.refresh([...lanes(), { terminalId: 't4', laneKey: 'k4', projectId: 'p-op', roleId: undefined, cwd: '/Users/x/Developer/operator', phase: 'asking' }], projects)
    expect(labels(current())).toEqual([
      'Needs you',
      'operator · Session · asking you',
      '---',
      'mantel',
      'Operator · your turn',
      'Review · running',
      '---',
      'operator',
      'Code · idle',
      '---',
      'Show Operator',
      'Quit Operator',
    ])
    for (const header of ['Needs you', 'mantel', 'operator']) expect(item(current(), header).enabled).toBe(false)
  })

  it('uses only plain native items, and no item has a submenu, with few lanes or many', () => {
    const deps = { showWindow: () => {}, openLane: () => {}, quit: () => {} }
    const twelve = Array.from({ length: 12 }, (_, i): TrayLane => ({ terminalId: `t${i}`, laneKey: `k${i}`, projectId: i % 2 ? 'p-op' : 'p-mantel', roleId: undefined, cwd: '/x', phase: i % 5 ? 'idle' : 'running' }))
    for (const fleet of [[], lanes(), twelve, twelve.map((l) => ({ ...l, phase: 'asking' }))]) {
      for (const i of trayTemplate(trayModel(fleet, projects), deps)) {
        // A submenu's close is reported as the menu's own (see tray.ts), so there must be none.
        expect(i.submenu).toBeUndefined()
        expect(i.type === undefined || i.type === 'separator').toBe(true)
        expect(Object.keys(i).filter((k) => !['label', 'enabled', 'click', 'type', 'toolTip'].includes(k))).toEqual([])
        // `role: 'quit'` would end the process without `before-quit`, where the quit guard asks.
        expect(i.role).toBeUndefined()
      }
    }
    // The twelve do fold: the check above saw the folded rows.
    expect(trayTemplate(trayModel(twelve, projects), deps).map((i) => i.label)).toContain('5 idle')
  })

  it('the menus the real tray sets have no submenu either, across a stream of updates', () => {
    const fleet = Array.from({ length: 14 }, (_, i): TrayLane => ({ terminalId: `t${i}`, laneKey: `k${i}`, projectId: i % 2 ? 'p-op' : 'p-mantel', roleId: undefined, cwd: '/x', phase: 'idle' }))
    for (let i = 0; i < fleet.length; i++) {
      fleet[i] = { ...fleet[i], phase: ['running', 'waiting', 'asking', 'idle'][i % 4] }
      tray.refresh(fleet.map((l) => ({ ...l })), projects)
    }
    expect(set.length).toBeGreaterThan(10)
    for (const m of set) for (const i of m.template) expect(i.submenu).toBeUndefined()
  })
})

describe('rebuilding', () => {
  it('builds one menu for a stream of updates that change nothing the menu shows', () => {
    tray.refresh(lanes(), projects)
    const built = menus.length
    for (let i = 0; i < 200; i++) tray.refresh(lanes().reverse(), projects)
    expect(menus.length).toBe(built)
    expect(set.length).toBe(built)
  })

  it('builds a new menu when a row changes, and only then', () => {
    tray.refresh(lanes(), projects)
    const built = menus.length
    const next = lanes()
    next[1].phase = 'waiting'
    tray.refresh(next, projects)
    tray.refresh(next, projects)
    expect(menus.length).toBe(built + 1)
    expect(labels(current())).toContain('Review · your turn')
  })

  it('a project renamed in projects.json changes its header', () => {
    tray.refresh(lanes(), projects)
    tray.refresh(lanes(), projects.map((p) => (p.id === 'p-op' ? { ...p, name: 'Operator app' } : p)))
    expect(labels(current())).toContain('Operator app')
  })

  it('does not replace the menu while it is open: the newest change is applied when it closes', async () => {
    tray.refresh(lanes(), projects)
    const openMenu = current()
    const built = menus.length
    openMenu.fire('menu-will-show')
    // A lane's phase changes twice and its project is closed, all while the menu is open.
    const a = lanes(); a[1].phase = 'asking'
    tray.refresh(a, projects)
    tray.refresh(lanes().slice(0, 2), projects)
    expect(menus.length).toBe(built)
    expect(current()).toBe(openMenu)
    openMenu.fire('menu-will-close')
    // Not inside the close event itself.
    expect(current()).toBe(openMenu)
    await tick()
    expect(menus.length).toBe(built + 1)
    expect(labels(current())).toEqual(['mantel', 'Operator · your turn', 'Review · running', '---', 'Show Operator', 'Quit Operator'])
  })

  it('with more than ten lanes, a change while the menu is open is applied only after it closes', async () => {
    // The case Review #5146 broke: past ten lanes the menu had a submenu, and its close was taken
    // for the menu's. There is no submenu now, so the only close is the menu's own.
    const fleet = (): TrayLane[] => Array.from({ length: 12 }, (_, i): TrayLane => ({ terminalId: `t${i}`, laneKey: `k${i}`, projectId: 'p-op', roleId: undefined, cwd: '/x', phase: 'idle' }))
    tray.refresh(fleet(), projects)
    const openMenu = current()
    expect(labels(openMenu)).toEqual(['operator', '12 idle', '---', 'Show Operator', 'Quit Operator'])
    const built = menus.length
    openMenu.fire('menu-will-show')
    const changed = fleet(); changed[3].phase = 'asking'
    tray.refresh(changed, projects)
    await tick()
    // Still the menu the person is looking at, and its row still answers.
    expect(current()).toBe(openMenu)
    expect(menus.length).toBe(built)
    click(openMenu, '12 idle')
    expect(opened).toEqual(['k0'])
    openMenu.fire('menu-will-close')
    await tick()
    expect(menus.length).toBe(built + 1)
    expect(labels(current()).slice(0, 4)).toEqual(['Needs you', 'operator · Session 6 · asking you', '---', 'operator'])
  })

  it('a close followed at once by another update leaves the newer menu on the tray', async () => {
    tray.refresh(lanes(), projects)
    const openMenu = current()
    openMenu.fire('menu-will-show')
    const older = lanes(); older[0].phase = 'asking'
    tray.refresh(older, projects)
    openMenu.fire('menu-will-close')
    // Before the held update is drawn, a newer one arrives.
    const newer = lanes(); newer[0].phase = 'running'
    tray.refresh(newer, projects)
    const afterNewer = menus.length
    await tick()
    // The older one is never drawn after it.
    expect(menus.length).toBe(afterNewer)
    expect(labels(current())).toContain('Operator · running')
    expect(menus.flatMap(labels)).not.toContain('mantel · Operator · asking you')
  })

  it('a menu opened again before the held update is drawn keeps waiting for the next close', async () => {
    tray.refresh(lanes(), projects)
    const openMenu = current()
    const built = menus.length
    openMenu.fire('menu-will-show')
    const a = lanes(); a[0].phase = 'asking'
    tray.refresh(a, projects)
    openMenu.fire('menu-will-close')
    openMenu.fire('menu-will-show')
    await tick()
    expect(menus.length).toBe(built)
    openMenu.fire('menu-will-close')
    await tick()
    expect(menus.length).toBe(built + 1)
    expect(labels(current())).toContain('mantel · Operator · asking you')
  })

  it('a menu closed with nothing changed is left as it is', async () => {
    tray.refresh(lanes(), projects)
    const built = menus.length
    current().fire('menu-will-show')
    tray.refresh(lanes(), projects)
    current().fire('menu-will-close')
    await tick()
    expect(menus.length).toBe(built)
  })

  it('nothing is built or set after the tray is destroyed, including a change that was waiting', async () => {
    tray.refresh(lanes(), projects)
    const built = menus.length
    current().fire('menu-will-show')
    tray.refresh([], projects)
    tray.destroy()
    current().fire('menu-will-close')
    await tick()
    tray.refresh([], projects)
    expect(menus.length).toBe(built)
  })
})

describe('a menu that cannot be built', () => {
  it('is tried again on the next update with the same rows, and the failure reaches the caller', () => {
    const built = menus.length
    failBuilds = 1
    expect(() => tray.refresh(lanes(), projects)).toThrow('menu could not be built')
    expect(menus.length).toBe(built)
    // The same rows again: not skipped as already shown.
    tray.refresh(lanes(), projects)
    expect(menus.length).toBe(built + 1)
    expect(labels(current())).toContain('Review · running')
  })

  it('a menu that cannot be set is tried again too', () => {
    const before = set.length
    failBuilds = 0
    const realSet = set.push.bind(set)
    let fail = true
    set.push = (...m) => { if (fail) { fail = false; throw new Error('tray is gone for a moment') } return realSet(...m) }
    expect(() => tray.refresh(lanes(), projects)).toThrow('tray is gone for a moment')
    tray.refresh(lanes(), projects)
    expect(set.length).toBe(before + 1)
  })

  it('after a held update, a failed build throws nothing, is reported, and is retried', async () => {
    tray.refresh(lanes(), projects)
    const openMenu = current()
    const built = menus.length
    openMenu.fire('menu-will-show')
    const a = lanes(); a[0].phase = 'asking'
    tray.refresh(a, projects)
    failBuilds = 1
    openMenu.fire('menu-will-close')
    // The draw runs on its own turn of the event loop: a throw there would be uncaught.
    await tick()
    expect(errors.map((e) => (e as Error).message)).toEqual(['menu could not be built'])
    expect(menus.length).toBe(built)
    // The next update with the same rows draws them.
    tray.refresh(a, projects)
    expect(menus.length).toBe(built + 1)
    expect(labels(current())).toContain('mantel · Operator · asking you')
    expect(errors).toHaveLength(1)
  })

  it('after a failed held draw, the next close alone retries it', async () => {
    tray.refresh(lanes(), projects)
    const openMenu = current()
    const built = menus.length
    openMenu.fire('menu-will-show')
    const a = lanes(); a[0].phase = 'asking'
    tray.refresh(a, projects)
    failBuilds = 1
    openMenu.fire('menu-will-close')
    await tick()
    openMenu.fire('menu-will-show')
    openMenu.fire('menu-will-close')
    await tick()
    expect(menus.length).toBe(built + 1)
    expect(labels(current())).toContain('mantel · Operator · asking you')
  })
})

describe('the icon', () => {
  it('gets no number or title beside it, whatever needs the person', () => {
    const a = lanes(); a[0].phase = 'asking'; a[2].phase = 'approval'
    tray.refresh(a, projects)
    expect(titles).toEqual([])
    expect(labels(current()).slice(0, 3)).toEqual(['Needs you', 'mantel · Operator · asking you', 'operator · Code · waiting for approval'])
  })
})

describe('clicks', () => {
  it('a lane row shows the app on that lane, by its key', () => {
    tray.refresh(lanes(), projects)
    click(current(), 'Review · running')
    expect(opened).toEqual(['k2'])
    expect(shown).toBe(0)
  })

  it("the row for a project's folded lanes shows the app on the first of them", () => {
    const many = Array.from({ length: 12 }, (_, i): TrayLane => ({ terminalId: `t${i}`, laneKey: `k${i}`, projectId: 'p-op', roleId: undefined, cwd: '/x', phase: 'idle' }))
    tray.refresh(many, projects)
    expect(item(current(), '12 idle').toolTip).toBe('Show operator in Operator')
    click(current(), '12 idle')
    expect(opened).toEqual(['k0'])
    expect(shown).toBe(0)
  })

  it('if the first folded lane ends while the menu is open, the row opens the next one that is still open', async () => {
    const fleet = (): TrayLane[] => Array.from({ length: 12 }, (_, i): TrayLane => ({ terminalId: `t${i}`, laneKey: `k${i}`, projectId: 'p-op', roleId: undefined, cwd: '/x', phase: 'idle' }))
    tray.refresh(fleet(), projects)
    const openMenu = current()
    openMenu.fire('menu-will-show')
    // The first two lanes (in row order: t0, t1) end. The open menu is not redrawn.
    tray.refresh(fleet().slice(2), projects)
    expect(current()).toBe(openMenu)
    click(openMenu, '12 idle')
    // Row order is by terminal id as text: t0, t1, t10, t11, t2, …
    expect(opened).toEqual(['k10'])
    expect(shown).toBe(0)
  })

  it('if every folded lane has ended by the click, the row shows the app and opens no lane', () => {
    const fleet = Array.from({ length: 12 }, (_, i): TrayLane => ({ terminalId: `t${i}`, laneKey: `k${i}`, projectId: 'p-op', roleId: undefined, cwd: '/x', phase: 'idle' }))
    tray.refresh(fleet, projects)
    const openMenu = current()
    openMenu.fire('menu-will-show')
    tray.refresh([], projects)
    click(openMenu, '12 idle')
    expect(opened).toEqual([])
    expect(shown).toBe(1)
  })

  it('a folded row whose first lane has no tab key opens the first lane that has one', () => {
    const fleet = Array.from({ length: 12 }, (_, i): TrayLane => ({ terminalId: `t${i}`, ...(i === 0 ? {} : { laneKey: `k${i}` }), projectId: 'p-op', roleId: undefined, cwd: '/x', phase: 'idle' }))
    tray.refresh(fleet, projects)
    click(current(), '12 idle')
    expect(opened).toEqual(['k1'])
    expect(shown).toBe(0)
  })

  it('folded lanes with no tab key show the app and open no lane', () => {
    const many = Array.from({ length: 12 }, (_, i): TrayLane => ({ terminalId: `t${i}`, projectId: 'p-op', roleId: undefined, cwd: '/x', phase: 'idle' }))
    tray.refresh(many, projects)
    click(current(), '12 idle')
    expect(opened).toEqual([])
    expect(shown).toBe(1)
  })

  it('a row for a lane that has just ended still only asks for that lane: nothing else is opened', () => {
    tray.refresh(lanes(), projects)
    const stale = current()
    tray.refresh(lanes().slice(0, 1), projects)
    click(stale, 'Review · running')
    // The key goes to the renderer, which finds no tab for it and leaves the window as it is
    // (DashboardView `onNeedsYouOpen`). The tray picks no other lane.
    expect(opened).toEqual(['k2'])
  })

  it('a pty with no tab key shows the app and opens no lane', () => {
    tray.refresh([{ terminalId: 't9', projectId: 'p-op', roleId: 'code', cwd: '/x', phase: 'running' }], projects)
    click(current(), 'Code · running')
    expect(opened).toEqual([])
    expect(shown).toBe(1)
  })

  it('Show Operator shows the window; Quit Operator asks the app to quit, which is where the guard is', () => {
    click(current(), 'Show Operator')
    click(current(), 'Quit Operator')
    expect(shown).toBe(1)
    expect(quits).toBe(1)
  })
})
