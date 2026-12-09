import type { AgentSession, Project, Role } from '../../shared/types'
import { COORDINATOR_ROLE_IDS } from './dispatch'

// WHICH LANES NEED THE USER, and when to say so outside the window. Pure: the macOS notification,
// the Dock badge and the ⌘J jump read these functions, and DashboardView only applies them.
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
//   coordinator  a coordinator lane between turns. Workers finishing a turn are not here: their
//                result goes to the coordinator, so the user is not what they wait on.

export type NeedsYouKind = 'asking' | 'approval' | 'startup' | 'stranded' | 'coordinator'

/** The jump's order. */
export const NEEDS_YOU_ORDER: readonly NeedsYouKind[] = ['asking', 'approval', 'startup', 'stranded', 'coordinator']

/** How long a coordinator must stay between turns before it is announced. A turn that ends and
 *  starts again at once (a queued prompt, an announce line from Operator) is not a stall. */
export const COORDINATOR_SETTLE_MS = 4_000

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
}

/** The tab fields `needsYouLanes` reads. */
export interface NeedsYouTab { id: string; key: string; projectId?: string; roleId?: string; ended?: boolean }

/** One `NeedsYouLane` per open tab that has a tracked session, in tab order. The role and project
 *  come from the TAB: the tailer's session carries neither. `nameOf` is the app's lane label. */
export function needsYouLanes(
  tabs: readonly NeedsYouTab[],
  sessions: readonly AgentSession[],
  projects: readonly Pick<Project, 'id' | 'name' | 'roster'>[],
  nameOf: (session: AgentSession, role: Role | undefined) => string,
  strandedOf: (terminalId: string) => boolean = () => false,
): NeedsYouLane[] {
  const out: NeedsYouLane[] = []
  for (const tab of tabs) {
    const s = sessions.find((x) => x.terminalId === tab.id)
    if (!s) continue
    const project = projects.find((p) => p.id === tab.projectId)
    const role = (project?.roster ?? []).find((r) => r.id === tab.roleId)
    out.push({
      terminalId: tab.id,
      laneKey: tab.key,
      projectId: tab.projectId,
      projectName: project?.name ?? s.projectName,
      laneName: nameOf(s, role),
      roleId: tab.roleId,
      status: tab.ended ? 'ended' : s.status,
      phase: s.phase,
      question: s.question,
      approvalTool: s.approvalTool,
      startupScreen: s.startupScreen || undefined,
      stranded: strandedOf(tab.id) || undefined,
    })
  }
  return out
}

export const isCoordinatorRole = (roleId: string | undefined): boolean =>
  COORDINATOR_ROLE_IDS.includes((roleId ?? '').toLowerCase())

/** Why this lane needs the user right now, or null. An ended lane needs nobody. */
export function needsYouKind(lane: Pick<NeedsYouLane, 'status' | 'phase' | 'roleId' | 'startupScreen' | 'stranded'>): NeedsYouKind | null {
  if (lane.status === 'ended') return null
  if (lane.phase === 'asking') return 'asking'
  if (lane.phase === 'approval') return 'approval'
  if (lane.startupScreen) return 'startup'
  if (lane.stranded) return 'stranded'
  if (lane.phase === 'waiting' && isCoordinatorRole(lane.roleId)) return 'coordinator'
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
  /** Settled: notified, or judged seen (the window had focus, notifications were off, or the stall
   *  was already there when Operator first saw the lane). Never notified twice. */
  decided: boolean
  /** A notification was sent to main for it. */
  notified: boolean
  /** Main says it showed that notification (`markShown`). Main can refuse one the renderer sent:
   *  the window is focused while focus is in a native view, or notifications are unsupported. */
  shown?: boolean
  /** The window had focus after the notification, so the badge no longer counts it. */
  acknowledged: boolean
}

export interface NotifyBook {
  /** Last phase seen per lane, to tell a fresh stall from one that was already there. */
  phase: Record<string, string>
  stalls: Record<string, Stall>
}

export const emptyNotifyBook = (): NotifyBook => ({ phase: {}, stalls: {} })

/** `laneKey` is what main keys the notification and the click's open request by; `terminalId` is
 *  the stall's key in the book. */
export interface Notice { terminalId: string; laneKey: string; title: string; body: string }

const BUSY = new Set(['running', 'compacting'])

/** Is this a stall the user has not seen begin? Only a transition counts: a lane already asking or
 *  waiting the first time Operator sees it (a launch, a reload) is not news. A coordinator counts
 *  only when a turn ends; a question answered with Esc, or a prompt denied, that drops it straight
 *  to waiting was the user's own doing. */
function fresh(kind: NeedsYouKind, prev: string | undefined): boolean {
  if (prev === undefined) return false
  return kind === 'coordinator' ? BUSY.has(prev) : prev !== kind
}

/** When a stall is announced: a question or a prompt at once, a coordinator after it has settled. */
export const dueAt = (s: Pick<Stall, 'kind' | 'since'>): number =>
  s.kind === 'coordinator' ? s.since + COORDINATOR_SETTLE_MS : s.since

/** What a permission prompt asks the person to approve, as the coordinator line and the
 *  notification name it. ExitPlanMode's prompt is the lane's plan, and "approve ExitPlanMode" says
 *  nothing to a person (dev/results/typing-hold-probes-2026-12-07.md, section 4). Undefined when the
 *  tool is not known. */
export function approvalObject(tool: string | undefined): string | undefined {
  if (!tool) return undefined
  return tool === 'ExitPlanMode' ? 'its plan' : tool
}

/** What a notification says: project and lane in the title, and only the question's first line in
 *  the body. No file contents, no transcript text. */
export function noticeFor(lane: NeedsYouLane, kind: NeedsYouKind): Notice {
  const title = `${lane.projectName} · ${lane.laneName}`
  const q = (lane.question ?? '').split('\n')[0].trim()
  const body = kind === 'asking' ? (q ? clip(q, 160) : 'Has a question for you')
    : kind === 'approval' ? (lane.approvalTool ? clip(`Waiting for you to approve ${approvalObject(lane.approvalTool)}`, 160) : 'Waiting for your approval')
    : kind === 'startup' ? 'Waiting at a startup screen'
    : kind === 'stranded' ? 'A message from Operator may be stuck in its composer'
    : 'Finished its turn and is waiting on you'
  return { terminalId: lane.terminalId, laneKey: lane.laneKey, title: clip(title, 120), body }
}

const clip = (s: string, max: number) => ([...s].length > max ? `${[...s].slice(0, max - 1).join('')}…` : s)

/** Main showed the notification for this lane's stall: the badge may count it. Only the stall it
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
 *  THE BADGE RULE: it counts lanes whose notification main showed while the window was unfocused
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
  const notices: Notice[] = []
  for (const lane of lanes) {
    const id = lane.terminalId
    const prev = book.phase[id]
    // A startup screen and a stranded paste are recorded as their own phases, so the move into
    // either reads as a transition.
    phase[id] = lane.status === 'ended' ? 'ended' : lane.startupScreen ? 'startup' : lane.stranded ? 'stranded' : lane.phase
    const kind = needsYouKind(lane)
    if (!kind) continue
    const old = book.stalls[id]
    let s: Stall = old && old.kind === kind
      ? { ...old }
      : { kind, since: now, decided: !fresh(kind, prev), notified: false, acknowledged: false }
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
  const next = { phase, stalls }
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
}
