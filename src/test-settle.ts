import { act } from 'react'

const TURNS = 5

/** Wait `ms` of real time, for tests that mount the real panel or the whole app.
 *
 *  The time is spent in several turns, not one. What these tests wait for is a chain: a timer or an
 *  answer, a render, an effect that starts the next timer. `act` renders only when it ends, so one long
 *  wait moves such a chain on by one step, and on a busy machine the steps after it did not fit in the
 *  time: the test then read the panel before it was ready (dev/results/test-time-limits-2026-12-30.md). */
export async function settleFor(ms: number): Promise<void> {
  for (let i = 0; i < TURNS; i++) await act(async () => { await new Promise((r) => setTimeout(r, ms / TURNS)) })
}
