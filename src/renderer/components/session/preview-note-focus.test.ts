import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { click, installPanelGlobals, layOut, mountPanel, removePanelGlobals, settle, storeView, type, type PanelHarness } from './preview-panel-harness'

// F3 of Review #6427: with a note open, a dev server that went down and came back gave the note the
// keyboard again, so what was being typed in the Console went into the note.

let panel: PanelHarness
let undo: () => void
let up: boolean
let consoleField: HTMLTextAreaElement
const LANES = { a: { reserved: 1423 } }
const text = () => panel.host.querySelector<HTMLTextAreaElement>('[data-annotation-card] textarea')
const restartServer = async () => {
  up = false
  await click(panel.byTitle('Reload')); await settle()
  expect(text()).toBeNull()
  up = true
  await click(panel.button('Retry')); await settle()
}

beforeEach(async () => {
  up = true
  installPanelGlobals({}, () => up)
  undo = layOut({ w: 426, h: 535 }, 190)
  storeView('a', { mode: 'annotate' })
  consoleField = document.body.appendChild(document.createElement('textarea'))
  panel = await mountPanel(LANES, 'a')
})
afterEach(() => { panel.unmount(); consoleField.remove(); undo(); removePanelGlobals() })

describe('F3: the keyboard goes to a note when it is opened, and not again', () => {
  it('stays where the user is typing when the server comes back', async () => {
    await panel.clickPage(50, 60)
    expect(document.activeElement).toBe(text())
    await type(text()!, 'half a note')
    act(() => consoleField.focus())
    await restartServer()
    expect(text()!.value).toBe('half a note')
    expect(document.activeElement).toBe(consoleField)
  })

  it('goes to a stored note each time it is opened', async () => {
    await panel.clickPage(50, 60)
    await type(text()!, 'kept')
    await click(panel.button('Save'))
    for (let i = 0; i < 2; i++) {
      act(() => consoleField.focus())
      await click(panel.host.querySelector('[data-annotation-pin]')!)
      expect(document.activeElement).toBe(text())
      await click(panel.button('Cancel'))
    }
  })
})
