import type { IBuffer, Terminal } from '@xterm/xterm'
import type { LaneCapturePane, LaneCaptureBuffer, LaneCaptureResult } from '../../shared/types'
import { getPane } from './terminal-registry'

// The renderer's half of "Capture lane output…" (main's is electron/src/main/lane-capture.ts): what xterm
// holds for a lane right now. READ ONLY, and in one synchronous pass, so no output is parsed between the
// first row and the last: no write, resize, scroll, focus or flush of the output a hidden pane is holding.

/** The first two columns of each line in the text files. */
export const ROW_MARK = '  '
export const WRAPPED_MARK = '~ '

function readBuffer(buf: IBuffer): LaneCaptureBuffer {
  const lines: string[] = []
  for (let y = 0; y < buf.length; y++) {
    const row = buf.getLine(y)
    lines.push((row?.isWrapped ? WRAPPED_MARK : ROW_MARK) + (row?.translateToString(true) ?? ''))
  }
  return { length: buf.length, ybase: buf.baseY, ydisp: buf.viewportY, text: lines.length ? lines.join('\n') + '\n' : '' }
}

export function readPane(term: Terminal, state: { active: boolean; heldOutput: string }): LaneCapturePane {
  return {
    cols: term.cols,
    rows: term.rows,
    scrollback: term.options.scrollback ?? null,
    bufferType: term.buffer.active.type,
    active: state.active,
    heldOutput: state.heldOutput,
    buffers: { normal: readBuffer(term.buffer.normal), alternate: readBuffer(term.buffer.alternate) },
  }
}

/** Capture a lane. A lane suspended while the app runs still has its pane, but main has dropped its bytes
 *  (`rawOutputGone`). Null when there is neither: a lane restored as suspended after a restart. */
export async function captureLane(terminalId: string, lane: string): Promise<LaneCaptureResult | null> {
  const pane = getPane(terminalId)
  const read = pane ? readPane(pane.term, { active: pane.isActive(), heldOutput: pane.heldOutput() }) : null
  return (await window.operator.captureLaneOutput?.({ terminalId, lane, pane: read })) ?? null
}
