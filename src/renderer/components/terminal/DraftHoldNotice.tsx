import { useEffect, useState, useSyncExternalStore } from 'react'
import type { AgentSession } from '../../../shared/types'
import { submitQueue } from '../../lib/submit-queue'
import { draftUnknown, onDraftChange, strandedSubmission } from '../../lib/lane-keystrokes'
import { heldNotice, mainHoldRestartMs } from '../../lib/comms'

// One subscription for both stores: a hold change, or a draft change (an unknown draft becomes a
// known one at the first key typed into it, with the hold unchanged).
const subscribe = (fn: () => void) => {
  const offHold = submitQueue.onHoldChange(fn)
  const offDraft = onDraftChange(() => fn())
  return () => { offHold(); offDraft() }
}

/** The line saying a lane's messages are waiting on what the person typed (lib/submit-queue,
 *  2026-10-24). A delivery pasted into a half-typed line used to be merged into it and sent; it now
 *  waits until the line is sent or cleared, with no timeout. Without this the lane looks as if
 *  nothing reached it.
 *
 *  At the top of the pane, away from the composer at the bottom, and only the pill takes the
 *  pointer, so the terminal under it can still be clicked and selected. "Deliver now" is the
 *  person's choice to merge: the next message is pasted into their text and sent with it, and any
 *  after it wait again (review F2).
 *
 *  After a reload the draft is UNKNOWN (lib/lane-keystrokes `restoreDrafts`): main kept the flag,
 *  but the person may have sent or cleared the text since. The line says so; Enter, Ctrl+C, a
 *  double Esc or Deliver now settles it.
 *
 *  After a message of Operator's ended unconfirmed (lib/lane-keystrokes `markStranded`, review 2 N3),
 *  its paste may still be in the composer, and the line says that instead.
 *
 *  AT A STARTUP SCREEN (review 2 N1): the lane has written no session descriptor 10 s after its spawn,
 *  so Claude Code is most likely showing a startup dialog. Main holds every write meanwhile.
 *
 *  HELD ON A PROMPT (review M3). The same line says when messages wait because the lane shows a
 *  permission prompt, a question or a dialog, or its state is not known yet. No button: nothing may
 *  force a message into a prompt. The way out of a prompt that never closes (a stuck descriptor) is
 *  the lane menu's Restart, named when the menu offers it (lib/comms `heldRestartOffered`).
 *
 *  HELD BY MAIN ALONE (review F1): main's gate refuses the writes and the session shows nothing that
 *  takes the keys. The line says what main said (it cannot read the lane's state, say), and names
 *  Restart once that has lasted 10 s.
 *
 *  IN ANOTHER LANE'S CONVERSATION (review D1): the lane's CLI `/resume`d a conversation a live lane
 *  follows. Operator stays on the lane's own transcript and holds its writes; the line says so, with
 *  no message waiting too, and names Restart, which resumes the lane's own conversation. */
export function DraftHoldNotice({ terminalId, session }: { terminalId: string; session?: Pick<AgentSession, 'status' | 'phase' | 'dialogOpen' | 'startupScreen' | 'sharedConversation'> }) {
  const held = useSyncExternalStore(subscribe, () => submitQueue.heldForDraft(terminalId))
  const onPrompt = useSyncExternalStore(subscribe, () => submitQueue.heldForDialog(terminalId))
  const unknown = useSyncExternalStore(subscribe, () => draftUnknown(terminalId))
  const stranded = useSyncExternalStore(subscribe, () => !!strandedSubmission(terminalId))
  // Main's refusal, and since when (review F1): the line is worded from its reason, and names the
  // lane menu's Restart once it has lasted `mainHoldRestartMs`, so it redraws then.
  const mainReason = useSyncExternalStore(subscribe, () => submitQueue.mainHold(terminalId)?.reason)
  const mainSince = useSyncExternalStore(subscribe, () => submitQueue.mainHold(terminalId)?.since)
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    if (mainSince === undefined) return
    const left = mainSince + mainHoldRestartMs({ reason: mainReason }) - Date.now()
    if (left <= 0) { setNowMs(Date.now()); return }
    const t = setTimeout(() => setNowMs(Date.now()), left + 50)
    return () => clearTimeout(t)
  }, [mainSince, mainReason])
  // AT A STARTUP SCREEN (review 2 N1), shown with no message waiting too: the lane's first prompt rides
  // on its command line and waits behind the dialog, and nothing else in the app says so.
  const startup = !!session?.startupScreen && session.status !== 'ended'
  // IN ANOTHER LANE'S CONVERSATION (review D1), shown with no message waiting too: Operator neither
  // follows the lane there nor types into it, and nothing else says so.
  const shared = !!session?.sharedConversation && session.status !== 'ended'
  if (!held && !onPrompt && !startup && !shared) return null
  const n = held || onPrompt
  const count = n === 1 ? '1 message waits' : `${n} messages wait`
  return (
    <div
      style={{
        position: 'absolute', left: 0, right: 0, top: 12,
        display: 'flex', justifyContent: 'center',
        pointerEvents: 'none',
        fontFamily: 'var(--font-body)',
      }}
    >
      <div
        role="status"
        style={{
          pointerEvents: 'auto',
          display: 'flex', alignItems: 'center', gap: 10,
          padding: '6px 8px 6px 12px',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 999,
          boxShadow: '0 6px 20px rgba(0,0,0,0.35)',
          fontSize: 11, color: 'var(--fg)',
        }}
      >
        <span>
          {shared && !held && !n
            ? 'This lane has opened a conversation another lane is using. Operator\u00a0does not follow it there or type into it. Restart\u00a0it from its ⋯\u00a0menu to take it back to its own conversation.'
            : startup && !held
            ? `This lane is waiting at a startup screen. Answer\u00a0it here: Operator types nothing into it until it is gone${n ? ` (${count})` : ''}.`
            : !held
            ? heldNotice(count, session, mainSince === undefined ? undefined : { since: mainSince, reason: mainReason }, Math.max(nowMs, Date.now()))
            : stranded
              ? `${count}: an earlier message from Operator may still be in this lane’s composer. Send\u00a0or clear it first`
              : unknown
              ? `${count}: after the reload, Operator can’t tell if you left text here`
              : `${count} until you send or clear what you typed`}
        </span>
        {!!held && <button
          onClick={() => submitQueue.deliverNow(terminalId)}
          title="Deliver now: the next message is added to what you typed and sent with it"
          style={{
            background: 'var(--btn-bg)', color: 'var(--fg)', border: 'none',
            borderRadius: 999, padding: '3px 12px', fontSize: 11, fontWeight: 500,
            cursor: 'pointer', fontFamily: 'inherit', outline: 'none',
          }}
        >
          Deliver now
        </button>}
      </div>
    </div>
  )
}
