import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { type Annotation, loadAnnotations, notesOnRoute, saveAnnotations, composeMessage, shotPaths, ANNOTATION_GEOM_VERSION } from '../../lib/annotations'
import { NOTE_CARD_W, noteCardPlace } from '../../lib/preview-note-card'
import { draftStarting, heldDrafts, heldPicks, pickTaken, type HeldByLane } from '../../lib/preview-held'
import { DEFAULT_PREVIEW_VIEW, type PreviewView } from '../../lib/session-layout'
import { holdEscape } from '../../lib/preview-picker-escape'
import { annotationTargets, pickShotRequest, pickTargets, withScreenshot, shotProject, parseRgb, pageToStage } from '../../lib/preview-shot'
import { pickPreviewUrl, pickPreviewPort, portOf, parseTarget, typedPin, evidenceLabel, isWarnEvidence, EMPTY_TARGET, shownTarget, visitIsRedundant, type PreviewVisit } from '../../lib/preview-port'
import {
  emptyHistory, pushEntry, goBack, goForward, canGoBack, canGoForward, currentEntry,
  type PreviewHistory,
} from '../../lib/preview-history'
import type { PreviewScreenshot, SessionPort } from '../../../shared/types'
import { screenshotPageSize } from '../../../shared/preview-screenshot'
import { hideLayersOver, runTileLoop, swallowWheel, withTimeout } from '../../lib/preview-screenshot'
import type { ToastMessage } from '../Toast'
import { PANEL_SUBHEAD_H } from '../../lib/chrome'
import { formatPick, acceptPick } from '../../lib/preview-pick'
import { fitBar, originChipLabel, addressText, scaleReadout, pointerMode, CONTROL_OFF_INK as OFF_INK, PATH_MIN_W, type BarControl, type PointerMode } from '../../lib/preview-toolbar'
import { layoutGrid, gridInk, type GridSpec } from '../../../shared/layout-grid'
import { PreviewViewBand } from './PreviewViewBand'
import { pageWidth, type RedlineUnit } from '../../lib/preview-view'
import { PreviewEditPanel } from './PreviewEditPanel'
import { cdpEditTransport, iframeEditTransport, usePreviewEdit } from '../../lib/use-preview-edit'
import { ToolbarIcon, StatusDot } from '../ToolbarIcon'
import { MediaButton, ZoomableImage } from '../ZoomableImage'
import { useOverlayTokens } from '../../lib/overlay-tokens'
import { PREVIEW_FRAME_NAME, PREVIEW_MESSAGE_TAG, previewFrameMessage } from '../../../shared/preview-frame'
import { ElectronEmptyState, ElectronSourceControls, ElectronWindowChip, PreviewElectronCanvas, electronWindowItems, usePreviewElectron } from './PreviewElectron'
import { PreviewMenu, type PreviewMenuItem } from './PreviewMenu'
import { electronPhase, fitFrame } from '../../lib/preview-electron'

// Live preview of the session's running app. The reserved/detected port is only a
// HINT — projects often ignore the injected PORT and bind their own default (Vite
// → 5173), or run the server outside the session entirely, so the URL never streams
// for us to sniff. So instead of trusting one port, we PROBE a candidate set (the
// passed-in url first, then the common dev-server defaults) and render whichever is
// actually answering. A manual port box pins a specific one when the guess is wrong.

type Reach = 'checking' | 'up' | 'down'

const POINTER_MODES: { id: PointerMode; label: string; title: string }[] = [
  { id: 'interact', label: 'Interact', title: 'Interact with the running app' },
  { id: 'annotate', label: 'Annotate', title: 'Pin/box feedback over the app' },
  { id: 'inspect', label: 'Inspect', title: 'Inspect elements — hover to outline, click to add a note → Console' },
]

/** Past either, the pending Inspect note's card says how long the note is (review R1). */
const PICK_LONG_LINES = 8
const PICK_LONG_CHARS = 600

// Common dev-server ports to fall back on when the reserved/detected port isn't
// serving. Vite (5173/5174), CRA/Next (3000/3001), Astro (4321), Vite preview
// (4173), Python/http (8000/8080), SvelteKit (5173). Ordered by likelihood.
const COMMON_PORTS = [5173, 5174, 3000, 3001, 4321, 4173, 8080, 8000, 5000, 4200]

// Is something answering at this origin? A no-cors fetch resolves (opaque) if a
// server replies, throws on connection-refused (fast on localhost).
async function ping(url: string, signal: AbortSignal): Promise<boolean> {
  try {
    await fetch(url, { mode: 'no-cors', signal })
    return true
  } catch {
    return false
  }
}

/** A value that belongs to a lane (`key`), read with `read` and changed with the setter.
 *
 *  THE VALUE IS NEVER ANOTHER LANE'S. This panel is not remounted when the lane changes, and state
 *  that an effect re-reads still holds the previous lane's value during the first render with the
 *  new key. A visit was compared with that value and ended (Review #4826 M1). Here the state
 *  remembers which key it was read for, and a render with another key reads the new lane's value
 *  at once. */
function useLaneValue<T>(key: string | null | undefined, read: (key: string | null | undefined) => T): [T, (value: T) => void] {
  const [state, setState] = useState(() => ({ key, value: read(key) }))
  const value = state.key === key ? state.value : read(key)
  useEffect(() => { setState((s) => (s.key === key ? s : { key, value: read(key) })) }, [key, read])
  const set = useCallback((next: T) => setState({ key, value: next }), [key])
  return [value, set]
}

/** What `store` holds for this lane, and the lane's own setter: work that finishes after a switch still
 *  lands in the lane it was started in. */
function useHeld<T>(store: HeldByLane<T>, lane: string): [T | null, (next: T | null | ((prev: T | null) => T | null)) => void] {
  const value = useSyncExternalStore(store.subscribe, () => store.get(lane))
  const set = useCallback((next: T | null | ((prev: T | null) => T | null)) => store.set(lane, next), [store, lane])
  return [value, set]
}

const readStored = (key: string | null | undefined): string | null => {
  if (!key) return null
  try { return localStorage.getItem(key) || null } catch { return null }
}
const readStoredPath = (key: string | null | undefined): string => readStored(key) ?? ''
const NO_SERVERS: SessionPort[] = []

/** A note's card over the page, placed so that all of it stays inside `area` (lib/preview-note-card). Its
 *  height depends on what it holds, so it is measured and placed before the first paint. In an area
 *  shorter than the card the text scrolls and the buttons stay in view. */
function NoteCard({ pin, area, actions, children }: {
  /** Both in the stage's px. */
  pin: { x: number; y: number }
  area: { w: number; h: number }
  actions: React.ReactNode
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(0)
  useLayoutEffect(() => { setHeight(ref.current?.offsetHeight ?? 0) })
  return (
    <div ref={ref} data-annotation-card style={{
      position: 'absolute', zIndex: 5, ...noteCardPlace(pin, height, area),
      width: NOTE_CARD_W, padding: 8, display: 'flex', flexDirection: 'column',
      borderRadius: 8, background: 'var(--bg-surface)', border: '1px solid var(--border)', boxShadow: '0 8px 28px rgba(0,0,0,0.4)',
    }}>
      <div style={{ minHeight: 0, overflow: 'auto' }}>{children}</div>
      <div style={{ flexShrink: 0 }}>{actions}</div>
    </div>
  )
}

export function AppPreviewPanel({ url, terminalId, storageKey, visit = null, visitReturnsToList = false, onVisitEnd, projectId, projectName, onToast, onDispatch, view, onViewChange, panelW, inspectHidden = false, grid, onGridToggle, onGridSpecChange, viewBandAsk, onRedlineUnitChange, redlines, onRedlinesToggle, onAnchorChange }: {
  url: string | null
  /** The session's terminal, so we can ask the backend which ports IT is serving on. */
  terminalId?: string | null
  storageKey?: string
  /** A localhost URL clicked in this session's terminal (lib/preview-port, "A VISIT"). It is shown
   *  in place of the stored pin and path, which are left as they are. */
  visit?: PreviewVisit | null
  /** Leaving the visit goes back to the side panel's Artifacts list, so its Back control says
   *  so. True only for a visit started from that list and shown in the side panel: the same
   *  visit moved to the main view goes back to the lane's address. */
  visitReturnsToList?: boolean
  /** The visit is over: the user went back, kept the address, or chose another one here.
   *  `left`: by the visit's Back control, not by choosing an address or keeping the page. */
  onVisitEnd?: (left?: boolean) => void
  /** The lane's project, for where note screenshots are stored (`~/.operator/preview-shots/<project>`). */
  projectId?: string | null
  /** The lane's project name, for the screenshot's file name (`<project>-<W>x<H>-<time>.png`). */
  projectName?: string | null
  /** Where the screenshot says it was saved, with a Reveal in Finder action. */
  onToast?: (message: Omit<ToastMessage, 'id'>) => void
  /** Send the composed feedback straight to the Console pty (quick path). `images` are screenshot
   *  paths to attach to the same prompt. */
  onDispatch?: (text: string, images?: string[]) => void
  /** Add the composed feedback to the project's task backlog (assign to a lane later). */
  /** Device width, pointer mode and source. Kept per session by DashboardView, which also lets a
   *  shortcut switch Annotate. */
  view?: PreviewView
  onViewChange?: (patch: Partial<PreviewView>) => void
  /** The side panel's width. A panel drag moves the stage, and `box` below only tracks its size,
   *  so the inspector's bounds are re-sent on this too. */
  panelW?: number
  /** True while something outside this component covers the stage: a side-panel drag, the ⌘K
   *  palette, the quit dialog. The native inspect view is hidden, not closed, and re-placed at the
   *  stage's current rect when this goes false. */
  inspectHidden?: boolean
  /** The layout grid: shown or not (per session), its spec (per project), and the project the spec
   *  is saved to (null = no project, edits in memory). Owned by DashboardView so ⌘' and ⌘K reach it. */
  grid?: { on: boolean; spec: GridSpec; savedTo: string | null }
  onGridToggle?: () => void
  onGridSpecChange?: (spec: GridSpec) => void
  /** Changes when something outside asks for the View band (⌘K "Edit layout grid…"): the band opens. */
  viewBandAsk?: number
  /** Redlines: shown or not (per session), and the unit of their numbers (per project; `savedTo`
   *  null = no project, the unit is kept in memory). Owned by DashboardView so ⌘⇧' and ⌘K reach it. */
  redlines?: { on: boolean; unit?: RedlineUnit; savedTo?: string | null }
  onRedlinesToggle?: () => void
  onRedlineUnitChange?: (unit: RedlineUnit) => void
  /** A redline anchor was set or cleared in the page (Electron: reported by the page in the iframe). */
  onAnchorChange?: (anchored: boolean) => void
}) {
  const overrideKey = storageKey ? `operator.preview.port.${storageKey}` : null
  // The pinned server: a port, or a full URL. A path typed with it is stored under `pathKey`
  // (`typedPin`). Kept as text rather than as a record so the existing per-session storage keys
  // keep working unchanged: every value ever written there, a port with a path included, parses
  // under `parseTarget`, and there is no migration to get wrong.
  // This panel isn't remounted per session, so the pin is held with the key it was read for
  // (`useLaneValue`): session B never shows A's pinned URL, not even for one render. Within a
  // session the key is stable, so an in-session commitOverride isn't clobbered.
  const [override, setOverride] = useLaneValue<string | null>(overrideKey, readStored)
  /** THE PATH, stored apart from the port — which is what makes "preserved across a server
   *  change" structural rather than a promise. The target URL is composed as origin + path at
   *  render time from two independently-persisted pieces, so switching :5173 → :1423 recomposes
   *  with the same path. If the new server has no such route it shows its own 404, which is the
   *  truthful outcome and better than silently resetting to `/` and hiding that they differ. */
  const pathKey = storageKey ? `operator.preview.path.${storageKey}` : null
  // Read during the first render, and again at once on a session switch: the stored path is part
  // of the lane's own address, which a visit is compared with.
  const [pathInput, setPathInput] = useLaneValue<string>(pathKey, readStoredPath)
  /** A visit is on screen (set below, where the target is worked out). */
  const visitingRef = useRef(false)
  const storePath = useCallback((next: string) => {
    setPathInput(next)
    try { if (pathKey) { if (next) localStorage.setItem(pathKey, next); else localStorage.removeItem(pathKey) } } catch { /* quota */ }
  }, [pathKey, setPathInput])
  const commitPath = useCallback((raw: string) => {
    // During a visit the field shows the visit's path and is read-only: it is not the lane's.
    if (visitingRef.current) return
    storePath(raw.trim() && !raw.trim().startsWith('/') ? `/${raw.trim()}` : raw.trim())
  }, [storePath])

  /** Operator's OWN address history — see lib/preview-history. It cannot be the iframe's: the
   *  preview is cross-origin, so `contentWindow.history` throws. */
  const [history, setHistory] = useState<PreviewHistory>(emptyHistory)
  useEffect(() => { setHistory(emptyHistory()) }, [storageKey])
  const [pickerOpen, setPickerOpen] = useState(false)
  const chipRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!pickerOpen) return
    return holdEscape(() => { setPickerOpen(false); chipRef.current?.focus() })
  }, [pickerOpen])
  // THE BAR'S OTHER MENUS (PreviewMenu): the Electron source's window picker and More. One at a time,
  // and never carried into the next lane: the panel is not mounted again when the lane changes.
  //
  // BOTH ARE HELD WITH THE LANE THEY WERE OPENED IN, and are open only while that lane is shown. An
  // effect that closed them after a lane change left one render in which the band stood open with
  // the next lane's values and its own typed text: a suspended lane's cover takes the focus in that
  // render, the width field lost it, and lane A's typed width was stored for lane B (Review #6494 P1).
  const [menuAt, setMenuAt] = useState<{ lane: string | undefined; menu: 'windows' | 'more' } | null>(null)
  const menu = menuAt && menuAt.lane === storageKey ? menuAt.menu : null
  const setMenu = useCallback((next: 'windows' | 'more' | null | ((m: 'windows' | 'more' | null) => 'windows' | 'more' | null)) => {
    setMenuAt((at) => {
      const now = at && at.lane === storageKey ? at.menu : null
      const to = typeof next === 'function' ? next(now) : next
      return to ? { lane: storageKey, menu: to } : null
    })
  }, [storageKey])
  // THE VIEW BAND, open or not. The panel's own, and closed by a lane change: the next lane's values
  // are another lane's, and a width being typed must not be applied to it.
  const [viewOpenAt, setViewOpenAt] = useState<{ lane: string | undefined } | null>(null)
  const viewOpen = !!viewOpenAt && viewOpenAt.lane === storageKey
  const setViewOpen = useCallback((next: boolean | ((open: boolean) => boolean)) => {
    setViewOpenAt((at) => {
      const now = !!at && at.lane === storageKey
      return (typeof next === 'function' ? next(now) : next) ? { lane: storageKey } : null
    })
  }, [storageKey])
  const viewBtnRef = useRef<HTMLButtonElement>(null)
  // Forgotten as well, so that coming back to the lane does not open them again.
  useEffect(() => { setMenuAt(null); setViewOpenAt(null) }, [storageKey])
  const askSeen = useRef(viewBandAsk)
  useEffect(() => {
    if (askSeen.current === viewBandAsk) return
    askSeen.current = viewBandAsk
    setViewOpen(true)
  }, [viewBandAsk])
  const moreRef = useRef<HTMLButtonElement>(null)
  const windowChipRef = useRef<HTMLButtonElement>(null)
  /** Per session + port, so dismissing one stranger does not silence the next. */
  const [dismissedWarn, setDismissedWarn] = useState<number | null>(null)
  useEffect(() => { setDismissedWarn(null) }, [storageKey])

  const [nonce, setNonce] = useState(0)
  const [resolved, setResolved] = useState<string | null>(null) // the live URL we landed on
  const [reach, setReach] = useState<Reach>('checking')
  const [editing, setEditing] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [found, setFound] = useState<number[]>([])
  // Ports THIS session is serving on — the backend's reserved+sniffed candidate set,
  // filtered to what answers. Unlike `found` (a blind localhost probe, user-initiated),
  // these are attributable — so we can act on them automatically without risking
  // showing a sibling lane's app.
  // …and each carries HOW WELL it is attributed: a `foreign` port is answering but is not this
  // lane's, and must never be previewed as its app. See lib/preview-port.
  // Held with the terminal they were asked for, and with whether that terminal has answered yet.
  // Until it has, the list is empty and `serversKnown` is false: "no servers" and "not asked yet"
  // are different, and a visit may only be compared with the lane's address once it is known.
  const [serverState, setServerState] = useState<{ id: string | null | undefined; list: SessionPort[]; answered: boolean }>(
    () => ({ id: terminalId, list: NO_SERVERS, answered: false }),
  )
  const serversMine = serverState.id === terminalId
  const servers = serversMine ? serverState.list : NO_SERVERS
  // With no terminal, or no way to ask, there is nothing to wait for.
  const serversKnown = !terminalId || !window.operator?.sessionPorts || (serversMine && serverState.answered)
  const frameWrapRef = useRef<HTMLDivElement>(null)
  /** THE STAGE — the frame's VISIBLE box, and the one coordinate system everything drawn over
   *  the preview shares. See the derivation below `deviceLabel`. */
  const stageRef = useRef<HTMLDivElement>(null)
  /** The preview iframe, to tell its messages from anyone else's. */
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [box, setBox] = useState({ w: 0, h: 0 })
  // THE DEVICE WIDTH, THE POINTER MODE AND THE SOURCE are the lane's, remembered in its session layout by
  // DashboardView: this panel is mounted again when the Preview moves between the side panel and the
  // main view, and is not when the lane changes. Without an owner they are kept here, by lane.
  const lane = storageKey ?? ''
  const [ownViews, setOwnViews] = useState<Record<string, PreviewView>>({})
  const laneView = view ?? ownViews[lane] ?? DEFAULT_PREVIEW_VIEW
  const changeView = (patch: Partial<PreviewView>) => {
    if (onViewChange) onViewChange(patch)
    else setOwnViews((v) => ({ ...v, [lane]: { ...(v[lane] ?? DEFAULT_PREVIEW_VIEW), ...patch } }))
  }
  /** The width the page is laid out at: Fit, the lane's width, or a rotated preset's other side. */
  const preset = pageWidth(laneView)

  // ELECTRON APP SOURCE (PreviewElectron.tsx): which source the stage shows, and the attach state.
  //
  // A localhost link clicked in the terminal is a web address. With the source on the Electron
  // app the click changed the target and nothing on screen (Review #4814 L2), so a visit shows the
  // web source, over the one the lane remembers and without changing it: "Back to the lane's address"
  // ends the visit and the lane's source is on screen again (Review #4826 L2, #4833 L2).
  //
  // A source the user chooses by hand during a visit is theirs: it is remembered, and that visit no
  // longer covers it. The visit is noted by lane, because coming back to a lane whose visit is still
  // on is not a new visit, and forgotten when the lane has none: a later one may carry the same `seq`.
  const visitSeq = visit?.seq
  const [byHand, setByHand] = useState<Record<string, number | undefined>>({})
  useEffect(() => {
    if (visitSeq == null) setByHand((b) => (b[lane] == null ? b : { ...b, [lane]: undefined }))
  }, [visitSeq, lane])
  const visitOnWeb = visitSeq != null && byHand[lane] !== visitSeq
  const wantsElectron = laneView.source === 'electron' && !visitOnWeb
  const electron = usePreviewElectron(terminalId ?? undefined, wantsElectron)
  // A lane that has no debugging port any more shows the web page: the control that would leave the
  // Electron source is not drawn there.
  const source = wantsElectron && !(electron.answered && electron.port == null) ? 'electron' : 'web'
  /** The source control. */
  const chooseSource = (next: PreviewView['source']) => {
    if (visitSeq != null) setByHand((b) => ({ ...b, [lane]: visitSeq }))
    changeView({ source: next })
  }
  /** A visit ends on a web address the lane keeps (chosen here, or its own already), so the web page
   *  it brought up stays. */
  const keepWeb = () => { if (visitOnWeb && laneView.source === 'electron') changeView({ source: 'web' }) }
  const keepWebRef = useRef(keepWeb)
  keepWebRef.current = keepWeb
  /** The component's own root, measured for the bar's layout (see lib/preview-toolbar). */
  const rootRef = useRef<HTMLDivElement>(null)
  // The Preview's own measured width: what `fitBar` decides the rows and the More menu from.
  const [barW, setBarW] = useState(0)

  // --- Annotations: pin/box feedback over the preview, dispatched to the agent -----------
  const annKey = storageKey ? `main-${storageKey}` : null
  const annotating = laneView.mode === 'annotate'
  // Inspect mode: a native child webview embedded over the preview frame (Operator owns it, so
  // its injected script CAN read the DOM — hover-outline + click-capture). Off = the iframe.
  const inspecting = laneView.mode === 'inspect'
  /** For the pick handler, which subscribes once: a pick is accepted only while Inspect is on. */
  const inspectingRef = useRef(false)
  inspectingRef.current = inspecting
  // AN INSPECT NOTE WAITING ON THE USER. A pick never sends itself (lib/preview-pick, H1): it lands
  // here, in a card Operator draws outside the page, and goes to the Console only on a click there. It is
  // held by lane, so it goes to the agent whose page it is about (lib/preview-held).
  const [pendingPick, setPendingPick] = useHeld(heldPicks, lane)
  const clearPendingPick = () => { pickTaken.delete(lane); setPendingPick(null) }
  const sendPendingPick = () => {
    if (!pendingPick) return
    onDispatch?.(pendingPick.msg, pendingPick.shot ? [pendingPick.shot] : undefined)
    clearPendingPick()
  }
  const [annotations, setAnnotations] = useState<Annotation[]>(() => (annKey ? loadAnnotations(annKey) : []))
  // A note being authored: pending geometry + text (isNew distinguishes create vs edit). The lane's, like
  // the pick above.
  const [draft, setDraft] = useHeld(heldDrafts, lane)
  /** Counts the times a lane was left, for work that waits: a picture finished after a switch may not be
   *  of this lane's page, also when the user is back in it by then. */
  const leftRef = useRef(0)
  /** The note whose card takes focus when it opens. Not on the way back to its lane, where the user may
   *  be about to type in the Console. */
  const focusNoteRef = useRef<string | null>(null)
  useEffect(() => {
    return () => { leftRef.current++; focusNoteRef.current = null; setEnlargedIn(null) }
  }, [lane])
  // SCREENSHOTS ON NOTES (lib/preview-shot, electron/src/main/preview-shots.ts). While a capture is
  // in flight the pins, the overlay tint and the card are not drawn, so they are not in the picture.
  const [capturing, setCapturing] = useState(false)
  /** A note's screenshot, full size, over the window. */
  const [enlargedIn, setEnlargedIn] = useState<{ lane: string; src: string } | null>(null)
  const enlarged = enlargedIn?.lane === lane ? enlargedIn.src : null
  const setEnlarged = (src: string | null) => setEnlargedIn(src ? { lane, src } : null)
  /** Whether the press now held began on the enlarged screenshot's backdrop. */
  const enlargedPressRef = useRef(false)
  const shotProj = shotProject(projectId)
  // CSS CONTROLS (v1): the element the inspector picked, edited from a panel under the stage.
  const dragRef = useRef<null | { x0: number; y0: number }>(null)
  const [rubber, setRubber] = useState<null | { x: number; y: number; w: number; h: number }>(null)
  const overlayRef = useRef<HTMLDivElement>(null)

  useEffect(() => { setAnnotations(annKey ? loadAnnotations(annKey) : []) }, [annKey])
  const persistAnn = (next: Annotation[]) => { setAnnotations(next); if (annKey) saveAnnotations(annKey, next) }

  // Explicit discovery: probe the common dev ports and list whatever responds, so the
  // user can pick the right one (instead of us guessing and possibly grabbing another
  // session's server). Picking pins it as the override.
  const scan = async () => {
    setScanning(true); setFound([])
    const ctrl = new AbortController()
    const hits = await Promise.all(COMMON_PORTS.map(async (p) => (await ping(`http://localhost:${p}`, ctrl.signal)) ? p : null))
    setFound(hits.filter((p): p is number => p !== null))
    setScanning(false)
  }

  // Poll which ports this session is serving on. Cheap (a loopback connect per candidate
  // port — no process inspection, see session_ports) and it has to repeat, because a dev
  // server can come up, die, or be joined by a second one (an API alongside the web
  // server) at any point in a turn.
  useEffect(() => {
    // Reset per-session discovery on switch. Without this, `servers` keeps the PREVIOUS
    // session's ports until B's first poll resolves — and since `autoUrl` falls back to
    // `servers[0]`, it can stay stale-EQUAL across the switch (A's 5173 not in B's reserved
    // set → picks 5173 again), so the resolve effect (keyed on autoUrl) never re-runs and B
    // shows A's app. Clearing here forces autoUrl → B's reserved url immediately.
    setServerState({ id: terminalId, list: NO_SERVERS, answered: false })
    setResolved(null)
    if (!terminalId) return
    let cancelled = false
    const answer = (list: SessionPort[]) => { if (!cancelled) setServerState({ id: terminalId, list, answered: true }) }
    const poll = () => {
      window.operator.sessionPorts?.(terminalId)
        .then((ps) => answer(ps || []))
        // Best-effort: no servers is a normal answer, not an error. A failed first ask still
        // counts as the answer, so a visit is not left waiting for one.
        .catch(() => { if (!cancelled) setServerState((s) => (s.id === terminalId && s.answered ? s : { id: terminalId, list: NO_SERVERS, answered: true })) })
    }
    poll()
    const t = window.setInterval(poll, 4000)
    return () => { cancelled = true; clearInterval(t) }
  }, [terminalId])

  /** The pinned target, parsed. A PATH SURVIVES A PORT CHANGE because the two are stored apart:
   *  `/admin` with no port follows whichever server the lane is actually on. */
  // The pin supplies the ORIGIN (and an external URL); the path field supplies the path. A pin
  // that carried its own path still wins for the origin, but the field is what the user edits.
  const storedTarget = useMemo(() => {
    const pinned = override ? parseTarget(override) : EMPTY_TARGET
    return { ...pinned, path: pinned.url ? pinned.path : pathInput }
  }, [override, pathInput])
  // A VISIT (a localhost link clicked in the terminal) is shown in place of the stored target and
  // changes nothing stored. One that points at what the Preview shows anyway is ended.
  //
  // COMPARED ONLY WITH THIS LANE'S OWN ADDRESS, ONCE IT IS KNOWN (Review #4826 M1). The panel
  // often mounts on the click itself (it was closed, or on the Image tab). The first version
  // compared during that first render, with an empty server list and an empty path: a click on
  // `:1423/` with `/admin` stored, or in a lane that also serves 5173, matched the placeholder
  // address, the visit was ended, and the real values then loaded another page with no strip.
  // After a lane switch the same comparison ran with the previous lane's values. So: the pin and
  // the path are this lane's from the first render (`useLaneValue`), and the comparison waits
  // for this terminal's first `sessionPorts` answer. Until then the visit is shown, with its strip.
  const visitRedundant = !!visit && serversKnown && visitIsRedundant(servers, url, storedTarget, visit)
  const liveVisit = visit && !visitRedundant ? visit : null
  visitingRef.current = !!liveVisit
  useEffect(() => { if (visitRedundant) { keepWebRef.current(); onVisitEnd?.() } }, [visitRedundant, onVisitEnd])
  const target = useMemo(() => shownTarget(storedTarget, liveVisit), [storedTarget, liveVisit])

  // Which server to show, and whether something unattributable is answering. `pick.url` is null
  // when the only thing listening is FOREIGN — a stale orphan or a sibling lane on our reserved
  // port — which is the case that used to show a stranger's app as this session's.
  const pick = useMemo(() => pickPreviewUrl(servers, url, target), [servers, url, target])
  const autoUrl = pick.url

  // Resolve a live port, but ONLY one we can attribute to THIS session: a manual
  // override, or a port from the session's own candidate set (`autoUrl`). We
  // deliberately DON'T blind-probe the common dev ports here — another session's (or
  // a system) server answering on :5173 would be shown as this session's app, which
  // is wrong. Discovery is an explicit action (Scan) in the empty state instead.
  useEffect(() => {
    setReach('checking')
    const ctrl = new AbortController()
    let timer = 0
    let stopped = false
    // `pick` already resolved the pin, the attribution and the path into one URL — there is no
    // second opinion to form here, and forming one is how the panel and the picker drifted apart
    // in the first place (the panel re-derived the override URL with its own rules).
    const target = autoUrl

    const tick = async () => {
      if (target && await ping(target, ctrl.signal)) {
        if (stopped) return
        setResolved(target); setReach('up')
        timer = window.setTimeout(tick, 3000) // keep watching in case it dies
        return
      }
      if (stopped) return
      setResolved(target)
      setReach('down')
      timer = window.setTimeout(tick, 2000)
    }
    tick()
    return () => { stopped = true; ctrl.abort(); clearTimeout(timer) }
  }, [autoUrl, override, nonce])

  // Track the frame area so a device preset can be scaled to fit. Bail the state
  // update when the size is UNCHANGED (return the same object ref) — otherwise every
  // ResizeObserver fire set a fresh {w,h} object, re-rendering unconditionally, and a
  // spurious re-fire (WebKit's "ResizeObserver loop") never converged → 100% CPU spin
  // that froze the app when the preview panel was resized.
  useEffect(() => {
    const el = frameWrapRef.current
    if (!el) return
    const measure = () => {
      const w = el.clientWidth, h = el.clientHeight
      setBox((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    measure()
    return () => ro.disconnect()
  }, [reach, source, electron.attachedId])
  // The bar's width, from the ROOT (the frame wrapper only exists while a server is up). A layout
  // effect so the first paint already has the right rows.
  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el) return
    const measure = () => {
      const w = el.clientWidth
      setBarW((prev) => (prev === w ? prev : w))
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    measure()
    return () => ro.disconnect()
  }, [])

  const commitOverride = (raw: string) => {
    setEditing(false)
    // The user chose an address here: that ends a visit.
    keepWeb()
    onVisitEnd?.()
    const { pin: next, path } = typedPin(raw, { pin: override, path: pathInput })
    if (path !== pathInput) storePath(path)
    setOverride(next)
    try {
      if (!overrideKey) return
      if (next) localStorage.setItem(overrideKey, next)
      else localStorage.removeItem(overrideKey)
    } catch { /* ignore */ }
  }


  /** The way out of a visit that keeps nothing: the strip's "Back to the lane's address" and the
   *  bar's Back arrow. The stored pin and path were never changed, so ending it restores the
   *  address, and the source with it. */
  const leaveVisit = () => { onVisitEnd?.(true) }

  /** The best server we CAN attribute, for the strip's "use this lane's" offer. */
  const ourBest = useMemo(() => pickPreviewPort(servers), [servers])

  /** What the origin chip says. Narrow drops `localhost` but NEVER the port — the port is the
   *  identity. An external target shows its host. */

  /** The pin, when it answers and `servers` does not list it: that list holds only what is attributed
   *  to the lane, so a pin on another port left the menu saying nothing answers. Not during a
   *  visit, when `reach` is about the visit's address. */
  const pinAnswers = !liveVisit && reach === 'up' && (!!storedTarget.url || (storedTarget.port != null && !servers.some((s) => s.port === storedTarget.port)))

  /** Load a history entry — the one place back/forward turn into an address. */
  const applyEntry = useCallback((h: PreviewHistory) => {
    const e = currentEntry(h)
    if (!e) return
    keepWebRef.current()
    onVisitEnd?.()
    setPathInput(e.path)
    try { if (pathKey) { if (e.path) localStorage.setItem(pathKey, e.path); else localStorage.removeItem(pathKey) } } catch { /* quota */ }
    if (e.url) setOverride(e.url)
    else if (e.port != null) setOverride(String(e.port))
  }, [pathKey, onVisitEnd])

  // RECORD WHAT WAS ACTUALLY LOADED, not what was asked for — a pick that resolved to nothing is
  // not an address anyone can go back to. `pushEntry` drops a repeat of the current entry, so the
  // 3s re-ping does not fill the stack.
  //
  // A VISIT IS NOT RECORDED (Review #4826 L1). Loading an entry stores its path, which is right
  // for an address the user chose here. A visit's entry was reachable with Back then Forward, and
  // that stored the visit's path with no Keep. During a visit, Back means the way out of it (see
  // `leaveVisit`), and the history holds only the lane's own addresses.
  const visiting = !!liveVisit
  useEffect(() => {
    if (!pick.url || visiting) return
    setHistory((h) => pushEntry(h, { port: pick.port, path: target.path, url: target.url }))
  }, [pick.url, pick.port, target.path, target.url, visiting])
  const display = resolved || pick.url
  // WHEN THE PAGE NEEDS OPERATOR'S SCRIPTS: Inspect, and redlines. Annotate is renderer DOM over the
  // stage, so redlines pause meanwhile. In ELECTRON this never changes which page is shown: main
  // injects the scripts into this component's own iframe, so toggling an overlay keeps the app's
  // route, state, scroll and layout (electron/src/main/preview-inspect.ts). In the Tauri shell the
  // backend still lays a native webview over the stage, which is what the rect effects below serve.
  const redlinesOn = !!redlines?.on
  const redlinesPaused = redlinesOn && annotating
  // A lane whose project is an Electron app can show the running app instead of a web server. While
  // a window is attached, the page is that window, and the overlays always run inside it (there is no
  // renderer-drawn layer over a canvas).
  const electronLive = source === 'electron' && !!electron.attachedId
  const electronFit = fitFrame(box, electron.css)
  /** What the overlay effects key on: the web page's URL, or the attached app window. */
  const pageKey = electronLive ? `electron:${electron.attachedId}` : display
  /** A page is showing, in either source. */
  const pageUp = electronLive || (source === 'web' && reach === 'up' && !!display)
  /** For the pick handler, which subscribes once. */
  const electronLiveRef = useRef(false)
  electronLiveRef.current = electronLive
  const nativeHost = !!pageKey && (electronLive || inspecting || (redlinesOn && !annotating))
  /** `nativeHost`, and the page it is for is on the stage. Inspect and redlines are remembered, so a lane
   *  can want them before its page has answered; and in the first render after a lane switch `resolved`
   *  is still the last lane's page. */
  const hostUp = nativeHost && pageUp && (electronLive || !resolved || resolved === pick.url)
  const host = display ? addressText(display) : null
  // Best-effort route (the iframe is cross-origin — this is the URL WE loaded, not any
  // in-app navigation the user did afterwards).
  // A note made on an Electron window carries the window's name: the web address is not what it is about.
  const electronWindow = electronLive ? electronPhase(electron) : null
  const windowLabel = electronWindow?.kind === 'attached' ? electronWindow.name : null
  const route = useMemo(() => {
    if (windowLabel) return windowLabel
    try { return display ? new URL(display).pathname : '/' } catch { return '/' }
  }, [display, windowLabel])

  /** The notes whose pins belong on this page, and how many were made on other pages. */
  const notesHere = useMemo(() => notesOnRoute(annotations, route), [annotations, route])
  const notesElsewhere = annotations.length - notesHere.length
  /** The open note is one made on another page (the address changed under its card). */
  const draftElsewhere = !!draft && !draft.isNew && !notesHere.some((a) => a.id === draft.id)

  // Inspect embeds a native webview OVER the frame (inline). It reads the app's DOM (a cross-origin
  // iframe can't) → hover-outline + a floating compose card next to the clicked element. Close on
  // toggle-off / url change / unmount, and while there is no page. Re-runs on `display` so it follows a
  // URL change, and when the page comes up: the stage is drawn only then.
  useEffect(() => {
    if (!hostUp || !pageKey) { window.operator.previewInspectClose?.(); return }
    // THE STAGE'S rect, not the wrapper's. The wrapper is the whole panel, so at any preset
    // narrower than it the inspector was laid over the empty gutter as well as the page — every
    // hover outline offset by half the slack.
    const el = stageRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    void window.operator.previewInspectOpen?.(pageKey, r.left, r.top, r.width, r.height)
    return () => { window.operator.previewInspectClose?.() }
  }, [hostUp, pageKey])
  // Keep the embedded inspector aligned to the frame as the panel resizes — and as the PRESET
  // changes, which is new: the stage now moves and resizes without `box` changing at all, so a
  // preset switch that the wrapper never noticed would have stranded the webview at the old width.
  // R1: NOTHING OPERATOR DRAWS MAY OVERLAP THE STAGE WHILE THE NATIVE VIEW IS UP, because nothing
  // the renderer draws paints above it. So the view is hidden while something needs those pixels:
  // this bar's server picker and port editor (both drop over the stage), and whatever the parent
  // reports (a panel drag, whose mousemove overlay the view would swallow; the ⌘K palette; the
  // quit dialog). The iframe underneath keeps the page on screen meanwhile, and on close the view
  // is re-placed at the stage's CURRENT rect before it shows. `barW` is a dependency because a
  // change of rows moves the stage down or up.
  const hideInspect = inspectHidden || pickerOpen || editing || menu !== null
  useEffect(() => {
    if (!nativeHost) return
    if (hideInspect) { window.operator.previewInspectSetVisible?.(false); return }
    const id = requestAnimationFrame(() => {
      const el = stageRef.current
      if (!el) return
      const r = el.getBoundingClientRect()
      window.operator.previewInspectMove?.(r.left, r.top, r.width, r.height)
      window.operator.previewInspectSetVisible?.(true)
    })
    return () => cancelAnimationFrame(id)
  }, [box, preset, nativeHost, panelW, hideInspect, barW])
  // The inspector's floating card composes the note itself and beacons preview:pick with the payload
  // (message + element). We format it and hold it for the user in the pending-note card; nothing is
  // sent from here. The page can post this message on its own, so it is only accepted while Inspect
  // is on and no other note is waiting (lib/preview-pick `acceptPick`).
  useEffect(() => {
    const handlePick = (data: string) => {
      const p = acceptPick(data, { inspecting: inspectingRef.current, pending: pickTaken.has(lane) })
      if (!p) return
      pickTaken.add(lane)
      const left = leftRef.current
      void (async () => {
        // THE REF IS RESET WHEN NO CARD COMES UP. Only the card's buttons clear it otherwise, so a
        // throw anywhere below (review R2) would leave it set with nothing on screen, and every later
        // pick would be dropped until the panel remounted. It is not reset when the card is up: that
        // is what keeps a second pick from replacing the note while the user reads it.
        let shown = false
        try {
          // The crop is taken now, after the in-page card has gone, from the main window over the stage:
          // the page is this component's iframe, so its box maps to window px through the stage's rect
          // and the iframe's scale. `pick-` ids age out on disk: an Inspect note is never
          // stored, so there is no stored note for the shot to be deleted with, sent or discarded.
          const id = `pick-${crypto.randomUUID()}`
          let shot: Awaited<ReturnType<NonNullable<typeof window.operator.previewShotCapture>>> = null
          if (electronLiveRef.current) {
            // An Electron app: captured in the app itself over CDP, in its page CSS px.
            const targets = pickTargets(p)
            if (targets.length && window.operator.previewCdpShot) {
              shot = await window.operator.previewCdpShot({ project: shotProj, id, targets, outline: cssRgb('--measure') }).catch(() => null)
            }
          } else {
            const stage = stageRef.current?.getBoundingClientRect()
            const req = stage && stage.width > 0 ? pickShotRequest(p, shotProj, id, stage, cssRgb('--measure')) : null
            shot = req && window.operator.previewShotCapture ? await window.operator.previewShotCapture(req).catch(() => null) : null
          }
          if (shot && leftRef.current !== left) { void window.operator.previewShotDelete?.(shotProj, id); shot = null }
          if (!pickTaken.has(lane)) { // the lane was closed meanwhile
            if (shot) void window.operator.previewShotDelete?.(shotProj, id)
            return
          }
          setPendingPick({ id, shotProject: shotProj, msg: withScreenshot(formatPick(p), shot?.path), shot: shot?.path ?? null })
          shown = true
        } catch {
          // Dropped: a pick that cannot become a note has nothing to show the user.
        } finally {
          if (!shown) pickTaken.delete(lane)
        }
      })()
    }
    // Tauri: the native inspect webview beacons to the backend, which emits this. Electron: an
    // attached app's picks arrive here too, over CDP (electron/src/main/preview-cdp.ts). Both go
    // through the same `acceptPick` gate as the iframe's.
    const unsub = window.operator.onPreviewPick?.(handlePick)
    // Electron: the inspector runs INSIDE the preview iframe (main injects it; see
    // electron/src/main/preview-inspect.ts) and posts to this window. Accepted only from that
    // iframe's own window, so no other frame on the page can send a pick or an anchor.
    const onMessage = (e: MessageEvent) => {
      const frame = frameRef.current
      if (!frame || e.source !== frame.contentWindow) return
      const m = previewFrameMessage(e.data)
      if (!m) return
      if (m[PREVIEW_MESSAGE_TAG] === 'pick') handlePick(m.data)
      else onAnchorChange?.(m.value)
    }
    window.addEventListener('message', onMessage)
    return () => { unsub?.(); window.removeEventListener('message', onMessage) }
  }, [onAnchorChange, shotProj, lane, setPendingPick])

  const onOverlayDown = (e: React.MouseEvent) => {
    const r = overlayRef.current?.getBoundingClientRect(); if (!r) return
    dragRef.current = { x0: e.clientX - r.left, y0: e.clientY - r.top }
  }
  const onOverlayMove = (e: React.MouseEvent) => {
    const s = dragRef.current, r = overlayRef.current?.getBoundingClientRect(); if (!s || !r) return
    const cx = e.clientX - r.left, cy = e.clientY - r.top
    if (Math.hypot(cx - s.x0, cy - s.y0) > 6) setRubber({ x: Math.min(s.x0, cx), y: Math.min(s.y0, cy), w: Math.abs(cx - s.x0), h: Math.abs(cy - s.y0) })
  }
  const onOverlayUp = (e: React.MouseEvent) => {
    const s = dragRef.current, r = overlayRef.current?.getBoundingClientRect()
    dragRef.current = null; setRubber(null)
    if (!s || !r) return
    const cx = e.clientX - r.left, cy = e.clientY - r.top
    const W = r.width || 1, H = r.height || 1
    if (Math.hypot(cx - s.x0, cy - s.y0) > 6) {
      const x = Math.min(s.x0, cx), y = Math.min(s.y0, cy)
      void startDraft({ xPct: (x / W) * 100, yPct: (y / H) * 100, wPct: (Math.abs(cx - s.x0) / W) * 100, hPct: (Math.abs(cy - s.y0) / H) * 100 })
    } else {
      void startDraft({ xPct: (s.x0 / W) * 100, yPct: (s.y0 / H) * 100 })
    }
  }
  /** A new note: capture its crop first (a frame with nothing of ours over the page), then open the
   *  card. A failed or unavailable capture still opens the card; the note just has no picture. */
  const startDraft = async (geom: { xPct: number; yPct: number; wPct?: number; hPct?: number }) => {
    const id = crypto.randomUUID()
    focusNoteRef.current = id
    const left = leftRef.current
    draftStarting.set(lane, id)
    const stage = stageRef.current?.getBoundingClientRect()
    let shot: Annotation['shot']
    let thumb: string | undefined
    if (stage && stage.width > 0 && window.operator.previewShotCapture) {
      setCapturing(true)
      await nextFrames(2)
      const { targets, margin } = annotationTargets(geom, stage)
      const r = leftRef.current !== left ? null : await window.operator.previewShotCapture({
        source: 'window', project: shotProj, id, targets, margin,
        clip: { x: stage.left, y: stage.top, w: stage.width, h: stage.height },
        outline: cssRgb('--accent'),
      }).catch(() => null)
      setCapturing(false)
      if (r && leftRef.current !== left) void window.operator.previewShotDelete?.(shotProj, id)
      else if (r) { shot = { path: r.path, w: r.width, h: r.height }; thumb = r.thumb }
    }
    if (draftStarting.get(lane) !== id) { // the lane was closed meanwhile, or another note was started
      if (shot) void window.operator.previewShotDelete?.(shotProj, id)
      return
    }
    draftStarting.delete(lane)
    // The page it was started on: the address can change while the card is open.
    setDraft({ id, ...geom, note: '', isNew: true, shot, thumb, shotProject: shotProj, route, url: display || undefined })
  }
  /** Close the card. A new note that was never kept takes its screenshot with it. */
  const cancelDraft = () => {
    if (draft?.isNew && draft.shot && !annotations.some((a) => a.id === draft.id)) {
      void window.operator.previewShotDelete?.(draft.shotProject, draft.id)
    }
    setDraft(null)
  }
  /** Open an existing note, loading its thumbnail. */
  const openNote = (a: Annotation) => {
    focusNoteRef.current = a.id
    setDraft({ id: a.id, xPct: a.xPct, yPct: a.yPct, wPct: a.wPct, hPct: a.hPct, note: a.note, shot: a.shot, shotProject: shotProj, route: a.route, url: a.url, isNew: false })
    if (a.shot) {
      void window.operator.previewShotImage?.(shotProj, a.id).then((url) => {
        if (url) setDraft((d) => (d && d.id === a.id ? { ...d, thumb: url } : d))
      })
    }
  }
  // A newly-authored annotation captures the FULL session-side context it was made in —
  // the full URL (not just the pathname), the pixel viewport, and the device preset — so the
  // dispatched feedback carries page + breakpoint, not just a position. Existing annotations
  // keep the context they were captured with (only the note is editable afterward).
  const deviceLabel = preset === 'fit' ? 'Fit' : `${preset}px`

  // THE STAGE. One element that IS the frame's visible box, centred in the wrapper — and the
  // parent of everything drawn over the preview.
  //
  // The left pin was `transformOrigin: 'top left'` inside a full-width wrapper, but centring is
  // only half of what the stage is for. THREE things derive "where the page is" — the iframe, the
  // annotation pins + capture overlay (percentages), and the native inspect webview (a rect) —
  // and all three read the WRAPPER. "x% across the wrapper" is only "x% across the page" while
  // the frame FILLS the wrapper, which stopped being true at any preset narrower than the panel:
  // pins were stored against a box that included the empty gutter, and the inspector webview was
  // laid over that same too-wide box. That drift predates centring; centring only makes it
  // symmetrical. One stage fixes both, because there is now exactly one box to be a percentage of.
  //
  // WHICH CASE MOVES, and which must not:
  //   preset ≤ box.w → `scale` clamps to 1, the page is `preset` px in a wider box, and the slack
  //                    is the gutter. THIS is the case being centred.
  //   preset > box.w → `scale = box.w / preset`, so the scaled width is box.w EXACTLY: `stageW`
  //                    is the full width, the gutter is 0, and the render is pixel-identical to
  //                    before. `Math.min(preset, box.w)` rather than `preset * scale` states that
  //                    in integers instead of trusting a float to land on box.w.
  const fitting = preset === 'fit' || box.w === 0
  const scale = fitting ? 1 : Math.min(1, box.w / preset)
  // The same controls on either source; only the transport to the page differs (lib/use-preview-edit).
  const frameEditTransport = useMemo(() => iframeEditTransport(frameRef), [])
  const editTransport = electronLive ? cdpEditTransport : frameEditTransport
  const { state: editState, send: editSend } = usePreviewEdit(editTransport, `${nonce}|${pageKey}`)
  // Leaving Inspect stops editing (the handles go); the changes stay on the page until a reset or reload.
  useEffect(() => { if (!inspecting) editSend('deselect') }, [inspecting, editSend])
  /** A crop of the edited element as it is now, for the before/after pair. The handles and the
   *  compose card are hidden in the page for the frame. */
  const captureEdit = async (a: { box: { x: number; y: number; w: number; h: number } | null }, id: string): Promise<string | null> => {
    if (electronLive) {
      // An Electron app: the crop is taken in the app over CDP, in its page CSS px, with the handles hidden.
      if (!a.box || !window.operator.previewCdpShot) return null
      editSend('capture', { on: true })
      try {
        await new Promise((r) => setTimeout(r, 60))
        const shot = await window.operator.previewCdpShot({ project: shotProj, id, targets: [a.box], outline: cssRgb('--measure') }).catch(() => null)
        return shot?.path ?? null
      } finally {
        editSend('capture', { on: false })
      }
    }
    const stage = stageRef.current?.getBoundingClientRect()
    if (!a.box || !stage || stage.width <= 0 || !window.operator.previewShotCapture) return null
    editSend('capture', { on: true })
    try {
      await nextFrames(2)
      await new Promise((r) => setTimeout(r, 40))
      const shot = await window.operator.previewShotCapture({
        source: 'window', project: shotProj, id,
        targets: [pageToStage(a.box, stage, scale)],
        clip: { x: stage.left, y: stage.top, w: stage.width, h: stage.height },
        hideInspector: true, outline: cssRgb('--measure'),
      }).catch(() => null)
      return shot?.path ?? null
    } finally {
      editSend('capture', { on: false })
    }
  }
  /** The stage's box in PANEL pixels — the page AFTER scaling. */
  const stageW = fitting ? box.w : Math.min(preset, box.w)
  /** Split evenly, and NOT rounded: half of an odd remainder is what makes the two gutters equal
   *  rather than off by one. Vertical is untouched — the page stays top-aligned. */
  const gutter = fitting ? 0 : Math.max(0, (box.w - stageW) / 2)
  /** The page's OWN pixel box — what the app inside the iframe believes its viewport to be, which
   *  is not the panel's. At a narrow preset that is `preset` wide; at a wide one the page is still
   *  `preset` wide and `box.h / scale` tall, and it is the SCALE that fits it on screen.
   *
   *  This is the number the percentages have to be multiplied by now. The pins became
   *  page-relative when they moved into the stage, so a pixel hint computed against the wrapper
   *  would name a coordinate that does not exist on the page — `Annotation.viewport` is documented
   *  as "pixel viewport of the preview frame", and `lib/annotations.pxOf` multiplies by it. */
  const pageBox = fitting ? { w: box.w, h: box.h } : { w: preset, h: box.h / scale }
  /** The page as it is drawn on the stage, in panel px: what a note's percentages are of there. */
  const drawnPage = electronLive ? { w: electronFit.w, h: electronFit.h } : { w: stageW, h: box.h }
  const readout = scaleReadout(preset, box.w)

  // THE SCREENSHOT (src/shared/preview-screenshot.ts, lib/preview-screenshot.ts): the page at the size
  // it is set to, at the display's pixel ratio, copied and saved to ~/Downloads. While it runs the
  // pins, the note card, the grid, the toast stack and every other layer of Operator's over the stage
  // are not drawn, main hides what Operator draws inside the page, and a shield over the stage takes
  // the pointer and the wheel so the page cannot move between tiles.
  const [shooting, setShooting] = useState(false)
  const shotLabel = projectName || projectId || 'preview'
  /** The web page's size in the image, in CSS px. An attached app is captured at its own window's. */
  const shotSize = screenshotPageSize(pageBox)
  /** The iframe's transform as React renders it now, for the capture to put back. */
  const wantTransformRef = useRef('')
  wantTransformRef.current = fitting || electronLive ? '' : `scale(${scale})`
  /** The web preview, a tile at a time: the iframe is drawn at scale 1 and shifted under the stage
   *  for each tile, so a scaled preset comes out at full size. A direct style write: React leaves the
   *  iframe's transform alone until the scale itself changes. */
  const captureWebTiles = async (): Promise<{ ok: true; id: string } | { ok: false; reason: string }> => {
    const api = window.operator
    const frame = frameRef.current
    const stageEl = stageRef.current
    if (!frame || !stageEl || !api.previewScreenshotTile || !api.previewScreenshotSave) return { ok: false, reason: 'The preview could not be captured.' }
    const cover = hideLayersOver(stageEl, frame)
    try {
      return await runTileLoop(shotSize, {
        frame,
        stage: () => stageEl.getBoundingClientRect(),
        viewport: () => ({ w: window.innerWidth, h: window.innerHeight }),
        dpr: () => window.devicePixelRatio,
        wantTransform: () => wantTransformRef.current,
        hide: (hidden) => api.previewScreenshotHide?.(hidden) ?? Promise.resolve(),
        tile: (req) => api.previewScreenshotTile!(req),
        paint: () => nextFrames(2),
        beforeTile: cover.refresh,
      })
    } finally {
      cover.restore()
    }
  }
  const takeScreenshot = async () => {
    if (!pageUp || shooting) return
    setShooting(true)
    setCapturing(true)
    document.documentElement.setAttribute('data-preview-shot', '')
    let shot: PreviewScreenshot | null = null
    let reason: string | null = null
    try {
      let tiles: { ok: true; id: string } | { ok: false; reason: string } | null = null
      try {
        await nextFrames(2)
        if (electronLive) {
          shot = await withTimeout(window.operator.previewCdpScreenshot?.(shotLabel) ?? Promise.resolve(null), SAVE_TIMEOUT_MS, null)
        } else {
          tiles = await captureWebTiles()
        }
      } finally {
        // The preview is whole again before the file is written: the save can take a moment on a
        // large image, and nothing about it needs the page held still.
        document.documentElement.removeAttribute('data-preview-shot')
        setCapturing(false)
      }
      if (tiles?.ok) shot = await withTimeout(window.operator.previewScreenshotSave!(tiles.id, shotLabel, shotSize), SAVE_TIMEOUT_MS, null)
      else if (tiles) reason = tiles.reason
    } finally {
      setShooting(false)
    }
    const name = shot?.path ? shot.path.split('/').pop() ?? shot.path : null
    if (shot && shot.path) {
      const path = shot.path
      onToast?.({
        kind: 'success',
        text: `Screenshot saved, ${shot.cssWidth}×${shot.cssHeight}`,
        detail: shot.copied ? `${name} in Downloads, and on the clipboard.` : `${name} in Downloads. It\u00a0could not be copied to the clipboard.`,
        action: { label: 'Reveal in Finder', run: () => { void window.operator.revealPath(path) } },
      })
    } else if (shot && shot.copied) {
      onToast?.({
        kind: 'info',
        text: `Screenshot copied, ${shot.cssWidth}×${shot.cssHeight}`,
        detail: `It is on the clipboard. It\u00a0could not be saved to Downloads: ${shot.saveError ?? 'the write failed'}.`,
      })
    } else if (shot) {
      onToast?.({ kind: 'error', text: 'Screenshot failed', detail: `It could not be copied or saved: ${shot.saveError ?? 'the write failed'}.` })
    } else {
      onToast?.({ kind: 'error', text: 'Screenshot failed', detail: `${reason ?? 'The preview could not be captured.'} Nothing\u00a0was saved.` })
    }
  }
  // In PAGE px, so a column is a column of the page at any device preset.
  const gridLayout = grid?.on ? layoutGrid(grid.spec, pageBox.w) : null
  const gridColors = grid?.on ? gridInk(grid.spec, 'var(--grid)') : null
  // Inspect only counts while there is a page to inspect; the segment is absent without one.
  const mode = pointerMode(annotating, inspecting && !!pageKey)
  const setPointerMode = (m: PointerMode) => {
    changeView({ mode: m })
    setDraft(null)
  }
  // What the native view does inside the page. `scale` becomes its device-emulation scale, so the page lays out
  // at the device preset and redlines report that layout's px (F3). The palette goes with it because
  // the page cannot read Operator's CSS variables; `overlayTokens` changes with the theme.
  const overlayTokens = useOverlayTokens()
  const overlayGrid = grid?.on ? grid.spec : null
  const redlineUnit = redlines?.unit ?? 'px'
  // After every open, because a close drops the configuration (electron/src/main/preview-inspect.ts).
  useEffect(() => {
    if (!hostUp) return
    window.operator.previewInspectConfigure?.({
      scale: electronLive ? electronFit.scale : scale, inspect: inspecting, redlines: redlinesOn && !annotating, redlineUnit, grid: overlayGrid, tokens: overlayTokens,
    })
  }, [hostUp, pageKey, scale, electronLive, electronFit.scale, inspecting, redlinesOn, annotating, redlineUnit, overlayGrid, overlayTokens])

  const buildAnnotation = (d: NonNullable<typeof draft>): Annotation => ({
    id: d.id, xPct: d.xPct, yPct: d.yPct, wPct: d.wPct, hPct: d.hPct, note: d.note,
    route: d.route, url: d.url, viewport: pageBox.w ? { w: pageBox.w, h: pageBox.h } : undefined,
    // STAMPED, so the migration never touches a note written by this code. It happens to be a
    // no-op on one of these (the recorded viewport IS the page box, so the rebase factor is 1),
    // but relying on that coincidence is how a second rebase eventually lands on a note it
    // shouldn't.
    device: deviceLabel, v: ANNOTATION_GEOM_VERSION, shot: d.shot, createdAt: new Date().toISOString(),
  })
  const saveDraft = () => {
    if (!draft) return
    const exists = annotations.some((a) => a.id === draft.id)
    if (exists) persistAnn(annotations.map((a) => (a.id === draft.id ? { ...a, note: draft.note } : a)))
    else persistAnn([...annotations, buildAnnotation(draft)])
    setDraft(null)
  }
  const deleteDraft = () => {
    if (!draft) return
    persistAnn(annotations.filter((a) => a.id !== draft.id))
    // The note's screenshot goes with it.
    if (draft.shot) void window.operator.previewShotDelete?.(shotProj, draft.id)
    setDraft(null)
  }
  // Send THIS annotation (the one in the open card) to the Console — same self-contained pattern as
  // the Inspect card. Persist it first so it stays in the punch-list, then dispatch.
  const dispatchDraft = () => {
    if (!draft) return
    const existing = annotations.find((a) => a.id === draft.id)
    const ann: Annotation = existing ? { ...existing, note: draft.note } : buildAnnotation(draft)
    persistAnn(existing ? annotations.map((a) => (a.id === draft.id ? ann : a)) : [...annotations, ann])
    // The PAGE's box, not the panel's — same reason as `buildAnnotation`'s viewport. This is only
    // the fallback anyway: `composeMessage` prefers the annotation's own captured viewport.
    const msg = composeMessage([ann], route, pageBox)
    if (msg) onDispatch?.(msg, shotPaths([ann]))
    setDraft(null)
  }


  // WHAT FITS (lib/preview-toolbar `fitBar`): one row or two, what is drawn on each, and what is in
  // the More menu instead. A control is in exactly one of those places.
  const chipLabels = { short: originChipLabel(target.url, pick.port, 'narrow'), long: originChipLabel(target.url, pick.port, 'one') }
  const notesText = `${notesHere.length > 0 ? ` ${notesHere.length}` : ''}${notesElsewhere > 0 ? ` +${notesElsewhere}` : ''}`
  const gridOffered = !!(grid && onGridToggle)
  const redlinesOffered = !!(redlines && onRedlinesToggle)
  // Retry is drawn beside the window chip after a lost connection or a slow attach, and takes room.
  const barPhase = electronPhase(electron)
  const barRetry = source === 'electron' && (barPhase.kind === 'error' || (barPhase.kind === 'attaching' && barPhase.slow))
  const fit = fitBar({
    // Before the first measure: wide, so nothing is put in a menu for one frame.
    width: barW || 4000, source, electronProject: electron.port != null, chip: chipLabels,
    root: !!pathInput && !liveVisit, retry: barRetry,
    modes: onDispatch ? { notes: notesText } : null,
    overlays: gridOffered || redlinesOffered ? { grid: gridOffered, redlines: redlinesOffered, paused: redlinesPaused } : null,
    readout: readout || null,
  })
  const oneRow = fit.rows === 1
  // A menu whose button is no longer on the bar (the panel was made wider, the app closed a window)
  // is closed, so that it is not open again when the button comes back.
  const menuGone = (menu === 'more' && fit.more.length === 0) || (menu === 'windows' && !(source === 'electron' && electron.targets.length > 1))
  useEffect(() => { if (menuGone) setMenu(null) }, [menuGone])
  const onBar = (c: BarControl) => fit.address.includes(c) || fit.tools.includes(c)
  const originLabel = fit.chipLong ? chipLabels.long : chipLabels.short
  // A control that has no page to act on keeps its place and loses its ink (`aria-disabled`); the
  // bar's rows are the same with and without a page.
  const canBack = !!liveVisit || canGoBack(history)
  const back = () => {
    // From a visit, back is the lane's own address: nothing is loaded from the history.
    if (liveVisit) { leaveVisit(); return }
    if (!canGoBack(history)) return
    const h = goBack(history); setHistory(h); applyEntry(h)
  }
  const forward = () => { if (!canGoForward(history)) return; const h = goForward(history); setHistory(h); applyEntry(h) }
  const openInBrowser = () => { if (display) window.operator.openExternal?.(display) }
  const toRoot = () => { commitPath(''); setNonce((n) => n + 1) }
  const shotTitle = pageUp
    ? `Screenshot at ${electronLive ? 'the app window\u2019s size' : `${shotSize.w}×${shotSize.h}`}, saved to Downloads and copied`
    : 'Screenshot (nothing is loaded)'
  const moreItems: PreviewMenuItem[] = []
  for (const c of fit.more) {
    if (c === 'source') {
      moreItems.push(
        { kind: 'heading', label: 'Source' },
        { kind: 'item', id: 'source-web', label: 'Web server', checked: source === 'web', onChoose: () => chooseSource('web') },
        { kind: 'item', id: 'source-electron', label: 'Electron app', checked: source === 'electron', onChoose: () => chooseSource('electron') },
        { kind: 'rule' },
      )
    } else if (c === 'back') moreItems.push({ kind: 'item', id: 'back', label: liveVisit ? 'Back to the lane\u2019s address' : 'Back', icon: 'back', disabled: !canBack, onChoose: back })
    else if (c === 'forward') moreItems.push({ kind: 'item', id: 'forward', label: 'Forward', icon: 'forward', disabled: !canGoForward(history), onChoose: forward })
    else if (c === 'shot') moreItems.push({ kind: 'item', id: 'shot', label: 'Screenshot', icon: 'camera', disabled: !pageUp || shooting, title: shotTitle, onChoose: () => { void takeScreenshot() } })
    else if (c === 'open') moreItems.push({ kind: 'item', id: 'open', label: 'Open in browser', icon: 'external', disabled: !display, onChoose: openInBrowser })
    else if (c === 'root') moreItems.push({ kind: 'item', id: 'root', label: 'Back to /', icon: 'root', onChoose: toRoot })
  }

  return (
    <div ref={rootRef} data-preview-panel data-preview-width={`${laneView.width}${laneView.rotated ? ' rotated' : ''}`} style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      {/* A note's screenshot at full size. Renderer DOM, so only while no native view is up: it is
          opened from the Annotate card, and Annotate always keeps the iframe. */}
      {enlarged && (
        <div
          data-no-drag
          data-shot-enlarged
          role="dialog"
          aria-label="Note screenshot"
          tabIndex={-1}
          // Only a click that began and ended on the backdrop closes. A press on the screenshot
          // released out here ends in a click on this element too, and is the end of a drag.
          onMouseDown={(e) => { enlargedPressRef.current = e.target === e.currentTarget }}
          onClick={(e) => {
            const onBackdrop = enlargedPressRef.current && e.target === e.currentTarget
            enlargedPressRef.current = false
            if (onBackdrop) setEnlarged(null)
          }}
          onKeyDown={(e) => { if (e.key === 'Escape') setEnlarged(null) }}
          style={{
            position: 'fixed', inset: 0, zIndex: 1000, display: 'grid', placeItems: 'center', outline: 'none',
            background: 'color-mix(in srgb, var(--bg-terminal) 82%, transparent)',
          }}
        >
          {/* The same viewer as the Image tab, so the screenshot can be zoomed and moved. A click
              on it no longer closes the dialog (a drag ends in a click); the backdrop, Close and
              Escape do. */}
          <div
            data-shot-enlarged-card
            style={{
              width: '90vw', height: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden',
              background: 'var(--bg-terminal)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)', boxShadow: 'var(--shadow-panel)',
            }}
          >
            <ZoomableImage
              src={enlarged}
              alt="Note screenshot"
              autoFocus
              extra={<MediaButton title="Close the screenshot" text onClick={() => setEnlarged(null)}>Close</MediaButton>}
            />
          </div>
        </div>
      )}
      {/* THE BAR — an address group, then a tools group, in that order at every width. `fitBar`
          decides whether they share a row, and what each holds. `position: relative` so the picker and the port
          editor anchor to the bar and not to whichever slot holds it: in the side panel the
          nearest positioned box starts above the panel's own tab row. */}
      <div style={{ position: 'relative', flexShrink: 0, borderBottom: '1px solid var(--border)' }}>
      <div data-preview-bar={fit.rows} style={{ display: 'flex', flexDirection: oneRow ? 'row' : 'column' }}>
      {/* THE ADDRESS GROUP */}
      <div data-preview-row="address" style={{ ...barRow, flex: oneRow ? 1 : undefined }}>
        {/* Back, forward, reload — and the two arrows walk OPERATOR'S OWN address history, not the app's.
            The preview is cross-origin so the iframe's history is unreadable, and the tooltip
            says so rather than looking like a browser control that silently behaves differently.
            They disable by ABSENCE OF INK, never by grey chrome or a `disabled` attribute. */}
        {/* Not on the Electron source: the arrows walk web addresses, and this Reload reloads the web
            page, which is not shown there (audit D7). That source has its own Reload, below. */}
        {source === 'web' && <span style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
          {onBar('back') && <button
            className="preview-ctl" onClick={back} aria-disabled={!canBack}
            title={liveVisit ? 'Back to the lane’s address' : "Back to the last address you opened here (not the app's own history)"}
            style={{ ...navBtn, color: canBack ? 'var(--fg-muted)' : 'var(--border)' }}
           aria-label="Back"><ToolbarIcon name="back" /></button>}
          {onBar('forward') && <button
            className="preview-ctl" onClick={forward} aria-disabled={!canGoForward(history)}
            title="Forward to the next address you opened here (not the app's own history)"
            style={{ ...navBtn, color: canGoForward(history) ? 'var(--fg-muted)' : 'var(--border)' }}
           aria-label="Forward"><ToolbarIcon name="forward" /></button>}
          <button className="preview-ctl" onClick={() => setNonce((n) => n + 1)} title="Reload" aria-label="Reload" style={navBtn}><ToolbarIcon name="reload" /></button>
        </span>}
        {/* On the Electron source Reload reloads the attached window's page, through main. Without an
            attached window it has nothing to reload: no ink, and Retry is beside the chip when the
            connection was lost. */}
        {source === 'electron' && (
          <button
            className="preview-ctl" data-electron-reload
            onClick={() => { if (electronLive) electron.reload() }}
            aria-disabled={!electronLive}
            title={electronLive ? 'Reload the app window' : 'Reload (no window is attached)'} aria-label="Reload"
            style={{ ...navBtn, color: electronLive ? 'var(--fg-muted)' : 'var(--border)', cursor: electronLive ? 'pointer' : 'default' }}
          ><ToolbarIcon name="reload" /></button>
        )}

        {/* Web server or Electron app: only for a lane whose project is an Electron app. */}
        {onBar('source') && <ElectronSourceControls state={electron} source={source} onSource={chooseSource} short={!fit.sourceLong} />}

        {/* THE ELECTRON SOURCE'S OWN ROW: the window, in the place of the server chip and the path. */}
        {source === 'electron' && (
          <ElectronWindowChip
            state={electron}
            chipRef={windowChipRef}
            pickerOpen={menu === 'windows'}
            onPicker={() => setMenu((m) => (m === 'windows' ? null : 'windows'))}
          />
        )}
        {source === 'web' && (<>

        {/* THE ORIGIN CHIP. Opens the picker; never editable inline. That split is what makes
            "changing the server never touches the path" structural. */}
        <button
          ref={chipRef}
          onClick={() => setPickerOpen((v) => !v)}
          title="Choose which server to preview"
          style={{
            display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0,
            fontFamily: "'SF Mono', 'Fira Code', Menlo, monospace", fontSize: 11,
            color: 'var(--fg)', background: 'transparent',
            border: '1px solid var(--border)', borderRadius: 5, padding: '1px 7px',
            cursor: 'pointer', outline: 'none', maxWidth: fit.chipW, minWidth: 0, boxSizing: 'border-box',
          }}
        >
          {/* The reach dot lives INSIDE the chip: reach is a property of the server, not of the
              address. Muted while checking — never a spinner, and never blanking the frame. */}
          <StatusDot color={reach === 'up' ? 'var(--color-success)' : reach === 'down' ? 'var(--color-error)' : 'var(--fg-muted)'} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {originLabel}
          </span>
          <span style={{ color: 'var(--fg-muted)', display: 'flex' }}><ToolbarIcon name="caret-down" /></span>
        </button>

        {/* THE PATH — the editable half. A plain field, no focus ring (house rule); focus is an
            edge change on a 4px radius, the one place this repo already accepts it. */}
        <input
          value={liveVisit ? target.path : pathInput}
          readOnly={!!liveVisit}
          title={liveVisit ? 'The path of the link opened from the terminal' : undefined}
          onChange={(e) => { if (!liveVisit) setPathInput(e.target.value) }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { commitPath(e.currentTarget.value); setNonce((n) => n + 1) }
            // Esc reverts to the loaded path rather than clearing — a field that empties on Esc
            // loses the address instead of abandoning the edit.
            if (e.key === 'Escape') { try { setPathInput(pathKey ? localStorage.getItem(pathKey) || '' : '') } catch { setPathInput('') } }
          }}
          onBlur={(e) => commitPath(e.currentTarget.value)}
          placeholder="/"
          spellCheck={false}
          style={{
            flex: 1, minWidth: PATH_MIN_W,
            fontFamily: "'SF Mono', 'Fira Code', Menlo, monospace", fontSize: 11,
            color: 'var(--fg)', background: 'var(--overlay-subtle)',
            border: '1px solid transparent', borderRadius: 4, padding: '2px 6px', outline: 'none',
          }}
          onFocus={(e) => { e.currentTarget.style.borderColor = 'color-mix(in srgb, var(--accent) 45%, var(--border))' }}
        />
        {/* Back to the site root, without clearing the field by hand. Only when there is
            somewhere to go back to. */}
        {onBar('root') && (
          <button className="preview-ctl" onClick={toRoot} title="Back to /" aria-label="Back to /" style={navBtn}><ToolbarIcon name="root" /></button>
        )}
        </>)}
        {/* THE SCREENSHOT. Disabled by ink, like back and forward, while there is no page. */}
        {onBar('shot') && <button
          className="preview-ctl"
          onClick={() => { void takeScreenshot() }}
          title={shotTitle}
          aria-label="Screenshot"
          aria-disabled={!pageUp || shooting}
          style={{ ...previewBtn, color: pageUp && !shooting ? 'var(--fg-muted)' : 'var(--border)', cursor: pageUp && !shooting ? 'pointer' : 'default' }}
        ><ToolbarIcon name="camera" /></button>}
        {onBar('open') && <button className="preview-ctl" onClick={openInBrowser} title="Open in browser" aria-label="Open in browser" style={previewBtn}><ToolbarIcon name="external" /></button>}
        {/* MORE: whatever `fitBar` left off the two rows at this width. Absent when all of it fits. */}
        {fit.more.length > 0 && (
          <button
            ref={moreRef}
            className="preview-ctl"
            data-preview-more
            onClick={() => setMenu((m) => (m === 'more' ? null : 'more'))}
            title="More" aria-label="More" aria-haspopup="menu" aria-expanded={menu === 'more'}
            style={{ ...previewBtn, color: menu === 'more' ? 'var(--accent)' : 'var(--fg-muted)' }}
          ><ToolbarIcon name="more" /></button>
        )}
      </div>

        {menu === 'more' && fit.more.length > 0 && (
          <PreviewMenu
            name="More"
            items={moreItems}
            anchor={moreRef}
            onClose={() => setMenu(null)}
            style={{ top: PANEL_SUBHEAD_H + 2, right: 'var(--sp-4)' }}
          />
        )}

        {menu === 'windows' && source === 'electron' && electron.targets.length > 1 && (
          <PreviewMenu
            name="Windows"
            items={electronWindowItems(electron)}
            anchor={windowChipRef}
            onClose={() => setMenu(null)}
            style={{ top: PANEL_SUBHEAD_H + 2, left: 'var(--sp-4)' }}
          />
        )}

        {pickerOpen && (
          <>
            {/* Click-away. Marked no-drag: it sits inside the panel's DragRegion band. */}
            <div
              data-no-drag
              onClick={() => setPickerOpen(false)}
              style={{ position: 'fixed', inset: 0, zIndex: 99 }}
            />
            <div data-no-drag data-preview-picker style={{
              position: 'absolute', top: PANEL_SUBHEAD_H + 2, left: fit.chipLong ? 60 : 8, zIndex: 100,
              width: 320, maxWidth: 'calc(100% - 16px)',
              background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 8,
              boxShadow: '0 8px 24px rgba(0,0,0,0.4)', overflow: 'hidden',
            }}>
              <div style={{ padding: '7px 10px', borderBottom: '1px solid var(--border)', fontFamily: 'var(--font-mono)', fontSize: 9, textTransform: 'uppercase', letterSpacing: '0.14em', color: 'var(--fg-muted)' }}>
                Servers for this lane
              </div>
              {servers.length === 0 && reach !== 'up' && (
                <div style={{ padding: '8px 10px', fontSize: 11, color: 'var(--fg-muted)' }}>
                  Nothing is answering yet.
                </div>
              )}
              {/* Lit, so choosing it unpins, as with any lit row below. */}
              {pinAnswers && (
                <button data-preview-pin-row onClick={() => { commitOverride(''); setPickerOpen(false) }} style={pickerRow}>
                  <StatusDot color="var(--color-success)" />
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--accent)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {storedTarget.url ? originChipLabel(storedTarget.url, null, fit.chipLong ? 'one' : 'narrow') : `:${storedTarget.port}`}
                  </span>
                  <span style={{ marginLeft: 'auto', flexShrink: 0, fontFamily: 'var(--font-mono)', fontSize: 9, color: 'var(--fg-muted)' }}>pinned</span>
                </button>
              )}
              {servers.map((sp) => {
                const warn = isWarnEvidence(sp)
                const isCurrent = pick.port === sp.port
                return (
                  <button
                    key={sp.port}
                    // Picking PINS it, so an explicit choice survives the port set shifting.
                    // Picking the row that is already lit UNPINS — the same click-the-lit-option
                    // gesture `Segmented` uses everywhere else in the app.
                    //
                    // NOT DURING A VISIT (Review #4833 M1). The lit row is then the visit's port
                    // and `override` is the lane's pin, which the user did not light: choosing
                    // the visited server deleted that pin, and could load another server. During
                    // a visit every row pins the port chosen, the lit one included.
                    data-preview-port-row={sp.port}
                    onClick={() => {
                      commitOverride(isCurrent && override && !liveVisit ? '' : String(sp.port))
                      setPickerOpen(false)
                    }}
                    style={pickerRow}
                  >
                    {/* The dot is alive vs not. A dead candidate is still LISTED — "the port
                        Operator reserved, which nothing is answering on" is information, and
                        hiding it is what makes the empty state feel like a bug. */}
                    <StatusDot color="var(--color-success)" />
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: isCurrent ? 'var(--accent)' : 'var(--fg)' }}>
                      :{sp.port}
                    </span>
                    {/* The evidence, in WORDS. Warning ink is the roster's existing mix, already
                        contrast-checked across all six palettes — never raw --yellow at 9px. */}
                    <span style={{
                      marginLeft: 'auto', fontFamily: 'var(--font-mono)', fontSize: 9,
                      color: warn ? WARN_INK : 'var(--fg-muted)',
                    }}>{evidenceLabel(sp)}</span>
                  </button>
                )
              })}
              <button onClick={() => { setPickerOpen(false); setEditing(true) }} style={pickerAction}>Other port or URL…</button>
              <button onClick={() => { setPickerOpen(false); void scan() }} style={pickerAction}>Scan localhost for servers</button>
            </div>
          </>
        )}

        {editing && (
        <div data-no-drag style={{
          position: 'absolute', top: PANEL_SUBHEAD_H + 2, left: fit.chipLong ? 60 : 8, zIndex: 101,
          background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 6, padding: 6,
        }}>
          <input
            autoFocus
            defaultValue={override ?? ''}
            placeholder="port, /path, or URL"
            onBlur={(e) => commitOverride(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitOverride(e.currentTarget.value)
              if (e.key === 'Escape') setEditing(false)
            }}
            style={{
              fontFamily: "'SF Mono', 'Fira Code', Menlo, monospace", fontSize: 11, width: 240,
              background: 'var(--btn-bg)', color: 'var(--fg)', outline: 'none',
              border: '1px solid var(--accent)', borderRadius: 4, padding: '3px 6px',
            }}
          />
        </div>
      )}
        {/* THE TOOLS GROUP — beside the address group when all of both fits, under it otherwise.
            Never a third line: what does not fit is in More (`fitBar`). The pointer modes and the
            overlays keep their place when there is no page, without ink. */}
        <div data-preview-row="tools" style={{
          ...barRow,
          padding: oneRow ? '0 8px 0 0' : '0 8px 0 12px',
        }}>
          {/* The scale, when a width wider than the stage is scaled down. Text in both slots: the
              panel's width belongs to the user, and the preview never changes it. A press opens View,
              where the width is chosen. */}
          {readout && onBar('readout') && (
            <button
              className="preview-ctl" data-preview-readout
              onClick={() => setViewOpen(true)}
              title="Device width · scaled down to fit. Change it in View"
              style={{ ...overlayBtn, padding: 0, fontFamily: 'var(--font-mono)', fontWeight: 400, color: 'var(--fg-muted)', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}
            >{readout}</button>
          )}
          {onBar('modes') && (
            // POINTER MODE — exactly one. Inspect used to be a separate toggle, so Annotate and
            // Inspect could both be on: two click-capturing layers, the native one covering the
            // pins. Inspect embeds an Operator-owned webview with a DOM inspector (cross-origin
            // blocks this in the iframe), so its segment exists only while there is a page.
            <span style={{ ...toolGroup, marginLeft: 'auto' }}>
              <span style={{ display: 'inline-flex', border: '1px solid var(--border)', borderRadius: 6, padding: 1 }}>
                {POINTER_MODES.map((m) => {
                  const on = pageUp && mode === m.id
                  const off = !pageUp || (m.id === 'inspect' && !pageKey)
                  return (
                    <button
                      key={m.id}
                      className="preview-ctl" aria-pressed={on} aria-disabled={off}
                      onClick={() => { if (!off) setPointerMode(m.id) }}
                      title={off ? `${m.label} (nothing is loaded)` : m.id === 'annotate' && annotations.length > 0
                        ? `${m.title}. ${notesHere.length} ${notesHere.length === 1 ? 'note' : 'notes'} on this page, ${notesElsewhere} on other pages`
                        : m.title}
                      style={{
                        height: 20, padding: '0 8px', border: 'none', borderRadius: 5,
                        background: on ? 'var(--overlay-subtle)' : 'transparent',
                        cursor: off ? 'default' : 'pointer', outline: 'none', fontFamily: 'var(--font-body)', fontSize: 10, fontWeight: 600,
                        color: off ? 'var(--border)' : on ? 'var(--accent)' : OFF_INK,
                      }}
                    >
                      {m.label}{m.id === 'annotate' && notesHere.length > 0 ? ` ${notesHere.length}` : ''}
                      {m.id === 'annotate' && notesElsewhere > 0 && (
                        <span data-notes-elsewhere style={{ color: off ? 'var(--border)' : OFF_INK }}> +{notesElsewhere}</span>
                      )}
                    </button>
                  )
                })}
              </span>
            </span>
          )}
          {/* VIEW: opens the band under the bar (PreviewViewBand): width, grid, redlines. */}
          <button
            ref={viewBtnRef}
            className="preview-ctl" data-preview-view
            onClick={() => setViewOpen((v) => !v)}
            aria-expanded={viewOpen} aria-controls="preview-view-band"
            title={viewOpen ? 'Close View' : 'View: width, grid and redlines'}
            style={{ ...overlayBtn, display: 'inline-flex', alignItems: 'center', gap: 2, marginLeft: onBar('modes') ? undefined : 'auto', color: viewOpen ? 'var(--accent)' : OFF_INK }}
          >View<ToolbarIcon name={viewOpen ? 'caret-up' : 'caret-down'} /></button>
          {onBar('overlays') && (
            // OVERLAYS, after a hairline: any combination, in any pointer mode, and never a
            // click-catcher. `Grid` shows or hides it (its settings are in View); `Redlines` measures the live page (hover, or ⌥-click an element to measure from).
            <span style={toolGroup}>
              <span style={{ width: 1, height: 14, background: 'var(--border)', margin: '0 8px' }} />
              {grid && onGridToggle && (
                <>
                  <button
                    className="preview-ctl" aria-pressed={pageUp && grid.on} aria-disabled={!pageUp}
                    onClick={() => { if (pageUp) onGridToggle() }}
                    title={pageUp ? `${grid.on ? 'Hide' : 'Show'} the layout grid (⌘')` : 'Grid (nothing is loaded)'}
                    style={{ ...overlayBtn, cursor: pageUp ? 'pointer' : 'default', color: !pageUp ? 'var(--border)' : grid.on ? 'var(--accent)' : OFF_INK }}
                  >Grid</button>
                </>
              )}
              {redlines && onRedlinesToggle && (
                <button
                  className="preview-ctl" aria-pressed={pageUp && redlines.on} aria-disabled={!pageUp}
                  onClick={() => { if (pageUp) onRedlinesToggle() }}
                  title={!pageUp ? 'Redlines (nothing is loaded)' : redlinesPaused
                    ? 'Redlines pause while annotating. Switch to Interact or Inspect to measure.'
                    : `${redlines.on ? 'Hide' : 'Show'} redlines — hover to measure, ⌥-click an element to measure from it (⌘⇧')`}
                  style={{ ...overlayBtn, cursor: pageUp ? 'pointer' : 'default', color: !pageUp ? 'var(--border)' : redlines.on ? 'var(--accent)' : OFF_INK }}
                >
                  Redlines
                  {redlinesPaused && (
                    <span style={{ marginLeft: 4, fontFamily: 'var(--font-mono)', fontSize: 9, fontWeight: 400, color: 'var(--fg-muted)' }}>paused</span>
                  )}
                </button>
              )}
            </span>
          )}
        </div>
      </div>
      </div>

      {/* THE VIEW BAND, under the bar. A child of the panel's root, whose height is definite, so the
          band's 60% is of the Preview's height. */}
      {viewOpen && (
        <div id="preview-view-band" style={{ display: 'contents' }}>
          <PreviewViewBand
            key={storageKey}
            view={laneView}
            onViewChange={changeView}
            appWindow={source === 'electron' ? electron.css : null}
            scale={scale}
            stageW={box.w}
            pageW={pageBox.w}
            pageUp={pageUp}
            grid={grid}
            onGridToggle={onGridToggle}
            onGridSpecChange={onGridSpecChange}
            redlines={redlines}
            onRedlinesToggle={onRedlinesToggle}
            onRedlineUnitChange={onRedlineUnitChange}
            redlinesPaused={redlinesPaused}
            onClose={() => { setViewOpen(false); viewBtnRef.current?.focus() }}
          />
        </div>
      )}

      {/* A VISIT: the address came from a link in the terminal and is not the lane's pin. The
          strip stays for as long as the visit does, and holds the two ways out of it. */}
      {liveVisit && source === 'web' && (
        <div data-no-drag data-preview-visit style={{
          flexShrink: 0, display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap',
          padding: '6px 12px', borderBottom: '1px solid var(--border)', background: 'transparent',
          fontSize: 11, color: 'var(--fg-muted)', lineHeight: 1.5,
        }}>
          <span style={{ flex: 1, minWidth: 220 }}>
            Showing a link opened from {liveVisit.fromList ? 'Artifacts' : 'the terminal'}. The{'\u00a0'}lane’s own address is{'\u00a0'}kept.
          </span>
          {/* The two buttons wrap as one group, so a narrow panel never leaves one beside the text
              and the other alone on the next line. */}
          <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 10, flexShrink: 0 }}>
          <button data-preview-visit-back onClick={leaveVisit} style={{ ...linkBtn, color: 'var(--accent)' }}>
            {visitReturnsToList ? 'Back to Artifacts' : 'Back to the lane’s address'}
          </button>
          <button
            data-preview-visit-keep
            title="Make this the address the Preview stays on"
            onClick={() => {
              // An explicit choice, so it is stored like any other pin. `commitOverride` ends the visit.
              const t = target
              commitOverride(t.url ?? (t.port != null ? String(t.port) : ''))
              if (!t.url) {
                setPathInput(t.path)
                try { if (pathKey) { if (t.path) localStorage.setItem(pathKey, t.path); else localStorage.removeItem(pathKey) } } catch { /* quota */ }
              }
            }}
            style={{ ...linkBtn, color: 'color-mix(in srgb, var(--fg) 72%, transparent)' }}
          >
            Keep this address
          </button>
          </span>
        </div>
      )}

        {/* THE PERSISTENT STRIP, only ever reachable by an explicit pin. Not a toast, because
          the condition PERSISTS — a toast is gone by the time you wonder why the app looks
          wrong. Hairline warn border, transparent ground, no fill. `Dismiss` is per session +
          port, so it does not re-nag; pinning a different foreign port raises it again. */}
      {pick.foreign && pick.url && pick.foreignServer && dismissedWarn !== pick.foreignServer.port && (
        <div data-no-drag style={{
          flexShrink: 0, display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap',
          padding: '6px 12px', borderBottom: `1px solid ${WARN_INK}`, background: 'transparent',
          fontSize: 11, color: WARN_INK, lineHeight: 1.5,
        }}>
          <span style={{ flex: 1, minWidth: 220 }}>
            ⚠ :{pick.foreignServer.port} is held by a process this lane didn’t start — {evidenceLabel(pick.foreignServer).replace(/^⚠ /, '')}.
          </span>
          {ourBest && (
            <button onClick={() => commitOverride(String(ourBest.port))} style={{ ...linkBtn, color: 'var(--accent)' }}>
              Use this lane’s :{ourBest.port} →
            </button>
          )}
          <button onClick={() => setDismissedWarn(pick.foreignServer!.port)} style={{ ...linkBtn, color: 'var(--fg-muted)' }}>
            Dismiss
          </button>
        </div>
      )}

      {/* THE PENDING INSPECT NOTE (H1). Drawn by Operator, outside the stage, so the previewed page
        can neither click it nor cover it. It shows exactly the text that will be sent, and only
        these buttons send it; whichever the page's own card offered does not count.
        THE WHOLE NOTE IS ON SCREEN BEFORE IT CAN BE SENT (review R1). The text box has no height
        cap and no scroll of its own, so no part of the note sits in a box the user never scrolls.
        A note taller than the panel grows the card over the stage (basis `auto` against the stage's
        0), and only then does the card itself scroll, with the buttons after the last line: the
        user reaches Send by passing the whole text. A long note also says its size up front. */}
      {pendingPick && (() => {
        const lines = pendingPick.msg.split('\n').length
        const chars = [...pendingPick.msg].length
        const long = lines > PICK_LONG_LINES || chars > PICK_LONG_CHARS
        return (
        <div data-no-drag data-pending-pick style={{
          flex: '0 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6,
          padding: '8px 12px', borderBottom: '1px solid var(--border)', background: 'var(--overlay-subtle)',
          fontSize: 11, color: 'var(--fg)', lineHeight: 1.5,
        }}>
          <span style={{ color: 'var(--fg-muted)' }}>
            Note from Inspect{pendingPick.shot ? ', with a screenshot' : ''}. Nothing&nbsp;is sent until you choose where.
            {long && <span style={{ color: 'var(--fg)' }}>{` ${lines}\u00a0lines, ${chars} characters. The\u00a0buttons are after the last\u00a0line.`}</span>}
          </span>
          <div data-pending-pick-text style={{
            flexShrink: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
            fontFamily: 'var(--font-mono)', fontSize: 11, padding: '6px 8px',
            border: '1px solid var(--border)', borderRadius: 6, background: 'var(--bg-deep)',
          }}>{pendingPick.msg}</div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            {onDispatch && <button onClick={sendPendingPick} title="Send this note to the Console now" style={sendBtn}>→ Console</button>}
            <button onClick={clearPendingPick} style={{ ...retryBtn, marginRight: 0, marginLeft: 'auto', fontSize: 11, padding: '3px 9px', color: 'var(--fg-muted)' }}>Discard</button>
          </div>
        </div>
        )
      })()}

      {source === 'electron' && !electronLive ? (
        <div ref={frameWrapRef} style={{ flex: 1, minHeight: 0, overflow: 'auto', background: 'var(--bg-deep)' }}>
          <ElectronEmptyState state={electron} />
        </div>
      ) : pageUp ? (
        <div ref={frameWrapRef} style={{
          flex: 1, minHeight: 0, overflow: 'hidden', position: 'relative',
          // THE GUTTER'S OWN TONE. `#fff` used to be here and it is now on the stage, where it
          // belongs — it is the PAGE's backdrop (an app with a transparent body should sit on
          // white, not on the app's chrome). A white page in a white panel has no visible edge, so
          // a centred 375 would have looked like nothing happened. `--bg-deep` is the app field in
          // every palette, so the page reads as a device on a surface at all six. A token, never a
          // hex — and a background, so no colour-changing border on a radiused element.
          background: 'var(--bg-deep)',
        }}>
          {/* (If the frame renders blank — X-Frame-Options / CSP — the toolbar's open-in-browser button opens the
              app in a real browser; no need for a second button floating over the content.) */}

          {/* THE STAGE — see the derivation above. Absolutely positioned rather than centred by a
              flex parent, because the annotation layer needs it to be the containing block its
              percentages resolve against.
              OVERFLOW IS VISIBLE, deliberately: a pin's numbered badge is chrome centred ON the
              pin, so at the page's edge it should spill into the gutter rather than be sliced in
              half with empty space right beside it. Nothing else can spill — a scaled iframe's
              PAINT is exactly `stageW` wide however tall its layout box is — and the wrapper still
              clips at the panel edge, so the wide case is untouched either way. */}
          <div
            ref={stageRef}
            data-preview-stage
            style={electronLive ? {
              // The app window, fitted and centred; the stage is exactly the frame, so a note's
              // percentages and a window capture both refer to the app's own pixels.
              position: 'absolute', top: 0, left: Math.max(0, (box.w - electronFit.w) / 2),
              width: electronFit.w, height: electronFit.h, background: '#fff',
            } : {
              position: 'absolute', top: 0, left: fitting ? 0 : gutter,
              width: fitting ? '100%' : stageW, height: '100%',
              background: '#fff',
            }}
          >
          {electronLive
            ? <PreviewElectronCanvas width={electronFit.w} height={electronFit.h} scale={electronFit.scale} interactive={!annotating} />
            : fitting
            ? <iframe ref={frameRef} name={PREVIEW_FRAME_NAME} key={nonce} src={display ?? undefined} title="App preview" style={{ width: '100%', height: '100%', border: 'none' }} />
            : (
              <iframe
                ref={frameRef}
                name={PREVIEW_FRAME_NAME}
                key={nonce}
                src={display ?? undefined}
                title="App preview"
                style={{
                  width: preset, height: box.h / scale, border: 'none',
                  // `top left` INSIDE the stage: the stage is already the page's visible box, so
                  // the origin has nothing left to pin the page against — it just fills it.
                  transform: `scale(${scale})`, transformOrigin: 'top left',
                }}
              />
            )}

          {/* THE SCREENSHOT'S INPUT SHIELD: over the stage for the capture, so a click, hover or wheel
              cannot reach the page while it is shifted and unscaled. Transparent, so it is not in
              the image. */}
          {shooting && (
            <div
              data-screenshot-shield
              aria-hidden
              ref={(el) => el?.addEventListener('wheel', swallowWheel, { passive: false })}
              onMouseDown={(e) => e.preventDefault()}
              style={{ position: 'absolute', inset: 0, zIndex: 10, cursor: 'progress' }}
            />
          )}

          {/* THE LAYOUT GRID. Laid out in page px and scaled with the iframe. It sits outside the
              iframe, so it stays put while the page scrolls, and it never takes a click. Above
              the page, below the annotation layers. While the native view hosts the page, the
              overlay script draws the grid inside it instead. The dashed container edges are
              `1 / scale` px wide so they stay one screen pixel at a scaled preset. */}
          {gridLayout && !nativeHost && !capturing && gridLayout.cols.length > 0 && (
            <div aria-hidden style={{
              position: 'absolute', top: 0, left: 0, width: pageBox.w, height: pageBox.h, zIndex: 1,
              transform: `scale(${scale})`, transformOrigin: 'top left', pointerEvents: 'none',
            }}>
              {gridLayout.cols.map((c, i) => (
                <div key={i} style={{ position: 'absolute', top: 0, bottom: 0, left: c.left, width: c.width, background: gridColors!.fill }} />
              ))}
              {gridLayout.clamped && [gridLayout.containerLeft, gridLayout.containerLeft + gridLayout.containerW].map((x) => (
                <div key={`edge-${x}`} style={{ position: 'absolute', top: 0, bottom: 0, left: x, borderLeft: `${1 / scale}px dashed ${gridColors!.edge}` }} />
              ))}
            </div>
          )}

          {/* Annotation markers — numbered pins / boxes over the preview. Only shown while
              annotating: switching to Interact reveals the clean app (no leftover boxes). */}
          {annotating && !capturing && notesHere.map((a, i) => (
            <div
              key={a.id}
              data-annotation-pin={a.id}
              onClick={(e) => { e.stopPropagation(); openNote(a) }}
              title={`${a.note || `Note ${i + 1}`}${a.shot ? ' · has a screenshot' : ''}`}
              style={{
                position: 'absolute', zIndex: 3, left: `${a.xPct}%`, top: `${a.yPct}%`,
                pointerEvents: 'auto', cursor: 'pointer',
                ...(a.wPct != null ? { width: `${a.wPct}%`, height: `${a.hPct}%`, border: '2px solid var(--accent)', borderRadius: 4, background: 'color-mix(in srgb, var(--accent) 10%, transparent)' } : {}),
              }}
            >
              <span style={{
                position: 'absolute', top: -9, left: -9, width: 18, height: 18, borderRadius: '50%',
                background: 'var(--accent)', color: 'var(--fg-on-accent, #06210c)', display: 'grid', placeItems: 'center',
                fontSize: 10, fontWeight: 700, fontFamily: 'var(--font-mono)', boxShadow: '0 1px 4px rgba(0,0,0,0.4)',
              }}><span className="ink-centred" style={{ ['--track' as string]: '0px' }}>{i + 1}</span></span>
            </div>
          ))}

          {/* Interaction overlay — only while annotating; intercepts clicks to pin/box. */}
          {annotating && (
            <div
              ref={overlayRef}
              data-annotate-overlay
              onMouseDown={onOverlayDown}
              onMouseMove={onOverlayMove}
              onMouseUp={onOverlayUp}
              style={{ position: 'absolute', inset: 0, zIndex: 2, cursor: capturing ? 'progress' : 'crosshair', background: capturing ? 'transparent' : 'color-mix(in srgb, var(--accent) 4%, transparent)' }}
            >
              {rubber && (
                <div style={{ position: 'absolute', left: rubber.x, top: rubber.y, width: rubber.w, height: rubber.h, border: '1.5px dashed var(--accent)', background: 'color-mix(in srgb, var(--accent) 12%, transparent)', pointerEvents: 'none' }} />
              )}
            </div>
          )}

          {/* Note popover for the active draft (Enter saves, Esc cancels). */}
          {draft && !draftElsewhere && !capturing && (
            <NoteCard
              pin={{ x: (draft.xPct / 100) * drawnPage.w, y: (draft.yPct / 100) * drawnPage.h }}
              area={{ w: drawnPage.w, h: box.h }}
              actions={<>
              {/* Send THIS note straight to the Console — self-contained, same as the Inspect card. */}
              {onDispatch && (
                <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                  <button onClick={dispatchDraft} title="Send this note to the Console now" style={{ ...sendBtn, flex: 1, justifyContent: 'center' }}>→ Console</button>
                </div>
              )}
              <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                <button onClick={saveDraft} title="Keep this note in the punch-list without sending" style={{ ...retryBtn, marginRight: 0, fontSize: 11, padding: '3px 9px' }}>Save</button>
                {!draft.isNew && <button onClick={deleteDraft} style={{ ...retryBtn, marginRight: 0, fontSize: 11, padding: '3px 9px' }}>Delete</button>}
                <button onClick={cancelDraft} style={{ ...retryBtn, marginRight: 0, marginLeft: 'auto', fontSize: 11, padding: '3px 9px', color: 'var(--fg-muted)' }}>Cancel</button>
              </div>
              </>}
            >
              {/* Context this note will carry — device · page · pixel position — so it's visible
                  that annotate sends more than a coordinate. Mirrors composeMessage's header. */}
              <div style={{
                display: 'flex', alignItems: 'center', gap: 5, marginBottom: 6, fontFamily: 'var(--font-mono)',
                fontSize: 10, color: 'var(--fg-muted)', whiteSpace: 'nowrap', overflow: 'hidden',
              }}>
                <span style={{ color: 'var(--accent)', flexShrink: 0 }}>{deviceLabel}</span>
                <span style={{ opacity: 0.5, flexShrink: 0 }}>·</span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{draft.route || route}</span>
                {/* Against the PAGE's box, not the panel's. The percentages are page-relative now,
                    so `× box.w` would have quoted a coordinate off the end of a 375px page. */}
                {pageBox.w > 0 && (
                  <span style={{ marginLeft: 'auto', flexShrink: 0, opacity: 0.7 }}>
                    {draft.wPct != null
                      ? `${Math.round((draft.wPct / 100) * pageBox.w)}×${Math.round((draft.hPct! / 100) * pageBox.h)}px`
                      : `${Math.round((draft.xPct / 100) * pageBox.w)},${Math.round((draft.yPct / 100) * pageBox.h)}px`}
                  </span>
                )}
              </div>
              {/* The screenshot this note carries. Click for full size. */}
              {draft.shot && (
                <button
                  data-annotation-thumb
                  onClick={() => { void window.operator.previewShotImage?.(shotProj, draft.id).then((url) => { if (url) setEnlarged(url) }) }}
                  title="Screenshot sent with this note. Click to enlarge."
                  style={{
                    display: 'block', width: '100%', height: 84, marginBottom: 6, padding: 0, cursor: 'zoom-in', outline: 'none',
                    background: 'var(--overlay-subtle)', border: '1px solid var(--border)', borderRadius: 5, overflow: 'hidden',
                  }}
                >
                  {draft.thumb && <img src={draft.thumb} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />}
                </button>
              )}
              <textarea
                autoFocus={focusNoteRef.current === draft.id}
                // Taken once. The card is drawn again when the server comes back, and the keyboard may
                // be in the Console by then (Review #6427 F3).
                ref={(el) => { if (el && focusNoteRef.current === draft.id) focusNoteRef.current = null }}
                value={draft.note}
                onChange={(e) => setDraft({ ...draft, note: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveDraft() } if (e.key === 'Escape') cancelDraft() }}
                placeholder="What should change here?"
                rows={3}
                style={{ width: '100%', boxSizing: 'border-box', resize: 'none', fontFamily: 'var(--font-body)', fontSize: 12, background: 'var(--overlay-subtle)', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 6, padding: '6px 8px', outline: 'none' }}
              />
            </NoteCard>
          )}
          </div>
        </div>
      ) : (
        <Centered title={
          pick.foreignServer && !pick.url
            ? 'No server for this lane yet'
            : reach === 'checking' ? 'Looking for this lane’s app…' : 'No app running for this lane'
        }>
          {/* IT NAMES WHAT IT IS REFUSING TO SHOW. Something answers on the reserved port but
              cannot be attributed to this lane — a stale dev server from a previous run, a
              sibling sharing the reservation (`allocPort` shares one port per cwd on purpose),
              or another lane that got there first. Showing it would be showing a stranger's app
              as this lane's, which is the whole bug; showing a blank pane instead would read as
              the feature being broken. So it says which, and offers the escape hatch. */}
          {pick.foreignServer && !pick.url && (
            <>
              {portOf(url)
                ? `Operator reserved :${portOf(url)} for this lane, but nothing it started is answering there.`
                : 'Operator didn’t reserve a port for this lane.'}
              <span style={{ display: 'block', marginTop: 10, color: WARN_INK, lineHeight: 1.6 }}>
                ⚠ Something else is answering on :{pick.foreignServer.port} — {evidenceLabel(pick.foreignServer).replace(/^⚠ /, '')}.
                It isn’t shown here, because it isn’t this lane’s app.
              </span>
              <span style={{ display: 'block', marginTop: 12 }}>
                <button onClick={() => setNonce((n) => n + 1)} style={retryBtn}>Retry</button>
                <button onClick={() => setEditing(true)} style={retryBtn}>Other port or URL…</button>
                <button onClick={scan} disabled={scanning} style={retryBtn}>{scanning ? 'Scanning…' : 'Scan localhost'}</button>
              </span>
              {/* The escape hatch, and deliberately the quietest thing on the screen: sometimes
                  two lanes really are looking at one server and the user knows it. It PINS, so
                  the choice is explicit and durable — never decided on their behalf. */}
              <span style={{ display: 'block', marginTop: 8 }}>
                <button
                  onClick={() => commitOverride(String(pick.foreignServer!.port))}
                  style={{ ...retryBtn, marginRight: 0, color: 'var(--fg-muted)', borderColor: 'var(--border)' }}
                >Show :{pick.foreignServer.port} anyway</button>
              </span>
            </>
          )}
          {reach === 'down' && !(pick.foreignServer && !pick.url) && (
            <>
              {/* During a visit the address asked for is the visit's, not the lane's pin. */}
              {liveVisit && host
                ? `Nothing is answering at ${host}.`
                : override
                ? `Nothing is answering at ${override}.`
                : host
                  ? `This lane hasn’t started a server on ${host}. If\u00a0its app runs on a different port, set it or scan for it.`
                  : 'This lane hasn’t started a dev server. If\u00a0you have one running elsewhere, set its port or scan for it.'}
              <span style={{ display: 'block', marginTop: 12 }}>
                <button onClick={() => setNonce((n) => n + 1)} style={retryBtn}>Retry</button>
                <button onClick={() => setEditing(true)} style={retryBtn}>Set port…</button>
                <button onClick={scan} disabled={scanning} style={retryBtn}>{scanning ? 'Scanning…' : 'Scan for a server'}</button>
              </span>
              {found.length > 0 && (
                <span style={{ display: 'block', marginTop: 12 }}>
                  <span style={{ display: 'block', fontSize: 10, color: 'var(--fg-muted)', marginBottom: 6 }}>
                    Found {found.length === 1 ? 'a server' : 'servers'} — pick one to preview:
                  </span>
                  <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 6, justifyContent: 'center' }}>
                    {found.map((p) => (
                      <button key={p} onClick={() => commitOverride(String(p))} style={{ ...retryBtn, marginRight: 0, color: 'var(--accent)', borderColor: 'var(--accent)' }}>
                        localhost:{p}
                      </button>
                    ))}
                  </span>
                </span>
              )}
            </>
          )}
        </Centered>
      )}
      {inspecting && editState?.active && (
        <PreviewEditPanel
          state={editState}
          send={editSend}
          onCapture={captureEdit}
          onDispatch={onDispatch}
        />
      )}
    </div>
  )
}

function Centered({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div style={{
      height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      gap: 8, padding: 24, textAlign: 'center', fontFamily: "var(--font-body)",
    }}>
      <span style={{ fontSize: 12, color: 'var(--fg)' }}>{title}</span>
      {children && (
        <span style={{ fontSize: 11, color: 'var(--fg-muted)', maxWidth: 320, lineHeight: 1.5 }}>
          {children}
        </span>
      )}
    </div>
  )
}

const previewBtn: React.CSSProperties = {
  width: 22, height: 22, flexShrink: 0, padding: 0, lineHeight: 1,
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  fontSize: 13, cursor: 'pointer', outline: 'none',
  color: 'var(--fg-muted)', background: 'var(--btn-bg)',
  border: '1px solid var(--border)', borderRadius: 5,
}
const retryBtn: React.CSSProperties = {
  marginTop: 0, marginRight: 8, fontFamily: "var(--font-body)", fontSize: 11, cursor: 'pointer', outline: 'none',
  padding: '3px 10px', borderRadius: 6, border: '1px solid var(--border)',
  background: 'var(--btn-bg)', color: 'var(--fg)',
}
// The send button inside the annotation card (→ Console).
const sendBtn: React.CSSProperties = {
  flexShrink: 0, height: 24, padding: '0 8px', display: 'flex', alignItems: 'center',
  fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, cursor: 'pointer',
  outline: 'none', borderRadius: 5, background: 'transparent', color: 'var(--accent)',
  border: '1px solid color-mix(in srgb, var(--accent) 45%, var(--border))',
}

/** The bar's icon buttons. Transparent, hairline-free, and they signal disabled state by INK
 *  alone — a `disabled` attribute or a half-opacity button is the greyed chrome the house rule
 *  refuses. */
/** The roster's warning ink — `--color-warning` at 50% into `--fg`. The raw token measured
 *  1.86–3.05:1 as small text on the light palettes, which is why every warn label in this app
 *  uses the mix and not the token. */
const WARN_INK = 'color-mix(in srgb, var(--color-warning) 50%, var(--fg))'

const linkBtn: React.CSSProperties = {
  background: 'none', border: 'none', outline: 'none', cursor: 'pointer',
  font: 'inherit', padding: 0, flexShrink: 0,
}

const pickerRow: React.CSSProperties = {
  display: 'flex', alignItems: 'baseline', gap: 8, width: '100%', textAlign: 'left',
  padding: '6px 10px', background: 'transparent', border: 'none',
  borderBottom: '1px solid var(--border)', cursor: 'pointer', outline: 'none',
}
const pickerAction: React.CSSProperties = {
  display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px',
  background: 'transparent', border: 'none', borderBottom: '1px solid var(--border)',
  color: 'var(--accent)', fontSize: 11, fontFamily: 'inherit', cursor: 'pointer', outline: 'none',
}

const navBtn: React.CSSProperties = {
  width: 18, height: 18, display: 'grid', placeItems: 'center', flexShrink: 0,
  background: 'transparent', border: 'none', borderRadius: 4, padding: 0,
  color: 'var(--fg-muted)', fontSize: 10, cursor: 'pointer', outline: 'none',
}


/** A text control of the tools row (`View`, `Grid`, `Redlines`). */
const overlayBtn: React.CSSProperties = {
  fontFamily: 'var(--font-body)', fontSize: 10, fontWeight: 600,
  padding: '2px 6px', borderRadius: 4, border: 'none', cursor: 'pointer', outline: 'none',
  background: 'transparent',
}

/** One band of the bar: the address row, or the tools row. */
const barRow: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 6, minWidth: 0,
  height: PANEL_SUBHEAD_H, padding: '0 8px 0 12px', boxSizing: 'border-box',
}
/** A cluster inside the tools row. Band-high, so a line the row wraps to is as tall as the rest. */
const toolGroup: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 1, height: PANEL_SUBHEAD_H, flexShrink: 0,
}

/** Resolve a colour token to channels for the screenshot outline, which is drawn in main. */
function cssRgb(token: string): { r: number; g: number; b: number } | undefined {
  try {
    const probe = document.createElement('span')
    probe.style.color = `var(${token})`
    document.body.appendChild(probe)
    const c = getComputedStyle(probe).color
    probe.remove()
    return parseRgb(c)
  } catch { return undefined }
}

/** Bounds the screenshot's save (stitch, PNG, clipboard, file), so the button comes back after a
 *  stall. Generous, so a slow encode of the largest image the size cap allows is not cut off. Not
 *  measured. */
const SAVE_TIMEOUT_MS = 20_000

/** Resolve after `n` animation frames, so a state change has painted before a capture. */
function nextFrames(n: number): Promise<void> {
  return new Promise((resolve) => {
    const step = (left: number) => (left <= 0 ? resolve() : requestAnimationFrame(() => step(left - 1)))
    step(n)
  })
}
