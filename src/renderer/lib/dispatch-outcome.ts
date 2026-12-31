import type { DispatchRecord, OwedSubmission, ProjectTask, SkippedDirective } from '../../shared/types'

// WHAT A DISPATCH OUTCOME SAYS TO A HUMAN. One vocabulary, for every surface that shows one.
//
// This lived in `lib/project-channel.ts` and moved out whole when the channel was deleted — the
// mapping was never channel-specific, it just happened to be born there. The Board (removed
// 2026-12-07) already imported it across that boundary, and the dispatch log had its own six-entry copy that was missing
// the four outcomes that matter most (`hop-limit`, `pair-brake`, `paused`, `undelivered`), so it
// printed raw enum strings for exactly the records the channel's death made it the sole surface
// for. Two half-vocabularies for one concept is how a `pair-brake` ends up rendering as
// "pair-brake" on the only screen that will ever show it.

/** `progress` currently has NO user — `queued` moved to `warn` (see below). It is kept because
 *  `CommsLog` renders every member of this union explicitly, and a tone with a branch and no
 *  user is harmless where a tone with a user and no branch is not: that is the defect that put
 *  `queued` in the same ink as `declined` for a whole release. */
export type ChipTone = 'accent' | 'warn' | 'muted' | 'progress'

export interface OutcomeChip {
  label: string
  tone: ChipTone
}
// There was an `actionable?: boolean` here, set only on `pending-approval`. Nothing read it: its
// one reader (`isActionableChip`) died with the channel, and both surviving surfaces test
// `outcome === 'pending-approval'` directly — which is right, because whether a row gets an
// Approve button depends on the approval GATE, not on how the row is inked.

/** Can a human dismiss this record by hand (the Comms log's decline/dismiss)?
 *
 *  `undelivered` is in the set because it is TERMINAL and nothing retries it — `reportUndelivered`
 *  reclassifies a `sent` record and stops. Without it, seven of them piled up in Waiting since
 *  08-01 with no control that could clear one, and the only fix was hand-editing projects.json.
 *  Dismissing means `rejected`, never deletion: a dispatch that went out and stranded is evidence
 *  about a delivery bug, and `CommsLog` still shows it as `declined`. */
export function canDismissDispatch(outcome: DispatchRecord['outcome']): boolean {
  return outcome === 'pending-approval' || outcome === 'unassigned' || outcome === 'undelivered'
}

/** The three outcomes that stop a dispatch until a human acts on it: held for approval, sent and
 *  never started, or naming no lane. */
const NEEDS_HUMAN = new Set<DispatchRecord['outcome']>(['pending-approval', 'undelivered', 'unassigned'])

/** Does this record wait on a human? A `replyId` record is agent↔agent chat, not commissioned
 *  work, and `retryDispatch`/`assignDispatch` would re-deliver it as a dispatch, so it never
 *  counts. Shared by the Comms log's actions and header and by the rail's mark. */
export function needsHuman(d: Pick<DispatchRecord, 'outcome' | 'replyId'>): boolean {
  return !d.replyId && NEEDS_HUMAN.has(d.outcome)
}

/** How many of a project's dispatches wait on a human, per outcome. */
export function waitingCounts(dispatches: readonly DispatchRecord[] | undefined): { held: number; undelivered: number; unassigned: number; total: number } {
  const out = { held: 0, undelivered: 0, unassigned: 0, total: 0 }
  for (const d of dispatches ?? []) {
    if (!needsHuman(d)) continue
    if (d.outcome === 'pending-approval') out.held++
    else if (d.outcome === 'undelivered') out.undelivered++
    else out.unassigned++
    out.total++
  }
  return out
}

/** `outcome` → chip. One row per outcome, no invented states. */
export function chipForOutcome(outcome: DispatchRecord['outcome']): OutcomeChip {
  switch (outcome) {
    case 'sent':
    case 'launched':
      return { label: 'delivered', tone: 'accent' }
    case 'queued':
      // NOT "queued · behind current task", which is what this said and what nothing does.
      // Written by the reply path, when `evaluateDelivery` blocks with reason `queued`:
      // `"X" isn't running, and a message never starts a lane. Nothing was sent.` Nothing is
      // queued, nothing is behind anything, and nothing retries — so the agent was being told
      // (by REPLY_PROTOCOL) that its message was DROPPED while the human was shown that it was
      // waiting its turn, for the same event. The legacy dispatch records that also carry this
      // outcome ("lane idle, pre-auto-launch, or a failed launch") were equally undelivered, so
      // one honest label covers both. `warn`, with the other outcomes that never arrived. Also
      // written now for a dispatch that joined a launch which failed: the lane was not running,
      // and the task is queued for the lane on Team. A retire that could not end its lane has its
      // own outcome.
      return { label: 'not delivered · lane wasn’t running', tone: 'warn' }
    case 'pending-approval':
      return { label: 'held · needs your approval', tone: 'warn' }
    case 'rejected':
      return { label: 'declined', tone: 'muted' }
    case 'unassigned':
      return { label: 'no matching lane', tone: 'muted' }
    // The agent→agent brakes. All three mean nothing was typed anywhere, and none retries on its
    // own — so each one names WHY, because "not delivered" alone would send you reading code.
    case 'hop-limit':
      return { label: 'held · chain limit reached', tone: 'warn' }
    case 'pair-brake':
      return { label: 'held · pair sending too fast', tone: 'warn' }
    case 'paused':
      // `warn`, like the two brakes above it. It used to be `muted` — the same tone as `declined`
      // and `no matching lane`, i.e. the quietest ink in the feed — which drew a message that
      // reached NOBODY more faintly than one that landed. All three of these mean the same thing
      // (nothing was typed anywhere, and nothing retries on its own), so they read the same.
      return { label: 'held · agent↔agent paused', tone: 'warn' }
    // Not "held": this one was SENT and then observed not to arrive, which is a different and
    // worse thing than never leaving. It says so, because the recovery is manual either way and
    // a user who reads "delivered" while the lane sits idle has no way to find out otherwise.
    case 'undelivered':
      return { label: 'sent · never started', tone: 'warn' }
    // Never sent: the lane had released its worktree and was mid-turn. The coordinator retries.
    case 'finishing':
      return { label: 'not delivered · lane finishing', tone: 'warn' }
    // The retire's two fallbacks (review round 3, R3-6). Both leave the task queued for the lane
    // (Team lists it), and the lane WAS running, so neither may borrow `queued`'s "lane wasn't
    // running".
    case 'retiring':
      return { label: 'queued · ending the released lane first', tone: 'warn' }
    case 'not-retired':
      return { label: 'queued · lane could not be ended', tone: 'warn' }
    // Waiting in the submit queue: on text the person typed into that lane and has not sent, or on
    // a permission prompt, question or dialog open in it (review M3). Not typed yet; the lane's
    // pane says which, and it goes once that is sent, cleared or closed.
    case 'held':
      return { label: 'held · not typed into the lane yet', tone: 'warn' }
    // Found unsent at a resume and too old to send: nothing was typed and nothing retries.
    case 'stale':
      return { label: 'not sent · too old when found', tone: 'warn' }
    case 'resent':
      return { label: 'not delivered · sent again since', tone: 'muted' }
    default:
      // An outcome from a future version: show it verbatim rather than mislabelling it.
      return { label: String(outcome), tone: 'muted' }
  }
}

/** The chip of a record. One sent over the bus is only routed until its delivery was seen. */
export function chipForRecord(d: Pick<DispatchRecord, 'outcome' | 'overBus' | 'deliveredAt'>): OutcomeChip {
  return d.outcome === 'sent' && d.overBus && !d.deliveredAt ? { label: 'routed · delivery not seen', tone: 'muted' } : chipForOutcome(d.outcome)
}

/** The note on a `held` record that no message came back for after a reload or relaunch. */
export const HELD_LOST_NOTE = 'Held, not typed into the lane, when Operator quit or reloaded; it was never typed.'

/** Is `text`, as it was typed into a lane, the delivery of this record? A record has no terminal, so it is
 *  found by its task, which the text ends with. One sent over the bus was never typed. */
export function wasTypedAs(d: Pick<DispatchRecord, 'task' | 'overBus'>, text: string): boolean {
  return !d.overBus && text.endsWith(d.task)
}

/** How many records a project keeps: the newest of those Operator delivers itself, and the newest of
 *  those sent over the bus. Counted apart, because the first are also what `replyRecorded` reads, and
 *  the bus carries most dispatches. */
const LOG_CAP = 100

export function logRecord(records: readonly DispatchRecord[] | undefined, rec: DispatchRecord): DispatchRecord[] {
  const next = [...(records ?? []), rec]
  let extra = next.filter((d) => !d.overBus === !rec.overBus).length - LOG_CAP
  return extra > 0 ? next.filter((d) => !d.overBus !== !rec.overBus || extra-- <= 0) : next
}

/** The outcomes of a dispatch that is on its way, or waits for a lane or for the person. */
const GOING = new Set<DispatchRecord['outcome']>(['sent', 'launched', 'queued', 'pending-approval', 'finishing', 'retiring', 'held'])

/** `records` with the new dispatch `rec`. A failed bus send of the same task, from the same lane to the
 *  same lane, no longer waits for the person: Retry on it would do the work twice (Review #6540 G4).
 *  Not a typed one, whose text can still be in that lane's composer. */
export function logDispatched(records: readonly DispatchRecord[] | undefined, rec: DispatchRecord, tasks: readonly ProjectTask[] | undefined): DispatchRecord[] {
  // Undefined for a bus record whose task was removed: its first line is not enough to compare.
  const whole = (d: DispatchRecord) => withWholeText(d, tasks)?.task.trim()
  const text = GOING.has(rec.outcome) && !rec.replyId ? whole(rec) : undefined
  const next = text === undefined ? records : records?.map((d) => (d.overBus && d.outcome === 'undelivered'
    && d.fromRoleId === rec.fromRoleId && d.toRoleId === rec.toRoleId && whole(d) === text ? { ...d, outcome: 'resent' as const } : d))
  return logRecord(next, rec)
}

/** A record ready to be delivered again by Operator: with its whole text, which for one sent over the
 *  bus is on its task. Undefined when that task has been removed: the first line is not the task. */
export function withWholeText(d: DispatchRecord, tasks: readonly ProjectTask[] | undefined): DispatchRecord | undefined {
  if (!d.overBus) return d
  const task = tasks?.find((t) => t.id === d.taskId)
  if (!task) return undefined
  const { overBus: _, ...rest } = d
  return { ...rest, task: task.text }
}

/** `sent` → `held` (`on`) or back, on the newest record to `roleId` whose task `text` ends with
 *  (the submitted text is the task, or a reply prefix plus it). Undefined when none matches, so the
 *  caller can keep its state as it is. */
export function flipHeld(records: readonly DispatchRecord[], text: string, roleId: string, on: boolean): DispatchRecord[] | undefined {
  const from: DispatchRecord['outcome'] = on ? 'sent' : 'held'
  for (let i = records.length - 1; i >= 0; i--) {
    const d = records[i]
    if (d.outcome !== from || d.toRoleId !== roleId || !wasTypedAs(d, text)) continue
    return records.map((x, j) => (j === i ? { ...x, outcome: on ? 'held' : 'sent' } : x))
  }
  return undefined
}

/** After a reload: every `held` record that none of the messages given back (`returned`, their
 *  submitted texts) matches never reached its lane, so it reads `undelivered`. Undefined when
 *  nothing changes. */
export function settleUnreturnedHeld(records: readonly DispatchRecord[], returned: readonly string[]): DispatchRecord[] | undefined {
  if (!records.some((d) => d.outcome === 'held' && !returned.some((t) => t.endsWith(d.task)))) return undefined
  return records.map((d) => (d.outcome !== 'held' || returned.some((t) => t.endsWith(d.task))
    ? d
    : { ...d, outcome: 'undelivered', note: HELD_LOST_NOTE }))
}

/** After a reload: where each message the old renderer owed goes.
 *
 *  - `resubmit`: its terminal is still running, so it goes back into the queue.
 *  - `toWake`: its terminal is gone but the lane's key is known. The lane may have been suspended
 *    across the reload (review S6, 2026-10-25); its placeholder tab comes back only after this, so
 *    `wakeOrEnded` decides once it has.
 *  - `ended`: its terminal is gone and nothing names the lane.
 *
 *  An announce-pass line (`reports`) for a terminal that is gone is in none of them: its reports
 *  are still undelivered in artifacts.db, and the pass announces them once the coordinator is idle. */
export function splitOwed(owed: readonly OwedSubmission[], live: ReadonlySet<string>): { resubmit: OwedSubmission[]; toWake: OwedSubmission[]; ended: OwedSubmission[] } {
  const out = { resubmit: [] as OwedSubmission[], toWake: [] as OwedSubmission[], ended: [] as OwedSubmission[] }
  for (const o of owed) {
    if (live.has(o.terminalId)) out.resubmit.push(o)
    else if (o.reports?.length) continue
    else if (o.laneKey) out.toWake.push(o)
    else out.ended.push(o)
  }
  return out
}

/** The suspended tab each of `toWake` resumes with its message, or undefined when its lane is not
 *  suspended (it ended). */
export function wakeOrEnded<T extends { key: string; idleSuspendedAt?: string }>(toWake: readonly OwedSubmission[], tabs: readonly T[]): { o: OwedSubmission; tab?: T }[] {
  return toWake.map((o) => ({ o, tab: tabs.find((t) => t.key === o.laneKey && !!t.idleSuspendedAt) }))
}

/** "40 min", "3 h", "5 days": how long before the resume a skipped directive was written. */
function ageText(ms: number): string {
  const min = Math.round(ms / 60_000)
  if (min < 120) return `${min} min`
  const h = Math.round(min / 60)
  if (h < 48) return `${h} h`
  return `${Math.round(h / 24)} days`
}

/** The Comms log record for a directive or reply found unsent at a resume and too old to send
 *  (review #4215 M1). `fromRoleId` is the lane that wrote it, when its tab is known. Its note names
 *  the age, the sender and the target, so the person can send it again by hand. */
export function skippedDirectiveRecord(k: SkippedDirective, fromRoleId: string | undefined, now: string): DispatchRecord {
  const age = k.ageMs === undefined ? 'at an unknown time' : `${ageText(k.ageMs)} before the resume`
  const what = k.kind === 'reply' ? 'reply' : 'dispatch'
  // ITS OWN ID, and no `replyId`. With the directive's id, the same directive sent live later (as
  // the note asks) matched this row: the reply guard dropped it, an outcome update rewrote this row,
  // and approve or dismiss found this row first (review #4218 R1).
  return {
    id: `stale:${k.id}`,
    skippedId: k.id,
    at: now,
    fromRoleId,
    toRoleId: k.kind === 'dispatch' ? k.to : undefined,
    task: k.text,
    outcome: 'stale',
    note: `This ${what} from ${fromRoleId ?? 'a lane'} to ${k.to} was written ${age} and no run of Operator sent it. It was found when the lane resumed. It is older than ${ageText(k.limitMs)}, so it was not sent. Send it again by hand if it still applies.`,
  }
}

// LOOKUPS BY A DISPATCH'S ID OR A REPLY'S ID. None of them matches a `stale` record: it describes a
// directive that was never sent and must not be acted on as one (review #4218 R1).

/** The record a Comms action (approve, dismiss, retry, route) acts on. */
export function findDispatch(records: readonly DispatchRecord[] | undefined, id: string): DispatchRecord | undefined {
  return records?.find((d) => d.id === id && d.outcome !== 'stale')
}

/** Was this reply already delivered or refused? The durable guard against delivering it twice. */
export function replyRecorded(records: readonly DispatchRecord[] | undefined, replyId: string): boolean {
  return !!records?.some((d) => d.replyId === replyId && d.outcome !== 'stale')
}

/** `records` with the outcome of the record `id` changed, and its task when one is given. */
export function withOutcome(records: readonly DispatchRecord[], id: string, outcome: DispatchRecord['outcome'], toRoleId?: string, taskId?: string): DispatchRecord[] {
  return records.map((d) => (d.id === id && d.outcome !== 'stale' ? { ...d, outcome, toRoleId: toRoleId ?? d.toRoleId, ...(taskId ? { taskId } : {}) } : d))
}

/** `records` with the delivery of the bus record `id` seen at `at`. */
export function withDelivery(records: readonly DispatchRecord[] | undefined, id: string, at: string): DispatchRecord[] {
  return (records ?? []).map((d) => (d.id === id && d.overBus ? { ...d, deliveredAt: at } : d))
}

/** Is this skipped directive already in the log? */
export function skipLogged(records: readonly DispatchRecord[] | undefined, directiveId: string): boolean {
  return !!records?.some((d) => d.skippedId === directiveId)
}
