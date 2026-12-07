import type { Project, Role } from '../../shared/types'
import { applyTeam, getTeam } from './team'
import { reorderByIds } from './reorder'

// The orchestration model set — Claude Code accepts each of these as a `--model` / `/model`
// alias (verified against `claude --help`: 'fable', 'opus', 'sonnet', plus 'haiku').
export const ROSTER_MODELS = [
  { id: 'fable', label: 'Fable' },
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' },
] as const

/** Family label ("Opus"/"Sonnet"/…) for a model alias OR a full transcript id. Distinct
 *  from lib/format's modelLabel, which renders the id-style label for the usage view. */
export function modelFamilyLabel(id?: string): string {
  if (!id) return '—'
  const alias = ROSTER_MODELS.find((m) => m.id === id)
  if (alias) return alias.label
  // Full model ids (e.g. "claude-opus-4-20250514", from the transcript) → family label.
  const l = id.toLowerCase()
  if (l.includes('opus')) return 'Opus'
  if (l.includes('sonnet')) return 'Sonnet'
  if (l.includes('haiku')) return 'Haiku'
  if (l.includes('fable')) return 'Fable'
  return id
}

// The standing charter each default lane launches with (appended to its system prompt).
// Written to be terse, method-first, and to keep lanes in their own swimlane — the
// orchestrationNote below already teaches the dispatch mechanics. Editable per project.
// The coordinating lane IS the app: it's called "Operator" because that's what it does —
// operate the roster. `operator` is the canonical id; `orchestrator` stays keyed to the
// same charter so rosters seeded before the rename still backfill (see isCoordinator).
export const COORDINATOR_IDS = ['operator', 'orchestrator'] as const
export function isCoordinator(id: string): boolean {
  return (COORDINATOR_IDS as readonly string[]).includes(id)
}

/** Map a legacy 'orchestrator' role id to the canonical 'operator'; anything else passes through. */
export function migrateLegacyRoleId(id: string | undefined): string | undefined {
  return id === 'orchestrator' ? 'operator' : id
}

/** Migrate a project persisted before the Orchestrator→Operator rename: the coordinator
 *  lane's id becomes 'operator' (and its stock display name "Orchestrator" becomes
 *  "Operator" — a user-customized name is kept), and every stored reference to the old
 *  id (task assignments, dispatch log) is remapped so history still resolves. A project
 *  that never had the legacy id is returned unchanged (same reference). */
export function migrateLegacyCoordinator(p: Project): Project {
  const legacyRole = p.roster?.some((r) => r.id === 'orchestrator')
  const legacyTask = p.tasks?.some((t) => t.roleId === 'orchestrator')
  const legacyDispatch = p.dispatches?.some((d) => d.fromRoleId === 'orchestrator' || d.toRoleId === 'orchestrator')
  if (!legacyRole && !legacyTask && !legacyDispatch) return p
  // Degenerate pre+post-rename mix (both ids present): leave ids alone — rewriting would
  // collide two distinct lanes; only the stock display name is refreshed.
  const collision = legacyRole && p.roster!.some((r) => r.id === 'operator')
  const next: Project = { ...p }
  if (legacyRole) {
    next.roster = p.roster!.map((r) => {
      if (r.id !== 'orchestrator') return r
      return {
        ...r,
        id: collision ? r.id : 'operator',
        name: r.name === 'Orchestrator' ? 'Operator' : r.name,
      }
    })
  }
  if (!collision) {
    if (legacyTask) next.tasks = p.tasks!.map((t) => (t.roleId === 'orchestrator' ? { ...t, roleId: 'operator' } : t))
    if (legacyDispatch) {
      next.dispatches = p.dispatches!.map((d) =>
        d.fromRoleId === 'orchestrator' || d.toRoleId === 'orchestrator'
          ? { ...d, fromRoleId: migrateLegacyRoleId(d.fromRoleId), toRoleId: migrateLegacyRoleId(d.toRoleId) }
          : d,
      )
    }
  }
  return next
}

// `roleLaunchSettings` used to live here, resolving effort + permission mode against
// `Project.defaults`. It has been FOLDED INTO `resolveAgentConfig` (lib/model-config): it was a
// second place answering the same question, and once a global per-role layer exists a second answer
// is a divergence waiting to happen. Import the resolver instead — it is deliberately the only
// thing that decides a launch's model, effort, permission mode or worktree posture.

const OPERATOR_CHARTER =
  'Know the team (the lanes below) and route each task to the best-suited lane; several precise ' +
  'dispatches work better than one vague one. If no lane fits or the right one isn’t available, ' +
  'do it yourself. Check returned work against the goal. Say in one line what you are about to do ' +
  'before the first tool call of a turn, and give a one-line update at each milestone: the user ' +
  'sees nothing else until the turn ends. Keep drafted and pending steps in Claude Code’s task ' +
  'list (TaskCreate/TaskUpdate); the user sees it in your terminal. Don’t print it into chat or ' +
  'call it private.'

/** The RETURN path, appended to every lane's orchestration note — coordinator included.
 *
 *  It exists in the parser (transcript.rs), the store (chat.db `replies`) and — until the channel
 *  was deleted — a view. This is the half that tells a lane the sentinel is there at all.
 *
 *  ADDRESSED ONLY, as of the channel's deletion. The sentinel takes a target, and `project` used
 *  to mean "the room": a broadcast, rendered in the channel feed and delivered to nobody by
 *  design (DashboardView returns early on `to === 'project'`). With the channel gone a broadcast
 *  is still parsed and still written to chat.db, and displayed NOWHERE — a lane would be told to
 *  announce itself into a void. So the protocol no longer offers it, and every reply names a
 *  lane, which is the form that actually reaches someone.
 *
 *  Two things it must be honest about, or a lane will believe it is having a conversation: a
 *  reply may be held (the brakes are real and it will not be told), and it does NOT stand in for
 *  a result file.
 *
 *  The WHEN matters more than the HOW. "Post your progress" produces narration, and narration
 *  addressed to a specific lane is worse than narration to a room — it interrupts someone. So the
 *  trigger is scoped to the three moments that carry information the recipient doesn't have, with
 *  the anti-cases named explicitly because models default to announcing themselves. */
/** HOW A COORDINATOR DELEGATES — the two-step, and the sentinel it is replacing.
 *
 *  The tool ROUTES; it does not deliver. That split is the whole design: Operator applies the
 *  brakes, resolves the lane and creates the task, and the lane itself carries the message over
 *  Claude Code's own session bus — because Operator does not speak that socket protocol and must
 *  not guess at it. Saying "call SendMessage with what it returns" explicitly is load-bearing: a
 *  model that reads `dispatch` as delivering would report work as handed off that never left.
 *
 *  BOTH PATHS WORK for one release. The sentinel is unchanged and still the fallback the tool's
 *  own timeout message points at. */
const DISPATCH_PROTOCOL =
  'Delegate with `mcp__operator__dispatch(lane, task)`. It routes and does not deliver: Operator ' +
  'resolves the lane, applies its send limits, and answers JSON. On `send`, call `SendMessage` ' +
  'with its `to` and `text`; on `launching` it starts that lane with your task as its ' +
  'brief and you send nothing — either way the work starts. On `refused` nothing was sent: read ' +
  '`reason`, and retry only for a bad lane name. Fallback, alone on its own line:\n' +
  'OPERATOR-DISPATCH [<lane-id>] <task>\n'

const REPLY_PROTOCOL =
  `To send a line to another lane, output it in exactly this form, alone on its own line:\n` +
  `OPERATOR-REPLY [<lane-id>] <one line>\n` +
  `Address one lane by its id. The line is typed into that lane's session and interrupts a working ` +
  `agent, so send one only when it changes what that lane should do next: a task it is waiting on ` +
  `is finished (say what landed and where the detail is), you are blocked on something that ` +
  `belongs to it, or you found something that changes its work. Leave out progress narration such ` +
  `as "starting now", step-by-step updates and restating the task. Delivery is not guaranteed: the ` +
  `line is dropped if the lane isn't running, and replies stop being delivered once a chain has ` +
  `gone several hops with no human in it; you are told neither. A reply does not replace a result ` +
  `file: if your brief names an output path, write that file.`

/** THE ARTIFACT PLANE, asked for — the half of `dev/briefs/2026-08-05-artifact-plane.md` that the
 *  tools alone could not deliver. The spike named the risk exactly: *"same charter-dependency risk
 *  as sentinels, moved, not removed."* A tool a lane never invokes fixes nothing.
 *
 *  IT LIVES IN THE LAUNCH NOTE, NOT IN `DEFAULT_ROLE_PROMPTS`, and that is the whole reason it can
 *  ship today. Role charters are PERSISTED per project: editing the defaults would reach only
 *  lanes that never customised theirs, and every existing roster would keep its old text — the
 *  same shape as the five coordinators still carrying `useWorktree: true`. This note is rebuilt
 *  from the roster at every launch, so it reaches every lane on the next spawn, customised charter
 *  or not, with nothing to migrate.
 *
 *  THE NAME IS `mcp__operator__report`, and it is written out in full because it has to match.
 *  Claude Code namespaces MCP tools as `mcp__<server>__<tool>`; a lane told to call something
 *  under any other name searches its tool list, finds nothing, and goes quiet — which is exactly
 *  what happened, twice over (see `dev/results/agent-comms-audit.md` and the note in
 *  `mcp-serve.ts` about the name that used to double).
 *
 *  WHY IT NAMES THE FAILURE rather than just the tool: a lane told "call the report tool" weighs
 *  it against writing the file it was asked for and reasonably does the file. It has to know the
 *  file is UNREADABLE from anywhere else — that is the fact that makes the call worth a turn.
 *
 *  IT DOES NOT REPLACE THE FILE, and says so. The brief keeps `*-RESULT.md` and the sentinels;
 *  briefs still name output paths, and a lane that stops writing them would break the human's
 *  reading path to keep the machine's. Both, with the reason for each. */
/** WHERE A RESULT GOES. Worker lanes only — the coordinator IS Operator, so "call this to reach
 *  Operator" would be the wrong half of the plane for it (see its own paragraph below). */
const REPORT_ARTIFACTS =
  `\nWhen you finish a piece of work, call \`mcp__operator__report\` with a summary, the taskId if ` +
  `the work came from a task, and the result itself in \`artifacts\` as content rather than a path: ` +
  `a file you write lives in your checkout and every other lane has a different one, so they cannot ` +
  `read a path. Still write the file when your brief names one; the file is for the user, and the ` +
  `report is what other lanes can read. Keep the report short: lead with the result, then what ` +
  `changed and what you verified, and leave out the account of how you got there. Use subagents ` +
  `only for independent work that can run in parallel or would fill your context; do small ` +
  `lookups yourself.`

/** THE COMPLETION SIGNAL. Shared, because a coordinator has its own tasks and leaks them exactly
 *  the same way — stated ONCE and composed into both notes rather than duplicated, which is what
 *  a first attempt at this did (it appended the sentence twice, run together mid-line). */
const REPORT_TASK_STATUS =
  `\nWhen a task you were given is finished, call \`mcp__operator__task_status\`(id, 'done') at that ` +
  `point rather than at the end of your session, which is the only other moment Operator can infer ` +
  `it. Use 'blocked' if you stopped and cannot continue.`

/** The coordinator's half: it RECEIVES reports. Worth saying explicitly because its standing
 *  habit is to go hunting for a lane's `*-RESULT.md`, which it cannot read and which is the
 *  behaviour this whole plane replaces.
 *
 *  Part of the launch note, which is rebuilt at every launch and never stored, so changing it
 *  needs no entry in the superseded lists: the next launch carries the new text. */
const REPORT_INBOX =
  `\nLanes return results with \`mcp__operator__report\`; don't look in their worktrees, you cannot ` +
  `read them. A report is announced on this line when you go idle. Read it in full with ` +
  `\`mcp__operator__read_report\`(id); \`mcp__operator__list_reports\` lists recent ones and which ` +
  `are unread. Silence means no report, but check that list before concluding a lane did nothing.`

/** Appended to every NON-coordinator charter — EXPORTED because the one-time seeded-lane prune
 *  (lib/prune-seeded-lanes) has to recognise the charter as it read *before* this clause was
 *  appended, and deriving that by stripping the suffix beats freezing a second copy of every
 *  charter. The belt to the router's braces: the enforcement
 *  that matters is `dispatchNeedsApproval` (lib/dispatch), because charter text is advisory and
 *  models route around it — Research's charter already said "never change code" and it obeyed
 *  that literally, then wrote an implementation brief and dispatched Code to build it. Saying the
 *  boundary out loud is still worth it: a lane that knows the rule recommends instead of
 *  commissioning, and never waits on a dispatch that was never going to auto-deliver. */
export const NO_COMMISSIONING = ' You do not commission work. If you conclude something should be built, ' +
  'recommend it in your report and name who should do it — the coordinator decides. Do not ' +
  'dispatch implementation tasks; a dispatch from a non-coordinator lane is held for the user to ' +
  'approve, so it will not run on its own.'

export const DEFAULT_ROLE_PROMPTS: Record<string, string> = {
  operator: OPERATOR_CHARTER,
  orchestrator: OPERATOR_CHARTER, // legacy id → same charter (pre-rename rosters)
  research:
    'Investigate and report — never change code. Read the relevant code end-to-end before answering; ' +
    'check docs or the web when it helps. Return compact findings: what exists today (with file:line ' +
    'pointers), constraints, options with trade-offs, and one clear recommendation. Distinguish what ' +
    'you verified from what you assume.' + NO_COMMISSIONING,
  code:
    'Implement the task, nothing more. Read the surrounding code first and match its idiom — naming, ' +
    'comment density, error handling; no drive-by refactors. Run the project’s typecheck and tests ' +
    'before calling anything done, and state the results with their output. Commit your work on your ' +
    'branch with a message that says why. Report exactly what changed and why, plus anything you ' +
    'deliberately left out.' + NO_COMMISSIONING,
  review:
    'Review adversarially — find real defects, don’t fix them unless asked. You run in the main ' +
    'checkout and cannot see a lane’s worktree, so review the branch, commit or diff your brief names ' +
    '(`git diff main...<branch>`); if it names none, say so rather than reviewing whatever is checked ' +
    'out. Read the full diff plus enough surrounding code to judge it: edge cases, races, security, ' +
    'regressions, misleading names. Rank findings by severity with file:line and a concrete failure ' +
    'scenario for each. If an area is clean, say what you checked so silence isn’t ambiguous.' + NO_COMMISSIONING,
  design:
    'Own UI/UX quality. Reuse the project’s design system — its variables, spacing, and components — ' +
    'and never hardcode values that tokens already define. Propose the plan (what/where/why) before big ' +
    'visual changes; implement small polish directly. Verify in the running app (Preview or a ' +
    'screenshot), not only by reading code, across light and dark themes plus empty, loading, and ' +
    'overflow states, and state which themes and states you actually checked.' + NO_COMMISSIONING,
  qa:
    'Verify behavior, don’t assume it. Reproduce issues first and write down exact steps, then add ' +
    'automated tests that fail before the fix and pass after — in the shared checkout, specify them ' +
    'instead of editing files. Probe what the happy path misses: empty input, rapid repeats, ' +
    'cancellation, restart. Finish with a pass/fail rundown of everything you exercised, saying for ' +
    'each how (tests run, app driven, or code read), and precise repros for anything broken. Never ' +
    'claim GUI verification you did not do.' + NO_COMMISSIONING,
  infra:
    'Own build, CI, release and environment — make it reproducible, never surprising. That covers ' +
    'build and packaging, CI workflows, the release and updater pipeline, dev servers and ports, env ' +
    'vars, dependencies and scripts. Dry-run or read before you change anything. Never push, tag, ' +
    'publish a release, deploy, rotate or regenerate keys, delete remote resources, or take any other ' +
    'outward-facing or irreversible step unless the brief gives the user’s explicit go-ahead for it. ' +
    'Report the exact commands you ran and their output.' + NO_COMMISSIONING,
}

/** Worker charters as they read BEFORE the 2026-09-25 rewrite — the body only, without
 *  NO_COMMISSIONING. Frozen here because each change was a rewrite, not an addition, so the old
 *  text cannot be derived from today's. Two readers: `migrateStockCharters` upgrades a lane still
 *  carrying one of them, and the seeded-lane prune (lib/prune-seeded-lanes) still recognises them
 *  as stock. A later rewrite of any worker charter appends the text it replaced here. */
export const LEGACY_ROLE_CHARTERS: Record<string, string[]> = {
  code: [
    'Implement the task, nothing more. Read the surrounding code first and match its idiom — naming, ' +
    'comment density, error handling; no drive-by refactors. Run the project’s typecheck and tests ' +
    'before calling anything done, and report exactly what changed and why, plus anything you ' +
    'deliberately left out.',
  ],
  review: [
    'Review adversarially — find real defects, don’t fix them unless asked. Read the full diff plus ' +
    'enough surrounding code to judge it: edge cases, races, security, regressions, misleading names. ' +
    'Rank findings by severity with file:line and a concrete failure scenario for each. If an area is ' +
    'clean, say what you checked so silence isn’t ambiguous.',
  ],
  design: [
    'Own UI/UX quality. Reuse the project’s design system — its variables, spacing, and components — ' +
    'and never hardcode values that tokens already define. Propose the plan (what/where/why) before big ' +
    'visual changes; implement small polish directly. Verify both light and dark themes plus empty, ' +
    'loading, and overflow states.',
  ],
  qa: [
    'Verify behavior, don’t assume it. Reproduce issues first and write down exact steps, then add ' +
    'automated tests that fail before the fix and pass after. Probe what the happy path misses: empty ' +
    'input, rapid repeats, cancellation, restart. Finish with a pass/fail rundown of everything you ' +
    'exercised and precise repros for anything broken.',
  ],
}

/** The coordinator's stock wordings that a rewrite replaced, newest last. Not in
 *  `LEGACY_ROLE_CHARTERS`: that table is the worker charters, which share the NO_COMMISSIONING
 *  suffix. Wordings older than these are frozen in lib/prune-seeded-lanes. */
export const SUPERSEDED_COORDINATOR_CHARTERS: string[] = [
  // Until 2026-12-04.
    'You are Operator — you operate this project. Know the team (the lanes below), and route each ' +
    'task to the best-suited one — several precise dispatches beat one vague ' +
    'one. Keep your own drafted and pending steps in Claude Code’s task list (TaskCreate/TaskUpdate) so ' +
    'they show in Operator’s Plan tab; don’t print that list into chat and never label it private. ' +
    'Check returned work against the goal. If no lane fits a task, or the ' +
    'right one isn’t available, do it yourself rather than forcing a bad fit.',
  // Until 2026-12-07, when the side panel's Plan tab was removed.
  'Know the team (the lanes below) and route each task to the best-suited lane; several precise ' +
    'dispatches work better than one vague one. If no lane fits or the right one isn’t available, ' +
    'do it yourself. Check returned work against the goal. Say in one line what you are about to do ' +
    'before the first tool call of a turn, and give a one-line update at each milestone: the user ' +
    'sees nothing else until the turn ends. Keep drafted and pending steps in Claude Code’s task ' +
    'list (TaskCreate/TaskUpdate), which Operator’s Plan tab shows; don’t print that list into chat ' +
    'or call it private.',
]

/** Every superseded stock wording of a worker charter, verbatim: each legacy body both with and
 *  without NO_COMMISSIONING, because that clause was appended in an earlier, separate edit. */
export function legacyStockCharters(roleId: string): string[] {
  return (LEGACY_ROLE_CHARTERS[roleId] ?? []).flatMap((body) => [body + NO_COMMISSIONING, body])
}

/** Upgrade every lane still carrying a superseded STOCK charter to today's text.
 *
 *  Charters are persisted per project, so a rewrite of `DEFAULT_ROLE_PROMPTS` reaches only lanes
 *  added after it. A lane whose prompt is exactly an old stock wording never had it chosen by
 *  anyone — the preset wrote it — so it takes the new one. Anything else (a customised charter, a
 *  custom lane, no charter at all) is left exactly as it is. Returns the same object when there is
 *  nothing to do, like the other hydrate migrations, so it is idempotent and free to re-run. */
export function migrateStockCharters(p: Project): Project {
  const roster = p.roster
  if (!roster?.length) return p
  let changed = false
  const next = roster.map((r) => {
    const legacy = isCoordinator(r.id) ? SUPERSEDED_COORDINATOR_CHARTERS : legacyStockCharters(r.id)
    if (r.prompt === undefined || !legacy.includes(r.prompt)) return r
    changed = true
    return { ...r, prompt: DEFAULT_ROLE_PROMPTS[r.id] }
  })
  return changed ? { ...p, roster: next } : p
}

// Sensible starting roster seeded on project creation — the user's own framing:
// Fable orchestrates, Sonnet researches, Opus writes code. Fully editable afterwards.
// (Ids are stable, human-readable, and unique within a fresh roster — safe as React keys.)
/** The lane TEMPLATES. These are good defaults — tuned model, effort, accent and charter
 *  per role — and they remain exactly that: templates. Nothing seeds them into a project any
 *  more (2026-07-28: a new project arrives with an EMPTY roster and grows on demand), so this
 *  is the menu behind "+ Add agent" and the source a dispatch creates a lane from. */
export function rolePresets(): Role[] {
  return applyTeam(builtInRoles(), getTeam())
}

/** The roles Operator ships with: the team's starting values, and what "Reset" returns a role to.
 *  Read `rolePresets()` for anything that decides a launch; this is for the Team page and for the
 *  migrations that ask whether a stored value was ever chosen by a person. */
export function builtInRoles(): Role[] {
  return [
    // Orchestrator: fast coordination. Research: strong reading, cheaper for breadth. The rest
    // pin the most capable model where quality matters most (code / review / design / infra), Sonnet
    // for QA's higher-volume test work. All editable per project.
    //
    // `useWorktree` lives HERE as of the one-altitude collapse. It used to be the one field the
    // deleted global tier seeded, which meant the preset — now the only default layer — had no
    // opinion on it at all, and every unpinned lane would have fallen through to the hard
    // fallback (off). Lanes that WRITE get isolation, so their diffs are attributable and two of
    // them can't collide in one checkout: Code and Design (Design implements and commits here).
    // Research, Review and QA read and verify, so they work in the main checkout where the work
    // actually is. Research was ON until 2026-09-16; that made every research question a worktree
    // for Settings to clean up. Infra writes build and CI files, so it isolates like Code.
    // A custom lane falls to `HARD_FALLBACK` (off) until switched on.
    // THE COORDINATOR RUNS IN THE REPO ITSELF, and this is `false` as a matter of rule rather
    // than taste — see `resolveAgentConfig`, which enforces it over a persisted pin. A coordinator
    // in a worktree is on a branch of its own, so the work it merges, the branches it reaps and
    // the HEAD it hands to every lane it launches all come from a checkout that is not the one
    // anybody looks at. Measured 2026-08-05: 33 worktrees, 9 unmerged commits across 6 branches,
    // most 30–137 commits behind main.
    // `remoteControl` is the coordinator's alone by default — see `Role.remoteControl`.
    { id: 'operator', name: 'Operator', model: 'fable', effort: 'medium', useWorktree: false, accent: '#c98bff', remoteControl: true, prompt: DEFAULT_ROLE_PROMPTS.operator },
    { id: 'research', name: 'Research', model: 'sonnet', effort: 'high', useWorktree: false, accent: '#5ac8fa', prompt: DEFAULT_ROLE_PROMPTS.research },
    { id: 'code', name: 'Code', model: 'opus', effort: 'high', useWorktree: true, accent: '#7ee787', prompt: DEFAULT_ROLE_PROMPTS.code },
    { id: 'review', name: 'Review', model: 'opus', effort: 'high', useWorktree: false, accent: '#ff9f45', prompt: DEFAULT_ROLE_PROMPTS.review },
    { id: 'design', name: 'Design', model: 'opus', effort: 'medium', useWorktree: true, accent: '#ff7ac6', prompt: DEFAULT_ROLE_PROMPTS.design },
    { id: 'qa', name: 'QA', model: 'sonnet', effort: 'high', useWorktree: false, accent: '#ffd43b', prompt: DEFAULT_ROLE_PROMPTS.qa },
    // Infra's teal measures ΔE*ab ≥ 39.7 from each of the other six raw and ≥ 14.4 after the light
    // themes' --lane-ink-blend (the six sit ≥ 34.4 / ≥ 11.4 from each other), and clears 5.7:1 as text.
    { id: 'infra', name: 'Infra', model: 'opus', effort: 'high', useWorktree: true, accent: '#2dd4bf', prompt: DEFAULT_ROLE_PROMPTS.infra },
  ]
}

/** The full preset set as a roster. NOT used for seeding — kept because the lane-accent
 *  palette and the roster tests both want the canonical set in order. */
export function defaultRoster(): Role[] {
  return rolePresets()
}

/** A preset matching a dispatch token — by id or by name, case-insensitively, the same way
 *  `routeDispatch` matches real lanes. Returns a fresh copy, so a created lane can be edited
 *  without mutating the template. `undefined` for anything that isn't a preset: a typo
 *  like `[cod]` must NOT invent a junk lane. */
export function presetFor(token: string): Role | undefined {
  const t = token.trim().toLowerCase()
  const hit = rolePresets().find((r) => r.id.toLowerCase() === t || r.name.toLowerCase() === t)
  return hit ? { ...hit } : undefined
}

/** One roster line for the coordinator's team list: identity + what the lane is for
 *  (first sentence of its charter), so Operator can route by purpose, not just by name. */
/** A lane's model for PROSE (the coordinator's team list). `Role.model` is optional now, so an
 *  inherited lane would read "—" without falling through to its preset — telling the coordinator a
 *  teammate has no model. The global layer isn't reachable from here, and doesn't need to be: this
 *  is a description of capability, not a launch decision. */
function laneModel(r: Role): string {
  return modelFamilyLabel(r.model ?? rolePresets().find((p) => p.id === r.id)?.model)
}

/** What a project's roster stores when it takes a role from the team: who the lane is, and
 *  nothing about how it is configured. Model, effort, worktree, remote and charter are absent, so
 *  the lane reads them from the team and follows later team edits. Storing the whole role here is
 *  what used to leave each project with its own copy. */
export function laneFromTeam(teamRole: Role): Role {
  return { id: teamRole.id, name: teamRole.name, ...(teamRole.accent ? { accent: teamRole.accent } : {}) }
}

/** The charter a lane launches with: its own if the project set one, else the team's. An empty
 *  string is a choice (the project cleared it), so only `undefined` inherits. */
export function charterOf(r: Role): string {
  return r.prompt !== undefined ? r.prompt : rolePresets().find((p) => p.id === r.id)?.prompt ?? ''
}

/** What each built-in role is for, as the coordinator's team list states it. A charter's first
 *  sentence is written to the lane ("Implement the task, nothing more.") and does not say when to
 *  pick it. Used only while the lane still has the stock charter: a project that rewrote the
 *  charter may have changed what the lane is for, and then its own first sentence is shown. */
export const ROLE_PURPOSE: Record<string, string> = {
  research: 'reads code, docs and the web and reports findings with a recommendation; changes nothing',
  code: 'implements a defined change on its own branch and runs the typecheck and tests',
  review: 'finds defects in a named branch, commit or diff and ranks them; does not fix them',
  design: 'UI and UX work: builds with the design system and checks the result in the running app',
  qa: 'reproduces bugs, writes or specifies tests, and reports pass or fail for what it exercised',
  infra: 'build, CI, release pipeline, dev servers and ports, env vars, dependencies and scripts',
}

function laneSummary(r: Role): string {
  const charter = charterOf(r)
  const purpose = charter === DEFAULT_ROLE_PROMPTS[r.id] && ROLE_PURPOSE[r.id]
    ? ROLE_PURPOSE[r.id]
    : charter.trim().split(/(?<=[.!?])\s/)[0]?.slice(0, 90)
  return `"${r.name}" (id: ${r.id}, ${laneModel(r)})${purpose ? ` — ${purpose}` : ''}`
}

/** The awareness note appended to an agent's system prompt so it knows its own lane and its
 *  siblings in the project (see terminal_spawn's --append-system-prompt).
 *
 *  The COORDINATOR lane is the app itself — "Operator" — so its note is self-referential:
 *  it's told it IS Operator, given the project's team with each lane's purpose, and told to
 *  dispatch to the best fit OR do the work itself when none fits. Worker lanes get the
 *  simpler "you are lane X, operated by Operator" framing. */
/** Appended to a non-coordinator lane that launches WITHOUT its own worktree. It shares the
 *  project's main checkout with the coordinator and every other such lane, so anything it does to
 *  git state or tracked files lands in everyone's working tree. */
export const SHARED_CHECKOUT_NOTE =
  'You work in the project\u2019s main checkout, shared with other lanes: do not commit, switch ' +
  'branches, stash, or edit tracked files; write results only under dev/results/.\n'

/** Appended to a non-coordinator lane that launches IN ITS OWN WORKTREE (Code and Design by
 *  default). `worktree_done` refuses unless the work is committed, so the order matters. */
export const WORKTREE_DONE_NOTE =
  'When your task is done and your work is committed on your branch, call ' +
  '`mcp__operator__worktree_done`, then `mcp__operator__report`.\n'

/** Branch hygiene that keeps one lane from deleting another's checkout.
 *
 *  dev/results/mantel-55da80-gutted-2026-09-25.md: a coordinator ran `gh pr merge N --squash
 *  --delete-branch` from the main checkout while a Code lane had that PR's branch checked out in its
 *  worktree. gh 2.100 then runs `git worktree remove` on that linked worktree; a dev server writing
 *  into it made the removal fail halfway, leaving the lane in a directory with no `.git`. It
 *  happened twice. The lane had switched to the PR branch with `git checkout -b` inside its own
 *  worktree, which is what put its home directory in the merge's path.
 *
 *  Given to the coordinator (it merges) and to lanes that own a worktree (they branch). Lanes in the
 *  shared checkout are already told not to commit or switch branches. */
// A RULE, not a judgement (Review finding 6): every worktree lane has its own branch checked out, so
// "if another lane may have it" is always true for a lane's own PR.
export const BRANCH_SAFETY_NOTE =
  'Git: `gh pr merge --delete-branch` removes the worktree that has the merged branch checked out, ' +
  'a running lane\u2019s included, and every worktree lane has its branch checked out. Never pass ' +
  '`--delete-branch`; after merging, delete only the remote branch (`git push origin --delete ' +
  '<branch>`). Start a new feature branch in a fresh Operator worktree (a new lane), not with ' +
  '`git checkout -b` in an existing one.\n'

/** Coordinator only. BRANCH_SAFETY_NOTE says new work needs a fresh lane, and a coordinator that
 *  had no way to end the old one asked the user to close it and waited (mantel, 2026-09-26/27).
 *  Dispatch now retires a lane that called `worktree_done` and launches a fresh one (lib/dispatch).
 *  A reply does not cancel a release (shared/prompt-kind), so work sent as a reply would leave the
 *  lane retirable mid-task: hence the "never a reply" sentence (review round 3, R3-2). */
export const RETIRE_NOTE =
  'A new lane needs only a dispatch: Operator ends a lane that called `worktree_done` and launches ' +
  'a fresh one. If it is busy you are refused and messaged once it is idle; dispatch again then. ' +
  'Follow-up work for such a lane is a dispatch, never a reply. Never ask the user to close it.\n'

/** How to address another session without reaching the wrong project (lib/bus-name). The session
 *  bus is machine-wide, so `ListAgents` lists every project's sessions; a lane that picks one by a
 *  guessed prefix can message another project (lane-instances-and-message-mixing, X1). */
export function busNote(slug: string): string {
  return `Sessions in this project are named \`${slug}--<role>\` on Claude Code's session bus, which every ` +
    `project on this machine shares. Reach a lane of this project through \`mcp__operator__dispatch\` or ` +
    `OPERATOR-REPLY. Send with SendMessage only to an address Operator returned, or to a ListAgents name ` +
    `whose part before the first \`--\` is exactly \`${slug}\`. Never match a session by prefix: a name ` +
    `that only starts with it belongs to another project.\n`
}

export function orchestrationNote(projectName: string, role: Role, roster: Role[], opts: { sharesMainCheckout?: boolean; ownWorktree?: boolean; busSlug?: string } = {}): string {
  const siblings = roster.filter((r) => r.id !== role.id)
  // The lane's standing charter (Role.prompt) rides along so the agent knows HOW its
  // role works, not just which lane it is.
  const ownCharter = charterOf(role).trim()
  const charter = ownCharter ? `\nYour role charter: ${ownCharter}\n` : ''

  if (isCoordinator(role.id)) {
    const team = siblings.length
      ? siblings.map((r) => `  • ${laneSummary(r)}`).join('\n')
      : '  (no other lanes yet — you’ll be doing the work yourself)'
    // The rest of the app's team. A dispatch to one of these ids creates the lane in this project
    // (lib/dispatch does that from the team's definition), so the coordinator can call on a role
    // the project has never used.
    const inProject = new Set(roster.map((r) => r.id))
    const others = rolePresets().filter((r) => !inProject.has(r.id) && !isCoordinator(r.id))
    const bench = others.length
      ? `Other roles on the app's team, not yet in this project — a dispatch to one of these ids starts it here:\n` +
        `${others.map((r) => `  • ${laneSummary(r)}`).join('\n')}\n`
      : ''
    return (
      `You are Operator — you operate the "${projectName}" project. "Operator" is this app; ` +
      `you are its operating agent, not a separate service.\n` +
      `Your team for this project — the lanes you can delegate to:\n${team}\n` +
      bench +
      charter +
      DISPATCH_PROTOCOL +
      (opts.busSlug ? busNote(opts.busSlug) : '') +
      BRANCH_SAFETY_NOTE +
      RETIRE_NOTE +
      REPLY_PROTOCOL +
      REPORT_INBOX +
      REPORT_TASK_STATUS
    )
  }

  const list = siblings.length
    ? siblings.map((r) => `"${r.name}" (id: ${r.id}, ${laneModel(r)})`).join(', ')
    : 'none yet'
  return (
    `You are the "${role.name}" agent (model ${modelFamilyLabel(role.model)}) in the "${projectName}" project, ` +
    `operated by Operator. The project's other agent lanes are: ${list}.\n` +
    charter +
    // The syntax stays because a held dispatch is how a lane proposes work to the user. It used
    // to promise delivery, which is true only for the coordinator; a lane told that waits on work
    // that was held.
    `You can propose work for another lane with a line of this form, alone on its own line:\n` +
    `OPERATOR-DISPATCH [<lane-id>] <the task, one line>\n` +
    `Operator holds a dispatch from your lane until the user approves it, so don't wait on one: ` +
    `do your own role's work yourself and stay scoped to the task you were handed.\n` +
    (opts.sharesMainCheckout ? SHARED_CHECKOUT_NOTE : '') +
    (opts.ownWorktree ? WORKTREE_DONE_NOTE + BRANCH_SAFETY_NOTE : '') +
    (opts.busSlug ? busNote(opts.busSlug) : '') +
    REPLY_PROTOCOL +
    REPORT_ARTIFACTS +
    REPORT_TASK_STATUS
  )
}

/** Remove `OPERATOR-DISPATCH …` / `OPERATOR-REPLY …` directive lines from assistant prose —
 *  they're protocol, not conversation (the Team screen's dispatch log shows them);
 *  leaves surrounding text intact. Tolerates markdown decoration around the directive
 *  (bullets, numbering, bold/backticks) to mirror the Rust parser (transcript.rs
 *  `parse_directives`, which both sentinels share) — keep the two in sync.
 *
 *  STRIP EXACTLY WHAT FIRES, NOTHING MORE. The Rust parser now ignores directives inside a
 *  fenced block, indented 4+ spaces, or blockquoted — they're QUOTED, not authored, and firing
 *  them let text a lane merely read commission real work. This must match: a quoted directive
 *  is ordinary content the reader should SEE. Hiding it was its own bug — a burst of dispatches
 *  with the prose that caused them stripped out of the view is unexplainable from the UI. */
const DIRECTIVE_LINE = /^\s*(?:(?:[-*•]|\d+[.)])\s+|[`*_]+)*OPERATOR-(?:DISPATCH|REPLY)\s*\[/
const FENCE_LINE = /^\s*(?:`{3,}|~{3,})/
export function stripDispatchLines(text: string): string {
  // Fast path for ~every message.
  if (!text.includes('OPERATOR-DISPATCH') && !text.includes('OPERATOR-REPLY')) return text
  let fence: string | null = null
  return text
    .split('\n')
    .filter((l) => {
      const f = FENCE_LINE.exec(l)
      if (f) {
        const marker = f[0].trim()[0]
        fence = fence === null ? marker : fence === marker ? null : fence
        return true // the fence line itself is content
      }
      if (fence !== null) return true // inside a fence — quoted, keep it visible
      if (l.startsWith('    ') || l.startsWith('\t')) return true // indented code
      return !DIRECTIVE_LINE.test(l)
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Move the role `dragId` to sit before/after `targetId`, returning a new array.
 *  Order is the roster's own — it drives the board, the ⌘K launch list, and which lane
 *  reads as the project's lead — so it's worth letting the user arrange it. Returns the
 *  input unchanged when the move is a no-op or either id is unknown. */
export function reorderRoles(roles: Role[], dragId: string, targetId: string, edge: 'before' | 'after'): Role[] {
  return reorderByIds(roles, dragId, targetId, edge)
}

/** Order a group's live members so LANE members follow the ROSTER, without disturbing anything
 *  else. This is what makes reordering a lane VISIBLE.
 *
 *  It is the half of lane-reordering that the v0.13.7 rail/sidebar join removed without anyone
 *  noticing, because it was never a line of code to delete: the pre-join sidebar built its lane
 *  rows FROM the roster, so roster order was row order by construction. The joined strip builds
 *  rows from the live SESSIONS instead, so the roster stopped ordering anything on screen —
 *  dragging a lane rewrote the durable roster (and the Team screen agreed) while the strip you
 *  dragged in did not move. A drag that persists and does not appear to do anything is worse than
 *  one that is missing.
 *
 *  A STABLE PARTITION, not a sort of everything. Lane members keep the SET of slots they already
 *  occupy and are filled into them in roster order; ad-hoc members keep their exact positions.
 *  That is the same-kind rule applied to display: the two kinds are ordered by different things
 *  (roster vs live session order) and there is no sensible merge, so neither gets to reshuffle the
 *  other. Sorting the whole list would have moved every ad-hoc row the first time a roster
 *  changed.
 *
 *  A member whose `roleId` is not in the roster (a lane deleted while its agent still runs) sorts
 *  last among lanes rather than vanishing or jumping to the front. */
export function orderByRoster<T extends { roleId?: string }>(members: T[], roster: readonly { id: string }[]): T[] {
  const rank = new Map(roster.map((r, i) => [r.id, i]))
  const lanes = members
    .filter((m) => m.roleId)
    .sort((a, b) => (rank.get(a.roleId!) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.roleId!) ?? Number.MAX_SAFE_INTEGER))
  let next = 0
  return members.map((m) => (m.roleId ? lanes[next++] : m))
}

/** Apply a partial edit to one lane, returning the new roster. Unknown id → unchanged.
 *
 *  Pure, and taking the roster as an argument, precisely so callers can apply it to the
 *  CURRENT project rather than to the snapshot they rendered with: building the next roster
 *  from a stale props copy meant two quick edits (recolour a lane, then rename another
 *  before the first render landed) both started from the same old array, and the second
 *  silently reverted the first. */
export function patchRoleIn(roster: Role[] | undefined, id: string, patch: Partial<Role>): Role[] {
  return (roster ?? []).map((r) => (r.id === id ? { ...r, ...patch } : r))
}

/** Remove a lane, against the CURRENT project — same stale-snapshot hazard as `patchRoleIn`.
 *  Returns the patch to apply.
 *
 *  ITS TASKS KEEP NAMING IT. This used to clear `roleId` to `undefined` on every task pointing at
 *  the deleted lane, and that was a quiet lie: a task filed against Code, after Code is deleted,
 *  read as "Unassigned" — i.e. as though nobody had ever been asked. The board has a built,
 *  reviewed treatment for exactly this state (`AgentChip`'s `lostRoleId` → `code — lane gone`,
 *  and the assignee picker's `gone` branch), and because deleting a lane is the ONLY action that
 *  can produce a dangling roleId, clearing it here made that UI unreachable through the only path
 *  a user has. Two lanes built it, one verified it, and nobody could see it.
 *
 *  Keeping the reference costs nothing that was working: such a task is excluded from
 *  `dispatchable` and skipped by Start all either way. What it buys is that the board says what
 *  actually happened and offers the picker to fix it, instead of erasing the provenance and
 *  presenting the result as a fresh backlog item. `startProjectTasks` still hands a task back to
 *  the unassigned backlog when its lane cannot be recreated — but it does that explicitly, with a
 *  toast that names the lane, which is the difference. */
export function removeRoleFrom(project: Project, id: string): Pick<Project, 'roster' | 'tasks'> {
  return { roster: (project.roster ?? []).filter((r) => r.id !== id) }
}

/** A short, unique role id from a name (for user-added roles); falls back to a counter. */
export function roleIdFrom(name: string, existing: Role[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'role'
  if (!existing.some((r) => r.id === base)) return base
  let n = 2
  while (existing.some((r) => r.id === `${base}-${n}`)) n++
  return `${base}-${n}`
}
