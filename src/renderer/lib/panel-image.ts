// The image each session has open in the side panel's Image tab: a path from a link in the lane's
// terminal, and a sequence number. Pure, so the rule is tested (panel-image.test.ts).
//
// THE SEQUENCE NUMBER GOES UP ON EVERY CLICK, the same path included. An agent often writes its
// screenshot to one path again and again. Keyed by the path alone, a second click on the new link
// changed nothing, and the panel kept the old picture and the old size while the hover card showed
// the new one (Review #4814 M4). ImagePanel reads the file again whenever the number changes.

import { FIT_VIEW, type ImageView } from './image-zoom'

export interface PanelImage {
  path: string
  /** Counts the clicks that opened an image in this session. Starts at 1. */
  seq: number
}

/** A link to `path` was clicked in session `sid`. Always a new object with a higher `seq`. */
export function openPanelImage(prev: Readonly<Record<string, PanelImage>>, sid: string, path: string): Record<string, PanelImage> {
  return { ...prev, [sid]: { path, seq: (prev[sid]?.seq ?? 0) + 1 } }
}

/** The session's image was closed. The same object when it had none. */
export function closedPanelImage(prev: Readonly<Record<string, PanelImage>>, sid: string): Record<string, PanelImage> {
  if (!(sid in prev)) return prev as Record<string, PanelImage>
  const next = { ...prev }
  delete next[sid]
  return next
}

// THE ZOOM OF EACH SESSION'S IMAGE (lib/image-zoom). Kept here and not in React state: a pinch
// changes it every frame, and state at this level would draw the whole dashboard each time. The
// Image tab reads it when it is shown and writes it as the user zooms, so it survives a switch to
// another tab or lane and back.
//
// It belongs to one path. Opening another path in the session starts from the fit; the same path
// clicked again keeps its zoom, because the usual case is an agent that wrote its screenshot
// again and a user who is looking at one part of it. A write for a path the session no longer
// shows is dropped: the tab hands over its last view as it goes away, which can be after the
// next image was opened.

export interface PanelImageViews {
  /** A link to `path` was clicked in session `sid`. */
  opened(sid: string, path: string): void
  /** The view to show `path` with: the fit unless this path has one. */
  get(sid: string, path: string): ImageView
  set(sid: string, path: string, view: ImageView): void
  /** The session's image was closed. */
  forget(sid: string): void
}

export function createPanelImageViews(): PanelImageViews {
  const bySession = new Map<string, { path: string; view: ImageView }>()
  return {
    opened(sid, path) {
      if (bySession.get(sid)?.path !== path) bySession.set(sid, { path, view: FIT_VIEW })
    },
    get(sid, path) {
      const cur = bySession.get(sid)
      return cur && cur.path === path ? cur.view : FIT_VIEW
    },
    set(sid, path, view) {
      const cur = bySession.get(sid)
      if (cur && cur.path === path) cur.view = view
    },
    forget(sid) { bySession.delete(sid) },
  }
}
