// ONE LANE'S ACTIONS MENU, as data (lifecycle UX audit B1 and task 9, approved 2026-10-24).
//
// Close at the collapsed rail width needed the expanded panel, so a lane's verbs now live in one
// menu with three ways in: the toolbar's ⋯, and a right-click on the lane's orb or row at either
// width. Colour moved into it, since the right-click used to open the colour picker directly.
// DashboardView builds the input and maps each `action` to its handler.

import { restartConfirmLabel } from './cli-update'

export type LaneAction = 'close' | 'restart' | 'restartHeld' | 'suspend' | 'colour' | 'instructions'

export interface LaneActionItem {
  id: string
  action: LaneAction
  label: string
  hint?: string
  confirm?: boolean
  /** What the item reads once armed, when `label — click again` would not say what the click does. */
  confirmLabel?: string
  disabled?: boolean
  separator?: boolean
}

export interface LaneActionsInput {
  /** It is the lane on screen, the one ⌘W closes. */
  active: boolean
  /** Running or suspended: closing it loses something (a turn, or the conversation to resume). */
  live: boolean
  /** It has a terminal id; without one there is nothing to close. */
  closable: boolean
  /** Present when the lane runs an older Claude Code than the installed one, or its MCP servers
   *  changed since it started (lib/mcp-update). `label` wins over the version wording. */
  restart?: { version?: string | null; label?: string; canRestart: boolean; stops?: string | null }
  /** The suspend rules allow it now (DashboardView `canSuspendByHand`). */
  canSuspend: boolean
  /** Its session shows a prompt, question or dialog that holds Operator's messages (review M3). Restart
   *  is then offered whatever the version, for a prompt that never closes; it arms first. Not for a
   *  hold only the queue or main has (the settle after a prompt, an unreadable descriptor): the lane
   *  is working then, and a restart would end its turn for nothing (review 2 N2). */
  restartHeld?: boolean
  /** The lane is not between turns (a permission prompt, a question, or a dialog over a running
   *  turn): the restart ends that turn, and the armed item says so. */
  restartEndsTurn?: boolean
}

/** The items, in the audit's order: Close, Restart, Suspend, then Colour and Instructions under a
 *  hairline.
 *
 *  Close arms when the lane is live (CardMenu `confirm`). ⌘W is shown only on the lane it closes.
 *  Restart and Suspend appear only when they apply: an item that is never usable for most lanes
 *  would be noise in every menu. Restart is listed while busy, disabled, so the menu says why the
 *  toolbar's Restart is not live yet. */
export function laneActionItems(l: LaneActionsInput): LaneActionItem[] {
  const items: LaneActionItem[] = [{
    id: 'lane-close',
    action: 'close',
    label: 'Close session',
    hint: l.active ? '⌘W' : undefined,
    confirm: l.live,
    disabled: !l.closable,
  }]
  if (l.restart) {
    items.push({ id: 'lane-restart', action: 'restart', label: l.restart.label ?? `Restart on Claude Code ${l.restart.version}`, disabled: !l.restart.canRestart,
      // Arms first when it would end background commands or a dev server, and the armed text says so.
      ...(l.restart.stops ? { confirm: true, confirmLabel: restartConfirmLabel(l.restart.stops) } : {}) })
  }
  if (l.restartHeld && !l.restart?.canRestart) {
    items.push({
      id: 'lane-restart-held', action: 'restartHeld', label: 'Restart — resume this conversation', confirm: true,
      confirmLabel: l.restartEndsTurn ? 'Restart ends the turn in progress — click again' : undefined,
    })
  }
  if (l.canSuspend) items.push({ id: 'lane-suspend', action: 'suspend', label: 'Suspend — keep the conversation' })
  items.push({ id: 'lane-colour', action: 'colour', label: 'Lane colour…', separator: true })
  // Always present: what a lane was told is a question for an ended lane too.
  items.push({ id: 'lane-instructions', action: 'instructions', label: 'Instructions this lane was given…' })
  return items
}
