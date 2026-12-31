import { describe, it, expect } from 'vitest'
import { cdpButton, cdpModifiers, electronPhase, fitFrame, keyInput, toPage, windowName, windowSizeText, type ElectronWindowState } from './preview-electron'

const key = (over: Partial<Parameters<typeof keyInput>[0]> = {}) =>
  ({ key: 'a', code: 'KeyA', keyCode: 65, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...over })

describe('fitFrame', () => {
  it('fits the app viewport inside the box, keeping its aspect, never above 1:1', () => {
    expect(fitFrame({ w: 400, h: 600 }, { w: 800, h: 600 })).toEqual({ w: 400, h: 300, scale: 0.5 })
    expect(fitFrame({ w: 1000, h: 300 }, { w: 800, h: 600 })).toEqual({ w: 400, h: 300, scale: 0.5 })
    expect(fitFrame({ w: 2000, h: 2000 }, { w: 800, h: 600 })).toEqual({ w: 800, h: 600, scale: 1 })
  })
  it('is empty until there is a frame', () => {
    expect(fitFrame({ w: 400, h: 300 }, { w: 0, h: 0 })).toEqual({ w: 0, h: 0, scale: 1 })
  })
})

describe('input mapping', () => {
  it('maps canvas px to page CSS px through the scale', () => {
    expect(toPage(100, 50, 0.5)).toEqual({ x: 200, y: 100 })
    expect(toPage(10, 10, 0)).toEqual({ x: 10, y: 10 })
  })
  it('encodes modifiers as CDP bits and buttons as names', () => {
    expect(cdpModifiers({ altKey: true, ctrlKey: false, metaKey: true, shiftKey: true })).toBe(13)
    expect([cdpButton(0), cdpButton(1), cdpButton(2), cdpButton(4)]).toEqual(['left', 'middle', 'right', 'none'])
  })
  it('sends text for a printable key down, none for a shortcut or a key up', () => {
    expect(keyInput(key(), 'keyDown')).toMatchObject({ type: 'keyDown', text: 'a', keyCode: 65, modifiers: 0 })
    expect(keyInput(key({ metaKey: true, key: 's', code: 'KeyS', keyCode: 83 }), 'keyDown')).toMatchObject({ text: undefined, modifiers: 4 })
    expect(keyInput(key({ key: 'Enter', code: 'Enter', keyCode: 13 }), 'keyDown').text).toBe('\r')
    expect(keyInput(key(), 'keyUp').text).toBeUndefined()
  })
})

describe('electronPhase: the one state the Electron source is in', () => {
  const w = (id: string, title = id) => ({ id, title, url: `app://${id}` })
  const base: ElectronWindowState = { port: 9333, answered: true, checking: false, targets: [], attachedId: null, attachingId: null, slow: false, error: null, lastName: null }

  it('before main has answered, and while a retry reads the windows again, it is looking', () => {
    expect(electronPhase({ ...base, answered: false })).toEqual({ kind: 'looking' })
    expect(electronPhase({ ...base, checking: true, error: 'x', targets: [w('a')] })).toEqual({ kind: 'looking' })
  })

  it('an attach under way is attaching, whatever else is set, and never "none"', () => {
    expect(electronPhase({ ...base, targets: [w('a', 'Grid app')], attachingId: 'a' })).toEqual({ kind: 'attaching', name: 'Grid app', slow: false })
    expect(electronPhase({ ...base, targets: [w('a', 'Grid app'), w('b')], attachingId: 'a', slow: true, attachedId: 'b' })).toEqual({ kind: 'attaching', name: 'Grid app', slow: true })
    // The list of windows was read again meanwhile and came back empty.
    expect(electronPhase({ ...base, targets: [], attachingId: 'a' }).kind).toBe('attaching')
    // One window that the hook is about to ask for.
    expect(electronPhase({ ...base, targets: [w('a', 'Grid app')] })).toEqual({ kind: 'attaching', name: 'Grid app', slow: false })
  })

  it('attached, error, none and choose', () => {
    expect(electronPhase({ ...base, targets: [w('a', 'Grid app')], attachedId: 'a' })).toEqual({ kind: 'attached', name: 'Grid app' })
    expect(electronPhase({ ...base, targets: [w('a')], error: 'Disconnected: closed.', lastName: 'Grid app' })).toEqual({ kind: 'error', name: 'Grid app', reason: 'Disconnected: closed.' })
    expect(electronPhase(base)).toEqual({ kind: 'none' })
    expect(electronPhase({ ...base, targets: [w('a'), w('b'), w('c')] })).toEqual({ kind: 'choose', count: 3 })
  })

  it('names a window by its title, or by its address when it has none', () => {
    expect(windowName({ title: 'Grid app', url: 'app://x' })).toBe('Grid app')
    expect(windowName({ title: '  ', url: 'app://x' })).toBe('app://x')
  })

  it('gives the size in whole pixels, and nothing before the first frame', () => {
    expect(windowSizeText({ w: 900.4, h: 619.6 })).toBe('900 × 620')
    expect(windowSizeText({ w: 0, h: 0 })).toBe('')
  })
})
