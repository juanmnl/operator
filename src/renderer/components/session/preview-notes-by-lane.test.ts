import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { forgetHeldLane, heldDrafts, heldPicks } from '../../lib/preview-held'
import { click, installPanelGlobals, layOut, mountPanel, removePanelGlobals, settle, storeView, type, type PanelHarness } from './preview-panel-harness'

// M2 of Review #6419: a note written in lane A and not sent followed the user to lane B, and "→ Console"
// sent it to B's agent with B's address.

let panel: PanelHarness
let undo: () => void
let pick: (data: string) => void
let shots: { id: string; done: () => void }[]
let deleted: string[]
let holdShots: boolean
const LANES = { a: { reserved: 1423 }, b: { reserved: 1424 } }
const card = () => panel.host.querySelector<HTMLElement>('[data-annotation-card]')
const pickCard = () => panel.host.querySelector<HTMLElement>('[data-pending-pick]')
const text = () => card()!.querySelector('textarea')!
/** The card is drawn once the page has answered, which on a busy machine takes longer than `settle`. */
const cardIsBack = async () => { for (let i = 0; i < 40 && !card(); i++) await settle() }
const notes = (sid: string) => JSON.parse(localStorage.getItem(`operator.preview.annotations.main-main-${sid}`) ?? '[]') as { note: string; url: string; shot?: unknown }[]

beforeEach(() => {
  shots = []
  deleted = []
  holdShots = false
  installPanelGlobals({
    onPreviewPick: (cb: (data: string) => void) => { pick = cb; return () => {} },
    previewShotCapture: ({ id }: { id: string }) => new Promise((done) => {
      const answer = () => done({ path: `/shots/${id}.png`, width: 10, height: 10, thumb: 'data:,' })
      if (holdShots) shots.push({ id, done: answer })
      else answer()
    }),
    previewShotDelete: async (_p: string, id: string) => { deleted.push(id) },
    previewShotImage: async () => 'data:,',
  })
  undo = layOut({ w: 426, h: 535 }, 190)
})
afterEach(() => { panel.unmount(); undo(); removePanelGlobals() })

describe('M2: a note that was not sent stays with its lane', () => {
  // Lane B in each mode: the card used to appear over all of them.
  for (const mode of ['interact', 'annotate', 'inspect'] as const) {
    it(`the card is gone in lane B, in ${mode}, and is back in lane A with its text`, async () => {
      storeView('a', { mode: 'annotate' })
      storeView('b', { mode })
      panel = await mountPanel(LANES, 'a')
      await panel.clickPage(50, 60)
      await type(text(), 'about lane a')
      await panel.setLane('b')
      expect(card()).toBeNull()
      expect(panel.host.textContent).not.toContain('about lane a')
      await panel.setLane('a')
      await cardIsBack()
      expect(text().value).toBe('about lane a')
      // Coming back does not take the keyboard: the user may be about to type in the Console.
      expect(document.activeElement).not.toBe(text())
      await click(panel.button('→ Console'))
      expect(panel.sent.map((s) => s.lane)).toEqual(['a'])
      expect(panel.sent[0].text).toContain('http://localhost:1423')
      expect(panel.sent[0].images).toHaveLength(1)
      expect([notes('a').length, notes('b').length]).toEqual([1, 0])
    })
  }

  it('each lane has its own card', async () => {
    storeView('a', { mode: 'annotate' })
    storeView('b', { mode: 'annotate' })
    panel = await mountPanel(LANES, 'a')
    await panel.clickPage(50, 60)
    expect(document.activeElement).toBe(text())
    await type(text(), 'for a')
    await panel.setLane('b')
    await panel.clickPage(70, 80)
    await type(text(), 'for b')
    await click(panel.button('Save'))
    await panel.setLane('a')
    expect(text().value).toBe('for a')
    await click(panel.button('Save'))
    expect([notes('a'), notes('b')].map((l) => l.map((n) => [n.note, n.url]))).toEqual([[['for a', 'http://localhost:1423']], [['for b', 'http://localhost:1424']]])
  })

  // The next lane may show no Preview at all, and the Preview may be moved: the panel is then unmounted.
  it('the card is there after the panel was unmounted', async () => {
    storeView('a', { mode: 'annotate' })
    panel = await mountPanel(LANES, 'a')
    await panel.clickPage(50, 60)
    await type(text(), 'about lane a')
    await panel.moveSlot()
    expect(text().value).toBe('about lane a')
    panel.unmount()
    panel = await mountPanel(LANES, 'b')
    expect(card()).toBeNull()
    await panel.setLane('a')
    expect(text().value).toBe('about lane a')
    await click(panel.button('Cancel'))
    await panel.moveSlot()
    expect(card()).toBeNull()
  })

  it('a note whose screenshot is still being taken opens in its own lane, without a picture of the other', async () => {
    holdShots = true
    storeView('a', { mode: 'annotate' })
    panel = await mountPanel(LANES, 'a')
    await panel.clickPage(50, 60)
    expect(shots).toHaveLength(1)
    await panel.setLane('b')
    await act(async () => { shots[0].done() })
    await settle()
    expect(card()).toBeNull()
    await panel.setLane('a')
    expect(card()).not.toBeNull()
    expect(card()!.querySelector('[data-annotation-thumb]')).toBeNull()
    expect(deleted).toEqual([shots[0].id])
  })

  it('the same when the user is back in its lane before the screenshot is done', async () => {
    holdShots = true
    storeView('a', { mode: 'annotate' })
    panel = await mountPanel(LANES, 'a')
    await panel.clickPage(50, 60)
    await panel.setLane('b')
    await panel.setLane('a')
    await act(async () => { shots[0].done() })
    await settle()
    expect(card()).not.toBeNull()
    expect(card()!.querySelector('[data-annotation-thumb]')).toBeNull()
    expect(deleted).toEqual([shots[0].id])
  })

  it('is not put back for a lane that was closed while its screenshot was taken', async () => {
    holdShots = true
    storeView('a', { mode: 'annotate' })
    panel = await mountPanel(LANES, 'a')
    await panel.clickPage(50, 60)
    forgetHeldLane('main-a') // what closing the lane does (DashboardView)
    await panel.setLane('b')
    await act(async () => { shots[0].done() })
    await settle()
    expect(heldDrafts.get('main-a')).toBeNull()
    expect(deleted).toContain(shots[0].id)
  })

  it('an enlarged screenshot is not left over lane B', async () => {
    storeView('a', { mode: 'annotate' })
    panel = await mountPanel(LANES, 'a')
    await panel.clickPage(50, 60)
    await click(card()!.querySelector('[data-annotation-thumb]')!)
    await settle()
    expect(panel.host.querySelector('[data-shot-enlarged]')).not.toBeNull()
    await panel.setLane('b')
    expect(panel.host.querySelector('[data-shot-enlarged]')).toBeNull()
    await panel.setLane('a')
    expect(panel.host.querySelector('[data-shot-enlarged]')).toBeNull()
  })
})

describe('M2: an Inspect note that waits stays with its lane', () => {
  const send = async (message: string) => {
    await act(async () => { pick(JSON.stringify({ message, tag: 'div' })) })
    await settle()
  }

  it('is there after the panel was unmounted, and still holds back a second pick', async () => {
    storeView('a', { mode: 'inspect' })
    panel = await mountPanel(LANES, 'a')
    await send('for a')
    await panel.moveSlot()
    expect(pickCard()!.textContent).toContain('for a')
    await send('swapped')
    expect(pickCard()!.textContent).toContain('for a')
    await click(panel.button('Discard'))
    await send('next')
    expect(pickCard()!.textContent).toContain('next')
  })

  it('is gone in lane B, which can take one of its own, and is sent to lane A', async () => {
    storeView('a', { mode: 'inspect' })
    storeView('b', { mode: 'inspect' })
    panel = await mountPanel(LANES, 'a')
    await send('for a')
    expect(pickCard()!.textContent).toContain('for a')
    await panel.setLane('b')
    expect(pickCard()).toBeNull()
    await send('for b')
    expect(pickCard()!.textContent).toContain('for b')
    await click(panel.button('→ Console'))
    expect(pickCard()).toBeNull()
    await panel.setLane('a')
    expect(pickCard()!.textContent).toContain('for a')
    // Still waiting, so a second pick does not replace it.
    await send('swapped')
    expect(pickCard()!.textContent).toContain('for a')
    await click(panel.button('→ Console'))
    expect(panel.sent.map((s) => [s.lane, s.text.split('\n')[0]])).toEqual([['b', 'for b'], ['a', 'for a']])
  })

  it('is not put back for a lane that was closed while its screenshot was taken', async () => {
    holdShots = true
    storeView('a', { mode: 'inspect' })
    panel = await mountPanel(LANES, 'a')
    await act(async () => { pick(JSON.stringify({ message: 'for a', tag: 'div', box: { x: 1, y: 1, w: 20, h: 10 } })) })
    await settle()
    forgetHeldLane('main-a')
    await panel.setLane('b')
    await act(async () => { shots[0].done() })
    await settle()
    expect(heldPicks.get('main-a')).toBeNull()
    expect(deleted).toContain(shots[0].id)
  })

  it('does not keep a screenshot that was finished after its lane was left, nor its file', async () => {
    holdShots = true
    storeView('a', { mode: 'inspect' })
    panel = await mountPanel(LANES, 'a')
    await act(async () => { pick(JSON.stringify({ message: 'for a', tag: 'div', box: { x: 1, y: 1, w: 20, h: 10 } })) })
    await settle()
    expect(shots).toHaveLength(1)
    await panel.setLane('b')
    await act(async () => { shots[0].done() })
    await settle()
    expect(deleted).toEqual([shots[0].id])
    await panel.setLane('a')
    expect(pickCard()!.textContent).toContain('for a')
    expect(pickCard()!.textContent).not.toContain('screenshot')
  })
})
