import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AppPreviewPanel } from './AppPreviewPanel'
import { endedVisit, startedVisit, type PreviewVisit } from '../../lib/preview-port'
import type { SessionPort } from '../../../shared/types'

// A VISIT IN THE REAL PANEL (Review #4826). A localhost link clicked in the terminal is shown in
// the Preview without changing what the lane has stored. These render AppPreviewPanel itself, held
// the way DashboardView holds it: one panel that is not remounted when the lane changes, one visit
// per lane, ended through `onVisitEnd`. The tests that only read the component's source did not
// see any of the defects below.

interface Lane { sid: string; terminalId: string; reserved: number; servers: SessionPort[] }

let host: HTMLDivElement
let root: Root
const saved: Record<string, unknown> = {}
/** What `sessionPorts` answers, by terminal. */
let lanes: Record<string, Lane>
/** When set, `sessionPorts` does not answer until this resolves. */
let portsGate: Promise<void> | null
/** The harness's state, as DashboardView keeps it. */
let ui: { lane: string; visits: Record<string, PreviewVisit>; setLane: (sid: string) => void; click: (url: string) => void }
let ended: string[]
let electronApp: boolean

const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const settle = () => wait(60)
const strip = () => host.querySelector<HTMLElement>('[data-preview-visit]')
const frameSrc = () => host.querySelector('iframe')?.getAttribute('src') ?? null
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
const storedPath = (sid: string) => localStorage.getItem(`operator.preview.path.main-${sid}`)
const storedPin = (sid: string) => localStorage.getItem(`operator.preview.port.main-${sid}`)

function Harness({ first, visits: firstVisits, inPanel = true }: { first: string; visits: Record<string, PreviewVisit>; inPanel?: boolean }) {
  const [lane, setLane] = useState(first)
  const [visits, setVisits] = useState(firstVisits)
  ui = { lane, visits, setLane, click: (url) => setVisits((v) => startedVisit(v, lane, url)) }
  const l = lanes[lane]
  return h(AppPreviewPanel, {
    url: `http://localhost:${l.reserved}`,
    terminalId: l.terminalId,
    storageKey: `main-${l.sid}`,
    visit: visits[lane] ?? null,
    // As DashboardView passes it: only in the side panel does leaving return to the list.
    visitReturnsToList: inPanel && !!visits[lane]?.fromList,
    onVisitEnd: () => { ended.push(lane); setVisits((v) => endedVisit(v, lane)) },
  })
}

async function mount(first: string, visits: Record<string, PreviewVisit> = {}, inPanel = true) {
  await act(async () => { root.render(h(Harness, { first, visits, inPanel })) })
}

beforeEach(() => {
  const g = globalThis as Record<string, unknown>
  for (const k of ['ResizeObserver', 'fetch']) saved[k] = g[k]
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  // Every address answers, so the frame is drawn and its `src` is the page shown.
  g.fetch = async () => new Response('')
  portsGate = null
  ended = []
  ;(window as { operator?: unknown }).operator = {
    // A lane whose project is an Electron app has a debugging port, and then the bar offers the
    // two sources. No window is attached in these tests: the Electron source shows its empty state.
    previewCdpTargets: async () => (electronApp ? { port: 9333, targets: [] } : { port: null, targets: [] }),
    sessionPorts: async (terminalId: string) => {
      // Never in the same tick as the render that asked, as in the app.
      await (portsGate ?? new Promise((r) => setTimeout(r, 5)))
      return Object.values(lanes).find((l) => l.terminalId === terminalId)?.servers ?? []
    },
  }
  electronApp = false
  localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  const g = globalThis as Record<string, unknown>
  for (const k of Object.keys(saved)) g[k] = saved[k]
  delete (window as { operator?: unknown }).operator
  localStorage.clear()
})

describe('M1: a visit is compared with the lane\'s own address only once that address is known', () => {
  // The panel mounts on the click whenever it was closed or on the Image tab.
  it('a click on :1423/ while /admin is stored shows :1423/, with the strip', async () => {
    lanes = { a: { sid: 'a', terminalId: 'ta', reserved: 1423, servers: [{ port: 1423, attributed: 'reserved' }] } }
    localStorage.setItem('operator.preview.path.main-a', '/admin')
    await mount('a', { a: { url: 'http://localhost:1423/', seq: 1 } })
    await settle()
    expect(frameSrc()).toBe('http://localhost:1423')
    expect(strip()).not.toBeNull()
    expect(ended).toEqual([])
    expect(storedPath('a')).toBe('/admin')
  })

  it('a click on :1423/ in a lane that also serves 5173 shows :1423/, with the strip', async () => {
    lanes = { a: { sid: 'a', terminalId: 'ta', reserved: 1423, servers: [{ port: 5173, attributed: 'sniffed' }, { port: 1423, attributed: 'reserved' }] } }
    await mount('a', { a: { url: 'http://localhost:1423/', seq: 1 } })
    await settle()
    expect(frameSrc()).toBe('http://localhost:1423')
    expect(strip()).not.toBeNull()
    expect(ended).toEqual([])
  })

  it('a click on the address the lane shows anyway is ended, and only after the lane has answered', async () => {
    lanes = { a: { sid: 'a', terminalId: 'ta', reserved: 1423, servers: [{ port: 1423, attributed: 'reserved' }] } }
    localStorage.setItem('operator.preview.path.main-a', '/admin')
    let answer = () => {}
    portsGate = new Promise((r) => { answer = r })
    await mount('a', { a: { url: 'http://localhost:1423/admin', seq: 1 } })
    await settle()
    expect(ended).toEqual([])
    expect(strip()).not.toBeNull()
    await act(async () => { answer() })
    await settle()
    expect(ended).toEqual(['a'])
    expect(strip()).toBeNull()
    expect(frameSrc()).toBe('http://localhost:1423/admin')
  })

  it('lane B\'s visit is still there after a switch to lane A and back', async () => {
    lanes = {
      // Lane A's own address is the one lane B is visiting.
      a: { sid: 'a', terminalId: 'ta', reserved: 5173, servers: [{ port: 5173, attributed: 'sniffed' }] },
      b: { sid: 'b', terminalId: 'tb', reserved: 1424, servers: [{ port: 1424, attributed: 'reserved' }] },
    }
    await mount('b', { b: { url: 'http://localhost:5173/', seq: 1 } })
    await settle()
    expect(strip()).not.toBeNull()

    await act(async () => { ui.setLane('a') })
    await settle()
    // Never shown in another lane.
    expect(strip()).toBeNull()
    expect(frameSrc()).toBe('http://localhost:5173')

    await act(async () => { ui.setLane('b') })
    await settle()
    expect(ended).toEqual([])
    expect(ui.visits.b).toEqual({ url: 'http://localhost:5173/', seq: 1 })
    expect(strip()).not.toBeNull()
    expect(frameSrc()).toBe('http://localhost:5173')
    expect(storedPin('b')).toBeNull()
  })

  it('the pin and the path are the new lane\'s in the first render after a switch', async () => {
    lanes = {
      a: { sid: 'a', terminalId: 'ta', reserved: 1423, servers: [{ port: 1423, attributed: 'reserved' }] },
      b: { sid: 'b', terminalId: 'tb', reserved: 1424, servers: [{ port: 1424, attributed: 'reserved' }] },
    }
    // Lane A's stored address is exactly what lane B is visiting.
    localStorage.setItem('operator.preview.port.main-a', '4000')
    localStorage.setItem('operator.preview.path.main-a', '/x')
    await mount('a', { b: { url: 'http://localhost:4000/x', seq: 1 } })
    await settle()
    await act(async () => { ui.setLane('b') })
    await settle()
    expect(ended).toEqual([])
    expect(strip()).not.toBeNull()
    expect(frameSrc()).toBe('http://localhost:4000/x')
  })
})

describe('a visit started from the Artifacts list (Review #6449)', () => {
  const back = () => host.querySelector<HTMLElement>('[data-preview-visit-back]')?.textContent?.trim()
  const lane = { a: { sid: 'a', terminalId: 'ta', reserved: 1423, servers: [{ port: 1423, attributed: 'reserved' as const }] } }

  it('in the side panel its Back control says where it goes: back to Artifacts', async () => {
    lanes = lane
    await mount('a', { a: { url: 'http://localhost:9000/', seq: 1, fromList: true } })
    await settle()
    expect(strip()?.textContent).toContain('opened from Artifacts')
    expect(back()).toBe('Back to Artifacts')
  })

  it('moved to the main view, leaving it does not return to the list, and the control does not say so', async () => {
    lanes = lane
    await mount('a', { a: { url: 'http://localhost:9000/', seq: 1, fromList: true } }, false)
    await settle()
    expect(strip()?.textContent).toContain('opened from Artifacts')
    expect(back()).toBe('Back to the lane’s address')
  })

  it('a visit from the terminal is worded as before', async () => {
    lanes = lane
    await mount('a', { a: { url: 'http://localhost:9000/', seq: 1 } })
    await settle()
    expect(strip()?.textContent).toContain('opened from the terminal')
    expect(back()).toBe('Back to the lane’s address')
  })
})

describe('L1: nothing from a visit is stored except through Keep', () => {
  const oneLane = () => {
    lanes = { a: { sid: 'a', terminalId: 'ta', reserved: 1423, servers: [{ port: 1423, attributed: 'reserved' }] } }
    localStorage.setItem('operator.preview.path.main-a', '/home')
  }
  const visitFrom = async (url: string) => {
    await mount('a')
    await settle()
    expect(frameSrc()).toBe('http://localhost:1423/home')
    await act(async () => { ui.click(url) })
    await settle()
    expect(frameSrc()).toBe(url)
    expect(strip()).not.toBeNull()
  }

  it('Back from a visit, then Forward, leaves the stored path and pin as they were', async () => {
    oneLane()
    await visitFrom('http://localhost:4000/visited')
    await act(async () => { button('Back').click() })
    await settle()
    expect(ended).toEqual(['a'])
    expect(frameSrc()).toBe('http://localhost:1423/home')
    await act(async () => { button('Forward').click() })
    await settle()
    expect(frameSrc()).toBe('http://localhost:1423/home')
    expect(strip()).toBeNull()
    expect(storedPath('a')).toBe('/home')
    expect(storedPin('a')).toBeNull()
  })

  it('the strip\'s Back, then the bar\'s Back and Forward, store nothing either', async () => {
    oneLane()
    await visitFrom('http://localhost:4000/visited')
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-preview-visit-back]')!.click() })
    await settle()
    await act(async () => { button('Back').click() })
    await settle()
    await act(async () => { button('Forward').click() })
    await settle()
    expect(frameSrc()).toBe('http://localhost:1423/home')
    expect(storedPath('a')).toBe('/home')
    expect(storedPin('a')).toBeNull()
  })

  it('Keep is the one thing that stores the visit\'s address', async () => {
    oneLane()
    await visitFrom('http://localhost:4000/visited')
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-preview-visit-keep]')!.click() })
    await settle()
    expect(storedPin('a')).toBe('4000')
    expect(storedPath('a')).toBe('/visited')
    expect(strip()).toBeNull()
    expect(frameSrc()).toBe('http://localhost:4000/visited')
  })
})

describe('L2: the Electron source and a visit', () => {
  const sourceButton = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!
  /** The web source draws the frame; the Electron source, with no window attached, does not. */
  const onWeb = () => host.querySelector('iframe') !== null
  const twoLanes = () => {
    electronApp = true
    lanes = {
      a: { sid: 'a', terminalId: 'ta', reserved: 1423, servers: [{ port: 1423, attributed: 'reserved' }] },
      b: { sid: 'b', terminalId: 'tb', reserved: 1424, servers: [{ port: 1424, attributed: 'reserved' }] },
    }
  }
  const startOnElectron = async () => {
    twoLanes()
    await mount('a')
    await settle()
    await act(async () => { sourceButton('Electron app').click() })
    await settle()
    expect(onWeb()).toBe(false)
  }
  const stripBack = () => act(async () => { host.querySelector<HTMLButtonElement>('[data-preview-visit-back]')!.click() })

  it('a click switches to the web page, and "Back to the lane\'s address" restores the Electron source', async () => {
    await startOnElectron()
    await act(async () => { ui.click('http://localhost:4000/x') })
    await settle()
    expect(frameSrc()).toBe('http://localhost:4000/x')
    await stripBack()
    await settle()
    expect(ended).toEqual(['a'])
    expect(onWeb()).toBe(false)
    expect(strip()).toBeNull()
  })

  it('the bar\'s Back arrow restores it too', async () => {
    await startOnElectron()
    await act(async () => { ui.click('http://localhost:4000/x') })
    await settle()
    await act(async () => { button('Back').click() })
    await settle()
    expect(onWeb()).toBe(false)
  })

  it('a visit that started on the web source leaves the source alone on the way back', async () => {
    twoLanes()
    await mount('a')
    await settle()
    await act(async () => { ui.click('http://localhost:4000/x') })
    await settle()
    await stripBack()
    await settle()
    expect(frameSrc()).toBe('http://localhost:1423')
  })

  it('choosing the Electron app during a visit holds after a switch to another lane and back', async () => {
    twoLanes()
    await mount('a')
    await settle()
    await act(async () => { ui.click('http://localhost:4000/x') })
    await settle()
    await act(async () => { sourceButton('Electron app').click() })
    await settle()
    expect(onWeb()).toBe(false)
    await act(async () => { ui.setLane('b') })
    await settle()
    await act(async () => { ui.setLane('a') })
    await settle()
    expect(ui.visits.a).toBeDefined()
    expect(onWeb()).toBe(false)
  })

  // Review #4833 L2: the second visit recorded "replaced: web", because the first had switched it.
  it('after two links in a row, the way back restores the Electron source', async () => {
    await startOnElectron()
    await act(async () => { ui.click('http://localhost:4000/x') })
    await settle()
    await act(async () => { ui.click('http://localhost:4000/y') })
    await settle()
    expect(ui.visits.a.seq).toBe(2)
    expect(frameSrc()).toBe('http://localhost:4000/y')
    await stripBack()
    await settle()
    expect(onWeb()).toBe(false)
  })

  it('three links in a row, left with the Back arrow, restore it too', async () => {
    await startOnElectron()
    for (const path of ['x', 'y', 'z']) {
      await act(async () => { ui.click(`http://localhost:4000/${path}`) })
      await settle()
    }
    await act(async () => { button('Back').click() })
    await settle()
    expect(onWeb()).toBe(false)
  })

  it('a source chosen by hand during a visit is not undone by the way back', async () => {
    await startOnElectron()
    await act(async () => { ui.click('http://localhost:4000/x') })
    await settle()
    // The user goes to the Electron app and returns to Web themselves.
    await act(async () => { sourceButton('Electron app').click() })
    await settle()
    await act(async () => { sourceButton('Web').click() })
    await settle()
    await stripBack()
    await settle()
    expect(frameSrc()).toBe('http://localhost:1423')
  })

  it('a second link after a source chosen by hand starts from that choice', async () => {
    await startOnElectron()
    await act(async () => { ui.click('http://localhost:4000/x') })
    await settle()
    await act(async () => { sourceButton('Electron app').click() })
    await settle()
    await act(async () => { sourceButton('Web').click() })
    await settle()
    // Web is now the user's own choice: the next visit replaces Web, and its way back stays on it.
    await act(async () => { ui.click('http://localhost:4000/y') })
    await settle()
    await stripBack()
    await settle()
    expect(frameSrc()).toBe('http://localhost:1423')

    // And the other way: Electron chosen by hand, then a link, then back.
    await act(async () => { ui.click('http://localhost:4000/x') })
    await settle()
    await act(async () => { sourceButton('Electron app').click() })
    await settle()
    await act(async () => { ui.click('http://localhost:4000/y') })
    await settle()
    expect(frameSrc()).toBe('http://localhost:4000/y')
    await stripBack()
    await settle()
    expect(onWeb()).toBe(false)
  })

  it('a second visit after the first was left switches to the web page again', async () => {
    await startOnElectron()
    await act(async () => { ui.click('http://localhost:4000/x') })
    await settle()
    await stripBack()
    await settle()
    expect(onWeb()).toBe(false)
    await act(async () => { ui.click('http://localhost:4000/y') })
    await settle()
    // The harness, like DashboardView, numbers a lane's visits from 1 again once one has ended.
    expect(ui.visits.a.seq).toBe(1)
    expect(frameSrc()).toBe('http://localhost:4000/y')
  })
})

describe('a visit to an address where nothing answers', () => {
  it('names the visit\'s address, not the lane\'s pin', async () => {
    lanes = { a: { sid: 'a', terminalId: 'ta', reserved: 1423, servers: [] } }
    localStorage.setItem('operator.preview.port.main-a', '1422')
    ;(globalThis as Record<string, unknown>).fetch = async () => { throw new Error('refused') }
    await mount('a', { a: { url: 'http://localhost:4000/visited', seq: 1 } })
    await settle()
    expect(strip()).not.toBeNull()
    expect(host.textContent).toContain('Nothing is answering at localhost:4000/visited.')
    expect(host.textContent).not.toContain('Nothing is answering at 1422')
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-preview-visit-back]')!.click() })
    await settle()
    expect(host.textContent).toContain('Nothing is answering at 1422.')
  })
})

// Review #4833 M1. The lit row of the port menu means "unpin". During a visit the lit row is the
// visit's port, and choosing it deleted the lane's own pin.
describe('M1 (#4833): the port menu during a visit pins the port chosen', () => {
  const serves = (...ports: number[]) => {
    lanes = { a: { sid: 'a', terminalId: 'ta', reserved: 1423, servers: ports.map((port) => ({ port, attributed: 'sniffed' as const })) } }
  }
  const choose = async (port: number) => {
    await act(async () => { host.querySelector<HTMLButtonElement>('button[title="Choose which server to preview"]')!.click() })
    const row = host.querySelector<HTMLButtonElement>(`[data-preview-port-row="${port}"]`)
    expect(row, `the menu lists :${port}`).not.toBeNull()
    await act(async () => { row!.click() })
    await settle()
  }
  const visitAndChoose = async (pin: number, visited: number) => {
    localStorage.setItem('operator.preview.port.main-a', String(pin))
    await mount('a', { a: { url: `http://localhost:${visited}/v`, seq: 1 } })
    await settle()
    expect(frameSrc()).toBe(`http://localhost:${visited}/v`)
    expect(strip()).not.toBeNull()
    await choose(visited)
    expect(frameSrc()).toBe(`http://localhost:${visited}`)
    expect(storedPin('a')).toBe(String(visited))
    expect(strip()).toBeNull()
    expect(ended).toEqual(['a'])
  }

  it('pin 4000, visit 5173, choose 5173: shows 5173 and pins it', async () => {
    serves(4000, 5173)
    await visitAndChoose(4000, 5173)
  })

  it('pin 5173, visit 4000, choose 4000: shows 4000 and pins it', async () => {
    serves(4000, 5173)
    await visitAndChoose(5173, 4000)
  })

  it('pin 4000, visit 3000, choose 3000: shows 3000 and pins it', async () => {
    serves(3000, 4000, 5173)
    await visitAndChoose(4000, 3000)
  })

  it('with no visit, choosing another port pins it (control)', async () => {
    serves(4000, 5173)
    localStorage.setItem('operator.preview.port.main-a', '4000')
    await mount('a')
    await settle()
    await choose(5173)
    expect(frameSrc()).toBe('http://localhost:5173')
    expect(storedPin('a')).toBe('5173')
  })

  it('with no visit, choosing the lit row still unpins', async () => {
    serves(4000, 5173)
    localStorage.setItem('operator.preview.port.main-a', '5173')
    await mount('a')
    await settle()
    await choose(5173)
    expect(storedPin('a')).toBeNull()
    expect(frameSrc()).toBe('http://localhost:4000')
  })
})
