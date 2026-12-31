// The View band's rules (components/session/PreviewViewBand.tsx): what width the page is laid out
// at, what a typed width means, and the one line under each section. Pure, so the panel and the
// band cannot disagree.

import { PREVIEW_PRESETS, PREVIEW_WIDTH_MAX, PREVIEW_WIDTH_MIN, type PreviewView } from './session-layout'

export const WIDTH_PRESETS = [375, 768, 1280] as const
export const isPreset = (w: PreviewView['width']): w is number => typeof w === 'number' && w in PREVIEW_PRESETS

/** The width the page is laid out at: Fit, the chosen width, or a rotated preset's other side.
 *  Only the width is applied to the page; a preset's height names it and is what Rotate swaps in. */
export function pageWidth(view: Pick<PreviewView, 'width' | 'rotated'>): 'fit' | number {
  return isPreset(view.width) && view.rotated ? PREVIEW_PRESETS[view.width] : view.width
}

/** Which segment of `Fit | 375 | 768 | 1280 | Custom` is on. */
export function widthChoice(view: Pick<PreviewView, 'width'>): 'fit' | 375 | 768 | 1280 | 'custom' {
  return view.width === 'fit' ? 'fit' : isPreset(view.width) ? view.width as 375 | 768 | 1280 : 'custom'
}

/** A typed custom width: whole px from 240 to 3840, or null. `768.5`, `1e3`, `-5` and text are null. */
export function parseCustomWidth(text: string): number | null {
  const t = text.trim()
  if (!/^\d{1,5}$/.test(t)) return null
  const n = Number(t)
  return n >= PREVIEW_WIDTH_MIN && n <= PREVIEW_WIDTH_MAX ? n : null
}

/** What `Custom` starts from: the width the page has now. */
export function customStart(view: Pick<PreviewView, 'width' | 'rotated'>, stageW: number): number {
  const w = pageWidth(view)
  const from = w === 'fit' ? Math.round(stageW) : w
  return Math.min(PREVIEW_WIDTH_MAX, Math.max(PREVIEW_WIDTH_MIN, from || 1024))
}

export const NO_PAGE_LINE = 'Applies when a page is loaded'

/** The line under Width. `scale`: 1, or what a width wider than the panel is scaled down by. */
export function widthLine(i: {
  view: Pick<PreviewView, 'width' | 'rotated'>
  scale: number
  pageUp: boolean
  /** The Electron source's window, in its own CSS px; null on the web source. */
  appWindow: { w: number; h: number } | null
}): string {
  if (i.appWindow) return i.appWindow.w > 0 ? `Set by the app window: ${Math.round(i.appWindow.w)} × ${Math.round(i.appWindow.h)}` : 'Set by the app window'
  if (!i.pageUp) return NO_PAGE_LINE
  const saved = 'saved for this\u00a0lane'
  if (i.view.width === 'fit') return `Fit to the panel · ${saved}`
  const at = i.scale < 1 ? ` at ${Math.round(i.scale * 100)}%` : ''
  if (isPreset(i.view.width)) {
    const h = PREVIEW_PRESETS[i.view.width]
    return `${i.view.rotated ? `${h} × ${i.view.width}` : `${i.view.width} × ${h}`}${at} · ${saved}`
  }
  return `${i.view.width} px wide${at} · ${saved}`
}

export type RedlineUnit = 'px' | 'rem'
export const coerceRedlineUnit = (raw: unknown): RedlineUnit => (raw === 'rem' ? 'rem' : 'px')
