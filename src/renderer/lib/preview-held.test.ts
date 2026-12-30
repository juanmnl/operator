import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { forgetHeld, forgetHeldLane, heldDrafts, heldPicks, pickTaken } from './preview-held'

let deleted: string[][]
const shot = (id: string) => ({ path: `/shots/${id}.png`, w: 10, h: 10 })
const draft = (id: string, isNew: boolean) => ({ id, xPct: 1, yPct: 1, note: 'text', route: '/', shotProject: 'p1', isNew, shot: shot(id) })
beforeEach(() => {
  deleted = []
  ;(window as unknown as { operator: unknown }).operator = { previewShotDelete: async (project: string, id: string) => { deleted.push([project, id]) } }
})
afterEach(() => { forgetHeld(); delete (window as { operator?: unknown }).operator })

describe('forgetHeldLane', () => {
  it('drops what the lane held, with its screenshots, and leaves another lane alone', () => {
    heldDrafts.set('main-a', draft('n1', true)); heldDrafts.set('main-b', draft('n2', true))
    heldPicks.set('main-a', { id: 'pick-1', shotProject: 'p1', msg: 'm', shot: '/shots/pick-1.png' }); pickTaken.add('main-a')
    forgetHeldLane('main-a')
    expect([heldDrafts.get('main-a'), heldPicks.get('main-a'), pickTaken.has('main-a')]).toEqual([null, null, false])
    expect(heldDrafts.get('main-b')?.id).toBe('n2')
    expect(deleted).toEqual([['p1', 'n1'], ['p1', 'pick-1']])
  })

  it("keeps the screenshot of a stored note that was only open: the note still has it", () => {
    heldDrafts.set('main-a', draft('n1', false))
    forgetHeldLane('main-a')
    expect(heldDrafts.get('main-a')).toBeNull()
    expect(deleted).toEqual([])
  })
})
