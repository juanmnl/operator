// A PASTE THAT NEVER BECAME A TURN HOLDS WHAT COMES NEXT (review 2 N3, 2026-12-08).
//
// The rescue Return was removed on 2026-12-07, so a paste that sits unsubmitted in a lane's composer
// stays there. The next Operator message, pasted after it, would be submitted with it as one turn.
// The queue now flags the lane as holding a draft when a submission ends unconfirmed, so the draft
// hold applies to what follows and the pane says why.
import { describe, it, expect } from 'vitest'
import { createSubmitQueue, submitSequence, RESCUE_AFTER_MS } from './submit-queue'
import { markStranded, strandedSubmission, hasUnsentInput, clearUnsentInput, noteDraftKey, notePaste, restoreDrafts, draftUnknown } from './lane-keystrokes'

/** Virtual time whose sleeps yield to the event loop, so a test can change state while the queue
 *  waits. */
function clock() {
  let t = 0
  return {
    now: () => t,
    sleep: (ms: number) => new Promise<void>((r) => setTimeout(() => { t += ms; r() }, 0)),
  }
}
const turns = (n = 20) => new Promise<void>(async (r) => { for (let i = 0; i < n; i++) await new Promise((x) => setTimeout(x, 0)); r() })

let seq = 0
/** A fresh terminal id per test: the draft flags are module state. */
const fresh = () => `stranded-${++seq}`

function harness(opts: { result?: 'written' | 'gone' } = {}) {
  const c = clock()
  const writes: Array<{ id: string; data: string }> = []
  const marks: Array<{ id: string; text: string; at: number }> = []
  const lost: string[] = []
  const q = createSubmitQueue({
    write: (id, data) => { writes.push({ id, data }); return opts.result ?? 'written' },
    hasUnsentInput,
    clearUnsentInput,
    markUnsentInput: (id, text, at) => { marks.push({ id, text, at }); markStranded(id, text, at) },
    onUndelivered: (_id, text) => { lost.push(text) },
    ...c,
  })
  return { q, writes, marks, lost, c }
}

describe('the lane keystrokes side', () => {
  it('flags the lane as holding a draft, with the text and when it was written', () => {
    const id = fresh()
    markStranded(id, 'the task', 1000)
    expect(hasUnsentInput(id)).toBe(true)
    expect(strandedSubmission(id)).toEqual({ text: 'the task', at: 1000 })
  })

  it('Enter or Ctrl+C in the pane clears it, as any draft', () => {
    const a = fresh()
    markStranded(a, 'x', 1)
    noteDraftKey(a, { key: 'Enter' })
    expect(hasUnsentInput(a)).toBe(false)
    expect(strandedSubmission(a)).toBeUndefined()
    const b = fresh()
    markStranded(b, 'x', 1)
    noteDraftKey(b, { key: 'c', ctrlKey: true })
    expect(hasUnsentInput(b)).toBe(false)
  })

  it('a key typed into it makes it the person\'s draft', () => {
    const id = fresh()
    markStranded(id, 'x', 1)
    noteDraftKey(id, { key: 'a' })
    expect(hasUnsentInput(id)).toBe(true)
    expect(strandedSubmission(id)).toBeUndefined()
    const p = fresh()
    markStranded(p, 'x', 1)
    notePaste(p, 'more')
    expect(strandedSubmission(p)).toBeUndefined()
  })

  it('leaves a draft the person already has as theirs', () => {
    const id = fresh()
    noteDraftKey(id, { key: 'h' })
    markStranded(id, 'x', 1)
    expect(strandedSubmission(id)).toBeUndefined()
    expect(hasUnsentInput(id)).toBe(true)
  })

  it('a newer stranded message replaces the older one', () => {
    const id = fresh()
    markStranded(id, 'one', 1)
    markStranded(id, 'two', 2)
    expect(strandedSubmission(id)).toEqual({ text: 'two', at: 2 })
  })

  it('is cleared with the lane\'s draft, and after a reload reads as an unknown draft', () => {
    const a = fresh()
    markStranded(a, 'x', 1)
    clearUnsentInput(a)
    expect(hasUnsentInput(a)).toBe(false)
    expect(strandedSubmission(a)).toBeUndefined()
    const b = fresh()
    markStranded(b, 'x', 1)
    restoreDrafts([b])
    expect(strandedSubmission(b)).toBeUndefined()
    expect(draftUnknown(b)).toBe(true)
  })
})

describe('the queue flags a submission that ended unconfirmed', () => {
  it('an idle lane: flagged when the wait ends, before the next message is pasted, which then waits', async () => {
    const { q, writes, marks, lost } = harness()
    const id = fresh()
    q.observable(id)
    await q.submit(id, 'first')
    // The chain gave up waiting for the turn: the lane is flagged before the next write.
    expect(marks).toEqual([{ id, text: 'first', at: 0 }])
    expect(hasUnsentInput(id)).toBe(true)
    const second = q.submit(id, 'second')
    await turns(40)
    expect(writes.map((w) => w.data)).toEqual([submitSequence('first')])
    expect(q.heldForDraft(id)).toBe(1)
    // The person sends what is in the composer; the second message goes in on its own.
    noteDraftKey(id, { key: 'Enter' })
    await turns(40)
    expect(writes.map((w) => w.data)).toEqual([submitSequence('first'), submitSequence('second')])
    await second
    await q.idle()
    expect(lost).toContain('first')
  })

  it('a working lane: not flagged while it may still take the message into its queue; flagged at the verdict', async () => {
    const { q, marks, lost } = harness()
    const id = fresh()
    q.observable(id)
    q.busy(id, true)
    await q.submit(id, 'first')
    expect(marks).toEqual([])
    expect(hasUnsentInput(id)).toBe(false)
    q.busy(id, false)
    await q.idle()
    expect(lost).toEqual(['first'])
    expect(marks.map((m) => m.text)).toEqual(['first'])
    expect(hasUnsentInput(id)).toBe(true)
  })

  it('a confirmed submission flags nothing', async () => {
    const { q, marks, c } = harness()
    const id = fresh()
    q.observable(id)
    const p = q.submit(id, 'first')
    await turns(5)
    q.confirm(id)
    await p
    await q.idle()
    expect(marks).toEqual([])
    expect(hasUnsentInput(id)).toBe(false)
    expect(c.now()).toBeLessThan(RESCUE_AFTER_MS)
  })

  it('a lane nobody tails flags nothing: silence there says nothing', async () => {
    const { q, marks } = harness()
    const id = fresh()
    await q.submit(id, 'first')
    await q.idle()
    expect(marks).toEqual([])
    expect(hasUnsentInput(id)).toBe(false)
  })

  it('a write main answered `gone` flags nothing: there is no composer left', async () => {
    const { q, marks, lost } = harness({ result: 'gone' })
    const id = fresh()
    q.observable(id)
    await q.submit(id, 'first')
    await q.idle()
    expect(marks).toEqual([])
    expect(lost).toEqual(['first'])
  })

})

describe('wiring', () => {
  const view = (import.meta.glob('../views/DashboardView.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../views/DashboardView.tsx']
  const queueSrc = (import.meta.glob('./submit-queue.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['./submit-queue.ts']
  const notice = (import.meta.glob('../components/terminal/DraftHoldNotice.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../components/terminal/DraftHoldNotice.tsx']

  it('the app-wide queue flags the lane through lane-keystrokes', () => {
    expect(queueSrc).toMatch(/export const submitQueue = createSubmitQueue\(\{[\s\S]*markUnsentInput: markStranded,/)
  })

  it('a later transcript record of the text clears the flag', () => {
    expect(view).toMatch(/const stranded = strandedSubmission\(s\.terminalId\)\s+if \(stranded && matchSubmission\(stranded\.text, promptsSince\(\[\.\.\.\(s\.messages \?\? \[\]\), \.\.\.\(s\.queued \?\? \[\]\)\], stranded\.at\)\) === 'delivered'\) \{\s+clearUnsentInput\(s\.terminalId\)/)
  })

  it('the pane says why the messages wait', () => {
    expect(notice).toMatch(/strandedSubmission\(terminalId\)/)
    expect(notice).toMatch(/an earlier message from Operator may still be in this lane’s composer/)
  })
})
