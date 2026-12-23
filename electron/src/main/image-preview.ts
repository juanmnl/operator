// Reads a local image for the terminal's link previews (hover card and the side panel's Image tab).
//
// THE RENDERER SENDS A PATH AND NOTHING ELSE. This file decides whether main reads it:
//
//   - the path is an absolute path string with an image extension (src/shared/image-preview);
//   - what it resolves to, through any symlinks, also has an image extension, so a link named
//     `x.png` that points at another kind of file is refused;
//   - it is a regular file (not a directory, socket or device);
//   - for the bytes, it is at most IMAGE_PREVIEW_MAX_BYTES.
//
// The size and file type are read from the open handle the bytes then come from, so the file
// cannot be swapped between the check and the read. Nothing here fetches from the network, and a
// refusal is a value, never a throw: the card shows "File not found" from it.
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import {
  IMAGE_MIME, IMAGE_PREVIEW_MAX_BYTES, imageExtensionOf,
  type ImageInfo, type ImagePreview, type ImageRefusal,
} from '../../../src/shared/image-preview'

/** The longest path accepted. macOS's PATH_MAX is 1024; this leaves room and bounds the input. */
const MAX_PATH_CHARS = 4096

type Checked =
  | { ok: true; real: string; name: string }
  | { ok: false; reason: ImageRefusal; name: string }

/** The path checks that need no file handle. */
async function checkPath(path: unknown): Promise<Checked> {
  if (typeof path !== 'string' || !path || path.length > MAX_PATH_CHARS || path.includes('\0') || !isAbsolute(path)) {
    return { ok: false, reason: 'not-found', name: typeof path === 'string' ? basename(path) : '' }
  }
  const name = basename(path)
  if (!imageExtensionOf(path)) return { ok: false, reason: 'not-image', name }
  let real: string
  try { real = await realpath(path) } catch { return { ok: false, reason: 'not-found', name } }
  if (!imageExtensionOf(real)) return { ok: false, reason: 'not-image', name }
  return { ok: true, real, name }
}

async function read(path: unknown, withBytes: boolean, maxBytes: number): Promise<ImagePreview | ImageInfo> {
  const checked = await checkPath(path)
  if (!checked.ok) return checked
  const { real, name } = checked
  let fh
  // O_NONBLOCK: opening a named pipe for reading waits for a writer, on one of libuv's four file
  // threads. Four hovers over an image-named pipe stopped every other file operation in main
  // until the app restarted (Review #4814 M2). With the flag the open returns at once, and the
  // regular-file check below refuses the pipe. It has no effect on a regular file.
  try { fh = await open(real, constants.O_RDONLY | constants.O_NONBLOCK) } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    return { ok: false, reason: code === 'ENOENT' || code === 'ENOTDIR' ? 'not-found' : 'unreadable', name }
  }
  try {
    const st = await fh.stat()
    if (!st.isFile()) return { ok: false, reason: 'not-found', name }
    if (!withBytes) return { ok: true, name, bytes: st.size }
    if (st.size > maxBytes) return { ok: false, reason: 'too-large', name, bytes: st.size }
    const buf = await fh.readFile()
    // A file that grew past the cap between the stat and the read is still refused.
    if (buf.length > maxBytes) return { ok: false, reason: 'too-large', name, bytes: buf.length }
    const mime = IMAGE_MIME[imageExtensionOf(real)!]
    return { ok: true, name, bytes: buf.length, dataUrl: `data:${mime};base64,${buf.toString('base64')}` }
  } catch {
    return { ok: false, reason: 'unreadable', name }
  } finally {
    await fh.close().catch(() => {})
  }
}

/** The file's name and size, with no bytes read. `too-large` is not reported here: the size is. */
export function imageInfo(path: unknown): Promise<ImageInfo> {
  return read(path, false, IMAGE_PREVIEW_MAX_BYTES) as Promise<ImageInfo>
}

/** The file as a data URL, when it passes every check above. */
export function imagePreview(path: unknown, maxBytes = IMAGE_PREVIEW_MAX_BYTES): Promise<ImagePreview> {
  return read(path, true, maxBytes) as Promise<ImagePreview>
}

/** The resolved path to hand the system viewer, or null when the path fails the checks. No size
 *  cap: the system viewer reads the file itself. */
export async function imagePathForSystem(path: unknown): Promise<string | null> {
  const info = await imageInfo(path)
  if (!info.ok) return null
  const checked = await checkPath(path)
  return checked.ok ? checked.real : null
}
