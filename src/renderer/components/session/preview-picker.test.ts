import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type { SessionPort } from '../../../shared/types'
import { click, installPanelGlobals, mountPanel, press, removePanelGlobals, settle, type PanelHarness } from './preview-panel-harness'

// D4 of the Preview audit (2026-12-29): the server menu stayed open on Escape, and said "Nothing is
// answering yet." beside a chip whose green dot said the pinned server answers.

let panel: PanelHarness
const menu = () => panel.host.querySelector<HTMLElement>('[data-preview-picker]')
const openMenu = () => click(panel.byTitle('Choose which server to preview'))
const mount = async (pin: string | null, servers: SessionPort[] = []) => {
  if (pin) localStorage.setItem('operator.preview.port.main-a', pin)
  panel = await mountPanel({ a: { reserved: 1423, servers } }, 'a')
}
afterEach(() => { panel.unmount(); removePanelGlobals() })

describe('D4: Escape closes the server menu and nothing else', () => {
  let reached: string[]
  // What else would act on the key: the scratch shell's sheet listens on the window in the capture phase.
  const onWindow = (e: KeyboardEvent) => { reached.push(`window ${e.key}`) }
  const onDocument = (e: KeyboardEvent) => { reached.push(`document ${e.key}`) }
  let outside: HTMLTextAreaElement
  beforeEach(async () => {
    installPanelGlobals()
    reached = []
    window.addEventListener('keydown', onWindow, true)
    document.addEventListener('keydown', onDocument)
    outside = document.body.appendChild(document.createElement('textarea'))
    outside.addEventListener('keydown', (e) => { reached.push(`field ${e.key}`) })
    await mount(null, [{ port: 5173, attributed: 'sniffed' }])
  })
  afterEach(() => {
    window.removeEventListener('keydown', onWindow, true)
    document.removeEventListener('keydown', onDocument)
    outside.remove()
  })

  it('from the chip, and focus goes back to the chip', async () => {
    await openMenu()
    expect(menu()).not.toBeNull()
    await press(document.body, 'Escape')
    expect(menu()).toBeNull()
    expect(reached).toEqual([])
    expect(document.activeElement).toBe(panel.byTitle('Choose which server to preview'))
  })

  it('with focus in a terminal, which does not get the key', async () => {
    await openMenu()
    outside.focus()
    await press(outside, 'Escape')
    expect(menu()).toBeNull()
    expect(reached).toEqual([])
  })

  it('takes no other key, and no Escape once it is closed', async () => {
    await openMenu()
    await press(outside, 'a')
    expect(menu()).not.toBeNull()
    await press(outside, 'Escape')
    expect(menu()).toBeNull()
    reached = []
    await press(outside, 'Escape')
    expect(reached).toEqual(['window Escape', 'field Escape', 'document Escape'])
  })

  it('leaves Escape to a dialog opened over it', async () => {
    await openMenu()
    outside.setAttribute('role', 'dialog')
    await press(outside, 'Escape')
    expect(menu()).not.toBeNull()
    expect(reached).toContain('field Escape')
    // The dialog closed: the next Escape is the menu's.
    outside.removeAttribute('role')
    await press(outside, 'Escape')
    expect(menu()).toBeNull()
  })
})

describe('D4: the server menu lists the pinned server while it answers', () => {
  const pinRow = () => menu()!.querySelector<HTMLButtonElement>('[data-preview-pin-row]')

  it('a pinned port that is not one of the lane\'s servers', async () => {
    installPanelGlobals()
    await mount('4000')
    await openMenu()
    expect(pinRow()?.textContent).toBe(':4000pinned')
    expect(menu()!.textContent).not.toContain('Nothing is answering')
    // The lit row unpins, as every lit row does.
    await click(pinRow()!)
    await settle()
    expect(panel.stored('port')).toBeNull()
    expect(panel.frameSrc()).toBe('http://localhost:1423')
  })

  it('a pinned address elsewhere, by its host', async () => {
    installPanelGlobals()
    await mount('https://app.example.com/x')
    await openMenu()
    expect(pinRow()?.textContent).toBe('app.example.compinned')
  })

  it('beside the lane\'s servers, and once when the lane serves the pinned port itself', async () => {
    installPanelGlobals()
    await mount('4000', [{ port: 5173, attributed: 'sniffed' }])
    await openMenu()
    expect(pinRow()).not.toBeNull()
    expect(menu()!.querySelector('[data-preview-port-row="5173"]')).not.toBeNull()
    await panel.unmount()
    await mount('5173', [{ port: 5173, attributed: 'sniffed' }])
    await openMenu()
    expect(pinRow()).toBeNull()
    expect(menu()!.querySelectorAll('[data-preview-port-row="5173"]')).toHaveLength(1)
  })

  it('not once it stops answering', async () => {
    let up = true
    installPanelGlobals({}, () => up)
    await mount('4000')
    await openMenu()
    expect(pinRow()).not.toBeNull()
    up = false
    await click(panel.byTitle('Reload'))
    await settle()
    expect(pinRow()).toBeNull()
    expect(menu()!.textContent).toContain('Nothing is answering yet.')
  })
})
