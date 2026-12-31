// Attaches that overlap (F1 of Review #6427). The real `createPreviewCdp` and `CdpConnection`, against
// apps whose debugging servers answer when the test says so.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createPreviewCdp, type PreviewCdp } from './preview-cdp'

vi.mock('electron', () => ({ nativeImage: {}, app: { isPackaged: false } }))

type AppId = 'a' | 'b'
const PORT: Record<AppId, number> = { a: 9341, b: 9342 }
const tick = () => new Promise((r) => setTimeout(r, 0))

/** One app's end of a connection. It answers commands once its setup is let through. */
class Socket extends EventTarget {
  static all: Socket[] = []
  app: AppId
  open = false
  closed = false
  streaming = false
  got: string[] = []
  private waiting: number[] = []
  private answering = false
  constructor(url: string) {
    super()
    this.app = url.endsWith('/a') ? 'a' : 'b'
    Socket.all.push(this)
  }
  accept() { if (this.closed) return; this.open = true; this.dispatchEvent(new Event('open')) }
  answer() { this.answering = true; for (const id of this.waiting.splice(0)) this.message({ id, result: {} }) }
  message(m: unknown) { this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(m) })) }
  frame() { this.message({ method: 'Page.screencastFrame', params: { sessionId: 1, data: this.app, metadata: { deviceWidth: 10, deviceHeight: 10 } } }) }
  send(raw: string) {
    const { id, method } = JSON.parse(raw) as { id: number; method: string }
    this.got.push(method)
    if (method === 'Page.startScreencast') this.streaming = true
    if (method === 'Page.stopScreencast') this.streaming = false
    if (this.answering) queueMicrotask(() => { if (!this.closed) this.message({ id, result: {} }) })
    else this.waiting.push(id)
  }
  close() {
    if (this.closed) return
    this.closed = true; this.open = false; this.streaming = false
    this.dispatchEvent(new Event('close'))
  }
}
const last = (app: AppId) => Socket.all.filter((s) => s.app === app).pop()!
const connections = () => Socket.all.filter((s) => s.open).map((s) => s.app)
const streaming = () => Socket.all.filter((s) => s.streaming).map((s) => s.app)

let cdp: PreviewCdp
let frames: string[]
let detached: string[]
let listGate: Promise<void>
beforeEach(() => {
  Socket.all = []; frames = []; detached = []; listGate = Promise.resolve()
  vi.stubGlobal('WebSocket', Socket)
  vi.stubGlobal('fetch', async (url: string) => {
    await listGate
    const app = url.includes(String(PORT.a)) ? 'a' : 'b'
    return { json: async () => [{ id: `w-${app}`, type: 'page', title: app, url: 'app://x', webSocketDebuggerUrl: `ws://127.0.0.1/${app}` }] }
  })
  cdp = createPreviewCdp({ frame: (f) => frames.push(f.data), pick: () => {}, anchor: () => {}, edit: () => {}, detached: (r) => detached.push(r) })
})
afterEach(() => { cdp.detach(); vi.unstubAllGlobals() })

const attach = (app: AppId) => cdp.attach(PORT[app], `w-${app}`)
const step: Record<string, () => void> = {
  'a connects': () => last('a').accept(), 'b connects': () => last('b').accept(),
  'a finishes': () => last('a').answer(), 'b finishes': () => last('b').answer(),
}

/** Lane A is left while its attach is under way, and lane B attaches its own app. */
async function leaveAForB(before: string[], after: string[]) {
  const a = attach('a'); await tick()
  for (const s of before) { step[s](); await tick() }
  cdp.detach() // the panel, on the way out of lane A
  const b = attach('b'); await tick()
  for (const s of after) { step[s](); await tick() }
  return { a: await a, b: await b }
}

describe('two attaches that overlap', () => {
  const orders: Array<[string, string[], string[]]> = [
    ['A connects, B connects, A finishes, B finishes', [], ['a connects', 'b connects', 'a finishes', 'b finishes']],
    ['B connects, A connects, A finishes, B finishes', [], ['b connects', 'a connects', 'a finishes', 'b finishes']],
    ['B finishes, then A connects and finishes', [], ['b connects', 'b finishes', 'a connects', 'a finishes']],
    ['A was already setting up when it was left', ['a connects'], ['b connects', 'a finishes', 'b finishes']],
  ]
  for (const [name, before, after] of orders) {
    it(`leave main on lane B's app only: ${name}`, async () => {
      const r = await leaveAForB(before, after)
      expect(r.b).toEqual({ ok: true })
      expect(r.a.ok).toBe(false)
      expect(cdp.attachedTo()).toEqual({ port: PORT.b, targetId: 'w-b' })
      expect(connections()).toEqual(['b'])
      expect(streaming()).toEqual(['b'])
      // B is never told that its window went away, and input goes to it.
      expect(detached).not.toContain('setup failed')
      last('b').frame()
      expect(frames).toEqual(['b'])
      await cdp.input({ kind: 'wheel', x: 1, y: 1, deltaX: 0, deltaY: 1, modifiers: 0 })
      expect(last('b').got).toContain('Input.dispatchMouseEvent')
      expect(last('a').got).not.toContain('Input.dispatchMouseEvent')
    })
  }

  it('the same app twice: one connection is left', async () => {
    const first = attach('a'); await tick()
    const sockets = () => Socket.all.filter((s) => s.app === 'a')
    const second = attach('a'); await tick()
    sockets()[1].accept(); sockets()[1].answer(); await tick()
    sockets()[0].accept(); sockets()[0].answer(); await tick()
    expect([(await first).ok, (await second).ok]).toEqual([false, true])
    expect(sockets().map((s) => s.open)).toEqual([false, true])
  })
})

describe('a detach with no attach after it', () => {
  it('ends an attach that is still reading the list of windows', async () => {
    let listed = () => {}
    listGate = new Promise((r) => { listed = r })
    const a = attach('a'); await tick()
    cdp.detach(); listed(); await tick()
    expect((await a).ok).toBe(false)
    expect(Socket.all).toEqual([])
  })

  for (const connected of [false, true]) {
    it(`ends an attach that is ${connected ? 'setting up' : 'connecting'}`, async () => {
      const a = attach('a'); await tick()
      if (connected) { last('a').accept(); await tick() }
      cdp.detach()
      last('a').accept(); last('a').answer(); await tick()
      expect((await a).ok).toBe(false)
      expect(cdp.isAttached()).toBe(false)
      expect(connections()).toEqual([])
    })
  }
})

it('a frame that arrives after the connection was closed is not shown', async () => {
  const a = attach('a'); await tick()
  last('a').accept(); last('a').answer()
  expect(await a).toEqual({ ok: true })
  const old = last('a')
  cdp.detach()
  old.frame()
  expect(frames).toEqual([])
})

it('an app that closes while it is being set up is still reported', async () => {
  const a = attach('a'); await tick()
  last('a').accept(); await tick()
  last('a').close()
  expect(await a).toEqual({ ok: false, error: 'Could not attach: CDP connection closed' })
  expect(cdp.isAttached()).toBe(false)
})

// Reload for the Electron source (step 2 of the Preview tools, commit 9).
describe('reload', () => {
  const attachA = async () => { const a = attach('a'); await tick(); last('a').accept(); await tick(); last('a').answer(); await tick(); return a }

  it('reloads the attached window and keeps the connection and the screencast', async () => {
    expect(await attachA()).toEqual({ ok: true })
    const before = last('a').got.length
    expect(await cdp.reload(PORT.a, 'w-a')).toEqual({ ok: true })
    expect(last('a').got.slice(before)).toEqual(['Page.reload'])
    expect(cdp.attachedTo()).toEqual({ port: PORT.a, targetId: 'w-a' })
    expect([connections(), streaming(), detached]).toEqual([['a'], ['a'], []])
    // Frames of the reloaded page still arrive.
    last('a').frame()
    expect(frames).toEqual(['a'])
  })

  it('is refused for a window that is not the attached one, and nothing is sent', async () => {
    await attachA()
    const before = last('a').got.length
    for (const [port, id] of [[PORT.a, 'w-b'], [PORT.b, 'w-a'], [PORT.b, 'w-b']] as const) {
      expect((await cdp.reload(port, id)).ok).toBe(false)
    }
    expect(last('a').got.length).toBe(before)
  })

  it('is refused with nothing attached, while an attach is under way, and after a detach', async () => {
    expect((await cdp.reload(PORT.a, 'w-a')).ok).toBe(false)
    const a = attach('a'); await tick(); last('a').accept(); await tick()
    // Connected and setting up: not attached yet.
    expect((await cdp.reload(PORT.a, 'w-a')).ok).toBe(false)
    expect(last('a').got).not.toContain('Page.reload')
    last('a').answer(); await a
    cdp.detach()
    expect((await cdp.reload(PORT.a, 'w-a')).ok).toBe(false)
  })

  it('is refused for the window an overlapping attach replaced', async () => {
    await attachA()
    const b = attach('b'); await tick(); last('b').accept(); await tick(); last('b').answer(); await b
    expect((await cdp.reload(PORT.a, 'w-a')).ok).toBe(false)
    expect((await cdp.reload(PORT.b, 'w-b')).ok).toBe(true)
  })
})
