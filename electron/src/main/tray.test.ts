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
let tray: OperatorTray

const labels = (m: FakeMenu): string[] => m.template.map((i) => (i.type === 'separator' ? '---' : String(i.label)))
const current = (): FakeMenu => set[set.length - 1]
const item = (m: FakeMenu, label: string): MenuItemConstructorOptions => {
  const all = m.template.flatMap((i) => [i, ...((i.submenu as MenuItemConstructorOptions[] | undefined) ?? [])])
  const found = all.find((i) => i.label === label)
  if (!found) throw new Error(`no item "${label}" in ${JSON.stringify(labels(m))}`)
  return found
}
const click = (m: FakeMenu, label: string) => (item(m, label).click as () => void)()
const tick = () => new Promise<void>((r) => setImmediate(r))

beforeEach(() => {
  menus = []; set = []; titles = []; destroyed = false; shown = 0; opened = []; quits = 0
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
    newTray: () => fakeTray,
    image: () => ({}) as Electron.NativeImage,
    buildMenu: (template) => {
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

  it('uses only plain native items: labels, separators and submenus, no role and no icon', () => {
    const many = Array.from({ length: 12 }, (_, i): TrayLane => ({ terminalId: `t${i}`, laneKey: `k${i}`, projectId: 'p-op', roleId: undefined, cwd: '/x', phase: 'idle' }))
    const template = trayTemplate(trayModel(many, projects), { showWindow: () => {}, openLane: () => {}, quit: () => {} })
    const all = template.flatMap((i) => [i, ...((i.submenu as MenuItemConstructorOptions[] | undefined) ?? [])])
    expect(all.some((i) => Array.isArray(i.submenu))).toBe(true)
    for (const i of all) expect(Object.keys(i).filter((k) => !['label', 'enabled', 'click', 'type', 'submenu'].includes(k))).toEqual([])
    // `role: 'quit'` would end the process without `before-quit`, where the quit guard asks.
    expect(all.find((i) => i.label === 'Quit Operator')?.role).toBeUndefined()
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

  it('a lane folded into a submenu opens the same way', () => {
    const many = Array.from({ length: 12 }, (_, i): TrayLane => ({ terminalId: `t${i}`, laneKey: `k${i}`, projectId: 'p-op', roleId: undefined, cwd: '/x', phase: 'idle' }))
    tray.refresh(many, projects)
    click(current(), 'Session 3 · idle')
    expect(opened).toEqual(['k10'])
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
