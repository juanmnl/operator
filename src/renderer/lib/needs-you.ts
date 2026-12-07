import type { AgentSession, Project, Role } from '../../shared/types'
import { COORDINATOR_ROLE_IDS } from './dispatch'

// WHICH LANES NEED THE USER, and when to say so outside the window. Pure: the macOS notification
// and the Dock badge read these functions, and DashboardView only applies them.
//
// Two kinds today:
//   asking       any lane with an open AskUserQuestion. Nothing moves until the user answers.
//   coordinator  a coordinator lane between turns. Workers finishing a turn are not here: their
//                result goes to the coordinator, so the user is not what they wait on.
//
// EXTENSION POINT: PERMISSION PROMPTS. A lane stopped at a permission prompt reads `running` today
// (the transcript writes nothing until the prompt is decided; transcript-asking.test.ts). When a
// phase for it exists, add `'approval'` to `NeedsYouKind` and return it from `needsYouKind`. It
// should notify at once, like `asking` (`dueAt`).

export type NeedsYouKind = 'asking' | 'coordinator'

/** How long a coordinator must stay between turns before it is announced. A turn that ends and
 *  starts again at once (a queued prompt, an announce line from Operator) is not a stall. */
export const COORDINATOR_SETTLE_MS = 4_000

/** What these functions need to know about one lane. */
export interface NeedsYouLane {
  terminalId: string
  projectId?: string
  projectName: string
  laneName: string
  roleId?: string
  status: AgentSession['status']
  phase: string
  question?: string
}

/** The tab fields `needsYouLanes` reads. */
export interface NeedsYouTab { id: string; projectId?: string; roleId?: string; ended?: boolean }

/** One `NeedsYouLane` per open tab that has a tracked session, in tab order. The role and project
 *  come from the TAB: the tailer's session carries neither. `nameOf` is the app's lane label. */
export function needsYouLanes(
  tabs: readonly NeedsYouTab[],
  sessions: readonly AgentSession[],
  projects: readonly Pick<Project, 'id' | 'name' | 'roster'>[],
  nameOf: (session: AgentSession, role: Role | undefined) => string,
): NeedsYouLane[] {
  const out: NeedsYouLane[] = []
  for (const tab of tabs) {
    const s = sessions.find((x) => x.terminalId === tab.id)
    if (!s) continue
    const project = projects.find((p) => p.id === tab.projectId)
    const role = (project?.roster ?? []).find((r) => r.id === tab.roleId)
    out.push({
      terminalId: tab.id,
      projectId: tab.projectId,
      projectName: project?.name ?? s.projectName,
      laneName: nameOf(s, role),
      roleId: tab.roleId,
      status: tab.ended ? 'ended' : s.status,
      phase: s.phase,
      question: s.question,
    })
  }
  return out
}

export const isCoordinatorRole = (roleId: string | undefined): boolean =>
  COORDINATOR_ROLE_IDS.includes((roleId ?? '').toLowerCase())

/** Why this lane needs the user right now, or null. An ended lane needs nobody. */
export function needsYouKind(lane: Pick<NeedsYouLane, 'status' | 'phase' | 'roleId'>): NeedsYouKind | null {
  if (lane.status === 'ended') return null
  if (lane.phase === 'asking') return 'asking'
  if (lane.phase === 'waiting' && isCoordinatorRole(lane.roleId)) return 'coordinator'
  return null
}

// --- the notification and the badge ----------------------------------------------------------

/** One stall: a lane entered a needs-you kind. It lasts until the lane leaves that kind. */
export interface Stall {
  kind: NeedsYouKind
  since: number
  /** Settled: notified, or judged seen (the window had focus, notifications were off, or the stall
   *  was already there when Operator first saw the lane). Never notified twice. */
  decided: boolean
  /** An OS notification went out for it. */
  notified: boolean
  /** The window had focus after the notification, so the badge no longer counts it. */
  acknowledged: boolean
}

export interface NotifyBook {
  /** Last phase seen per lane, to tell a fresh stall from one that was already there. */
  phase: Record<string, string>
  stalls: Record<string, Stall>
}

export const emptyNotifyBook = (): NotifyBook => ({ phase: {}, stalls: {} })

export interface Notice { terminalId: string; title: string; body: string }

const BUSY = new Set(['running', 'compacting'])

/** Is this a stall the user has not seen begin? Only a transition counts: a lane already asking or
 *  waiting the first time Operator sees it (a launch, a reload) is not news. A coordinator counts
 *  only when a turn ends; a question answered with Esc that drops it straight to waiting was the
 *  user's own doing. */
function fresh(kind: NeedsYouKind, prev: string | undefined): boolean {
  if (prev === undefined) return false
  return kind === 'asking' ? prev !== 'asking' : BUSY.has(prev)
}

/** When a stall is announced: a question at once, a coordinator after it has settled. */
export const dueAt = (s: Pick<Stall, 'kind' | 'since'>): number =>
  s.kind === 'coordinator' ? s.since + COORDINATOR_SETTLE_MS : s.since

/** What a notification says: project and lane in the title, and only the question's first line in
 *  the body. No file contents, no transcript text. */
export function noticeFor(lane: NeedsYouLane, kind: NeedsYouKind): Notice {
  const title = `${lane.projectName} · ${lane.laneName}`
  const q = (lane.question ?? '').split('\n')[0].trim()
  const body = kind === 'asking' ? (q ? clip(q, 160) : 'Has a question for you') : 'Finished its turn and is waiting on you'
  return { terminalId: lane.terminalId, title: clip(title, 120), body }
}

const clip = (s: string, max: number) => ([...s].length > max ? `${[...s].slice(0, max - 1).join('')}…` : s)

/** One step of the notifier. Returns the next book, the notifications to show now, and the Dock
 *  badge count.
 *
 *  THE BADGE RULE: it counts lanes that were notified while the window was unfocused and still need
 *  the user. It drops as each is answered (or its coordinator starts a turn, or the lane ends), and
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
    phase[id] = lane.status === 'ended' ? 'ended' : lane.phase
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
  const badge = !enabled || focused ? 0 : Object.values(stalls).filter((s) => s.notified && !s.acknowledged).length
  return { book: { phase, stalls }, notices, badge }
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
