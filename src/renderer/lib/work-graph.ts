// THE WORK TAB'S RECORDS, as a graph. Pure: tasks, dispatch records and report headlines in; nodes
// and the links between them out. Spec: dev/results/process-graph-spec-2026-12-30.md.
//
// A NODE IS A TASK, A REPORT OR A DISPATCH THAT DID NOT ARRIVE. A task belongs to the lane that
// received it, a report to the lane that filed it. A COLUMN is a ROLE, so a restarted lane and
// several lanes of one role share a column. A task's STATE is read from the one open lane that
// holds it (`laneOfTask`), not from the role.
//
// TWO LINKS:
//   - a report and a task that cites it: `#N` in the task's text, where N is a report of this
//     project filed before the task. Read from the text when the graph is built.
//   - a task and its own report: when the report names its task (`WorkReport.taskId`, recorded
//     through the task's ref since 2026-12-31), or the task names its report
//     (`WorkTask.reportId`). Older reports name no task and have the first link only.
//
// A report's branch, commit, verdict and merged check are optional and carried to the node. The
// merged check is never the node's state (`WorkNode.inBase`).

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
  /** The lane the task was handed to: its Claude session id, which stays across a restart, and
   *  its terminal id, which does not (a restart numbers terminals again). */
  terminalId?: string
  claudeSessionId?: string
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
  /** The task this report answers, when the lane named one. */
  taskId?: string | null
  /** The branch and commit of the lane's own folder when it reported, and whether the project's
   *  local main branch contains that commit (`workMergedHeads`; absent when not asked or not known). */
  branch?: string | null
  head?: string | null
  merged?: boolean | null
  verdict?: 'pass' | 'changes' | null
}

/** Why an open lane waits on the user, as the Work tab counts it (lib/work-lanes `laneAsks`). */
export type WorkAsk = 'asking' | 'approval' | 'startup' | 'stranded' | 'decision'

/** One open lane of a role. */
export interface WorkLaneOpen {
  terminalId: string
  claudeSessionId?: string
  /** The lane's phase now (`SessionPhase`). */
  phase?: string
  /** It waits on the user, and why. */
  asks?: WorkAsk | null
}

/** A column: a role, and the lanes of that role that are open now. */
export interface WorkLane {
  roleId: string
  name: string
  accent?: string
  /** The open lanes of the role. Absent or empty: none is open. */
  lanes?: readonly WorkLaneOpen[]
}

/** WHICH OPEN LANE HOLDS A TASK. One rule, in one place.
 *    1. the open lane with the task's Claude session id;
 *    2. else the open lane with the task's terminal id, when the task has no session id or that
 *       lane's session id is not known. A terminal id alone is not trusted against a lane whose
 *       session id is known and differs: terminal ids are numbered again after a restart, so the
 *       same number can be another lane;
 *    3. else the role's only open lane, only when the task or that lane has no session id. When
 *       both are known and differ, the task belongs to a lane that is not open (one that Operator
 *       suspended while idle is not counted as open), and it is not shown on another lane;
 *    4. else null: its lane is not open, or several are and nothing says which has the task
 *       (`laneNotOpen` tells the two apart). */
export function laneOfTask(task: Pick<WorkTask, 'terminalId' | 'claudeSessionId'>, open: readonly WorkLaneOpen[]): WorkLaneOpen | null {
  if (task.claudeSessionId) {
    const bySession = open.find((l) => l.claudeSessionId === task.claudeSessionId)
    if (bySession) return bySession
  }
  if (task.terminalId) {
    const byTerminal = open.find((l) => l.terminalId === task.terminalId && (!task.claudeSessionId || !l.claudeSessionId))
    if (byTerminal) return byTerminal
  }
  return open.length === 1 && (!task.claudeSessionId || !open[0].claudeSessionId) ? open[0] : null
}

/** A task that `laneOfTask` ties to no lane: is its lane known to be not open? Yes when no lane of
 *  the role is open, and when the task and every open lane have a session id (none matched). */
export function laneNotOpen(task: Pick<WorkTask, 'claudeSessionId'>, open: readonly WorkLaneOpen[]): boolean {
  return open.length === 0 || (!!task.claudeSessionId && open.every((l) => !!l.claudeSessionId))
}

export type WorkKind = 'task' | 'report' | 'held' | 'stopped'
export type WorkState =
  | 'running' | 'waiting' | 'ended' | 'unseen' | 'needs-you' | 'blocked'
  | 'filed' | 'report-unseen'
  | 'held' | 'stopped'

export interface WorkNode {
  /** `t:<task id>`, `r:<report number>` or `d:<dispatch id>`. */
  key: string
  kind: WorkKind
  state: WorkState
  /** The role of the lane whose column it is in. */
  lane: string
  /** The role of the lane it came from (a task, a dispatch). Null: no sender is recorded. That is
   *  a task the user started, and also every task stored before the sender was recorded, so null
   *  is never shown as "you". */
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
  /** A report: is its commit in the project's main branch (`base`)? `'in'` only when the report
   *  has a branch that is not the base: a lane in the main checkout, and one that has committed
   *  nothing, are contained from the start, and that says nothing. `'out'` also for work merged
   *  by squash or rebase. Never the node's state: "not seen" is not replaced by it. */
  inBase?: 'in' | 'out'
  base?: string
  verdict?: 'pass' | 'changes'
  /** A report: the key of the task it answers, when that task is in the graph. */
  taskKey?: string
  /** An open task: the open lane that holds it, for its state and for Open lane. Absent when its
   *  lane is not open (`laneClosed`: suspended, or closed), or when several lanes of the role are
   *  open and nothing says which has it (`laneUnknown`). */
  terminalId?: string
  laneClosed?: boolean
  laneUnknown?: boolean
  /** An open task whose lane holds more than one open task. Which of them the lane is on is not
   *  recorded: the newest is drawn with the lane's state and the others waiting. A guess. */
  guess?: boolean
  /** A task whose lane was closed before the task was finished. Nothing says its turn ended. */
  abandoned?: boolean
}

/** An open lane that waits on the user and holds no open task: counted in Needs you beside the
 *  nodes, and drawn above the graph, because it has no row of its own. */
export interface WorkAsking { roleId: string; terminalId: string; asks: WorkAsk }

export interface WorkGraph {
  /** Oldest first. */
  nodes: WorkNode[]
  byKey: Map<string, WorkNode>
  asking: WorkAsking[]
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
  /** The project's main branch, as `workMergedHeads` names it, when the reports carry `merged`. */
  base?: string
}

export function buildWorkGraph(i: WorkInput): WorkGraph {
  const lanes = new Map(i.lanes.map((l) => [l.roleId, l]))
  const nodes: WorkNode[] = []
  const reports = new Map<number, WorkReport>()
  for (const r of i.reports) if (r.roleId && lanes.has(r.roleId)) reports.set(r.id, r)
  const at = (iso: string | undefined) => { const ms = iso ? Date.parse(iso) : NaN; return Number.isFinite(ms) ? ms : null }
  const unseen = (ms: number | null) => i.seenThrough !== null && ms !== null && ms > i.seenThrough

  // A report names its task, or a task names its report: either way the task knows its report.
  // A task with several reports (a follow-up round reuses the ref) has the newest, and one from
  // the task's own role before one from another role: any lane can file under any task's ref.
  const answers = new Map<string, WorkReport[]>()
  for (const r of reports.values()) if (r.taskId) answers.set(r.taskId, [...(answers.get(r.taskId) ?? []), r])
  const ownReport = (t: WorkTask): number | undefined => {
    const all = answers.get(t.id)
    if (!all) return undefined
    const mine = all.filter((r) => r.roleId === t.roleId)
    return (mine.length ? mine : all).reduce((a, b) => (b.id > a.id ? b : a)).id
  }
  const taskIds = new Set(i.tasks.filter((t) => !!t.roleId && lanes.has(t.roleId)).map((t) => t.id))

  // Each open task and the open lane that holds it. A lane with several open tasks: which one it
  // is on is not recorded, so the one started last is taken as the one it works on and the others
  // as waiting. That is a guess, and the node says so (`guess`).
  const held = new Map<string, { lane: WorkLaneOpen | null; group: string }>()
  const groups = new Map<string, WorkTask[]>()
  for (const t of i.tasks) {
    if (!t.roleId || t.status !== 'running' || !lanes.has(t.roleId)) continue
    const open = lanes.get(t.roleId)!.lanes ?? []
    const lane = laneOfTask(t, open)
    const group = `${t.roleId}\n${lane ? lane.terminalId : ''}`
    held.set(t.id, { lane, group })
    groups.set(group, [...(groups.get(group) ?? []), t])
  }
  const started = (t: WorkTask) => at(t.startedAt ?? t.createdAt) ?? 0
  const current = new Map<string, string>()
  for (const [group, list] of groups) current.set(group, list.reduce((a, b) => (started(b) >= started(a) ? b : a)).id)
  const withTask = new Set<string>()

  for (const t of i.tasks) {
    if (!t.roleId || !lanes.has(t.roleId)) continue
    // Placed by when it was handed out, which never changes. A task that waits in the queue and
    // starts later keeps its row.
    const ms = at(t.createdAt) ?? at(t.startedAt)
    if (ms === null) continue
    const open = lanes.get(t.roleId)!.lanes ?? []
    const h = held.get(t.id)
    let state: WorkState
    if (t.status === 'done' || t.status === 'abandoned') state = unseen(at(t.doneAt)) ? 'unseen' : 'ended'
    else if (t.status === 'running' && t.blockedAt) state = 'blocked'
    else if (t.status === 'running' && h?.lane && current.get(h.group) === t.id) state = h.lane.asks ? 'needs-you' : BUSY.has(h.lane.phase ?? '') ? 'running' : 'waiting'
    else state = 'waiting'
    if (h?.lane) withTask.add(h.lane.terminalId)
    const own = t.reportId ?? ownReport(t)
    nodes.push({
      key: `t:${t.id}`, kind: 'task', state, lane: t.roleId, from: t.fromRoleId && lanes.has(t.fromRoleId) ? t.fromRoleId : null,
      at: new Date(ms).toISOString(), ms, day: dayKey(ms), open: t.status === 'running', title: firstLine(t.text),
      reportId: own !== undefined && reports.has(own) ? own : undefined,
      cites: citedIn(t.text).filter((n) => { const r = reports.get(n); return !!r && (at(r.at) ?? Infinity) <= ms && n !== own }).sort((a, b) => a - b),
      terminalId: h?.lane?.terminalId,
      laneClosed: (t.status === 'running' && !h?.lane && laneNotOpen(t, open)) || undefined,
      laneUnknown: (t.status === 'running' && !h?.lane && !laneNotOpen(t, open)) || undefined,
      guess: (h && (groups.get(h.group)?.length ?? 0) > 1) || undefined,
      abandoned: t.status === 'abandoned' || undefined,
    })
  }
  for (const r of reports.values()) {
    const ms = at(r.at)
    if (ms === null) continue
    nodes.push({
      key: `r:${r.id}`, kind: 'report', state: unseen(ms) ? 'report-unseen' : 'filed',
      lane: r.roleId!, from: null, at: r.at, ms, day: dayKey(ms), open: false, title: r.headline, reportId: r.id, cites: [],
      branch: r.branch || undefined, head: r.head || undefined,
      inBase: r.merged === false ? 'out' : r.merged === true && r.branch && r.branch !== i.base ? 'in' : undefined,
      base: i.base || undefined, verdict: r.verdict ?? undefined,
      taskKey: r.taskId && taskIds.has(r.taskId) ? `t:${r.taskId}` : undefined,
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
  // A lane that waits on the user and holds no open task has no node to carry that.
  const asking: WorkAsking[] = []
  for (const l of i.lanes) for (const o of l.lanes ?? []) if (o.asks && !withTask.has(o.terminalId)) asking.push({ roleId: l.roleId, terminalId: o.terminalId, asks: o.asks })
  return { nodes, byKey: new Map(nodes.map((n) => [n.key, n])), asking }
}

export const reportKey = (id: number) => `r:${id}`

/** One step of a chain: a report and a task that cites it, or a task and its own report. */
export type WorkLink =
  | { kind: 'cite'; report: string; task: string }
  | { kind: 'own'; task: string; report: string }

/** What a node came from, nearest in time first: the reports a task cites; a report's own task. */
export function cameFrom(g: WorkGraph, node: WorkNode): WorkNode[] {
  if (node.kind === 'task') return node.cites.map((n) => g.byKey.get(reportKey(n))).filter((x): x is WorkNode => !!x).sort((a, b) => b.ms - a.ms)
  if (node.kind === 'report') return g.nodes.filter((n) => n.kind === 'task' && (n.reportId === node.reportId || n.key === node.taskKey)).sort((a, b) => b.ms - a.ms)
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

/** The most open tasks of days before the ones shown that are drawn without being asked for. */
export const WORK_OLD_OPEN_MAX = 8

export interface WorkShown {
  /** The nodes drawn, oldest first. */
  nodes: WorkNode[]
  /** The days shown whole, oldest first. */
  days: string[]
  /** The day `Show <day>` adds, and how many of its nodes are not drawn yet. */
  earlier: { day: string; count: number } | null
  /** Open tasks of earlier days that are not drawn: `N older open tasks` draws them. */
  olderOpen: number
}

/** WHAT IS DRAWN. One rule, in one place.
 *    1. The days shown whole: the last day with records and `extra` days before it (`shownDays`).
 *    2. From every day before those, the work that is still open, under its own day's separator:
 *       a task not finished and a dispatch held for approval. A new day therefore hides nothing
 *       that is open, and Needs you counts every node that needs the user, whatever its day.
 *    3. The selected node, whatever its day, so that a new day does not close its card. Only the
 *       node: selecting an old open task does not show the days between it and now.
 *    4. THE BOUND. Work that needs the user (`needsYou`) and the selected node are always drawn.
 *       Of the other open tasks of earlier days, the WORK_OLD_OPEN_MAX newest are drawn and the
 *       rest are folded into `olderOpen` until `allOpen`. An open task can be weeks old (its lane
 *       is still open and was never told to stop), and a project can hold many of them. */
export function shownWork(nodes: readonly WorkNode[], o: { extra: number; selected?: string | null; allOpen?: boolean }): WorkShown {
  const { shown } = shownDays(nodes, o.extra)
  if (!shown.length) return { nodes: [], days: [], earlier: null, olderOpen: 0 }
  const first = shown[0]
  const keep = new Set<string>()
  const foldable: WorkNode[] = []
  for (const n of nodes) {
    if (n.day >= first) continue
    if (n.key === o.selected || needsYou(n)) keep.add(n.key)
    else if (n.open) foldable.push(n)
  }
  const drawn = o.allOpen ? foldable : foldable.slice(Math.max(0, foldable.length - WORK_OLD_OPEN_MAX))
  for (const n of drawn) keep.add(n.key)
  const out = nodes.filter((n) => n.day >= first || keep.has(n.key))
  // `Show <day>` names the nearest earlier day that has rows not drawn yet. A day whose rows are
  // all drawn already (all of them open work) is passed over: showing it would change nothing.
  const left = new Map<string, number>()
  for (const n of nodes) if (n.day < first && !keep.has(n.key)) left.set(n.day, (left.get(n.day) ?? 0) + 1)
  const day = [...left.keys()].sort().pop()
  return { nodes: out, days: shown, earlier: day ? { day, count: left.get(day)! } : null, olderOpen: foldable.length - drawn.length }
}

/** The state in words, for the card, the list and a node's name. */
export const STATE_WORD: Record<WorkState, string> = {
  running: 'Running', waiting: 'Waiting', ended: 'Turn ended', unseen: 'Ended, not seen', 'needs-you': 'Needs you', blocked: 'Blocked',
  filed: 'Report', 'report-unseen': 'Report, not seen', held: 'Held for approval', stopped: 'Not delivered',
}

/** A node's state in words. A task whose lane was closed before it finished says that, because
 *  nothing records that its turn ended. */
export function stateWord(node: Pick<WorkNode, 'state' | 'abandoned'>): string {
  if (node.abandoned) return node.state === 'unseen' ? 'Lane closed, not seen' : 'Lane closed'
  return STATE_WORD[node.state]
}

/** A node's accessible name: `Task to Code, running, 11:18: Build the …`. */
export function nodeName(node: WorkNode, laneName: string): string {
  const what = node.kind === 'report' ? `Report #${node.reportId} from ${laneName}` : node.kind === 'task' ? `Task to ${laneName}` : `Dispatch to ${laneName}`
  const state = node.kind === 'report' && node.state === 'filed' ? '' : `, ${stateWord(node).toLowerCase()}`
  return `${what}${state}, ${clock(node.ms)}: ${node.title}`
}
