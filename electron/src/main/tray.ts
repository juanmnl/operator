// The menu-bar tray icon. Ported from `build_tray` (src-tauri/src/lib.rs:1983-2019) and
// `refresh_tray_menu` (src-tauri/src/transcript.rs:1159-1177) — the Electron port shipped
// without one at all, so 0.17.0 lost the menu bar entirely.
//
// TWO THINGS ARE LOAD-BEARING HERE, and both are the reason this is a module rather than ten
// lines in `index.ts`:
//
//  1. Quit goes through `app.quit()`, never `role: 'quit'`. The role is the same predefined
//     `terminate:` item that bypassed the quit guard under Tauri (see quit.rs / quit.ts) — it
//     ends the process without `before-quit`, which is exactly where `QuitGuard` asks whether
//     the working lanes may be killed. Every lane's pty is a child of this process.
//  2. The icon is a TEMPLATE image: black + alpha, tinted by macOS for the active menu bar and
//     inverted with the appearance. A coloured icon looks wrong in a light menu bar and
//     invisible in a dark one.
//
// WHAT THE MENU SHOWS is decided in tray-menu.ts (`trayModel`): a "Needs you" section, then one
// section per project with a row per lane. This file only draws that model with native menu items.
//
// THE MENU IS REBUILT ONLY WHEN ITS ROWS WOULD DIFFER. `refresh` runs on every session update from
// the tailer, several times a second while lanes work. Building an NSMenu each time allocates one
// native menu per update, and replacing the menu under an open one is how a row moves or the menu
// closes while the person is reading it. So the model's key is compared first, and a change that
// arrives while the menu is open waits until it closes.
//
// "CLOSED" IS UNAMBIGUOUS ONLY BECAUSE THE MENU HAS NO SUBMENU. Electron emits `menu-will-close`
// for a tray menu's submenu too, while the menu is still open, and emits no second one for the menu
// after that. So no item here may carry a submenu (tray-menu.ts explains what replaced it), and
// `trayTemplate` never writes the key.
import { Menu, Tray, type MenuItemConstructorOptions } from 'electron'
import { buildDots, frameImage } from './tray-anim'
import { modelKey, trayModel, type TrayLane, type TrayModel, type TrayProject } from './tray-menu'

export type { TrayLane, TrayProject } from './tray-menu'

export interface TrayDeps {
  /** Show and focus the main window, recreating it if it is gone — the same answer `activate`
   *  gives, because the window CAN be gone: closing it is not quitting on macOS. */
  showWindow: () => void
  /** Show the app on this lane, by the renderer's tab key (the notification click's path). A lane
   *  that has ended since the menu was drawn opens nothing: the window is shown as it is. */
  openLane: (laneKey: string) => void
  /** `app.quit()`, which fires `before-quit` where the guard vetoes. Injected so the test can
   *  see that the tray asks to quit rather than terminating. */
  quit: () => void
  /** A menu that could not be built or set after the menu closed. That draw runs on its own turn of
   *  the event loop, outside whoever called `refresh`, so it is caught here and handed to this.
   *  Defaults to one console line. */
  onError?: (e: unknown) => void
  /** For the tests: the tray and the menu builder, in place of Electron's. */
  newTray?: (image: Electron.NativeImage) => TrayLike
  buildMenu?: (template: MenuItemConstructorOptions[]) => MenuLike
  image?: () => Electron.NativeImage
}

/** The parts of Electron's `Tray` and `Menu` used here. */
export interface TrayLike {
  setToolTip(tip: string): void
  setContextMenu(menu: never): void
  setImage(image: Electron.NativeImage): void
  isDestroyed(): boolean
  destroy(): void
}
export interface MenuLike { on(event: 'menu-will-show' | 'menu-will-close', cb: () => void): unknown }

export interface OperatorTray {
  refresh: (lanes: TrayLane[], projects?: readonly TrayProject[]) => void
  setImage: (image: Electron.NativeImage) => void
  destroy: () => void
}

/** The tray icon's first frame — from the SAME rasterizer every later frame comes from.
 *
 *  It used to read `src-tauri/icons/tray.png`, and that was one geometry too many: the PNG's
 *  opaque box is 40×40 inside its 44×44 canvas, `tray-anim.ts` had a `MARK` constant matched to
 *  it by hand, and the two could only agree for as long as nobody changed either. They are now
 *  one number, in one file, and the icon cannot change size between its first paint and its
 *  second.
 *
 *  `frameImage(…, 'idle', 0)` is exactly what the animation settles back to, so the static icon
 *  IS the rest state rather than a lookalike of it. */
function trayImage(): Electron.NativeImage {
  return frameImage(buildDots(), 'idle', 0)
}

/** The model as native menu items. Headers are disabled items: macOS draws them as section titles
 *  that cannot be chosen. Every label is one line; a native menu never wraps one. */
export function trayTemplate(
  model: TrayModel,
  deps: Pick<TrayDeps, 'showWindow' | 'openLane' | 'quit'> & {
    /** Whether the lane with this tab key is open NOW, asked at the click. Without it every key
     *  the row was built with counts as open. */
    isLaneOpen?: (laneKey: string) => boolean
  },
): MenuItemConstructorOptions[] {
  // A lane row shows the app on that lane. A pty with no tab key (not a lane the renderer holds)
  // can only show the app.
  const lane = (r: { label: string; laneKey?: string }): MenuItemConstructorOptions => ({
    label: r.label,
    click: () => { if (r.laneKey) deps.openLane(r.laneKey); else deps.showWindow() },
  })
  const rows = model.rows.map((r): MenuItemConstructorOptions => {
    if (r.kind === 'separator') return { type: 'separator' }
    if (r.kind === 'header' || r.kind === 'empty') return { label: r.label, enabled: false }
    // A project's lanes between turns, as one row: it shows the app on the first of them THAT IS
    // STILL OPEN AT THE CLICK. The menu can be open while the first one ends, and the row is not
    // redrawn under an open menu; with one fixed key the click then showed the window and opened
    // nothing, with four other lanes between turns. No lane left, or none with a key: the app is shown.
    if (r.kind === 'fold') {
      return {
        label: r.label,
        toolTip: r.title,
        click: () => {
          const key = r.laneKeys.find((k) => deps.isLaneOpen?.(k) ?? true)
          if (key) deps.openLane(key); else deps.showWindow()
        },
      }
    }
    return lane(r)
  })
  return [
    ...rows,
    { type: 'separator' },
    { label: 'Show Operator', click: () => deps.showWindow() },
    // NOT `role: 'quit'`. See the header.
    { label: 'Quit Operator', click: () => deps.quit() },
  ]
}

/** Build the tray and return the handle the tailer refreshes.
 *
 *  Not called on the `--mcp-serve` path: that process never opens a window and must not put an
 *  icon in the menu bar. */
export function createTray(deps: TrayDeps): OperatorTray {
  const tray: TrayLike = deps.newTray ? deps.newTray((deps.image ?? trayImage)()) : new Tray(trayImage()) as unknown as TrayLike
  const buildMenu = deps.buildMenu ?? ((t: MenuItemConstructorOptions[]) => Menu.buildFromTemplate(t) as unknown as MenuLike)
  tray.setToolTip('Operator')

  /** The key of the menu on the tray now. */
  let shownKey = ''
  /** The menu is open. */
  let open = false
  /** The newest model there is, shown or not. ONE variable, so there is no older model anywhere to
   *  be applied after a newer one: whatever draws, draws this. */
  let latest: TrayModel = trayModel([], [])
  /** `latest` is not on the tray yet: it arrived while the menu was open. */
  let behind = false
  /** The tab keys of the lanes in the newest update, drawn or not: what a folded row asks at the
   *  click, so it never opens a lane that ended while the menu was open. */
  let liveKeys: ReadonlySet<string> = new Set()
  const templateDeps = { ...deps, isLaneOpen: (k: string) => liveKeys.has(k) }
  const onError = deps.onError ?? ((e: unknown) => console.error('[shell] menu bar menu not updated:', e))

  const apply = (model: TrayModel): void => {
    if (tray.isDestroyed()) return
    const key = modelKey(model)
    // The icon itself is not changed here and carries no number: it stays as it is (user decision,
    // 2026-12-24). What needs the person is the first section of the menu.
    if (key !== shownKey) {
      const menu = buildMenu(trayTemplate(model, templateDeps))
      menu.on('menu-will-show', () => { open = true })
      menu.on('menu-will-close', () => {
        open = false
        // After the close has finished: replacing the menu inside its own close event is the
        // replacement under an open menu this exists to avoid. By then a newer update may have
        // been drawn already (`behind` is false and nothing is done), or the menu may be open
        // again (it waits for the next close).
        if (behind) setImmediate(drawHeld)
      })
      // On macOS a tray with a context menu opens it on left click too, which is what
      // `show_menu_on_left_click(true)` bought under Tauri.
      tray.setContextMenu(menu as never)
      // Recorded only now, after the menu was built AND set. Recorded before, a build that threw
      // left the key saying these rows were on the tray, and they were not tried again until
      // something else changed.
      shownKey = key
    }
  }
  /** Draw the update that waited for the menu to close. This runs from `setImmediate`, so a throw
   *  here would be an uncaught exception in the main process, outside the guard around `refresh`
   *  (index.ts `refreshTray`). It is caught, and the update stays marked as not drawn: the next
   *  update or the next close tries again. */
  const drawHeld = (): void => {
    if (!behind || open) return
    try {
      apply(latest)
      behind = false
    } catch (e) {
      onError(e)
    }
  }

  apply(latest)

  return {
    refresh: (lanes, projects = []) => {
      latest = trayModel(lanes, projects)
      liveKeys = new Set(lanes.flatMap((l) => (l.laneKey ? [l.laneKey] : [])))
      if (open) { behind = true; return }
      // A throw from here reaches the caller, which guards it; `behind` stays set so that a
      // failed draw is also retried at the next close.
      behind = true
      apply(latest)
      behind = false
    },
    setImage: (image) => { if (!tray.isDestroyed()) tray.setImage(image) },
    destroy: () => { behind = false; if (!tray.isDestroyed()) tray.destroy() },
  }
}
