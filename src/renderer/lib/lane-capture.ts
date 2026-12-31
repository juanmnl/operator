import type { IBuffer, Terminal } from '@xterm/xterm'
import type { LaneCapturePane, LaneCaptureBuffer, LaneCaptureResult } from '../../shared/types'
import { getPane } from './terminal-registry'

// The renderer's half of "Capture lane output" (main's is electron/src/main/lane-capture.ts): what xterm
// holds for a lane right now. READ ONLY, and in one synchronous pass, so no output is parsed between the
// first row and the last: no write, resize, scroll, focus or flush of the output a hidden pane is holding.
//
// The pass starts when xterm has parsed what it already has. It parses in slices, so rows printed just before
// would otherwise look missing, which is the defect a capture is made to find.

/** The first two columns of each line in the text files. */
export const ROW_MARK = '  '
export const WRAPPED_MARK = '~ '

/** How long a capture waits for xterm to finish parsing. */
export const PARSE_WAIT_MS = 2000

/** What xterm has been given and not parsed yet, or null when this xterm does not say (a private field, so
 *  lane-capture.test.ts checks that it is there). */
export function unparsedChars(term: Terminal): number | null {
  const n = (term as unknown as { _core?: { _writeBuffer?: { _pendingData?: unknown } } })._core?._writeBuffer?._pendingData
  return typeof n === 'number' ? n : null
}

/** Resolves when nothing is left to parse, or after `ms`: a lane that prints faster than xterm parses never
 *  gets there. Resolves inside xterm's own event, so nothing newer is queued before the caller reads. */
function parsed(term: Terminal, ms: number): Promise<void> {
  if (!unparsedChars(term)) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); sub.dispose(); resolve() }
    const timer = setTimeout(done, ms)
    const sub = term.onWriteParsed(() => { if (!unparsedChars(term)) done() })
  })
}

function readBuffer(buf: IBuffer): LaneCaptureBuffer {
  const lines: string[] = []
  for (let y = 0; y < buf.length; y++) {
    const row = buf.getLine(y)
    lines.push((row?.isWrapped ? WRAPPED_MARK : ROW_MARK) + (row?.translateToString(true) ?? ''))
  }
  return { length: buf.length, ybase: buf.baseY, ydisp: buf.viewportY, text: lines.length ? lines.join('\n') + '\n' : '' }
}

export function readPane(term: Terminal, state: { active: boolean; heldOutput: string }): LaneCapturePane {
  const b = term.buffer.active
  const box = term.element?.parentElement
  return {
    readAt: new Date().toISOString(),
    unparsedChars: unparsedChars(term),
    cols: term.cols,
    rows: term.rows,
    scrollback: term.options.scrollback ?? null,
    bufferType: b.type,
    atBottom: b.viewportY === b.baseY,
    mouseTracking: term.modes.mouseTrackingMode,
    sizePx: box ? { width: box.offsetWidth, height: box.offsetHeight } : null,
    active: state.active,
    heldOutput: state.heldOutput,
    buffers: { normal: readBuffer(term.buffer.normal), alternate: readBuffer(term.buffer.alternate) },
  }
}

/** Capture a lane. A lane suspended while the app runs still has its pane, but main has dropped its bytes
 *  (`rawOutputGone`). Null when there is neither: a lane restored as suspended after a restart.
 *  'closed' when the lane was closed during the wait and main has nothing left either.
 *  `unparsed` is above 0 when the lane was still printing and its newest rows are only in history.bin. */
export async function captureLane(terminalId: string, lane: string, waitMs = PARSE_WAIT_MS): Promise<LaneCaptureResult & { unparsed: number } | 'closed' | null> {
  const before = getPane(terminalId)
  if (before) await parsed(before.term, waitMs)
  const pane = getPane(terminalId) // closed meanwhile, or not
  const read = pane ? readPane(pane.term, { active: pane.isActive(), heldOutput: pane.heldOutput() }) : null
  const result = await window.operator.captureLaneOutput?.({ terminalId, lane, pane: read })
  if (!result) return before && !pane ? 'closed' : null
  return { ...result, unparsed: read?.unparsedChars ?? 0 }
}
