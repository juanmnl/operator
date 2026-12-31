// THE WORK TAB'S RECORDS, as a graph. Pure: tasks, dispatch records and report headlines in; nodes
// and the links between them out. Spec: dev/results/process-graph-spec-2026-12-30.md.
//
// A NODE IS A TASK, A REPORT OR A DISPATCH THAT DID NOT ARRIVE. A task belongs to the lane that
// received it, a report to the lane that filed it. Lanes are named by ROLE, so a restarted lane
// and several instances of one role are one lane here.
//
// TWO LINKS:
//   - a report and a task that cites it: `#N` in the task's text, where N is a report of this
//     project filed before the task. Read from the text when the graph is built.
//   - a task and its own report: only when the report names its task (`WorkReport.taskId`), or the
//     task names its report (`WorkTask.reportId`). Nothing records that today, so in version 1 no
//     such link exists. The fields are optional so that the day they are recorded the links appear
//     with no change here or in the layout.
//
// The same holds for a report's branch, head and merged check: optional, carried to the node.

/** The tab's name. One place, so it is cheap to change. */
export const WORK_TAB_LABEL = 'Work'

export interface WorkTask {
  id: string
  text: string
  roleId?: string
  status?: 'queued' | 'running' | 'done' | 'abandoned'
  blockedAt?: string
  fromRoleId?: string
  createdAt: string
  startedAt?: string
  doneAt?: string
  /** Later: the number of the report that answers this task. */
  reportId?: number
}

export interface WorkDispatch {
  id: string
  at: string
  fromRoleId?: string
  toRoleId?: string
  task: string
  outcome: string
  /** The delivery of a lane's reply, not a dispatch of its own: never a node. */
  replyId?: string
}

/** A report without its text: what the headline query returns. */
export interface WorkReport {
  id: number
  at: string
  roleId?: string | null
  headline: string
  /** Later: the task this report answers. */
  taskId?: string | null
  /** Later: the branch the report's work is on, its head, and whether that head is in main. */
  branch?: string | null
  head?: string | null
  merged?: boolean | null
}

/** A lane as the graph needs it: its role, and what it is doing now. */
export interface WorkLane {
  roleId: string
  name: string
  accent?: string
  /** The lane's phase now (`SessionPhase`), absent when no lane of the role is open. */
  phase?: string
  /** The lane needs the user now (lib/needs-you). */
  needsYou?: boolean
}

export type WorkKind = 'task' | 'report' | 'held' | 'stopped'
export type WorkState =
  | 'running' | 'waiting' | 'ended' | 'unseen' | 'needs-you' | 'blocked'
  | 'filed' | 'report-unseen' | 'merged'
  | 'held' | 'stopped'

export interface WorkNode {
  /** `t:<task id>`, `r:<report number>` or `d:<dispatch id>`. */
  key: string
  kind: WorkKind
  state: WorkState
  /** The role of the lane whose column it is in. */
  lane: string
  /** The role of the lane it came from (a task, a dispatch), or null when the user sent it. */
  from: string | null
  at: string
  ms: number
  /** Local day, `YYYY-MM-DD`. */
  day: string
  /** A task handed to a lane and not finished, or a dispatch waiting for approval. It does not
   *  change while the lane goes from one turn to the next, which is why the titles rule reads it. */
  open: boolean
  /** The first line of the task, or the report's headline. */
  title: string
  /** A report's own number; a task's own report, when that is recorded. */
  reportId?: number
  /** The reports a task cites, oldest first. Only reports of this project filed before it. */
  cites: number[]
  branch?: string
  head?: string
  merged?: boolean
}

export interface WorkGraph {
  /** Oldest first. */
  nodes: WorkNode[]
  byKey: Map<string, WorkNode>
}

const pad = (n: number) => String(n).padStart(2, '0')
/** The local day of a time, `YYYY-MM-DD`. */
export function dayKey(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
/** `09:31`, local. */
export function clock(ms: number): string {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** `Tue 30 Dec`, or `30 Dec` when `short`. */
export function dayLabel(day: string, short = false): string {
  const [y, m, d] = day.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  return `${short ? '' : `${DAYS[date.getDay()]} `}${d} ${MONTHS[m - 1]}`
}

/** The first line that has text, without a delivery header (`[Operator · message from X]`). */
export function firstLine(text: string): string {
  const body = text.replace(/^\s*\[[^\]\n]{0,80}\]\s*/, '')
  for (const line of body.split('\n')) {
    const t = line.trim()
    if (t) return t
  }
  return ''
}

/** The report numbers a text cites: `#412`. Not part of a word or a longer number, and not a
 *  colour (`#ff9f45` has letters; `#123456` is taken as a colour when six digits long). */
export function citedIn(text: string): number[] {
  const out: number[] = []
  for (const m of text.matchAll(/(^|[^\w#&/])#(\d{1,7})(?![\w-])/g)) {
    if (m[2].length === 6) continue
    const n = Number(m[2])
    if (n > 0 && !out.includes(n)) out.push(n)
  }
  return out
}

/** Dispatch outcomes that are a node of their own. Every other outcome reached a lane or is queued
 *  for one, and the task it made is the node. */
const HELD = new Set(['pending-approval'])
const STOPPED = new Set(['undelivered', 'unassigned', 'rejected', 'stale', 'hop-limit', 'pair-brake', 'paused'])

/** DOES THIS NODE NEED THE USER? The Needs you filter and its count. One rule, in one place:
 *  a task whose lane asks, a blocked task, and a dispatch held for approval. */
export function needsYou(node: Pick<WorkNode, 'state'>): boolean {
  return node.state === 'needs-you' || node.state === 'blocked' || node.state === 'held'
}

/** IS THIS NODE LIVE? Live rows are the ones titled in the graph when there is no room for a
 *  title beside every row (lib/work-graph-layout). One rule, in one place: work that is open.
 *  That is a task in the states running, needs you and blocked, a task its lane holds between two
 *  turns (drawn waiting), and a dispatch held for approval. Not a queued task. */
export function isLive(node: Pick<WorkNode, 'open'>): boolean {
  return node.open
}

const BUSY = new Set(['running', 'compacting'])

export interface WorkInput {
  tasks: readonly WorkTask[]
  dispatches: readonly WorkDispatch[]
  reports: readonly WorkReport[]
  lanes: readonly WorkLane[]
  /** The role reports go to and the user's own tasks come from: the first column. */
  coordinator: string
  /** What ended or was filed after this time is "not seen". Null: nothing is. */
  seenThrough: number | null
}

export function buildWorkGraph(i: WorkInput): WorkGraph {
  const lanes = new Map(i.lanes.map((l) => [l.roleId, l]))
  const nodes: WorkNode[] = []
  const reports = new Map<number, WorkReport>()
  for (const r of i.reports) if (r.roleId && lanes.has(r.roleId)) reports.set(r.id, r)
  const at = (iso: string | undefined) => { const ms = iso ? Date.parse(iso) : NaN; return Number.isFinite(ms) ? ms : null }
  const unseen = (ms: number | null) => i.seenThrough !== null && ms !== null && ms > i.seenThrough

  // A report names its task, or a task names its report: either way the task knows its report.
  const ownReport = new Map<string, number>()
  for (const r of reports.values()) if (r.taskId) ownReport.set(r.taskId, r.id)

  // Which open task is the lane on? Not recorded: the newest one is taken as the one it works on,
  // and any older open one as waiting.
  const newestOpen = new Map<string, string>()
  for (const t of i.tasks) {
    if (!t.roleId || t.status !== 'running') continue
    const ms = at(t.startedAt ?? t.createdAt) ?? 0
    const cur = newestOpen.get(t.roleId)
    const curMs = cur ? at(i.tasks.find((x) => x.id === cur)?.startedAt ?? i.tasks.find((x) => x.id === cur)?.createdAt) ?? 0 : -1
    if (ms >= curMs) newestOpen.set(t.roleId, t.id)
  }

  for (const t of i.tasks) {
    if (!t.roleId || !lanes.has(t.roleId)) continue
    const ms = at(t.startedAt ?? t.createdAt)
    if (ms === null) continue
    const lane = lanes.get(t.roleId)!
    let state: WorkState
    if (t.status === 'done' || t.status === 'abandoned') state = unseen(at(t.doneAt)) ? 'unseen' : 'ended'
    else if (t.status === 'running' && t.blockedAt) state = 'blocked'
    else if (t.status === 'running' && newestOpen.get(t.roleId) === t.id) state = lane.needsYou ? 'needs-you' : BUSY.has(lane.phase ?? '') ? 'running' : 'waiting'
    else state = 'waiting'
    const own = t.reportId ?? ownReport.get(t.id)
    nodes.push({
      key: `t:${t.id}`, kind: 'task', state, lane: t.roleId, from: t.fromRoleId && lanes.has(t.fromRoleId) ? t.fromRoleId : null,
      at: new Date(ms).toISOString(), ms, day: dayKey(ms), open: t.status === 'running', title: firstLine(t.text),
      reportId: own !== undefined && reports.has(own) ? own : undefined,
      cites: citedIn(t.text).filter((n) => { const r = reports.get(n); return !!r && (at(r.at) ?? Infinity) <= ms && n !== own }).sort((a, b) => a - b),
    })
  }
  for (const r of reports.values()) {
    const ms = at(r.at)
    if (ms === null) continue
    nodes.push({
      key: `r:${r.id}`, kind: 'report', state: r.merged ? 'merged' : unseen(ms) ? 'report-unseen' : 'filed',
      lane: r.roleId!, from: null, at: r.at, ms, day: dayKey(ms), open: false, title: r.headline, reportId: r.id, cites: [],
      branch: r.branch || undefined, head: r.head || undefined, merged: r.merged ?? undefined,
    })
  }
  for (const d of i.dispatches) {
    if (d.replyId) continue
    const held = HELD.has(d.outcome)
    if (!held && !STOPPED.has(d.outcome)) continue
    const ms = at(d.at)
    if (ms === null) continue
    const from = d.fromRoleId && lanes.has(d.fromRoleId) ? d.fromRoleId : null
    // A dispatch to a role the project does not have is drawn in its sender's column.
    const lane = d.toRoleId && lanes.has(d.toRoleId) ? d.toRoleId : from ?? i.coordinator
    nodes.push({ key: `d:${d.id}`, kind: held ? 'held' : 'stopped', state: held ? 'held' : 'stopped', lane, from, at: d.at, ms, day: dayKey(ms), open: held, title: firstLine(d.task), cites: [] })
  }
  // By time; at the same instant a report before the task that may cite it, then by key, so the
  // order never depends on the order of the inputs.
  const rank = (n: WorkNode) => (n.kind === 'report' ? 0 : 1)
  nodes.sort((a, b) => a.ms - b.ms || rank(a) - rank(b) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  return { nodes, byKey: new Map(nodes.map((n) => [n.key, n])) }
}

export const reportKey = (id: number) => `r:${id}`

/** One step of a chain: a report and a task that cites it, or a task and its own report. */
export type WorkLink =
  | { kind: 'cite'; report: string; task: string }
  | { kind: 'own'; task: string; report: string }

/** What a node came from, nearest in time first: the reports a task cites; a report's own task. */
export function cameFrom(g: WorkGraph, node: WorkNode): WorkNode[] {
  if (node.kind === 'task') return node.cites.map((n) => g.byKey.get(reportKey(n))).filter((x): x is WorkNode => !!x).sort((a, b) => b.ms - a.ms)
  if (node.kind === 'report') return g.nodes.filter((n) => n.kind === 'task' && n.reportId === node.reportId).sort((a, b) => b.ms - a.ms)
  return []
}
/** What came of a node, nearest in time first: the tasks that cite a report; a task's own report. */
export function cameOf(g: WorkGraph, node: WorkNode): WorkNode[] {
  if (node.kind === 'report') return g.nodes.filter((n) => n.kind === 'task' && n.cites.includes(node.reportId!))
  if (node.kind === 'task' && node.reportId !== undefined) { const r = g.byKey.get(reportKey(node.reportId)); return r ? [r] : [] }
  return []
}

/** THE CHAIN OF A NODE: everything it came from and everything that came of it, with the links
 *  between them. In version 1 a chain is one step long in each direction, because no task knows
 *  its report; with that recorded it runs the whole way. */
export function chainOf(g: WorkGraph, key: string): { keys: Set<string>; links: WorkLink[] } {
  const keys = new Set<string>()
  const links: WorkLink[] = []
  const start = g.byKey.get(key)
  if (!start) return { keys, links }
  keys.add(key)
  const link = (a: WorkNode, b: WorkNode): WorkLink => (a.kind === 'report' ? { kind: 'cite', report: a.key, task: b.key } : { kind: 'own', task: a.key, report: b.key })
  const seen = new Set<string>()
  const add = (l: WorkLink) => { const id = `${l.kind}:${l.report}:${l.task}`; if (!seen.has(id)) { seen.add(id); links.push(l) } }
  const walk = (from: WorkNode, next: (n: WorkNode) => WorkNode[], up: boolean, visited: Set<string>) => {
    for (const n of next(from)) {
      add(up ? link(n, from) : link(from, n))
      keys.add(n.key)
      if (visited.has(n.key)) continue
      visited.add(n.key)
      walk(n, next, up, visited)
    }
  }
  walk(start, (n) => cameFrom(g, n), true, new Set([key]))
  walk(start, (n) => cameOf(g, n), false, new Set([key]))
  return { keys, links }
}

/** The days that have nodes, oldest first. */
export function daysOf(nodes: readonly WorkNode[]): string[] {
  const out: string[] = []
  for (const n of nodes) if (out[out.length - 1] !== n.day && !out.includes(n.day)) out.push(n.day)
  return out.sort()
}

/** The most nodes drawn. Past it the oldest shown day is folded away again. */
export const WORK_NODES_MAX = 300

/** WHICH DAYS ARE SHOWN: the last day with records and `extra` days before it, fewer when together
 *  they hold more than WORK_NODES_MAX nodes (the newest day is always shown whole). */
export function shownDays(nodes: readonly WorkNode[], extra: number): { shown: string[]; earlier: { day: string; count: number } | null } {
  const days = daysOf(nodes)
  if (!days.length) return { shown: [], earlier: null }
  const count = (day: string) => nodes.reduce((n, x) => n + (x.day === day ? 1 : 0), 0)
  let from = Math.max(0, days.length - 1 - Math.max(0, extra))
  let total = days.slice(from).reduce((n, d) => n + count(d), 0)
  while (total > WORK_NODES_MAX && from < days.length - 1) { total -= count(days[from]); from++ }
  const before = days[from - 1]
  return { shown: days.slice(from), earlier: before ? { day: before, count: count(before) } : null }
}

/** The state in words, for the card, the list and a node's name. */
export const STATE_WORD: Record<WorkState, string> = {
  running: 'Running', waiting: 'Waiting', ended: 'Turn ended', unseen: 'Ended, not seen', 'needs-you': 'Needs you', blocked: 'Blocked',
  filed: 'Report', 'report-unseen': 'Report, not seen', merged: 'Merged', held: 'Held for approval', stopped: 'Not delivered',
}

/** A node's accessible name: `Task to Code, running, 11:18: Build the …`. */
export function nodeName(node: WorkNode, laneName: string): string {
  const what = node.kind === 'report' ? `Report #${node.reportId} from ${laneName}` : node.kind === 'task' ? `Task to ${laneName}` : `Dispatch to ${laneName}`
  const state = node.kind === 'report' && node.state === 'filed' ? '' : `, ${STATE_WORD[node.state].toLowerCase()}`
  return `${what}${state}, ${clock(node.ms)}: ${node.title}`
}
