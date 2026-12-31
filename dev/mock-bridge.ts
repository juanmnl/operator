// A fake `window.operator` so the REAL renderer boots in a plain browser.
//
// Why: the Tauri shell can't be driven here — a second dev instance fights the
// installed app, and the OS grants Operator only screenshot-level access, so no
// clicks or keystrokes. This mock lets the actual App render in Playwright/WebKit
// where the harness has full control (click, type, ⌘K) and can screenshot the
// result, making UI changes verifiable instead of merely compiled.
//
// In the browser harness it is reached through dev/mock.html. The Electron shell also
// installs it underneath its native methods (electron/src/renderer/bridge.ts). Fixtures
// are deliberately shaped to exercise the interesting states — several lanes in one project, a live and an
// ENDED lane, a queued backlog, multi-port preview.
import type { AgentSession, Role } from '../src/shared/types'
import { deriveProjectId } from '../src/renderer/lib/project-id'
import { rolePresets } from '../src/renderer/lib/roster'

const now = new Date().toISOString()
const noop = () => {}
// Subscription stub: SUBSCRIBING (calling with a callback) returns a working
// unsubscribe. Use as `onX: sub` — NOT `sub()`, which would make unmount cleanup
// call undefined and throw (the close-all teardown errors of 2026-07-21).
const sub = (..._args: unknown[]) => () => {}

const PROJECT_PATH = '/Users/dev/operator'
// MUST match what resolveProject derives for PROJECT_PATH, or a session launched at
// runtime (auto-launch, resume) lands in a DIFFERENT sidebar group than the fixture
// sessions — an invented id split the group in two during dispatch driving (2026-07-21).
const PROJECT_ID = deriveProjectId(PROJECT_PATH)

// A second project with NO live sessions, so the sidebar's "Recent" list (projects the
// live groups don't already cover) renders and its rows are clickable in the harness.
const DORMANT_PATH = '/Users/dev/uwazi_app'
const DORMANT_ID = deriveProjectId(DORMANT_PATH)
// Older than `now` so the sort order (lastActiveAt desc) is actually exercised.
const earlier = new Date(Date.parse(now) - 36e5).toISOString()

// A SECOND project with a LIVE session, so the dashboard's per-project grouping has more
// than one group to draw (and the sidebar more than one live cluster). Kept separate from
// the dormant project above, which the Recent list depends on having nothing running.
const SECOND_PATH = '/Users/dev/el-encanto'
const SECOND_ID = deriveProjectId(SECOND_PATH)

// Operator's injected dev-server preamble, verbatim, glued to the real task exactly as a
// launch prompt builds it. The transcript summarises a session by this first prompt, so
// without lib/session-label's cleaner every such row reads as the instruction, not the work.
const DEV_PREAMBLE = "First, start this project's dev server in the BACKGROUND on the port Operator reserved for you (named in your system prompt — pass it via --port or the PORT env), and don't block the terminal on it."

export const MOCK_PROJECTS = [
  {
    id: PROJECT_ID,
    path: PROJECT_PATH,
    name: 'operator',
    createdAt: now,
    lastActiveAt: now,
    // Deliberately longer than two lines, so the gallery card's clamp is exercised rather
    // than assumed — an unclamped note would set the height of every card in its grid row.
    contextNotes: 'Mission control for working agents — the Tauri desktop app that hosts Claude Code, shows every tool call live, and lets a roster of lanes work in parallel git worktrees. Ship signed releases from CI; never regenerate the updater key.',
    roster: [
      { id: 'operator', name: 'Operator', model: 'fable', effort: 'normal', accent: '#c98bff', prompt: 'You are Operator — you operate this project. Route each task to the best-suited lane.' },
      { id: 'research', name: 'Research', model: 'sonnet', effort: 'high', accent: '#5ac8fa', prompt: 'Investigate and report — never change code.' },
      { id: 'code', name: 'Code', model: 'opus', effort: 'high', accent: '#7ee787', useWorktree: true, prompt: 'Implement the task, nothing more.' },
      { id: 'design', name: 'Design', model: 'opus', effort: 'normal', accent: '#ff7ac6', prompt: 'Own UI/UX quality. Reuse the design system.' },
    ],
    tasks: [
      { id: 'task-1', text: 'Fix the login button alignment on mobile', roleId: 'design', status: 'queued', createdAt: now },
      { id: 'task-2', text: 'Why does the settings list render slowly?', roleId: 'research', status: 'queued', createdAt: now },
      { id: 'task-3', text: 'Extract the dispatch router', roleId: 'code', status: 'running', terminalId: 't1', cwd: PROJECT_PATH, createdAt: now, startedAt: now },
      // STRANDED by a previous run: `t-dead` is a pty id from a backend run that is over, so
      // the completion matcher could never match it again. Startup reconciliation must close
      // it out (see lib/task-lifecycle) — without this fixture the harness can't see the bug.
      { id: 'task-4', text: 'Ship the release notes', roleId: 'code', status: 'running', terminalId: 't-dead', cwd: PROJECT_PATH, createdAt: earlier, startedAt: earlier },
      { id: 'task-5', text: 'Audit the colour tokens', roleId: 'design', status: 'running', terminalId: 't-dead', cwd: PROJECT_PATH, createdAt: earlier, startedAt: earlier },
      // Genuinely queued but UNASSIGNED — nothing routes these automatically; they must at
      // least be visible and assignable in the queue (brief defect 3).
      { id: 'task-6', text: 'Decide the pricing page copy', status: 'queued', createdAt: earlier },
    ],
    // A dispatch that reached a lane's composer and was never read, addressed to a lane that is
    // NOT running. Both halves matter: `undelivered` is what puts the card in Waiting with its
    // "Open lane →" button, and `design` being idle is what made that button dead — it resolves
    // to no terminal, and the handler used to stop there. Without this fixture the harness only
    // ever saw the live case, which is the case that already worked.
    dispatches: [
      { id: 'd-stranded', at: earlier, fromRoleId: 'operator', toRoleId: 'design', task: 'Take the design pass on the empty states', outcome: 'undelivered' },
      // …and one aimed at a LIVE lane (code = t1). The shipped fixture only had the idle case,
      // which is the branch that was already fixed — so the remaining dead path had no fixture.
      { id: 'd-stranded-live', at: earlier, fromRoleId: 'operator', toRoleId: 'code', task: 'Extract the dispatch router (retry probe)', outcome: 'undelivered' },
    ],
  },
  {
    id: DORMANT_ID,
    path: DORMANT_PATH,
    name: 'uwazi_app',
    createdAt: earlier,
    lastActiveAt: earlier,
    roster: [
      { id: 'operator', name: 'Operator', model: 'fable', effort: 'normal', accent: '#c98bff' },
      { id: 'code', name: 'Code', model: 'opus', effort: 'high' },
    ],
    tasks: [],
    dispatches: [],
  },
  {
    id: SECOND_ID,
    path: SECOND_PATH,
    name: 'el-encanto',
    createdAt: earlier,
    lastActiveAt: now,
    // A short one — the common case, and the check that a one-line note doesn't leave the
    // card's footer floating away from its neighbours'.
    contextNotes: 'Booking site for the restaurant. Astro + Sanity.',
    roster: [{ id: 'code', name: 'Code', model: 'opus', effort: 'high', accent: '#7ee787' }],
    tasks: [],
    dispatches: [],
  },
]

// ---- `?prune=1`: the one-time seeded-lane prune -----------------------------------------
//
// A separate project set, because the prune's whole question is "did the seeder write this, or
// did the user?" and MOCK_PROJECTS answers it by accident — its charters are shortened for
// readability, which reads as EDITED. A fixture that can only produce one verdict proves nothing,
// so this one carries the real charter strings (imported, not copied — a drifting copy would
// quietly stop matching) and spells out every case the predicate has to separate.
const stock = (id: string, over: Partial<Role> = {}): Role =>
  ({ ...(rolePresets().find((r) => r.id === id) as Role), ...over })

const PRUNE_PROJECT_ID = 'prune-demo-1'
const PRUNE_PROJECTS = [
  {
    id: PRUNE_PROJECT_ID,
    path: '/tmp/prune-demo',
    name: 'prune-demo',
    createdAt: earlier,
    lastActiveAt: earlier,
    // KEEP: launched once (a saved session names it). KEEP: a task, at any status. KEEP: the
    // user re-coloured it. KEEP: not a preset at all. DROP: the remaining two are untouched
    // and unused — one holding today's charter, one holding the retired pre-rename wording.
    roster: [
      stock('operator', { prompt: 'Coordinate — don’t implement. Break goals into small, verifiable tasks and hand each to the best-suited lane via OPERATOR-DISPATCH. Track what you delegated; when work comes back, check it against the goal and dispatch follow-ups for gaps. Prefer several precise dispatches over one vague one, and keep a running summary of who is doing what.' }),
      stock('research'),
      stock('code'),
      stock('review'),
      stock('design', { accent: '#00ffcc' }),
      { id: 'perf', name: 'Perf', model: 'sonnet', effort: 'high' } as Role,
    ],
    tasks: [{ id: 'pt-1', text: 'Read the diff', roleId: 'review', status: 'done', createdAt: earlier }],
    dispatches: [],
  },
]
// `?tz=1`: two dispatches whose UTC date and LOCAL date differ, for the timestamp fix
// (dev/briefs/channel-timestamps-utc.md). Fixed instants, because the whole bug is invisible in
// the afternoon: at UTC−5 both of these are the evening of the 30th locally while their UTC dates
// read the 30th and the 31st, so a slice files them under two different days.
const TZ_PROJECT_ID = 'tz-demo-1'
const TZ_PROJECTS = [
  {
    id: TZ_PROJECT_ID,
    path: '/tmp/tz-demo',
    name: 'tz-demo',
    createdAt: '2026-07-30T20:00:00.000Z',
    lastActiveAt: '2026-07-31T01:30:00.000Z',
    roster: rolePresets().filter((r) => r.id === 'operator' || r.id === 'code'),
    tasks: [],
    dispatches: [
      // 16:00 local on the 30th — UTC date still the 30th, so the old slice agreed by luck.
      { id: 'tz-a', at: '2026-07-30T21:00:00.000Z', fromRoleId: 'operator', toRoleId: 'code', task: 'Afternoon dispatch', outcome: 'sent' },
      // 20:30 local, still the 30th — but 01:30 UTC on the 31st. This is the one that broke.
      { id: 'tz-b', at: '2026-07-31T01:30:00.000Z', fromRoleId: 'operator', toRoleId: 'code', task: 'Evening dispatch', outcome: 'sent' },
    ],
  },
]

// `?solo=1`: a project exactly as one is BORN now — a single Operator lane (see
// DashboardView's upsertProject, and dev/briefs/operator-is-the-floor.md). It exists so the
// one-row AGENTS section can be looked at rather than assumed: that section is the user's whole
// view of their team, and "one row plus + Add agent" has to read as deliberate, not as broken.
const SOLO_PROJECTS = [
  {
    id: 'solo-demo-1',
    path: '/tmp/solo-demo',
    name: 'solo-demo',
    createdAt: now,
    lastActiveAt: now,
    roster: rolePresets().filter((r) => r.id === 'operator'),
    tasks: [],
    dispatches: [],
  },
]

const PRUNE_SAVED = [
  { key: 'key-prune-1', cwd: '/tmp/prune-demo', projectName: 'prune-demo', projectId: PRUNE_PROJECT_ID, roleId: 'code', claudeSessionId: 'prune-1', lastActiveAt: earlier },
]

const session = (o: Partial<AgentSession> & { id: string; terminalId: string }): AgentSession => ({
  agentId: 'claude-code',
  workingDirectory: PROJECT_PATH,
  projectName: 'operator',
  projectId: PROJECT_ID,
  status: 'active',
  phase: 'idle',
  activity: [],
  activeSubagents: 0,
  lastToolName: null,
  startedAt: now,
  lastActivityAt: now,
  ...o,
} as AgentSession)

// TWO MODELS PER LANE, and the fixture used to conflate them. `getSessions` is the TRANSCRIPT
// observer: its `model` is read off the latest assistant message (`transcript.rs`), so it is a full
// id — `claude-opus-5`, never the alias `opus`. The launch config is the alias, and it lives on the
// SAVED session below. Spelling both as the same alias made the two indistinguishable, so the one
// case worth showing — a lane answering as something other than what it was launched with — could
// not be staged at all.
//
// `t1` is that case, and it is not invented: this fixture's own transcript carries `/model sonnet`
// and "Set model to Sonnet 5" (see MOCK_TRANSCRIPT). A lane launched on `opus` that has been
// switched in the terminal is exactly what the orb hover exists to reveal.
const LAUNCH_MODEL: Record<string, string> = {
  t0: 'fable',
  t1: 'opus',
  t2: 'sonnet',
  // t3 launched on the account default — no Operator-side model at all, so the transcript's
  // reading is the ONLY one there is.
}

export const MOCK_SESSIONS: AgentSession[] = [
  session({ id: 's-op', terminalId: 't0', roleId: 'operator', model: 'claude-fable-5-1', phase: 'waiting', summary: 'Coordinate the mobile fixes' }),
  // Carries effortLevel + permissionMode so the SessionToolbar's right cluster renders in
  // full (MCP badge · effort · permission · panel toggle) — the alignment of those four is
  // otherwise unverifiable in the harness.
  session({ id: 's-code', terminalId: 't1', roleId: 'code', model: 'claude-sonnet-5', phase: 'running', summary: 'Extract the dispatch router',
    effortLevel: 'high', permissionMode: 'bypassPermissions',
    todos: [{ content: 'Extract routeDispatch into lib/dispatch', status: 'in_progress' }, { content: 'Add unit tests', status: 'pending' }],
    usage: { input: 41200, output: 8300, cacheRead: 120400 } }),
  session({ id: 's-res', terminalId: 't2', roleId: 'research', model: 'claude-sonnet-5', phase: 'compacting', summary: 'Profile the settings list' }),
  // Second project, no lane (so the label ladder falls through to the summary) and a
  // summary that opens with the dev-server preamble — the row must read "Wire up the
  // booking form", never the instruction.
  session({
    id: 's-enc', terminalId: 't3', model: 'claude-sonnet-5', phase: 'running',
    workingDirectory: SECOND_PATH, projectName: 'el-encanto', projectId: SECOND_ID,
    summary: `${DEV_PREAMBLE}\n\nWire up the booking form`,
  }),
]

const MOCK_TERMINALS = MOCK_SESSIONS.map((s) => ({
  id: s.terminalId!, pid: 0, cwd: s.workingDirectory, command: 'claude', alive: true,
  devPort: s.terminalId === 't1' ? 1421 : undefined,
}))

// The solo project's ONE lane, actually running — the only shape that lands on a session.
const SOLO_SESSIONS: AgentSession[] = [
  session({ id: 's-solo', terminalId: 'ts0', roleId: 'operator', model: 'claude-fable-5-1', phase: 'waiting',
    workingDirectory: '/tmp/solo-demo', projectName: 'solo-demo', projectId: 'solo-demo-1',
    summary: 'Operating solo-demo' }),
]
const SOLO_TERMINALS = SOLO_SESSIONS.map((s) => ({ id: s.terminalId!, pid: 0, cwd: s.workingDirectory, command: 'claude', alive: true }))
const SOLO_SAVED = SOLO_SESSIONS.map((s) => ({
  key: `key-${s.terminalId}`, cwd: s.workingDirectory, projectName: s.projectName,
  projectId: s.projectId, roleId: s.roleId, claudeSessionId: s.id, terminalId: s.terminalId,
  model: 'fable', effortLevel: 'medium' as const,
  lastActiveAt: now,
}))


// The re-attach path builds each TerminalTab from terminalList() joined against the
// SAVED sessions by terminal id — projectId/roleId come from here, not from the
// terminal. Without these the lanes lose their role, so the sidebar falls back to the
// summary and none of the lane colouring/coordinator behaviour can be exercised.
const MOCK_SAVED = MOCK_SESSIONS.map((s) => ({
  key: `key-${s.terminalId}`,
  // Per-session, NOT the first project's constants: the re-attach path reads the project
  // from here, so hardcoding would file the second project's agent under the first.
  cwd: s.workingDirectory,
  projectName: s.projectName,
  projectId: s.projectId,
  roleId: s.roleId,
  // The ALIAS we launched with — see LAUNCH_MODEL. `s.model` is the transcript's reading and
  // belongs on the observed side only.
  model: LAUNCH_MODEL[s.terminalId!],
  effortLevel: s.effortLevel,
  claudeSessionId: s.id,
  terminalId: s.terminalId,
  lastActiveAt: now,
}))

// Saved sessions with no live terminal. The sidebar no longer lists these (it lists
// Recent PROJECTS), but they still feed the dashboard splash, the ⌘K restore actions,
// and the workspace's "Resume N agents" — so the dormant project owns one of them.
// Ended lanes that still authored replies — resolvable only from the durable store.
const MOCK_ENDED_AUTHORS = [
  { key: 'key-design-x', cwd: '/Users/dev/operator', projectName: 'operator', projectId: PROJECT_ID, roleId: 'design', claudeSessionId: '90756a9b-c401-4a90-84ce-a531b9a2010b', lastActiveAt: earlier },
  { key: 'key-code-x', cwd: '/Users/dev/operator', projectName: 'operator', projectId: PROJECT_ID, roleId: 'code', claudeSessionId: '6c78d88f-a4bf-4f32-b5af-c6af497fcd2a', lastActiveAt: earlier },
]

const MOCK_DORMANT = [
  { key: 'key-old-1', cwd: DORMANT_PATH, projectName: 'uwazi_app', projectId: DORMANT_ID, claudeSessionId: 'old-1', lastActiveAt: earlier },
  { key: 'key-old-2', cwd: '/tmp/el-encanto', projectName: 'el-encanto', claudeSessionId: 'old-2', lastActiveAt: earlier },
]

// Claude-file fixtures for the FolderPreferences tabs. Both scopes are present so the
// per-file SettingsFileTabBar has something to switch between, and each section has real
// rows to render rather than an empty state.
const MOCK_MD_FILES = [
  { path: '~/.claude/CLAUDE.md', label: 'CLAUDE.md', scope: 'global' as const, exists: true,
    content: '# Global notes\n\nPrefer small, reviewable diffs.\n' },
  { path: `${PROJECT_PATH}/CLAUDE.md`, label: 'CLAUDE.md', scope: 'project' as const, exists: true,
    content: '# operator\n\nTranscript-driven; no hook. Read the Obsidian hub before starting.\n' },
]

const MOCK_SETTINGS_FILES = [
  {
    path: '~/.claude/settings.json', label: 'settings.json', scope: 'global' as const,
    readOnly: false, exists: true,
    settings: {
      permissions: { allow: ['Bash(npm test)', 'Read(**)'], deny: ['Bash(rm -rf *)'], ask: [] },
      effortLevel: 'high' as const,
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo pre' }] }] },
      enabledPlugins: { 'some-plugin@marketplace': true },
    },
  },
  {
    path: `${PROJECT_PATH}/.claude/settings.json`, label: 'settings.json', scope: 'project' as const,
    readOnly: false, exists: true,
    settings: {
      permissions: { allow: ['Bash(cargo build)'], deny: [], ask: ['Bash(git push)'] },
      effortLevel: 'normal' as const,
    },
  },
]

const MOCK_AGENTS = [
  {
    name: 'code-reviewer', description: 'Review a diff for correctness and risk before it lands.',
    model: 'opus', tools: [], scope: 'user' as const, path: '~/.claude/agents/code-reviewer.md',
    prompt: 'Review the diff. Report only defects you can demonstrate.',
  },
  {
    name: 'doc-writer', description: 'Draft and update project documentation from the code.',
    model: 'sonnet', tools: [], scope: 'project' as const, projectPath: PROJECT_PATH,
    path: `${PROJECT_PATH}/.claude/agents/doc-writer.md`,
    prompt: 'Write docs that match what the code actually does.',
  },
]

export function installMockBridge() {
  // `?empty=1` boots a VIRGIN app — no projects, no saved sessions, no live ptys — which is
  // the only way to see first-run states (the gallery's welcome splash) in the harness.
  const empty = new URLSearchParams(location.search).get('empty') === '1'
  // `?lost=1` strips the dormant project's path, which is the ONLY thing the gallery's
  // "folder not on record" card variant keys on (`lost = !project.path`). Without a flag
  // that state is unreachable in the harness — nothing in the UI can clear a path.
  const lost = new URLSearchParams(location.search).get('lost') === '1'
  if (lost) {
    const p = MOCK_PROJECTS.find((x) => x.id === DORMANT_ID)
    if (p) (p as { path: string }).path = ''
  }
  // `?prune=` swaps in PRUNE_PROJECTS, the fixture for the one-time seeded-lane migration.
  // `?prune=1` also CLEARS the flag saying it already ran, so the migration fires; any other
  // value keeps the flag, which is how a driver reloads the same fixture to prove the prune
  // does not run twice. Every boot WITHOUT the param marks the flag done, and that is the
  // point — the fixtures the rest of the harness relies on contain lanes the prune would
  // legitimately remove, so otherwise the first driver run of the day would quietly empty a
  // roster the next assertion expects to find.
  const pruneParam = new URLSearchParams(location.search).get('prune')
  const prune = pruneParam !== null
  // `?solo=1` — a project with exactly one Operator lane, the shape a new project now has.
  const soloParam = new URLSearchParams(location.search).get('solo')
  const solo = soloParam !== null
  // `?solo=live` also runs that lane, so the landing rule has a live single agent to find.
  const soloLive = soloParam === 'live'
  // `?stale=1` — one queued task twelve days old, on a LIVE lane.
  //
  // The age is the whole fixture: the incident behind the staleness gate was eight rows dispatched
  // twelve days after they were written, and the horizon is seven, so a fixture at the default
  // `now` can only ever prove the gate is open. It rides on `code` because that lane is live —
  // an idle lane launches instead of pasting, and "no submission" would then be true for the
  // wrong reason.
  const stale = new URLSearchParams(location.search).get('stale') === '1'
  if (stale) {
    const twelveDaysAgo = new Date(Date.parse(now) - 12 * 86_400_000).toISOString()
    MOCK_PROJECTS[0].tasks = [
      { id: 'stale-1', text: 'code done: the July report', roleId: 'code', status: 'queued', createdAt: twelveDaysAgo },
      { id: 'fresh-1', text: 'Something asked for today', roleId: 'code', status: 'queued', createdAt: now },
    ] as typeof MOCK_PROJECTS[0]['tasks']
  }
  // `?tz=1` — fixed evening dispatches for the local-time fix.
  const tz = new URLSearchParams(location.search).get('tz') === '1'
  // `?deadLane=t2` — that terminal's CHILD has exited while its pty entry lingers, which is what
  // the real backend reports after a lane's `claude` dies. The renderer cannot learn this from
  // `terminal:exit` (it is killed and respawned by WebKit under memory pressure and misses the
  // event), so it must reconcile against `terminalList().alive`. Without a way to say "alive:
  // false" here, the reconcile has no fixture and its CALLER goes untested — which is exactly
  // how the last delivery bug survived a full suite of passing unit tests.
  const deadLane = new URLSearchParams(location.search).get('deadLane')
  // `?driftIds=1` — the el-encanto failure, reproduced: the ptys are alive and the saved rows are
  // correct, but their stored `terminalId` no longer matches the live pty's id. The terminalId
  // join then fails and every tab is created UNSTAMPED — alive, visible, and unroutable. Only a
  // join on `claudeSessionId` (which the backend now reports per pty) recovers them.
  const driftIds = new URLSearchParams(location.search).get('driftIds') === '1'
  // `?worktree=` loads the role-defaults store as it stood BEFORE operator/research flipped on —
  // verbatim the six entries the real `~/.operator/role-defaults.json` held. `?worktree=1` also
  // clears the one-shot flag so the seed migration runs; any other value keeps it, which is how a
  // driver proves the migration does not fire twice. Boots without the param leave the store
  // EMPTY, which is the pre-existing behaviour every other driver was written against.
  const worktreeParam = new URLSearchParams(location.search).get('worktree')
  // `?empty=1` wins: a virgin install has no store, which is the case §6 of the driver checks.
  let roleDefaults: Record<string, unknown> = worktreeParam === null || empty ? {} : {
    code: { useWorktree: true },
    design: { useWorktree: true },
    operator: { useWorktree: false },
    qa: { useWorktree: false },
    research: { useWorktree: false },
    review: { useWorktree: false },
  }
  // Seed the stores the renderer reads at boot so it lands on a populated UI.
  try {
    if (empty) localStorage.clear()
    else {
      localStorage.setItem('operator.projects', JSON.stringify(tz ? TZ_PROJECTS : solo ? SOLO_PROJECTS : prune ? PRUNE_PROJECTS : MOCK_PROJECTS))
      localStorage.setItem('operator.savedSessions', JSON.stringify(solo ? (soloLive ? SOLO_SAVED : []) : tz ? [] : prune ? PRUNE_SAVED : [...MOCK_SAVED, ...MOCK_DORMANT, ...MOCK_ENDED_AUTHORS]))
      localStorage.setItem('operator.customNames', JSON.stringify({ 's-op': 'Coordinator' }))
    }
    if (pruneParam === '1') localStorage.removeItem('operator.seededLanePrunedAt')
    else if (!prune) localStorage.setItem('operator.seededLanePrunedAt', now)
    if (worktreeParam === '1') localStorage.removeItem('operator.worktreeSeedMigratedAt')
    else localStorage.setItem('operator.worktreeSeedMigratedAt', now)
  } catch { /* ignore */ }

  // The dispatch subscription is capturable so a driver can fire directives as if the
  // transcript tailer parsed them: `window.__mockDispatch({ id, terminalId, role, task })`.
  let dispatchCb: ((d: unknown) => void) | null = null
  // The reply half, same shape: `window.__mockReply({ id, sessionId, terminalId, projectId, to, text })`.
  let replyCb: ((r: unknown) => void) | null = null
  // chat.db's `replies` table, as the frontend sees it: read-only, project-scoped, and written
  // ONLY by the tailer. `__mockReply` mirrors the real ordering — the backend persists the row and
  // THEN emits (transcript.rs) — so a listener that re-reads the store can't race ahead of it.
  // Keyed by project rather than carrying a projectId field, because the real rows don't have one
  // (the store filters on a column the frontend never sees) — a fixture with an extra field is how
  // a consumer quietly starts depending on something reality won't give it.
  const replyRows = new Map<string, Array<Record<string, unknown>>>()
  // Every (terminalId, port) the app sniffed out of a pty banner — exposed as
  // `window.__notedPorts` so a driver can prove the sniff reached the backend.
  const notedPorts: Array<[string, number]> = []
  // Live onTerminalData subscribers, so the harness can push pty output for real.
  const termDataCbs = new Set<(id: string, data: string) => void>()
  // Declared before `bridge` so explicitly-mocked methods can record into it too.
  const calls: Array<Record<string, unknown>> = []
  const mockShells = new Map<string, { id: string; cwd: string }>()

  const bridge: Record<string, unknown> = {
    // --- subscriptions: push the fixture once, then stay quiet -------------------
    // Capturable so a driver can push PHASE changes as the transcript tailer would:
    //   window.__mockPhase('s-code', { phase: 'waiting', lastToolName: null })
    // The chat liveness signals are a pure read of these fields, so this is the only lever a
    // harness needs to drive running / compacting / waiting / idle / ended.
    onSessionUpdate: (cb: (s: AgentSession[]) => void) => {
      setTimeout(() => cb(empty || tz || (solo && !soloLive) ? [] : soloLive ? SOLO_SESSIONS : MOCK_SESSIONS), 0)
      ;(window as unknown as { __mockPhase: unknown }).__mockPhase = (id: string, patch: Partial<AgentSession>) => {
        cb(MOCK_SESSIONS.map((x) => (x.id === id ? { ...x, ...patch } : x)))
      }
      // Append a turn the way the transcript tailer does, so a driver can watch the feed.
      const extra: unknown[] = []
      ;(window as unknown as { __mockAppend: unknown }).__mockAppend = (id: string, text: string) => {
        extra.push({ kind: 'text', text, timestamp: new Date().toISOString() })
        cb(MOCK_SESSIONS.map((x) => (x.id === id ? { ...x, messages: [...extra] } as AgentSession : x)))
      }
      // The USER half — what `transcript.rs` `apply_user` pushes when a real prompt commits, and
      // the only evidence the delivery loop accepts that a dispatch became a turn. Without it the
      // harness could watch a message go out but never watch it ARRIVE, which is the half that
      // was broken. Timestamped now, so it lands inside the submission's window.
      ;(window as unknown as { __mockUserTurn: unknown }).__mockUserTurn = (id: string, text: string) => {
        extra.push({ kind: 'user', text, timestamp: new Date().toISOString() })
        cb(MOCK_SESSIONS.map((x) => (x.id === id ? { ...x, messages: [...extra] } as AgentSession : x)))
      }
      return () => {}
    },
    onOrchestratorDispatch: (cb: (d: unknown) => void) => { dispatchCb = cb; return () => { dispatchCb = null } },
    onOrchestratorReply: (cb: (r: unknown) => void) => { replyCb = cb; return () => { replyCb = null } },
    // A REAL subscription, not `sub`. The pty stream is where dev-server banners arrive,
    // and sniffing them is now the only way a port Operator didn't reserve gets attributed
    // to a session — so a harness that can't deliver terminal data can't exercise it.
    // Drive it with `window.__mockTerminalData(id, text)`.
    onTerminalData: (cb: (id: string, data: string) => void) => {
      termDataCbs.add(cb)
      return () => { termDataCbs.delete(cb) }
    },
    onTerminalExit: sub,
    onWindowResize: sub, onFileDrop: sub, onPreviewPick: sub,

    // --- reads ------------------------------------------------------------------
    getSessions: async () => (empty || tz || (solo && !soloLive) ? [] : soloLive ? SOLO_SESSIONS : MOCK_SESSIONS),
    // Shape-exact with ChatStore::replies — including `id`, the content-hash PK a delivery
    // outcome is keyed to. A fixture missing it would let the feed's fold silently no-op.
    // A window with the shape the Tuning page argues about: one lane well over the card's 25%
    // threshold with a step available, a second lane, and an unattributed transcript so the
    // "Not attributed" row and the shares-still-sum rule are both exercised.
    getTuning: async (days: number) => ({
      days, totalTokens: 21_600_000, totalCost: 128.4,
      generatedAt: new Date().toISOString(),
      bySession: [
        { session: 's-code', slug: '-Users-dev-operator', model: 'claude-opus-4-20250514', effort: 'xhigh',
          tokens: 12_400_000, cost: 74.1, turns: 41, highContextTurns: 12, medianContext: 96_000,
          compactions: 3, reReadTokens: 64_000, droppedTokens: 2_400_000, firstTsMs: 0, lastTsMs: 2 },
        { session: 's-research', slug: '-Users-dev-operator', model: 'claude-sonnet-4-20250514', effort: 'high',
          tokens: 5_800_000, cost: 31.2, turns: 63, highContextTurns: 2, medianContext: 41_000,
          compactions: 0, reReadTokens: 0, droppedTokens: 0, firstTsMs: 0, lastTsMs: 1 },
        { session: 's-stranger', slug: '-Users-dev-elsewhere', model: 'claude-opus-4-20250514',
          tokens: 3_400_000, cost: 23.1, turns: 18, highContextTurns: 1, medianContext: 22_000,
          compactions: 1, reReadTokens: 18_000, droppedTokens: 900_000, firstTsMs: 0, lastTsMs: 3 },
      ],
      byEffort: [
        { session: 's-code', model: 'claude-opus-4-20250514', effort: 'xhigh', tokens: 12_400_000, cost: 74.1, turns: 41 },
        { session: 's-research', model: 'claude-sonnet-4-20250514', effort: 'high', tokens: 5_800_000, cost: 31.2, turns: 63 },
      ],
      byProject: [
        { slug: '-Users-dev-operator', name: 'operator', cost: 105.3, tokens: 18_200_000, messages: 104 },
        { slug: '-Users-dev-elsewhere', name: 'elsewhere', cost: 23.1, tokens: 3_400_000, messages: 18 },
      ],
      byModel: [
        { model: 'claude-opus-4-20250514', inputTokens: 210_000, outputTokens: 180_000,
          cacheWriteTokens: 1_900_000, cacheReadTokens: 13_500_000, cost: 97.2, messages: 59 },
        { model: 'claude-sonnet-4-20250514', inputTokens: 480_000, outputTokens: 90_000,
          cacheWriteTokens: 900_000, cacheReadTokens: 4_300_000, cost: 31.2, messages: 63 },
      ],
      toolOutput: [
        { session: 's-code', p50: 2100, p90: 96_000, totalChars: 4_200_000, calls: 380, topTool: 'Bash', topToolChars: 2_900_000 },
        { session: 's-research', p50: 1400, p90: 8200, totalChars: 640_000, calls: 210, topTool: 'Grep', topToolChars: 300_000 },
      ],
    }),
    projectReplies: async (projectId: string) => replyRows.get(projectId) ?? [],
    terminalList: async () => {
      const list = empty || tz || (solo && !soloLive) ? [] : soloLive ? SOLO_TERMINALS : MOCK_TERMINALS
      // Report the dead child the way the backend does: the row stays (the pty entry lingers),
      // only `alive` flips. Dropping the row entirely would exercise a different branch.
      const withDead = deadLane ? list.map((t) => (t.id === deadLane ? { ...t, alive: false } : t)) : list
      const out = withDead.map((t) => {
        const sv = MOCK_SAVED.find((x) => x.terminalId === t.id)
        // The backend reports the DURABLE identity per live pty (transcript registry).
        return { ...t, claudeSessionId: sv?.claudeSessionId, projectId: sv?.projectId }
      })
      // Drift the pty ids away from what the saved rows remember, keeping claudeSessionId intact.
      return driftIds ? out.map((t) => ({ ...t, id: `${t.id}-drifted` })) : out
    },
    terminalHistory: async () => '',
    terminalKeptOutput: async () => null,
    captureLaneOutput: async (req: unknown) => { calls.push({ fn: 'captureLaneOutput', args: [req] }); return { dir: '/tmp/captures/lane', rawOutputGone: false } },
    getDevPorts: async () => ({ t1: 1421 }),
    // Two servers on the Code lane so the multi-server picker is exercised.
    sessionPorts: async (id: string) => (id === 't1' ? [1421, 5173] : []),
    // The real app calls this for every dev-server banner it sniffs out of a pty, which is
    // now the ONLY way a port that Operator didn't reserve gets attributed. Recorded rather
    // than dropped so a driver can assert the sniff→backend hop actually fires; a fixture
    // that merely tolerated the call would let that wiring rot back to a no-op unnoticed.
    noteSessionPort: (id: string, port: number) => { notedPorts.push([id, port]) },
    loadSessions: async () => (empty || tz ? [] : solo ? (soloLive ? SOLO_SAVED : []) : prune ? PRUNE_SAVED : [...MOCK_SAVED, ...MOCK_DORMANT, ...MOCK_ENDED_AUTHORS]),
    loadProjects: async () => (empty ? [] : tz ? TZ_PROJECTS : solo ? SOLO_PROJECTS : prune ? PRUNE_PROJECTS : MOCK_PROJECTS),
    // The prune refuses to write without a backup, so the harness has to answer this or the
    // migration silently declines to run — the exact failure it is meant to demonstrate.
    backupProjects: async (stamp: string) => `projects.${stamp}.json`,
    // `~/.operator/role-defaults.json`, which the mock did not model at all — so the whole global
    // layer (and the seed that writes it) was unreachable from the harness, and `?worktree=`'s
    // migration could not be driven. Backed by a live object so a driver can read back what the
    // app persisted, exactly as `loadProjects`/`saveProjects` behave.
    loadRoleDefaults: async () => roleDefaults,
    loadTeam: async () => ({}),
    // The dispatch poll reads `.requests` every 500ms; the harness has no lanes waiting on one.
    openDispatches: async () => ({ requests: [], addresses: [] }),
    saveTeam: () => {},
    // A project's CLAUDE.md and memory folder, in the shapes `project-memory.ts` returns.
    projectMemory: async (projectPath: unknown) => ({
      instructionsPath: `${String(projectPath)}/CLAUDE.md`, memoryDir: '/Users/dev/.claude/projects/-Users-dev-operator/memory', memoryDirExists: true,
      docs: [
        { kind: 'instructions', name: 'CLAUDE.md', path: `${String(projectPath)}/CLAUDE.md`, bytes: 5502, modified: '2026-11-20T10:00:00.000Z' },
        { kind: 'index', name: 'MEMORY.md', path: '/Users/dev/.claude/projects/-Users-dev-operator/memory/MEMORY.md', bytes: 10906, modified: '2026-12-02T10:00:00.000Z' },
        { kind: 'memory', name: 'feedback-present-in-html.md', path: '/Users/dev/.claude/projects/-Users-dev-operator/memory/feedback-present-in-html.md', bytes: 1104, modified: '2026-09-05T05:43:46.000Z', type: 'feedback', description: 'Visual work goes out as one published HTML artifact page, not as side-panel image files' },
        { kind: 'memory', name: 'feedback-deploy-gate.md', path: '/Users/dev/.claude/projects/-Users-dev-operator/memory/feedback-deploy-gate.md', bytes: 842, modified: '2026-10-01T05:43:46.000Z', type: 'feedback', description: 'Full green run and a browser smoke test before every push' },
        { kind: 'memory', name: 'project-red-infra.md', path: '/Users/dev/.claude/projects/-Users-dev-operator/memory/project-red-infra.md', bytes: 2210, modified: '2026-11-01T05:43:46.000Z', type: 'project', description: 'Where the service runs, its hosts, and how keys are issued' },
        { kind: 'memory', name: 'reference-dev-launch.md', path: '/Users/dev/.claude/projects/-Users-dev-operator/memory/reference-dev-launch.md', bytes: 610, modified: '2026-11-11T05:43:46.000Z', type: 'reference', description: 'How to start the dev app' },
        { kind: 'memory', name: 'old-note.md', path: '/Users/dev/.claude/projects/-Users-dev-operator/memory/old-note.md', bytes: 300, modified: '2026-08-11T05:43:46.000Z' },
      ],
    }),
    projectDocRead: async (_p: unknown, path: unknown) => String(path).endsWith('MEMORY.md')
      ? '# Memory index\n\n- [Present in HTML](feedback-present-in-html.md) — visual work goes out as one published HTML artifact\n- [Deploy gate](feedback-deploy-gate.md) — full green run before every push\n- [Red infra](project-red-infra.md) — hosts and keys\n- [Dev launch](reference-dev-launch.md) — how to start the dev app\n'
      : '---\nname: feedback-present-in-html\ndescription: Visual work goes out as one published HTML artifact page\nmetadata:\n  type: feedback\n---\n\nWhen showing visual work, publish one HTML artifact page that embeds the images and give the link.\n\n**Why:** the side-panel files were not seen.\n**How to apply:** build the page in the scratchpad and publish it.\n',
    projectDocWrite: async () => {},
    projectMemoryDelete: async () => {},
    // The Tuning page's Memory section. Ids are the mock's terminals; a lane the view does not
    // know is dropped by the join, so unknown ids here are harmless.
    laneMemory: async () => ({
      at: new Date().toISOString(),
      app: { mainMb: 201, rendererMb: 1329, helpersMb: 94 },
      lanes: (await (window as unknown as { operator: { terminalList: () => Promise<Array<{ id: string }>> } }).operator.terminalList().catch(() => [])).map((t, i) => ({
        terminalId: t.id,
        cliMb: 210 + i * 40,
        serverMb: 61,
        processes: i % 2 === 0 ? [
          { pid: 4000 + i, mb: 1169 - i * 300, elapsedSec: 42 + i * 4000, command: 'node --test-timeout=30000 node_modules/vitest/vitest.mjs run' },
          { pid: 4100 + i, mb: 51, elapsedSec: 9675, command: 'node ~/Developer/web27/node_modules/.bin/vite --port 1430 --strictPort' },
        ] : [],
        processesMb: i % 2 === 0 ? 1220 - i * 300 : 0,
        totalMb: 271 + i * 40 + (i % 2 === 0 ? 1220 - i * 300 : 0),
      })),
    }),
    laneProcessesEnd: async () => ({ ended: 0 }),
    // The shapes `lane-instructions.ts` returns, with sizes close to a real lane's.
    laneInstructions: async (_sid: unknown, cwd: unknown) => ({
      note: 'Operator reserved localhost port 1620 for this session; start any dev server on exactly that port.\n\nYou are Code in the "operator" project. Your team for this project:\n  operator: Operator\n  review: Review',
      files: [
        { source: 'operator', label: 'Lane note (added to the system prompt)', path: '/Users/dev/.operator/sessions/479123b8/launch-note.md', bytes: 5210, inContext: true },
        { source: 'operator', label: 'Lane settings', path: '/Users/dev/.operator/sessions/479123b8/settings.json', bytes: 182, inContext: false },
        { source: 'claude', label: 'Your instructions for every project', path: '/Users/dev/.claude/CLAUDE.md', bytes: 2338, inContext: true },
        { source: 'claude', label: 'Project instructions', path: `${String(cwd)}/CLAUDE.md`, bytes: 447, inContext: true },
        { source: 'claude', label: 'Memory index', path: '/Users/dev/.claude/projects/-Users-dev-operator/memory/MEMORY.md', bytes: 12279, inContext: true },
        { source: 'claude', label: 'Your settings', path: '/Users/dev/.claude/settings.json', bytes: 1904, inContext: false },
      ],
      folders: [
        { label: 'Your skills', path: '/Users/dev/.claude/skills', entries: ['framer', 'no-ai-slop'] },
        { label: 'Memory files', path: '/Users/dev/.claude/projects/-Users-dev-operator/memory', entries: ['feedback_ui_style', 'project_direction', 'reference_dev_launch'] },
      ],
      plugins: ['frontend-design@claude-plugins-official'],
    }),
    saveRoleDefaults: (next: unknown) => {
      roleDefaults = next as Record<string, unknown>
      ;(window as unknown as { __roleDefaults?: unknown }).__roleDefaults = roleDefaults
    },
    // Two subagents so the library renders its list AND its editor pane (the Field labels
    // there are a second de-facto field-label style — an empty list hides them entirely).
    agentsList: async () => MOCK_AGENTS,
    getUsageStats: async () => ({ totalCost: 0, totalTokens: 0, days: [], projects: [], models: [] }),
    getUsageInsights: async () => ({ busiestHour: 0, streakDays: 0, topProject: null, hourly: [], weekday: [] }),
    // Shape-exact with `plan_limits`, values verbatim from this machine's `claude -p "/usage"`.
    // `?usage=` swaps the case: `none` = an account the CLI can't report on (which must render as
    // ABSENT, never 0%), `high` = past both colour thresholds, `weekly` = the WEEK ahead of the
    // session. That last one is not hypothetical — it is this machine's reading on 2026-07-31,
    // and it is the case that exposed the ring drawing the session (24%) while the week sat at
    // 65%. A fixture where session always leads cannot catch that.
    planLimits: async (force?: boolean) => {
      calls.push({ fn: 'planLimits', force })
      const mode = new URLSearchParams(location.search).get('usage')
      if (mode === 'none') {
        return { fetchedAt: new Date().toISOString(), note: "Couldn't find usage lines in the CLI's reply: You are using the Anthropic API with pay-as-you-go billing." }
      }
      if (mode === 'weekly') {
        return {
          sessionPct: 24,
          sessionResets: 'Jul 31 at 8:10pm (America/Guayaquil)',
          weekPct: 65,
          weekResets: 'Aug 4 at 1am (America/Guayaquil)',
          modelLabel: 'Fable',
          modelPct: 0,
          modelResets: 'Aug 4 at 12:59am (America/Guayaquil)',
          plan: 'You are currently using your subscription to power your Claude Code usage',
          fetchedAt: new Date().toISOString(),
        }
      }
      const high = mode === 'high'
      // `?usage=expired` — THE REPORTED BUG (dev/briefs/plan-usage-stale.md): a reading whose own
      // reset clause has already passed. Built relative to now so it is always in the past, and
      // phrased the way the CLI phrases it. `?usage=aging` is merely past the TTL, which must
      // still SHOW its numbers — the two states have to be distinguishable on screen.
      const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
      // The reset clause has to be a real FUTURE time, phrased exactly as the CLI phrases it
      // ("Jul 30 at 8:30pm (America/Guayaquil)"). Hardcoding one was fine until the meter learned
      // to read it: a fixed date goes into the past overnight and every fixture then renders as a
      // closed window — a fixture more stale than reality, which validates nothing.
      const resetsIn = (hours: number) => {
        const d = new Date(Date.now() + hours * 3_600_000)
        const mon = d.toLocaleString('en-US', { month: 'short' })
        const hr = d.getHours() % 12 || 12
        const ampm = d.getHours() < 12 ? 'am' : 'pm'
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
        return `${mon} ${d.getDate()} at ${hr}:${String(d.getMinutes()).padStart(2, '0')}${ampm} (${zone})`
      }
      if (mode === 'expired') {
        return {
          sessionPct: 12,
          // Read 90 minutes ago, and the window it named closed an hour ago.
          sessionResets: 'in 30 minutes',
          weekPct: 40,
          weekResets: resetsIn(96),
          modelLabel: 'Fable', modelPct: 0, modelResets: resetsIn(96),
          plan: 'You are currently using your subscription to power your Claude Code usage',
          fetchedAt: ago(90 * 60_000),
        }
      }
      return {
        sessionPct: high ? 93 : 66,
        sessionResets: resetsIn(4),
        weekPct: high ? 78 : 39,
        weekResets: resetsIn(96),
        modelLabel: 'Fable',
        modelPct: 0,
        modelResets: resetsIn(96),
        plan: 'You are currently using your subscription to power your Claude Code usage',
        fetchedAt: mode === 'aging' ? ago(12 * 60_000) : new Date().toISOString(),
      }
    },
    getVersion: async () => '0.8.8-mock',
    // `window.__mockClaudeVersion` stages an installed Claude Code newer than the lanes' own.
    claudeVersion: async () => (window as unknown as { __mockClaudeVersion?: string }).__mockClaudeVersion ?? null,
    onClaudeVersion: sub,
    mcpServersNow: async () => (window as unknown as { __mockMcpServers?: Record<string, unknown> }).__mockMcpServers ?? {},
    onMcpServers: sub,
    checkUpdate: async () => null,
    // Populated, not empty: with `settingsFiles: []` every FolderPreferences tab renders its
    // "no settings file" empty state, so a theme/contrast sweep would measure blank pages and
    // report a false pass. These exercise the real editors (md cards, permission lists,
    // General's field labels, hook rows, plugin rows).
    folderPrefsLoad: async () => ({ projectPath: PROJECT_PATH, projectName: 'operator', settingsFiles: MOCK_SETTINGS_FILES, mdFiles: MOCK_MD_FILES }),
    folderPrefsLoadGlobal: async () => ({ projectPath: '~/.claude', projectName: 'Global', settingsFiles: MOCK_SETTINGS_FILES.filter((f) => f.scope.startsWith('global')), mdFiles: MOCK_MD_FILES.filter((f) => f.scope === 'global') }),
    getMcpServers: async () => ({
      servers: [
        { name: 'chrome-devtools', type: 'stdio', source: 'user' },
        { name: 'figma', type: 'http', source: 'project' },
      ],
      error: null,
    }),
    inspectRepo: async () => ({ isRepo: true, root: PROJECT_PATH, branch: 'main', dirty: false }),
    // Shape-exact with the real command's success branch: `{ path, branch, baseBranch }`. It used
    // to fall through the Proxy to `undefined`, and the launch path's `'error' in result` THREW on
    // that — so the moment worktrees became a global default, every launch in the harness aborted.
    worktreeCreate: async (cwd: string) => {
      calls.push({ fn: 'worktreeCreate', cwd })
      return { path: `${cwd}/.worktrees/mock`, branch: 'operator/mock', baseBranch: 'main' }
    },
    worktreeRemove: async (cwd: string, sourceCwd: string) => {
      calls.push({ fn: 'worktreeRemove', cwd, sourceCwd })
      return { ok: true }
    },
    worktreeStatus: async () => ({ exists: false }),
    // Every fixture path "exists" unless a driver says otherwise — `window.__missingPaths` is
    // how the workspace-restore driver stages a deleted folder without deleting one.
    pathExists: async (path: string) => !((window as unknown as { __missingPaths?: string[] }).__missingPaths ?? []).includes(path),
    worktreeDiff: async () => ({ files: [], insertions: 0, deletions: 0 }),
    operatorHome: async () => '/tmp/mock-operator-home',
    homeDir: () => '/Users/dev',
    pickFolder: async () => PROJECT_PATH,

    // --- writes: recorded so the harness can assert what the UI attempted --------
    // `at` timestamps let a driver measure the SUBMIT TIMELINE (paste → watchdog CR),
    // which is what the long-message split in dev/briefs/ is diagnosed from.
    terminalWrite: (id: string, data: string) => { calls.push({ fn: 'terminalWrite', id, data, at: Date.now() }) },
    // Operator's own writes. Recorded under the same name, with `gated`, so the drivers that read the
    // submit timeline keep working; the mock has no prompts, so every write goes through.
    terminalSubmitWrite: async (id: string, data: string) => {
      calls.push({ fn: 'terminalWrite', id, data, at: Date.now(), gated: true })
      return 'written' as const
    },
    // Spawns return a real-ish tab so launch flows (auto-launch dispatch, project
    // resume) actually add a session row the driver can assert on.
    terminalSpawn: async (cwd: string, opts?: unknown) => {
      calls.push({ fn: 'terminalSpawn', cwd, opts })
      return { terminalId: `tm${spawnN++}`, cwd }
    },
    saveSessions: noop, saveProjects: noop, setActiveSession: noop, rendererHeartbeat: noop,
    showMainWindow: noop, quitApp: noop,
    // Quit guard. `onQuitRequested` hands the harness the trigger — `window.__quitRequest(req)`
    // opens the real dialog with a payload of the harness's choosing, which is the only way to
    // drive it without a real ⌘Q. The three answers are RECORDED, not no-op'd: "did Stay open
    // actually tell Rust to stand down?" is the assertion that matters, and a silent noop
    // passes a dialog whose buttons are wired to nothing.
    onQuitRequested: (cb: (req: unknown) => void) => {
      ;(window as unknown as { __quitRequest?: (r: unknown) => void }).__quitRequest = cb
      return () => {}
    },
    quitDialogShown: () => { calls.push({ fn: 'quitDialogShown' }) },
    quitDecision: (quit: boolean) => { calls.push({ fn: 'quitDecision', quit }) },
    heavyRunLimit: async () => 2,
    heavyRunLimitSet: async (slots: number) => { calls.push({ fn: 'heavyRunLimitSet', slots }); return slots },
    quitSetAsk: (ask: boolean) => { calls.push({ fn: 'quitSetAsk', ask }) },
    // Recorded for the same reason `terminalKill` is (see below): these two are how a press on
    // a DragRegion escapes into the window manager, so "did this control's click get eaten as
    // a titlebar drag?" is a question only the harness can answer — and while they were plain
    // noops the answer was invisible.
    startWindowDrag: () => { calls.push({ fn: 'startWindowDrag' }) },
    toggleWindowMaximize: () => { calls.push({ fn: 'toggleWindowMaximize' }) },
    growWindowWidth: noop, openExternal: noop, revealPath: async () => {}, setDockIcon: noop, terminalStart: noop,
    terminalResize: noop,
    // Recorded, not just no-op'd: __calls only captures methods that AREN'T explicitly mocked
    // (the Proxy fallback below), so an explicitly-mocked kill was invisible to drivers — a
    // close that worked read as a close that never fired. Anything a driver needs to assert
    // on must push to `calls` itself.
    terminalKill: async (id: string) => { calls.push({ fn: 'terminalKill', args: [id] }) },
    shellSpawn: async () => 'sh0',
    // One scratch shell per owner, reused, as main does (Terminals.attachShell).
    shellAttach: async (owner: string, cwd: string) => {
      calls.push({ fn: 'shellAttach', args: [owner, cwd] })
      const known = mockShells.get(owner)
      if (known) return { id: known.id, cwd: known.cwd, fresh: false }
      const id = `sh${mockShells.size}`
      mockShells.set(owner, { id, cwd })
      return { id, cwd, fresh: true }
    },
    shellRelease: async (owner: string) => { calls.push({ fn: 'shellRelease', args: [owner] }); mockShells.delete(owner) },
    shellReleaseExcept: async (owners: string[]) => {
      calls.push({ fn: 'shellReleaseExcept', args: [owners] })
      let n = 0
      for (const o of [...mockShells.keys()]) if (!owners.includes(o)) { mockShells.delete(o); n++ }
      return n
    },
    // --- the artifact plane ---------------------------------------------------------------
    // `?artifactStatus=<taskId>:<status>` queues ONE pending status event, exactly as a lane's
    // MCP server would have inserted it. The renderer's poller should apply it to the task and
    // then ACK it. Nothing else here fakes the plane: reports are read-only in the UI and a fake
    // stream would prove nothing about the server that actually writes them.
    artifactReports: async () => [],
    workReportHeadlines: async () => [],
    workReport: async () => null,
    artifactPendingStatus: async () => {
      const raw = new URLSearchParams(location.search).get('artifactStatus')
      if (!raw || (window as unknown as { __ackedStatus?: boolean }).__ackedStatus) return []
      const [taskId, status] = raw.split(':')
      return [{ id: 1, at: now, terminalId: 't1', projectId: PROJECT_ID, taskId, status: status || 'done' }]
    },
    artifactAckStatus: async (ids: number[]) => {
      ;(window as unknown as { __ackedStatus?: boolean; __ackedIds?: number[] }).__ackedStatus = true
      ;(window as unknown as { __ackedIds?: number[] }).__ackedIds = ids
    },
    previewInspectOpen: async () => {}, previewInspectMove: noop, previewInspectClose: noop,
    // A subscription must hand back an unsubscribe; the Proxy's catch-all would hand back a Promise.
    onMenuCommand: () => noop,
    onPreviewAnchor: () => noop,
    installUpdate: async () => {}, savePastedImage: async () => '/tmp/x.png',
  }

  // Anything not explicitly mocked resolves to a harmless no-op, so a newly added
  // bridge method can't crash the harness before it's been taught about it.
  let spawnN = 0
  ;(window as unknown as { __calls: unknown[] }).__calls = calls
  ;(window as unknown as { __notedPorts: unknown }).__notedPorts = notedPorts
  ;(window as unknown as { __mockTerminalData: unknown }).__mockTerminalData = (id: string, data: string) => {
    termDataCbs.forEach((cb) => cb(id, data))
  }
  ;(window as unknown as { __mockDispatch: unknown }).__mockDispatch = (d: unknown) => dispatchCb?.(d)
  // `?author=1` seeds two replies whose sessionId is a CLAUDE session uuid, from lanes that are
  // NOT in the live run — the exact shape of the reported bug (verbatim ids from chat.db). The
  // saved-session store is the only place that can name them, which is the whole point.
  if (new URLSearchParams(location.search).get('author') === '1') {
    const pid = MOCK_PROJECTS[0].id
    replyRows.set(pid, [
      { id: 'ra', sessionId: '90756a9b-c401-4a90-84ce-a531b9a2010b', to: 'project', text: 'Rail tile axis fixed.', timestamp: new Date(Date.parse(now) - 7e5).toISOString() },
      { id: 'rb', sessionId: '6c78d88f-a4bf-4f32-b5af-c6af497fcd2a', to: 'project', text: 'Channel timestamps now render local time.', timestamp: new Date(Date.parse(now) - 6e5).toISOString() },
    ])
  }
  ;(window as unknown as { __mockReply: unknown }).__mockReply = (r: Record<string, unknown>) => {
    // PERSIST, then emit — the order the tailer guarantees, and what the channel's re-read relies on.
    const pid = String(r.projectId ?? '')
    const rows = replyRows.get(pid) ?? []
    rows.push({
      id: r.id, sessionId: r.sessionId, to: r.to, text: r.text,
      timestamp: (r.timestamp as string) ?? new Date().toISOString(),
    })
    replyRows.set(pid, rows)
    replyCb?.(r)
  }
  // An unmocked `on…` subscription returns a no-op unsubscribe, as the real preload does. It used
  // to return a Promise like every other method, and unmounting a component that subscribed (the
  // Preview, now the side panel's default tab) threw "unsub is not a function" and took the tree.
  ;(window as unknown as { operator: unknown }).operator = new Proxy(bridge, {
    get: (t, p: string) => (p in t ? t[p] : (...args: unknown[]) => {
      calls.push({ fn: p, args })
      return /^on[A-Z]/.test(p) ? () => {} : Promise.resolve(undefined)
    }),
  })
}
