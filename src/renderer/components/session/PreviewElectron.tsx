import { useCallback, useEffect, useRef, useState } from 'react'
import type { CdpTarget } from '../../../shared/types'
import { cdpButton, cdpModifiers, electronPhase, keyInput, toPage, windowName, windowSizeText, type ElectronPhase, type ElectronWindowState } from '../../lib/preview-electron'
import { CONTROL_OFF_INK } from '../../lib/preview-toolbar'
import { ToolbarIcon } from '../ToolbarIcon'
import type { PreviewMenuItem } from './PreviewMenu'

// Preview's "Electron app" source: a lane's running Electron app, shown and driven over Chrome
// DevTools Protocol (electron/src/main/preview-cdp.ts). The toolbar controls, the hook that owns the
// attach state, and the canvas the frames are drawn into. AppPreviewPanel places them.

/** The window each lane last had attached, for this run of Operator: coming back to a lane attaches
 *  it again if the app still has it, and a lost connection can name it. Not stored: a window's id
 *  is new each time the app starts. */
const lastWindow = new Map<string, { id: string; name: string }>()
/** For the tests. */
export function forgetElectronWindows(): void { lastWindow.clear() }

/** An attach with no answer after `slowMs` offers Retry. An object, so a test can shorten it. */
export const electronTiming = { slowMs: 8000 }

export interface PreviewElectronState extends ElectronWindowState {
  /** The attached window's CSS viewport, from its frames. */
  css: { w: number; h: number }
  attach: (targetId: string) => void
  detach: () => void
  /** Read the app's windows again now, drop the error, and attach as on arrival: the window this
   *  lane last had if the app still has it, else its only window. With several windows and none
   *  of them the last one, the user chooses. */
  retry: () => void
  /** Reload the attached window's page. Does nothing with no window attached. */
  reload: () => void
}

/** Polls the lane's app windows while `enabled`, and owns which one is attached. */
export function usePreviewElectron(terminalId: string | undefined, enabled: boolean): PreviewElectronState {
  // The lane all of the below was read for. The panel is not remounted when the lane changes, and
  // the source is remembered per lane, so the next lane must not start with this one's window.
  const [lane, setLane] = useState(terminalId)
  /** Counts attaches and detaches, as main does: only the last attach's result is this panel's. */
  const askedRef = useRef(0)
  /** The window whose attach has no answer yet. The list of windows is read again meanwhile, and asking for
   *  the same window once more would end the attach under way: one slower than the reads never finished. */
  const pendingRef = useRef<string | null>(null)
  const [port, setPort] = useState<number | null>(null)
  const [answered, setAnswered] = useState(false)
  const [targets, setTargets] = useState<CdpTarget[]>([])
  const [attachedId, setAttachedId] = useState<string | null>(null)
  /** `pendingRef` for the screen: the window being attached, and whether that has taken long. */
  const [attachingId, setAttachingId] = useState<string | null>(null)
  const [slow, setSlow] = useState(false)
  /** A retry is reading the windows again. */
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [css, setCss] = useState({ w: 0, h: 0 })
  const pending = (id: string | null) => { pendingRef.current = id; setAttachingId(id); setSlow(false) }
  useEffect(() => {
    if (!attachingId) return
    const t = window.setTimeout(() => setSlow(true), electronTiming.slowMs)
    return () => clearTimeout(t)
  }, [attachingId])
  const terminalRef = useRef(terminalId)
  terminalRef.current = terminalId

  // Whether this lane has a port at all decides whether the source is offered, so it is asked for
  // whatever `enabled` says; the windows are polled only while the source is chosen.
  useEffect(() => {
    setLane(terminalId); setPort(null); setTargets([]); setAnswered(false)
    if (!terminalId || !window.operator.previewCdpTargets) { setAnswered(true); return }
    let stopped = false
    const poll = () => {
      window.operator.previewCdpTargets!(terminalId)
        .then((r) => { if (!stopped) { setPort(r.port); setTargets(r.targets); setAnswered(true) } })
        .catch(() => { if (!stopped) setAnswered(true) /* no answer is no windows */ })
    }
    poll()
    const t = window.setInterval(poll, enabled ? 2000 : 10000)
    return () => { stopped = true; clearInterval(t) }
  }, [terminalId, enabled])

  useEffect(() => {
    const unsubFrame = window.operator.onPreviewCdpFrame?.((f) => {
      setCss((prev) => (prev.w === f.cssWidth && prev.h === f.cssHeight ? prev : { w: f.cssWidth, h: f.cssHeight }))
    })
    const unsubGone = window.operator.onPreviewCdpDetached?.((reason) => {
      setAttachedId(null)
      // `detached` is this panel's own detach (the source or the lane changed), not a lost app. Shown
      // as an error it also kept the window from being attached again on the way back.
      if (reason !== 'switching' && reason !== 'detached') setError(`Disconnected: ${reason}.`)
    })
    return () => { unsubFrame?.(); unsubGone?.() }
  }, [])

  const attach = useCallback((targetId: string) => {
    if (!terminalId || !window.operator.previewCdpAttach) return
    setError(null)
    // A window chosen while Retry is still reading the app's windows: that reading's answer is no
    // longer taken, so it is ended here, or the row kept saying "Looking for the app…" (Review #6494 P5).
    setChecking(false)
    const mine = ++askedRef.current
    pending(targetId)
    void window.operator.previewCdpAttach(terminalId, targetId).catch((e) => ({ ok: false as const, error: String(e) })).then((r) => {
      // The lane was left, or another window was chosen: main has dropped this one already.
      if (mine !== askedRef.current) return
      pending(null)
      if (r.ok) setAttachedId(targetId)
      else { setAttachedId(null); setError(r.error) }
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminalId])

  const retry = useCallback(() => {
    if (!terminalId || !window.operator.previewCdpTargets) return
    // An attach still under way is given up, and main is told: its answer is no longer read here, so
    // left alone it could succeed later and leave main attached to a window this panel does not
    // show. Inspect and Redlines then went to the app after the web source was chosen (Review #6494 P4).
    askedRef.current++
    pending(null)
    window.operator.previewCdpDetach?.()
    setChecking(true)
    const mine = askedRef.current
    const done = (r: { port: number | null; targets: CdpTarget[] } | null) => {
      if (terminalRef.current !== terminalId || mine !== askedRef.current) return
      if (r) { setPort(r.port); setTargets(r.targets) } else setTargets([])
      setAnswered(true); setAttachedId(null); setError(null); setChecking(false)
    }
    window.operator.previewCdpTargets(terminalId).then(done, () => done(null))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminalId])

  const detach = useCallback(() => {
    askedRef.current++
    pending(null)
    window.operator.previewCdpDetach?.()
    setAttachedId(null)
    setCss({ w: 0, h: 0 })
  }, [])

  // Leaving the source, or the lane, lets go of the app: the attached window, and one whose attach
  // is still under way, at once and not when it answers.
  useEffect(() => { if (!enabled && (attachedId || pendingRef.current)) detach() }, [enabled, attachedId, detach])
  useEffect(() => {
    setAttachedId(null); setError(null); setCss({ w: 0, h: 0 }); setAttachingId(null); setSlow(false); setChecking(false)
    return () => { askedRef.current++; pendingRef.current = null; window.operator.previewCdpDetach?.() }
  }, [terminalId])

  // The window a lane has attached is the one it comes back to.
  useEffect(() => {
    if (!terminalId || lane !== terminalId || !attachedId) return
    const t = targets.find((x) => x.id === attachedId)
    if (t) lastWindow.set(terminalId, { id: t.id, name: windowName(t) })
  }, [terminalId, lane, attachedId, targets])

  // A window that closed is no longer attachable. With nothing attached, nothing being attached and no
  // error, the lane's last window is attached if the app still has it, else its only window. An error
  // stays until Retry, so a window that refuses is not asked for every two seconds.
  useEffect(() => {
    if (!enabled || !port || lane !== terminalId || checking) return
    if (attachedId && !targets.some((t) => t.id === attachedId)) { setAttachedId(null); return }
    if (attachedId || error || pendingRef.current) return
    const last = terminalId ? lastWindow.get(terminalId)?.id : undefined
    const next = targets.find((t) => t.id === last) ?? (targets.length === 1 ? targets[0] : null)
    if (next) attach(next.id)
  }, [enabled, port, targets, attachedId, error, attach, lane, terminalId, checking])

  // Named by the window that is shown: main refuses any other, so a press that lands after the lane
  // or the window changed reloads nothing.
  const reload = useCallback(() => {
    if (terminalId && attachedId) void window.operator.previewCdpReload?.(terminalId, attachedId)
  }, [terminalId, attachedId])
  const base = { attach, detach, retry, reload }
  if (lane !== terminalId) return { ...base, port: null, answered: false, checking: false, targets: [], attachedId: null, attachingId: null, slow: false, error: null, lastName: null, css: { w: 0, h: 0 } }
  return { ...base, port, answered, checking, targets, attachedId, attachingId, slow, error, lastName: (terminalId && lastWindow.get(terminalId)?.name) || null, css }
}

const segBtn = (on: boolean): React.CSSProperties => ({
  height: 20, padding: '0 var(--sp-4)', border: 'none', borderRadius: 5, cursor: 'pointer', outline: 'none',
  fontFamily: 'var(--font-body)', fontSize: 'var(--text-xs)', fontWeight: 600, whiteSpace: 'nowrap',
  background: on ? 'var(--overlay-subtle)' : 'transparent', color: on ? 'var(--accent)' : CONTROL_OFF_INK,
})

/** Web dev server or Electron app. Shown only for a lane with a CDP port. `short`: the labels
 *  `Web | App`, for a bar with no room for `Electron app`. */
export function ElectronSourceControls({ state, source, onSource, short = false }: {
  state: Pick<PreviewElectronState, 'port'>
  source: 'web' | 'electron'
  onSource: (s: 'web' | 'electron') => void
  short?: boolean
}) {
  if (state.port == null) return null
  return (
    <span data-preview-source role="group" aria-label="Source" style={{ display: 'inline-flex', flexShrink: 0, border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: 1 }}>
      <button className="preview-ctl" aria-pressed={source === 'web'} onClick={() => onSource('web')} style={segBtn(source === 'web')} title="The lane's web dev server">Web</button>
      <button className="preview-ctl" aria-pressed={source === 'electron'} onClick={() => onSource('electron')} style={segBtn(source === 'electron')}
              title={`The lane's running Electron app, on debugging port ${state.port}`}>{short ? 'App' : 'Electron app'}</button>
    </span>
  )
}

const DOT: Record<ElectronPhase['kind'], string> = {
  looking: 'var(--fg-muted)', attaching: 'var(--fg-muted)', choose: 'var(--fg-muted)',
  attached: 'var(--color-success)', error: 'var(--color-error)', none: 'var(--color-error)',
}

/** What the chip says in each state. */
export function electronChipText(phase: ElectronPhase, port: number | null): string {
  switch (phase.kind) {
    case 'looking': return 'Looking for the app…'
    case 'attaching': return `Attaching to ${phase.name}…`
    case 'attached': return phase.name
    case 'error': return 'Disconnected'
    case 'choose': return 'Choose a window'
    case 'none': return `No app on :${port ?? ''}`
  }
}

/** THE ELECTRON SOURCE'S PLACE IN THE ADDRESS ROW, where the web source has its server chip and its
 *  path: the window's name and size, and the state when no window is attached. It is a button only
 *  when the app has more than one window, and then it opens the window picker. `Retry` stands beside
 *  it after a lost connection or a refused attach, because the page area, which also offers it, can
 *  be scrolled or covered. */
export function ElectronWindowChip({ state, pickerOpen, onPicker, chipRef }: {
  state: PreviewElectronState
  pickerOpen: boolean
  onPicker: () => void
  chipRef: React.RefObject<HTMLButtonElement | null>
}) {
  const phase = electronPhase(state)
  const several = state.targets.length > 1
  const size = phase.kind === 'attached' ? windowSizeText(state.css) : ''
  const text = electronChipText(phase, state.port)
  const inner = (
    <>
      <span data-electron-dot={phase.kind} style={{ width: 6, height: 6, borderRadius: '50%', flexShrink: 0, background: DOT[phase.kind] }} />
      <span data-electron-chip-name style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{text}</span>
      {/* The size is never the part that is cut. */}
      {size && <span data-electron-chip-size style={{ flexShrink: 0, color: 'var(--fg-muted)', fontVariantNumeric: 'tabular-nums' }}>· {size}</span>}
      {several && <span style={{ marginLeft: 'auto', display: 'flex', flexShrink: 0, color: 'var(--fg-muted)' }}><ToolbarIcon name={pickerOpen ? 'caret-up' : 'caret-down'} /></span>}
    </>
  )
  const box: React.CSSProperties = {
    flex: '1 1 0', minWidth: 0, height: 22, boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: 5,
    fontFamily: 'var(--font-mono)', fontSize: 'var(--text-sm)', whiteSpace: 'nowrap', textAlign: 'left',
    color: phase.kind === 'choose' ? 'var(--accent)' : 'var(--fg)', background: 'transparent',
    border: '1px solid var(--border)', borderRadius: 5, padding: '0 7px', outline: 'none',
  }
  return (
    <>
      {several
        ? (
          <button ref={chipRef} className="preview-ctl" data-electron-chip={phase.kind} aria-haspopup="menu" aria-expanded={pickerOpen}
                  onClick={onPicker} title="Which window of the app" style={{ ...box, cursor: 'pointer' }}>{inner}</button>
        )
        : <span data-electron-chip={phase.kind} title={size ? `${text} · ${size}` : text} style={box}>{inner}</span>}
      {(phase.kind === 'error' || (phase.kind === 'attaching' && phase.slow)) && (
        <button className="preview-ctl" data-electron-retry="bar" onClick={state.retry} style={{
          flexShrink: 0, height: 22, boxSizing: 'border-box', padding: '0 var(--sp-4)', border: '1px solid var(--border)', borderRadius: 5,
          background: 'transparent', color: 'var(--fg)', fontFamily: 'var(--font-body)', fontSize: 'var(--text-xs)', fontWeight: 600, cursor: 'pointer', outline: 'none',
        }}>Retry</button>
      )}
    </>
  )
}

/** The window picker's items, for PreviewMenu. */
export function electronWindowItems(state: PreviewElectronState): PreviewMenuItem[] {
  return [
    { kind: 'heading', label: 'Windows of this app' },
    ...state.targets.map((t): PreviewMenuItem => ({
      kind: 'item', id: t.id, label: windowName(t), icon: 'window', checked: t.id === state.attachedId,
      detail: t.id === state.attachedId ? windowSizeText(state.css) || undefined : undefined,
      onChoose: () => { if (t.id !== state.attachedId) state.attach(t.id) },
    })),
  ]
}

const emptyBtn: React.CSSProperties = {
  height: 22, boxSizing: 'border-box', padding: '0 var(--sp-4)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)',
  background: 'var(--btn-bg)', color: 'var(--fg)', fontFamily: 'var(--font-body)', fontSize: 'var(--text-sm)', cursor: 'pointer', outline: 'none',
  maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
}

/** A refusal or a lost connection as a sentence: main's reasons are short codes or raw errors. */
function reasonSentence(reason: string): string {
  const r = reason.replace(/^Disconnected:\s*/, '').replace(/\.$/, '').trim()
  if (!r) return 'The connection to the app was lost.'
  if (/target[_ ]closed|closed/i.test(r)) return 'The window was closed, or the app\u00a0quit.'
  return `The app\u2019s answer: ${r}.`
}

/** Shown in the page area while the Electron source is chosen and no window is attached. One state at
 *  a time (lib/preview-electron `electronPhase`): an attach under way never reads as "no app". */
export function ElectronEmptyState({ state }: { state: PreviewElectronState }) {
  const port = state.port
  // Not answered yet: a lane that opens on this source has nothing to say until its port is known.
  if (port == null) return null
  const phase = electronPhase(state)
  if (phase.kind === 'attached') return null
  const retry = <button className="preview-ctl" data-electron-retry="page" onClick={state.retry} style={emptyBtn}>Retry</button>
  const title = phase.kind === 'looking' ? 'Looking for this lane\u2019s\u00a0app…'
    : phase.kind === 'attaching' ? `Attaching to ${phase.name}…`
    : phase.kind === 'error' ? (phase.name ? `Disconnected from ${phase.name}` : 'Could not attach to the\u00a0app')
    : phase.kind === 'choose' ? `This app has ${phase.count} windows`
    : `No Electron app is answering on port\u00a0${port}`
  return (
    <div data-electron-empty={phase.kind} style={{
      minHeight: '100%', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      gap: 'var(--sp-4)', padding: 'var(--sp-7) var(--sp-6)', textAlign: 'center', fontFamily: 'var(--font-body)',
      fontSize: 'var(--text-sm)', lineHeight: 1.6, color: 'var(--fg-muted)',
    }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fg)' }}>{title}</span>
      {phase.kind === 'attaching' && phase.slow && <><span>This is taking longer than{'\u00a0'}usual.</span>{retry}</>}
      {phase.kind === 'error' && <><span style={{ maxWidth: 360 }}>{reasonSentence(phase.reason)}</span>{retry}</>}
      {phase.kind === 'choose' && (
        <>
          <span>Choose the one to{'\u00a0'}show.</span>
          <span style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 'var(--sp-3)', maxWidth: '100%' }}>
            {state.targets.map((t) => (
              <button key={t.id} className="preview-ctl" data-electron-window={t.id} onClick={() => state.attach(t.id)} style={emptyBtn}>{windowName(t)}</button>
            ))}
          </span>
        </>
      )}
      {phase.kind === 'none' && (
        <>
          <span style={{ maxWidth: 420 }}>
            Start the app with remote debugging on that port. In its main process, before <code style={{ fontFamily: 'var(--font-mono)' }}>app</code> is ready:
          </span>
          <pre style={{ margin: 0, maxWidth: '100%', boxSizing: 'border-box', padding: 'var(--sp-4) 10px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', fontFamily: 'var(--font-mono)', fontSize: 'var(--text-sm)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', textAlign: 'left', color: 'var(--fg)' }}>
            {"if (process.env.OPERATOR_CDP_PORT) app.commandLine.appendSwitch('remote-debugging-port', process.env.OPERATOR_CDP_PORT)"}
          </pre>
          <span style={{ maxWidth: 420 }}>
            Or run Electron with <code style={{ fontFamily: 'var(--font-mono)' }}>--remote-debugging-port={port}</code>.
            The lane's agent was told the same{'\u00a0'}thing.
          </span>
          {retry}
        </>
      )}
    </div>
  )
}

/** The attached window's frames, drawn at their device pixels and shown at `width`×`height`, with
 *  mouse, wheel and keys forwarded in the page's CSS px. */
export function PreviewElectronCanvas({ width, height, scale, interactive }: {
  width: number
  height: number
  scale: number
  /** False while Annotate owns the pointer (its layer sits above and takes the clicks anyway). */
  interactive: boolean
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let latest = 0
    return window.operator.onPreviewCdpFrame?.((f) => {
      const seq = ++latest
      const img = new Image()
      img.onload = () => {
        const c = canvasRef.current
        if (!c || seq !== latest) return
        if (c.width !== img.naturalWidth || c.height !== img.naturalHeight) { c.width = img.naturalWidth; c.height = img.naturalHeight }
        c.getContext('2d')?.drawImage(img, 0, 0)
      }
      img.src = `data:image/jpeg;base64,${f.data}`
    })
  }, [])

  const send = window.operator.previewCdpInput
  const at = (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect()
    return toPage(e.clientX - r.left, e.clientY - r.top, scale)
  }
  const mouse = (type: 'mousePressed' | 'mouseReleased' | 'mouseMoved') => (e: React.MouseEvent) => {
    if (!interactive || !send) return
    if (type === 'mousePressed') canvasRef.current?.focus()
    const p = at(e)
    send({ kind: 'mouse', type, x: p.x, y: p.y, button: type === 'mouseMoved' ? 'none' : cdpButton(e.button), clickCount: type === 'mouseMoved' ? 0 : e.detail || 1, modifiers: cdpModifiers(e) })
  }
  return (
    <canvas
      ref={canvasRef}
      tabIndex={0}
      aria-label="Electron app preview"
      onMouseDown={mouse('mousePressed')}
      onMouseUp={mouse('mouseReleased')}
      onMouseMove={mouse('mouseMoved')}
      onContextMenu={(e) => e.preventDefault()}
      onWheel={(e) => {
        if (!interactive || !send) return
        const p = at(e)
        send({ kind: 'wheel', x: p.x, y: p.y, deltaX: e.deltaX, deltaY: e.deltaY, modifiers: cdpModifiers(e) })
      }}
      onKeyDown={(e) => {
        // ⌘ combinations stay Operator's (⌘K, ⌘E, ⌘'), as they do while a web preview has focus.
        if (!interactive || !send || e.metaKey) return
        e.preventDefault()
        send(keyInput(e, 'keyDown'))
      }}
      onKeyUp={(e) => {
        if (!interactive || !send || e.metaKey) return
        e.preventDefault()
        send(keyInput(e, 'keyUp'))
      }}
      style={{ display: 'block', width, height, outline: 'none', cursor: 'default' }}
    />
  )
}
