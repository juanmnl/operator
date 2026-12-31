// What the side panel's Diff tab keeps for each lane while another lane or tab is on screen: the
// open files, the lines shown of each and the scroll position, and the last diff with its time. In
// memory only, and outside React state, because a scroll writes it.
//
// The diffs of the lanes shown last are kept so that coming back shows one at once, with its time,
// while a new one is read. Only a few: each can be megabytes of text.

import type { WorktreeDiff } from '../../shared/types'
import type { DiffView } from '../components/session/DiffBody'

export interface LaneDiff { diff: WorktreeDiff; at: number }

const KEEP_DIFFS = 4
/** A read that has not answered by then is given up. Main limits each of its steps, so this is for
 *  one that never answers: it kept the lane from reading until the window was reloaded (Review #6482
 *  R1). */
export const READ_LIMIT_MS = 120_000

function givenUpAfter<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the read timed out after ${ms / 60_000} minutes`)), ms)
    work.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

export interface LaneDiffs {
  view(lane: string): DiffView | undefined
  setView(lane: string, view: DiffView): void
  last(lane: string): LaneDiff | undefined
  setLast(lane: string, last: LaneDiff): void
  /** Reads a lane's diff, with at most one read running per lane: while one for the same `what` (its
   *  folder and base) runs, that one is given, as `joined`. The panel is made again on every lane
   *  switch and cannot stop a read, so quick switches left several running (Review #6475 L1). Fails
   *  after READ_LIMIT_MS, and a later answer of that read goes nowhere. */
  read(lane: string, what: string, start: () => Promise<WorktreeDiff>): { diff: Promise<WorktreeDiff>; joined: boolean }
  /** Forgets every lane that is not in `lanes`. */
  keepOnly(lanes: Iterable<string>): void
}

export function createLaneDiffs(): LaneDiffs {
  const views = new Map<string, DiffView>()
  const diffs = new Map<string, LaneDiff>()
  const running = new Map<string, { what: string; diff: Promise<WorktreeDiff> }>()
  return {
    view: (lane) => views.get(lane),
    setView(lane, view) { views.set(lane, view) },
    last: (lane) => diffs.get(lane),
    setLast(lane, last) {
      diffs.delete(lane)
      diffs.set(lane, last)
      for (const old of diffs.keys()) if (diffs.size > KEEP_DIFFS) diffs.delete(old)
    },
    read(lane, what, start) {
      const now = running.get(lane)
      if (now?.what === what) return { diff: now.diff, joined: true }
      const limited = () => givenUpAfter(start(), READ_LIMIT_MS)
      const diff = now ? now.diff.then(limited, limited) : limited()
      const mine = { what, diff }
      running.set(lane, mine)
      const over = () => { if (running.get(lane) === mine) running.delete(lane) }
      diff.then(over, over)
      return { diff, joined: false }
    },
    keepOnly(lanes) {
      const kept = new Set(lanes)
      for (const map of [views, diffs]) for (const lane of map.keys()) if (!kept.has(lane)) map.delete(lane)
    },
  }
}

/** The same changes. A refresh that found nothing new keeps the old object, so nothing is parsed or
 *  drawn again. */
export function sameDiff(a: WorktreeDiff, b: WorktreeDiff): boolean {
  return a.root === b.root && a.diff === b.diff && a.moreFiles === b.moreFiles && a.baseMissing === b.baseMissing && a.changedBack === b.changedBack && a.newHidden === b.newHidden && JSON.stringify(a.files) === JSON.stringify(b.files)
}

/** Why new files are missing from a diff, for the tab and for Review. */
export const newHiddenText = (why: NonNullable<WorktreeDiff['newHidden']>) =>
  why === 'home' ? 'New files are not listed, because this is your home\u00a0folder.' : 'New files are not listed, because git is set to hide them\u00a0here.'

/** What there is to commit when `changedBack` files are the same as in the base again. */
export const changedBackText = (files: number) =>
  `${files === 1 ? 'A committed change to 1 file was' : `Committed changes to ${files} files were`} taken back, and that is not committed\u00a0yet.`
