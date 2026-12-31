// Preview for Electron apps, renderer side: fitting the app's frames into the stage and turning DOM
// input into CDP input. Pure, so it is tested; the transport is electron/src/main/preview-cdp.ts.
import type { CdpInput, CdpTarget } from '../../shared/types'

/** The app's CSS viewport, fitted inside the panel box and never enlarged past 1:1 (a screencast
 *  frame is at the app's device pixels; blowing it up would only blur it). `scale` is panel px per
 *  page CSS px, which is also what the injected scripts take as `scale`. */
export function fitFrame(box: { w: number; h: number }, css: { w: number; h: number }): { w: number; h: number; scale: number } {
  if (!(css.w > 0 && css.h > 0 && box.w > 0 && box.h > 0)) return { w: 0, h: 0, scale: 1 }
  const scale = Math.min(1, box.w / css.w, box.h / css.h)
  return { w: css.w * scale, h: css.h * scale, scale }
}

/** A point on the canvas (its own CSS px) → the app page's CSS px. */
export function toPage(x: number, y: number, scale: number): { x: number; y: number } {
  const k = scale > 0 ? scale : 1
  return { x: Math.round((x / k) * 100) / 100, y: Math.round((y / k) * 100) / 100 }
}

/** CDP's modifier bits: alt 1, ctrl 2, meta 4, shift 8. */
export function cdpModifiers(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): number {
  return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0)
}

/** DOM `MouseEvent.button` → CDP's button name. */
export function cdpButton(button: number): 'left' | 'middle' | 'right' | 'none' {
  return button === 0 ? 'left' : button === 1 ? 'middle' : button === 2 ? 'right' : 'none'
}

/** A DOM key event → CDP input. A printable key with no ⌘/⌃ carries `text`, which is what inserts it;
 *  the app's own shortcuts (⌘S) go through as keys without text. */
export function keyInput(
  e: { key: string; code: string; keyCode: number; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  type: 'keyDown' | 'keyUp',
): Extract<CdpInput, { kind: 'key' }> {
  const printable = e.key.length === 1 && !e.metaKey && !e.ctrlKey
  const text = type === 'keyDown' ? (printable ? e.key : e.key === 'Enter' ? '\r' : undefined) : undefined
  return { kind: 'key', type, key: e.key, code: e.code, text, keyCode: e.keyCode, modifiers: cdpModifiers(e) }
}

/** What the Electron source knows about a lane's app, as `usePreviewElectron` holds it. */
export interface ElectronWindowState {
  /** The debugging port reserved for this lane; null when its project is not an Electron app. */
  port: number | null
  /** Whether main has said yet if this lane has a port: until then, null is not an answer. */
  answered: boolean
  /** A retry is reading the app's windows again. */
  checking: boolean
  targets: CdpTarget[]
  attachedId: string | null
  /** The window whose attach has no answer yet. */
  attachingId: string | null
  /** That attach has had no answer for `electronTiming.slowMs`. */
  slow: boolean
  error: string | null
  /** The name of the window this lane last had attached, for a lost connection's message. */
  lastName: string | null
}

/** A window as the bar names it: its title, or its address when it has none. */
export function windowName(t: Pick<CdpTarget, 'title' | 'url'>): string {
  return t.title.trim() || t.url
}

/** THE ONE STATE the Electron source is in, for its row and for the page area. In this order, because
 *  the earlier ones are the more specific: an attach under way is said to be that, never "no app is
 *  answering", which the page area used to say for as long as the attach took (Review #6441 N1). */
export type ElectronPhase =
  | { kind: 'looking' }
  | { kind: 'attached'; name: string }
  | { kind: 'attaching'; name: string; slow: boolean }
  | { kind: 'error'; name: string | null; reason: string }
  | { kind: 'none' }
  | { kind: 'choose'; count: number }

export function electronPhase(s: ElectronWindowState): ElectronPhase {
  const named = (id: string | null) => { const t = s.targets.find((x) => x.id === id); return t ? windowName(t) : null }
  if (!s.answered || s.checking) return { kind: 'looking' }
  if (s.attachingId) return { kind: 'attaching', name: named(s.attachingId) ?? 'the app', slow: s.slow }
  if (s.attachedId) return { kind: 'attached', name: named(s.attachedId) ?? s.lastName ?? 'App window' }
  if (s.error) return { kind: 'error', name: s.lastName, reason: s.error }
  if (s.targets.length === 0) return { kind: 'none' }
  if (s.targets.length > 1) return { kind: 'choose', count: s.targets.length }
  // One window, about to be attached by the hook.
  return { kind: 'attaching', name: windowName(s.targets[0]), slow: false }
}

/** `900 × 620`, in whole CSS px; empty before the first frame. */
export function windowSizeText(css: { w: number; h: number }): string {
  return css.w > 0 && css.h > 0 ? `${Math.round(css.w)} \u00d7 ${Math.round(css.h)}` : ''
}
