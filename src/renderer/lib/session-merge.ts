import type { AgentSession } from '../../shared/types'

// SESSION UPDATES ARE CHANGES, NOT THE WHOLE LIST.
//
// Main used to send every tracked session on each update, and the tailer keeps a session after its
// lane ends, so the payload grew with every lane started since launch. Measured 2026-12-05 on a
// ten-day run: 14 live lanes alone were 1.15 MB per update, sent about once a second while any lane
// worked, and the window's memory swung between 0.4 and 2.2 GB on the garbage. Main now sends only
// the sessions that changed, and this folds them into the list the window holds.

const keyOf = (s: AgentSession): string => s.terminalId ?? s.id

/** `prev` with each session in `changed` replaced in place, and new ones appended. Sessions that did
 *  not change keep their object, so a component reading one of them does not re-render. Nothing is
 *  removed: main never drops a session, it marks it `ended`. A full list merges to the same result
 *  as replacing, which is what the dev harnesses send. */
export function mergeSessionUpdate(prev: readonly AgentSession[], changed: readonly AgentSession[]): AgentSession[] {
  if (!changed.length) return prev as AgentSession[]
  const incoming = new Map(changed.map((s) => [keyOf(s), s]))
  const out = prev.map((s) => {
    const next = incoming.get(keyOf(s))
    if (!next) return s
    incoming.delete(keyOf(s))
    return next
  })
  for (const s of incoming.values()) out.push(s)
  return out
}

/** The first full list from `getSessions`, under any updates that arrived before it resolved: those
 *  are newer, and with changes-only updates a lane that then goes quiet would never be corrected. */
export function mergeSnapshot(snapshot: readonly AgentSession[], received: readonly AgentSession[]): AgentSession[] {
  return mergeSessionUpdate(snapshot, received)
}
