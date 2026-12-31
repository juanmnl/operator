// Local image previews for terminal links: what counts as an image file, how large a file main
// will read, and the shape of main's answer. Shared so the renderer's link classifier and main's
// file check use one extension list.
//
// The renderer never reads a file. It sends a path; main answers only for a regular file whose
// name (and, for a symlink, whose target's name) ends in one of these extensions, and returns the
// bytes only when the file is within its byte cap (`imageByteCap`) and, for a raster image, has a
// pixel size main can read that is within IMAGE_PREVIEW_MAX_PIXELS
// (electron/src/main/image-preview.ts).

/** The extensions a terminal link to a local file must end in to get a preview. Lower case. */
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'] as const
export type ImageExtension = typeof IMAGE_EXTENSIONS[number]

/** The largest image file main reads for a preview: 20 MB. A larger file is reported with its size
 *  and no bytes; the card and the side panel say it is too large and offer the system viewer. The
 *  bytes cross IPC as a base64 data URL (about 27 MB of text at the cap). */
export const IMAGE_PREVIEW_MAX_BYTES = 20 * 1024 * 1024

/** The most pixels (width x height) an image may have to be previewed: 100 million, which is
 *  about 400 MB once decoded at four bytes a pixel. The byte cap is on the compressed file and
 *  says little about this: a 30000 x 30000 PNG of one colour is about 100 KB. Main reads the size
 *  from the file's header and returns no bytes above the limit (Review #4814 M5). */
export const IMAGE_PREVIEW_MAX_PIXELS = 100_000_000

/** The largest SVG file main reads for a preview: 2 MB. An SVG has no pixel size to check, and
 *  a small one can still be costly to draw, so its byte cap is lower than the raster one. */
export const SVG_PREVIEW_MAX_BYTES = 2 * 1024 * 1024

/** The byte cap for a file with this extension. */
export function imageByteCap(ext: ImageExtension): number {
  return ext === 'svg' ? SVG_PREVIEW_MAX_BYTES : IMAGE_PREVIEW_MAX_BYTES
}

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

/** Why main refused a path. Each has its own line of text (`imageRefusalText`): a file that
 *  exists is never reported as not found (Review #4814 L5).
 *
 *  - `not-found`: nothing is at the path, or the path is not one main reads (relative, empty);
 *  - `not-image`: an extension outside the list (of the path or of a symlink's target), or
 *    something that is not a regular file (a directory, a pipe);
 *  - `no-permission`: the file exists and this user may not read it;
 *  - `unreadable`: the file exists and could not be read for another reason;
 *  - `too-large`: over its byte cap;
 *  - `too-many-pixels`: over IMAGE_PREVIEW_MAX_PIXELS;
 *  - `not-readable`: a raster image whose pixel size main could not read from its bytes, so the
 *    pixel limit cannot be applied: text or another format under an image name, a cut file, or
 *    a header main does not follow (Review #4826 M2). */
/** `outside`: the caller gave the folders the file may be in, and what the path resolves to is
 *  in none of them. The file was not opened. */
export type ImageRefusal = 'not-found' | 'not-image' | 'no-permission' | 'unreadable' | 'too-large' | 'too-many-pixels' | 'not-readable' | 'outside'

/** What a refusal carries: the file's size when it was read, the byte cap that applied
 *  (`too-large`), and the pixel size from the header (`too-many-pixels`). */
export interface ImageRefused {
  ok: false
  reason: ImageRefusal
  name: string
  bytes?: number
  limit?: number
  width?: number
  height?: number
}

/** A file's name and size, with no bytes. */
export type ImageInfo =
  | { ok: true; name: string; bytes: number; mtimeMs?: number }
  | ImageRefused

/** The same, with the file as a data URL when it is under the caps. `width` and `height` are the
 *  pixel size from the file's header; an SVG has none. */
export type ImagePreview =
  | { ok: true; name: string; bytes: number; dataUrl: string; width?: number; height?: number; mtimeMs?: number }
  | ImageRefused

/** Is this a refusal for size: too many bytes or too many pixels? The system viewer is still
 *  offered for these. */
export function isTooLarge(p: ImagePreview | ImageInfo | null): p is ImageRefused {
  return !!p && !p.ok && (p.reason === 'too-large' || p.reason === 'too-many-pixels')
}

/** A file that is read only when the user asks: it is outside the folders of the lane. */
export const IMAGE_OUTSIDE_TEXT = 'Not read: outside this lane’s\u00a0folder'

/** The one line a card or the panel shows for a refusal. */
export function imageRefusalText(p: ImageRefused): string {
  switch (p.reason) {
    case 'too-large': return `Too large to preview (limit ${formatBytes(p.limit ?? IMAGE_PREVIEW_MAX_BYTES)})`
    case 'too-many-pixels': return 'Too large to preview'
    case 'not-image': return 'Not an image file'
    case 'no-permission': return 'No permission to read this file'
    case 'unreadable': return 'This file could not be read'
    case 'not-found': return 'File not found'
    case 'not-readable': return IMAGE_UNDECODABLE_TEXT
    case 'outside': return IMAGE_OUTSIDE_TEXT
  }
}

/** For a file that cannot be drawn. Main says so itself when it cannot read the pixel size
 *  (`not-readable`); the card and the panel say so when main accepted the file and the <img>
 *  still failed to load it: a sound header on a damaged body, or an SVG that does not parse. */
export const IMAGE_UNDECODABLE_TEXT = 'Not a readable image'

/** "1280 × 800 · 151.2 KB". The pixel size is the one main read from the header, else the one
 *  the loaded <img> reports (`natural`: an SVG, or main gave none). */
export function imageMetaText(p: ImagePreview | null, natural: { w: number; h: number } | null): string {
  if (!p) return ''
  const w = p.width ?? (p.ok ? natural?.w : undefined)
  const h = p.height ?? (p.ok ? natural?.h : undefined)
  const px = w && h && w > 0 && h > 0 ? `${w} × ${h}` : ''
  const size = p.bytes != null ? formatBytes(p.bytes) : ''
  return [px, size].filter(Boolean).join(' · ')
}

/** "151.2 KB", "3.4 MB", "812 B". Decimal steps of 1024, one decimal above bytes. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`
}
