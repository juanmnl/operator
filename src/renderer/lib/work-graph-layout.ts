// WHERE THE WORK TAB'S GRAPH DRAWS EACH THING. Pure: the shown nodes, the lanes and the width in;
// column x, row y, the titles and every line out. Spec: dev/results/process-graph-spec-2026-12-30.md.
//
// THE FORM: one column a lane, one node a row, time running down. Every line runs along a row or
// down a column, and a row holds one node, so two row lines never share a row.
//
// ROWS ARE LAID FROM THE TOP, so a node added later moves no row above it. A row is taller when
// its title is drawn under it; `tall` names the rows that have been that tall while the tab was
// open, so a task that ends keeps its row's height and no row below it moves either.

import { isLive, reportKey, clock, type WorkGraph, type WorkLink, type WorkNode } from './work-graph'

export const WORK_GUTTER = 44
export const WORK_ROW_H = 22
/** A row with its title under the node. */
export const WORK_ROW_TITLED_H = 40
export const WORK_SEP_H = 24
export const WORK_EARLIER_H = 30
export const WORK_HEAD_H = 26
const COL_BESIDE = 52
const COL_MIN = 32
const COL_MAX = 56
const PAD = 8
const BOTTOM = 12
/** Room beside the columns from which every row has its title there. */
export const WORK_BESIDE_MIN = 160
/** Room right of a node from which a title under it starts at the node. */
const UNDER_ROOM = 190
/** A time is shown when it is this long after the last one shown. */
const TIME_GAP_MS = 10 * 60_000
const CORNER = 6

/** THE TITLES RULE, part 1: is there room for a title beside every row? */
export function titlesBeside(width: number, lanes: number): boolean {
  return width - WORK_GUTTER - lanes * COL_BESIDE >= WORK_BESIDE_MIN
}
/** THE TITLES RULE, part 2: is this row's title drawn in the graph? Beside: every row. Otherwise
 *  only live rows (lib/work-graph `isLive`), under the node. */
export function rowTitled(node: Pick<WorkNode, 'open'>, beside: boolean): boolean {
  return beside || isLive(node)
}

export interface WorkRow {
  key: string
  node: WorkNode
  /** The node's centre. */
  x: number
  y: number
  top: number
  h: number
  /** `09:31`, or null when the gutter shows no time for this row. */
  time: string | null
  /** The title under the node: where it starts or ends. Null when it is beside, or not drawn. */
  under: { left: number; maxWidth: number } | { right: number; maxWidth: number } | null
}
/** A node's own line along its row. */
export interface WorkRowLine { key: string; y: number; x1: number; x2: number; dashed: boolean }
/** A task's run down its column to its own report. */
export interface WorkRun { key: string; points: Array<[number, number]> }

export interface WorkLayout {
  beside: boolean
  colW: number
  /** The left edge of the titles beside the columns. */
  titlesLeft: number
  /** The width of everything drawn: more than `width` when the columns do not fit. */
  contentW: number
  height: number
  colX: Record<string, number>
  rows: WorkRow[]
  byKey: Map<string, WorkRow>
  seps: Array<{ day: string; top: number }>
  /** Where the column guides start. */
  guidesTop: number
  lines: WorkRowLine[]
  runs: WorkRun[]
}

export interface WorkLayoutInput {
  /** The nodes shown, oldest first. */
  nodes: readonly WorkNode[]
  /** Role ids, the first column first. */
  lanes: readonly string[]
  width: number
  /** A `Show <day>` button is drawn above the first day. */
  earlier: boolean
  /** Rows that have had their title under them while the tab was open: they stay that tall. */
  tall?: ReadonlySet<string>
  /** Rows whose time is always shown. */
  selected?: string | null
}

export function layoutWork(i: WorkLayoutInput): WorkLayout {
  const n = Math.max(1, i.lanes.length)
  const beside = titlesBeside(i.width, n)
  const colW = beside ? COL_BESIDE : Math.max(COL_MIN, Math.min(COL_MAX, Math.floor((i.width - WORK_GUTTER - PAD) / n)))
  const colX: Record<string, number> = {}
  i.lanes.forEach((id, k) => { colX[id] = WORK_GUTTER + k * colW + colW / 2 })
  const right = WORK_GUTTER + n * colW
  const contentW = Math.max(i.width, right + PAD)
  const first = i.lanes[0]
  const xOf = (id: string | null | undefined) => colX[id ?? first] ?? colX[first] ?? WORK_GUTTER + colW / 2

  const rows: WorkRow[] = []
  const seps: WorkLayout['seps'] = []
  let y = i.earlier ? WORK_EARLIER_H : 0
  let guidesTop = y
  let day = ''
  let lastTime = -Infinity
  for (const node of i.nodes) {
    if (node.day !== day) {
      day = node.day
      seps.push({ day, top: y })
      y += WORK_SEP_H
      if (seps.length === 1) guidesTop = y
      lastTime = -Infinity
    }
    const live = isLive(node)
    const titledUnder = !beside && (rowTitled(node, beside) || !!i.tall?.has(node.key))
    const h = titledUnder ? WORK_ROW_TITLED_H : WORK_ROW_H
    const x = xOf(node.lane)
    const showTime = node.ms - lastTime >= TIME_GAP_MS || live || node.key === i.selected
    if (showTime) lastTime = node.ms
    const roomRight = contentW - x - PAD
    rows.push({
      key: node.key, node, x, y: y + WORK_ROW_H / 2, top: y, h, time: showTime ? clock(node.ms) : null,
      under: !titledUnder ? null : roomRight >= UNDER_ROOM ? { left: x - 6, maxWidth: roomRight } : { right: PAD, maxWidth: contentW - WORK_GUTTER - 12 },
    })
    y += h
  }
  const byKey = new Map(rows.map((r) => [r.key, r]))

  const lines: WorkRowLine[] = []
  const runs: WorkRun[] = []
  for (const r of rows) {
    const from = r.node.kind === 'report' ? xOf(first) : xOf(r.node.from)
    if (from !== r.x) lines.push({ key: r.key, y: r.y, x1: from, x2: r.x, dashed: r.node.kind === 'held' })
    if (r.node.kind === 'task' && r.node.reportId !== undefined) {
      const rep = byKey.get(reportKey(r.node.reportId))
      if (rep) runs.push({ key: r.key, points: ownPoints(r, rep) })
    }
  }
  return { beside, colW, titlesLeft: right + PAD, contentW, height: y + BOTTOM, colX, rows, byKey, seps, guidesTop, lines, runs }
}

/** A task to its own report: down the task's column, then along the report's row when the report
 *  is in another column. */
function ownPoints(task: WorkRow, report: WorkRow): Array<[number, number]> {
  return task.x === report.x ? [[task.x, task.y], [report.x, report.y]] : [[task.x, task.y], [task.x, report.y], [report.x, report.y]]
}

/** How far before a node a chain's line stops, so that its arrowhead clears the selection ring. */
const ARROW_GAP = 12

export interface WorkChainPath {
  /** Corner to corner; every step is along a row or down a column. */
  points: Array<[number, number]>
  /** The arrowhead at the end, or null. */
  arrow: Array<[number, number]> | null
}

/** THE LINES OF A CHAIN. A report to a task that cites it: along the report's row to the column
 *  of the lane that sent the task, down that column, along the task's row to the task. A report
 *  of a day that is not shown: from the top of the shown rows, down the sender's column. */
export function chainPaths(layout: WorkLayout, graph: WorkGraph, links: readonly WorkLink[], first: string): WorkChainPath[] {
  const out: WorkChainPath[] = []
  const xOf = (id: string | null) => layout.colX[id ?? first] ?? layout.colX[first]
  for (const l of links) {
    const task = layout.byKey.get(l.task)
    const report = layout.byKey.get(l.report)
    if (l.kind === 'own') {
      if (task && report) out.push({ points: ownPoints(task, report), arrow: null })
      continue
    }
    if (!task) continue
    const trunk = xOf(graph.byKey.get(l.task)?.from ?? null)
    const dir = Math.sign(task.x - trunk)
    const end: [number, number] = dir === 0 ? [task.x, task.y - ARROW_GAP] : [task.x - dir * ARROW_GAP, task.y]
    const start: Array<[number, number]> = report
      ? (report.x === trunk ? [[report.x, report.y]] : [[report.x, report.y], [trunk, report.y]])
      : [[trunk, layout.guidesTop - CORNER]]
    const points: Array<[number, number]> = dir === 0 ? [...start, end] : [...start, [trunk, task.y], end]
    const arrow: Array<[number, number]> = dir === 0
      ? [[end[0] - 3.5, end[1] - 4], [end[0], end[1] + 0.5], [end[0] + 3.5, end[1] - 4]]
      : [[end[0] - dir * 4, end[1] - 3.5], [end[0] + dir * 0.5, end[1]], [end[0] - dir * 4, end[1] + 3.5]]
    out.push({ points: dedupe(points), arrow })
  }
  return out
}

const dedupe = (pts: Array<[number, number]>) => pts.filter((p, k) => k === 0 || p[0] !== pts[k - 1][0] || p[1] !== pts[k - 1][1])

/** An SVG path through `points` with rounded corners. Each step must be along a row or a column. */
export function roundedPath(points: ReadonlyArray<readonly [number, number]>, r = CORNER): string {
  if (!points.length) return ''
  let d = `M${points[0][0]} ${points[0][1]}`
  for (let k = 1; k < points.length; k++) {
    const [x, y] = points[k]
    const next = points[k + 1]
    if (!next) { d += `L${x} ${y}`; break }
    const [px, py] = points[k - 1]
    const inLen = Math.abs(x - px) + Math.abs(y - py)
    const outLen = Math.abs(next[0] - x) + Math.abs(next[1] - y)
    const c = Math.min(r, inLen / 2, outLen / 2)
    const ax = x - Math.sign(x - px) * c, ay = y - Math.sign(y - py) * c
    const bx = x + Math.sign(next[0] - x) * c, by = y + Math.sign(next[1] - y) * c
    d += `L${ax} ${ay}Q${x} ${y} ${bx} ${by}`
  }
  return d
}

/** The node above or below in the same column, or null. */
export function alongColumn(layout: WorkLayout, key: string, dir: -1 | 1): string | null {
  const at = layout.rows.findIndex((r) => r.key === key)
  if (at < 0) return null
  for (let k = at + dir; k >= 0 && k < layout.rows.length; k += dir) if (layout.rows[k].node.lane === layout.rows[at].node.lane) return layout.rows[k].key
  return null
}
