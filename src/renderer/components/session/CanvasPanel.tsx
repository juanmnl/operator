import { useEffect, useRef, type ReactNode } from 'react'
import { ToolbarTabs } from '../ToolbarTabs'
import { DragRegion } from '../DragRegion'
import { TOOLBAR_BAND_H } from '../../lib/chrome'
import type { PanelTab } from '../../lib/session-layout'
import { WORK_TAB_LABEL } from '../../lib/work-graph'

// The right-side panel — the per-session "working" surfaces beside the main area. Its tab set
// is passed in as `tabs`. Project-level surfaces (Team, Memory) live in the
// ProjectView, not here. The active tab is owned per session by DashboardView.

const LABELS: Record<PanelTab, string> = { work: WORK_TAB_LABEL, design: 'Design', preview: 'Preview', artifacts: 'Artifacts', diff: 'Diff', image: 'Image' }

// The Plan tab (the lane's task list, the coordinator's dispatches and "Your tasks") was removed
// on 2026-12-07: Claude Code's own task list in the lane's terminal shows the plan. Stored
// "Your tasks" under `operator.plan.userTodos.<session id>` are left in localStorage, unread.
// The Diff tab went the same day and came back on 2026-12-30 (LaneDiffPanel): read-only, against the
// lane's base branch. Commit, merge and discard are in the footer's Review.

export function CanvasPanel({ tabs, mode, onSelectMode, work, preview, design, artifacts, diff, image }: {
  tabs: PanelTab[]
  mode: PanelTab
  onSelectMode: (m: PanelTab) => void
  /** The project's process graph (WorkPanel), on the Work tab of the Operator lane. */
  work?: ReactNode
  /** The session's Preview, built by DashboardView so its dispatch and task callbacks stay wired
   *  where they are for the main view. Rendered on the Preview tab. */
  preview?: ReactNode
  /** The project's Design board, built by DashboardView for the same reason. */
  design?: ReactNode
  /** The links and images the lane's terminal printed (ArtifactsPanel), on the Artifacts tab. */
  artifacts?: ReactNode
  /** What the lane changed (LaneDiffPanel), on the Diff tab. */
  diff?: ReactNode
  /** The image opened from a terminal link (ImagePanel), on the Image tab. */
  image?: ReactNode
}) {
  const select = onSelectMode
  const tabRow = useRef<HTMLDivElement>(null)
  const shownTabs = tabs.join(' ')
  // The selected tab is brought into the row, and so is a tab that takes the keyboard focus.
  // ONLY THE ROW'S OWN scrollLeft IS SET. `scrollIntoView` (and a `focus()` without
  // `preventScroll`) scrolls every ancestor too, also one with `overflow: hidden`, and this runs
  // while the panel is still outside the window on its way in: the whole app moved left for the
  // length of the slide (Review #6538, V1).
  const bringIntoRow = (tab: Element | null | undefined) => {
    const row = tabRow.current
    if (!row || !tab || row.scrollWidth <= row.clientWidth) return
    const r = row.getBoundingClientRect(), t = tab.getBoundingClientRect()
    if (t.left < r.left) row.scrollLeft -= r.left - t.left
    else if (t.right > r.right) row.scrollLeft += t.right - r.right
  }
  useEffect(() => {
    bringIntoRow(tabRow.current?.querySelector('[data-panel-tab-active="true"]'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, shownTabs])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minWidth: 0, background: 'var(--bg-terminal)' }}>
      {/* Mode switcher — text tabs, accent colour for the active one, no fills. */}
      {/* `TOOLBAR_BAND_H`, from lib/chrome — so this rule and the main panel's land on ONE y
          when the right panel is open. It used to be a literal 36 under a comment claiming it was
          "the same 36px height as the main panel's SessionToolbar"; the toolbar had become 44 and
          the comment was never updated, so the file asserted an agreement that had stopped
          holding — which is why nobody caught two rules 8px apart by reading. */}
      <DragRegion data-toolbar-header="panel" style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 2, height: TOOLBAR_BAND_H, padding: '0 10px', boxSizing: 'border-box', borderBottom: '1px solid var(--border)' }}>
        {/* The tabs can be wider than a narrow panel: six of them (Work, Design, Preview,
            Artifacts, Diff, Image) need 392 px and the panel can be 360. The row then scrolls
            sideways with no scrollbar, and the selected or focused tab is brought into it. */}
        <div ref={tabRow} data-panel-tab-row onFocusCapture={(e) => bringIntoRow((e.target as Element).closest('[data-panel-tab]'))} style={{ minWidth: 0, flex: '0 1 auto', overflowX: 'auto', scrollbarWidth: 'none' }}>
          <ToolbarTabs
            tabs={tabs.map((id) => ({ id, label: LABELS[id] }))}
            active={mode}
            onSelect={select}
            dataAttr="data-panel-tab"
          />
        </div>
      </DragRegion>
      {/* A FLEX COLUMN, not a plain block. Every tab below asks for its height with `flex: 1`,
          which means nothing to a block parent — the tab then sizes to its CONTENT, grows past
          this slot and gets clipped, and no scroller inside it ever overflows, so nothing can be
          scrolled. Files shipped that way in 0.18.0. Fixing the SLOT fixes it for every tab and
          for the next one, instead of each surface restating its own height. Column, so a child
          still stretches to full width exactly as it did under a block. */}
      <div style={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        {mode === 'work' && work}
        {mode === 'preview' && preview}
        {mode === 'design' && design}
        {mode === 'artifacts' && artifacts}
        {mode === 'diff' && diff}
        {mode === 'image' && image}
      </div>

      {/* The footer band, empty since the Plan tab's actions went with it. Kept so the panel's
          bottom rule stays level with the session footer's beside it. */}
      <div className="actions-footer" />
    </div>
  )
}
