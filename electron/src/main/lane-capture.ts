// LANE OUTPUT CAPTURE: one folder with what a lane's terminal held at one moment, for finding out why
// rows are missing from its scrollback (dev/results/terminal-rows-replaced-and-scrollback-2026-12-30.md).
//
// IT ONLY READS THE LANE. The renderer passes the buffer it read from xterm, and the bytes come from the
// history main keeps. Nothing here writes to the pty, resizes it, or flushes output that is waiting to be
// sent: each of those changes the state being captured.
//
// THE FILES ARE PRIVATE. They hold everything the lane printed, so the folder is 0700 and each file 0600,
// and nothing here sends them anywhere.
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, writeFile } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { operatorDir } from './store'
import type { LaneCaptureRequest, LaneCaptureResult } from '../../../src/shared/types'

export const capturesDir = (): string => join(operatorDir(), 'captures')

const NAME_MAX = 60

/** README.txt in every capture. The message in the app is gone after a few seconds. */
const README = `This folder was written by Operator's "Capture lane output" command.

PRIVATE. It holds what the lane printed: your prompts, the agent's answers, file contents, command
output, and any password or key that was shown. Nothing was sent anywhere. Other users of this Mac
cannot open the folder, except an administrator. Every program that runs as you can, and that includes the agents in your other
lanes. Read the files before you share them, and delete the folder when you no longer need it. Operator
never deletes it.

capture.json         When and how the lane was captured, its sizes, and what is missing. A size's "fromByte" is where
                     it starts in history.bin. It can be past the end when the lane was printing just then.
history.bin          The bytes the lane printed, as Operator still had them. Not there when they were gone.
buffer-normal.txt    The terminal's rows, one per line. A line that starts with "~ " continues the one above.
buffer-alternate.txt The same for a full-screen app's own screen. Often empty.
held-output.txt      Output that a hidden lane had not shown yet. Not there when there was none.
`

/** A lane's name as part of a folder name: letters, digits, `.`, `_` and `-` only, and never a leading
 *  dot, so no name can leave the captures folder, hide the capture, or need quoting in a shell. */
export function safeLaneName(name: string): string {
  const plain = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  return plain.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+/, '').slice(0, NAME_MAX).replace(/[-.]+$/, '') || 'lane'
}

/** `fromByte` is the offset in history.bin of the first output that arrived after the size was set. A few
 *  bytes from there on can still be in the old size: the app learns of the change a moment later. It is past
 *  the end of history.bin while the output before it still waits to be sent (pty-batch.ts), one frame or so. */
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

/** Far above a full 10,000-row buffer, which is a few million characters. */
const TEXT_MAX = 64 * 1024 * 1024

/** Throws when the renderer sent something else than a pane. Before any folder is made. */
function checkRequest({ terminalId, lane, pane }: LaneCaptureRequest): void {
  const texts: unknown[] = pane ? [pane.heldOutput, pane.buffers?.normal?.text, pane.buffers?.alternate?.text] : []
  if (![terminalId, lane, ...texts].every((s) => typeof s === 'string')) throw new Error('The capture request is malformed. Nothing was written.')
  if (texts.reduce((n: number, s) => n + (s as string).length, 0) > TEXT_MAX) throw new Error('The terminal buffers are too large to capture. Nothing was written.')
}

/** A folder held open, never through a link. `check` throws when something else is at its path by now.
 *
 *  Node cannot create a file relative to an open folder, so files are created by path. What is left: a program
 *  of this user that puts a link there after one check and the folder back before the next. */
function openFolder(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  const own = fstatSync(fd)
  const isThere = () => {
    const at = lstatSync(path, { throwIfNoEntry: false })
    return !!at?.isDirectory() && at.dev === own.dev && at.ino === own.ino
  }
  return { fd, isThere, check: () => { if (!isThere()) throw new Error(`${path} was replaced during the capture, so it was stopped.`) } }
}

/** Write the capture. The caller reads `kept` before its first await, so output
 *  that arrives while the files are written is not in it and is delivered as usual. */
export async function writeLaneCapture(req: LaneCaptureRequest, kept: KeptOutput, operatorVersion: string, now = new Date()): Promise<LaneCaptureResult> {
  checkRequest(req)
  const root = capturesDir()
  // Through a link, the capture and the change of mode would land in a folder somewhere else.
  const there = lstatSync(root, { throwIfNoEntry: false })
  if (there && !there.isDirectory()) throw new Error(`${root} is ${there.isSymbolicLink() ? 'a link' : 'not a folder'}. Nothing was written. Move it away and capture again.`)
  await mkdir(root, { recursive: true, mode: 0o700 })
  const captures = openFolder(root)
  try {
    fchmodSync(captures.fd, 0o700) // `mode` does nothing for a folder that was already there
    return await writeInto(captures, root, req, kept, operatorVersion, now)
  } finally {
    closeSync(captures.fd)
  }
}

async function writeInto(captures: ReturnType<typeof openFolder>, root: string, req: LaneCaptureRequest, kept: KeptOutput, operatorVersion: string, now: Date): Promise<LaneCaptureResult> {
  const stem = `${safeLaneName(req.lane)}-${now.toISOString().replace(/[:.]/g, '-')}`
  let dir = join(root, stem)
  for (let n = 2; ; n++) {
    try { mkdirSync(dir, { mode: 0o700 }); break } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || n > 99) throw e
      dir = join(root, `${stem}-${n}`)
    }
  }
  const folder = openFolder(dir)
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
      'README.txt': 'What the files are, and who can read them.',
      ...(kept.bytes ? { 'history.bin': 'The bytes main keeps for this lane, oldest first, undecoded.' } : {}),
      ...(req.pane ? {
        'buffer-normal.txt': 'xterm\'s normal buffer: line n is row n - 1. The first two columns are "~ " when the row continues the one above it, else spaces.',
        'buffer-alternate.txt': 'xterm\'s alternate buffer, in the same form.',
        ...(heldOutput ? { 'held-output.txt': 'Output that arrived while the pane was hidden and is not in the buffer yet.' } : {}),
      } : {}),
    },
  }
  const check = () => { captures.check(); folder.check() }
  /** Created empty, and filled only once both folders are known to be the ones that were opened. */
  const write = async (name: string, data: string | Buffer) => {
    check()
    const fd = openSync(join(dir, name), 'wx', 0o600)
    try {
      check()
      await promisify(writeFile)(fd, data)
    } finally {
      closeSync(fd)
    }
  }
  try {
    await Promise.all([
      write('README.txt', README),
      write('capture.json', JSON.stringify(info, null, 2) + '\n'),
      ...(kept.bytes ? [write('history.bin', kept.bytes)] : []),
      ...(req.pane ? [write('buffer-normal.txt', buffers!.normal.text), write('buffer-alternate.txt', buffers!.alternate.text)] : []),
      ...(heldOutput ? [write('held-output.txt', heldOutput)] : []),
    ])
  } catch (e) {
    // A full disk: half a capture would read as a lane that printed little.
    // Only the folder made here: something else can be at its path by now.
    if (folder.isThere()) await rm(dir, { recursive: true, force: true }).catch(() => {})
    throw e
  } finally {
    closeSync(folder.fd)
  }
  return { dir, rawOutputGone: !kept.bytes }
}
