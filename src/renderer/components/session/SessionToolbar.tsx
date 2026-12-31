import { useEffect, useState } from 'react'
import { ToolbarTabs } from '../ToolbarTabs'
import type { EffortLevel, McpServerInfo } from '../../../shared/types'
import { DragRegion } from '../DragRegion'
import { SidebarToggle } from '../SidebarToggle'
import { PopMenu } from '../PopMenu'
import { TOOLBAR_BAND_H } from '../../lib/chrome'
import { EFFORT_OPTIONS } from '../../lib/effort'
import { ROSTER_MODELS, modelFamilyLabel } from '../../lib/roster'
import { effortCommand, modelCommand, normalizeModelId } from '../../lib/lane-tuning'
import { submitQueue } from '../../lib/submit-queue'
import { isBetweenTurns } from '../../lib/comms'

const TYPE_VARS: Record<string, string> = {
  stdio: 'var(--mcp-stdio)',
  http: 'var(--mcp-http)',
  cloud: 'var(--mcp-cloud)',
}

function typeColor(type?: string): string {
  return (type && TYPE_VARS[type]) || 'var(--fg-muted)'
}

// ONE metric for every item in the toolbar's right cluster. They used to be sized two
// different ways — the badges by `padding: 2px` + `lineHeight: 16px` (a 20px box), the panel
// toggle by a fixed 22×22 — so they never shared a box height, and nothing declared
// `flexShrink: 0` or `nowrap`. Under width pressure (measured: ≤ ~780px) that squeezed the
// badges until their text WRAPPED to two lines (a 36px-tall "2 MCP" beside a 20px "High")
// and squashed the icon button to 17px wide, while the row's own space-between let the
// localhost chip ride over the Console/Preview control.
//
// So: same height, contents centred by flex (not by line-height), nothing shrinks, nothing
// wraps. The transparent 1px border keeps the bordered localhost chip exactly the same box
// as the borderless ones — and each element's border colour is CONSTANT, so this doesn't
// trip the WKWebView "no colour-changing border on a radiused element" rule.
const CHIP_H = 22
const chipBase: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  height: CHIP_H,
  padding: '0 8px',
  boxSizing: 'border-box',
  flexShrink: 0,
  whiteSpace: 'nowrap',
  fontFamily: 'inherit',
  fontSize: 11,
  fontWeight: 500,
  lineHeight: 1,
  borderRadius: 4,
  border: '1px solid transparent',
  background: 'transparent',
}

interface SessionToolbarProps {
  projectPath: string
  projectName: string
  /** Up one level: back to Project Home (agents, tasks, memory). The session view was
   *  the only level with no up-navigation — Project Home appeared solely as a side effect of
   *  unfocusing the session. */
  onOpenProjectHome?: () => void
  /** Terminal id of the active session — used to resolve its reserved dev port. */
  terminalId?: string | null
  /** Port sniffed from the session's actual dev-server banner; wins over the
   *  allocated port since the project often ignores OPERATOR_DEV_PORT. */
  detectedDevPort?: number
  /** THE TUNING PAIR. Per-lane model + effort is the job this app exists for — approach the
   *  plan's limits without hitting them — so the two chips that set them are live controls here,
   *  not read-outs. They were the composer's pills until the Chat view was removed; the toolbar
   *  is where they went, because it is the one surface every session always has. */
  effortLevel?: EffortLevel | null
  /** Alias or full transcript id; the chip renders the family label either way. */
  model?: string | null
  /** The lane's phase. The chips are live only at `idle` — see `tunable`. */
  phase?: string | null
  /** Claude Code reports a dialog open in the lane: the chips are off, since the dialog takes the
   *  typed line. */
  dialogOpen?: boolean
  /** Persist the pick back onto the session so the chip survives a tab switch. Absent = the
   *  chips render as static badges, which is what a lane with no live pty gets. */
  onModelChange?: (model: string) => void
  onEffortChange?: (effort: EffortLevel) => void
  permissionMode?: string | null
  lastToolName?: string | null
  branch?: string | null
  /** Main-view segmented toggle: Console (terminal) · Preview. */
  mainView?: 'terminal' | 'design' | 'preview'
  onSelectMainView?: (v: 'terminal' | 'design' | 'preview') => void
  /** The Design tab is drawn only while the Design view setting is on (lib/design-view). */
  designView?: boolean
  /** Right side panel (Preview, Diff, and Design when it is on) open state + toggle. */
  panelOpen?: boolean
  onTogglePanel?: () => void
  /** The panel has nothing to show beside the main view (lib/session-layout `panelToggleBlocked`):
   *  with the Design view off, the main view already shows Preview, the panel's only tab. */
  panelToggleDisabled?: boolean
  /** Sidebar collapse/expand — a persistent toggle left of the title (works in both states). */
  sidebarCollapsed?: boolean
  onToggleSidebar?: () => void
  /** CLAUDE CODE UPDATED UNDER THIS LANE. Present only when the lane was spawned on an older
   *  version than the one installed now; `canRestart` is the between-turns gate (lib/cli-update). */
  /** A newer Claude Code, MCP changes since the lane started, or both (lib/mcp-update). */
  cliUpdate?: { label: string; detail?: string; canRestart: boolean; onRestart: () => void } | null
  /** This lane's checkout was removed outside Operator (lib/checkout-gone). Shown, never repaired. */
  checkoutGone?: { label: string; detail: string } | null
  /** Open this lane's actions menu (close, restart, suspend, colour) at `anchor`, viewport coords of
   *  the menu's top-left (lifecycle audit B1, entry 1). Absent: no ⋯. */
  onLaneActions?: (anchor: { top: number; left: number }) => void
  /** The lane menu is open, so the ⋯ reads as pressed. */
  laneActionsOpen?: boolean
}

export function SessionToolbar({ projectPath, projectName, onOpenProjectHome, terminalId, detectedDevPort, effortLevel: effortLevelProp, model: modelProp, phase, dialogOpen, onModelChange, onEffortChange, permissionMode, lastToolName, branch, mainView, onSelectMainView, designView, panelOpen, onTogglePanel, panelToggleDisabled, sidebarCollapsed, onToggleSidebar, cliUpdate, checkoutGone, onLaneActions, laneActionsOpen }: SessionToolbarProps) {
  const [effortLevel, setEffortLevel] = useState<string | null>(effortLevelProp ?? null)
  const [mcpServers, setMcpServers] = useState<McpServerInfo[]>([])
  const [mcpExpanded, setMcpExpanded] = useState(false)
  const mcpActive = !!(lastToolName && lastToolName.startsWith('mcp__'))
  // Seeded from the lane's launch config, then tracking the user's own picks. Local state and
  // not the prop alone, because the pty write and the transcript that confirms it are a turn
  // apart — a chip that waited for the round trip would sit on the old value while you looked
  // at it.
  const [model, setModel] = useState<string | null>(modelProp ?? null)
  const [menu, setMenu] = useState<'model' | 'effort' | null>(null)
  // "Other…" — a free-typed id for a tier the CLI accepts before Operator has a preset for it.
  // The listed aliases never need it: Claude Code resolves `opus`/`sonnet`/… to the current
  // point release on its own, so a routine version bump costs us nothing.
  const [customModel, setCustomModel] = useState(false)
  const [customModelId, setCustomModelId] = useState('')
  // TUNING WRITES A TYPED LINE INTO A LIVE PTY, so it is offered only between turns.
  //
  // Mid-turn that line does not become a command — Claude Code queues it as a message — so the
  // chip would claim a change that did not happen.
  //
  // THE GATE USED TO BE `phase === 'idle'`, WHICH NO TRACKED LANE EVER IS: `derive_phase` returns
  // only running / compacting / waiting, so the chips were permanently disabled. `isBetweenTurns`
  // is the same predicate `canAnnounceTo` uses, shared so the two cannot drift.
  //
  // AND A PERMISSION PROMPT IS EXCLUDED: it reads `approval` (or `running` when Claude Code did not
  // report it, an open `tool_use`), neither of which is between turns. A dialog open on an idle
  // lane keeps `waiting`, so `dialogOpen` turns the chips off too; the submit queue refuses the
  // typed line either way (`blocked`).
  const live = !!terminalId && !!onEffortChange
  const tunable = live && isBetweenTurns(phase) && !dialogOpen
  const waitTitle = 'Wait for the lane to finish its turn'

  useEffect(() => {
    // Only read from disk if no prop was provided
    if (!effortLevelProp) {
      window.operator.folderPrefsLoad(projectPath).then((prefs) => {
        let level: string | null = null
        for (const file of prefs.settingsFiles) {
          if (file.exists && file.settings.effortLevel) {
            level = file.settings.effortLevel
          }
        }
        setEffortLevel(level)
      })
    }

    // Load MCP servers
    window.operator.getMcpServers(projectPath).then((result) => {
      setMcpServers(result.servers)
    })
  }, [projectPath, effortLevelProp])

  // Keep in sync with prop changes
  useEffect(() => {
    if (effortLevelProp) setEffortLevel(effortLevelProp)
  }, [effortLevelProp])

  // Follow the session's model as it settles: the first transcript report backfills a launch
  // that took the account default, and a `/model` typed straight into the terminal arrives the
  // same way. A chip pick round-trips through this same prop, so following it never fights the
  // user's own choice.
  useEffect(() => {
    if (modelProp) setModel(modelProp)
  }, [modelProp])

  // Drop the custom-id draft whenever the model menu is not the open one — covers every close
  // path (pick, outside click, chip toggle, Escape) in one place instead of four.
  useEffect(() => {
    if (menu !== 'model') { setCustomModel(false); setCustomModelId('') }
  }, [menu])

  // PERSIST ONLY AFTER THE WRITE IS ISSUED. Setting the chip first and writing second made the
  // toolbar assert a value the lane might never have been told about; now the optimistic update
  // and the durable one both hang off the write actually going out.
  const pickEffort = (level: EffortLevel) => {
    if (!tunable || !terminalId) return
    // False when the lane has unsent text: nothing was typed, so nothing is recorded (review F8).
    void submitQueue.submitTyped(terminalId, effortCommand(level)).then((typed) => {
      if (!typed) return
      setEffortLevel(level)
      onEffortChange?.(level)
    })
  }

  const pickModel = (id: string) => {
    if (!tunable || !terminalId) return
    void submitQueue.submitTyped(terminalId, modelCommand(id)).then((typed) => {
      if (!typed) return
      setModel(id)
      onModelChange?.(id)
    })
  }

  // ENTER COMMITS; BLUR DISCARDS. It used to commit on blur too, which sent a HALF-TYPED id to
  // the pty on every way of leaving the field — clicking elsewhere, tabbing, the menu closing —
  // and `/model son` is a command the lane acts on. Enter is the only deliberate commit.
  const commitCustomModel = () => {
    const id = normalizeModelId(customModelId)
    setMenu(null)
    if (id) pickModel(id)
  }

  // A worktree's folder is named after its branch (operator-990540 ↔
  // operator/990540), so showing both the project name and the branch reads as
  // two near-identical labels. When the branch already covers the project name,
  // show only the branch.
  const norm = (s: string) => s.replace(/[^a-z0-9]/gi, '').toLowerCase()
  const branchCoversProject = !!branch && !!projectName && norm(branch).includes(norm(projectName))

  return (
    <div style={{ position: 'relative' }}>
      {/* Draggable title bar area */}
      <DragRegion data-toolbar-header="session" style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        // `TOOLBAR_BAND_H`/16, the canonical TOOLBAR header — the same box `ProjectView`,
        // `AppShell` and the right panel's tab row use, from one constant rather than four
        // literals that happened to agree (see lib/chrome.ts; two of them stopped agreeing).
        // It was 36/12, and it was the odd one out rather than they: switching between a session
        // and the channel moved the header 8px vertically and 4px horizontally under a user who
        // had only changed what was inside it.
        // 16 also happens to be the channel's `INSET`, the left edge its feed rows and composer
        // share — so matching the family costs the channel nothing and the header keeps lining up
        // with the messages beneath it.
        height: TOOLBAR_BAND_H,
        padding: '0 16px',
        boxSizing: 'border-box',
        flexShrink: 0,
        borderBottom: '1px solid var(--border)',
        fontFamily: "var(--font-body)",
      }}>
        {/* Left cluster: sidebar toggle · title · Console·Preview main-view toggle.
            `overflow: hidden` is the second half of the collision fix: the right cluster
            never shrinks, so this side is the one that must give — and when even the
            ellipsised title has run out of room it clips instead of riding over the badges. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, overflow: 'hidden' }}>
        {onToggleSidebar && (
          <SidebarToggle collapsed={sidebarCollapsed} onToggle={onToggleSidebar} />
        )}
        <span style={{
          minWidth: 0,
          fontFamily: 'var(--font-mono)',
          fontSize: 12,
          fontWeight: 500,
          color: 'var(--fg)',
          opacity: 0.82,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          // @ts-expect-error Electron-specific CSS property
          WebkitAppRegion: 'no-drag',
        }}>
          {/* The breadcrumb rung. Rendered UNCONDITIONALLY — the old `branchCoversProject`
              dedupe hid the project name whenever a worktree branch contained it, which is
              most worktree sessions, i.e. it would hide the way back exactly where people
              live. A control may be redundant with a nearby label; it may not disappear. */}
          {onOpenProjectHome ? (
            <button
              data-back-to-project
              onClick={onOpenProjectHome}
              title={`Back to ${projectName} — its agents, tasks and memory`}
              aria-label={`Back to ${projectName}`}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 4,
                margin: 0, padding: '1px 5px 1px 3px', borderRadius: 'var(--radius-sm)',
                background: 'transparent', border: 'none', outline: 'none', cursor: 'pointer',
                fontFamily: 'inherit', fontSize: 'inherit', fontWeight: 'inherit',
                color: 'var(--fg)', maxWidth: 220, minWidth: 0,
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                transition: 'background 120ms ease',
              }}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--overlay-subtle)' }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
            >
              <span aria-hidden style={{ fontSize: 12, lineHeight: 1, opacity: 0.75 }}>‹</span>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{projectName}</span>
            </button>
          ) : (!branchCoversProject && <span>{projectName}</span>)}
          {branch && (
            <span style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              padding: '1px 6px',
              borderRadius: 3,
              background: 'var(--overlay-subtle)',
              color: 'var(--fg)',
              opacity: 0.8,
            }}>
              <svg width="9" height="9" viewBox="0 0 16 16" fill="none">
                <circle cx="5" cy="3.5" r="1.6" stroke="var(--fg-muted)" strokeWidth="1.1" />
                <circle cx="5" cy="12.5" r="1.6" stroke="var(--fg-muted)" strokeWidth="1.1" />
                <circle cx="11" cy="8" r="1.6" stroke="var(--fg-muted)" strokeWidth="1.1" />
                <path d="M5 5.2v5.6M6.4 8h3" stroke="var(--fg-muted)" strokeWidth="1.1" />
              </svg>
              {branch}
            </span>
          )}
        </span>
        {onSelectMainView && (
          <ToolbarTabs
            tabs={([
              { id: 'terminal', label: 'Console', title: 'Console view' },
              { id: 'design', label: 'Design', title: 'Design view: this project\u2019s screens and flows' },
              { id: 'preview', label: 'Preview', title: 'Preview view' },
            ] as const).filter((t) => designView || t.id !== 'design')}
            active={mainView ?? 'terminal'}
            onSelect={onSelectMainView}
            dataAttr="data-main-view"
          />
        )}
        </div>

        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          flexShrink: 0,
          // @ts-expect-error Electron-specific CSS property
          WebkitAppRegion: 'no-drag',
        }}>
          {/* Dev-server quick-open. Only shown once a dev server has actually been
              detected in this session's output — the reserved OPERATOR_DEV_PORT is
              meaningless until something serves on it, so we don't surface it. */}
          {detectedDevPort && (
            <button
              onClick={() => window.operator.openExternal(`http://localhost:${detectedDevPort}`)}
              title={`Open http://localhost:${detectedDevPort} in your browser`}
              style={{
                ...chipBase,
                color: 'var(--accent)',
                borderColor: 'var(--accent)',
                cursor: 'pointer',
                outline: 'none',
                opacity: 0.85,
              }}
            >
              <svg width="9" height="9" viewBox="0 0 16 16" fill="none">
                <path d="M9 3h4v4M13 3l-6 6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M11 9.5V12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h2.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              localhost:{detectedDevPort}
            </button>
          )}

          {/* MCP indicator — dropdown anchors to THIS badge (relative wrapper) so it drops
              directly beneath it, not the toolbar's far-right edge (which now holds the
              Console/Preview segmented control). */}
          {mcpServers.length > 0 && (
            // `display: flex`, not the default block: an inline-flex chip inside a block
            // wrapper sits on that wrapper's text baseline, which added ~2px of descender
            // space below it and pushed this badge 1px lower than its neighbours.
            <div style={{ position: 'relative', display: 'flex', flexShrink: 0 }}>
              <button
                onClick={() => setMcpExpanded(!mcpExpanded)}
                style={{
                  ...chipBase,
                  background: mcpExpanded ? 'var(--overlay-subtle)' : 'transparent',
                  color: 'var(--fg-muted)',
                  cursor: 'pointer',
                  outline: 'none',
                }}
              >
                <svg width="10" height="10" viewBox="0 0 16 16" fill="none">
                  <circle cx="4" cy="8" r="2" fill={mcpActive ? typeColor(mcpServers[0]?.type) : 'var(--fg-muted)'} opacity={mcpActive ? 0.9 : 0.25} />
                  <circle cx="12" cy="8" r="2" fill={mcpActive ? typeColor(mcpServers[1]?.type || mcpServers[0]?.type) : 'var(--fg-muted)'} opacity={mcpActive ? 0.9 : 0.25} />
                  <path d="M6 8h4" stroke="var(--fg-muted)" strokeWidth="1" opacity="0.2" />
                </svg>
                {mcpServers.length} MCP
              </button>
              {mcpExpanded && <McpDropdown servers={mcpServers} onClose={() => setMcpExpanded(false)} />}
            </div>
          )}

          {/* THE TUNING PAIR — model, then effort, in the order you reach for them: the model
              is the big lever (a different rate per token) and the effort is the trim. Both are
              per LANE, so five lanes can sit at five different points against one plan.

              A chip with no live pty behind it stays a badge, exactly as it rendered before —
              nothing to write to, so nothing to click. */}
          {live ? (
            <div style={{ position: 'relative', display: 'flex', flexShrink: 0 }}>
              <button
                data-popmenu-trigger="model"
                aria-expanded={menu === 'model'}
                aria-haspopup="menu"
                disabled={!tunable}
                onClick={() => setMenu(menu === 'model' ? null : 'model')}
                title={tunable ? 'Model for this lane — sends /model to its terminal' : waitTitle}
                style={{
                  ...chipBase,
                  background: menu === 'model' ? 'var(--overlay-subtle)' : 'transparent',
                  color: 'var(--fg-muted)', cursor: tunable ? 'pointer' : 'default', outline: 'none',
                }}
              >
                {model ? modelFamilyLabel(model) : 'Model'}
              </button>
              {menu === 'model' && (
                <PopMenu
                  title="Model"
                  placement="down"
                  onClose={() => setMenu(null)}
                  items={[
                    ...ROSTER_MODELS.map((m) => ({
                      key: m.id, label: m.label, active: m.id === model,
                      onClick: () => pickModel(m.id),
                    })),
                    { key: 'other', label: 'Other…', keepOpen: true, onClick: () => setCustomModel(true) },
                  ]}
                  footer={customModel && (
                    <div style={{ padding: '4px 12px 10px' }}>
                      <input
                        autoFocus
                        value={customModelId}
                        onChange={(e) => setCustomModelId(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitCustomModel()
                          // Escape closes without sending — the menu's own dismissal contract.
                          else if (e.key === 'Escape') { setMenu(null) }
                        }}
                        // BLUR DISCARDS. Committing here sent a half-typed id on every way of
                        // leaving the field, and `/model son` is a command the lane acts on.
                        onBlur={() => { setCustomModel(false); setCustomModelId('') }}
                        placeholder="model id or alias"
                        style={{
                          width: '100%', boxSizing: 'border-box', padding: '5px 7px',
                          borderRadius: 6, border: '1px solid var(--border)',
                          background: 'transparent', color: 'var(--fg)', outline: 'none',
                          fontFamily: 'var(--font-mono)', fontSize: 11,
                        }}
                      />
                    </div>
                  )}
                />
              )}
            </div>
          ) : model && (
            <span style={{ ...chipBase, color: 'var(--fg-muted)' }}>{modelFamilyLabel(model)}</span>
          )}

          {live ? (
            <div style={{ position: 'relative', display: 'flex', flexShrink: 0 }}>
              <button
                data-popmenu-trigger="effort"
                aria-expanded={menu === 'effort'}
                aria-haspopup="menu"
                disabled={!tunable}
                onClick={() => setMenu(menu === 'effort' ? null : 'effort')}
                title={tunable ? 'Reasoning effort for this lane — sends /effort to its terminal' : waitTitle}
                style={{
                  ...chipBase,
                  background: menu === 'effort' ? 'var(--overlay-subtle)' : 'transparent',
                  color: 'var(--fg-muted)', cursor: tunable ? 'pointer' : 'default', outline: 'none',
                  textTransform: effortLevel ? 'capitalize' : 'none',
                }}
              >
                {effortLevel ?? 'Effort'}
              </button>
              {menu === 'effort' && (
                <PopMenu
                  title="Reasoning effort"
                  placement="down"
                  onClose={() => setMenu(null)}
                  items={EFFORT_OPTIONS.map((o) => ({
                    key: o.id, label: o.label, active: o.id === effortLevel,
                    onClick: () => pickEffort(o.id),
                  }))}
                />
              )}
            </div>
          ) : effortLevel && (
            <span style={{ ...chipBase, color: 'var(--fg-muted)', textTransform: 'capitalize' }}>
              {effortLevel}
            </span>
          )}

          {/* The lane's checkout was removed from under it (a `gh pr merge --delete-branch`, an `rm`).
              A statement, not a control: nothing here repairs it. Red ink on the border colour, no
              fill and no opacity, like the other chips. */}
          {checkoutGone && (
            <span
              data-checkout-gone
              role="status"
              title={checkoutGone.detail}
              style={{ ...chipBase, border: '1px solid var(--border)', color: 'var(--red)' }}
            >
              {checkoutGone.label}
            </span>
          )}

          {/* Claude Code updated, or the lane's MCP servers changed, underneath this lane. Restart
              ends the process and resumes the same conversation; offered only between turns, like
              the tuning chips. Transparent, accent ink when it can act, muted when it cannot — no
              fill, no opacity stacking. */}
          {cliUpdate && (
            <button
              data-cli-update
              onClick={cliUpdate.canRestart ? cliUpdate.onRestart : undefined}
              disabled={!cliUpdate.canRestart}
              title={cliUpdate.canRestart
                ? `Restart this lane: ${cliUpdate.detail ?? 'resumes the same conversation'}`
                : waitTitle}
              style={{
                ...chipBase,
                border: '1px solid var(--border)',
                color: cliUpdate.canRestart ? 'var(--accent)' : 'var(--fg-muted)',
                cursor: cliUpdate.canRestart ? 'pointer' : 'default',
                outline: 'none',
              }}
            >
              {cliUpdate.label}
            </button>
          )}

          {/* Permission mode badge */}
          {permissionMode && permissionMode !== 'default' && (
            <span
              style={{
                ...chipBase,
                color: permissionMode === 'bypassPermissions' ? 'var(--red)' : 'var(--yellow)',
                opacity: 0.7,
              }}
            >
              {permissionMode === 'bypassPermissions' ? 'No Perms' : permissionMode}
            </span>
          )}

          {/* LANE ACTIONS (lifecycle audit B1, entry 1). In the main pane, so it is there whether the
              rail is at 264, at 70 or hidden: the close at the collapsed width was the complaint.
              `⋯` is the app's "menu of actions" mark, not a verb, so it shares no glyph with ■.
              --fg-muted at rest and --fg on hover or while open, no opacity. */}
          {onLaneActions && (
            <button
              data-lane-actions
              data-popmenu-trigger="lane-actions"
              aria-haspopup="menu"
              aria-expanded={!!laneActionsOpen}
              title="Lane actions"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                // Under the button, its right edge on the button's; CardMenu clamps it on screen.
                onLaneActions({ top: r.bottom + 4, left: r.right - 180 })
              }}
              onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--fg)' }}
              onMouseLeave={(e) => { if (!laneActionsOpen) e.currentTarget.style.color = 'var(--fg-muted)' }}
              style={{
                ...chipBase,
                width: CHIP_H, padding: 0, marginLeft: 4,
                justifyContent: 'center',
                borderRadius: 4,
                cursor: 'pointer', outline: 'none',
                fontFamily: 'var(--font-mono)', fontSize: 12,
                color: laneActionsOpen ? 'var(--fg)' : 'var(--fg-muted)',
              }}
            >⋯</button>
          )}

          {/* Right side-panel toggle — accent when open. */}
          {onTogglePanel && (
            <button
              onClick={onTogglePanel}
              disabled={panelToggleDisabled}
              title={panelToggleDisabled
                ? 'Preview is already in the main view, and the side panel has nothing else to show'
                : panelOpen ? 'Hide side panel' : 'Show side panel'}
              style={{
                ...chipBase,
                width: CHIP_H, padding: 0, marginLeft: 4,
                justifyContent: 'center',
                borderRadius: 4,
                cursor: panelToggleDisabled ? 'default' : 'pointer', outline: 'none',
                color: panelOpen ? 'var(--accent)' : panelToggleDisabled ? 'color-mix(in srgb, var(--fg-muted) 65%, var(--bg-surface))' : 'var(--fg-muted)',
              }}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
                <line x1="10" y1="2.5" x2="10" y2="13.5" stroke="currentColor" strokeWidth="1.3" />
                {panelOpen && <rect x="10" y="2.5" width="4.5" height="11" fill="currentColor" opacity="0.18" />}
              </svg>
            </button>
          )}
        </div>
      </DragRegion>

    </div>
  )
}

function McpDropdown({ servers, onClose }: { servers: McpServerInfo[]; onClose: () => void }) {

  return (
    <>
      {/* Backdrop. `data-no-drag` because this dropdown renders INSIDE the toolbar's
          DragRegion, and Electron's `-webkit-app-region: drag` inherits: without the opt-out
          this full-viewport div would make the entire screen a window-drag handle for as long
          as the dropdown is open, and the click-away would move the window instead of closing
          it. See the `.drag-region` block in styles.css. */}
      <div
        data-no-drag
        onClick={onClose}
        style={{ position: 'fixed', inset: 0, zIndex: 99 }}
      />
      <div
        data-no-drag
        style={{
          position: 'absolute',
          top: 'calc(100% + 4px)',
          right: 0,
          zIndex: 100,
          width: 220,
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 8,
          boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
          overflow: 'hidden',
          fontFamily: "var(--font-body)",
        }}
      >
        <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)' }}>
          <span style={{ fontSize: 10, fontWeight: 500, color: 'var(--fg-muted)', textTransform: 'uppercase', letterSpacing: 0.5 }}>
            MCP Servers
          </span>
        </div>
        {servers.map((server, i) => (
          <div
            key={`${server.name}-${i}`}
            style={{
              padding: '7px 12px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              borderBottom: i < servers.length - 1 ? '1px solid var(--border)' : 'none',
            }}
          >
            <div style={{ overflow: 'hidden' }}>
              <div style={{ fontSize: 11, color: 'var(--fg)', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {server.name}
              </div>
              <div style={{ fontSize: 9, color: 'var(--fg-muted)', marginTop: 1 }}>
                {server.source}
              </div>
            </div>
            <span style={{
              fontSize: 9,
              fontWeight: 600,
              textTransform: 'uppercase',
              color: typeColor(server.type),
              letterSpacing: 0.3,
              flexShrink: 0,
              marginLeft: 8,
            }}>
              {server.type}
            </span>
          </div>
        ))}
      </div>
    </>
  )
}
