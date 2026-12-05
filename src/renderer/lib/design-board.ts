import type { DesignBoard, DesignFlow, DesignFrame } from '../../shared/types'

// The Design view's board, as pure data operations. The board is stored on the project
// (`Project.design`), so every function here returns a new board and DashboardView writes it back
// through the one project-update path.

export const VIEWPORTS = [
  { id: 'desktop', label: 'Desktop', width: 1440, height: 900 },
  { id: 'laptop', label: 'Laptop', width: 1280, height: 800 },
  { id: 'tablet', label: 'Tablet', width: 768, height: 1024 },
  { id: 'phone', label: 'Phone', width: 390, height: 844 },
] as const

/** Sizes a stored frame may have. Outside this a frame is either invisible or a memory problem. */
const MIN_SIDE = 200
const MAX_SIDE = 4000
/** Each frame is a live copy of the page. More than this on one board costs more memory than a
 *  board is worth, so adding stops here and the view says so. */
export const MAX_FRAMES = 24

export const FRAME_GAP = 96
export const FLOW_GAP = 140
export const FRAME_HEADER_H = 34

let counter = 0
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`

const clampSide = (n: unknown, fallback: number) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(MAX_SIDE, Math.max(MIN_SIDE, Math.round(n))) : fallback

/** `/admin`, `admin`, `http://localhost:5173/admin?x=1` and `  ` all become a path under the origin. */
export function normalizePath(input: string): string {
  const t = input.trim()
  if (!t) return '/'
  if (/^https?:\/\//i.test(t)) {
    try { const u = new URL(t); return `${u.pathname}${u.search}${u.hash}` || '/' } catch { return '/' }
  }
  return t.startsWith('/') ? t : `/${t}`
}

/** An origin the frames can be loaded from, or null. Only http(s): a `javascript:` or `file:` URL
 *  typed into the field must not reach an iframe's `src`. */
export function normalizeOrigin(input: string | null | undefined): string | null {
  const t = (input ?? '').trim()
  if (!t) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : /^\d+$/.test(t) ? `http://localhost:${t}` : `http://${t}`
  try {
    const u = new URL(withScheme)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null
  } catch { return null }
}

export function frameUrl(origin: string | null, frame: Pick<DesignFrame, 'path'>): string | null {
  return origin ? `${origin}${normalizePath(frame.path)}` : null
}

/** What is on disk, made safe to draw. Unknown shapes are dropped, not repaired into guesses. */
export function coerceDesignBoard(raw: unknown): DesignBoard {
  const r = (raw ?? {}) as Partial<DesignBoard>
  const flows: DesignFlow[] = []
  for (const f of Array.isArray(r.flows) ? r.flows : []) {
    if (!f || typeof f.id !== 'string') continue
    const frames: DesignFrame[] = []
    for (const fr of Array.isArray(f.frames) ? f.frames : []) {
      if (!fr || typeof fr.id !== 'string') continue
      frames.push({
        id: fr.id,
        label: typeof fr.label === 'string' ? fr.label : '',
        path: normalizePath(typeof fr.path === 'string' ? fr.path : '/'),
        width: clampSide(fr.width, 1440),
        height: clampSide(fr.height, 900),
      })
    }
    flows.push({ id: f.id, name: typeof f.name === 'string' ? f.name : '', frames })
  }
  const origin = normalizeOrigin(r.origin) ?? undefined
  return origin ? { origin, flows } : { flows }
}

export const frameCount = (b: DesignBoard) => b.flows.reduce((n, f) => n + f.frames.length, 0)
export const canAddFrame = (b: DesignBoard) => frameCount(b) < MAX_FRAMES

export function addFlow(b: DesignBoard, name = ''): DesignBoard {
  return { ...b, flows: [...b.flows, { id: newId('flow'), name: name || `Flow ${b.flows.length + 1}`, frames: [] }] }
}

export function addFrame(b: DesignBoard, flowId: string, init: Partial<Omit<DesignFrame, 'id'>> = {}): DesignBoard {
  if (!canAddFrame(b)) return b
  return {
    ...b,
    flows: b.flows.map((f) => {
      if (f.id !== flowId) return f
      // A new screen starts as a copy of the last one's viewport: a flow is usually one device.
      const last = f.frames[f.frames.length - 1]
      const frame: DesignFrame = {
        id: newId('frame'),
        label: init.label ?? '',
        path: normalizePath(init.path ?? last?.path ?? '/'),
        width: clampSide(init.width, last?.width ?? 1440),
        height: clampSide(init.height, last?.height ?? 900),
      }
      return { ...f, frames: [...f.frames, frame] }
    }),
  }
}

export function patchFrame(b: DesignBoard, frameId: string, patch: Partial<Omit<DesignFrame, 'id'>>): DesignBoard {
  return {
    ...b,
    flows: b.flows.map((f) => ({
      ...f,
      frames: f.frames.map((fr) => fr.id !== frameId ? fr : {
        ...fr,
        ...(patch.label !== undefined ? { label: patch.label } : {}),
        ...(patch.path !== undefined ? { path: normalizePath(patch.path) } : {}),
        ...(patch.width !== undefined ? { width: clampSide(patch.width, fr.width) } : {}),
        ...(patch.height !== undefined ? { height: clampSide(patch.height, fr.height) } : {}),
      }),
    })),
  }
}

export function removeFrame(b: DesignBoard, frameId: string): DesignBoard {
  return { ...b, flows: b.flows.map((f) => ({ ...f, frames: f.frames.filter((fr) => fr.id !== frameId) })) }
}

export function renameFlow(b: DesignBoard, flowId: string, name: string): DesignBoard {
  return { ...b, flows: b.flows.map((f) => (f.id === flowId ? { ...f, name } : f)) }
}

export function removeFlow(b: DesignBoard, flowId: string): DesignBoard {
  return { ...b, flows: b.flows.filter((f) => f.id !== flowId) }
}

/** Move a frame one place left or right inside its flow. */
export function moveFrame(b: DesignBoard, frameId: string, by: -1 | 1): DesignBoard {
  return {
    ...b,
    flows: b.flows.map((f) => {
      const i = f.frames.findIndex((fr) => fr.id === frameId)
      const j = i + by
      if (i < 0 || j < 0 || j >= f.frames.length) return f
      const frames = [...f.frames]
      ;[frames[i], frames[j]] = [frames[j], frames[i]]
      return { ...f, frames }
    }),
  }
}

/** The board a project starts with: the home route on a desktop and on a phone. */
export function starterBoard(): DesignBoard {
  let b = addFlow({ flows: [] }, 'Main')
  const flowId = b.flows[0].id
  b = addFrame(b, flowId, { label: 'Home', path: '/', width: 1440, height: 900 })
  b = addFrame(b, flowId, { label: 'Home, phone', path: '/', width: 390, height: 844 })
  return b
}

export interface PlacedFrame { flowId: string; frame: DesignFrame; x: number; y: number; index: number }
export interface PlacedFlow { flow: DesignFlow; y: number; height: number; width: number }

/** Where everything sits, in board pixels. Flows are rows; a row is as tall as its tallest frame. */
export function layoutBoard(b: DesignBoard): { frames: PlacedFrame[]; flows: PlacedFlow[]; width: number; height: number } {
  const frames: PlacedFrame[] = []
  const flows: PlacedFlow[] = []
  let y = 0
  let width = 0
  for (const flow of b.flows) {
    let x = 0
    let tallest = 0
    flow.frames.forEach((frame, index) => {
      frames.push({ flowId: flow.id, frame, x, y: y + 44, index })
      x += frame.width + FRAME_GAP
      tallest = Math.max(tallest, frame.height + FRAME_HEADER_H)
    })
    // Room for the "add screen" tile at the end of every row.
    const rowW = x + 240
    const rowH = 44 + Math.max(tallest, 200)
    flows.push({ flow, y, height: rowH, width: rowW })
    width = Math.max(width, rowW)
    y += rowH + FLOW_GAP
  }
  return { frames, flows, width, height: Math.max(0, y - FLOW_GAP) }
}

/** The zoom and offset that show the whole board inside a viewport, with a margin. */
export function fitView(board: { width: number; height: number }, viewport: { width: number; height: number }, margin = 48): { zoom: number; x: number; y: number } {
  if (board.width <= 0 || board.height <= 0 || viewport.width <= 0 || viewport.height <= 0) return { zoom: 1, x: margin, y: margin }
  const zoom = Math.min(1, Math.max(0.05, Math.min((viewport.width - 2 * margin) / board.width, (viewport.height - 2 * margin) / board.height)))
  return { zoom, x: (viewport.width - board.width * zoom) / 2, y: (viewport.height - board.height * zoom) / 2 }
}

/** Zoom about a point of the viewport, so the content under the cursor stays under it. */
export function zoomAbout(view: { zoom: number; x: number; y: number }, next: number, at: { x: number; y: number }): { zoom: number; x: number; y: number } {
  const zoom = Math.min(2, Math.max(0.05, next))
  const k = zoom / view.zoom
  return { zoom, x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k }
}

/** The prompt a note on a screen becomes. Names the screen the way the lane can find it. */
export function frameNotePrompt(origin: string | null, flow: DesignFlow, frame: DesignFrame, note: string): string {
  const name = frame.label.trim() || frame.path
  const where = frameUrl(origin, frame) ?? frame.path
  return `Design note on the screen "${name}" (${where}, ${frame.width}×${frame.height}, flow "${flow.name}"): ${note.trim()}`
}
