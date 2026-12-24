import type { AgentSession, NarrationEntry, Project, Role } from '../../shared/types'
import { COORDINATOR_ROLE_IDS } from './dispatch'
import { projectLabels, worktreeProjectName } from '../../shared/lane-names'

// WHICH LANES NEED THE USER, and when to say so outside the window. Pure: main's needs-you-watch.ts
// applies them for the macOS notification and the Dock badge, DashboardView for the ⌘J jump.
//
// Three kinds, in the order the jump visits them:
//   asking       any lane with an open AskUserQuestion. Nothing moves until the user answers.
//   approval     any lane with a permission prompt open (Claude Code's descriptor says so; see
//                electron/src/main/session-bus `waitingState`). Nothing moves until it is decided.
//   startup      any lane waiting at a startup screen (workspace trust, a `.mcp.json` server, a
//                settings error): no descriptor 10 s after its spawn (review 2 N1). Its first prompt
//                waits behind the dialog, and nothing else would say so.
//   stranded     any lane whose composer may hold a message of Operator's that never became a turn
//                (lib/lane-keystrokes `markStranded`). Everything else Operator sends it waits until
//                the person sends or clears that text, and on a coordinator that includes every
//                report announcement (review F4).
//   decision     a coordinator lane between turns whose turn ended on a question to the person: the
//                last paragraph of its answer asks something (`endsWithQuestion`).
//   coordinator  any other coordinator lane between turns: it dispatched and waits for a report, or
//                it is done. In the jump and the rail as before, but it raises no notification and
//                no badge (user report 2026-12-11: a notification for every finished turn).
//                Workers finishing a turn are in neither: their result goes to the coordinator, so
//                the user is not what they wait on.

export type NeedsYouKind = 'asking' | 'approval' | 'startup' | 'stranded' | 'decision' | 'coordinator'

/** The jump's order. */
export const NEEDS_YOU_ORDER: readonly NeedsYouKind[] = ['asking', 'approval', 'startup', 'stranded', 'decision', 'coordinator']

/** The kinds that announce themselves: a notification, and a place in the Dock badge. A plain
 *  coordinator turn end is only in the jump and the rail. */
export const NOTIFYING_KINDS: ReadonlySet<NeedsYouKind> = new Set(['asking', 'approval', 'startup', 'stranded', 'decision'])

/** How long a coordinator must stay between turns before its question is announced. A turn that
 *  ends and starts again at once (a queued prompt, an announce line from Operator) is not a stall. */
export const COORDINATOR_SETTLE_MS = 4_000

// --- did the turn end on a question? -------------------------------------------------------------

/** Characters that may follow a question mark at the end of a paragraph: closing brackets and
 *  markdown emphasis. Not a closing quote or backtick: a "?" inside a quote or a code span (`the old
 *  wording was "Ready?"`, `` the flag `--force?` ``) is quoted, not asked (review #3718 L3). */
const TRAILING = /[\s)\]}*_~]+$/u

/** How far back the question may sit: the last three paragraphs. */
export const QUESTION_WINDOW = 3

/** The longest paragraph, in characters, that may follow the question and still leave it the one
 *  the turn ends on. Measured over 7 days of this Mac's transcripts (2,785 turn endings with prose,
 *  dev/results/notify-on-decision-fixes-2026-12-11.md): 56 turns asked in one of the two paragraphs
 *  before a last one that asked nothing, and the longest paragraph after the question was at most
 *  160 characters in 33 of them, 200 in 45, 240 in 48, 300 in 51 and 400 in 54. Every one read up to
 *  312 was a real request followed by a status line, a file list or "say merge"; past 300 they are
 *  report sections ("Not verified", a test procedure). */
export const CLOSING_PARAGRAPH_MAX = 300

/** The paragraphs of a message. A fenced code block is one paragraph of its own, and a paragraph
 *  holding a table row is one too; both are marked `block`, so a question mark inside code never
 *  reads as the message asking something, and a block after a question means the turn went on. */
function paragraphs(text: string): Array<{ text: string; block: boolean }> {
  const out: Array<{ text: string; block: boolean }> = []
  let cur: string[] = []
  let fence: string[] | null = null
  const flush = () => {
    if (cur.join('').trim()) out.push({ text: cur.join('\n'), block: cur.some((l) => /^\s*\|/.test(l)) })
    cur = []
  }
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      if (fence) { fence.push(line); out.push({ text: fence.join('\n'), block: true }); fence = null }
      else { flush(); fence = [line] }
      continue
    }
    if (fence) { fence.push(line); continue }
    if (!line.trim()) flush()
    else cur.push(line)
  }
  // An unclosed fence still ends the message in code.
  if (fence) out.push({ text: fence.join('\n'), block: true })
  else flush()
  return out
}

// A Spanish question ends with "?" like any other. A "¿…?" in the middle of a paragraph was, in 7 days
// of transcripts, a quoted label or a draft line, not a question to the person (review #3718 L1).
const asks = (p: string) => p.replace(TRAILING, '').endsWith('?')

/** The question a message ends on, or undefined: the paragraph that asks, among the last
 *  `QUESTION_WINDOW`, when every paragraph after it is short (`CLOSING_PARAGRAPH_MAX`) and asks
 *  nothing, as in "Decisions for you: …?" then "Answer those and I'll start" (review #3718 M2). A
 *  paragraph asks when it ends with "?" once closing brackets and emphasis are trimmed. A code block or a table is never the question, and one
 *  after the question means the turn went on. */
export function endingQuestion(text: string): string | undefined {
  const all = paragraphs(text)
  for (let k = 1; k <= QUESTION_WINDOW && k <= all.length; k++) {
    const para = all[all.length - k]
    if (para.block) return undefined
    const p = para.text.trim()
    if (asks(p)) return p
    if ([...p].length > CLOSING_PARAGRAPH_MAX) return undefined
  }
  return undefined
}

/** The line of a question paragraph a notification shows: the last one that asks, since the first
 *  is often a lead-in ("Still waiting on you:", "**Two calls for you:**"; review #3718 L2). Plain
 *  text: no heading, quote or list marker, no bold. */
export function questionLine(paragraph: string): string {
  const lines = paragraph.split('\n').map((l) => l.trim()).filter(Boolean)
  const line = [...lines].reverse().find(asks) ?? lines[0] ?? ''
  return line.replace(/^(#+|>|[-*+]|\d+[.)])\s+/, '').replace(/\*\*|__/g, '').trim()
}

/** Does this message end by asking the person something? See `endingQuestion`. */
export const endsWithQuestion = (text: string): boolean => endingQuestion(text) !== undefined

/** The question the lane's latest turn ended on, from its narration tail (`AgentSession.messages`,
 *  oldest first). Only the newest assistant prose counts, and only if nothing came after it but
 *  thinking: a tool call after it means the turn went on past the question, and a prompt after it
 *  means a new turn began. `turnFloor` (ms) is the latest time the lane was seen between turns before
 *  its last turn began (`NotifyBook.turnFloor`). Prose older than that is an earlier turn's, still the
 *  newest entry because the last turn wrote none (one started by a `<task-notification>`, which the
 *  narration leaves out). The question's line (`questionLine`), or undefined. */
export function turnEndQuestion(messages: readonly NarrationEntry[] | undefined, turnFloor?: number): string | undefined {
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) {
    const m = messages![i]
    // Thinking is not asked; a compaction summary or a local command's echo starts no turn, so a
    // question before it is still the one the person has not answered (review #3718 M1).
    if (m.kind === 'thinking' || m.aside) continue
    if (m.kind !== 'text') return undefined
    if (turnFloor !== undefined) {
      const at = Date.parse(m.timestamp)
      if (!Number.isFinite(at) || at <= turnFloor) return undefined
    }
    const q = endingQuestion(m.text)
    return q === undefined ? undefined : questionLine(q)
  }
  return undefined
}

/** What these functions need to know about one lane. */
export interface NeedsYouLane {
  terminalId: string
  /** The tab's key. A resume in place changes `terminalId` and keeps this, so a notification clicked
   *  after one still finds the lane. */
  laneKey: string
  projectId?: string
  projectName: string
  laneName: string
  roleId?: string
  status: AgentSession['status']
  phase: string
  question?: string
  /** While `phase` is `approval`: the tool waiting, when known. */
  approvalTool?: string
  /** Waiting at a startup screen (`AgentSession.startupScreen`). */
  startupScreen?: boolean
  /** Its composer may hold a message of Operator's that was never sent (lib/lane-keystrokes
   *  `strandedSubmission`). */
  stranded?: boolean
  /** A coordinator's turn ended on this question to the person (`turnEndQuestion`): the line that asks. */
  decision?: string
  /** Was the open question asked by the lane's own process, rather than left in the transcript by an
   *  earlier one? Known to main only (transcript `askedHere`); absent when it cannot be told. */
  askedHere?: boolean
}

/** The tab fields `needsYouLanes` reads. */
export interface NeedsYouTab { id: string; key: string; cwd?: string; projectId?: string; roleId?: string; ended?: boolean }

/** One `NeedsYouLane` per open tab that has a tracked session, in tab order. The role and project
 *  come from the TAB: the tailer's session carries neither. `nameOf` is the app's lane label. */
export function needsYouLanes(
  tabs: readonly NeedsYouTab[],
  sessions: readonly AgentSession[],
  projects: readonly (Pick<Project, 'id' | 'name' | 'roster'> & { path?: string })[],
  nameOf: (session: AgentSession, role: Role | undefined) => string,
  strandedOf: (terminalId: string) => boolean = () => false,
  turnFloorOf: (terminalId: string) => number | undefined = () => undefined,
): NeedsYouLane[] {
  const out: NeedsYouLane[] = []
  // The project's display name, told apart from another project of the same name. A worktree lane
  // whose tab names no known project is called by its folder's project part, never by the folder
  // itself (`mantel-7f5340`), which is what the tailer's `projectName` holds for it.
  const labels = projectLabels(projects)
  for (const tab of tabs) {
    const s = sessions.find((x) => x.terminalId === tab.id)
    if (!s) continue
    const project = projects.find((p) => p.id === tab.projectId)
    const role = (project?.roster ?? []).find((r) => r.id === tab.roleId)
    out.push({
      terminalId: tab.id,
      laneKey: tab.key,
      projectId: tab.projectId,
      projectName: (project && labels.get(project.id)) ?? worktreeProjectName(tab.cwd) ?? s.projectName,
      laneName: nameOf(s, role),
      roleId: tab.roleId,
      status: tab.ended ? 'ended' : s.status,
      phase: s.phase,
      question: s.question,
      approvalTool: s.approvalTool,
      startupScreen: s.startupScreen || undefined,
      stranded: strandedOf(tab.id) || undefined,
      // Read for coordinators only: a worker's question goes to its coordinator, not the person.
      decision: isCoordinatorRole(tab.roleId) && s.phase === 'waiting' ? turnEndQuestion(s.messages, turnFloorOf(tab.id)) : undefined,
    })
  }
  return out
}

export const isCoordinatorRole = (roleId: string | undefined): boolean =>
  COORDINATOR_ROLE_IDS.includes((roleId ?? '').toLowerCase())

/** Why this lane needs the user right now, or null. An ended lane needs nobody. */
export function needsYouKind(lane: Pick<NeedsYouLane, 'status' | 'phase' | 'roleId' | 'startupScreen' | 'stranded' | 'decision'>): NeedsYouKind | null {
  if (lane.status === 'ended') return null
  if (lane.phase === 'asking') return 'asking'
  if (lane.phase === 'approval') return 'approval'
  if (lane.startupScreen) return 'startup'
  if (lane.stranded) return 'stranded'
  if (lane.phase === 'waiting' && isCoordinatorRole(lane.roleId)) return lane.decision ? 'decision' : 'coordinator'
  return null
}

/** Every lane that needs the user, across all projects: by kind in `NEEDS_YOU_ORDER`, then by the
 *  project's place in `projectOrder` (unknown projects last), then in the given lane order. */
export function needsYouQueue<T extends NeedsYouLane>(lanes: readonly T[], projectOrder: readonly string[] = []): T[] {
  const kindRank = (l: T) => NEEDS_YOU_ORDER.indexOf(needsYouKind(l) as NeedsYouKind)
  const projectRank = (l: T) => { const i = projectOrder.indexOf(l.projectId ?? ''); return i < 0 ? projectOrder.length : i }
  return lanes
    .map((l, i) => ({ l, i, k: kindRank(l), p: projectRank(l) }))
    .filter((x) => x.k >= 0)
    .sort((a, b) => a.k - b.k || a.p - b.p || a.i - b.i)
    .map((x) => x.l)
}

/** The lane ⌘J goes to: the one after `current` in the queue, wrapping to the first. The first one
 *  when `current` is not in the queue. Null when nothing needs the user. */
export function nextNeedsYou<T extends NeedsYouLane>(queue: readonly T[], current: string | null | undefined): T | null {
  if (!queue.length) return null
  const at = queue.findIndex((l) => l.terminalId === current)
  return queue[(at + 1) % queue.length]
}

// --- the notification and the badge ----------------------------------------------------------

/** One stall: a lane entered a needs-you kind. It lasts until the lane leaves that kind. */
export interface Stall {
  kind: NeedsYouKind
  since: number
  /** Settled: notified, or judged seen (the user was looking, notifications were off, or the stall
   *  was already there when Operator first saw the lane). Never notified twice. */
  decided: boolean
  /** A notification was sent for it. */
  notified: boolean
  /** That notification was shown (`markShown`). It can be refused: notifications are unsupported. */
  shown?: boolean
  /** The window had focus after the notification, so the badge no longer counts it. */
  acknowledged: boolean
  /** A coordinator stall (`decision` or `coordinator`) that began when a turn ended, rather than
   *  one Operator found already there. Carried when the stall moves between those two kinds, which
   *  it does when the turn's last message is read after its phase. */
  turnEnd?: boolean
}

export interface NotifyBook {
  /** Last phase seen per lane, to tell a fresh stall from one that was already there. */
  phase: Record<string, string>
  stalls: Record<string, Stall>
  /** When each lane was last seen not busy. */
  idleAt?: Record<string, number>
  /** Per lane, `idleAt` as it stood when its current or latest turn was first seen busy: prose
   *  stamped at or before it belongs to an earlier turn (`turnEndQuestion`). */
  turnFloor?: Record<string, number>
}

export const emptyNotifyBook = (): NotifyBook => ({ phase: {}, stalls: {}, idleAt: {}, turnFloor: {} })

/** `laneKey` is what main keys the notification and the click's open request by; `terminalId` is
 *  the stall's key in the book. */
export interface Notice { terminalId: string; laneKey: string; title: string; body: string }

const BUSY = new Set(['running', 'compacting'])

const turnEndKind = (kind: NeedsYouKind) => kind === 'decision' || kind === 'coordinator'

/** Is this a stall the user has not seen begin? Only a transition counts: a lane already asking or
 *  waiting the first time Operator sees it (a launch, a reload) is not news. A coordinator counts
 *  only when a turn ends; a question answered with Esc, or a prompt denied, that drops it straight
 *  to waiting was the user's own doing.
 *  A QUESTION'S OWN TIME DECIDES FIRST, when main knows it (`askedHere`): one the lane's process asked
 *  is news even in the lane's first report, and one from before that process never is
 *  (review #5182 H1). */
function fresh(kind: NeedsYouKind, prev: string | undefined, askedHere: boolean | undefined): boolean {
  if (kind === 'asking' && askedHere === false) return false
  if (kind === 'asking' && askedHere && prev === undefined) return true
  if (prev === undefined) return false
  return turnEndKind(kind) ? BUSY.has(prev) : prev !== kind
}

/** When a stall is announced: a question or a prompt at once, a coordinator's question after it has
 *  settled. A plain coordinator turn end is never announced. */
export const dueAt = (s: Pick<Stall, 'kind' | 'since'>): number =>
  turnEndKind(s.kind) ? s.since + COORDINATOR_SETTLE_MS : s.since

/** What a permission prompt asks the person to approve, as the coordinator line and the
 *  notification name it. ExitPlanMode's prompt is the lane's plan, and "approve ExitPlanMode" says
 *  nothing to a person (dev/results/typing-hold-probes-2026-12-07.md, section 4). Undefined when the
 *  tool is not known. */
export function approvalObject(tool: string | undefined): string | undefined {
  if (!tool) return undefined
  return tool === 'ExitPlanMode' ? 'its plan' : tool
}

/** What a notification says: project and lane in the title, and only the question's first line in
 *  the body: the open AskUserQuestion's, or the line a coordinator's turn ended on. No file contents,
 *  and no other transcript text. */
export function noticeFor(lane: NeedsYouLane, kind: NeedsYouKind): Notice {
  const title = `${lane.projectName} · ${lane.laneName}`
  const q = (lane.question ?? '').split('\n')[0].trim()
  const body = kind === 'asking' ? (q ? clip(q, 160) : 'Has a question for you')
    : kind === 'approval' ? (lane.approvalTool ? clip(`Waiting for you to approve ${approvalObject(lane.approvalTool)}`, 160) : 'Waiting for your approval')
    : kind === 'startup' ? 'Waiting at a startup screen'
    : kind === 'stranded' ? 'A message from Operator may be stuck in its composer'
    : kind === 'decision' ? (lane.decision ? clip(lane.decision, 160) : 'Is waiting on your decision')
    // Never sent (`NOTIFYING_KINDS`); worded in case a caller shows it anyway.
    : 'Finished its turn'
  return { terminalId: lane.terminalId, laneKey: lane.laneKey, title: clip(title, 120), body }
}

const clip = (s: string, max: number) => ([...s].length > max ? `${[...s].slice(0, max - 1).join('')}…` : s)

/** The notification for this lane's stall was shown: the badge may count it. Only the stall it
 *  was sent for (`since`); a newer stall on the same lane waits for its own answer. */
export function markShown(book: NotifyBook, terminalId: string, since: number | undefined): NotifyBook {
  const s = book.stalls[terminalId]
  if (!s || s.since !== since || s.shown) return book
  return { ...book, stalls: { ...book.stalls, [terminalId]: { ...s, shown: true } } }
}

/** The Dock badge for a book: see `notifyStep`. */
export function badgeOf(book: NotifyBook, focused: boolean, enabled: boolean): number {
  return !enabled || focused ? 0 : Object.values(book.stalls).filter((s) => s.shown && !s.acknowledged).length
}

/** One step of the notifier. Returns the next book, the notifications to show now, and the Dock
 *  badge count.
 *
 *  THE BADGE RULE: it counts lanes whose notification was shown while the user was not looking
 *  (`markShown`) and that still need the user. It drops as each is answered (or its coordinator starts a turn, or the lane ends), and
 *  goes to zero when the window gets focus, since the user is then looking at the app. A stall seen
 *  that way is not counted again on the next blur. With notifications off it is always zero. */
export function notifyStep(
  book: NotifyBook,
  lanes: readonly NeedsYouLane[],
  now: number,
  focused: boolean,
  enabled: boolean,
): { book: NotifyBook; notices: Notice[]; badge: number } {
  const phase: Record<string, string> = {}
  const stalls: Record<string, Stall> = {}
  const idleAt: Record<string, number> = {}
  const turnFloor: Record<string, number> = {}
  const notices: Notice[] = []
  for (const lane of lanes) {
    const id = lane.terminalId
    const prev = book.phase[id]
    // The turn floor: set when a turn is first seen busy, to the last time the lane was seen idle
    // (or now, the first time Operator sees it, already busy). Kept until the next turn.
    const busy = lane.status !== 'ended' && BUSY.has(lane.phase)
    if (!busy) idleAt[id] = now
    else if (book.idleAt?.[id] !== undefined) idleAt[id] = book.idleAt[id]
    const floor = busy && (prev === undefined || !BUSY.has(prev)) ? (book.idleAt?.[id] ?? now) : book.turnFloor?.[id]
    if (floor !== undefined) turnFloor[id] = floor
    // A startup screen and a stranded paste are recorded as their own phases, so the move into
    // either reads as a transition.
    phase[id] = lane.status === 'ended' ? 'ended' : lane.startupScreen ? 'startup' : lane.stranded ? 'stranded' : lane.phase
    const kind = needsYouKind(lane)
    if (!kind) continue
    const old = book.stalls[id]
    let s: Stall
    if (old && old.kind === kind) s = { ...old }
    else if (old && turnEndKind(old.kind) && turnEndKind(kind)) {
      // The same turn end, read again: the question was read after the phase was (or
      // went). Keeps its start, so the settle time still runs from the turn end.
      // A question already announced (or judged seen) is not announced again if it comes back.
      const turnEnd = !!old.turnEnd && !(old.kind === 'decision' && old.decided)
      s = { kind, since: old.since, decided: !turnEnd, notified: false, acknowledged: false, turnEnd }
    } else {
      const isNew = fresh(kind, prev, lane.askedHere)
      s = { kind, since: now, decided: !isNew, notified: false, acknowledged: false, ...(turnEndKind(kind) ? { turnEnd: isNew } : {}) }
    }
    // A plain turn end never notifies, so it never reaches the badge either.
    if (!NOTIFYING_KINDS.has(kind)) s.decided = true
    if (!s.decided && now >= dueAt(s)) {
      s = { ...s, decided: true }
      if (enabled && !focused) {
        s.notified = true
        notices.push(noticeFor(lane, kind))
      }
    }
    if (focused && s.notified) s.acknowledged = true
    stalls[id] = s
  }
  const next = { phase, stalls, idleAt, turnFloor }
  return { book: next, notices, badge: badgeOf(next, focused, enabled) }
}

/** The notifications setting. On unless turned off: the key holds '0' only after the switch. */
export const NOTIFICATIONS_KEY = 'operator.notificationsEnabled'
export const notificationsEnabledFrom = (stored: string | null | undefined): boolean => stored !== '0'
export function notificationsEnabled(): boolean {
  try { return notificationsEnabledFrom(localStorage.getItem(NOTIFICATIONS_KEY)) } catch { return true }
}
export function setNotificationsEnabled(on: boolean): void {
  try { localStorage.setItem(NOTIFICATIONS_KEY, on ? '1' : '0') } catch { /* quota */ }
  for (const fn of settingListeners) { try { fn() } catch { /* a listener must never break the switch */ } }
}
const settingListeners = new Set<() => void>()
/** Called after the setting is switched. Returns the unsubscribe. */
export function onNotificationsChange(fn: () => void): () => void {
  settingListeners.add(fn)
  return () => { settingListeners.delete(fn) }
}
