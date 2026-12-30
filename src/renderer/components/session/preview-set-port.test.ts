import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { installPanelGlobals, mountPanel, removePanelGlobals, settle, type PanelHarness } from './preview-panel-harness'

// D1 of the Preview audit (2026-12-29): `5173/admin` typed in "Set port…" loaded the server's root,
// and the path field said `/`.

let panel: PanelHarness
const pathField = () => panel.host.querySelector<HTMLInputElement>('input[placeholder="/"]')!.value
const mount = async (stored: { port?: string; path?: string } = {}) => {
  for (const [k, v] of Object.entries(stored)) localStorage.setItem(`operator.preview.${k}.main-a`, v)
  panel = await mountPanel({ a: { reserved: 1423 }, b: { reserved: 1424 } }, 'a')
}
beforeEach(() => installPanelGlobals())
afterEach(() => { panel.unmount(); removePanelGlobals() })

describe('D1: a pin typed in "Set port…"', () => {
  const cases: Array<[typed: string, before: { port?: string; path?: string }, src: string, port: string | null, path: string | null]> = [
    ['5173/admin', {}, 'http://localhost:5173/admin', '5173', '/admin'],
    ['/admin', {}, 'http://localhost:1423/admin', null, '/admin'],
    ['/admin', { port: '4000' }, 'http://localhost:4000/admin', '4000', '/admin'],
    ['localhost:5173/x', {}, 'http://localhost:5173/x', '5173', '/x'],
    ['5173/', { port: '4000', path: '/admin' }, 'http://localhost:5173', '5173', null],
  ]
  for (const [typed, before, src, port, path] of cases) {
    it(`"${typed}" with ${JSON.stringify(before)} stored loads ${src}`, async () => {
      await mount(before)
      await panel.setPort(typed)
      expect(panel.frameSrc()).toBe(src)
      expect(panel.stored('port')).toBe(port)
      expect(panel.stored('path')).toBe(path)
      expect(pathField()).toBe(path ?? '')
    })
  }

  it('a port alone loads its root, then carries a path stored since over to the next port', async () => {
    await mount()
    await panel.setPort('5173')
    expect(panel.frameSrc()).toBe('http://localhost:5173')
    await panel.setPort('5173/admin')
    await panel.setPort('4000')
    expect(panel.frameSrc()).toBe('http://localhost:4000/admin')
    expect([panel.stored('port'), panel.stored('path')]).toEqual(['4000', '/admin'])
  })

  it('an https address is loaded whole, and the lane\'s path is there again for the next port', async () => {
    await mount()
    await panel.setPort('5173/admin')
    await panel.setPort('https://app.example.com/x')
    expect(panel.frameSrc()).toBe('https://app.example.com/x')
    expect([panel.stored('port'), panel.stored('path')]).toEqual(['https://app.example.com/x', '/admin'])
    await panel.setPort('5173')
    expect(panel.frameSrc()).toBe('http://localhost:5173/admin')
  })

  it('is the same after the panel is mounted again, and is not lane B\'s', async () => {
    await mount()
    await panel.setPort('5173/admin')
    await panel.setLane('b')
    expect(panel.frameSrc()).toBe('http://localhost:1424')
    panel.unmount()
    panel = await mountPanel({ a: { reserved: 1423 } }, 'a')
    await settle()
    expect(panel.frameSrc()).toBe('http://localhost:5173/admin')
  })
})
