// Reads a local image for the terminal's link previews (hover card and the side panel's Image tab).
//
// THE RENDERER SENDS A PATH AND NOTHING ELSE. This file decides whether main reads it:
//
//   - the path is an absolute path string with an image extension (src/shared/image-preview);
//   - what it resolves to, through any symlinks, also has an image extension, so a link named
//     `x.png` that points at another kind of file is refused;
//   - it is a regular file (not a directory, socket or device);
//   - for the bytes, it is within its byte cap (20 MB; 2 MB for an SVG) and, for a raster image,
//     its header says at most IMAGE_PREVIEW_MAX_PIXELS pixels. The byte cap alone lets through a
//     small file that decodes to gigabytes.
//
// RESOLVING THE PATH AND OPENING THE FILE ARE TWO STEPS, and another process can change the path
// between them: with a real image swapped for a symlink to a text file in a loop, about one call
// in ten returned the text file (Review #4814 L1). `openChecked` closes that:
//
//   - the resolved path is opened with O_NOFOLLOW, so a symlink put in its place is not followed;
//   - the size and file type are read from the open handle the bytes then come from;
//   - after the open the path is resolved again, and what it now names must still have an image
//     extension and be the file that was opened (same device and inode).
//
// So the bytes returned are those of a regular file that an image-named path resolved to after
// it was opened. `imagePathForSystem` runs the same checks, but the system viewer then opens the
// file by path: a swap after the checks cannot be excluded there.
//
// A CALLER MAY SAY WHERE THE FILE HAS TO BE (`within`, Review #6460 S2). The side panel's
// Artifacts list reads a thumbnail without a click, and only for a file in the lane's folders or
// a temporary folder; it checks the path's text, which a symlink in one of those folders gets
// past. With `within`, what the path RESOLVES to must be inside one of those folders or a
// temporary folder, or the answer is `outside` and the file is never opened. A click sends no
// `within`.
//
// Nothing here fetches from the network, and a refusal is a value, never a throw.
import { constants, type Stats } from 'node:fs'
import { open, realpath, stat, type FileHandle } from 'node:fs/promises'
import { basename, isAbsolute, sep } from 'node:path'
import { tmpdir } from 'node:os'
import {
  IMAGE_MIME, IMAGE_PREVIEW_MAX_BYTES, IMAGE_PREVIEW_MAX_PIXELS, imageByteCap, imageExtensionOf,
  type ImageInfo, type ImagePreview, type ImageRefusal,
} from '../../../src/shared/image-preview'
import { pixelSize } from './image-dimensions'

/** The longest path accepted. macOS's PATH_MAX is 1024; this leaves room and bounds the input. */
const MAX_PATH_CHARS = 4096

type Checked =
  | { ok: true; real: string; name: string }
  | { ok: false; reason: ImageRefusal; name: string }

/** Folders any program may write to: reading there raises no privacy prompt. */
const TEMP_FOLDERS = ['/tmp', '/var/tmp', '/var/folders', tmpdir()]
/** The most folders a caller may name. */
const WITHIN_MAX = 8

/** `real` is in one of the caller's folders or a temporary folder. Each folder is resolved too:
 *  `/tmp` is `/private/tmp` on macOS, and a lane's folder can be reached through a link. */
async function isWithin(real: string, within: readonly string[]): Promise<boolean> {
  const folders = [...within, ...(imagePreviewTestHooks.tempFolders ?? TEMP_FOLDERS)]
  for (const folder of folders) {
    if (typeof folder !== 'string' || !isAbsolute(folder) || folder.includes('\0')) continue
    let root: string
    try { root = await realpath(folder) } catch { continue }
    if (root !== sep && real.startsWith(root.endsWith(sep) ? root : root + sep)) return true
  }
  return false
}

/** The path checks that need no file handle. `within`: see the head of this file. */
async function checkPath(path: unknown, within?: unknown): Promise<Checked> {
  if (typeof path !== 'string' || !path || path.length > MAX_PATH_CHARS || path.includes('\0') || !isAbsolute(path)) {
    return { ok: false, reason: 'not-found', name: typeof path === 'string' ? basename(path) : '' }
  }
  const name = basename(path)
  if (!imageExtensionOf(path)) return { ok: false, reason: 'not-image', name }
  let real: string
  try { real = await realpath(path) } catch (e) {
    // A folder on the way that this user may not enter: the file may well exist.
    const code = (e as NodeJS.ErrnoException).code
    return { ok: false, reason: code === 'EACCES' || code === 'EPERM' ? 'no-permission' : 'not-found', name }
  }
  if (!imageExtensionOf(real)) return { ok: false, reason: 'not-image', name }
  if (within !== undefined) {
    // Anything but a short list of folders allows nothing.
    const folders = Array.isArray(within) && within.length <= WITHIN_MAX ? within as string[] : []
    if (!(await isWithin(real, folders))) return { ok: false, reason: 'outside', name }
  }
  return { ok: true, real, name }
}

/** For the tests: runs after the path was resolved and before the file is opened, which is where
 *  another process would swap the path. Unset in the app. */
export const imagePreviewTestHooks: { afterResolve?: () => Promise<void>; /** In place of the system's temporary folders. */ tempFolders?: string[] } = {}

type Opened =
  | { ok: true; fh: FileHandle; st: Stats; real: string; name: string }
  | { ok: false; reason: ImageRefusal; name: string }

/** Every check, ending with an open handle on a regular file. The caller closes `fh`. */
async function openChecked(path: unknown, within?: unknown): Promise<Opened> {
  const checked = await checkPath(path, within)
  if (!checked.ok) return checked
  const { real, name } = checked
  await imagePreviewTestHooks.afterResolve?.()
  let fh: FileHandle
  // O_NONBLOCK: opening a named pipe for reading waits for a writer, on one of libuv's four file
  // threads. Four hovers over an image-named pipe stopped every other file operation in main
  // until the app restarted (Review #4814 M2). With the flag the open returns at once, and the
  // regular-file check below refuses the pipe. It has no effect on a regular file.
  // O_NOFOLLOW: `real` has no symlink left in it, so one found there now was put there since.
  try { fh = await open(real, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW) } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ELOOP') return { ok: false, reason: 'not-image', name }
    if (code === 'EACCES' || code === 'EPERM') return { ok: false, reason: 'no-permission', name }
    return { ok: false, reason: code === 'ENOENT' || code === 'ENOTDIR' ? 'not-found' : 'unreadable', name }
  }
  let keep = false
  try {
    const st = await fh.stat()
    // A directory or a pipe with an image name exists: it is not an image, not a missing file.
    if (!st.isFile()) return { ok: false, reason: 'not-image', name }
    // The path again, now that the file is open: it must still name an image, and that image
    // must be the file in hand.
    let now: string
    let nowSt: Stats
    try { now = await realpath(path as string); nowSt = await stat(now) } catch { return { ok: false, reason: 'not-found', name } }
    if (!imageExtensionOf(now)) return { ok: false, reason: 'not-image', name }
    if (nowSt.dev !== st.dev || nowSt.ino !== st.ino) return { ok: false, reason: 'not-found', name }
    keep = true
    return { ok: true, fh, st, real, name }
  } catch {
    return { ok: false, reason: 'unreadable', name }
  } finally {
    if (!keep) await fh.close().catch(() => {})
  }
}

async function read(path: unknown, withBytes: boolean, maxBytes: number, maxPixels = IMAGE_PREVIEW_MAX_PIXELS, within?: unknown): Promise<ImagePreview | ImageInfo> {
  const opened = await openChecked(path, within)
  if (!opened.ok) return opened
  const { fh, st, real, name } = opened
  try {
    // `mtimeMs` with the size lets a reader tell an unchanged file without reading it again.
    if (!withBytes) return { ok: true, name, bytes: st.size, mtimeMs: st.mtimeMs }
    const ext = imageExtensionOf(real)!
    const limit = Math.min(maxBytes, imageByteCap(ext))
    if (st.size > limit) return { ok: false, reason: 'too-large', name, bytes: st.size, limit }
    const buf = await fh.readFile()
    // A file that grew past the cap between the stat and the read is still refused.
    if (buf.length > limit) return { ok: false, reason: 'too-large', name, bytes: buf.length, limit }
    // The pixel size, from the header. Above the limit no bytes go to the renderer: decoding is
    // what costs, and a hover is enough to start it.
    const px = pixelSize(buf)
    // NO SIZE, NO BYTES, for anything but an SVG (Review #4826 M2). The renderer picks a decoder
    // from the content, so a file whose size this cannot read may still decode, at a size nobody
    // checked: a BMP or AVIF with an image name, or a JPEG laid out in a way the reader refuses.
    // A file that is not an image at all gets the same answer, which is also true of it.
    if (!px && ext !== 'svg') return { ok: false, reason: 'not-readable', name, bytes: buf.length }
    // An `.svg` name on raster bytes is held to the same limit.
    if (px && px.width * px.height > maxPixels) {
      return { ok: false, reason: 'too-many-pixels', name, bytes: buf.length, width: px.width, height: px.height }
    }
    const mime = IMAGE_MIME[ext]
    return {
      ok: true, name, bytes: buf.length, dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
      ...(px ? { width: px.width, height: px.height } : {}),
      mtimeMs: st.mtimeMs,
    }
  } catch {
    return { ok: false, reason: 'unreadable', name }
  } finally {
    await fh.close().catch(() => {})
  }
}

/** The file's name and size, with no bytes read. `too-large` is not reported here: the size is. */
export function imageInfo(path: unknown, within?: unknown): Promise<ImageInfo> {
  return read(path, false, IMAGE_PREVIEW_MAX_BYTES, IMAGE_PREVIEW_MAX_PIXELS, within) as Promise<ImageInfo>
}

/** The file as a data URL, when it passes every check above. The two limits are parameters for
 *  the tests; the app uses the defaults. */
export function imagePreview(path: unknown, maxBytes = IMAGE_PREVIEW_MAX_BYTES, maxPixels = IMAGE_PREVIEW_MAX_PIXELS, within?: unknown): Promise<ImagePreview> {
  return read(path, true, maxBytes, maxPixels, within) as Promise<ImagePreview>
}

/** The resolved path to hand the system viewer, or null when the path fails the checks: the same
 *  ones as a preview, on an opened handle. No size cap: the system viewer reads the file itself.
 *  The viewer opens the file by this path, so the checks describe the path as it was when this
 *  returned. */
export async function imagePathForSystem(path: unknown): Promise<string | null> {
  const opened = await openChecked(path)
  if (!opened.ok) return null
  await opened.fh.close().catch(() => {})
  return opened.real
}
