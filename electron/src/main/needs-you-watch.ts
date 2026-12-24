// The pass that decides when a lane that needs the user is announced: the macOS notification and the
// Dock badge. The rules are renderer lib/needs-you (`notifyStep`), pure and shared; this holds their
// book and runs them once a second.
//
// IN MAIN, NOT IN THE RENDERER. The renderer ran this pass until 2026-12-24 and asked
// `document.hasFocus()` whether the user was looking. That answer can be true while the app is hidden,
// and a question judged seen is never announced later, so it was lost. Closing the window is not
// quitting on macOS, and it ends the renderer: nothing was announced from then on, and a reload emptied
// the book. Main has the real window, the lanes and their phases, and it outlives both.
//
// WHAT ONLY THE RENDERER KNOWS it sends when it changes (`NeedsYouContext`): the notifications
// setting, the lanes' custom names, and which lanes hold a message that was never sent. The last one
// received stands while there is no renderer. Until the first one arrives nothing is decided: the
// setting is not known, and a lane cannot be running before a renderer started it.

import {
  badgeOf, emptyNotifyBook, markShown, needsYouLanes, notifyStep, type NeedsYouLane, type NotifyBook,
} from '../../../src/renderer/lib/needs-you'
import { sessionLabel } from '../../../src/renderer/lib/session-label'
import type { AgentSession, NeedsYouContext, Project } from '../../../src/shared/types'
import type { NeedsYouNotifier } from './needs-you-notify'

export const PASS_MS = 1000

export interface WatchDeps {
  /** Every live lane as it stands now. `turnFloorOf` is the book's (lib/needs-you `turnEndQuestion`). */
  lanes: (context: NeedsYouContext, turnFloorOf: (terminalId: string) => number | undefined) => NeedsYouLane[]
  /** Is the user looking at the window (needs-you-notify `userIsLooking`)? */
  looking: () => boolean
  notifier: Pick<NeedsYouNotifier, 'notify' | 'badge'>
  now?: () => number
}

/** The renderer's message with anything malformed left out, or null. */
export function parseContext(raw: unknown): NeedsYouContext | null {
  const c = raw as Partial<NeedsYouContext> | null
  if (!c || typeof c !== 'object' || typeof c.enabled !== 'boolean') return null
  const names = c.names && typeof c.names === 'object' ? c.names : {}
  return {
    enabled: c.enabled,
    names: Object.fromEntries(Object.entries(names).filter(([, v]) => typeof v === 'string')),
    stranded: Array.isArray(c.stranded) ? c.stranded.filter((x) => typeof x === 'string') : [],
  }
}

/** The lanes from main's own tables: the ptys that are running (terminals `liveLanes`), the sessions
 *  the tailer has reported (transcript `reportedSessions`) and the saved projects, named as the
 *  renderer names them. A lane not reported yet is not in the list; the others are. */
export function needsYouLanesNow(
  from: {
    tabs: ReadonlyArray<{ terminalId: string; key: string; cwd: string; projectId?: string; roleId?: string }>
    sessions: readonly AgentSession[]
    projects: readonly Project[]
    /** Was the lane's question asked by its own process (transcript `askedHere`)? */
    askedHere?: (terminalId: string) => boolean | undefined
  },
  context: NeedsYouContext,
  turnFloorOf: (terminalId: string) => number | undefined,
): NeedsYouLane[] {
  const stranded = new Set(context.stranded)
  return needsYouLanes(from.tabs.map((t) => ({ ...t, id: t.terminalId })), from.sessions, from.projects,
    (session, role) => sessionLabel({ session, role, customName: context.names[session.id] }),
    (id) => stranded.has(id), turnFloorOf)
    .map((l) => ({ ...l, askedHere: from.askedHere?.(l.terminalId) }))
}

export function createNeedsYouWatch(d: WatchDeps) {
  const now = d.now ?? Date.now
  let book: NotifyBook = emptyNotifyBook()
  let context: NeedsYouContext | null = null
  let timer: ReturnType<typeof setInterval> | null = null

  const pass = (): void => {
    if (!context) return
    const looking = d.looking()
    const r = notifyStep(book, d.lanes(context, (id) => book.turnFloor?.[id]), now(), looking, context.enabled)
    book = r.book
    for (const n of r.notices) {
      let shown = false
      try { shown = d.notifier.notify(n) } catch (e) { console.error('[needs-you] notification failed:', e) }
      // The badge counts only what was shown.
      if (shown) book = markShown(book, n.terminalId, book.stalls[n.terminalId]?.since)
    }
    d.notifier.badge(badgeOf(book, looking, context.enabled))
  }
  /** One failed pass must not end the timer's work or reach the window event that asked for it. */
  const safePass = (): void => {
    try { pass() } catch (e) { console.error('[needs-you] pass failed:', e) }
  }

  return {
    /** Run now: the window got focus, so the badge clears at once instead of within a second. */
    pass: safePass,
    setContext(raw: unknown): void {
      const next = parseContext(raw)
      if (next) context = next
    },
    /** The book's turn floors, for the renderer's needs-you jump. */
    turnFloors: (): Record<string, number> => ({ ...book.turnFloor }),
    start(): void { timer ??= setInterval(safePass, PASS_MS) },
    stop(): void { if (timer) clearInterval(timer); timer = null },
  }
}

export type NeedsYouWatch = ReturnType<typeof createNeedsYouWatch>
