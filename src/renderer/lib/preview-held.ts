import type { Annotation } from './annotations'

// WHAT THE USER HAS OPEN IN A LANE'S PREVIEW AND HAS NOT SENT: the note being written, and the Inspect
// note waiting to be sent. Kept here by lane, not in the panel: the panel is not mounted again when the
// lane changes, so its own state followed the user into the next lane, where "→ Console" sent the note to
// the wrong agent (Review #6419 M2). And it is unmounted when the next lane shows no Preview, so its own
// state could not bring the note back either.

export type HeldDraft = Pick<Annotation, 'id' | 'xPct' | 'yPct' | 'wPct' | 'hPct' | 'note' | 'shot' | 'route' | 'url'> & {
  isNew: boolean
  thumb?: string
  /** The folder its screenshot is in (lib/preview-shot `shotProject`). Kept, because a project removed from
   *  Operator takes its id off the lane. */
  shotProject: string
}
export interface HeldPick { id: string; shotProject: string; msg: string; shot: string | null }

export interface HeldByLane<T> {
  get: (lane: string) => T | null
  set: (lane: string, next: T | null | ((prev: T | null) => T | null)) => void
  subscribe: (cb: () => void) => () => void
  clear: () => void
}

export function heldByLane<T extends object>(): HeldByLane<T> {
  const held = new Map<string, T>()
  const listeners = new Set<() => void>()
  const tell = () => { for (const cb of [...listeners]) cb() }
  return {
    get: (lane) => held.get(lane) ?? null,
    set: (lane, next) => {
      const value = typeof next === 'function' ? next(held.get(lane) ?? null) : next
      if (value) held.set(lane, value)
      else held.delete(lane)
      tell()
    },
    subscribe: (cb) => { listeners.add(cb); return () => { listeners.delete(cb) } },
    clear: () => { held.clear(); tell() },
  }
}

export const heldDrafts = heldByLane<HeldDraft>()
export const heldPicks = heldByLane<HeldPick>()
/** Lanes that have taken a pick, from the moment it is accepted: its card comes up only once the
 *  screenshot is done, and a second pick in that gap is dropped too. */
export const pickTaken = new Set<string>()
/** The note being started in a lane, while its screenshot is taken. */
export const draftStarting = new Map<string, string>()

/** The lane is closed for good: what it held goes, and the screenshots nothing else has. A stored note's
 *  own screenshot stays with the note. */
export function forgetHeldLane(lane: string): void {
  const draft = heldDrafts.get(lane)
  const pick = heldPicks.get(lane)
  if (draft?.isNew && draft.shot) void window.operator.previewShotDelete?.(draft.shotProject, draft.id)
  if (pick?.shot) void window.operator.previewShotDelete?.(pick.shotProject, pick.id)
  if (draft) heldDrafts.set(lane, null)
  if (pick) heldPicks.set(lane, null)
  // Work that still waits for a screenshot finds these gone, and opens nothing.
  pickTaken.delete(lane)
  draftStarting.delete(lane)
}

/** For tests, which share this module from one to the next. */
export function forgetHeld(): void { heldDrafts.clear(); heldPicks.clear(); pickTaken.clear(); draftStarting.clear() }
