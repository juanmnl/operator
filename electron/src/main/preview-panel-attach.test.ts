// @vitest-environment jsdom
//
// The real Preview panel and the real `createPreviewCdp`, with only the app's debugging server simulated
// (H1 of Review #6436): the panel reads the list of windows every 2 seconds, and each read asked for the
// window again, which ended an attach that was still under way. Here because it needs `electron` mocked,
// and the root's tests run without the shell's packages.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import '../../../src/test-setup'
import { act } from 'react'
import { installPanelGlobals, layOut, mountPanel, removePanelGlobals, storeView, type PanelHarness } from '../../../src/renderer/components/session/preview-panel-harness'
import { createPreviewCdp, listTargets, SETUP_LIMIT_MS, type PreviewCdp } from './preview-cdp'

vi.mock('electron', () => ({ nativeImage: {}, app: { isPackaged: false } }))


const PORT: Record<string, number> = { 't-a': 9401, 't-b': 9402 }
/** How each app answers: ms until its connection opens and until each setup command is answered. */
let opens: Record<string, number>
let answers: Record<string, number>

class Socket extends EventTarget {
  static all: Socket[] = []
  lane: string
  open = false
  constructor(url: string) {
    super()
    this.lane = url.split('/').pop()!
    Socket.all.push(this)
    if (Number.isFinite(opens[this.lane])) setTimeout(() => { this.open = true; this.dispatchEvent(new Event('open')) }, opens[this.lane])
  }
  send(raw: string) {
    const { id } = JSON.parse(raw) as { id: number }
    if (!Number.isFinite(answers[this.lane])) return
    setTimeout(() => this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify({ id, result: {} }) })), answers[this.lane])
  }
  close() { this.open = false; this.dispatchEvent(new Event('close')) }
}

let panel: PanelHarness
let undo: () => void
let cdp: PreviewCdp
let asked: string[]
let windows: Record<string, string[]>
/** 8 setup commands, one after another. */
const SETUP_COMMANDS = 8
const LANES = { a: { reserved: 1423 }, b: { reserved: 1424 } }
const text = () => panel.host.textContent
const picture = () => panel.host.querySelector('canvas')
/** Moves the clock in small steps, with React's updates applied. */
const pass = async (ms: number) => { for (let t = 0; t < ms; t += 100) await act(async () => { await vi.advanceTimersByTimeAsync(100) }) }

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  Socket.all = []; asked = []
  opens = { 't-a': 0, 't-b': 0 }; answers = { 't-a': 0, 't-b': 0 }
  windows = { 't-a': ['w1'], 't-b': ['w1'] }
  let gone: (reason: string) => void = () => {}
  cdp = createPreviewCdp({ frame: () => {}, pick: () => {}, anchor: () => {}, edit: () => {}, detached: (r) => { setTimeout(() => gone(r), 0) } })
  installPanelGlobals({
    previewCdpTargets: async (t: string) => ({ port: PORT[t], targets: await listTargets(PORT[t]) }),
    previewCdpAttach: (t: string, id: string) => { asked.push(`${t} ${id}`); return cdp.attach(PORT[t], id) },
    previewCdpDetach: () => cdp.detach(),
    onPreviewCdpDetached: (f: (reason: string) => void) => { gone = f; return () => {} },
  })
  vi.stubGlobal('WebSocket', Socket)
  vi.stubGlobal('fetch', async (url: string) => {
    const lane = Object.keys(PORT).find((t) => String(url).includes(`:${PORT[t]}/`))
    if (!lane) return new Response('')
    return new Response(JSON.stringify(windows[lane].map((id) => ({ id, type: 'page', title: id, url: 'app://x', webSocketDebuggerUrl: `ws://127.0.0.1/${lane}` }))))
  })
  undo = layOut({ w: 426, h: 535 })
  for (const l of ['a', 'b']) storeView(l, { source: 'electron' })
})
afterEach(() => { panel.unmount(); undo(); cdp.detach(); vi.useRealTimers(); vi.unstubAllGlobals(); removePanelGlobals() })

describe('an attach slower than the reads of the window list', () => {
  it('finishes on the first try when the setup takes 2.4 seconds', async () => {
    answers['t-a'] = 2400 / SETUP_COMMANDS
    panel = await mountPanel(LANES, 'a')
    await pass(3000)
    expect(asked).toEqual(['t-a w1'])
    expect(cdp.attachedTo()).toEqual({ port: PORT['t-a'], targetId: 'w1' })
    expect(picture()).not.toBeNull()
  })

  it('a connection that never opens shows its error after one attach, which is not repeated', async () => {
    opens['t-a'] = Infinity
    panel = await mountPanel(LANES, 'a')
    await pass(12_000)
    expect(asked).toEqual(['t-a w1'])
    expect(text()).toContain('CDP connect timed out')
  })

  it('a page that never answers shows an error after the limit, and is not asked again', async () => {
    answers['t-a'] = Infinity
    panel = await mountPanel(LANES, 'a')
    await pass(SETUP_LIMIT_MS + 6000)
    expect(asked).toEqual(['t-a w1'])
    expect(text()).toContain("Could not attach: the app's page did not answer within 10 seconds")
    expect(cdp.isAttached()).toBe(false)
    expect(Socket.all.filter((s) => s.open)).toEqual([])
  })

  it('still gives way to another window, when the app was restarted meanwhile', async () => {
    answers['t-a'] = 2400 / SETUP_COMMANDS
    panel = await mountPanel(LANES, 'a')
    windows['t-a'] = ['w2']
    await pass(5000)
    expect(asked).toEqual(['t-a w1', 't-a w2'])
    expect(cdp.attachedTo()?.targetId).toBe('w2')
    expect(picture()).not.toBeNull()
  })

  // The orders of Review #6427, by how long each app takes. Lane A is left at once.
  for (const [name, a, b] of [
    ['A finishes first', { opens: 300, answers: 100 }, { opens: 600, answers: 400 }],
    ['B connects first, A finishes first', { opens: 600, answers: 50 }, { opens: 300, answers: 400 }],
    ['B finishes before A connects', { opens: 3000, answers: 50 }, { opens: 100, answers: 50 }],
  ] as const) {
    it(`and to the next lane's: ${name}`, async () => {
      opens = { 't-a': a.opens, 't-b': b.opens }; answers = { 't-a': a.answers, 't-b': b.answers }
      panel = await mountPanel(LANES, 'a')
      await panel.setLane('b')
      await pass(6000)
      expect(asked).toEqual(['t-a w1', 't-b w1'])
      expect(cdp.attachedTo()?.port).toBe(PORT['t-b'])
      expect(Socket.all.filter((s) => s.open).map((s) => s.lane)).toEqual(['t-b'])
      expect(picture()).not.toBeNull()
    })
  }

  it('and to the same lane, left and entered again', async () => {
    answers['t-a'] = 2400 / SETUP_COMMANDS
    windows['t-b'] = []
    panel = await mountPanel(LANES, 'a')
    await panel.setLane('b')
    await panel.setLane('a')
    await pass(5000)
    expect(asked).toEqual(['t-a w1', 't-a w1'])
    expect(picture()).not.toBeNull()
  })
})
