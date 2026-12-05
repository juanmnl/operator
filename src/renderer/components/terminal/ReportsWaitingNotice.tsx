import { useSyncExternalStore } from 'react'
import { submitQueue } from '../../lib/submit-queue'

/** The line saying reports are waiting for this coordinator, and why (lib/comms
 *  `reportsWaitingNote`). The announce pass types a report into a coordinator only between turns
 *  and never into a draft; until then the report is in the Comms log and nothing in the lane shows
 *  it. Without this line a coordinator with reports waiting looks the same as one with none.
 *
 *  At the top of the pane like `DraftHoldNotice`, and below it when both show. It takes no
 *  pointer events: there is nothing to press, and the terminal under it stays clickable. */
export function ReportsWaitingNotice({ terminalId, note }: { terminalId: string; note: string | null }) {
  const held = useSyncExternalStore(submitQueue.onHoldChange, () => submitQueue.heldForDraft(terminalId))
  if (!note) return null
  return (
    <div
      style={{
        position: 'absolute', left: 0, right: 0, top: held ? 48 : 12,
        display: 'flex', justifyContent: 'center',
        pointerEvents: 'none',
        fontFamily: 'var(--font-body)',
      }}
    >
      <div
        role="status"
        style={{
          padding: '6px 12px',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 999,
          boxShadow: '0 6px 20px rgba(0,0,0,0.35)',
          fontSize: 11, color: 'var(--fg)',
        }}
      >
        {note}
      </div>
    </div>
  )
}
