// Zoom and pan for an image shown in a box (components/ZoomableImage). Pure, so every rule is
// tested without a layout (image-zoom.test.ts).
//
// THE VIEW IS EITHER "FIT" OR A SCALE WITH A CENTRE. Fit follows the box: when the panel is
// resized the image is fitted again. A free view keeps its scale and the image point at the
// middle of the box (`cx`, `cy`, as fractions of the image), so a resize keeps the same part of
// the picture in the middle. Fit never enlarges: an image smaller than the box is shown at 100%.
//
// THE IMAGE CANNOT BE LOST. On an axis where the drawn image is no larger than the box it is
// centred and cannot move. Where it is larger, it always covers the box on that axis: its edge
// stops at the box's edge.

export interface Size { w: number; h: number }
/** The box the image is shown in. `pad` is the margin the fit leaves on every side; a zoomed
 *  image uses the whole box. */
export interface Box extends Size { pad?: number }

export type ImageView =
  | { mode: 'fit' }
  | { mode: 'free'; scale: number; cx: number; cy: number }

export const FIT_VIEW: ImageView = { mode: 'fit' }

/** Where the image is drawn: its scale, its top left corner in the box, its drawn size, and the
 *  axes it can be moved on. */
export interface Placed { scale: number; x: number; y: number; w: number; h: number; panX: boolean; panY: boolean }

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const usable = (s: Size) => s.w > 0 && s.h > 0

/** The scale that shows the whole image in the box, never above 1. */
export function fitScale(img: Size, box: Box): number {
  if (!usable(img) || !usable(box)) return 1
  const pad = box.pad ?? 0
  return Math.min(1, Math.max(1, box.w - 2 * pad) / img.w, Math.max(1, box.h - 2 * pad) / img.h)
}

/** The largest scale for an image of this size: 8 (800%), rising to 32 for an image so small
 *  that 800% would still be a thumbnail (a 16 px icon). */
export function maxScale(img: Size): number {
  if (!usable(img)) return 8
  return clamp(4096 / Math.max(img.w, img.h), 8, 32)
}

/** The smallest scale: the fit, or 10% when the fit is larger than that. */
export function minScale(img: Size, box: Box): number {
  return Math.min(fitScale(img, box), 0.1)
}

/** The scale a view draws at. */
export function scaleOf(view: ImageView, img: Size, box: Box): number {
  if (view.mode === 'fit') return fitScale(img, box)
  return clamp(view.scale, minScale(img, box), maxScale(img))
}

function axis(len: number, boxLen: number, centre: number): { at: number; pan: boolean } {
  if (len <= boxLen) return { at: (boxLen - len) / 2, pan: false }
  return { at: clamp(boxLen / 2 - centre * len, boxLen - len, 0), pan: true }
}

/** Where a view puts the image in the box. */
export function placed(view: ImageView, img: Size, box: Box): Placed {
  const scale = scaleOf(view, img, box)
  const w = img.w * scale
  const h = img.h * scale
  const cx = view.mode === 'free' ? view.cx : 0.5
  const cy = view.mode === 'free' ? view.cy : 0.5
  const ax = axis(w, box.w, cx)
  const ay = axis(h, box.h, cy)
  return { scale, x: ax.at, y: ay.at, w, h, panX: ax.pan, panY: ay.pan }
}

/** A free view from a scale and the image's top left corner, with the limits applied. */
function freeAt(scale: number, x: number, y: number, img: Size, box: Box): ImageView {
  const w = img.w * scale
  const h = img.h * scale
  const cx = w > 0 ? (box.w / 2 - x) / w : 0.5
  const cy = h > 0 ? (box.h / 2 - y) / h : 0.5
  const p = placed({ mode: 'free', scale, cx, cy }, img, box)
  return {
    mode: 'free', scale: p.scale,
    cx: p.panX ? (box.w / 2 - p.x) / p.w : 0.5,
    cy: p.panY ? (box.h / 2 - p.y) / p.h : 0.5,
  }
}

/** The same view with its scale and centre inside the limits for this image and box: after a
 *  resize, or when the same path now holds an image of another size. */
export function normalised(view: ImageView, img: Size, box: Box): ImageView {
  if (view.mode === 'fit' || !usable(img) || !usable(box)) return view
  const p = placed(view, img, box)
  return freeAt(p.scale, p.x, p.y, img, box)
}

/** Zoom to `scale`, keeping the image point under `at` (a point in the box) where it is. */
export function zoomAt(view: ImageView, img: Size, box: Box, scale: number, at: { x: number; y: number }): ImageView {
  if (!usable(img) || !usable(box)) return view
  const from = placed(view, img, box)
  const next = clamp(scale, minScale(img, box), maxScale(img))
  if (next === from.scale) return view
  // The point of the image under `at`, as a fraction of the image. Outside the picture it is
  // taken at the nearest edge, so zooming with the pointer beside the image does not throw it.
  const u = clamp((at.x - from.x) / from.w, 0, 1)
  const v = clamp((at.y - from.y) / from.h, 0, 1)
  return freeAt(next, at.x - u * img.w * next, at.y - v * img.h * next, img, box)
}

/** Zoom by a factor about the middle of the box. */
export function zoomBy(view: ImageView, img: Size, box: Box, factor: number): ImageView {
  return zoomAt(view, img, box, scaleOf(view, img, box) * factor, { x: box.w / 2, y: box.h / 2 })
}

/** Move the image by `dx`, `dy` box pixels. The same view when it cannot move that way. */
export function panBy(view: ImageView, img: Size, box: Box, dx: number, dy: number): ImageView {
  if (!usable(img) || !usable(box)) return view
  const from = placed(view, img, box)
  if (!(from.panX && dx) && !(from.panY && dy)) return view
  const next = freeAt(from.scale, from.x + (from.panX ? dx : 0), from.y + (from.panY ? dy : 0), img, box)
  const to = placed(next, img, box)
  return to.x === from.x && to.y === from.y ? view : next
}

/** The steps the zoom buttons and the keyboard move through. */
export const ZOOM_STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32] as const

/** The next step above (`dir` 1) or below (`dir` -1) a scale, inside the limits. */
export function steppedScale(scale: number, dir: 1 | -1, img: Size, box: Box): number {
  const lo = minScale(img, box)
  const hi = maxScale(img)
  const eps = scale * 0.001
  const step = dir === 1
    ? ZOOM_STEPS.find((s) => s > scale + eps)
    : [...ZOOM_STEPS].reverse().find((s) => s < scale - eps)
  return clamp(step ?? (dir === 1 ? hi : lo), lo, hi)
}

/** A double-click: from the fit to 100% at the pointer, from anything else back to the fit. */
export function toggledFit(view: ImageView, img: Size, box: Box, at: { x: number; y: number }): ImageView {
  const atFit = view.mode === 'fit' || Math.abs(scaleOf(view, img, box) - fitScale(img, box)) < 1e-6
  if (!atFit) return FIT_VIEW
  // An image shown whole at 100% has one view for both.
  if (fitScale(img, box) === 1) return FIT_VIEW
  return zoomAt(FIT_VIEW, img, box, 1, at)
}

/** "62%". */
export function percentText(scale: number): string {
  if (!Number.isFinite(scale) || scale <= 0) return ''
  const pct = scale * 100
  return `${pct < 10 ? Math.round(pct * 10) / 10 : Math.round(pct)}%`
}

/** The zoom factor for a wheel event's vertical delta. A pinch arrives as a wheel event with
 *  `ctrlKey` and small deltas; a mouse wheel notch with Cmd is about 100. */
export function wheelFactor(deltaY: number, pinch: boolean): number {
  return Math.exp(-clamp(deltaY, -200, 200) * (pinch ? 0.01 : 0.002))
}
