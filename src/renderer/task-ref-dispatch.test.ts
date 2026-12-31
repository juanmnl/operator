import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { installMockBridge } from '../../dev/mock-bridge'
import type { DispatchRecord, Project, ProjectTask } from '../shared/types'
import { taskRef } from '../shared/task-ref'
import { submitQueue } from './lib/submit-queue'
import App from './App'

// THE TASK REF IN THE HEADER A LANE RECEIVES, in the whole app and by every way a task gets to a lane:
// what is typed or put on the command line, the task that is saved, and the record in the log.
// Fixture: operator (t0) and code (t1) and research (t2) run; design does not.

let host: HTMLDivElement
let root: Root
let projects: Project[]
let open: Array<Record<string, unknown>>
let answers: Array<Record<string, unknown>>
let statuses: Array<Record<string, unknown>>
let deliver: (d: { terminalId: string; to: string; result: string }) => void
const saved: Record<string, unknown> = {}
const settle = (ms = 100) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click() }); await settle() }
/** Waits, a step at a time, until `read` gives something. */
async function until<T>(read: () => T | undefined | null | false, what: string): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const v = read()
    if (v) return v
    await settle(100)
  }
  throw new Error(`never: ${what}`)
}

beforeEach(async () => {
  const g = globalThis as Record<string, unknown>
  for (const k of ['ResizeObserver', 'fetch', 'matchMedia', 'IS_REACT_ACT_ENVIRONMENT']) saved[k] = g[k]
  saved.scrollIntoView = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = () => {}
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  g.fetch = async () => { throw new Error('refused') }
  localStorage.clear()
  installMockBridge()
  projects = []; open = []; answers = []; statuses = []
  const bridge = window.operator as unknown as Record<string, unknown>
  bridge.sessionPorts = async () => []
  bridge.saveProjects = (p: Project[]) => { projects = p }
  bridge.openDispatches = async () => ({ requests: open.splice(0), addresses: [{ sessionId: 's-code', address: 'uds:/tmp/cc-socks/1.sock' }], lanes: [] })
  bridge.answerDispatch = async (id: number, v: object) => { answers.push({ id, ...v }) }
  bridge.artifactPendingStatus = async () => statuses.splice(0)
  bridge.artifactAckStatus = async () => {}
  bridge.onLaneDelivery = (cb: typeof deliver) => { deliver = cb; return () => {} }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(h(App)) })
  await until(() => projects.length && host.querySelector('[data-rail-session="s-code"]'), 'the app is up')
}, 30_000)
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  const { scrollIntoView, ...globals } = saved
  Object.assign(globalThis, globals)
  Element.prototype.scrollIntoView = scrollIntoView as typeof Element.prototype.scrollIntoView
  delete (window as { operator?: unknown }).operator
  localStorage.clear()
})

type Call = { fn: string; id?: string; data?: string; opts?: { initialPrompt?: string } }
const calls = () => (window as unknown as { __calls: Call[] }).__calls
const typedInto = (id: string, text: string) => calls().filter((c) => c.fn === 'terminalWrite' && c.id === id && c.data!.includes(text)).map((c) => c.data!.replace(/\x1b\[20[01]~|\r/g, ''))
const spawnedWith = (text: string) => calls().filter((c) => c.fn === 'terminalSpawn').map((c) => c.opts?.initialPrompt ?? '').filter((p) => p.includes(text))
const tasksOf = (text: string): ProjectTask[] => (projects[0].tasks ?? []).filter((t) => t.text === text)
const record = (id: string): DispatchRecord | undefined => projects[0].dispatches?.find((d) => d.id === id)
/** A dispatch line in a lane, as the transcript reports it. */
const dispatch = (id: string, terminalId: string, role: string, task: string) => act(async () => {
  (window as unknown as { __mockDispatch: (d: object) => void }).__mockDispatch({ id, terminalId, role, task })
})
/** A call of `mcp__operator__dispatch`. */
const ask = (id: number, roleId: string, terminalId: string, lane: string, body: string, kind = 'dispatch') => {
  open.push({ id, at: new Date().toISOString(), terminalId, projectId: projects[0].id, roleId, kind, lane, body })
  return until(() => answers.find((a) => a.id === id), `request ${id} answered`)
}
/** A control of a dispatch's row, on the project's Team page. */
const rowControl = async <T extends Element>(what: string, row: string): Promise<T> => {
  if (!host.querySelector('[data-comms-log]')) await click(host.querySelector(`[data-rail-project-header="${projects[0].id}"]`)!)
  return until(() => host.querySelector<T>(`[data-dispatch-${what}="${row}"]`), `${what} on ${row}`)
}
/** The first text `read` gives, which its lane then took: the queue types nothing more into a lane that
 *  has not confirmed the last one, and it outlives a test. */
const firstOf = async (read: () => string[], what: string) => {
  const text = await until(() => read()[0], what)
  for (const id of ['t0', 't1', 't2']) if (submitQueue.pending(id)) submitQueue.confirm(id)
  return text
}
const header = (from: string, id: string) => `[Operator · message from ${from} · task ${taskRef(id)}] `

describe('the ref of a task reaches its lane', () => {
  it('sent: a dispatch line to a running lane', async () => {
    await dispatch('s1', 't0', 'code', 'Fix the header')
    const text = await firstOf(() => typedInto('t1', 'Fix the header'), 'typed')
    const [task] = tasksOf('Fix the header')
    expect(text).toBe(`${header('Operator', task.id)}Fix the header`)
    expect(record('s1')).toMatchObject({ outcome: 'sent', taskId: task.id })
  })

  it('launched: the opening brief of a lane that was not running', async () => {
    await dispatch('s2', 't0', 'design', 'Draw the header')
    const text = await firstOf(() => spawnedWith('Draw the header'), 'launched')
    const [task] = await until(() => { const t = tasksOf('Draw the header'); return t.length ? t : null }, 'task')
    expect(text).toContain(`${header('Operator', task.id)}Draw the header`)
    expect(record('s2')!.taskId).toBe(task.id)
  })

  it('held, then approved', async () => {
    await dispatch('s3', 't2', 'code', 'Held work')
    const id = (await until(() => record('s3'), 'held')).taskId!
    expect(tasksOf('Held work')).toEqual([])
    await click(await rowControl('approve', 's3'))
    const text = await firstOf(() => typedInto('t1', 'Held work'), 'typed')
    expect(text).toBe(`${header('Research', id)}Held work`)
    expect(tasksOf('Held work').map((t) => t.id)).toEqual([id])
  })

  it('retried: the task of the record, and a new one for a record stored before refs', async () => {
    await dispatch('s4', 't0', 'code', 'Lost work')
    const first = await firstOf(() => typedInto('t1', 'Lost work'), 'typed')
    const old = 'd-stranded-live'
    const text = record(old)!.task
    expect(record(old)!.taskId).toBeUndefined()
    await click(await rowControl('retry', old))
    const retried = await firstOf(() => typedInto('t1', text), 'typed again')
    const { taskId } = record(old)!
    expect(retried).toBe(`${header('Operator', taskId!)}${text}`)
    expect(tasksOf(text).map((t) => t.id)).toEqual([taskId])
    expect(first).toContain(taskRef(record('s4')!.taskId!))
    expect(record('s4')!.taskId).not.toBe(taskId)
  })

  it('routed: a dispatch that named no lane keeps its task', async () => {
    await dispatch('s5', 't0', 'nobody', 'Unrouted work')
    const id = (await until(() => record('s5'), 'recorded')).taskId!
    const select = await rowControl<HTMLSelectElement>('route', 's5')
    await act(async () => { select.value = 'code'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(await firstOf(() => typedInto('t1', 'Unrouted work'), 'typed')).toBe(`${header('Operator', id)}Unrouted work`)
    expect(tasksOf('Unrouted work').map((t) => t.id)).toEqual([id])
  })

  it('over the bus: the text to send, the answer and the task agree', async () => {
    const sent = await ask(1, 'operator', 't0', 'code', 'Bus work')
    const [task] = await until(() => { const t = tasksOf('Bus work'); return t.length ? t : null }, 'task')
    expect(sent).toMatchObject({ outcome: 'send', taskId: task.id, text: `${header('Operator', task.id)}Bus work` })
    expect(record('bus-1')).toMatchObject({ outcome: 'sent', overBus: true, taskId: task.id, task: 'Bus work', fromRoleId: 'operator', toRoleId: 'code' })
    const launching = await ask(2, 'operator', 't0', 'design', 'Bus launch')
    expect(launching.outcome).toBe('launching')
    expect(await firstOf(() => spawnedWith('Bus launch'), 'launched')).toContain(header('Operator', launching.taskId as string))
  })
})

describe('a bus dispatch whose send failed', () => {
  const long = `Bus work that is lost\n\n${'detail '.repeat(20)}end`
  const lose = async (id: number) => {
    await ask(id, 'operator', 't0', 'code', long)
    await until(() => record(`bus-${id}`), 'logged')
    await act(async () => { deliver({ terminalId: 't0', to: 'uds:/tmp/cc-socks/1.sock', result: '{"success":false,"message":"this socket path is stale"}' }) })
    await until(() => record(`bus-${id}`)!.outcome === 'undelivered', 'undelivered')
  }

  it('reads undelivered with its first line only, and Retry types the whole task under the same ref', async () => {
    await lose(11)
    const { taskId, task } = record('bus-11')!
    expect(task).toBe('Bus work that is lost')
    await click(await rowControl('retry', 'bus-11'))
    const text = await firstOf(() => typedInto('t1', 'Bus work that is lost'), 'typed')
    expect(text).toBe(`${header('Operator', taskId!)}${long}`)
    expect(tasksOf(long).map((t) => [t.id, t.status])).toEqual([[taskId, 'running']])
    expect(record('bus-11')).toMatchObject({ outcome: 'sent', taskId, task: long })
    expect(record('bus-11')!.overBus).toBeUndefined()
  })

  it('reads routed until the lane\'s send is seen to succeed (Review #6540 G5)', async () => {
    await ask(14, 'operator', 't0', 'code', 'Bus work that arrives')
    await until(() => record('bus-14'), 'logged')
    const label = async () => (await rowControl<HTMLElement>('row', 'bus-14')).querySelector('[data-dispatch-outcome]')!.textContent
    expect(await label()).toBe('routed · delivery not seen')
    await act(async () => { deliver({ terminalId: 't0', to: 'uds:/tmp/cc-socks/1.sock', result: '{"success":true,"msg_id":"m1"}' }) })
    await until(() => record('bus-14')!.deliveredAt, 'delivered')
    expect(await label()).toBe('delivered')
    expect(record('bus-14')!.outcome).toBe('sent')
  })

  it('no longer waits for the person when the lane dispatches the same task again (Review #6540 G4)', async () => {
    await lose(12)
    await ask(13, 'operator', 't0', 'code', long)
    await until(() => record('bus-13'), 'logged')
    expect([record('bus-12')!.outcome, record('bus-13')!.outcome]).toEqual(['resent', 'sent'])
  })
})

describe('a status by ref', () => {
  it('closes the task it names, not the newer one in the same lane', async () => {
    await dispatch('a1', 't0', 'code', 'Older work')
    await dispatch('a2', 't0', 'code', 'Newer work')
    const older = await until(() => tasksOf('Older work')[0], 'older')
    const newer = await until(() => tasksOf('Newer work')[0], 'newer')
    statuses.push({ id: 1, at: new Date().toISOString(), terminalId: 't1', projectId: projects[0].id, taskId: taskRef(older.id), status: 'blocked' })
    await until(() => tasksOf('Older work')[0].blockedAt || (tasksOf('Older work')[0].status !== 'running'), 'applied')
    expect(tasksOf('Newer work')[0]).toMatchObject({ id: newer.id, status: 'running' })
  })

  it('changes no task of another role, unless the coordinator sent it (Review #6540 G1)', async () => {
    await dispatch('g1', 't0', 'code', 'Work of Code')
    const task = await until(() => tasksOf('Work of Code')[0], 'task')
    const now = () => tasksOf('Work of Code')[0]
    const row = { at: new Date().toISOString(), projectId: projects[0].id, taskId: taskRef(task.id), status: 'done' }
    // By the role in the row, and by the lane's own role for a row that an older MCP server stored.
    statuses.push({ ...row, id: 1, terminalId: 't2', roleId: 'research' }, { ...row, id: 2, terminalId: 't2' })
    await until(() => !statuses.length, 'read')
    await settle()
    expect(now().status).toBe('running')
    statuses.push({ ...row, id: 3, terminalId: 't0', roleId: 'operator' })
    await until(() => now().status === 'done', 'applied')
  })
})
