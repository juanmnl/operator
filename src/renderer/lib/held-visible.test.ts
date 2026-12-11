// MESSAGES HELD ON A PROMPT ARE VISIBLE AND RECOVERABLE (review M3, 2026-12-07).
//
// A message held behind a permission prompt, a question or a dialog used to be invisible: the pane
// said nothing, the dispatch record read `sent`, the dispatcher had been told "Dispatched", and a
// descriptor stuck at `waiting` left no way out but closing the lane. These pin the queue's and the
// helpers' half; the pane, the dispatcher's note and the restart are wired in DashboardView, checked
// by source below.
import { describe, it, expect } from 'vitest'
import { createSubmitQueue, droppedByDivert, DIALOG_POLL_MS, type HoldReason, type SubmitOptions } from './submit-queue'
import { heldWhy } from './comms'
import { laneActionItems, type LaneActionsInput } from './lane-actions'
import { chipForOutcome } from './dispatch-outcome'

function clock() {
  let t = 0
  return {
    now: () => t,
    sleep: (ms: number) => new Promise<void>((r) => setTimeout(() => { t += ms; r() }, 0)),
  }
}
const turns = (n = 20) => new Promise<void>(async (r) => { for (let i = 0; i < n; i++) await new Promise((x) => setTimeout(x, 0)); r() })

function harness(opts: { refuse?: () => boolean } = {}) {
  const marks: Array<{ text: string; on: boolean; why?: HoldReason }> = []
  const writes: string[] = []
  let changes = 0
  const q = createSubmitQueue({
    write: (_id, data) => {
      if (opts.refuse?.()) return 'held' as const
      writes.push(data)
      return 'written' as const
    },
    ledger: { owe: () => {}, settle: () => {}, held: (_id, _key, text, on, why) => marks.push({ text, on, why }) },
    ...clock(),
  })
  q.onHoldChange(() => { changes++ })
  return { q, marks, writes, changes: () => changes }
}

describe('the queue marks a message held on a prompt', () => {
  it('as `held` with the reason `prompt`, and back when it is written', async () => {
    const { q, marks } = harness()
    q.blocked('t1', true)
    void q.submit('t1', 'the task')
    await turns()
    expect(marks).toEqual([{ text: 'the task', on: true, why: 'prompt' }])
    expect(q.heldForDialog('t1')).toBe(1)
    q.blocked('t1', false)
    await turns(40)
    expect(marks[1]).toMatchObject({ text: 'the task', on: false })
  })

  it('a message enqueued behind the hold is marked at once', async () => {
    const { q, marks } = harness()
    q.blocked('t1', true)
    void q.submit('t1', 'first')
    await turns()
    void q.submit('t1', 'second')
    expect(marks.map((m) => m.text)).toEqual(['first', 'second'])
  })

  it('a refusal by main marks it too', async () => {
    let refuse = true
    const { q, marks } = harness({ refuse: () => refuse })
    void q.submit('t1', 'the task')
    await turns()
    expect(marks[0]).toEqual({ text: 'the task', on: true, why: 'prompt' })
    expect(q.heldForDialog('t1')).toBe(1)
    refuse = false
    await turns(40)
    expect(q.heldForDialog('t1')).toBe(0)
  })

  it('tells hold listeners when the count changes, so the pane redraws', async () => {
    const { q, changes } = harness()
    q.blocked('t1', true)
    void q.submit('t1', 'a')
    await turns()
    const before = changes()
    expect(before).toBeGreaterThan(0)
    void q.submit('t1', 'b')
    expect(changes()).toBeGreaterThan(before)
  })

  it('a draft hold still says `draft`', async () => {
    let draft = true
    const marks: Array<{ why?: HoldReason }> = []
    const q = createSubmitQueue({
      write: () => {},
      hasUnsentInput: () => draft,
      ledger: { owe: () => {}, settle: () => {}, held: (_i, _k, _t, on, why) => { if (on) marks.push({ why }) } },
      ...clock(),
    })
    void q.submit('t1', 'x')
    await turns()
    expect(marks).toEqual([{ why: 'draft' }])
    draft = false
  })
})

describe('what the pane and the dispatcher are told', () => {
  it('names the reason in words', () => {
    expect(heldWhy({ status: 'active', phase: 'approval' })).toBe('is waiting for the user to approve a permission prompt')
    expect(heldWhy({ status: 'active', phase: 'asking' })).toBe('is waiting on a question only the user can answer')
    expect(heldWhy({ status: 'active', phase: 'waiting', dialogOpen: true })).toBe('has a dialog open')
    expect(heldWhy(undefined)).toBe('has not reported its state yet')
  })

  it('the record chip no longer claims the hold is unsent text', () => {
    expect(chipForOutcome('held').label).toBe('held · not typed into the lane yet')
  })
})

describe('a lane stuck at a prompt can be restarted by hand', () => {
  const base: LaneActionsInput = { active: true, live: true, closable: true, canSuspend: false }

  it('offers Restart, armed, while the lane holds messages', () => {
    const items = laneActionItems({ ...base, restartHeld: true })
    expect(items.find((i) => i.action === 'restartHeld')).toMatchObject({ label: 'Restart — resume this conversation', confirm: true })
    // Close stays: the other way out.
    expect(items.find((i) => i.action === 'close')?.disabled).toBeFalsy()
  })

  it('offers nothing extra for a lane that holds nothing', () => {
    expect(laneActionItems(base).some((i) => i.action === 'restartHeld')).toBe(false)
  })
})

describe('DashboardView wiring (review M3)', () => {
  const view = (import.meta.glob('../views/DashboardView.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../views/DashboardView.tsx']
  const notice = (import.meta.glob('../components/terminal/DraftHoldNotice.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../components/terminal/DraftHoldNotice.tsx']

  it('a prompt hold marks the record and tells the dispatcher, once per hold', () => {
    expect(view).toMatch(/held: \(id, key, text, on, why\) => \{[\s\S]{0,200}markHeldRecord\(id, text, on\)[\s\S]{0,120}if \(on && why === 'prompt'\) tellDispatcherHeld\(id, text\)/)
    expect(view).toMatch(/const tellDispatcherHeld = useCallback\([\s\S]{0,200}if \(heldToldRef\.current\.has\(terminalId\)\) return/)
  })

  it('the pane shows prompt holds, without a button that forces them', () => {
    expect(notice).toMatch(/submitQueue\.heldForDialog\(terminalId\)/)
    expect(notice).toMatch(/\{!!held && <button/)
    expect(view).toMatch(/<DraftHoldNotice terminalId=\{t\.id\} session=/)
  })

  it('the held restart moves what the old pty was owed to the resumed lane', () => {
    expect(view).toMatch(/if \(held\) \{\s+submitQueue\.divert\(\s+terminalId,\s+\(text, o\) => \{ moved\.push\(\{ text, dropped: droppedByDivert\(o\) \}\) \},/)
    expect(view).toMatch(/if \(!next\) \{ reportUndeliveredRef\.current\(terminalId, text, 'ended', tab\); continue \}\s+void submitQueue\.submit\(next\.id, text\)\s+if \(dropped\) noteDroppedRef\.current\(tab, text, dropped, 'restarted'\)/)
  })
})

describe('review 2 N2: the held restart', () => {
  const view = (import.meta.glob('../views/DashboardView.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../views/DashboardView.tsx']
  const base: LaneActionsInput = { active: true, live: true, closable: true, canSuspend: false }

  it('is offered when the lane\'s session holds typing, or main alone has held it 10 s (review F1); not for the queue\'s own hold', () => {
    expect(view).toMatch(/restartHeld: !!live && heldRestartOffered\(s, submitQueue\.mainHold\(live\.id\), Date\.now\(\)\),/)
    // `askedHeld` is the click's `opts.held`, or that of a click kept during an automatic port read
    // (review #3708 L1); either way it is re-checked here, at the moment of acting.
    expect(view).toContain('let askedHeld = !!opts?.held')
    expect(view).toMatch(/const held = askedHeld && heldRestartOffered\(session, submitQueue\.mainHold\(terminalId\), Date\.now\(\)\)\n/)
    expect(view).not.toMatch(/restartHeld:[^\n]*heldForDialog/)
  })

  it('says when it ends a turn in progress, once armed', () => {
    const mid = laneActionItems({ ...base, restartHeld: true, restartEndsTurn: true }).find((i) => i.action === 'restartHeld')
    expect(mid?.confirmLabel).toBe('Restart ends the turn in progress — click again')
    const between = laneActionItems({ ...base, restartHeld: true, restartEndsTurn: false }).find((i) => i.action === 'restartHeld')
    expect(between?.confirmLabel).toBeUndefined()
    expect(view).toMatch(/restartEndsTurn: !isBetweenTurns\(s\.phase\),/)
  })

  function parked(opts: { refuse?: () => boolean } = {}) {
    const c = clock()
    const writes: string[] = []
    const q = createSubmitQueue({
      write: (_id, data) => { if (opts.refuse?.()) return 'held' as const; writes.push(data); return 'written' as const },
      ...c,
    })
    return { q, writes, c }
  }

  it('the divert wakes messages parked on the prompt: all of them move at once and nothing is typed', async () => {
    const { q, writes, c } = parked()
    q.blocked('t1', true)
    const a = q.submit('t1', 'first')
    const b = q.submit('t1', 'second')
    await turns()
    expect(q.heldForDialog('t1')).toBe(2)
    const moved: Array<{ text: string; at: number }> = []
    const divertedAt = c.now()
    q.divert('t1', (text) => moved.push({ text, at: c.now() }))
    expect(await a).toBe(true)
    expect(await b).toBe(true)
    expect(moved.map((m) => m.text)).toEqual(['first', 'second'])
    // Not after a poll or the settle that follows the old pty's exit: at once.
    for (const m of moved) expect(m.at - divertedAt).toBeLessThan(DIALOG_POLL_MS)
    expect(writes).toEqual([])
    expect(q.unwritten('t1')).toBe(0)
  })

  it('a message parked in the settle after the prompt closed moves too (the old pty\'s exit clears `blocked`)', async () => {
    const { q, writes } = parked()
    q.blocked('t1', true)
    const a = q.submit('t1', 'first')
    await turns()
    q.blocked('t1', false)
    const moved: string[] = []
    q.divert('t1', (text) => moved.push(text))
    expect(await a).toBe(true)
    expect(moved).toEqual(['first'])
    expect(writes).toEqual([])
  })

  it('a message parked on main\'s refusal moves too', async () => {
    const { q, writes } = parked({ refuse: () => true })
    const a = q.submit('t1', 'first')
    await turns()
    expect(q.heldForDialog('t1')).toBe(1)
    const moved: string[] = []
    q.divert('t1', (text) => moved.push(text))
    expect(await a).toBe(true)
    expect(moved).toEqual(['first'])
    expect(writes).toEqual([])
  })

  it('hands the new owner the options, and does not run the onlyIf of a moved message', async () => {
    const { q } = parked()
    q.blocked('t1', true)
    let asked = 0
    const a = q.submit('t1', 'look', { images: ['/a.png', '/b.png'], onlyIf: () => { asked++; return true } })
    await turns()
    let got: SubmitOptions | undefined
    q.divert('t1', (_text, o) => { got = o })
    await a
    expect(got?.images).toEqual(['/a.png', '/b.png'])
    expect(asked).toBe(0)
    expect(droppedByDivert(got)).toBe('its 2 images and its idle-lane check')
  })

  it('names what a moved message loses, and nothing when it loses nothing', () => {
    expect(droppedByDivert(undefined)).toBeUndefined()
    expect(droppedByDivert({})).toBeUndefined()
    expect(droppedByDivert({ images: ['/a.png'] })).toBe('its image')
    expect(droppedByDivert({ onlyIf: () => true })).toBe('its idle-lane check')
  })

  // Review F2 (2026-12-08): one of these parked at the head of the chain kept the submissions
  // queued behind it from moving; they went to the old id after the kill and were reported lost.
  for (const [name, park] of [
    ['attachImages', (q: ReturnType<typeof createSubmitQueue>) => q.attachImages('t1', ['/a.png'])],
    ['clearComposer', (q: ReturnType<typeof createSubmitQueue>) => q.clearComposer('t1', 2)],
    ['draft', (q: ReturnType<typeof createSubmitQueue>) => q.draft('t1', 'keys')],
  ] as const) {
    it(`a divert wakes a ${name} parked at the head: it writes nothing, and the submissions behind it move at once`, async () => {
      const { q, writes, c } = parked()
      q.blocked('t1', true)
      const head = park(q)
      const a = q.submit('t1', 'first')
      const b = q.submit('t1', 'second')
      await turns()
      const moved: Array<{ text: string; at: number }> = []
      const divertedAt = c.now()
      q.divert('t1', (text) => moved.push({ text, at: c.now() }))
      await head
      expect(await a).toBe(true)
      expect(await b).toBe(true)
      expect(moved.map((m) => m.text)).toEqual(['first', 'second'])
      for (const m of moved) expect(m.at - divertedAt).toBeLessThan(DIALOG_POLL_MS)
      // Dropped, not kept for later: they were for the composer that is going away.
      q.divert('t1', undefined)
      q.blocked('t1', false)
      await turns(40)
      expect(writes).toEqual([])
    })

    it(`a divert wakes a ${name} parked on main's refusal too`, async () => {
      let refuse = true
      const { q, writes } = parked({ refuse: () => refuse })
      const head = park(q)
      const a = q.submit('t1', 'first')
      await turns()
      const moved: string[] = []
      q.divert('t1', (text) => moved.push(text))
      await head
      expect(await a).toBe(true)
      expect(moved).toEqual(['first'])
      refuse = false
      q.divert('t1', undefined)
      await turns(40)
      expect(writes).toEqual([])
    })
  }

  it('the moved and resumed notes name what was left behind', () => {
    expect(view).toMatch(/else if \(dropped\) noteDroppedRef\.current\(tab, text, dropped, 'resumed'\)/)
    expect(view).toMatch(/text: `Moved to the \$\{how\} \$\{name\} without \$\{dropped\}`/)
  })

  // Review nit: a draft can be the person's own keys held at a suspended pane. A divert that stops it
  // says so, and only for a draft.
  it('a divert that stops a draft reports its text; a stopped clear or image paste does not', async () => {
    const { q } = parked()
    q.blocked('t1', true)
    const parkedAll = [q.attachImages('t1', ['/a.png']), q.clearComposer('t1', 1), q.draft('t1', 'what I typed')]
    await turns()
    const dropped: string[] = []
    q.divert('t1', () => {}, (text) => dropped.push(text))
    await Promise.all(parkedAll)
    expect(dropped).toEqual(['what I typed'])
    q.divert('t1', undefined)
  })

  it('the restart and suspend paths say so', () => {
    expect(view).toMatch(/\(text\) => noteDraftDroppedRef\.current\(tab, text, 'restarted'\)/)
    expect(view).toMatch(/\(text\) => noteDraftDroppedRef\.current\(tab, text, 'suspended'\)\)/)
    expect(view).toMatch(/text: `What you typed in \$\{name\} was not carried over when it \$\{how\}`/)
  })
})

describe('review 2 N4: the write carries the ledger key', () => {
  it('a submission\'s write names its ledger entry, and only a submission\'s', async () => {
    const owed: string[] = []
    const carried: Array<string | undefined> = []
    const q = createSubmitQueue({
      write: (_id, _data, key) => { carried.push(key); return 'written' as const },
      ledger: { owe: (_id, key) => owed.push(key), settle: () => {}, held: () => {} },
      ...clock(),
    })
    await q.attachImages('t1', ['/a.png'])
    await q.submit('t1', 'the task')
    await q.draft('t1', 'keys')
    expect(owed).toHaveLength(1)
    expect(carried).toEqual([undefined, owed[0], undefined])
  })

  it('the app\'s queue hands it to main', () => {
    const queueSrc = (import.meta.glob('./submit-queue.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['./submit-queue.ts']
    expect(queueSrc).toMatch(/write: \(id, data, ledgerKey\) => window\.operator\.terminalSubmitWrite\(id, data, ledgerKey\)/)
  })
})

describe('review 2 N5: a rejected write is reported', () => {
  it('reports the message undelivered, settles it, and the next one still goes', async () => {
    const lost: string[] = []
    const settled: string[] = []
    const writes: string[] = []
    let fail = true
    const q = createSubmitQueue({
      write: async (_id, data) => {
        if (fail) { fail = false; throw new Error('main threw') }
        writes.push(data)
        return 'written' as const
      },
      onUndelivered: (_id, text) => lost.push(text),
      ledger: { owe: () => {}, settle: (_id, key) => settled.push(key), held: () => {} },
      ...clock(),
    })
    expect(await q.submit('t1', 'first')).toBe(false)
    expect(lost).toEqual(['first'])
    expect(settled).toHaveLength(1)
    expect(q.unwritten('t1')).toBe(0)
    expect(await q.submit('t1', 'second')).toBe(true)
    expect(writes).toHaveLength(1)
    expect(lost).toEqual(['first'])
  })

  it('a message handed to a divert is not reported if the new owner throws', async () => {
    const lost: string[] = []
    const q = createSubmitQueue({ write: () => 'written' as const, onUndelivered: (_id, t) => lost.push(t), ...clock() })
    q.divert('t1', () => { throw new Error('wake failed') })
    await q.submit('t1', 'x')
    expect(lost).toEqual([])
  })
})
