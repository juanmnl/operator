// Feeds lib/lane-links from every lane's output, for the side panel's Artifacts tab.
//
// OFF THE TERMINAL'S WRITE PATH. The collector has its own `onTerminalData` subscription. Its
// handler only appends the text to a queue; reading it for links happens later, in turns of at
// most SLICE_MS (and SLICE_CHARS), each in its own timer turn, so a lane that prints a great deal
// does not hold up the pane's writes. A lane's queue is bounded: past QUEUE_MAX_CHARS the oldest text is
// dropped unread and the lane is marked as possibly missing items. Readers are told of changes at
// most once per NOTIFY_MS.
//
// STATE IS PER LANE, by the lane's stable key, and outlives the panel: the side panel is one
// component that is not remounted when the shown lane changes, so nothing about a lane may live
// in it. `setLanes` names the lanes that exist; a lane that is no longer named was closed and its
// items are dropped. A suspended lane is still named and keeps its items.
//
// AFTER A WINDOW RELOAD nothing here survives, and main still has each lane's recent output (up
// to about 2 MB, `terminalKeptOutput`). The first time a lane's terminal is named, that output is
// read once and what it holds goes under the items seen live. When main had already dropped
// older output, the lane is marked: items printed before that may be missing.
//
// NOTHING IS FETCHED FROM THE NETWORK and no file is read here. The panel reads image files
// through main when a row is in view.
import { base64ToBytes } from './base64'
import { getTerminal } from './terminal-registry'
import {
  createLaneLinkStore, createOutputScanner, type FoundLink, type LaneLink, type LaneLinkStore, type OutputScanner,
} from './lane-links'

/** The most text read for links in one timer turn. */
export const SLICE_CHARS = 256 * 1024
/** The longest one turn of reading runs, checked after every PIECE_CHARS. */
export const SLICE_MS = 8
const PIECE_CHARS = 16 * 1024
/** The most unread text held for one lane. */
export const QUEUE_MAX_CHARS = 4 * 1024 * 1024
/** Readers hear of changes at most this often. */
export const NOTIFY_MS = 250
/** Output quiet for this long has its unfinished line read as it stands. */
export const QUIET_MS = 1500

export interface LaneRef {
  /** The lane's stable key. */
  key: string
  /** Its terminal, or null when it has none (suspended). */
  terminalId: string | null
  /** The lane's folder: relative image paths resolve against it. */
  cwd: string | null
}

/** What the panel shows for one lane. */
export interface LaneLinksView {
  items: LaneLink[]
  /** Items dropped to stay within the limit. */
  dropped: number
  /** Older items may be missing: main had dropped output before it was read, or this lane's
   *  unread queue overflowed. */
  mayMissOlder: boolean
  /** The output main kept is still being read. */
  rebuilding: boolean
}

export const EMPTY_LANE_LINKS: LaneLinksView = { items: [], dropped: 0, mayMissOlder: false, rebuilding: false }

/** The parts of `window.operator` the collector uses. */
export interface CollectorApi {
  onTerminalData?: (cb: (id: string, data: string) => void) => () => void
  terminalKeptOutput?: (id: string) => Promise<{ data: string; trimmed: boolean } | null>
}

interface LaneState {
  key: string
  terminalId: string | null
  cwd: string | null
  store: LaneLinkStore
  scanner: OutputScanner
  queue: string[]
  queued: number
  mayMissOlder: boolean
  /** The terminal whose kept output was asked for. */
  rebuiltFor: string | null
  rebuilding: boolean
  lastDataAt: number
  flushed: boolean
  view: LaneLinksView | null
}

export interface LaneLinksCollector {
  /** Begin listening to lane output. Returns how to stop. */
  start(api: CollectorApi | undefined): () => void
  /** Name every lane that exists. Lanes no longer named lose their items. */
  setLanes(lanes: readonly LaneRef[]): void
  /** What is known for a lane. The same object until something changes. */
  view(laneKey: string | null | undefined): LaneLinksView
  /** Be told when any lane's list changes. */
  subscribe(cb: () => void): () => void
  /** Read everything queued now. For tests. */
  drain(): void
}

export function createLaneLinksCollector(opts: {
  now?: () => number
  /** Schedules a turn of work. */
  defer?: (fn: () => void, ms: number) => unknown
  cols?: (terminalId: string) => number
  /** A clock for how long a turn of reading has run, in ms. */
  elapsed?: () => number
} = {}): LaneLinksCollector {
  const now = opts.now ?? (() => Date.now())
  const defer = opts.defer ?? ((fn, ms) => setTimeout(fn, ms))
  const elapsed = opts.elapsed ?? (() => performance.now())
  const colsOf = opts.cols ?? ((id) => getTerminal(id)?.cols ?? 0)
  const lanes = new Map<string, LaneState>()
  const byTerminal = new Map<string, LaneState>()
  const listeners = new Set<() => void>()
  let api: CollectorApi | undefined
  let working = false
  let notifyDue = false
  let quietDue = false
  /** Kept output is read for one lane at a time: each read holds up to about 2 MB. */
  let rebuilds: Promise<void> = Promise.resolve()

  const notify = () => {
    if (notifyDue) return
    notifyDue = true
    defer(() => { notifyDue = false; for (const l of [...listeners]) l() }, NOTIFY_MS)
  }
  const changed = (lane: LaneState) => { lane.view = null; notify() }
  const found = (lane: LaneState, links: FoundLink[]) => {
    if (links.length && lane.store.add(links, lane.cwd, now())) changed(lane)
  }

  /** Read up to SLICE_CHARS of queued text, across lanes, then yield. */
  const work = () => {
    working = false
    let budget = SLICE_CHARS
    const t0 = elapsed()
    const spent = () => elapsed() - t0 >= SLICE_MS
    for (const lane of lanes.values()) {
      if (!lane.queue.length) continue
      if (lane.terminalId) lane.scanner.setCols(colsOf(lane.terminalId))
      while (lane.queue.length && budget > 0 && !spent()) {
        let text = lane.queue[0]
        const take = Math.min(budget, PIECE_CHARS)
        if (text.length > take) {
          lane.queue[0] = text.slice(take)
          text = text.slice(0, take)
        } else lane.queue.shift()
        lane.queued -= text.length
        budget -= text.length
        found(lane, lane.scanner.feed(text))
      }
      if (budget <= 0 || spent()) break
    }
    if ([...lanes.values()].some((l) => l.queue.length)) schedule()
    else scheduleQuiet()
  }
  const schedule = () => {
    if (working) return
    working = true
    defer(work, 0)
  }
  /** Once output stops, read each lane's unfinished line as it stands. */
  const scheduleQuiet = () => {
    if (quietDue) return
    quietDue = true
    defer(() => {
      quietDue = false
      let again = false
      for (const lane of lanes.values()) {
        if (lane.flushed || lane.queue.length) continue
        if (now() - lane.lastDataAt < QUIET_MS) { again = true; continue }
        lane.flushed = true
        found(lane, lane.scanner.flush())
      }
      if (again) scheduleQuiet()
    }, QUIET_MS)
  }

  const onData = (id: string, data: string) => {
    const lane = byTerminal.get(id)
    if (!lane || !data) return
    lane.queue.push(data)
    lane.queued += data.length
    lane.lastDataAt = now()
    lane.flushed = false
    while (lane.queued > QUEUE_MAX_CHARS && lane.queue.length > 1) {
      lane.queued -= lane.queue.shift()!.length
      if (!lane.mayMissOlder) { lane.mayMissOlder = true; changed(lane) }
    }
    schedule()
  }

  /** Read the output main kept for the lane's terminal, once per terminal. */
  const rebuild = (lane: LaneState) => {
    const id = lane.terminalId
    const read = api?.terminalKeptOutput
    if (!id || !read || lane.rebuiltFor === id) return
    lane.rebuiltFor = id
    lane.rebuilding = true
    changed(lane)
    const finish = () => { if (lanes.get(lane.key) === lane && lane.rebuilding) { lane.rebuilding = false; changed(lane) } }
    rebuilds = rebuilds.then(() => lanes.get(lane.key) === lane ? read(id) : null).then((kept) => new Promise<void>((resolve) => {
      const done = () => { finish(); resolve() }
      if (lanes.get(lane.key) !== lane || !kept) return done()
      if (kept.trimmed) lane.mayMissOlder = true
      const text = new TextDecoder().decode(base64ToBytes(kept.data))
      const scanner = createOutputScanner(colsOf(id))
      const all: FoundLink[] = []
      let at = 0
      const step = () => {
        if (lanes.get(lane.key) !== lane) return done()
        const t0 = elapsed()
        while (at < text.length && elapsed() - t0 < SLICE_MS) {
          all.push(...scanner.feed(text.slice(at, at + PIECE_CHARS)))
          at += PIECE_CHARS
        }
        if (at < text.length) { defer(step, 0); return }
        all.push(...scanner.flush())
        lane.store.addOlder(all, lane.cwd)
        done()
      }
      step()
    })).catch(finish)
  }

  return {
    start(a) {
      api = a
      const off = a?.onTerminalData?.(onData)
      for (const lane of lanes.values()) rebuild(lane)
      return () => { off?.(); if (api === a) api = undefined }
    },
    setLanes(refs) {
      const named = new Set(refs.map((r) => r.key))
      for (const [key, lane] of lanes) {
        if (named.has(key)) continue
        lanes.delete(key)
        if (lane.terminalId) byTerminal.delete(lane.terminalId)
        notify()
      }
      for (const r of refs) {
        let lane = lanes.get(r.key)
        if (!lane) {
          lane = {
            key: r.key, terminalId: null, cwd: r.cwd, store: createLaneLinkStore(), scanner: createOutputScanner(),
            queue: [], queued: 0, mayMissOlder: false, rebuiltFor: null, rebuilding: false, lastDataAt: 0, flushed: true, view: null,
          }
          lanes.set(r.key, lane)
        }
        lane.cwd = r.cwd
        if (lane.terminalId !== r.terminalId) {
          if (lane.terminalId && byTerminal.get(lane.terminalId) === lane) byTerminal.delete(lane.terminalId)
          lane.terminalId = r.terminalId
          // Another terminal starts a new stream: the unfinished line of the old one is not its start.
          lane.scanner = createOutputScanner()
          lane.queue = []
          lane.queued = 0
          if (r.terminalId) byTerminal.set(r.terminalId, lane)
        }
        rebuild(lane)
      }
    },
    view(laneKey) {
      const lane = laneKey ? lanes.get(laneKey) : undefined
      if (!lane) return EMPTY_LANE_LINKS
      lane.view ??= { items: lane.store.list(), dropped: lane.store.dropped(), mayMissOlder: lane.mayMissOlder, rebuilding: lane.rebuilding }
      return lane.view
    },
    subscribe(cb) {
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
    drain() {
      for (const lane of lanes.values()) {
        while (lane.queue.length) {
          const text = lane.queue.shift()!
          lane.queued -= text.length
          found(lane, lane.scanner.feed(text))
        }
      }
    },
  }
}

/** The app's one collector. */
export const laneLinks = createLaneLinksCollector()
