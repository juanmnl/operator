// The image each session has open in the side panel's Image tab: a path from a link in the lane's
// terminal, and a sequence number. Pure, so the rule is tested (panel-image.test.ts).
//
// THE SEQUENCE NUMBER GOES UP ON EVERY CLICK, the same path included. An agent often writes its
// screenshot to one path again and again. Keyed by the path alone, a second click on the new link
// changed nothing, and the panel kept the old picture and the old size while the hover card showed
// the new one (Review #4814 M4). ImagePanel reads the file again whenever the number changes.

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
