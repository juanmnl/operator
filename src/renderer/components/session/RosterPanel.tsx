import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Project, ProjectPatch, ProjectTask, Role, TokenUsage } from '../../../shared/types'
import { ROSTER_MODELS, charterOf, laneFromTeam, rolePresets, roleIdFrom, isCoordinator, reorderRoles, patchRoleIn, removeRoleFrom } from '../../lib/roster'
import { AccentPicker } from '../AccentPicker'
import { Segmented } from '../Segmented'
import {
  resolveAgentConfig, worktreeStateOf,
} from '../../lib/model-config'
import { isQueued, queuedCountsByRole } from '../../lib/task-lifecycle'
import { relativeTime } from '../../lib/format'
import { EFFORT_OPTIONS } from '../../lib/effort'
import { useMenuPlacement } from '../../lib/menu-placement'

/** How long the add-lane control is highlighted when a request from OUTSIDE this panel can't
 *  be answered by opening something — long enough to catch the eye, short enough not to read
 *  as a state. */
const FLASH_MS = 1200

/** Live runtime for a lane's session (from the transcript observer). */
export interface LaneSession {
  phase: string // idle | running | compacting | waiting
  usage?: TokenUsage
  lastActivityAt?: string
}

/** The heading over the live cards. Suspended lanes keep a card there, so the count says how many of
 *  them have a CLI running and names the rest. */
export function liveSectionLabel(cards: number, suspended: number): string {
  const running = cards - suspended
  if (!suspended) return `Live · ${cards}`
  if (!running) return `Suspended · ${suspended}`
  return `Live · ${running} · Suspended · ${suspended}`
}

/** Compact token count for the lane cards: 950 → "950", 12_400 → "12.4k", 3_400_000 → "3.4M". */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`
  return String(n)
}

// The orchestration Roster — a project's agent lanes. Each role pins a model + reasoning
// effort; launching a role spawns a session on that lane (project root, role's config,
// tagged with roleId). Edits persist into the project (projects.json) via onUpdateProject.
// A project with no roster yet (created before orchestration) is seeded on first open.

/** Resting ink for an UNSELECTED choice in a lane's controls (model, effort, worktree).
 *
 *  These are held to the 4.5:1 BODY bar, not the 3:1 meta bar, so they can't just wear
 *  `--fg-muted` (which lands 3.51–4.07:1 at 9.5px on the light palettes). A path or a
 *  timestamp is context — you can ignore it and still operate the UI. "Sonnet" vs "Haiku"
 *  IS the control: you cannot choose a model without reading the options, and an unselected
 *  radio option is still an option. The hover brighten doesn't rescue it either — it's
 *  mouse-only, the same flaw that got group opacity removed from the idle RoleCard.
 *
 *  Stepping the ink (rather than raising --fg-muted globally) keeps every genuinely-meta
 *  label in the app at the quiet weight the light themes are designed around. The "the lit
 *  value IS the answer" hierarchy survives because it's carried by COLOUR — the lane accent
 *  plus a tinted chip — not by making the alternatives hard to read.
 *
 *  72% is the same step-down the gallery card's description uses, deliberately: one
 *  "readable but secondary" ink in the app beats two neighbouring ones. At 68% this
 *  measured 4.45:1 on Mr Pink light — 0.05 under the bar. */

/** Warning ink for TEXT. `--color-warning` raw is a signal colour picked to be seen on a dark
 *  field; at 9.5px on the light palettes it measured 3.05 / 3.03 / **1.86**:1 (1984-light), i.e.
 *  under the bar on all three and effectively invisible on one. Mixed half way to `--fg` it keeps
 *  the hue — which is the whole point, "paused" has to read as exceptional — while clearing the
 *  floor everywhere. Same technique, and the same reason, as Segmented's `inkTint`. The DOT keeps
 *  the raw token: there is no text there to fail a contrast floor. */
const WARN_INK = 'color-mix(in srgb, var(--color-warning) 50%, var(--fg))'

export function RosterPanel({ project, onUpdateProject, onLaunchRole, liveRoles, suspendedRoles, laneSessions, onFocusTerminal, onCloseTerminal, onRemoveTask, onSendTask, onAssignTask, chatterPaused, onToggleChatter, addLaneRequest, onAddLaneRequestHandled }: {
  project?: Project
  onUpdateProject?: (id: string, patch: ProjectPatch) => void
  /** Launch a lane. `brief` is what the user typed into "What do you want done?" — it rides
   *  into the agent as its first message; absent/empty launches exactly as before.
   *
   *  `opts` and `launchDevServer` are REQUIRED, deliberately. The first cut had both optional,
   *  which meant `onLaunchRole(project, role)` type-checked and silently launched with the dev
   *  server OFF — a regression the old positional `(project, role, dev)` signature made
   *  impossible. An object is only safer than positional arguments if it doesn't reintroduce
   *  the omission it was meant to prevent.
   *
   *  It resolves to the spawned session (or `undefined` if the spawn produced nothing), because
   *  the brief is the one piece of user-authored text in this flow and the only thing not
   *  durable: without a result there is no way to know a launch failed, and the typed text is
   *  cleared and gone. Structural, so this file doesn't need TerminalTab. */
  onLaunchRole?: (project: Project, role: Role, opts: { brief?: string; launchDevServer: boolean }) => Promise<{ id: string } | undefined> | void
  /** roleId → live terminalId, for live dots. */
  liveRoles?: Record<string, string>
  /** Lanes in `liveRoles` whose CLI was ended while idle (lib/idle-suspend). They keep their card,
   *  since opening one resumes it, but are not counted or badged as live (QA O1). */
  suspendedRoles?: ReadonlySet<string>
  /** roleId → live session runtime. The card shows the phase in its live pill (the per-lane token
   *  readout is hidden); kept on the interface so callers don't need rewiring if it returns. */
  laneSessions?: Record<string, LaneSession>
  /** Focus an already-live lane's session (the "View" action). */
  onFocusTerminal?: (terminalId: string) => void
  /** Close a lane's live session (the ■ on a live card). Distinct from deleting the lane. */
  onCloseTerminal?: (terminalId: string) => void
  /** Delete a queued task from a lane's queued list. Absent = the list is read-only. */
  onRemoveTask?: (taskId: string) => void
  /** Send one queued task to its lane: pasted into a live lane, or an idle lane is launched and
   *  picks up its queue. Absent = no `send` is drawn. */
  onSendTask?: (taskId: string) => void
  /** Give a queued task that names no lane of the roster a lane. Absent = no picker is drawn. */
  onAssignTask?: (taskId: string, roleId: string) => void
  /** The agent→agent delivery kill switch, rehomed here from the deleted channel header.
   *  Absent = no control is drawn (nothing pretends to be switchable). */
  chatterPaused?: boolean
  onToggleChatter?: () => void
  /** Someone asked for a lane from OUTSIDE this panel (the sidebar's `+`, which says "Add or
   *  edit lanes on the roster"). Navigating here is not enough on its own: pressed while you
   *  are already on this tab, every setState upstream is a no-op and a creation verb produces
   *  nothing at all. So the request also opens the add-lane menu.
   *  Consume-once, not a nonce: this panel unmounts whenever you leave the tab, so a request
   *  raised from a session has to survive a fresh MOUNT — which a "did the value change?"
   *  guard cannot see. It clears the flag upstream instead. */
  addLaneRequest?: boolean
  onAddLaneRequestHandled?: () => void
}) {
  const roster = project?.roster
  // Bumped when a request is consumed; `AddAgentControl` opens on a change it didn't start at.
  const [addLaneNonce, setAddLaneNonce] = useState(0)
  useEffect(() => {
    if (!addLaneRequest) return
    onAddLaneRequestHandled?.()
    setAddLaneNonce((n) => n + 1)
  }, [addLaneRequest, onAddLaneRequestHandled])
  // An EMPTY roster renders the preset cards instead of `AddAgentControl`, so the request was
  // consumed with nothing mounted to answer it — the sidebar's "+ Add an agent" was inert on a
  // brand-new project already sitting on Team, which is the one roster state the add-lane fix
  // couldn't reach. The cards ARE the chooser here, so the answer is the same signal the
  // populated branch gets: scroll them into view and flash them once.
  const emptyRef = useRef<HTMLDivElement>(null)
  const [emptyFlash, setEmptyFlash] = useState(false)
  useEffect(() => {
    if (!addLaneNonce || !emptyRef.current) return
    emptyRef.current.scrollIntoView({ block: 'nearest' })
    setEmptyFlash(true)
    const t = setTimeout(() => setEmptyFlash(false), FLASH_MS)
    return () => clearTimeout(t)
  }, [addLaneNonce])

  // A lane with no charter of its own reads the team's (`charterOf`). Nothing is copied into the
  // roster: a copy is what made every project hold its own text, out of reach of a team edit.

  if (!project) {
    return (
      <div style={{ height: '100%', display: 'grid', placeItems: 'center', padding: 24 }}>
        <p style={{ fontSize: 11, color: 'var(--fg-muted)', textAlign: 'center', lineHeight: 1.5 }}>
          The roster belongs to a project.<br />This session isn’t linked to one yet.
        </p>
      </div>
    )
  }

  const roles = roster ?? []
  // Whether launching an agent also has it start the project's dev server (so Preview works).
  const [devServer, setDevServer] = useState(true)
  // THE BRIEF — "what do you want done?", handed to the agent as its opening message. It is
  // per-launch, not a project setting: it sits on the launch row, is consumed by whichever
  // Launch you press, and clears afterwards so it can't silently ride into the next one.
  const [brief, setBrief] = useState('')
  // One transient line under the launch row: why a Return didn't launch, or that a launch
  // came back empty. Return refusing silently is the same dead key as Return fanning out is
  // a hazard — a guard the user can't see reads as the feature being broken.
  const [note, setNote] = useState<string | null>(null)
  // Lanes ticked for a batch launch. Held as ids (not Role objects) so an edit to a
  // role while it's selected doesn't strand a stale copy.
  const [selected, setSelected] = useState<string[]>([])
  // Which lane's colour picker is open, and where it's anchored.
  const [accentFor, setAccentFor] = useState<{ roleId: string; top: number; left: number } | null>(null)
  // Drag-to-reorder: which lane is being dragged, and the drop line's position.
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<{ id: string; edge: 'before' | 'after' } | null>(null)
  // Which idle lane is expanded into its full card for editing (at most one — the row is a
  // launch affordance, so opening an editor shouldn't turn the list back into a wall).
  const [expanded, setExpanded] = useState<string | null>(null)
  // Which lane's queued tasks are listed under it (at most one). The `N queued` chip toggles it.
  const [queueOpen, setQueueOpen] = useState<string | null>(null)
  const isLive = (id: string) => !!liveRoles?.[id]
  // A lane that's been removed or has since gone live isn't launchable, so it can't
  // stay in the selection — derived rather than synced, so there's no stale state to
  // clean up when the roster or the live set changes underneath us.
  const picked = selected.filter((id) => roles.some((r) => r.id === id) && !isLive(id))
  const toggleSelect = (id: string) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  // Nothing ticked keeps the original "launch the whole roster" behaviour; a partial
  // selection launches exactly what's ticked. Either way live lanes are skipped —
  // launching one again would spawn a duplicate session on the same lane.
  const launchTargets = picked.length
    ? roles.filter((r) => picked.includes(r.id))
    : roles.filter((r) => !isLive(r.id))
  // Every Launch on this board goes through here, so there is exactly one place that decides
  // what a brief does. ONE brief applies to EVERY lane in a batch; it is read before the clear
  // so the fan-out can't race the state update.
  //
  // The brief is cleared OPTIMISTICALLY and restored if every launch came back empty. Clearing
  // is the safety property (a stale brief must not ride into a launch you didn't mean), so it
  // can't wait on the network; but `handleLaunchSession` does `if (!result) continue` on a
  // failed `terminalSpawn` — no terminal, no toast, no error — and the user's only piece of
  // authored text would be gone with no record anywhere. Restore is conservative on both sides:
  // only when NOTHING launched, and only if the field is still empty, so it can't clobber
  // something typed in the meantime.
  const launchRoles = async (targets: Role[]) => {
    if (!onLaunchRole || !targets.length) return
    const b = brief.trim() || undefined
    setBrief('')
    setNote(null)
    const spawned = await Promise.all(targets.map((r) => onLaunchRole(project, r, { brief: b, launchDevServer: devServer })))
    if (b && spawned.every((s) => !s)) {
      setBrief((cur) => (cur === '' ? b : cur))
      setNote(`Nothing launched — your brief is still here.`)
    }
  }
  // The split that drives the whole board. Both keep roster order, so dragging a lane
  // between the two sections still writes one linear roster.
  const liveRolesList = roles.filter((r) => isLive(r.id))
  const idleRolesList = roles.filter((r) => !isLive(r.id))
  // Queued-task count per agent, so each card can show its backlog + a launch that picks it
  // up. QUEUED ONLY (see lib/task-lifecycle): this used to count every task ever filed against
  // a lane — running and done included — and render the total as "N QUEUED", so a lane showing
  // "28 QUEUED" was really 23 running + 7 done, and its Launch button offered to start tasks
  // that had already finished.
  const taskCounts = queuedCountsByRole(project.tasks)
  // The queued list for one lane, oldest first: the top of it is what a launch picks up first.
  // Rendered only while that lane's chip is open, and only while it still has queued tasks.
  const queueFor = (roleId: string) => {
    if (queueOpen !== roleId || !taskCounts[roleId]) return undefined
    const tasks = (project.tasks ?? []).filter((t) => t.roleId === roleId && isQueued(t))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    return <QueuedTasks roleId={roleId} tasks={tasks} onRemove={onRemoveTask} onSend={onSendTask} />
  }
  const toggleQueue = (roleId: string) => setQueueOpen((cur) => (cur === roleId ? null : roleId))
  // Queued tasks that name no lane of this roster: legacy rows filed unassigned, tasks whose lane
  // was removed, and the ones "Start all" hands back when their lane is gone and has no template.
  // The Board's backlog was their only surface, so they get one row here: readable, deletable, and
  // each with a lane picker (the Board's AssigneePicker), which moves it into that lane's queue.
  const NO_LANE = '__no-lane__'
  const unlaned = (project.tasks ?? []).filter((t) => isQueued(t) && !roles.some((r) => r.id === t.roleId))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const setRoles = (next: Role[]) => onUpdateProject?.(project.id, { roster: next })
  // Role edits are applied to the project as it is when the update lands, NOT to the
  // `roles` array this render closed over: recolouring one lane and renaming another
  // before the first render arrived had both start from the same stale roster, so the
  // second write reverted the first (see patchRoleIn).
  const patchRole = (id: string, patch: Partial<Role>) =>
    onUpdateProject?.(project.id, (cur) => ({ roster: patchRoleIn(cur.roster, id, patch) }))
  // A new lane opens EXPANDED. Collapsed, it's a LaneRow — which carries its own Launch —
  // so a lane still called "New role" on stock sonnet/high could be launched before anyone
  // had seen, let alone set, its name/model/effort/prompt. Expanding lands you on the
  // RoleCard, where the config pills sit next to that Launch: same config-before-launch path
  // an existing idle lane already gets by expanding, now applied where it was skipped.
  // Presets not already on the board — the "+ Add agent" menu. Adding Code is one click,
  // with its tuned model/effort/accent/charter intact; there is no form to fill.
  const availablePresets = rolePresets().filter((p) => !roles.some((r) => r.id === p.id))
  const addPreset = (preset: Role) => {
    setRoles([...roles, laneFromTeam(preset)])
    setExpanded(null) // a preset arrives configured, so it opens as a ROW, not a card
  }
  const addRole = () => {
    const name = 'New role'
    const role: Role = { id: roleIdFrom(name + ' ' + (roles.length + 1), roles), name, model: 'sonnet', effort: 'high' }
    setRoles([...roles, role])
    setExpanded(role.id)
  }
  // Removing a role leaves its queued tasks naming it (see removeRoleFrom). They show under
  // "Queued for no lane", where each can be given another lane or deleted.
  const removeRole = (id: string) => onUpdateProject?.(project.id, (cur) => removeRoleFrom(cur, id))

  return (
    <div style={{ boxSizing: 'border-box', fontFamily: 'var(--font-body)' }}>
      {/* One header row instead of three stacked ones. The old copy explained the board
          ("each pins a model. Launch one to start it…") — the cards already say that, so
          it's down to a title plus a hint of how selection works. */}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
        <p style={{ flex: 1, fontSize: 11, color: 'var(--fg-muted)', lineHeight: 1.5, margin: 0 }}>
          Agents in <strong style={{ color: 'var(--fg)' }}>{project.name}</strong>
          <span>
            {picked.length ? ` — ${picked.length} selected` : ' — click to select, drag to reorder'}
          </span>
        </p>
      </div>

      {/* THE BRIEF. You configure a lane, press Launch, and land in a blank terminal — the one
          thing you came to do had no home in the launch flow. This is that home: one line,
          carried into the agent as its opening message by whichever Launch you press (a lane's
          own button, an expanded card's, or the batch button beside it). Empty is valid and
          launches exactly as before.

          It sits on the SAME row as the batch launch deliberately: a brief parked up with the
          dev-server toggle and the check command would read as a third project setting, and
          the adjacent button is also what says what Return will do. */}
      {roles.length > 0 && onLaunchRole && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
          <input
            data-launch-brief
            value={brief}
            onChange={(e) => { setBrief(e.target.value); setNote(null) }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              // RETURN NEVER FANS OUT. It used to launch `launchTargets`, which with nothing
              // selected is every non-live lane — so clicking into this field on a fresh
              // project and pressing Return, without typing a character, spawned six worktrees
              // and six Claude Code sessions. No confirm, no undo; unwinding it is six session
              // closes plus six worktree removals.
              //
              // The guard has to be proportional to the damage, and the damage here is the
              // largest single action on the screen. Before this field existed, launching
              // everything required deliberately clicking a button that SAID `Launch all →`;
              // putting the same action behind the default key of a text input — where Return
              // conventionally submits the one thing you typed — is what broke that. So:
              //
              //   Return          launches the SELECTION. A ticked set is an explicit target
              //                   the user built, and the button beside reads `Launch N →`.
              //   Return, none    refuses, and SAYS why. Not a dead key: an invisible guard
              //                   reads as the feature being broken.
              //   ⌘/⇧ Return      the deliberate fan-out, the keyboard twin of `Launch all →`.
              //
              // Note this is about the TARGET, not the brief: an empty brief with lanes ticked
              // still launches (that is byte-identical to pressing the button, and valid), and
              // a typed brief with nothing ticked still refuses — because six agents on one
              // instruction is exactly the surprise being guarded against.
              const deliberate = e.metaKey || e.shiftKey
              if (!picked.length && !deliberate) {
                setNote(launchTargets.length === 0
                  // 01-C: every lane live and nothing ticked — the batch button is hidden
                  // (it gates on launchTargets), so Return had nothing to do and no way to
                  // say so. Now it says so.
                  ? 'Every lane is already live — open one to give it this brief.'
                  : `Select the lanes to launch, or ⌘Return to launch all ${launchTargets.length}.`)
                return
              }
              void launchRoles(launchTargets)
              setSelected([])
            }}
            placeholder="What do you want done?"
            aria-label="Brief for the agents you launch"
            title="Handed to the agent as its first message when you launch. Leave it empty to launch into a blank session."
            spellCheck={false}
            style={{
              flex: 1, minWidth: 0, fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--fg)',
              background: 'var(--overlay-subtle)', border: '1px solid var(--border)', borderRadius: 7,
              padding: '6px 10px', outline: 'none',
            }}
          />
          {roles.length > 1 && launchTargets.length > 0 && (
            <button
              onClick={() => { void launchRoles(launchTargets); setSelected([]) }}
              title={picked.length
                ? `Spawn a session for the ${picked.length} selected lane${picked.length > 1 ? 's' : ''}`
                : 'Spawn a session for every lane that isn’t already live'}
              style={{ flexShrink: 0, fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '0.04em', color: picked.length ? 'var(--accent)' : 'var(--fg-muted)', background: 'transparent', border: `1px solid ${picked.length ? 'color-mix(in srgb, var(--accent) 45%, var(--border))' : 'var(--border)'}`, borderRadius: 7, padding: '5px 8px', cursor: 'pointer', outline: 'none' }}
            >
              {picked.length ? `Launch ${picked.length} →` : 'Launch all →'}
            </button>
          )}
        </div>
      )}

      {/* Why Return didn't launch, or that a launch came back empty. Held to the 4.5:1 BODY
          bar (the 72% step-down, same as the field's placeholder) rather than --fg-muted: it
          is the whole of the feedback for a key that just appeared to do nothing, which is the
          worst thing to render at the meta weight the light palettes struggle with. */}
      {note && (
        <p data-launch-note style={{
          fontSize: 11, lineHeight: 1.5, margin: '-4px 0 10px',
          color: 'color-mix(in srgb, var(--fg) 72%, transparent)',
        }}>
          {note}
        </p>
      )}

      {/* Project-level settings on ONE quiet row: whether a launch also brings up the dev
          server, and the agent↔agent kill switch at the far end. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
        <button
          onClick={() => setDevServer((v) => !v)}
          title="When launching an agent, have it start your dev server in the background"
          aria-pressed={devServer}
          style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 7px', borderRadius: 6, background: 'transparent', border: 'none', cursor: 'pointer', outline: 'none', fontFamily: 'var(--font-body)', color: devServer ? 'var(--accent)' : 'var(--fg-muted)' }}
        >
          <span style={{
            width: 11, height: 11, borderRadius: 2, flexShrink: 0, display: 'grid', placeItems: 'center',
            background: devServer ? 'var(--accent)' : 'transparent', border: devServer ? 'none' : '1px solid var(--fg-muted)',
          }}>
            {devServer && <svg width="8" height="8" viewBox="0 0 10 10" fill="none"><path d="M2 5l2 2 4-4" stroke="var(--fg-on-accent)" strokeWidth="2" /></svg>}
          </span>
          <span style={{ fontSize: 10 }}>dev server</span>
        </button>
        <span style={{ flex: 1 }} />
        {/* THE CHATTER KILL SWITCH. It lived in the channel header and had no second home, so
            deleting the channel would have left the state alive with no way to reach it — and
            a switch that exists for incidents is worthless if it is only reachable when there
            isn't one. Team is the right home: it stops the LANES talking to each other, and
            this is the screen about the lanes.
            Paused is the exceptional state, so it is the one that gets colour — a dot and
            coloured text, never a fill (and the border never changes colour on this radiused
            element). `--color-warning`, not `--status-waiting`: the latter is the same green as
            --accent on Mission Control, so "paused" would have read as an ordinary lit control. */}
        {onToggleChatter && (
          <>
            <button
              data-chatter-toggle={chatterPaused ? 'paused' : 'live'}
              onClick={onToggleChatter}
              aria-pressed={!!chatterPaused}
              title={chatterPaused
                ? 'Agent→agent delivery is PAUSED — replies between lanes are recorded but never typed into a lane. Click to resume.'
                : 'Agents deliver replies to each other (with the hop limit and pair brakes applied). Click to pause every lane-to-lane message.'}
              style={{
                flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 6,
                padding: '4px 8px', borderRadius: 7, cursor: 'pointer', outline: 'none',
                background: 'transparent', border: '1px solid var(--border)',
                fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '0.04em',
                color: chatterPaused ? WARN_INK : 'var(--fg-muted)',
              }}
            >
              <span style={{
                width: 5, height: 5, borderRadius: '50%', flexShrink: 0,
                background: chatterPaused ? 'var(--color-warning)' : 'var(--fg-muted)',
              }} />
              {chatterPaused ? 'chatter paused' : 'chatter live'}
            </button>
          </>
        )}
      </div>

      {/* A full card is how the board answers "who's working right now", so only a LIVE lane
          earns one. Every project is seeded with a default roster, so rendering all six as
          cards meant a brand-new project opened on a wall of identical idle boxes — the team
          reading as dormant rather than as ready. Idle lanes drop to one compact row each
          (see LaneRow), which keeps them a click from launching without them being the view. */}
      {liveRolesList.length > 0 && (
        <>
          <SectionLabel>{liveSectionLabel(liveRolesList.length, liveRolesList.filter((r) => suspendedRoles?.has(r.id)).length)}</SectionLabel>
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
            gap: 10,
            alignItems: 'stretch',
            marginBottom: idleRolesList.length > 0 ? 16 : 0,
          }}>
            {liveRolesList.map((role) => (
          // Wrapper owns the drag/drop; the card keeps its own layout. The drop line renders
          // on the hovered edge so the landing slot is unambiguous. In the grid the roster is
          // still a LINEAR order, so "before/after" is decided by the horizontal midpoint —
          // left/right within a row, wrapping across rows. (Not a true 2D drop; see report.)
          <div
            key={role.id}
            onDragOver={(e) => {
              if (!dragId || dragId === role.id) return
              e.preventDefault()
              const r = e.currentTarget.getBoundingClientRect()
              setDropAt({ id: role.id, edge: e.clientX < r.left + r.width / 2 ? 'before' : 'after' })
            }}
            onDragLeave={() => setDropAt((d) => (d?.id === role.id ? null : d))}
            onDrop={(e) => {
              e.preventDefault()
              if (dragId && dropAt) setRoles(reorderRoles(roles, dragId, dropAt.id, dropAt.edge))
              setDragId(null); setDropAt(null)
            }}
            style={{
              display: 'flex',
              // A 2px vertical line on the drop edge — on the wrapper (no border-radius), so
              // no colour-CHANGING border on a rounded element (WKWebView repaint rule); the
              // border is always 2px so the grid never reflows as it toggles colour.
              borderLeft: dropAt?.id === role.id && dropAt.edge === 'before' ? '2px solid var(--accent)' : '2px solid transparent',
              borderRight: dropAt?.id === role.id && dropAt.edge === 'after' ? '2px solid var(--accent)' : '2px solid transparent',
              opacity: dragId === role.id ? 0.45 : 1,
            }}
          >
          <RoleCard
            role={role}
            onDragStart={() => setDragId(role.id)}
            onDragEnd={() => { setDragId(null); setDropAt(null) }}
            coordinator={isCoordinator(role.id)}
            live
            suspended={!!suspendedRoles?.has(role.id)}
            phase={laneSessions?.[role.id]?.phase}
            onPickAccent={(anchor) => setAccentFor({ roleId: role.id, ...anchor })}
            runningTask={(project.tasks ?? []).find((t) => t.status === 'running' && t.roleId === role.id)?.text}
            queued={taskCounts[role.id] ?? 0}
            onToggleQueue={() => toggleQueue(role.id)}
            queueOpen={queueOpen === role.id}
            queueList={queueFor(role.id)}
            selected={false}
            onPatch={(patch) => patchRole(role.id, patch)}
            onRemove={() => removeRole(role.id)}
            onCloseSession={() => { const tid = liveRoles?.[role.id]; if (tid) onCloseTerminal?.(tid) }}
            projectDefaults={project.defaults}
            onLaunch={() => { void launchRoles([role]) }}
            onView={() => { const tid = liveRoles?.[role.id]; if (tid) onFocusTerminal?.(tid) }}
          />
          </div>
            ))}
          </div>
        </>
      )}

      {/* EMPTY ROSTER — now the first thing every new project shows, so it has to teach what a
          lane is and make the first one one click away. Not a shrug: the presets ARE the
          content here, laid out as the primary action rather than hidden behind a menu. */}
      {roles.length === 0 && (
        <div
          ref={emptyRef}
          data-roster-empty
          data-add-lane-flash={emptyFlash ? 'true' : undefined}
          className={emptyFlash ? 'roster-add-flash' : undefined}
          style={{ padding: '10px 0 4px' }}
        >
          <p style={{ fontSize: 13, color: 'var(--fg)', margin: '0 0 4px', fontWeight: 500 }}>
            No agents yet.
          </p>
          <p style={{ fontSize: 12, lineHeight: 1.55, color: 'color-mix(in srgb, var(--fg) 72%, transparent)', margin: '0 0 14px', maxWidth: 520 }}>
            An agent is a lane: a named seat on this project with its own model, reasoning effort
            and standing brief. Launching one starts a Claude Code session on it. Start from a
            template — you can rename, retune or remove any of them afterwards.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(228px, 1fr))', gap: 8 }}>
            {availablePresets.map((preset) => (
              <PresetCard key={preset.id} preset={preset} onClick={() => addPreset(preset)} />
            ))}
          </div>
          <div style={{ marginTop: 10 }}>
            <button
              onClick={addRole}
              title="Add a lane with no template — you configure it"
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 6, height: ROW_H,
                padding: `0 ${COLUMN_INSET}px`, boxSizing: 'border-box', cursor: 'pointer',
                border: '1px dashed var(--border)', borderRadius: 'var(--radius-md)', background: 'transparent',
                color: 'var(--fg-muted)', outline: 'none', fontFamily: 'inherit', fontSize: 11,
              }}
              onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--fg)' }}
              onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--fg-muted)' }}
            >
              + Blank lane
            </button>
          </div>
        </div>
      )}

      {/* READY — the lanes that exist but aren't running. One row each: identity, the pinned
          model/effort (kept VISIBLE, since "what is this lane" is the reason to pick it), and
          its Launch button. Expanding a row swaps in the very same RoleCard, so editing a lane
          has exactly one implementation. The list ends with "+ Add agent" at the same height —
          the low-emphasis family this row style extends. */}
      {idleRolesList.length > 0 && <SectionLabel>Ready · {idleRolesList.length}</SectionLabel>}
      {roles.length > 0 && (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {idleRolesList.map((role) => {
          const rowProps = {
            onDragOver: (e: React.DragEvent) => {
              if (!dragId || dragId === role.id) return
              e.preventDefault()
              const r = e.currentTarget.getBoundingClientRect()
              setDropAt({ id: role.id, edge: e.clientY < r.top + r.height / 2 ? 'before' as const : 'after' as const })
            },
            onDragLeave: () => setDropAt((d) => (d?.id === role.id ? null : d)),
            onDrop: (e: React.DragEvent) => {
              e.preventDefault()
              if (dragId && dropAt) setRoles(reorderRoles(roles, dragId, dropAt.id, dropAt.edge))
              setDragId(null); setDropAt(null)
            },
            // Horizontal drop rule for a vertical list — constant 2px so the list never
            // reflows as it toggles colour, and on the wrapper so no radiused element ever
            // changes border colour (the WKWebView repaint rule).
            style: {
              borderTop: dropAt?.id === role.id && dropAt.edge === 'before' ? '2px solid var(--accent)' : '2px solid transparent',
              borderBottom: dropAt?.id === role.id && dropAt.edge === 'after' ? '2px solid var(--accent)' : '2px solid transparent',
              opacity: dragId === role.id ? 0.45 : 1,
            } as React.CSSProperties,
          }
          return (
            <div key={role.id} {...rowProps}>
              {expanded === role.id ? (
                <RoleCard
                  role={role}
                  onDragStart={() => setDragId(role.id)}
                  onDragEnd={() => { setDragId(null); setDropAt(null) }}
                  coordinator={isCoordinator(role.id)}
                  live={false}
                  onPickAccent={(anchor) => setAccentFor({ roleId: role.id, ...anchor })}
                  queued={taskCounts[role.id] ?? 0}
                  onToggleQueue={() => toggleQueue(role.id)}
                  queueOpen={queueOpen === role.id}
                  queueList={queueFor(role.id)}
                  selected={picked.includes(role.id)}
                  onToggleSelect={() => toggleSelect(role.id)}
                  onCollapse={() => setExpanded(null)}
                  onPatch={(patch) => patchRole(role.id, patch)}
                  onRemove={() => removeRole(role.id)}
                  projectDefaults={project.defaults}
            onLaunch={() => { void launchRoles([role]) }}
                  onView={() => {}}
                />
              ) : (
                <>
                <LaneRow
                  role={role}
                  coordinator={isCoordinator(role.id)}
                  queued={taskCounts[role.id] ?? 0}
                  onToggleQueue={() => toggleQueue(role.id)}
                  queueOpen={queueOpen === role.id}
                  selected={picked.includes(role.id)}
                  onToggleSelect={() => toggleSelect(role.id)}
                  onExpand={() => setExpanded(role.id)}
                  onDragStart={() => setDragId(role.id)}
                  onDragEnd={() => { setDragId(null); setDropAt(null) }}
                  onPickAccent={(anchor) => setAccentFor({ roleId: role.id, ...anchor })}
                  onLaunch={() => { void launchRoles([role]) }}
                />
                {queueFor(role.id)}
                </>
              )}
            </div>
          )
        })}

        {/* The pattern the idle rows extend: same height, same quiet weight, same hover. */}
        <AddAgentControl presets={availablePresets} onAddPreset={addPreset} onAddBlank={addRole} openNonce={addLaneNonce} />
      </div>
      )}

      {unlaned.length > 0 && (
        <div data-queued-no-lane style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, padding: `0 ${COLUMN_INSET}px`, fontSize: 11, color: 'var(--fg-muted)' }}>
          <span>Queued for no lane</span>
          <QueuedChip roleId={NO_LANE} queued={unlaned.length} open={queueOpen === NO_LANE} onToggle={() => toggleQueue(NO_LANE)} />
        </div>
      )}
      {unlaned.length > 0 && queueOpen === NO_LANE && (
        <QueuedTasks roleId={NO_LANE} tasks={unlaned} onRemove={onRemoveTask} lanes={roles} onAssign={onAssignTask} />
      )}

      {/* Lane colour picker. The roster is the source of truth for a lane's colour, so
          writing it here recolours every surface that resolves through the role. */}
      {accentFor && (() => {
        const target = roles.find((r) => r.id === accentFor.roleId)
        if (!target) return null
        return (
          <AccentPicker
            top={accentFor.top}
            left={accentFor.left}
            value={target.accent}
            title={`${target.name} lane`}
            onPick={(accent) => { patchRole(target.id, { accent }); setAccentFor(null) }}
            onClose={() => setAccentFor(null)}
          />
        )
      })()}
    </div>
  )
}

function RoleCard({ role, coordinator, live, suspended, phase, runningTask, queued = 0, onToggleQueue, queueOpen, queueList, selected, onToggleSelect, onCollapse, onDragStart, onDragEnd, onPatch, onRemove, onCloseSession, onLaunch, onView, onPickAccent, projectDefaults }: {
  role: Role
  /** Present when this card is an EXPANDED idle row — collapses back to its LaneRow. */
  onCollapse?: () => void
  /** Drag-to-reorder, driven from the grip handle so text stays selectable. */
  onDragStart?: () => void
  onDragEnd?: () => void
  /** The project's own defaults — the source for `permissionMode` only (see resolveAgentConfig).
   *  The card doesn't draw it; it is here so the RESOLVED read is the same object the launch uses. */
  projectDefaults?: Project['defaults']
  /** The coordinator lane (Operator) — the roster's hub, not a worker peer. */
  coordinator?: boolean
  live?: boolean
  /** A card in the live section whose CLI was ended while idle. The pill says so instead of a phase. */
  suspended?: boolean
  /** The live session's phase (running/compacting/waiting/idle) — shown in the pill. */
  phase?: string
  /** Right-click the identity dot → colour picker for this lane. */
  onPickAccent?: (anchor: { top: number; left: number }) => void
  /** The task currently running on this lane (latest), for the "working on" line. */
  runningTask?: string
  queued?: number
  /** The `N queued` chip opens this lane's queued list (`queueList`, drawn inside the card). */
  onToggleQueue?: () => void
  queueOpen?: boolean
  queueList?: React.ReactNode
  /** Ticked for a batch launch (see the roster header's Launch button). */
  selected?: boolean
  onToggleSelect?: () => void
  onPatch: (patch: Partial<Role>) => void
  onRemove: () => void
  /** Close the lane's live SESSION. A different verb from deleting the lane, so it gets a
   *  different control — this is the one the user reaches for on a running card. */
  onCloseSession?: () => void
  onLaunch: () => void
  onView: () => void
}) {
  // What this lane will ACTUALLY launch with, and where each field came from. The card shows the
  // resolved value — a lane reading "Fable" while it launches Opus is worse than no readout.
  const resolved = resolveAgentConfig(role, projectDefaults)
  // With one altitude above the lane, "where did this come from" needs no resolver: a field is
  // pinned if this lane set it, and inherited from its preset if it didn't.
  const pinnedField = (v: unknown) => (v !== undefined && v !== '' ? 'pinned' as const : 'inherited' as const)
  const wt = worktreeStateOf(role)
  const [editingName, setEditingName] = useState(false)
  const [editingPrompt, setEditingPrompt] = useState(false)
  // Arms the lane-delete confirm (see the ✕ below); auto-disarms so a stray first click
  // can't leave a live trigger sitting there.
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  const [confirmingClose, setConfirmingClose] = useState(false)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const removeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (removeTimerRef.current) clearTimeout(removeTimerRef.current)
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
  }, [])
  const accent = role.accent || 'var(--accent)'
  const teamCharter = rolePresets().find((p) => p.id === role.id)?.prompt
  const ownsCharter = role.prompt !== undefined && role.prompt !== teamCharter
  const promptPreview = charterOf(role).trim()

  // Selecting a lane for a batch launch is a property of the CARD, not a checkbox —
  // click anywhere that isn't itself a control. A live lane can't be launched again, so
  // it isn't selectable. The border stays a constant colour (a colour-CHANGING border on
  // a rounded element re-rasterises in WKWebView); selection reads as a faint tint plus
  // an inset ring, per the no-solid-accent-fill rule.
  const selectable = !live && !!onToggleSelect
  const onCardClick = (e: React.MouseEvent) => {
    if (!selectable) return
    if ((e.target as HTMLElement).closest('button,input,textarea,select,a,[draggable="true"]')) return
    onToggleSelect?.()
  }

  return (
    <div
      data-role-card={role.id}
      onClick={onCardClick}
      style={{
        display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, boxSizing: 'border-box',
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-md)', padding: '11px 13px',
        cursor: selectable ? 'pointer' : 'default',
        background: selected
          ? `color-mix(in srgb, ${accent} 10%, var(--overlay-subtle))`
          : live ? `color-mix(in srgb, ${accent} 9%, var(--overlay-subtle))` : 'var(--overlay-subtle)',
        boxShadow: selected ? `inset 0 0 0 1px color-mix(in srgb, ${accent} 55%, transparent)` : 'none',
        // "Who's running now" is the board's main question, and the LIVE cards answer it
        // by colour: an accent-tinted wash + the phase pill. Idle cards deliberately do
        // NOT fade — group opacity composites text and card background toward the page
        // together, so it shrinks the ratio between them: at 0.62 the lane prompt measured
        // 2.05:1 (dark) / 1.7:1 (light) and the model+effort chips 1.4:1 / 1.32:1, i.e.
        // unreadable. It also can't be undone per-child (a subtree can't exceed its group's
        // opacity), so the idle card's primary action — Launch — faded with everything else,
        // and the hover-to-restore escape hatch was mouse-only, unreachable by keyboard.
        transition: 'background 120ms ease',
      }}
      // Hover feedback via the background only — a colour-CHANGING border on a
      // border-radius element re-rasterises in WKWebView.
      onMouseEnter={(e) => { if (!live && !selected) e.currentTarget.style.background = 'var(--overlay-medium)' }}
      onMouseLeave={(e) => { if (!live && !selected) e.currentTarget.style.background = 'var(--overlay-subtle)' }}
    >
      {/* TOP — identity: grip + colour dot + name + remove. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
        {/* Grip: only this is draggable, so the card's text stays selectable and the inner
            controls stay clickable. Roster order drives the board, the ⌘K launch list, and
            which lane reads as the project's lead. */}
        <span
          draggable
          onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; onDragStart?.() }}
          onDragEnd={() => onDragEnd?.()}
          title={`Drag to reorder ${role.name}`}
          aria-label={`Reorder ${role.name}`}
          style={{ flexShrink: 0, cursor: 'grab', display: 'grid', placeItems: 'center', width: 10 }}
        >
          <svg width="10" height="12" viewBox="0 0 10 12" fill="none" style={{ display: 'block' }}>
            {[2, 6, 10].map((cy) => (
              <g key={cy}>
                <circle cx="3" cy={cy} r="1" fill="var(--fg-muted)" />
                <circle cx="7" cy={cy} r="1" fill="var(--fg-muted)" />
              </g>
            ))}
          </svg>
        </span>
        {/* The lane's colour — identity only. Selection is carried by the card itself
            (tint + inset ring), so there's no checkbox competing with it. */}
        <span
          data-accent-orb={role.id}
          title={onPickAccent ? `${role.name} — right-click to recolour` : undefined}
          onContextMenu={onPickAccent && ((e) => {
            e.preventDefault()
            e.stopPropagation()
            const r = e.currentTarget.getBoundingClientRect()
            onPickAccent({ top: r.bottom + 6, left: r.left })
          })}
          style={{ width: 12, flexShrink: 0, display: 'grid', placeItems: 'center' }}
        >
          <span style={{
            width: selected ? 9 : 7, height: selected ? 9 : 7, borderRadius: '50%',
            background: accent, transition: 'width 120ms ease, height 120ms ease',
          }} />
        </span>
        {editingName ? (
          <input
            autoFocus
            defaultValue={role.name}
            onBlur={(e) => { onPatch({ name: e.target.value.trim() || role.name }); setEditingName(false) }}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
            style={{ flex: 1, minWidth: 0, fontFamily: 'inherit', fontSize: 13, fontWeight: 600, background: 'transparent', color: 'var(--fg)', border: 'none', outline: 'none', borderBottom: '1px solid var(--border)' }}
          />
        ) : (
          <button
            onClick={() => setEditingName(true)}
            title="Rename"
            style={{ flex: 1, minWidth: 0, textAlign: 'left', fontFamily: 'inherit', fontSize: 13, fontWeight: 600, color: 'var(--fg)', background: 'transparent', border: 'none', outline: 'none', cursor: 'text', padding: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >{role.name}</button>
        )}
        {onCollapse && (
          <button
            onClick={(e) => { e.stopPropagation(); onCollapse() }}
            title="Done — back to the list"
            aria-label={`Collapse ${role.name}`}
            style={{ flexShrink: 0, width: 20, height: 20, padding: 0, display: 'grid', placeItems: 'center', border: 'none', background: 'transparent', color: 'var(--fg-muted)', cursor: 'pointer', outline: 'none', fontSize: 9 }}
          >▴</button>
        )}
        {/* CLOSE THE SESSION — the verb the user actually reached for on a running card, and
            the one that was missing entirely: with delete correctly blocked while live, a live
            card otherwise offers no way to stop its agent at all. Ends the pty; the lane and
            all its configuration stay. Live cards only — there is nothing to close otherwise. */}
        {live && onCloseSession && (
          <button
            onClick={() => {
              if (!confirmingClose) {
                setConfirmingClose(true)
                closeTimerRef.current = setTimeout(() => setConfirmingClose(false), 2500)
                return
              }
              if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
              setConfirmingClose(false)
              onCloseSession()
            }}
            title={confirmingClose
              ? `Click again to close the ${role.name} session — the lane and its config stay`
              : `Close the ${role.name} session (the lane stays)`}
            aria-label={confirmingClose ? `Confirm closing ${role.name} session` : `Close ${role.name} session`}
            data-close-session={confirmingClose ? 'confirm' : 'idle'}
            style={{
              flexShrink: 0, height: 20, padding: confirmingClose ? '0 6px' : 0,
              width: confirmingClose ? undefined : 20,
              display: 'grid', placeItems: 'center', border: 'none', borderRadius: 4,
              background: confirmingClose ? 'var(--overlay-medium)' : 'transparent',
              color: confirmingClose ? 'var(--fg)' : 'var(--fg-muted)',
              cursor: 'pointer', outline: 'none',
              fontFamily: 'var(--font-mono)', fontSize: confirmingClose ? 9 : 12,
              letterSpacing: confirmingClose ? '0.06em' : undefined,
              textTransform: confirmingClose ? 'uppercase' : undefined,
            }}
          >{confirmingClose ? 'stop?' : '■'}</button>
        )}
        {/* The coordinator is the roster's hub — the lane that routes to every other. Removing
            it would leave the roster with no dispatcher, so it's kept (workers stay removable). */}
        {!coordinator && !live && (
          // DELETING A LANE IS DESTRUCTIVE and this ✕ used to do it in one unguarded click:
          // it removes the lane's whole configuration — model, effort, accent, charter — and
          // unassigns every task pointing at it. Reported as "I closed the active agent, it
          // disappeared everywhere, can't add it anymore", because on a LIVE card ✕ reads as
          // "close this session", not "delete this lane".
          //
          // So the two verbs stop sharing a glyph: a LIVE card carries no delete control at
          // all (deleting a running lane would leave its pty with nothing in the roster to
          // represent it — an orphan; stop it first), and on an idle card the click arms a
          // confirm that names what is lost. Same click-again-to-confirm idiom as closing a
          // session, which was already the better guarded of the two despite being the less
          // destructive action.
          <button
            onClick={() => {
              if (!confirmingRemove) {
                setConfirmingRemove(true)
                removeTimerRef.current = setTimeout(() => setConfirmingRemove(false), 2500)
                return
              }
              if (removeTimerRef.current) clearTimeout(removeTimerRef.current)
              setConfirmingRemove(false)
              onRemove()
            }}
            title={confirmingRemove
              ? `Click again to delete the ${role.name} lane: its model, effort, colour and charter go${queued > 0 ? `, and ${queued} queued task${queued > 1 ? 's' : ''} will need reassigning under "Queued for no lane"` : ''}`
              : `Delete the ${role.name} lane`}
            aria-label={confirmingRemove ? `Confirm deleting ${role.name}` : `Delete ${role.name}`}
            data-role-remove={confirmingRemove ? 'confirm' : 'idle'}
            style={{
              flexShrink: 0, width: confirmingRemove ? 26 : 20, height: 20, padding: 0,
              display: 'grid', placeItems: 'center', border: 'none', borderRadius: 4,
              // Armed = a TRANSPARENT ERROR TINT plus full-strength ink, not a solid fill.
              // The solid --color-error this first carried broke the no-fills-for-state rule
              // and measured 2.81:1 on 1984-light — unreadable on the one control where
              // misreading it destroys a lane. Same treatment as the chat Stop button, and
              // for the same measured reason. The ink is --fg (the highest-contrast token),
              // and the glyph changes ✕ → ✕?, so the state is carried three ways without a
              // fill. The border stays constant: a colour-CHANGING border on a radiused
              // element is the WKWebView repaint trap.
              background: confirmingRemove ? 'color-mix(in srgb, var(--color-error, #f85149) 18%, transparent)' : 'transparent',
              color: confirmingRemove ? 'var(--fg)' : 'var(--fg-muted)',
              cursor: 'pointer', outline: 'none', fontSize: 12,
            }}
          >{confirmingRemove ? '✕?' : '✕'}</button>
        )}
      </div>

      {/* Status row — the live badge (RUNNING/WAITING/…), the queued-count chip, and the
          coordinator tag. Rendered only when there's something to say, so a plain idle card
          stays quiet. */}
      {(live || queued > 0 || coordinator) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 9, flexWrap: 'wrap' }}>
          {live && suspended && (
            <span data-lane-pill="suspended" title="Its CLI was ended while idle to free memory. Opening it resumes the conversation." style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontFamily: 'var(--font-mono)', fontSize: 9, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--fg-muted)', border: '1px solid var(--border)', borderRadius: 6, padding: '2px 6px' }}>
              {/* A ring, not the filled dot: nothing is running. */}
              <span style={{ width: 5, height: 5, borderRadius: '50%', boxSizing: 'border-box', border: '1px solid var(--fg-muted)' }} />
              suspended
            </span>
          )}
          {live && !suspended && (
            <span data-lane-pill="live" title="This lane has a live session" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontFamily: 'var(--font-mono)', fontSize: 9, letterSpacing: '0.1em', textTransform: 'uppercase', color: accent, border: `1px solid color-mix(in srgb, ${accent} 40%, transparent)`, borderRadius: 6, padding: '2px 6px' }}>
              <span style={{ width: 5, height: 5, borderRadius: '50%', background: accent }} />
              {/* The phase, not a generic "live" — running/compacting/waiting is the
                  actual answer to "who's doing what right now". */}
              {phase === 'approval' ? 'waiting for approval' : phase && phase !== 'idle' ? phase : 'live'}
            </span>
          )}
          {queued > 0 && <QueuedChip roleId={role.id} queued={queued} open={queueOpen} onToggle={onToggleQueue} />}
          {coordinator && (
            <span title="Operator — runs the roster: routes work to the other lanes, does it itself when none fits" style={{ marginLeft: 'auto', fontFamily: 'var(--font-mono)', fontSize: 9, letterSpacing: '0.1em', textTransform: 'uppercase', color: accent, opacity: 0.85 }}>
              operates
            </span>
          )}
        </div>
      )}

      {queueList}

      {/* MIDDLE — what the live lane is working on, clamped to two lines. The per-lane token
          readout that used to sit here is HIDDEN for now: it priced attention it didn't earn
          on a board about who's doing what, not spend. (formatTokens + the usage plumbing are
          left in place; the Usage & cost view still reports it.) */}
      {live && runningTask && (
        <div style={{ marginTop: 9 }}>
          <span title={runningTask} style={{
            display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden',
            fontSize: 11, lineHeight: 1.4, color: 'var(--fg-muted)',
          }}>
            ▸ {runningTask}
          </span>
        </div>
      )}

      {/* BOTTOM — compact controls, pinned to the card's base so actions line up across a row.
          Captions are omitted: with the alternatives dimmed, the lit value IS the answer. */}
      <div style={{ marginTop: 'auto', paddingTop: 12 }}>
        {/* Model + worktree. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Segmented
            name="model"
            options={ROSTER_MODELS.map((m) => ({ id: m.id, label: m.label }))}
            value={resolved.model}
            origin={pinnedField(role.model)}
            onChange={(id) => onPatch({ model: id })}
            onClear={() => onPatch({ model: undefined })}
            accent={accent}
          />
          {/* WORKTREE — the same control as the two rows above it, and that is the whole fix.
              It used to be a 9px box encoding THREE states in border-STYLE: dashed = inherited,
              solid = pinned, filled = on. A dashed vs solid 1px edge on a 9px box is not a
              perceptible difference at reading distance, it was carrying the entire
              pinned/inherited distinction, and inherited-on (grey fill) and pinned-on (accent
              fill) looked like different things while meaning the same one. It also read as a
              checkbox and behaved as a tri-state cycle, which is why it felt funky: a checkbox
              has two states and this had three.
              As a two-option segmented, the third state stops needing a drawing of its own —
              "inherited" is simply the absence of the pin ring, exactly as on model and effort.
              Clicking the lit option clears back to inherit, the same gesture as the other rows. */}
          {/* …AND FOR A COORDINATOR THERE IS NO CONTROL, because there is no choice. It runs in
              the repository itself, always (`resolveAgentConfig` enforces it over any pin).
              A SENTENCE, NOT AN ABSENCE: a control that silently disappears reads as a bug or as
              something you failed to find, so the row says the rule in the space the control
              occupied. Same right-aligned slot, same muted register as an inherited value — no
              badge, no disabled segmented (a greyed control still implies it could be un-greyed). */}
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {isCoordinator(role.id) ? (
              <span
                data-coordinator-worktree-note
                title="The coordinator merges lane branches and launches the other lanes — it works in the repository itself, never in a worktree."
                style={{
                  fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--fg-muted)',
                  whiteSpace: 'nowrap',
                }}
              >runs in the repo</span>
            ) : (
              <Segmented
                name="worktree"
                label="worktree"
                options={[{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }]}
                value={resolved.useWorktree ? 'on' : 'off'}
                origin={wt === 'inherit' ? 'inherited' : 'pinned'}
                onChange={(id) => onPatch({ useWorktree: id === 'on' })}
                onClear={() => onPatch({ useWorktree: undefined })}
                accent={accent}
              />
            )}
            {/* REMOTE CONTROL — whether this lane appears in the Claude phone app. Beside the
                worktree toggle because it is the same kind of choice: a per-lane switch with a
                preset behind it, on for the coordinator and off for everyone else. Since Claude
                Code made Remote Control auto-on, every open lane was listed; one coordinator per
                project is what is worth reaching from a phone. */}
            <Segmented
              name="remote-control"
              label="remote"
              options={[{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }]}
              value={resolved.remoteControl ? 'on' : 'off'}
              origin={role.remoteControl === undefined ? 'inherited' : 'pinned'}
              onChange={(id) => onPatch({ remoteControl: id === 'on' })}
              onClear={() => onPatch({ remoteControl: undefined })}
              accent={accent}
            />
          </div>
        </div>
        {/* Effort + primary action. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          {/* Effort has the SAME weight as the model — it is the other spend dial, and the one
              users forget. Never tucked behind a disclosure. */}
          <Segmented
            options={EFFORT_OPTIONS.map((e) => ({ id: e.id as string, label: e.label }))}
            value={resolved.effort}
            name="effort"
            origin={pinnedField(role.effort)}
            onChange={(id) => onPatch({ effort: id as Role['effort'] })}
            onClear={() => onPatch({ effort: undefined })}
            accent={accent}
          />
          {live ? (
            <button onClick={onView} className="actions-footer-btn" style={{ marginLeft: 'auto', fontSize: 11, padding: '4px 14px' }} title={`View the live ${role.name} session`}>View →</button>
          ) : (
            <button
              onClick={onLaunch}
              className="actions-footer-btn is-primary"
              style={{ marginLeft: 'auto', fontSize: 11, padding: '4px 14px' }}
              // The RESOLVED model, not `role.model` — an inherited lane has none of its own, and
              // "(undefined)" in a tooltip is how a working cascade reads as a bug.
              title={queued > 0 ? `Launch ${role.name} and start its ${queued} queued task${queued > 1 ? 's' : ''}` : `Launch a ${role.name} session (${resolved.model})`}
            >
              {queued > 0 ? `Launch ${queued} →` : 'Launch →'}
            </button>
          )}
        </div>

        {/* The lane's standing charter — appended to its system prompt at launch. Demoted to a
            tiny disclosure so it no longer eats a full line per card: the affordance carries
            the text in its tooltip; clicking expands the editor in place (blur saves, Esc
            cancels). */}
        <div style={{ marginTop: 10 }}>
          {editingPrompt ? (
            <textarea
              autoFocus
              defaultValue={charterOf(role)}
              // Text equal to the team's charter is stored as "no charter of its own", so opening
              // the editor and leaving it does not cut the lane off from later team edits.
              onBlur={(e) => { const v = e.target.value.trim(); onPatch({ prompt: teamCharter !== undefined && v === teamCharter.trim() ? undefined : v }); setEditingPrompt(false) }}
              onKeyDown={(e) => { if (e.key === 'Escape') { (e.target as HTMLTextAreaElement).value = charterOf(role); (e.target as HTMLTextAreaElement).blur() } }}
              rows={4}
              style={{
                width: '100%', boxSizing: 'border-box', resize: 'vertical', fontFamily: 'var(--font-body)',
                fontSize: 11, lineHeight: 1.5, color: 'var(--fg)', background: 'var(--overlay-subtle)',
                border: '1px solid var(--border)', borderRadius: 8, padding: '7px 9px', outline: 'none',
              }}
            />
          ) : (
            <button
              onClick={() => setEditingPrompt(true)}
              title={promptPreview ? `${promptPreview}\n\nClick to edit this lane's charter for this project only` : 'Add a standing charter for this lane'}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 5, background: 'transparent', border: 'none',
                padding: 0, cursor: 'pointer', outline: 'none', fontFamily: 'var(--font-mono)', fontSize: 9,
                letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--fg-muted)',
              }}
            >
              <svg width="6" height="8" viewBox="0 0 6 8" fill="none" style={{ display: 'block' }}>
                <path d="M1 1l3 3-3 3" stroke="var(--fg-muted)" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {promptPreview ? (ownsCharter ? 'charter · differs from team' : teamCharter !== undefined ? 'charter · from team' : 'charter') : '+ charter'}
            </button>
          )}
          {!editingPrompt && ownsCharter && teamCharter !== undefined && (
            <button
              onClick={() => onPatch({ prompt: undefined })}
              title="Drop this project's charter for the lane and use the team's"
              style={{
                marginLeft: 10, background: 'transparent', border: 'none', padding: 0, cursor: 'pointer', outline: 'none',
                fontFamily: 'var(--font-mono)', fontSize: 9, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--fg-muted)',
              }}
            >
              use team's
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/** Shared height for every row in the READY list, including "+ Add agent" — the whole point
 *  is that they read as one family of quiet, launchable things. */
const ROW_H = 34
/** ONE left edge for the whole column. The section label, a lane row's first ink (its orb)
 *  and "+ Add agent"'s text all start here; before this they started at 2px, 26px and 12px
 *  respectively, which is what read as ragged. */
const COLUMN_INSET = 10
/** The rows draw a 1px border and the section label does not, so aligning their INK means
 *  the label carries that pixel too. Measured, not guessed — the driver asserts ink edges. */
const ROW_BORDER = 1

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div style={{
      fontFamily: 'var(--font-mono)', fontSize: 10, textTransform: 'uppercase',
      letterSpacing: '0.16em', color: 'var(--fg-muted)', margin: `0 0 8px ${COLUMN_INSET + ROW_BORDER}px`,
    }}>
      {children}
    </div>
  )
}

/** A template, as a one-click card in the empty state. Shows what you'd be adding — the
 *  model and effort it pins, and the first line of its charter — because "Code" alone doesn't
 *  say why you'd pick it. No accent FILL; the lane's colour rides its dot, as everywhere else. */
function PresetCard({ preset, onClick }: { preset: Role; onClick: () => void }) {
  const [hover, setHover] = useState(false)
  const accent = preset.accent || 'var(--accent)'
  const model = ROSTER_MODELS.find((m) => m.id === preset.model)?.label ?? preset.model
  const effort = EFFORT_OPTIONS.find((e) => e.id === (preset.effort ?? 'high'))?.label ?? 'High'
  const gist = (preset.prompt ?? '').split(/(?<=[.!?])\s/)[0] ?? ''
  return (
    <button
      data-preset={preset.id}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      title={`Add a ${preset.name} lane — ${model}, ${effort} effort`}
      style={{
        display: 'flex', flexDirection: 'column', gap: 5, alignItems: 'stretch',
        padding: '10px 12px', textAlign: 'left', cursor: 'pointer', outline: 'none',
        borderRadius: 'var(--radius-md)', border: '1px solid var(--border)',
        background: hover ? 'var(--overlay-medium)' : 'var(--overlay-subtle)',
        fontFamily: 'inherit', transition: 'background 120ms ease',
      }}
    >
      <span style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
        <span style={{ width: 7, height: 7, borderRadius: '50%', background: accent, flexShrink: 0 }} />
        <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600, color: 'var(--fg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {preset.name}
        </span>
        <span style={{ flexShrink: 0, fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--fg-muted)' }}>
          {model} · {effort}
        </span>
      </span>
      {gist && (
        <span style={{
          fontSize: 11, lineHeight: 1.45, color: 'color-mix(in srgb, var(--fg) 72%, transparent)',
          display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden',
        }}>
          {gist}
        </span>
      )}
    </button>
  )
}

/** "+ Add agent" once the board is populated. Same height and quiet weight as the rows it
 *  sits among; clicking opens the same templates the empty state offers, so there is one way
 *  to add a lane, not two. Falls back to a plain blank-lane button when every preset is
 *  already on the board. */
function AddAgentControl({ presets, onAddPreset, onAddBlank, openNonce = 0 }: {
  presets: Role[]
  onAddPreset: (p: Role) => void
  onAddBlank: () => void
  /** Bumped when an outside caller (the sidebar's `+`) asks for a lane. */
  openNonce?: number
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  // Start at whatever we mounted with, so the value alone never opens the menu — only a CHANGE
  // does. Matters for the empty roster, which renders the preset cards instead of this control:
  // its request is consumed with nothing mounted to answer it, and this control must not pop
  // open later when the first lane makes it appear.
  const seenNonce = useRef(openNonce)
  const [flash, setFlash] = useState(false)
  useEffect(() => {
    if (openNonce === seenNonce.current) return
    seenNonce.current = openNonce
    ref.current?.scrollIntoView({ block: 'nearest' })
    // WITH EVERY PRESET ALREADY ON THE ROSTER THERE IS NO MENU — and this used to fall back to
    // `onAddBlank()`, which appends a `New role` lane and persists it through `onUpdateProject`.
    // So one glyph had two outcomes decided by hidden state: open a chooser (mutates nothing),
    // or write to projects.json (mutates immediately, no confirmation, from two screens away).
    // A request from OUTSIDE this panel never writes durable data. It shows you where the verb
    // lives — scroll it in, flash it once — and you choose. The button's own click keeps the
    // blank-lane fallback: pressing it means you are already looking at the surface that owns
    // lanes, which is the whole difference.
    if (!presets.length) {
      setFlash(true)
      return
    }
    setOpen(true)
  }, [openNonce, presets.length])
  // Flashing is time-boxed here rather than in the effect above so the timer is cleared on
  // unmount and a second request restarts it cleanly.
  useEffect(() => {
    if (!flash) return
    const t = setTimeout(() => setFlash(false), FLASH_MS)
    return () => clearTimeout(t)
  }, [flash, openNonce])
  // THE MENU OPENS WHERE THERE IS ROOM (lib/menu-placement). It always opened upward, and this
  // control sits at the foot of the Team tab's scroller, under the project header: once the preset
  // list grew, the menu's top ran past the scroller's top edge — under the header, where no amount
  // of scrolling reaches — and the first presets could be neither seen nor clicked. Scrolling the
  // menu into view could not fix that, since nothing can scroll above a scroller's top. Now the
  // trigger is brought into view first, then the menu takes the side with room inside the visible
  // part of the scroller, or the roomier side with a height cap, and scrolls inside itself.
  useLayoutEffect(() => {
    if (open) buttonRef.current?.scrollIntoView({ block: 'nearest' })
  }, [open])
  const place = useMenuPlacement(open, buttonRef, menuRef, 'above')
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button
        ref={buttonRef}
        data-add-agent
        data-add-lane-flash={flash ? 'true' : undefined}
        className={flash ? 'roster-add-flash' : undefined}
        onClick={() => (presets.length ? setOpen((v) => !v) : onAddBlank())}
        title="Add an agent lane"
        style={{
          display: 'flex', alignItems: 'center', gap: 6, width: '100%',
          height: ROW_H, padding: `0 ${COLUMN_INSET}px`, boxSizing: 'border-box', cursor: 'pointer',
          border: '1px dashed var(--border)', borderRadius: 'var(--radius-md)', background: open ? 'var(--overlay-subtle)' : 'transparent',
          color: open ? 'var(--fg)' : 'var(--fg-muted)', outline: 'none', fontFamily: 'inherit', fontSize: 11,
          transition: 'background 120ms ease, color 120ms ease',
        }}
        onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--overlay-subtle)'; e.currentTarget.style.color = 'var(--fg)' }}
        onMouseLeave={(e) => { if (!open) { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'var(--fg-muted)' } }}
      >
        + Add agent
      </button>
      {open && (
        <div ref={menuRef} data-add-agent-menu={place?.side ?? 'measuring'} style={{
          position: 'absolute', left: 0, zIndex: 40, minWidth: 240, overflowY: 'auto', boxSizing: 'border-box',
          ...((place?.side ?? 'above') === 'above' ? { bottom: ROW_H + 4 } : { top: ROW_H + 4 }),
          ...(place ? { maxHeight: place.maxHeight } : {}),
          borderRadius: 'var(--radius-md)', border: '1px solid var(--border)', background: 'var(--bg-surface)',
          boxShadow: '0 10px 32px rgba(0,0,0,0.35)', padding: '3px 0',
        }}>
          {presets.map((p) => {
            const model = ROSTER_MODELS.find((m) => m.id === p.model)?.label ?? p.model
            return (
              <button
                key={p.id}
                data-preset={p.id}
                onClick={() => { onAddPreset(p); setOpen(false) }}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
                  padding: '6px 11px', background: 'transparent', border: 'none', outline: 'none',
                  cursor: 'pointer', fontFamily: 'inherit',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--overlay-subtle)' }}
                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
              >
                <span style={{ width: 7, height: 7, borderRadius: '50%', background: p.accent || 'var(--accent)', flexShrink: 0 }} />
                <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: 'var(--fg)' }}>{p.name}</span>
                <span style={{ flexShrink: 0, fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--fg-muted)' }}>{model}</span>
              </button>
            )
          })}
          <div style={{ borderTop: '1px solid var(--border)', marginTop: 3, paddingTop: 3 }}>
            <button
              onClick={() => { onAddBlank(); setOpen(false) }}
              style={{
                display: 'flex', alignItems: 'center', width: '100%', textAlign: 'left',
                padding: '6px 11px', background: 'transparent', border: 'none', outline: 'none',
                cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, color: 'var(--fg-muted)',
              }}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--overlay-subtle)' }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
            >
              Blank lane…
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/** An idle lane, at one row. It has to answer "what is this lane" (name + pinned model and
 *  effort, so you can pick one without opening it) and "start it" — nothing else. Everything
 *  editable lives behind the ⌄, which swaps in the full RoleCard. */
function LaneRow({
  role, coordinator, queued = 0, onToggleQueue, queueOpen, selected, onToggleSelect, onExpand,
  onDragStart, onDragEnd, onPickAccent, onLaunch,
}: {
  role: Role
  coordinator?: boolean
  queued?: number
  onToggleQueue?: () => void
  queueOpen?: boolean
  selected?: boolean
  onToggleSelect?: () => void
  onExpand: () => void
  onDragStart?: () => void
  onDragEnd?: () => void
  onPickAccent?: (anchor: { top: number; left: number }) => void
  onLaunch: () => void
}) {
  const [hover, setHover] = useState(false)
  const accent = role.accent || 'var(--accent)'
  const effort = EFFORT_OPTIONS.find((e) => e.id === (role.effort ?? 'high'))?.label ?? 'High'
  const model = ROSTER_MODELS.find((m) => m.id === role.model)?.label ?? role.model

  return (
    <div
      data-roster-row={role.id}
      // THE ROW IS THE DRAG HANDLE. A grip that is invisible at rest must not reserve space
      // at rest — the old one cost 10px + the row's 8px gap permanently, which is what pushed
      // every lane name off the column's left edge for an affordance you couldn't see. The
      // sidebar's lane rows already work this way (their wrapper owns the drag, no grip), so
      // this makes the two surfaces agree rather than adding a third pattern. It also needs no
      // gutter, which the 6px-inset sidebar doesn't have. Grips stay on RoleCard, where a box
      // full of inputs and selectable text genuinely needs its drag surface carved out — and
      // where the grip is always visible, so its 10px buys something.
      draggable={!!onDragStart}
      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; onDragStart?.() }}
      onDragEnd={() => onDragEnd?.()}
      onClick={(e) => {
        // Buttons only. Testing for [draggable] here would now match the ROW itself, so every
        // click would bail out and selection would silently stop working.
        if ((e.target as HTMLElement).closest('button')) return
        onToggleSelect?.()
      }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      title={`${role.name} — ${model}, ${effort} effort`}
      style={{
        display: 'flex', alignItems: 'center', gap: 8,
        // One column edge: this padding puts the orb at COLUMN_INSET, where the section label
        // and "+ Add agent" also start.
        height: ROW_H, padding: `0 ${COLUMN_INSET}px`, boxSizing: 'border-box',
        borderRadius: 'var(--radius-md)', cursor: 'pointer',
        // Same quiet weight as "+ Add agent": a 1px border that never changes colour, with
        // state carried by the background. Selection adds the card's faint tint + inset ring.
        border: '1px solid var(--border)',
        background: selected
          ? `color-mix(in srgb, ${accent} 10%, var(--overlay-subtle))`
          : hover ? 'var(--overlay-subtle)' : 'transparent',
        boxShadow: selected ? `inset 0 0 0 1px color-mix(in srgb, ${accent} 55%, transparent)` : 'none',
        transition: 'background 120ms ease',
      }}
    >
      <span
        data-accent-orb={role.id}
        title={onPickAccent ? `${role.name} — right-click to recolour` : undefined}
        onContextMenu={onPickAccent && ((e) => {
          e.preventDefault(); e.stopPropagation()
          const r = e.currentTarget.getBoundingClientRect()
          onPickAccent({ top: r.bottom + 6, left: r.left })
        })}
        style={{ width: 10, flexShrink: 0, display: 'grid', placeItems: 'center' }}
      >
        <span style={{ width: 7, height: 7, borderRadius: '50%', background: accent }} />
      </span>

      <span data-lane-name style={{
        flex: 1, minWidth: 0, fontSize: 12, fontWeight: 500, color: 'var(--fg)',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      }}>
        {role.name}
      </span>

      {/* The pinned config, still readable without opening anything — it's how you tell one
          lane from another when they're all just rows. */}
      <span data-lane-config style={{
        flexShrink: 0, fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--fg-muted)',
      }}>
        {/* `· worktree` is suppressed for a coordinator — it never gets one, so naming it here
            would imply a state it can be in. Read off the RESOLVED config rather than the raw
            pin, which is also what makes a stale persisted `true` stop showing. */}
        {model} · {effort}{!isCoordinator(role.id) && resolveAgentConfig(role).useWorktree ? ' · worktree' : ''}
      </span>

      {queued > 0 && <QueuedChip roleId={role.id} queued={queued} open={queueOpen} onToggle={onToggleQueue} />}
      {coordinator && (
        <span title="Operator — runs the roster: routes work to the other lanes, does it itself when none fits" style={{
          flexShrink: 0, fontFamily: 'var(--font-mono)', fontSize: 9, letterSpacing: '0.1em',
          textTransform: 'uppercase', color: accent,
        }}>
          operates
        </span>
      )}

      <button
        onClick={(e) => { e.stopPropagation(); onExpand() }}
        title={`Configure ${role.name}`}
        aria-label={`Configure ${role.name}`}
        style={{
          flexShrink: 0, width: 18, height: 18, padding: 0, display: 'grid', placeItems: 'center',
          border: 'none', background: 'transparent', color: 'var(--fg-muted)',
          cursor: 'pointer', outline: 'none', fontSize: 9,
          opacity: hover ? 1 : 0, transition: 'opacity 120ms ease',
        }}
      >▾</button>
      <button
        onClick={(e) => { e.stopPropagation(); onLaunch() }}
        className="actions-footer-btn is-primary"
        style={{ flexShrink: 0, fontSize: 10, padding: '3px 11px' }}
        title={queued > 0
          ? `Launch ${role.name} and start its ${queued} queued task${queued > 1 ? 's' : ''}`
          : `Launch a ${role.name} session (${model})`}
      >
        {queued > 0 ? `Launch ${queued} →` : 'Launch →'}
      </button>
    </div>
  )
}


/** The `N queued` chip on a lane's card or row. With `onToggle` it is a button that opens the
 *  lane's queued list; without one it is the plain count it always was. */
function QueuedChip({ roleId, queued, open, onToggle }: { roleId: string; queued: number; open?: boolean; onToggle?: () => void }) {
  const style: React.CSSProperties = {
    flexShrink: 0, fontFamily: 'var(--font-mono)', fontSize: 9, letterSpacing: '0.08em',
    textTransform: 'uppercase', color: open ? 'var(--fg)' : 'var(--fg-muted)',
    border: '1px solid var(--border)', borderRadius: 6, padding: '2px 6px',
    background: open ? 'var(--overlay-subtle)' : 'transparent',
  }
  const label = `${queued} queued`
  const title = `${queued} queued task${queued > 1 ? 's' : ''} for this agent`
  if (!onToggle) return <span title={title} style={style}>{label}</span>
  return (
    <button
      data-queued-toggle={roleId}
      aria-expanded={!!open}
      onClick={(e) => { e.stopPropagation(); onToggle() }}
      title={open ? 'Hide the queued tasks' : `${title} — show them`}
      style={{ ...style, cursor: 'pointer', outline: 'none', lineHeight: 'inherit' }}
    >{label}</button>
  )
}

/** A lane's queued tasks, listed under its card or row: read one in full, send it, or delete it.
 *
 *  This is where queued work is seen since the Board was removed (2026-12-07). `send` is the
 *  Board's `Send →`: a live lane gets the task pasted in, an idle one is launched and picks up
 *  its queue. A live lane has no `Launch`, so without it a task queued for a live lane (the
 *  dispatch path does this when it cannot end a released lane) could not be sent from here.
 *  Delete is two presses, the same confirm the lane's own ✕ uses: a queued task is someone's
 *  written request and there is no undo. */
function QueuedTasks({ roleId, tasks, onRemove, onSend, lanes, onAssign }: {
  roleId: string
  tasks: ProjectTask[]
  onRemove?: (taskId: string) => void
  onSend?: (taskId: string) => void
  /** Only on the "Queued for no lane" list: a picker per task that gives it one of these lanes. */
  lanes?: Role[]
  onAssign?: (taskId: string, roleId: string) => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  return (
    <ol data-queued-list={roleId} style={{ listStyle: 'none', margin: '6px 0 2px', padding: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
      {tasks.map((t) => {
        const full = open === t.id
        return (
          <li key={t.id} data-queued-task={t.id} style={{ display: 'flex', alignItems: 'baseline', gap: 8, padding: `3px ${COLUMN_INSET}px`, fontSize: 11, borderRadius: 4, background: full ? 'var(--overlay-subtle)' : 'transparent' }}>
            <button
              data-queued-view={t.id}
              aria-expanded={full}
              onClick={(e) => { e.stopPropagation(); setOpen((cur) => (cur === t.id ? null : t.id)) }}
              title={full ? 'Show less' : 'Show the whole task'}
              style={{
                flex: 1, minWidth: 0, textAlign: 'left', padding: 0, border: 'none', background: 'transparent',
                cursor: 'pointer', outline: 'none', font: 'inherit', fontSize: 11, color: 'var(--fg)', lineHeight: 1.5,
                ...(full
                  ? { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }
                  : { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }),
              }}
            >{t.text}</button>
            <span style={{ flexShrink: 0, fontFamily: 'var(--font-mono)', fontSize: 9, color: 'var(--fg-muted)' }}>{relativeTime(t.createdAt)}</span>
            {onSend && (
              <button
                data-queued-send={t.id}
                onClick={(e) => { e.stopPropagation(); onSend(t.id) }}
                title="Send this task to the lane now"
                style={{
                  flexShrink: 0, padding: '0 4px', border: 'none', borderRadius: 'var(--radius-sm)',
                  background: 'transparent', color: 'var(--fg-muted)', cursor: 'pointer', outline: 'none',
                  fontFamily: 'var(--font-mono)', fontSize: 9, textTransform: 'uppercase', letterSpacing: '0.06em',
                }}
              >send</button>
            )}
            {onAssign && lanes && lanes.length > 0 && (
              // Same control as the Comms log's `route to…`. Picking a lane only queues the task
              // there; it is sent by that lane's `send` or Launch, like any other queued task.
              <select
                data-queued-assign={t.id}
                aria-label="Assign to a lane"
                defaultValue=""
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => { if (e.target.value) onAssign(t.id, e.target.value) }}
                title={t.roleId ? `Its lane, ${t.roleId}, is gone. Give it one of this project's lanes` : "Give it one of this project's lanes"}
                style={{ flexShrink: 0, maxWidth: 110, padding: '1px 4px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', background: 'var(--btn-bg)', color: 'var(--fg)', cursor: 'pointer', outline: 'none', fontFamily: 'var(--font-mono)', fontSize: 9 }}
              >
                <option value="" disabled>assign to…</option>
                {lanes.map((r) => (<option key={r.id} value={r.id}>{r.name}</option>))}
              </select>
            )}
            {onRemove && (
              <button
                data-queued-delete={t.id}
                onClick={(e) => {
                  e.stopPropagation()
                  if (confirming === t.id) { setConfirming(null); onRemove(t.id) } else setConfirming(t.id)
                }}
                onBlur={() => setConfirming((cur) => (cur === t.id ? null : cur))}
                title={confirming === t.id ? 'Click again to delete this task' : 'Delete this queued task'}
                style={{
                  flexShrink: 0, padding: '0 4px', border: 'none', borderRadius: 'var(--radius-sm)',
                  background: confirming === t.id ? 'color-mix(in srgb, var(--color-error, #f85149) 18%, transparent)' : 'transparent',
                  color: confirming === t.id ? 'var(--fg)' : 'var(--fg-muted)', cursor: 'pointer', outline: 'none',
                  fontFamily: 'var(--font-mono)', fontSize: 9, textTransform: 'uppercase', letterSpacing: '0.06em',
                }}
              >{confirming === t.id ? 'delete?' : 'delete'}</button>
            )}
          </li>
        )
      })}
    </ol>
  )
}
