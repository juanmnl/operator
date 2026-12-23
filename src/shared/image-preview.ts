// Local image previews for terminal links: what counts as an image file, how large a file main
// will read, and the shape of main's answer. Shared so the renderer's link classifier and main's
// file check use one extension list.
//
// The renderer never reads a file. It sends a path; main answers only for a regular file whose
// name (and, for a symlink, whose target's name) ends in one of these extensions, and returns the
// bytes only when the file is at most IMAGE_PREVIEW_MAX_BYTES (electron/src/main/image-preview.ts).

/** The extensions a terminal link to a local file must end in to get a preview. Lower case. */
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'] as const
export type ImageExtension = typeof IMAGE_EXTENSIONS[number]

/** The largest image file main reads for a preview: 20 MB. A larger file is reported with its size
 *  and no bytes; the card and the side panel say it is too large and offer the system viewer. The
 *  bytes cross IPC as a base64 data URL (about 27 MB of text at the cap). */
export const IMAGE_PREVIEW_MAX_BYTES = 20 * 1024 * 1024

export const IMAGE_MIME: Record<ImageExtension, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
}

/** The image extension a path ends in, or null. */
export function imageExtensionOf(path: string): ImageExtension | null {
  const m = /\.([A-Za-z0-9]+)$/.exec(path)
  const ext = m?.[1].toLowerCase()
  return ext && (IMAGE_EXTENSIONS as readonly string[]).includes(ext) ? ext as ImageExtension : null
}

/** Why main refused a path. `not-found` covers a missing file and a path that is not a regular
 *  file; `not-image` an extension outside the list (of the path or of a symlink's target);
 *  `unreadable` a file that exists and could not be opened; `too-large` a file over the cap. */
export type ImageRefusal = 'not-found' | 'not-image' | 'unreadable' | 'too-large'

/** A file's name and size, with no bytes. */
export type ImageInfo =
  | { ok: true; name: string; bytes: number }
  | { ok: false; reason: ImageRefusal; name: string; bytes?: number }

/** The same, with the file as a data URL when it is under the cap. */
export type ImagePreview =
  | { ok: true; name: string; bytes: number; dataUrl: string }
  | { ok: false; reason: ImageRefusal; name: string; bytes?: number }

/** "151.2 KB", "3.4 MB", "812 B". Decimal steps of 1024, one decimal above bytes. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`
}
