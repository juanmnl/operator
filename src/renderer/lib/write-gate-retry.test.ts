// MAIN'S GATE REFUSES A WRITE: THE QUEUE KEEPS IT AND ASKS AGAIN (review M1, 2026-12-07).
//
// Operator's writes go through `terminalSubmitWrite`, which reads the lane's session descriptor in
// main right before writing (electron/src/main/write-gate.ts). `held` means nothing was written,
// typically because a prompt opened and the session update saying so has not arrived. These pin the
// queue's half: nothing is dropped, nothing is reordered, and the retry is asked afresh.
import { describe, it, expect } from 'vitest'
import { createSubmitQueue, submitSequence, typedSequence, clearComposerSequence } from './submit-queue'

function clock() {
  let t = 0
  return {
    now: () => t,
    sleep: (ms: number) => new Promise<void>((r) => setTimeout(() => { t += ms; r() }, 0)),
  }
}

/** A gate that refuses the first `refusals` writes, then lets everything through. */
function gated(refusals: number) {
  const c = clock()
  const attempts: string[] = []
  const writes: string[] = []
  let left = refusals
  const q = createSubmitQueue({
    write: (_id, data) => {
      attempts.push(data)
      if (left > 0) { left--; return 'held' as const }
      writes.push(data)
      return 'written' as const
    },
    ...c,
  })
  return { q, attempts, writes, refuseAll: () => { left = Number.POSITIVE_INFINITY }, accept: () => { left = 0 } }
}

describe('a write main refuses', () => {
  it('submit: retried until main takes it, written once', async () => {
    const { q, attempts, writes } = gated(3)
    const p = q.submit('t1', 'hello')
    // Confirm the turn as soon as the paste is written, so no rescue CR follows.
    const timer = setInterval(() => { if (writes.length) q.confirm('t1') }, 0)
    expect(await p).toBe(true)
    clearInterval(timer)
    expect(attempts.filter((a) => a === submitSequence('hello'))).toHaveLength(4)
    expect(writes).toEqual([submitSequence('hello')])
  })

  it('submit: counted as held on a dialog while main refuses', async () => {
    const { q, refuseAll, accept } = gated(0)
    refuseAll()
    const p = q.submit('t1', 'hello')
    await new Promise((r) => setTimeout(r, 5))
    expect(q.heldForDialog('t1')).toBe(1)
    expect(q.unwritten('t1')).toBe(1)
    accept()
    // Let the write go through, then stop its rescue wait.
    while (q.unwritten('t1')) await new Promise((r) => setTimeout(r, 0))
    expect(q.heldForDialog('t1')).toBe(0)
    q.cancelNudge('t1', 'interrupt')
    await p
    expect(q.unwritten('t1')).toBe(0)
  })

  it('submit: the order of messages behind a refused one is kept', async () => {
    const { q, writes } = gated(2)
    const a = q.submit('t1', 'first')
    const b = q.submit('t1', 'second')
    const timer = setInterval(() => { if (q.pending('t1')) q.confirm('t1') }, 0)
    await Promise.all([a, b])
    clearInterval(timer)
    expect(writes).toEqual([submitSequence('first'), submitSequence('second')])
  })

  it('submit: onlyIf is asked again on the retry, and can refuse it', async () => {
    const { q, writes } = gated(1)
    let asked = 0
    const ok = await q.submit('t1', 'announce', { onlyIf: () => ++asked < 2 })
    expect(ok).toBe(false)
    expect(asked).toBe(2)
    expect(writes).toEqual([])
  })

  it('the rescue CR: held by main, then sent once main takes it', async () => {
    const c = clock()
    const writes: string[] = []
    let refuseCr = 2
    const q = createSubmitQueue({
      write: (_id, data) => {
        if (data === '\r' && refuseCr > 0) { refuseCr--; return 'held' as const }
        writes.push(data)
        return 'written' as const
      },
      ...c,
    })
    await q.submit('t1', 'hello')
    expect(writes).toEqual([submitSequence('hello'), '\r'])
  })

  it('the rescue CR: not sent when the turn is confirmed while main holds it', async () => {
    const c = clock()
    const writes: string[] = []
    let crAttempts = 0
    let q!: ReturnType<typeof createSubmitQueue>
    q = createSubmitQueue({
      write: (_id, data) => {
        if (data === '\r') {
          crAttempts++
          if (crAttempts === 2) q.confirm('t1')
          return 'held' as const
        }
        writes.push(data)
        return 'written' as const
      },
      ...c,
    })
    expect(await q.submit('t1', 'hello')).toBe(true)
    expect(writes).toEqual([submitSequence('hello')])
  })

  it('submitTyped: refused by main resolves false, nothing written', async () => {
    const { q, writes } = gated(1)
    expect(await q.submitTyped('t1', '/effort high')).toBe(false)
    expect(await q.submitTyped('t1', '/effort high')).toBe(true)
    expect(writes).toEqual([typedSequence('/effort high')])
  })

  it('draft, clearComposer and attachImages wait for main and write once', async () => {
    const { q, writes } = gated(2)
    await q.draft('t1', 'typed')
    await q.clearComposer('t1', 2)
    await q.attachImages('t1', ['/tmp/a.png'])
    expect(writes).toEqual(['\x1b[200~typed\x1b[201~', clearComposerSequence(2), '\x1b[200~/tmp/a.png\x1b[201~'])
  })

  it('a pty that has ended (`gone`) counts as written: the verdict reports it, nothing loops', async () => {
    const c = clock()
    let n = 0
    const lost: string[] = []
    const q = createSubmitQueue({ write: () => { n++; return 'gone' as const }, onUndelivered: (_id, text) => lost.push(text), ...c })
    expect(await q.submit('t1', 'hello')).toBe(true)
    await q.idle()
    expect(n).toBe(2) // the paste and the rescue CR, no retries
    expect(lost).toEqual(['hello'])
  })
})
