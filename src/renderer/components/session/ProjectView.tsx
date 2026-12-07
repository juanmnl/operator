import type { ArtifactReport, Project, ProjectPatch, Role } from '../../../shared/types'
import { ToolbarTabs } from '../ToolbarTabs'
import { useEffect, useState } from 'react'
import type { ProjectIdentity } from '../../../shared/types'
import { describeProject } from '../../lib/project-description'
import { laneTextColor } from '../../lib/lane-color'
import { DragRegion } from '../DragRegion'
import { SidebarToggle } from '../SidebarToggle'
import { RosterPanel, type LaneSession } from './RosterPanel'
import { ProjectMemoryPanel } from './ProjectMemoryPanel'
import { CommsLog } from './CommsLog'
import { TOOLBAR_BAND_H } from '../../lib/chrome'

// The project-level workspace. Home for the things that belong to the PROJECT (not a single
// session).
//
// TEAM IS PROJECT HOME: the lanes, what each is running and has queued, and the Comms log of what
// was asked of whom, with the actions on a dispatch that stopped. The Board (Backlog · Running ·
// Waiting · Done) was Project Home until 2026-12-07; its unique actions moved here and it was
// removed (dev/results/scale-back-batch-2-2026-12-07.md).

type ProjectTab = 'team' | 'memory'
const LABELS: Record<ProjectTab, string> = { team: 'Team', memory: 'Memory' }

export function ProjectView({
  project, tab, onSelectTab, onBack, onToggleSidebar, sidebarCollapsed,
  onUpdateProject, onLaunchRole, liveRoles, suspendedRoles, laneSessions, onFocusTerminal, onCloseTerminal,
  onRemoveTask, onSendTask, onAssignTask,
  onApproveDispatch, onRejectDispatch, onAssignDispatch, onRetryDispatch,
  resumableCount, onResumeProject, onCloseProject, chatterPaused, onToggleChatter,
  addLaneRequest, onAddLaneRequestHandled, reports,
}: {
  project: Project
  tab: ProjectTab
  onSelectTab: (t: ProjectTab) => void
  /** Back to the gallery — the drill-in needs a visible way out even with the sidebar collapsed. */
  onBack?: () => void
  /** Collapse/expand the sidebar — the same control the session toolbar and the channel carry.
   *  `SessionToolbar` is not rendered in this content mode, so without it there is no toggle here. */
  onToggleSidebar?: () => void
  sidebarCollapsed?: boolean
  onUpdateProject?: (id: string, patch: ProjectPatch) => void
  /** `brief` is the launch row's "what do you want done?" — the agent's opening message.
   *  `launchDevServer` is required (an optional one silently launched with it off), and the
   *  result is reported back so the roster can tell a failed spawn from a successful one. */
  onLaunchRole?: (project: Project, role: Role, opts: { brief?: string; launchDevServer: boolean }) => Promise<{ id: string } | undefined> | void
  liveRoles?: Record<string, string>
  /** Lanes in `liveRoles` suspended while idle, for the Team tab (RosterPanel). */
  suspendedRoles?: ReadonlySet<string>
  /** roleId → live session runtime (phase/usage), for the Team card's mission-control read. */
  laneSessions?: Record<string, LaneSession>
  /** Every report the app knows about, scoped to this project by the Comms log. */
  reports?: readonly ArtifactReport[]
  onFocusTerminal?: (terminalId: string) => void
  onCloseTerminal?: (terminalId: string) => void
  /** Delete a queued task from a lane's queued list on Team. */
  onRemoveTask: (taskId: string) => void
  /** Send one queued task to its lane (live: pasted in; idle: launched with its queue). */
  onSendTask?: (taskId: string) => void
  /** Give a queued task that names no lane of the roster one of its lanes. */
  onAssignTask?: (taskId: string, roleId: string) => void
  /** Approve / decline a dispatch a NON-coordinator lane asked for. Absent = read-only log. */
  onApproveDispatch?: (projectId: string, id: string) => void
  onRejectDispatch?: (projectId: string, id: string) => void
  /** Re-deliver a dispatch that was sent and never arrived — same loop, so a failed retry is
   *  visible as another failure. */
  onRetryDispatch?: (projectId: string, id: string) => void
  /** Route an unassigned dispatch to a real lane, from the Comms log. */
  onAssignDispatch?: (projectId: string, id: string, roleId: string) => void
  /** Saved-but-not-live agents of this project — resumable as a group. */
  resumableCount?: number
  onResumeProject?: () => void
  /** Close project: end its lanes and take it off the rail. Opens the close guard when there are
   *  lanes to end (DashboardView `requestCloseProject`). */
  onCloseProject?: () => void
  /** The agent→agent delivery kill switch. It lived in the channel header, which is gone; a
   *  switch that exists for incidents has to stay reachable during one, so it sits on Team —
   *  next to the lanes whose chatter it stops. */
  chatterPaused?: boolean
  onToggleChatter?: () => void
  /** A lane was asked for from outside — the sidebar's `+`. Forwarded to the roster, which is
   *  the surface that owns adding one; see `RosterPanel`'s prop doc for why it's consume-once. */
  addLaneRequest?: boolean
  onAddLaneRequestHandled?: () => void
}) {
  const tabs: ProjectTab[] = ['team', 'memory']
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minWidth: 0, background: 'var(--bg-terminal)' }}>
      <DragRegion data-toolbar-header="project" style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 12, height: TOOLBAR_BAND_H, padding: '0 16px', boxSizing: 'border-box', borderBottom: '1px solid var(--border)' }}>
        {/* Same control, same position as the other two toolbar headers. */}
        {onToggleSidebar && (
          <SidebarToggle collapsed={sidebarCollapsed} onToggle={onToggleSidebar} />
        )}
        {/* Leading back-chevron: the way out of the drill-in, present even when the sidebar
            (with its logo) is collapsed. */}
        {onBack && (
          <button
            onClick={onBack}
            title="All projects (⌘⇧O)"
            aria-label="All projects"
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              width: 16, height: 16, padding: 0, marginRight: -6, flexShrink: 0,
              background: 'none', border: 'none', outline: 'none', cursor: 'pointer',
              color: 'var(--fg-muted)', fontSize: 12, lineHeight: 1,
            }}
          >‹</button>
        )}
        <span style={{ fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: 'var(--fg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {project.name}
        </span>
        <ToolbarTabs
          // Test hooks: which tab you land on is the point of several navigation verbs (the
          // sidebar's `+` says roster and must reach Team), and a driver cannot read the accent.
          tabs={tabs.map((id) => ({ id, label: LABELS[id] }))}
          active={tab}
          onSelect={onSelectTab}
          dataAttr="data-project-tab"
        />
        <span style={{ flex: 1 }} />
        {/* Group resume: bring back every previously open agent of this project. */}
        {(resumableCount ?? 0) > 0 && onResumeProject && (
          <button
            onClick={onResumeProject}
            title="Re-open every previously open agent of this project, continuing its conversation"
            style={{
              cursor: 'pointer', outline: 'none',
              fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 500,
              textTransform: 'uppercase', letterSpacing: '0.14em',
              padding: '3px 10px', borderRadius: 6,
              border: '1px solid var(--border)', background: 'transparent',
              color: 'var(--fg-muted)',
            }}
          >
            Resume {resumableCount} agent{resumableCount! > 1 ? 's' : ''}
          </button>
        )}
        {/* Close project, quiet: body text, no fill. The rail's ⋯ and the gallery card carry the
            same verb, and the palette lists it; this is the one on the page you are looking at. */}
        {onCloseProject && (
          <button
            data-project-close
            onClick={onCloseProject}
            title={'End this project’s agents and take it off the rail. Its\u00a0roster, tasks and notes stay.'}
            onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--fg)' }}
            onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--fg-muted)' }}
            onFocus={(e) => { e.currentTarget.style.color = 'var(--fg)' }}
            onBlur={(e) => { e.currentTarget.style.color = 'var(--fg-muted)' }}
            style={{
              flexShrink: 0, cursor: 'pointer', outline: 'none', padding: '3px 2px',
              fontFamily: 'var(--font-body)', fontSize: 12,
              border: 'none', background: 'transparent', color: 'var(--fg-muted)',
            }}
          >
            Close project
          </button>
        )}
      </DragRegion>

      {/* WHAT THIS PROJECT IS — above the work, on every tab.
          Project Home showed only the task store, so for the 13 of 20 projects Operator has
          never run in it was four empty gutters and nothing else. An empty store is not an empty
          project: every one of them describes itself somewhere, and its folder always says
          something. Derived, with its source named — text a user cannot trace is text they can
          neither trust nor correct. */}
      <ProjectIdentityBlock project={project} />
      {/* `scroll`, not `auto`, because the roster below is a CENTRED measure box. styles.css
          gives ::-webkit-scrollbar an explicit width, which makes it a classic scrollbar that
          eats 6px of the content box — so a centred child re-centred 3px to the left the
          moment the roster grew past the fold (measured: 374 → 371). Always-on reserves that
          6px in both states; the track is transparent and a short roster draws no thumb, so
          nothing about it is visible.
          The toolbar header above is full-width and NOT centred, so it never moved: this view
          needs the reservation, not PageShell's move-the-header-inside restructure. */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'scroll' }}>
        {tab === 'team' && (
          <div style={{ maxWidth: 760, margin: '0 auto', padding: '10px 16px 28px' }}>
            {/* THE COMMS LOG, ABOVE THE ROSTER. It is where a held, undelivered or unassigned
                dispatch is acted on (approve/decline, retry/dismiss, route/dismiss), so it sits
                above the fold and opens by itself when one is waiting. Collapsed it is one line.
                It is also the record — who routed what to whom, how it landed, what came back —
                and the only surface for the agent↔agent brake outcomes. */}
            <CommsLog
              project={project}
              reports={reports}
              onApprove={onApproveDispatch && ((id) => onApproveDispatch(project.id, id))}
              onReject={onRejectDispatch && ((id) => onRejectDispatch(project.id, id))}
              onRetry={onRetryDispatch && ((id) => onRetryDispatch(project.id, id))}
              onRoute={onAssignDispatch && ((id, roleId) => onAssignDispatch(project.id, id, roleId))}
            />
            <RosterPanel
              project={project}
              onUpdateProject={onUpdateProject}
              onLaunchRole={onLaunchRole}
              liveRoles={liveRoles}
              suspendedRoles={suspendedRoles}
              laneSessions={laneSessions}
              onFocusTerminal={onFocusTerminal}
              onCloseTerminal={onCloseTerminal}
              onRemoveTask={onRemoveTask}
              onSendTask={onSendTask}
              onAssignTask={onAssignTask}
              chatterPaused={chatterPaused}
              onToggleChatter={onToggleChatter}
              addLaneRequest={addLaneRequest}
              onAddLaneRequestHandled={onAddLaneRequestHandled}
            />
          </div>
        )}
        {tab === 'memory' && (
          <div style={{ maxWidth: 1200, margin: '0 auto', padding: '24px 28px 48px', boxSizing: 'border-box' }}>
            <ProjectMemoryPanel projectPath={project.path} />
          </div>
        )}
      </div>
    </div>
  )
}


/** The identity line: what the project IS, and what its folder is doing right now.
 *
 *  The description is DERIVED (see lib/project-description) and carries a provenance chip, which
 *  is also where a correction would go — `contextNotes` is meant to become an override of this,
 *  never a blank box demanding prose. The folder line is a plain `git` read, and it is what makes
 *  a project with no tasks still have something true on screen. */
function ProjectIdentityBlock({ project }: { project: Project }) {
  const [ident, setIdent] = useState<ProjectIdentity | null>(null)
  useEffect(() => {
    let live = true
    setIdent(null)
    if (!project.path) return
    void window.operator.projectIdentity?.(project.path)
      .then((r) => { if (live) setIdent(r) })
      .catch(() => { /* a folder we cannot read simply shows nothing */ })
    return () => { live = false }
  }, [project.path])

  if (!ident) return null

  // The folder is gone. Two real projects point at directories that no longer exist, and a
  // landing derived from a folder MUST say so rather than rendering as though it were empty.
  if (ident.missing) {
    return (
      <div data-project-identity="missing" style={{ padding: '10px 16px', borderBottom: '1px solid var(--border)' }}>
        <p style={{ fontSize: 13, color: 'var(--fg)', margin: 0 }}>
          This project&rsquo;s folder is not on disk.
        </p>
        <p style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--fg-muted)', margin: '3px 0 0' }}>
          {project.path}
        </p>
      </div>
    )
  }

  const desc = describeProject({
    contextNotes: project.contextNotes,
    hubNote: ident.hubNote,
    readme: ident.readme,
    claudeMd: ident.claudeMd,
    packageJson: ident.packageJson,
  }, project.name)

  const facts = [
    ident.branch,
    ident.dirty > 0 ? `${ident.dirty} uncommitted` : null,
    ident.lastCommit ? `last: ${ident.lastCommit}` : null,
  ].filter(Boolean) as string[]

  // Nothing to say at all — no description anywhere and no git. Render nothing rather than an
  // empty frame: a hole with a border round it is worse than no hole.
  if (!desc.text && !facts.length) return null

  return (
    <div data-project-identity style={{ padding: '10px 16px', borderBottom: '1px solid var(--border)' }}>
      {desc.text && (
        <p data-project-desc style={{
          margin: 0, fontSize: 13, lineHeight: 1.45, color: 'var(--fg)',
          display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden',
        }}>
          {desc.text}
          {/* Provenance is the edit affordance, not a footnote: the place you check where a
              sentence came from is exactly where you would fix it. Amber when the text came from
              a file about a DIFFERENT project — the `-landing` repos point at their parent
              product's note, which is real context with the wrong subject. */}
          <span
            data-project-desc-source={desc.from}
            title={desc.suspect
              ? `From this project's ${desc.from} — but it appears to describe a different project`
              : `From this project's ${desc.from}`}
            style={{
              marginLeft: 8, fontFamily: 'var(--font-mono)', fontSize: 10,
              letterSpacing: '0.06em', whiteSpace: 'nowrap',
              color: desc.suspect ? laneTextColor('var(--color-warning)') : 'var(--fg-muted)',
            }}
          >
            {desc.from}
          </span>
        </p>
      )}
      {facts.length > 0 && (
        <p data-project-facts style={{
          margin: desc.text ? '4px 0 0' : 0,
          fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--fg-muted)',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>
          {facts.join(' · ')}
        </p>
      )}
    </div>
  )
}
