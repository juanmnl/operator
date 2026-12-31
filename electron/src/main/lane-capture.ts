// LANE OUTPUT CAPTURE: one folder with what a lane's terminal held at one moment, for finding out why
// rows are missing from its scrollback (dev/results/terminal-rows-replaced-and-scrollback-2026-12-30.md).
//
// IT ONLY READS THE LANE. The renderer passes the buffer it read from xterm, and the bytes come from the
// history main keeps. Nothing here writes to the pty, resizes it, or flushes output that is waiting to be
// sent: each of those changes the state being captured.
//
// THE FILES ARE PRIVATE. They hold everything the lane printed, so the folder is 0700 and each file 0600,
// and nothing here sends them anywhere.
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { operatorDir } from './store'
import type { LaneCaptureRequest, LaneCaptureResult } from '../../../src/shared/types'

export const capturesDir = (): string => join(operatorDir(), 'captures')

const NAME_MAX = 60

/** A lane's name as part of a folder name: letters, digits, `.`, `_` and `-` only, and never a leading
 *  dot, so no name can leave the captures folder, hide the capture, or need quoting in a shell. */
export function safeLaneName(name: string): string {
  const plain = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  return plain.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+/, '').slice(0, NAME_MAX).replace(/[-.]+$/, '') || 'lane'
}

/** `fromByte` is the offset in history.bin of the first output that arrived after the size was set. A few
 *  bytes from there on can still be in the old size: the app learns of the change a moment later. */
export interface PtySize { at: string; cols: number; rows: number; fromByte: number }

/** What main holds for the lane. `bytes` is null when it has no such terminal: suspending or closing a
 *  lane drops them, while a suspended lane's pane stays. */
export interface KeptOutput {
  bytes: Buffer | null
  /** Older output was already dropped, so the bytes can start inside an escape sequence. */
  trimmed: boolean
  /** ISO time of the lane's newest output. Later than the pane's `readAt`: history.bin has rows the buffers
   *  do not. */
  lastOutputAt: string | null
  /** The pty's sizes while the kept output was printed, oldest first. */
  sizes: PtySize[]
  claudeVersion: string | null
}

/** Write the capture. The caller reads `kept` before its first await, so output
 *  that arrives while the files are written is not in it and is delivered as usual. */
export async function writeLaneCapture(req: LaneCaptureRequest, kept: KeptOutput, operatorVersion: string, now = new Date()): Promise<LaneCaptureResult> {
  const root = capturesDir()
  await mkdir(root, { recursive: true, mode: 0o700 })
  await chmod(root, 0o700) // `mode` does nothing for a folder that was already there
  const stem = `${safeLaneName(req.lane)}-${now.toISOString().replace(/[:.]/g, '-')}`
  let dir = join(root, stem)
  for (let n = 2; ; n++) {
    try { await mkdir(dir, { mode: 0o700 }); break } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || n > 99) throw e
      dir = join(root, `${stem}-${n}`)
    }
  }
  const { buffers, heldOutput, ...pane } = req.pane ?? { buffers: null, heldOutput: '' }
  const info = {
    lane: req.lane,
    terminalId: req.terminalId,
    capturedAt: now.toISOString(),
    operatorVersion,
    claudeCodeVersion: kept.claudeVersion,
    pane: req.pane ? {
      ...pane,
      normal: { length: buffers!.normal.length, ybase: buffers!.normal.ybase, ydisp: buffers!.normal.ydisp },
      alternate: { length: buffers!.alternate.length, ybase: buffers!.alternate.ybase, ydisp: buffers!.alternate.ydisp },
      heldOutputChars: heldOutput.length,
    } : null,
    history: kept.bytes
      ? { bytes: kept.bytes.length, olderOutputDropped: kept.trimmed, lastOutputAt: kept.lastOutputAt, sizes: kept.sizes }
      : { gone: 'Operator had already dropped this lane\'s raw output, as it does when a lane is suspended or closed. Only what its pane held was written.' },
    files: {
      ...(kept.bytes ? { 'history.bin': 'The bytes main keeps for this lane, oldest first, undecoded.' } : {}),
      ...(req.pane ? {
        'buffer-normal.txt': 'xterm\'s normal buffer: line n is row n - 1. The first two columns are "~ " when the row continues the one above it, else spaces.',
        'buffer-alternate.txt': 'xterm\'s alternate buffer, in the same form.',
        ...(heldOutput ? { 'held-output.txt': 'Output that arrived while the pane was hidden and is not in the buffer yet.' } : {}),
      } : {}),
    },
  }
  const write = (name: string, data: string | Buffer) => writeFile(join(dir, name), data, { mode: 0o600, flag: 'wx' })
  try {
    await Promise.all([
      write('capture.json', JSON.stringify(info, null, 2) + '\n'),
      ...(kept.bytes ? [write('history.bin', kept.bytes)] : []),
      ...(req.pane ? [write('buffer-normal.txt', buffers!.normal.text), write('buffer-alternate.txt', buffers!.alternate.text)] : []),
      ...(heldOutput ? [write('held-output.txt', heldOutput)] : []),
    ])
  } catch (e) {
    // A full disk: half a capture would read as a lane that printed little.
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    throw e
  }
  return { dir, rawOutputGone: !kept.bytes }
}
