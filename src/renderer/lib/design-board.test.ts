import { describe, it, expect } from 'vitest'
import {
  addFlow, addFrame, canAddFrame, coerceDesignBoard, fitView, frameCount, frameNotePrompt, frameUrl, layoutBoard,
  moveFrame, normalizeOrigin, normalizePath, patchFrame, removeFlow, removeFrame, starterBoard, zoomAbout,
  FRAME_GAP, MAX_FRAMES,
} from './design-board'

describe('normalizePath', () => {
  it('makes every input a path under the origin', () => {
    expect(normalizePath('')).toBe('/')
    expect(normalizePath('admin')).toBe('/admin')
    expect(normalizePath('/admin?tab=2')).toBe('/admin?tab=2')
    expect(normalizePath('http://localhost:5173/admin?x=1#top')).toBe('/admin?x=1#top')
  })
})

describe('normalizeOrigin', () => {
  it('accepts a port, a host and a full URL', () => {
    expect(normalizeOrigin('5173')).toBe('http://localhost:5173')
    expect(normalizeOrigin('localhost:3000/admin')).toBe('http://localhost:3000')
    expect(normalizeOrigin('https://example.test/x')).toBe('https://example.test')
  })
  it('refuses anything that is not http or https', () => {
    expect(normalizeOrigin('javascript://alert(1)')).toBeNull()
    expect(normalizeOrigin('file:///etc/passwd')).toBeNull()
    expect(normalizeOrigin('')).toBeNull()
    expect(normalizeOrigin(undefined)).toBeNull()
  })
})

describe('coerceDesignBoard', () => {
  it('reads nothing as an empty board', () => {
    expect(coerceDesignBoard(undefined)).toEqual({ flows: [] })
    expect(coerceDesignBoard({ flows: 'no' })).toEqual({ flows: [] })
  })
  it('clamps sizes, fixes paths and drops entries with no id', () => {
    const b = coerceDesignBoard({
      origin: 'javascript://x',
      flows: [{ id: 'f', name: 'Main', frames: [
        { id: 'a', label: 'A', path: 'home', width: 5, height: 99999 },
        { label: 'no id', path: '/', width: 100, height: 100 },
      ] }, { name: 'no id', frames: [] }],
    })
    expect(b).toEqual({ flows: [{ id: 'f', name: 'Main', frames: [{ id: 'a', label: 'A', path: '/home', width: 200, height: 4000 }] }] })
  })
})

describe('editing a board', () => {
  it('starts with the home route on a desktop and a phone', () => {
    const b = starterBoard()
    expect(b.flows).toHaveLength(1)
    expect(b.flows[0].frames.map((f) => [f.path, f.width])).toEqual([['/', 1440], ['/', 390]])
  })
  it('a new screen copies the viewport and path of the one before it', () => {
    let b = starterBoard()
    b = addFrame(b, b.flows[0].id)
    expect(b.flows[0].frames[2]).toMatchObject({ path: '/', width: 390, height: 844 })
  })
  it('patches, moves and removes a frame', () => {
    let b = starterBoard()
    const [first, second] = b.flows[0].frames
    b = patchFrame(b, first.id, { path: 'settings', width: 100 })
    expect(b.flows[0].frames[0]).toMatchObject({ path: '/settings', width: 200, height: 900 })
    b = moveFrame(b, first.id, 1)
    expect(b.flows[0].frames.map((f) => f.id)).toEqual([second.id, first.id])
    expect(moveFrame(b, first.id, 1)).toEqual(b)
    b = removeFrame(b, second.id)
    expect(frameCount(b)).toBe(1)
    expect(removeFlow(b, b.flows[0].id).flows).toEqual([])
  })
  it('stops adding at the frame limit', () => {
    let b = addFlow({ flows: [] })
    for (let i = 0; i < MAX_FRAMES + 5; i++) b = addFrame(b, b.flows[0].id)
    expect(frameCount(b)).toBe(MAX_FRAMES)
    expect(canAddFrame(b)).toBe(false)
  })
})

describe('layout and view', () => {
  it('lays a flow out left to right and stacks flows', () => {
    let b = starterBoard()
    b = addFlow(b, 'Second')
    b = addFrame(b, b.flows[1].id, { width: 800, height: 600 })
    const l = layoutBoard(b)
    expect(l.frames[1].x).toBe(1440 + FRAME_GAP)
    expect(l.frames[2].y).toBeGreaterThan(l.frames[0].y + 900)
    expect(l.flows).toHaveLength(2)
  })
  it('fits the board inside the viewport and never enlarges past 100%', () => {
    const v = fitView({ width: 4000, height: 1000 }, { width: 1000, height: 800 })
    expect(v.zoom).toBeCloseTo((1000 - 96) / 4000)
    expect(v.x + 4000 * v.zoom).toBeLessThanOrEqual(1000)
    expect(fitView({ width: 100, height: 100 }, { width: 1000, height: 800 }).zoom).toBe(1)
  })
  it('zooms about the cursor', () => {
    const v = zoomAbout({ zoom: 1, x: 0, y: 0 }, 2, { x: 100, y: 50 })
    // The board point under the cursor before (100, 50) is still under it after.
    expect((100 - v.x) / v.zoom).toBe(100)
    expect((50 - v.y) / v.zoom).toBe(50)
  })
})

describe('frameNotePrompt', () => {
  it('names the screen, its address and its size', () => {
    const b = starterBoard()
    const text = frameNotePrompt('http://localhost:5173', b.flows[0], b.flows[0].frames[1], '  the header overlaps the logo ')
    expect(text).toBe('Design note on the screen "Home, phone" (http://localhost:5173/, 390×844, flow "Main"): the header overlaps the logo')
    expect(frameUrl(null, b.flows[0].frames[0])).toBeNull()
  })
})
