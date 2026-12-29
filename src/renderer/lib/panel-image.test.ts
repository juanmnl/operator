import { describe, it, expect } from 'vitest'
import { openPanelImage, closedPanelImage, createPanelImageViews, type PanelImage } from './panel-image'
import { FIT_VIEW, type ImageView } from './image-zoom'

describe('the image a session has open in the side panel', () => {
  it('a first click opens the path with sequence 1', () => {
    expect(openPanelImage({}, 's1', '/tmp/shot.png')).toEqual({ s1: { path: '/tmp/shot.png', seq: 1 } })
  })

  // Review #4814 M4: the same path clicked again left the state unchanged, so the panel did not
  // read the rewritten file.
  it('the same path clicked again is a new state with a higher sequence', () => {
    const a = openPanelImage({}, 's1', '/tmp/shot.png')
    const b = openPanelImage(a, 's1', '/tmp/shot.png')
    expect(b).not.toBe(a)
    expect(b.s1).toEqual({ path: '/tmp/shot.png', seq: 2 })
  })

  it('another path in the same session also moves the sequence on', () => {
    const a = openPanelImage({}, 's1', '/tmp/a.png')
    expect(openPanelImage(a, 's1', '/tmp/b.png').s1).toEqual({ path: '/tmp/b.png', seq: 2 })
  })

  it('sessions are separate', () => {
    const a = openPanelImage({}, 's1', '/tmp/a.png')
    const b = openPanelImage(a, 's2', '/tmp/b.png')
    expect(b).toEqual({ s1: { path: '/tmp/a.png', seq: 1 }, s2: { path: '/tmp/b.png', seq: 1 } })
  })

  it('closing removes the session, and is the same object when it had no image', () => {
    const a: Record<string, PanelImage> = openPanelImage({}, 's1', '/tmp/a.png')
    expect(closedPanelImage(a, 's1')).toEqual({})
    expect(closedPanelImage(a, 's9')).toBe(a)
  })
})

describe('the zoom of a session\'s image', () => {
  const zoomed: ImageView = { mode: 'free', scale: 2, cx: 0.3, cy: 0.6 }

  it('is the fit until the user zooms, then what was kept for that path', () => {
    const views = createPanelImageViews()
    views.opened('s1', '/tmp/a.png')
    expect(views.get('s1', '/tmp/a.png')).toBe(FIT_VIEW)
    views.set('s1', '/tmp/a.png', zoomed)
    expect(views.get('s1', '/tmp/a.png')).toBe(zoomed)
  })

  it('the same path clicked again keeps its zoom', () => {
    const views = createPanelImageViews()
    views.opened('s1', '/tmp/a.png')
    views.set('s1', '/tmp/a.png', zoomed)
    views.opened('s1', '/tmp/a.png')
    expect(views.get('s1', '/tmp/a.png')).toBe(zoomed)
  })

  it('another path starts from the fit, and going back to the first does too', () => {
    const views = createPanelImageViews()
    views.opened('s1', '/tmp/a.png')
    views.set('s1', '/tmp/a.png', zoomed)
    views.opened('s1', '/tmp/b.png')
    expect(views.get('s1', '/tmp/b.png')).toBe(FIT_VIEW)
    views.opened('s1', '/tmp/a.png')
    expect(views.get('s1', '/tmp/a.png')).toBe(FIT_VIEW)
  })

  it('a late write for the path the session no longer shows is dropped', () => {
    const views = createPanelImageViews()
    views.opened('s1', '/tmp/a.png')
    views.opened('s1', '/tmp/b.png')
    views.set('s1', '/tmp/a.png', zoomed)
    expect(views.get('s1', '/tmp/b.png')).toBe(FIT_VIEW)
    expect(views.get('s1', '/tmp/a.png')).toBe(FIT_VIEW)
  })

  it('sessions are separate, and closing forgets the zoom', () => {
    const views = createPanelImageViews()
    views.opened('s1', '/tmp/a.png')
    views.opened('s2', '/tmp/a.png')
    views.set('s1', '/tmp/a.png', zoomed)
    expect(views.get('s2', '/tmp/a.png')).toBe(FIT_VIEW)
    views.forget('s1')
    views.opened('s1', '/tmp/a.png')
    expect(views.get('s1', '/tmp/a.png')).toBe(FIT_VIEW)
  })

  it('a write before any open is dropped', () => {
    const views = createPanelImageViews()
    views.set('s1', '/tmp/a.png', zoomed)
    expect(views.get('s1', '/tmp/a.png')).toBe(FIT_VIEW)
  })
})
