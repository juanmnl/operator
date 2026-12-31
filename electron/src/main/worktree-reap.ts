// Worktree reaping — the classifier, the plan, and the two triggers that were missing.
//
// Built from `dev/results/worktree-lifecycle-audit.md`, which measured the damage: 107
// directories, 34.0 GB, up from 66/21 GB three weeks earlier. 71 of those (28.4 GB) had no
// session record at all — directories that survived because nothing ever ran a removal, not
// because a removal was refused.
//
// THE AUDIT'S CENTRAL FINDING SHAPES THIS FILE: the removal logic is not what is broken.
// `dangerousRemovalReason` and `removeWorktree` in `worktree.ts` are careful and well-tested and
// are reused here UNTOUCHED. What was missing was every trigger that should have called them —
// nothing on quit, nothing at boot, nothing durable behind the one renderer-JS call site — and a
// classifier to decide what may be touched at all. That is what this module adds.
//
// WHAT IS SAFE TO REMOVE WITHOUT ASKING, restated from the audit's policy section:
//   merged into the source repo's default branch + clean (after `commitAll`, which is a no-op on
//   a clean tree) + attributable to a provenance record + not live-claimed, plus pure creation
//   debris. Everything else is an ASK — returned in the plan, never removed.
//
// PROVENANCE IS THE PROOF. `worktree.ts:79-81` states the rule this file obeys: "the reaper may
// only remove what Operator can PROVE it made." A directory with no provenance record is not
// silently skipped forever (that was defect #6) — it is surfaced as `unattributed` for a human
// to stand in for the missing proof.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, lstat, mkdir, readFile, readdir, readlink, rename, stat, symlink, writeFile, unlink } from 'node:fs/promises'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve as resolvePath } from 'node:path'
import { promisify } from 'node:util'
import { loadProjects, operatorDir } from './store'
import type { WorktreeQuickEntry } from '../../../src/shared/types'
import { checkoutsText } from '../../../src/shared/checkouts'
import { submoduleCommitCount, submoduleCommitsText, type SubmoduleCommits } from '../../../src/shared/submodule-commits'
import {
  appendProvenance, containsPath, dangerousRemovalReason, gitdirFromGitFile, plainInside, provePairing, readOnly, regularFile,
  checkoutInside, insideWords, removePlainDirectory, removeWorktree, SEE_EVERY_CHANGE, unpushedInSubmodules, unsavedStatus, UnsavedWorkError, type Nesting, type FileReader, type Provenance,
} from './worktree'

// Moved to worktree.ts (removal needs them, and worktree.ts cannot import this module); re-exported
// so the backfill's callers and tests keep one import site.
export { gitdirFromGitFile, provePairing, type FileReader }
import { TRASH_DIR_NAME, scheduleSweep } from './worktree-trash'
import { isPidAlive } from './reap'

const execFileAsync = promisify(execFile)

/** ARMED? No — and this is the one switch that decides whether this module can delete anything.
 *
 *  The reaper was built and landed dry-run-only on purpose: the plan it produces is a claim about
 *  34 GB of the user's work, and the right order is to look at the claim before acting on it. The
 *  Settings page renders the plan; the boot and quit triggers compute it and log it; nothing
 *  calls `removeWorktree` until this is flipped or a caller passes `dryRun: false` explicitly:
 *  the Settings buttons, on a press, and the boot retry of removals someone already started
 *  (`drainPending(false, userStartedRemoval)` in `reconcileAtBoot`).
 *
 *  Flip to `true` after the plan has been reviewed on a real machine and the auto tier looks
 *  right. It arms the auto-tier reap at boot and quit, and the quit drain of removals someone
 *  started. It does NOT drain ended-session records (`ENDED_SESSION_REASON`): at boot every lane
 *  open at the last quit looks ended, and removing their folders would make the restore offer call
 *  them missing. That needs its own answer before anything drains those records. */
const AUTO_REAP_ON_TRIGGERS = false

const worktreeRoot = () => join(operatorDir(), 'worktrees')
const provenanceFile = () => join(operatorDir(), 'worktree-provenance.json')
const pendingFile = () => join(operatorDir(), 'worktree-pending.json')
const sizesFile = () => join(operatorDir(), 'worktree-sizes.json')
const autoCheckFile = () => join(operatorDir(), 'worktree-auto-check.json')

/** How long a clean worktree must have gone unused before the automatic path would take it. */
export const AUTO_REMOVE_GRACE_MS = 24 * 60 * 60 * 1000

/** Anything at or under this is "no real content" for debris purposes. A `.vite` cache dir or a
 *  single stray `a.txt` from an interrupted `worktree add` lands well inside it; a real checkout
 *  never does — the smallest real worktree in the audit's snapshot was orders of magnitude
 *  larger. */
const DEBRIS_MAX_BYTES = 2 * 1024 * 1024

/** The eight classes.
 *
 *  The audit names seven; `corrupt` is the eighth and it comes from the audit's own policy
 *  section ("git-corrupt but registered or provenance-attributable … something is wrong with
 *  these that a script shouldn't paper over silently"). Folding it into one of the other seven
 *  would have meant labelling it with a reason that isn't true. */
export type ReapClass =
  /** A lane is open in it right now, per `sessions.json`. Never touched, under any policy. */
  | 'live-claimed'
  /** Merged into the source repo's default branch, working tree clean. THE AUTO TIER. */
  | 'merged-clean'
  /** Merged, but with uncommitted changes. NOT automatic (2026-09-16): the user's rule is that
   *  unsaved work is never removed without asking, and committing it first behind one confirm
   *  was removal without asking per folder. Removed only through Settings' per-row selection
   *  and its second confirmation. */
  | 'merged-dirty'
  /** A real, unlanded branch. Only the person who wrote it can say whether it is still wanted. */
  | 'unmerged'
  /** No provenance record — Operator cannot prove it made this. Surfaced, never auto-removed. */
  | 'unattributed'
  /** Interrupted `worktree add` leftovers: git-invalid, no provenance, unregistered, ~empty. */
  | 'debris'
  /** The source repo is gone from disk. No git command can ever reason about these again. */
  | 'dead-source-repo'
  /** git-invalid, but with a live source repo or a provenance record behind it. */
  | 'corrupt'

/** Everything the classifier needs about one directory, and nothing it doesn't.
 *
 *  A plain data record on purpose: the classification rules are the part most likely to be wrong
 *  and the part hardest to exercise against a real disk, so they are a pure function of this
 *  table and the tests hand it fabricated rows. */
export interface WorktreeFacts {
  path: string
  /** Bytes on disk. `0` when sizes were not collected (the boot/quit sweeps skip them). */
  sizeBytes: number
  /** `sizeBytes` was not measured, so `0` says nothing. The debris rule needs a real size: without
   *  this, every unmeasured git-invalid directory read as 0 bytes and qualified as debris. */
  sizeUnknown?: boolean
  /** `git rev-parse HEAD` works inside the directory. */
  gitValid: boolean
  branch?: string
  /** `git status --porcelain` produced output. */
  dirty: boolean
  /** Lines of `git status --porcelain`. `undefined` when git could not read the directory. */
  uncommittedCount?: number
  /** Every uncommitted entry is PROVABLY not work (see `isProvablyNonWork`): an untracked file
   *  byte-identical to the same path in the source checkout or on the default branch, or an
   *  untracked root `node_modules` symlink. Such dirt does not count as unsaved. `undefined` or
   *  `false` whenever any entry is anything else, or the question could not be answered. */
  dirtIsNonWork?: boolean
  /** The unsaved work was rescued (copied out with `rescueWorktree`) and has not changed since:
   *  the rescue directory. Such work is PRESERVED and does not count as unsaved. */
  rescuedTo?: string
  /** Commits on HEAD not reachable from any OTHER local branch or any remote-tracking branch.
   *  `undefined` when git could not answer. */
  unsavedCommits?: number
  /** Submodules with commits that are on no remote (`unpushedInSubmodules`), which go with the
   *  directory. `null` when git could not answer. */
  submoduleCommits?: SubmoduleCommits[] | null
  /** The source repo named by provenance, or failing that by the directory's own `.git` pointer.
   *  A hint for grouping and for choosing the removal path — never attribution. */
  sourceRepoHint?: string
  /** The source repo exists and the `.git` pointer names an admin entry that is gone: git has
   *  already pruned this worktree's record. */
  orphaned?: boolean
  /** Newest of: provenance creation, HEAD commit time, and the last `lastActiveAt` any saved
   *  session recorded in this directory. Epoch ms. */
  lastActivityAt?: number
  /** The provenance record was written by the boot backfill rather than at creation. */
  backfilled?: boolean
  /** Listed by `git worktree list` in its source repo. */
  registered: boolean
  /** The directory has the exact shape an interrupted `git worktree add` leaves: a `.git` pointer
   *  to an admin entry that does not exist, plus at most one regular file. Only debris of this shape
   *  is in the one-press tier (Review finding 2); any other small non-git folder may be someone's. */
  interruptedCreate?: boolean
  /** Branch is an ancestor of the source repo's default branch. `undefined` = could not tell. */
  merged?: boolean
  /** Not an ancestor, but `git cherry <default> <branch>` lists no commit whose patch is missing
   *  from the default branch: it was merged by squash or rebase. A LABEL ONLY (G5): the class stays
   *  `unmerged`, so nothing about removal changes. */
  mergedByPatch?: boolean
  /** The provenance record, if `worktree-provenance.json` has one for this path. */
  provenance?: { sourceRepo: string; createdAt: number; branch: string }
  /** The source repo still exists on disk. */
  sourceRepoExists: boolean
  /** `sessions.json` has a session in this directory carrying a `terminalId`. */
  liveTerminalId?: string
  /** `dangerousRemovalReason(path, sourceRepo)` — reused untouched from `worktree.ts`. */
  guardReason: string | null
  /** Other checkouts inside it (`checkoutInside`), which an automatic removal refuses. It reads every folder, so
   *  it is only asked for the overview, with the sizes; the removal always asks. */
  inside?: Nesting
}

export interface ReapEntry {
  path: string
  cls: ReapClass
  sizeBytes: number
  branch?: string
  sourceRepo?: string
  /** True when this entry is in the automatic tier. */
  auto: boolean
  /** Why it is not in the automatic tier — shown verbatim in the Settings list. */
  reason: string
  /** Source repo for grouping: provenance, else the `.git` pointer. */
  repo?: string
  live: boolean
  uncommitted?: number
  /** Every uncommitted file is a copy of one that exists elsewhere (or a node_modules link). */
  uncommittedIsNonWork?: boolean
  /** Its unsaved work was rescued to this directory and has not changed since. */
  rescuedTo?: string
  unsavedCommits?: number
  submoduleCommits?: SubmoduleCommits[]
  /** Git answered every unsaved-work question. */
  unsavedKnown: boolean
  /** Manual removal needs the second confirmation: unsaved work, git could not tell, or git does
   *  not vouch for it as a worktree so it is deleted as a plain directory. */
  needsUnsavedConfirm: boolean
  /** Git does not vouch for it as a worktree of an existing repo: manual removal deletes the
   *  directory without git. */
  removedWithoutGit: boolean
  /** Set when the automatic rule WOULD take this directory; the sentence says why. Report only. */
  wouldRemove?: string
  /** Merged by squash or rebase (every patch is in the default branch). Label only. */
  mergedByPatch?: boolean
  backfilled?: boolean
  /** Why no removal is possible, whatever is confirmed: another checkout is inside it. */
  blocked?: string
  /** Why it could not be checked for another checkout. A person can confirm the removal. */
  unchecked?: string
  /** Checkouts inside it that hold nothing of their own. A person can confirm that they go too. */
  checkouts?: string[]
  /** Checkouts in `node_modules` with uncommitted changes, which a person can confirm as well. */
  changedCheckouts?: string[]
}

export interface ReapPlan {
  entries: ReapEntry[]
  /** The automatic tier, split out because it is what the one button acts on. */
  auto: ReapEntry[]
  asks: ReapEntry[]
  totalBytes: number
  autoBytes: number
  /** Set when sizes were not collected, so the UI does not render "0 GB" as a fact. */
  sizesOmitted: boolean
  /** Entries the automatic rule would remove. Nothing acts on this list in stage 1. */
  wouldRemove: ReapEntry[]
  /** The last report-only check a trigger ran, from `worktree-auto-check.json`. */
  lastCheck?: AutoCheckRecord
  /** Files (not directories) sitting in the worktree root: agent run logs, `.DS_Store`. Listed so
   *  they are visible; they are not worktrees and nothing here removes them (G7). */
  strayFiles?: StrayFile[]
}

export interface StrayFile { path: string; sizeBytes: number; modifiedAt: number }

/** Every non-directory entry directly in the worktree root. Never throws. */
export async function strayFiles(): Promise<StrayFile[]> {
  const root = worktreeRoot()
  let names: string[]
  try {
    names = (await readdir(root, { withFileTypes: true })).filter((d) => !d.isDirectory()).map((d) => d.name)
  } catch {
    return []
  }
  const out: StrayFile[] = []
  for (const name of names.sort()) {
    try {
      const st = await lstat(join(root, name))
      out.push({ path: join(root, name), sizeBytes: st.size, modifiedAt: st.mtimeMs })
    } catch { /* gone since the listing */ }
  }
  return out
}

export interface AutoCheckRecord {
  trigger: string
  at: number
  entries: Array<{ path: string; reason: string }>
}

/** THE CLASSIFIER. Pure, and the order of these rules is the policy.
 *
 *  Precedence matters more than the individual rules and is worth stating outright:
 *
 *  1. `live-claimed` first, so nothing below can ever out-argue an open lane.
 *  2. `debris` next — the ONE class that is not a git question. Size and provenance separate an
 *     interrupted create from a real worktree that broke, and neither test needs the source repo,
 *     so an 8 KB husk stays an automatic removal even when its repo is also gone.
 *  3. `dead-source-repo`, because every rule after it asks git something that needs the source
 *     repo to exist — answering those with "no" would call a dead directory unmerged and be
 *     wrong twice.
 *  4. `corrupt` for what is left that git cannot read: a real worktree that broke.
 *  5. `unattributed` before any merge-based class, because attribution is the GATE on the
 *     automatic tier. A merged, clean, unattributable directory is an ask, not an auto — the
 *     codebase's own stated rule is that the reaper removes only what it can prove it made. */
export function classify(f: WorktreeFacts): ReapClass {
  if (f.liveTerminalId) return 'live-claimed'
  // Debris is tested BEFORE the dead-repo rule, and only because it is not a git question.
  // A directory that is git-invalid, unregistered, unattributed AND under a couple of megabytes
  // is an interrupted `worktree add` whatever its `.git` pointer names — the audit's phrase is
  // "zero risk, zero value in asking". Ordering it after the dead-repo rule turned
  // `.tmpIBNq7t-d96ee0` (8 KB, one stray file) into something a human has to adjudicate, which
  // is the opposite of the point.
  const inert = !f.gitValid && !f.sizeUnknown && f.sizeBytes <= DEBRIS_MAX_BYTES && !f.provenance && !f.registered
  if (inert) return 'debris'
  if (!f.sourceRepoExists) return 'dead-source-repo'
  if (!f.gitValid) return 'corrupt'
  if (!f.provenance) return 'unattributed'
  // `merged === undefined` means git could not answer. An unknown is not a "no" — but it is
  // certainly not grounds to delete, and `unmerged` is the class whose whole meaning is "ask a
  // human", which is the right destination for a question we could not answer.
  if (f.merged !== true) return 'unmerged'
  return f.dirty ? 'merged-dirty' : 'merged-clean'
}

/** One sentence per class, written here so the Settings list and any log line say the same
 *  thing. The auto tier's sentences describe what WILL happen; the asks describe what is
 *  blocking. */
function describe(cls: ReapClass, f: WorktreeFacts): string {
  switch (cls) {
    case 'live-claimed': return `A lane is open here (${f.liveTerminalId}).`
    case 'merged-clean': return f.uncommittedCount === undefined
      ? 'Merged, but git could not say whether it has uncommitted files — select it to remove it, with confirmation.'
      : f.unsavedCommits === undefined
        ? 'Merged, but git could not say whether it has commits that exist only here — select it to remove it, with confirmation.'
        : f.submoduleCommits === null
          ? 'Merged, but git could not say whether its submodules have commits that are on no remote — select it to remove it, with confirmation.'
          : f.submoduleCommits?.length
            ? `Merged, but it has ${submoduleCommitsText(f.submoduleCommits)}, and removing it deletes them — select it to remove it, with confirmation.`
            : f.inside?.kind === 'spare'
              ? `Merged, but it contains ${checkoutsText(f.inside.paths, f.inside.changed)}, and removing it deletes ${f.inside.paths.length + (f.inside.changed?.length ?? 0) === 1 ? 'it' : 'them'} — select it to remove it, with confirmation.`
              : f.inside?.kind === 'unknown'
                ? 'Merged, but Operator could not check it for another checkout — select it to remove it, with confirmation.'
                : 'Merged and clean — safe to remove; the branch is kept.'
    case 'merged-dirty': return f.dirtIsNonWork
      ? 'Merged; its only uncommitted files are copies of files that exist elsewhere, or a node_modules link — select it to remove it.'
      : 'Merged, with uncommitted changes — not removed automatically; select it to remove it, with confirmation.'
    case 'unmerged': return f.merged === undefined
      ? `Could not tell whether ${f.branch ?? 'this branch'} is merged.`
      : f.mergedByPatch
        ? `${f.branch ?? 'This branch'} was merged by squash or rebase: every commit's change is already in the default branch. Not removed automatically.`
        : `${f.branch ?? 'This branch'} is not merged into the default branch.`
    case 'unattributed': return 'No provenance record — Operator cannot prove it created this.'
    case 'debris': return f.interruptedCreate
      ? 'Leftover from an interrupted worktree creation.'
      : 'A small folder git does not recognise and Operator has no record of. It may be someone\u2019s; select it to remove it, with confirmation.'
    case 'dead-source-repo': return 'Its source repository no longer exists on disk; git cannot reason about it.'
    case 'corrupt': return 'Not a valid git worktree any more.'
  }
}

/** Which classes the automatic tier contains — and every other condition it also requires.
 *
 *  The guard is checked HERE, not only at removal time, so a directory the guard would refuse
 *  never appears in the plan's auto count. A button that says "Remove 24 safe worktrees" and
 *  then removes 23 is a worse button than one that says 23. */
function isAuto(cls: ReapClass, f: WorktreeFacts): boolean {
  if (f.guardReason) return false
  if (f.liveTerminalId) return false
  if (f.inside && f.inside.kind !== 'clean') return false
  // Only the proved shape. Anything else small and git-less could be a lane's own scratch folder,
  // and goes through Settings selection with the plain-path confirmation (Review finding 2).
  if (cls === 'debris') return !!f.interruptedCreate
  // Merged and clean, and no unsaved work by the user's definition. A merged branch's commits are
  // on the default branch already; the check is here so the tier cannot drift from the rule.
  // A failed `git status` leaves `dirty` false and the count undefined; that is unknown, not clean.
  return cls === 'merged-clean' && !needsUnsavedConfirm(unsavedWorkOf(f))
}

export interface UnsavedWork {
  uncommitted?: number
  unsavedCommits?: number
  submoduleCommits?: SubmoduleCommits[]
  /** Git answered every question. */
  known: boolean
  /** Uncommitted files or unsaved commits exist, in a submodule too. */
  any: boolean
  /** The uncommitted files are all provably not work, so they are not counted in `any`. */
  uncommittedIsNonWork?: boolean
  /** The unsaved work was rescued to this directory and is unchanged since; not counted in `any`. */
  rescuedTo?: string
}

/** WHAT WOULD BE LOST. The user's rule: uncommitted changes, or commits not reachable from another
 *  branch or a remote, count as unsaved. A directory git cannot read is UNKNOWN, never "none".
 *  Commits in a submodule count when no remote has them, also after a rescue, which does not copy them.
 *
 *  Uncommitted files that are PROVABLY not work do not count (`dirtIsNonWork`): a copy of a file
 *  that exists byte for byte somewhere else loses nothing when this directory goes. A TRACKED file
 *  edit always counts, however small; nothing here can prove it is not someone's change. */
export function unsavedWorkOf(f: WorktreeFacts): UnsavedWork {
  if (!f.gitValid) return { known: false, any: false }
  const uncommitted = f.uncommittedCount
  const known = uncommitted !== undefined && f.unsavedCommits !== undefined && f.submoduleCommits !== null
  const inSubmodules = f.submoduleCommits?.length ? f.submoduleCommits : undefined
  const nonWork = !!f.dirtIsNonWork && (uncommitted ?? 0) > 0
  // Rescued and unchanged since: every file and commit that would be lost has a copy under
  // ~/.operator/rescued, so nothing here is the only copy any more.
  const any = !!inSubmodules || !f.rescuedTo && ((nonWork ? 0 : uncommitted ?? (f.dirty ? 1 : 0)) > 0 || (f.unsavedCommits ?? 0) > 0)
  return {
    uncommitted, unsavedCommits: f.unsavedCommits, known, any,
    ...(inSubmodules ? { submoduleCommits: inSubmodules } : {}),
    ...(nonWork ? { uncommittedIsNonWork: true } : {}),
    ...(f.rescuedTo ? { rescuedTo: f.rescuedTo } : {}),
  }
}

/** Manual removal of this directory needs the explicit second confirmation. */
export const needsUnsavedConfirm = (u: UnsavedWork): boolean => u.any || !u.known

/** THE AUTOMATIC RULE, as stage 1 reports it. Pure; `null` = would not remove.
 *
 *  Requires provenance (created or backfilled), no open lane, no guard refusal, a clean tree, no
 *  unsaved commits, and nothing active in it for `AUTO_REMOVE_GRACE_MS`.
 *  Merge state is not a condition: a branch with no unsaved commits has nothing that exists only
 *  here, and the branch is kept either way. */
export function wouldAutoRemove(f: WorktreeFacts, now: number): string | null {
  if (f.liveTerminalId || f.guardReason || !f.provenance || (f.inside && f.inside.kind !== 'clean')) return null
  // Git-orphaned folders are NOT taken (user decision, 2026-09-16): git cannot read them, so their
  // unsaved state is unknown. They are shown for manual removal with the confirmation only.
  if (!f.gitValid || !f.sourceRepoExists) return null
  const u = unsavedWorkOf(f)
  if (!u.known || u.any) return null
  if (f.lastActivityAt === undefined) return null
  const idle = now - f.lastActivityAt
  if (idle < AUTO_REMOVE_GRACE_MS) return null
  return `Clean, no unsaved commits, unused for ${Math.floor(idle / 3_600_000)}h.`
}

/** Build the plan from a fabricated or gathered table. Pure. */
export function reapPlanFrom(facts: readonly WorktreeFacts[], sizesOmitted = false, now = Date.now()): ReapPlan {
  const entries: ReapEntry[] = facts.map((f) => {
    const cls = classify(f)
    const auto = isAuto(cls, f)
    const unsaved = unsavedWorkOf(f)
    return {
      path: f.path,
      cls,
      sizeBytes: f.sizeBytes,
      branch: f.branch ?? f.provenance?.branch,
      sourceRepo: f.provenance?.sourceRepo,
      auto,
      // The guard's own sentence wins when it is the blocker: it is more specific than anything
      // the class could say, and it is the reason a human most needs to see.
      reason: f.guardReason ? `Refused: ${f.guardReason}` : f.inside?.kind === 'nested' ? `Refused: it contains ${f.inside.what}` : describe(cls, f),
      repo: f.provenance?.sourceRepo ?? f.sourceRepoHint,
      live: !!f.liveTerminalId,
      uncommitted: unsaved.uncommitted,
      uncommittedIsNonWork: unsaved.uncommittedIsNonWork,
      rescuedTo: unsaved.rescuedTo,
      unsavedCommits: unsaved.unsavedCommits,
      submoduleCommits: unsaved.submoduleCommits,
      unsavedKnown: unsaved.known,
      needsUnsavedConfirm: entryNeedsConfirm(f),
      removedWithoutGit: !gitRepoFor(f),
      wouldRemove: wouldAutoRemove(f, now) ?? undefined,
      backfilled: f.backfilled,
      ...(f.mergedByPatch ? { mergedByPatch: true } : {}),
      ...(f.inside ? insideWords(f.inside) : {}),
    }
  })
  const auto = entries.filter((e) => e.auto)
  return {
    entries,
    auto,
    asks: entries.filter((e) => !e.auto),
    totalBytes: entries.reduce((n, e) => n + e.sizeBytes, 0),
    autoBytes: auto.reduce((n, e) => n + e.sizeBytes, 0),
    sizesOmitted,
    wouldRemove: entries.filter((e) => e.wouldRemove),
  }
}

export type RemovalDecision =
  | { kind: 'refuse'; why: string }
  | { kind: 'git'; sourceRepo: string }
  | { kind: 'plain' }

/** The repo git can remove this directory through: registered there, readable, repo present.
 *  `removeWorktree` still asks git itself before acting (`gitVouches`); this is the plan's view. */
function gitRepoFor(f: WorktreeFacts): string | undefined {
  const repo = f.provenance?.sourceRepo ?? f.sourceRepoHint
  return repo && f.sourceRepoExists && f.registered && f.gitValid ? repo : undefined
}

/** How a MANUAL removal of this directory proceeds. Pure.
 *
 *  An open lane is never removable, whatever was confirmed. A directory git vouches for is removed
 *  through git, and needs the confirmation only when it has unsaved work (or git could not tell).
 *  Anything else — the repo is gone, git does not list it, its `.git` is broken, it is its own repo —
 *  is deleted as a plain directory, and ALWAYS needs the confirmation: nothing can say what it
 *  holds. Both paths end in the trash. */
export function removalDecision(f: WorktreeFacts, unsavedConfirmed: boolean): RemovalDecision {
  if (f.liveTerminalId) return { kind: 'refuse', why: `A lane is open in it (${f.liveTerminalId}).` }
  if (f.guardReason) return { kind: 'refuse', why: f.guardReason }
  const repo = gitRepoFor(f)
  if (!unsavedConfirmed && entryNeedsConfirm(f)) {
    return {
      kind: 'refuse',
      why: repo
        ? 'It has unsaved work, or git could not tell, and removing it was not confirmed.'
        : 'Git does not vouch for it as a worktree, so it would be deleted as a plain directory, and that was not confirmed.',
    }
  }
  return repo ? { kind: 'git', sourceRepo: repo } : { kind: 'plain' }
}

const entryNeedsConfirm = (f: WorktreeFacts): boolean => needsUnsavedConfirm(unsavedWorkOf(f)) || f.inside?.kind === 'unknown' || f.inside?.kind === 'spare' || !gitRepoFor(f)

// ── gathering the facts ──────────────────────────────────────────────────────────────────────

/** Every git call in this module only READS (`readOnly`), so none takes the `index.lock` that could fail a
 *  live lane's own `git commit` when a report-only check runs on a lane exit or a task done (Review L5). */
const git = async (cwd: string, asked: string[]): Promise<string | null> => {
  try {
    const { args, env } = readOnly(asked)
    const { stdout } = await execFileAsync('git', args, { cwd, maxBuffer: 8 * 1024 * 1024, env })
    return stdout.trim()
  } catch {
    return null
  }
}

/** Same as `git`, but returns stdout UNTRIMMED: `-z` output starts with a status column that may be
 *  a space, and trimming it would corrupt the first entry. */
const gitRaw = async (cwd: string, asked: string[]): Promise<string | null> => {
  try {
    const { args, env } = readOnly(asked)
    const { stdout } = await execFileAsync('git', args, { cwd, maxBuffer: 32 * 1024 * 1024, env })
    return stdout
  } catch {
    return null
  }
}

/** For the commands that look at the files of a worktree: null as well when a repository inside it must not
 *  be read (`plainInside`). */
const gitFiles = (path: string, args: string[]): Promise<string | null> => plainInside(path, { noLimit: true }).then(() => gitRaw(path, args), () => null)

// ── provably non-work dirt (G2 in dev/results/worktree-cleanup-audit-2026-09-25.md) ─────────────
//
// The audit found 22 merged directories (10.5 GB) that the unsaved-work step blocked although none
// held work: brief and result files copied into a worktree byte for byte from the main checkout,
// and old `node_modules` symlinks that `.gitignore`'s `node_modules/` does not match. Only these
// two shapes are excused, because each can be PROVED to lose nothing. A tracked-file edit is never
// excused, however trivial it looks (the audit's one-line CLAUDE.md vault edit stays unsaved).

/** One entry of `git status --porcelain=v1 -z --untracked-files=all`. */
export interface StatusEntry { xy: string; path: string }

/** Parse `-z` porcelain v1. A rename or copy carries its source path as the NEXT field, which is
 *  consumed so it is not read as an entry of its own. Pure. */
export function parseStatusZ(out: string): StatusEntry[] {
  const fields = out.split('\0')
  const entries: StatusEntry[] = []
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i]
    if (f.length < 4) continue
    const xy = f.slice(0, 2)
    entries.push({ xy, path: f.slice(3) })
    if (xy[0] === 'R' || xy[0] === 'C') i++
  }
  return entries
}

/** What is known about one untracked path, for the pure decision below. */
export interface NonWorkProbe {
  /** A symlink (at the worktree root, for `node_modules`). */
  symlink: boolean
  /** Byte-identical to the same path in the source checkout's working tree. */
  sameAsSource: boolean
  /** Byte-identical to the same path on the source repo's default branch. */
  sameAsDefault: boolean
}

/** THE RULE, pure. Only an UNTRACKED entry can be non-work, and only as one of two proved shapes. */
export function isProvablyNonWork(e: StatusEntry, probe: NonWorkProbe | undefined): boolean {
  if (e.xy !== '??' || !probe) return false
  if (e.path === 'node_modules' && probe.symlink) return true
  if (probe.symlink) return false
  return probe.sameAsSource || probe.sameAsDefault
}

/** Past this many untracked files the question is not worth the I/O, and the answer is "work". */
const NON_WORK_MAX_FILES = 5000

async function sameBytes(a: string, b: string): Promise<boolean> {
  try {
    const [sa, sb] = await Promise.all([lstat(a), lstat(b)])
    if (!sa.isFile() || !sb.isFile() || sa.size !== sb.size) return false
    const [ba, bb] = await Promise.all([readFile(a), readFile(b)])
    return ba.equals(bb)
  } catch {
    return false
  }
}

/** Is every uncommitted entry in `path` provably not work? `false` on any doubt. Never throws. */
export async function dirtIsNonWork(path: string, sourceRepo: string | undefined): Promise<boolean> {
  if (!sourceRepo || !existsSync(sourceRepo)) return false
  const out = await gitFiles(path, [...unsavedStatus('all'), '-z'])
  if (out == null) return false
  const entries = parseStatusZ(out)
  if (!entries.length || entries.length > NON_WORK_MAX_FILES) return false
  if (entries.some((e) => e.xy !== '??')) return false
  const probes = new Map<string, NonWorkProbe>()
  const needDefault: string[] = []
  for (const e of entries) {
    let symlink = false
    try { symlink = (await lstat(join(path, e.path))).isSymbolicLink() } catch { return false }
    const sameAsSource = !symlink && await sameBytes(join(path, e.path), join(sourceRepo, e.path))
    probes.set(e.path, { symlink, sameAsSource, sameAsDefault: false })
    if (!symlink && !sameAsSource) needDefault.push(e.path)
  }
  if (needDefault.length) {
    // Blob ids on the default branch, and the files' own ids hashed WITHOUT filters, so equal ids
    // mean equal bytes. Batched so a long list does not hit the argument limit.
    const base = await defaultBranchOf(sourceRepo)
    if (!base) return false
    for (let i = 0; i < needDefault.length; i += 200) {
      const batch = needDefault.slice(i, i + 200)
      const tree = await gitRaw(sourceRepo, ['ls-tree', '-z', base, '--', ...batch])
      const hashed = await git(path, ['hash-object', '--no-filters', '--', ...batch])
      if (tree == null || hashed == null) return false
      const onDefault = new Map<string, string>()
      for (const rec of tree.split('\0')) {
        const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(rec)
        if (m) onDefault.set(m[2], m[1])
      }
      const ids = hashed.split('\n')
      batch.forEach((p, j) => { if (onDefault.get(p) === ids[j]) probes.get(p)!.sameAsDefault = true })
    }
  }
  return entries.every((e) => isProvablyNonWork(e, probes.get(e.path)))
}

/** `du -sk` over the worktree root's children in ONE call.
 *
 *  Per-directory `du` across 107 trees of `node_modules` is a full stat walk each time; one call
 *  is the same work once. Skipped entirely by the boot and quit sweeps — the auto tier's decision
 *  does not depend on size, only its presentation does, and quit must not wait on a 34 GB stat
 *  walk. */
async function duOf(paths: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (!paths.length) return out
  // `du` exits non-zero when any one path is unreadable but still prints the rest.
  const stdout = await execFileAsync('du', ['-sk', ...paths], { maxBuffer: 8 * 1024 * 1024 })
    .then((r) => r.stdout, (e: { stdout?: string }) => e.stdout ?? '')
  for (const line of stdout.split('\n')) {
    const m = /^(\d+)\s+(.*)$/.exec(line.trim())
    if (m) out.set(m[2], Number(m[1]) * 1024)
  }
  return out
}

export interface SizeCacheEntry { bytes: number; mtimeMs: number }

/** Which directories need a fresh `du`. Pure. A directory's own mtime changes when an entry
 *  directly inside it is added, removed or renamed, not when a deep file grows, so the cache can
 *  under-report a checkout whose `node_modules` grew; `refresh` re-measures everything. */
export function staleSizePaths(
  cache: Readonly<Record<string, SizeCacheEntry>>,
  mtimes: ReadonlyMap<string, number>,
  refresh: boolean,
): string[] {
  return [...mtimes].filter(([p, m]) => refresh || cache[p]?.mtimeMs !== m).map(([p]) => p)
}

/** Sizes for the worktree root's children, measuring only what the cache cannot answer. */
async function sizesOf(paths: readonly string[], refresh: boolean): Promise<Map<string, number>> {
  let cache: Record<string, SizeCacheEntry> = {}
  try { cache = JSON.parse(await readFile(sizesFile(), 'utf8')) as Record<string, SizeCacheEntry> } catch { /* none yet */ }
  const mtimes = new Map<string, number>()
  await Promise.all(paths.map(async (p) => {
    try { mtimes.set(p, (await stat(p)).mtimeMs) } catch { /* gone */ }
  }))
  const stale = staleSizePaths(cache, mtimes, refresh)
  const measured = await duOf(stale).catch(() => new Map<string, number>())
  const next: Record<string, SizeCacheEntry> = {}
  const out = new Map<string, number>()
  for (const [p, m] of mtimes) {
    const bytes = measured.get(p) ?? (stale.includes(p) ? undefined : cache[p]?.bytes)
    if (bytes === undefined) continue
    next[p] = { bytes, mtimeMs: m }
    out.set(p, bytes)
  }
  if (stale.length) {
    try {
      await mkdir(operatorDir(), { recursive: true })
      await writeFile(sizesFile(), JSON.stringify(next), 'utf8')
    } catch { /* the cache is an optimisation */ }
  }
  return out
}

/** The source repo a worktree points at, read from its OWN `.git` file.
 *
 *  A linked worktree's `.git` is not a directory — it is a one-line file:
 *
 *      gitdir: /Users/j/Developer/repo/.git/worktrees/repo-abc123
 *
 *  This is the ONLY way to name the source repo of a directory that has no provenance record,
 *  and without it the `dead-source-repo` class is unreachable for exactly the directories it was
 *  written for. The audit's four `uwazi_2026-*` dirs (471 MB, source repo deleted) have no
 *  provenance — they predate the current scheme — so a provenance-only lookup classified them as
 *  merely `corrupt`, which is both wrong and, worse, wrong in a way that hides the one case the
 *  audit says a human must decide.
 *
 *  Pure, so the parse is testable without a filesystem. */
export function sourceRepoFromGitFile(contents: string): string | undefined {
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(contents)
  if (!m) return undefined
  // `<repo>/.git/worktrees/<name>` → `<repo>`. Anything else is not a linked worktree pointer.
  const at = m[1].indexOf('/.git/worktrees/')
  return at > 0 ? m[1].slice(0, at) : undefined
}

// ── provenance backfill ──────────────────────────────────────────────────────────────────────
//
// The audit found 34 directories (13.8 GB) in `unattributed` only because they predate
// `worktree-provenance.json`. Most were registered and merged. The backfill writes a record for a
// directory only when git itself vouches for the pairing, from both ends:
//   1. the source repo's `git worktree list` names the directory;
//   2. the directory's `.git` FILE names an admin entry that is a direct child of that repo's
//      `<common-dir>/worktrees`;
//   3. that admin entry's `gitdir` file points back at the directory's `.git`.
// Step 3 is what a copied `.git` file cannot fake. Anything that fails a step stays unattributed.

export interface WorktreeListing { path: string; branch?: string }

/** `git worktree list --porcelain` → path and branch per entry. Pure. */
export function parseWorktreeList(porcelain: string): WorktreeListing[] {
  const out: WorktreeListing[] = []
  for (const block of porcelain.split(/\n\s*\n/)) {
    const path = /^worktree (.+)$/m.exec(block)?.[1]?.trim()
    if (!path) continue
    const ref = /^branch (.+)$/m.exec(block)?.[1]?.trim()
    out.push({ path, branch: ref?.replace(/^refs\/heads\//, '') })
  }
  return out
}

/** The records to append for one source repo. Pure given `read` and `createdAtOf`.
 *
 *  `worktreeRootPath` is compared against git's paths, which git resolves (`/private/var/…`).
 *  `recordRoot` is the form written to the record, which must be the form `createWorktree` writes
 *  and `gatherFacts` looks up (`join(operatorDir(), 'worktrees', name)`), or the record never
 *  matches its directory. */
export function backfillRecords(
  input: { sourceRepo: string; worktreesDir: string; listed: readonly WorktreeListing[] },
  known: ReadonlySet<string>,
  worktreeRootPath: string,
  read: FileReader,
  createdAtOf: (path: string) => number,
  recordRoot = worktreeRootPath,
): Provenance[] {
  const out: Provenance[] = []
  for (const l of input.listed) {
    if (dirname(resolvePath(l.path)) !== resolvePath(worktreeRootPath)) continue
    const path = join(recordRoot, basename(l.path))
    if (known.has(path)) continue
    if (!provePairing(l.path, input.worktreesDir, read)) continue
    out.push({ path, createdAt: createdAtOf(l.path), createdBy: 'backfill', sourceRepo: input.sourceRepo, branch: l.branch ?? '' })
  }
  return out
}

/** Boot: write provenance for pre-provenance worktrees that git can pair with a known project.
 *  Never throws. Returns how many records were written. */
export async function backfillProvenanceAtBoot(): Promise<number> {
  try {
    const recordRoot = worktreeRoot()
    let root: string
    try { root = realpathSync(recordRoot) } catch { return 0 }
    const known = new Set((await loadProvenance()).keys())
    const projects = (await loadProjects()) as Array<{ path?: unknown }>
    const seen = new Set<string>()
    const records: Provenance[] = []
    for (const p of projects) {
      if (typeof p?.path !== 'string' || !existsSync(p.path)) continue
      const common = await git(p.path, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
      if (!common || basename(common) !== '.git') continue
      const sourceRepo = dirname(common)
      if (seen.has(sourceRepo)) continue
      seen.add(sourceRepo)
      const list = await git(sourceRepo, ['worktree', 'list', '--porcelain'])
      if (list == null) continue
      records.push(...backfillRecords(
        { sourceRepo, worktreesDir: join(common, 'worktrees'), listed: parseWorktreeList(list) },
        known, root, regularFile,
        (path) => { try { const st = statSync(path); return Math.round(st.birthtimeMs || st.mtimeMs) } catch { return Date.now() } },
        recordRoot,
      ))
    }
    for (const r of records) known.add(r.path)
    await appendProvenance(records)
    if (records.length) console.error(`[reap] boot: backfilled provenance for ${records.length} worktree(s)`)
    return records.length
  } catch (e) {
    console.error('[reap] provenance backfill failed:', e)
    return 0
  }
}

interface ProvenanceRecord { path: string; createdAt: number; sourceRepo: string; branch: string; createdBy?: string }

async function loadProvenance(): Promise<Map<string, ProvenanceRecord>> {
  const out = new Map<string, ProvenanceRecord>()
  try {
    const raw = JSON.parse(await readFile(provenanceFile(), 'utf8')) as ProvenanceRecord[]
    // LAST entry wins: a reattached worktree appends a second record for the same path, and the
    // newer one names the branch it actually came back on.
    for (const r of Array.isArray(raw) ? raw : []) {
      if (r && typeof r.path === 'string') out.set(r.path, r)
    }
  } catch { /* absent or corrupt = nothing is attributable, which the classifier handles */ }
  return out
}

/** Is a `sessions.json` claim on `cwd` still backed by a running pty? `true` when main's pty table
 *  has one in that directory, and ALSO when the table is not known in this process (the
 *  `--mcp-serve` process, or before `setLivePtyCwds`): an unverifiable claim is kept, never dropped.
 *
 *  G6 in dev/results/worktree-cleanup-audit-2026-09-25.md: a `terminalId` in `sessions.json` was
 *  trusted on its own, and terminal ids restart every app run, so a claim written by a previous run
 *  (`operator-db3d00`, claimed by `t20` since 2026-09-11) could never clear and blocked forever. */
function claimIsLive(cwd: string, appPid?: unknown): boolean {
  // WRITTEN BY ANOTHER OPERATOR THAT IS STILL RUNNING (Review finding 3): a second instance on the
  // same ~/.operator cannot see that one's ptys, so its claims are kept rather than judged against a
  // table they were never in. Only a claim whose writer is gone, or is this process, is tested here.
  if (typeof appPid === 'number' && appPid !== process.pid && isPidAlive(appPid)) return true
  const cwds = livePtyCwds?.()
  return !cwds || !!ptyClaimOn(cwd, cwds)
}

/** Stamp `appPid` on every `sessions.json` record whose terminal is one of THIS process's live ptys,
 *  so another Operator on the same store can tell a live instance's claim from a dead one's
 *  (`leases.ts` records `appPid` for the same reason). Records it does not own keep whatever they
 *  carry. Pure. */
export function stampSessionClaims(records: readonly unknown[], ownLiveTerminalIds: ReadonlySet<string>, pid: number): unknown[] {
  return records.map((s) => {
    const r = s as { terminalId?: unknown } | null
    return r && typeof r.terminalId === 'string' && ownLiveTerminalIds.has(r.terminalId) ? { ...r, appPid: pid } : s
  })
}

/** A `sessions.json` row for a lane suspended while idle: it keeps its worktree. */
export function isIdleSuspended(r: { idleSuspendedAt?: unknown } | null | undefined): boolean {
  return typeof r?.idleSuspendedAt === 'string' && r.idleSuspendedAt.length > 0
}

/** Directories with a live lane in them: a `sessions.json` claim that main's pty table backs.
 *
 *  Where the pty table is known (main), a claim with no pty in its directory is stale and dropped.
 *  Where it is not, this stays what it was: "sessions.json said so as of its last write", a FLOOR
 *  on what is live — the safe direction to be wrong in. Per-pid `lsof` is never the answer here
 *  (TCC prompt). */
async function liveClaims(): Promise<{ claims: Map<string, string>; lastActive: Map<string, number> }> {
  const claims = new Map<string, string>()
  const lastActive = new Map<string, number>()
  try {
    const raw = JSON.parse(await readFile(join(operatorDir(), 'sessions.json'), 'utf8')) as unknown[]
    for (const s of Array.isArray(raw) ? raw : []) {
      const r = s as { cwd?: unknown; terminalId?: unknown; lastActiveAt?: unknown; appPid?: unknown; idleSuspendedAt?: unknown }
      if (typeof r?.cwd !== 'string') continue
      if (typeof r.terminalId === 'string' && r.terminalId && claimIsLive(r.cwd, r.appPid)) claims.set(r.cwd, r.terminalId)
      // A LANE SUSPENDED WHILE IDLE has no pty and is still open: its CLI was ended to free memory
      // and comes back with `--resume` in this directory (src/renderer/lib/idle-suspend.ts). A
      // claim, with no pty to back it, for as long as the row says so.
      else if (isIdleSuspended(r)) claims.set(r.cwd, 'suspended')
      const at = typeof r.lastActiveAt === 'string' ? Date.parse(r.lastActiveAt) : NaN
      if (!Number.isNaN(at)) lastActive.set(r.cwd, Math.max(at, lastActive.get(r.cwd) ?? 0))
    }
  } catch { /* no roster = nothing claimed */ }
  return { claims, lastActive }
}

/** Read the disk and answer the classifier's questions for every worktree directory.
 *
 *  Never throws: this runs at boot and on quit, and a reaper that can throw is a launch or a quit
 *  that can hang. Every probe that fails answers in the direction of "do not touch". */
export async function gatherFacts(opts: { withSizes?: boolean; refreshSizes?: boolean; only?: readonly string[] } = {}): Promise<WorktreeFacts[]> {
  const root = worktreeRoot()
  const only = opts.only ? new Set(opts.only) : null
  let names: string[]
  try {
    names = (await readdir(root, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && d.name !== TRASH_DIR_NAME)
      .map((d) => d.name)
      // One lane's own directory, for `worktree_done`: asking git about every worktree on disk to
      // answer a question about one would make the tool call take seconds.
      .filter((name) => !only || only.has(join(root, name)))
  } catch {
    return []
  }
  const [provenance, { claims, lastActive }, sizes, rescues] = await Promise.all([
    loadProvenance(),
    liveClaims(),
    opts.withSizes ? sizesOf(names.map((n) => join(root, n)), !!opts.refreshSizes) : Promise.resolve(new Map<string, number>()),
    loadRescues(),
  ])

  // One `git branch --merged` per SOURCE REPO, not per worktree: 107 directories share a handful
  // of repos, and the merged set is a property of the repo.
  const mergedCache = new Map<string, Set<string> | null>()
  const registeredCache = new Map<string, Set<string> | null>()
  const defaultCache = new Map<string, string | null>()

  const facts = await Promise.all(names.map(async (name): Promise<WorktreeFacts> => {
    const path = join(root, name)
    const prov = provenance.get(path)
    // Provenance first (it is the attribution record), then the directory's own `.git` pointer.
    // The second is not attribution — it does not make a directory removable — but it is what
    // makes `dead-source-repo` reachable for the directories that have no provenance at all.
    const marker = await readFile(join(path, '.git'), 'utf8').catch(() => undefined)
    const pointedAt = marker ? sourceRepoFromGitFile(marker) : undefined
    const adminEntry = marker ? gitdirFromGitFile(marker, path) : undefined
    const sourceRepo = prov?.sourceRepo ?? pointedAt
    const sourceRepoExists = sourceRepo ? existsSync(sourceRepo) : true

    const head = await git(path, ['rev-parse', 'HEAD'])
    const gitValid = head != null
    const branch = gitValid ? (await git(path, ['rev-parse', '--abbrev-ref', 'HEAD'])) ?? undefined : undefined
    const status = gitValid ? await gitFiles(path, unsavedStatus()) : null
    const submoduleCommits = gitValid ? await unpushedInSubmodules(adminEntry ?? join(path, '.git')).catch(() => null) : null
    let unsavedCommits: number | undefined
    let headAt: number | undefined
    if (gitValid) {
      // Commits on HEAD that no OTHER local branch and no remote-tracking branch contains. The
      // exclusion names this worktree's own branch, which otherwise contains every commit on HEAD.
      // The pattern is WITHOUT `refs/heads/`: `--branches` matches excludes relative to it, and the
      // prefixed form silently excludes nothing, which reads every commit as saved (checked
      // against git 2.54, 2026-09-16).
      const exclude = branch && branch !== 'HEAD' ? [`--exclude=${branch}`] : []
      // Without the branch's name nothing is excluded and every commit reads as saved: unknown instead.
      const count = branch === undefined ? null : await git(path, ['rev-list', '--count', 'HEAD', '--not', ...exclude, '--branches', '--remotes'])
      unsavedCommits = count != null && /^\d+$/.test(count) ? Number(count) : undefined
      const ct = await git(path, ['log', '-1', '--format=%ct', 'HEAD'])
      headAt = ct && /^\d+$/.test(ct) ? Number(ct) * 1000 : undefined
    }

    let merged: boolean | undefined
    let mergedByPatch = false
    let registered = false
    if (sourceRepo && sourceRepoExists) {
      if (!registeredCache.has(sourceRepo)) registeredCache.set(sourceRepo, await registeredPaths(sourceRepo))
      registered = registeredCache.get(sourceRepo)?.has(path) ?? false
      if (gitValid) {
        if (!mergedCache.has(sourceRepo)) mergedCache.set(sourceRepo, await mergedBranches(sourceRepo))
        const mergedSet = mergedCache.get(sourceRepo)
        merged = mergedSet && branch ? mergedSet.has(branch) : undefined
        if (merged === false && branch && branch !== 'HEAD') {
          if (!defaultCache.has(sourceRepo)) defaultCache.set(sourceRepo, await defaultBranchOf(sourceRepo))
          mergedByPatch = await allPatchesIn(sourceRepo, defaultCache.get(sourceRepo) ?? null, branch)
        }
      }
    }

    // Only asked of a dirty tree: a clean one has nothing to excuse.
    const nonWork = gitValid && status ? await dirtIsNonWork(path, sourceRepoExists ? sourceRepo : undefined) : false
    const rescuedTo = gitValid ? await rescuedNow(path, branch, rescues) : undefined

    const activity = [prov?.createdAt, headAt, lastActive.get(path)].filter((n): n is number => typeof n === 'number')
    return {
      path,
      sizeBytes: sizes.get(path) ?? 0,
      gitValid,
      branch,
      dirty: !!status,
      uncommittedCount: status == null ? undefined : status.split('\n').filter(Boolean).length,
      dirtIsNonWork: nonWork || undefined,
      rescuedTo,
      unsavedCommits,
      submoduleCommits,
      sourceRepoHint: sourceRepo,
      orphaned: !!(sourceRepo && sourceRepoExists && adminEntry && !registered && !existsSync(adminEntry)),
      lastActivityAt: activity.length ? Math.max(...activity) : undefined,
      backfilled: prov?.createdBy === 'backfill',
      registered,
      merged,
      mergedByPatch: mergedByPatch || undefined,
      provenance: prov ? { sourceRepo: prov.sourceRepo, createdAt: prov.createdAt, branch: prov.branch } : undefined,
      sourceRepoExists,
      liveTerminalId: claims.get(path),
      // REUSED UNTOUCHED from worktree.ts. It is the one piece of this system the audit calls
      // already solid, and the plan asks it the same question the removal will ask.
      guardReason: dangerousRemovalReason(path, sourceRepo),
      ...(opts.withSizes ? { inside: await checkoutInside(path, registered ? sourceRepo : undefined) } : {}),
    }
  }))

  // DEBRIS NEEDS A REAL SIZE. Measure just the candidates the size question decides (git-invalid,
  // unattributed, unregistered) when sizes were not collected, or when the full `du` missed one.
  // A size that still cannot be read stays unknown, and `classify` then never calls it debris.
  for (const f of facts) {
    if (!f.gitValid && !f.provenance && !f.registered) f.interruptedCreate = await hasInterruptedCreateShape(f.path)
  }
  const candidates = facts.filter((f) => !sizes.has(f.path) && !f.gitValid && !f.provenance && !f.registered)
  const measured = await duOf(candidates.map((f) => f.path)).catch(() => new Map<string, number>())
  for (const f of facts) {
    const bytes = sizes.get(f.path) ?? measured.get(f.path)
    if (bytes === undefined) f.sizeUnknown = true
    else f.sizeBytes = bytes
  }
  return facts
}

/** `.git` is a regular file naming an admin entry that does not exist, and besides it there is at
 *  most one entry, a regular file. That is what `git worktree add` leaves when it is interrupted
 *  (`.tmpIBNq7t-d96ee0`: a pointer and one stray file). Never throws; any doubt answers false. */
export async function hasInterruptedCreateShape(path: string): Promise<boolean> {
  try {
    const entries = await readdir(path, { withFileTypes: true })
    const dotGit = entries.find((e) => e.name === '.git')
    if (!dotGit?.isFile()) return false
    const admin = gitdirFromGitFile(await readFile(join(path, '.git'), 'utf8'), path)
    if (!admin || existsSync(admin)) return false
    const rest = entries.filter((e) => e.name !== '.git')
    return rest.length <= 1 && rest.every((e) => e.isFile())
  } catch {
    return false
  }
}

/** THE HOME OVERVIEW'S FIRST PAINT. Every folder under the worktree root with its source repo, whether
 *  that repo still exists, whether a lane claims it, and its last CACHED size.
 *
 *  No git and no `du`, so it answers in milliseconds for 55 folders: two JSON files, one `readdir`,
 *  one small `.git` file read and one `existsSync` per folder. The cached sizes are not re-checked
 *  against mtime here (that is a `stat` per folder and belongs to the full plan). The overview says
 *  a size came from the cache until the full plan replaces it. Never throws. */
export async function quickWorktreeList(): Promise<WorktreeQuickEntry[]> {
  const root = worktreeRoot()
  let names: string[]
  try {
    names = (await readdir(root, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && d.name !== TRASH_DIR_NAME)
      .map((d) => d.name)
  } catch {
    return []
  }
  let cache: Record<string, SizeCacheEntry> = {}
  const [provenance, { claims }] = await Promise.all([
    loadProvenance(),
    liveClaims(),
    readFile(sizesFile(), 'utf8').then((raw) => { cache = JSON.parse(raw) as Record<string, SizeCacheEntry> }, () => undefined).catch(() => undefined),
  ])
  return Promise.all(names.map(async (name): Promise<WorktreeQuickEntry> => {
    const path = join(root, name)
    const marker = await readFile(join(path, '.git'), 'utf8').catch(() => undefined)
    const repo = provenance.get(path)?.sourceRepo ?? (marker ? sourceRepoFromGitFile(marker) : undefined)
    const bytes = cache[path]?.bytes
    return {
      path,
      repo,
      repoExists: repo ? existsSync(repo) : true,
      live: claims.has(path),
      cachedBytes: typeof bytes === 'number' ? bytes : undefined,
    }
  }))
}

/** Branch names already merged into the repo's default branch. `null` when git could not say,
 *  which the classifier reads as "ask a human" rather than as "not merged". */
async function mergedBranches(repo: string): Promise<Set<string> | null> {
  const base = await defaultBranchOf(repo)
  if (!base) return null
  const out = await git(repo, ['branch', '--merged', base, '--format=%(refname:short)'])
  if (out == null) return null
  return new Set(out.split('\n').map((s) => s.trim()).filter(Boolean))
}

/** `git cherry <base> <branch>` names no commit with a `+`: every commit on the branch has an
 *  equivalent patch in `base`. `false` on any doubt, including git failing. */
async function allPatchesIn(repo: string, base: string | null, branch: string): Promise<boolean> {
  if (!base) return false
  const out = await git(repo, ['cherry', base, branch])
  if (out == null) return false
  return !out.split('\n').some((l) => l.startsWith('+'))
}

async function defaultBranchOf(repo: string): Promise<string | null> {
  const named = (await git(repo, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']))?.split('/').pop()
  for (const name of [named, 'main', 'master'].filter((n): n is string => !!n)) {
    if (await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]) != null) return name
  }
  return null
}

async function registeredPaths(repo: string): Promise<Set<string> | null> {
  const out = await git(repo, ['worktree', 'list', '--porcelain'])
  if (out == null) return null
  return new Set(out.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9).trim()))
}

/** The plan, gathered and classified. This is what the bridge call returns. Sizes come from the
 *  cache unless `refreshSizes`; see `staleSizePaths`. */
export async function reapPlan(opts: { withSizes?: boolean; refreshSizes?: boolean } = {}): Promise<ReapPlan> {
  const facts = await gatherFacts(opts)
  const plan = reapPlanFrom(facts, !opts.withSizes)
  try { plan.lastCheck = JSON.parse(await readFile(autoCheckFile(), 'utf8')) as AutoCheckRecord } catch { /* no check yet */ }
  plan.strayFiles = await strayFiles()
  return plan
}

// ── report-only automatic check ──────────────────────────────────────────────────────────────
//
// STAGE 1 DELETES NOTHING HERE. A trigger computes what the automatic rule (`wouldAutoRemove`)
// would take and records it for the Worktrees page; `AUTO_REAP_ON_TRIGGERS` is not consulted
// because this path has no removal in it at all.

let checking: Promise<void> | null = null
let checkAgain: string | null = null

/** Run the report-only check for `trigger` (`boot`, `lane-exit`, `task-done`). Coalesces bursts:
 *  at most one run in flight and one queued. Never throws. */
export function checkAutoRemoval(trigger: string): Promise<void> {
  if (checking) { checkAgain = trigger; return checking }
  checking = (async () => {
    let next: string | null = trigger
    while (next) {
      const current = next
      checkAgain = null
      try {
        const plan = reapPlanFrom(await gatherFacts())
        const record: AutoCheckRecord = {
          trigger: current,
          at: Date.now(),
          entries: plan.wouldRemove.map((e) => ({ path: e.path, reason: e.wouldRemove! })),
        }
        await mkdir(operatorDir(), { recursive: true })
        await writeFile(autoCheckFile(), JSON.stringify(record, null, 2), 'utf8')
        console.error(`[reap] ${current}: ${record.entries.length} worktree(s) would be removed automatically — REPORT ONLY, nothing removed`)
      } catch (e) {
        console.error(`[reap] ${current}: automatic-removal check failed:`, e)
      }
      next = checkAgain
    }
  })().finally(() => { checking = null })
  return checking
}

// ── manual removal ───────────────────────────────────────────────────────────────────────────

/** THE PROCESS TABLE MAIN ALREADY HOLDS. `sessions.json` is written by a renderer effect and can lag
 *  a lane that was just launched or resumed; `TerminalManager` knows every open pty's cwd now
 *  (Review M4). Set once from `index.ts`. Empty until then, which only ever removes a refusal the
 *  sessions file still makes. */
let livePtyCwds: (() => readonly string[]) | null = null
/** `null` un-wires it again (tests). While un-wired, `sessions.json` claims are trusted as before. */
export function setLivePtyCwds(fn: (() => readonly string[]) | null): void { livePtyCwds = fn }
const ptyCwdsNow = (): readonly string[] => livePtyCwds?.() ?? []

/** A pty whose cwd is `path` or inside it. Pure given `cwds`. */
export function ptyClaimOn(path: string, cwds: readonly string[]): string | undefined {
  return cwds.find((c) => containsPath(path, c))
}

/** Is anything open in `path` RIGHT NOW: a pty in main, or a session record with a terminal. Asked
 *  per folder immediately before its removal, not once for the whole batch. */
async function liveClaimNow(path: string): Promise<string | undefined> {
  const pty = ptyClaimOn(path, ptyCwdsNow())
  if (pty) return `a terminal is open in ${pty}`
  const { claims } = await liveClaims()
  for (const [cwd, terminalId] of claims) {
    if (containsPath(path, cwd)) return `a lane is open in it (${terminalId})`
  }
  return undefined
}

/** `unread`: refused because what is in it is not known, which the user can confirm. The removal
 *  gives git 30 s and the overview does not, so a folder can be clean there and refused here. */
export interface RemoveSelectedResult { removed: string[]; failed: Array<{ path: string; error: string; unread?: boolean }> }

/** Remove directories the user picked in Settings. Facts are gathered AGAIN here rather than
 *  trusted from the page, so a lane opened since the page loaded, or work written since, is seen.
 *  `confirmedUnsaved` lists the paths whose unsaved work the user confirmed separately. */
export async function removeSelected(paths: readonly string[], confirmedUnsaved: readonly string[]): Promise<RemoveSelectedResult> {
  const result: RemoveSelectedResult = { removed: [], failed: [] }
  const facts = new Map((await gatherFacts()).map((f) => [f.path, f]))
  const confirmed = new Set(confirmedUnsaved)
  for (const path of paths) {
    const f = facts.get(path)
    if (!f) { result.failed.push({ path, error: 'Not a directory under the worktree root.' }); continue }
    const decision = removalDecision(f, confirmed.has(path))
    try {
      if (decision.kind === 'refuse') throw new Error(decision.why)
      const claim = await liveClaimNow(path)
      if (claim) throw new Error(`Refused: ${claim}.`)
      if (decision.kind === 'git') {
        await removeWorktreeDurably(path, decision.sourceRepo, { branch: f.branch, reason: 'removed from Settings', lossConfirmed: confirmed.has(path) })
      } else {
        await removePlainDirectory(path, { lossConfirmed: confirmed.has(path) })
      }
      result.removed.push(path)
    } catch (e) {
      result.failed.push({ path, error: e instanceof Error ? e.message : String(e), ...(e instanceof UnsavedWorkError && e.unread ? { unread: true } : {}) })
    }
  }
  return result
}

// ── rescue: copy a worktree's unsaved work out, so removing it loses nothing ─────────────────
//
// The audit's class D holds work that exists nowhere else, some of it lane reports that never
// reached the main checkout. Rescue copies that work to ~/.operator/rescued/<dir>-<date>/: every
// uncommitted and untracked non-ignored file, a `git diff HEAD --binary` patch, and a bundle of
// any commits no other branch or remote holds. The directory then counts as PRESERVED, so the
// user can remove it without the unsaved-work step. Rescue removes nothing; the user still
// presses remove, and a change after the rescue makes the work unsaved again.

const rescuedRoot = () => join(operatorDir(), 'rescued')
const rescueIndexFile = () => join(rescuedRoot(), 'index.json')

export interface RescueRecord { path: string; dir: string; at: number; fingerprint: string }

async function loadRescues(): Promise<Map<string, RescueRecord>> {
  const out = new Map<string, RescueRecord>()
  try {
    const raw = JSON.parse(await readFile(rescueIndexFile(), 'utf8')) as RescueRecord[]
    for (const r of Array.isArray(raw) ? raw : []) {
      if (r && typeof r.path === 'string' && typeof r.dir === 'string' && typeof r.fingerprint === 'string') out.set(r.path, r)
    }
  } catch { /* none yet */ }
  return out
}

/** The tracked changes, whatever the user's settings would leave out or hand to another program. */
const WORK_DIFF = [...SEE_EVERY_CHANGE, 'diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', 'HEAD', '--binary']

/** One hash over everything a rescue copies: HEAD, the status, the tracked diff, the contents of
 *  every untracked file, and the commits no other branch or remote holds. `null` when git cannot
 *  answer any part, which never matches a record. */
export async function workFingerprint(path: string, branch: string | undefined): Promise<string | null> {
  const head = await git(path, ['rev-parse', 'HEAD'])
  const status = await gitFiles(path, [...unsavedStatus('all'), '-z'])
  const diff = await gitFiles(path, WORK_DIFF)
  const exclude = branch && branch !== 'HEAD' ? [`--exclude=${branch}`] : []
  const commits = await git(path, ['rev-list', 'HEAD', '--not', ...exclude, '--branches', '--remotes'])
  if (head == null || status == null || diff == null || commits == null) return null
  // A directory entry (`nested/`, a nested repository) cannot be hashed as a file; its name is in the
  // status already, and a rescue never counts it as copied (Review finding 7).
  const untracked = parseStatusZ(status).filter((e) => e.xy === '??' && !e.path.endsWith('/')).map((e) => e.path)
  let blobs = ''
  for (let i = 0; i < untracked.length; i += 200) {
    const ids = await git(path, ['hash-object', '--no-filters', '--', ...untracked.slice(i, i + 200)])
    if (ids == null) return null
    blobs += ids + '\n'
  }
  return createHash('sha256').update([head, status, diff, blobs, commits].join('\0')).digest('hex')
}

/** Where the work in `path` was rescued to. A rescue covers the work as it was when copied. Anything
 *  changed since (a new edit, a new commit, a file rewritten) changes the fingerprint, and the work
 *  counts as unsaved again. */
async function rescuedNow(path: string, branch: string | undefined, rescues: ReadonlyMap<string, RescueRecord>): Promise<string | undefined> {
  const rescue = rescues.get(path)
  return rescue && await rescueIsWhole(rescue.dir, path) && (await workFingerprint(path, branch)) === rescue.fingerprint ? rescue.dir : undefined
}

/** The rescue folder still has everything its manifest lists, and each file the size it has in the
 *  worktree. The folder alone was taken for the copy, also when it had been emptied (Review #6533 V4). */
async function rescueIsWhole(dir: string, path: string): Promise<boolean> {
  try {
    const m = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as { files: string[]; patch: string; bundle?: string }
    await lstat(join(dir, m.patch))
    // Git writes no empty bundle, but the patch is empty when only new files were rescued.
    if (m.bundle && !(await lstat(join(dir, m.bundle))).size) return false
    for (const f of m.files) {
      if ((await lstat(join(dir, 'files', f))).size !== (await lstat(join(path, f))).size) return false
    }
    return true
  } catch {
    return false
  }
}

/** Every uncommitted change in `path` exists somewhere else too: copies of files the source checkout
 *  or the default branch has, or work that was rescued. The two cases `unsavedWorkOf` does not count,
 *  asked again when the folder is about to go. */
async function savedElsewhere(path: string, sourceRepo: string): Promise<boolean> {
  if (await dirtIsNonWork(path, sourceRepo)) return true
  const branch = (await git(path, ['rev-parse', '--abbrev-ref', 'HEAD'])) ?? undefined
  return !!await rescuedNow(path, branch, await loadRescues())
}

export interface RescueResult {
  dir: string
  /** Uncommitted and untracked files copied. */
  files: number
  /** Commits in `commits.bundle`; 0 when every commit is on another branch or a remote. */
  commits: number
  /** The rescue is recorded, so the directory now counts as preserved. False when the tree changed
   *  while it was being copied, or when something could not be copied (see `skipped`): the copy is
   *  kept, but it does not stand in for the work. */
  preserved: boolean
  /** Status entries that are directories (a dirty submodule, a nested repository), and submodules
   *  with commits that are on no remote. They were NOT copied. Any of these means the rescue is not a complete copy (Review finding 7). */
  skipped: string[]
}

/** `<name>-<YYYY-MM-DD>` under the rescue root, suffixed `-2`, `-3`… if taken. Never reused. */
function rescueDirFor(path: string, now: Date): string {
  const day = now.toISOString().slice(0, 10)
  const base = join(rescuedRoot(), `${basename(path)}-${day}`)
  let dir = base
  for (let n = 2; existsSync(dir); n++) dir = `${base}-${n}`
  return dir
}

/** Copy a worktree's unsaved work out. Reads the worktree only; writes only under the rescue root. */
export async function rescueWorktree(path: string, now = new Date()): Promise<RescueResult> {
  const f = (await gatherFacts({ only: [path] }))[0]
  if (!f) throw new Error(`${path} is not a directory under the worktree root.`)
  if (!f.gitValid) throw new Error('git cannot read it, so there is no status or diff to rescue from.')
  if (!f.submoduleCommits) throw new Error('git could not report what is unsaved in its submodules.')
  const before = await workFingerprint(path, f.branch)
  const status = await gitFiles(path, [...unsavedStatus('all'), '-z'])
  const diff = await gitFiles(path, WORK_DIFF)
  const exclude = f.branch && f.branch !== 'HEAD' ? [`--exclude=${f.branch}`] : []
  const unsaved = f.branch === undefined ? null : await git(path, ['rev-list', 'HEAD', '--not', ...exclude, '--branches', '--remotes'])
  if (before == null || status == null || diff == null || unsaved == null) throw new Error('git could not report what is unsaved in it.')

  const dir = rescueDirFor(path, now)
  await mkdir(join(dir, 'files'), { recursive: true })
  const copied: string[] = []
  const skipped: string[] = []
  for (const e of parseStatusZ(status)) {
    const from = join(path, e.path)
    const to = join(dir, 'files', e.path)
    let st
    try { st = await lstat(from) } catch { continue } // deleted: the patch records it
    await mkdir(dirname(to), { recursive: true })
    if (st.isSymbolicLink()) await symlink(await readlink(from), to)
    else if (st.isFile()) await copyFile(from, to)
    else { skipped.push(e.path); continue }
    copied.push(e.path)
  }
  skipped.push(...f.submoduleCommits.map((s) => s.name).filter((name) => !skipped.includes(name)))
  await writeFile(join(dir, 'changes.patch'), diff)

  const commits = unsaved.split('\n').filter(Boolean).length
  if (commits) {
    const out = await git(path, ['bundle', 'create', join(dir, 'commits.bundle'), 'HEAD', '--not', ...exclude, '--branches', '--remotes'])
    if (out == null) throw new Error(`Copied the files to ${dir}, but git could not bundle the ${commits} unsaved commit(s). Nothing was recorded as preserved.`)
  }
  const manifest = {
    source: path, sourceRepo: f.sourceRepoHint, branch: f.branch, head: (await git(path, ['rev-parse', 'HEAD'])) ?? undefined,
    at: now.toISOString(), files: copied, patch: 'changes.patch', bundle: commits ? 'commits.bundle' : undefined, commits,
  }
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  await writeFile(join(dir, 'README.md'), [
    `# Rescued from ${basename(path)}`, '',
    `Copied ${now.toISOString()} from ${path}${f.branch ? ` (branch ${f.branch})` : ''}.`, '',
    '- `files/`: every uncommitted and untracked file, at its path in the worktree.',
    '- `changes.patch`: `git diff HEAD --binary`; restore with `git apply changes.patch` on that HEAD.',
    ...(commits ? [`- \`commits.bundle\`: ${commits} commit(s) no other branch or remote held; restore with \`git fetch <this dir>/commits.bundle HEAD\`.`] : []),
    '',
  ].join('\n'))

  // Recorded only if nothing changed while copying; otherwise the copy may be a mix of two states.
  const after = await workFingerprint(path, f.branch)
  // A directory entry was not copied, so the copy cannot stand in for the work.
  const preserved = after === before && skipped.length === 0
  if (preserved) {
    const index = await loadRescues()
    index.set(path, { path, dir, at: now.getTime(), fingerprint: before })
    await writeFile(rescueIndexFile(), JSON.stringify([...index.values()], null, 2))
  }
  return { dir, files: copied.length, commits, preserved, skipped }
}

// ── the pending-removal record ───────────────────────────────────────────────────────────────
//
// DEFECT #2 IN THE AUDIT, and the reason this is a file rather than a promise: lane-close removal
// lived entirely in an un-awaited `void finishTasks.then(...)` chain in renderer JS. The renderer
// is killed and respawned under memory pressure roughly hourly on this machine, and anything in
// that chain when it happens is simply gone — a directory correctly scheduled for removal and
// then orphaned forever.
//
// So the DURABLE part moves to main: before a removal is attempted, the intent is written here;
// after it succeeds, the record is dropped. Anything still in this file at boot or at quit is a
// removal that was requested and never finished, and it is retried.

export interface PendingRemoval {
  path: string
  sourceRepo: string
  branch?: string
  requestedAt: number
  /** Why it was queued, for the log — a lane close, a dismissed ended tab, a boot sweep. */
  reason: string
}

export async function loadPending(): Promise<PendingRemoval[]> {
  try {
    const raw = JSON.parse(await readFile(pendingFile(), 'utf8')) as PendingRemoval[]
    return Array.isArray(raw) ? raw.filter((r) => r && typeof r.path === 'string' && typeof r.sourceRepo === 'string') : []
  } catch {
    return []
  }
}

async function writePending(list: PendingRemoval[]): Promise<void> {
  const path = pendingFile()
  try {
    if (!list.length) { await unlink(path).catch(() => {}); return }
    await mkdir(operatorDir(), { recursive: true })
    const tmp = `${path}.tmp`
    await writeFile(tmp, JSON.stringify(list, null, 2), 'utf8')
    await rename(tmp, path)
  } catch (e) {
    console.error('[reap] could not write the pending-removal record:', e)
  }
}

/** Record the INTENT to remove, before anything is attempted. Idempotent per path, with one
 *  exception: a removal someone started REPLACES an ended-session record boot queued for the same
 *  path. Otherwise a lane that lived across a restart kept the boot record, and an interrupted close
 *  of it was never retried, because boot skips that reason (Review finding 5). */
export async function queueRemoval(entry: PendingRemoval): Promise<void> {
  const existing = await loadPending()
  const at = existing.findIndex((e) => e.path === entry.path)
  if (at === -1) { await writePending([...existing, entry]); return }
  if (!userStartedRemoval(existing[at]) && userStartedRemoval(entry)) {
    await writePending(existing.map((e, i) => (i === at ? entry : e)))
  }
}

export async function clearPending(path: string): Promise<void> {
  const existing = await loadPending()
  const next = existing.filter((e) => e.path !== path)
  if (next.length !== existing.length) await writePending(next)
}

/** The reason `queueEndedSessions` writes. Boot reconciliation queued it; no person asked. */
export const ENDED_SESSION_REASON = 'ended session with no open tab (boot reconciliation)'

/** A removal someone STARTED — a lane close, a Settings removal, a lane's `worktree_done` — as
 *  opposed to one boot reconciliation queued on its own. Only these are retried for real at boot
 *  (G3): the person already asked, and the interruption is the only reason it did not happen.
 *
 *  Ended-session records stay report-only on purpose. At boot, every lane that was open at the last
 *  quit looks ended (no pty yet), and those are the lanes the restore offer presents; removing their
 *  folders would mark them "folder missing" in that offer. */
export const userStartedRemoval = (e: PendingRemoval): boolean => e.reason !== ENDED_SESSION_REASON

/** Retry every removal that was requested and never finished, or only those `which` accepts.
 *
 *  A record whose directory is already gone is simply dropped — the removal did happen, we just
 *  never got to clear the record, which is the ordinary outcome of the crash this exists for. */
export async function drainPending(dryRun: boolean, which: (e: PendingRemoval) => boolean = () => true): Promise<{ removed: string[]; failed: string[]; held: string[]; pending: number }> {
  const list = await loadPending()
  const removed: string[] = []
  const failed: string[] = []
  // Kept in the file but not removed: something is open in it, or it has unsaved work. A record can
  // outlive its directory and later name a REATTACHED lane at the same deterministic path, so the
  // record is never enough on its own (Review L1).
  const held: string[] = []
  // Facts for the records this run may act on, not for every worktree on disk.
  const targets = dryRun ? [] : list.filter((e) => which(e) && existsSync(e.path)).map((e) => e.path)
  const facts = new Map((targets.length ? await gatherFacts({ only: targets }) : []).map((f) => [f.path, f]))
  for (const entry of list) {
    if (!existsSync(entry.path)) { await clearPending(entry.path); continue }
    if (dryRun || !which(entry)) continue
    const f = facts.get(entry.path)
    const claim = await liveClaimNow(entry.path)
    if (claim || !f || f.liveTerminalId || needsUnsavedConfirm(unsavedWorkOf(f))) {
      console.error(`[reap] pending removal of ${entry.path} held: ${claim ?? (f ? 'it has unsaved work, or git could not tell' : 'not a directory under the worktree root')}`)
      held.push(entry.path)
      continue
    }
    try {
      await removeWorktree(entry.path, entry.sourceRepo, { savedElsewhere: () => savedElsewhere(entry.path, entry.sourceRepo) })
      await clearPending(entry.path)
      removed.push(entry.path)
    } catch (e) {
      // Left in the file deliberately: a removal the guard refuses is not a transient failure,
      // and it will be refused again — but it is also exactly the thing a human should see in
      // the plan rather than have retried silently into the void.
      console.error(`[reap] pending removal of ${entry.path} failed:`, e)
      failed.push(entry.path)
    }
  }
  return { removed, failed, held, pending: (await loadPending()).length }
}

// ── the reap itself ──────────────────────────────────────────────────────────────────────────

export interface ReapResult {
  plan: ReapPlan
  removed: string[]
  failed: Array<{ path: string; error: string }>
  bytesFreed: number
  dryRun: boolean
}

/** Remove the automatic tier. `dryRun` computes and reports without touching anything.
 *
 *  The tier holds only folders with no unsaved work, so nothing is committed on the way out. The
 *  "is it clean?" answer is asked again right before each removal, because the plan can be minutes
 *  old: a folder that picked up changes since is skipped and reported, never committed and removed
 *  behind the one confirm. */
export async function reap(opts: { dryRun?: boolean; withSizes?: boolean; confirmedPaths?: readonly string[] } = {}): Promise<ReapResult> {
  const dryRun = opts.dryRun !== false
  const plan = await reapPlan({ withSizes: opts.withSizes })
  const result: ReapResult = { plan, removed: [], failed: [], bytesFreed: 0, dryRun }
  if (dryRun) return result

  // The Settings button passes the paths its confirm listed. Only folders that are BOTH confirmed
  // and still in the fresh tier are removed: one that left the tier since is not, and one that
  // joined it was never shown (Review L2).
  const confirmed = opts.confirmedPaths ? new Set(opts.confirmedPaths) : null
  for (const entry of plan.auto) {
    if (confirmed && !confirmed.has(entry.path)) continue
    const claim = await liveClaimNow(entry.path)
    if (claim) { result.failed.push({ path: entry.path, error: `Refused: ${claim}.` }); continue }
    try {
      if (entry.cls === 'debris') {
        // Debris is git-invalid by definition, so there is no git to remove it with. It goes
        // through the plain-directory path: the same guard, the nested-checkout walk and the
        // trash (G7: `.tmpIBNq7t-d96ee0` sat in the tier for weeks, refused as "no source repo").
        await removePlainDirectory(entry.path)
        result.removed.push(entry.path)
        result.bytesFreed += entry.sizeBytes
        continue
      }
      // Everything else in the auto tier is attributable by construction.
      if (!entry.sourceRepo) throw new Error('no source repo recorded')
      const status = await gitFiles(entry.path, unsavedStatus())
      if (status == null) throw new Error('git could not read it any more')
      if (status) throw new Error('it has uncommitted changes since the plan was made')
      await removeWorktree(entry.path, entry.sourceRepo)
      result.removed.push(entry.path)
      result.bytesFreed += entry.sizeBytes
    } catch (e) {
      result.failed.push({ path: entry.path, error: String(e) })
    }
  }
  return result
}

/** Queue a removal for every ended session that has no lane running in it.
 *
 *  DEFECT #3: `onTerminalExit` deliberately leaves an ended tab mounted so its final output stays
 *  readable, and the only thing that can remove its worktree afterwards is the user dismissing
 *  that tab — renderer-only state that does not survive a restart. So at boot, a session whose
 *  worktree still exists and which is not claimed by any live lane has already lost its last
 *  chance; queueing it here is that chance, moved somewhere durable.
 *
 *  The BRANCH SURVIVES either way — this queues the same directory-only removal a lane close
 *  performs, which is what a suspended lane's reattach path expects to find. */
export async function queueEndedSessions(): Promise<number> {
  try {
    const raw = JSON.parse(await readFile(join(operatorDir(), 'sessions.json'), 'utf8')) as unknown[]
    if (!Array.isArray(raw)) return 0
    let queued = 0
    for (const s of raw) {
      const r = s as { cwd?: unknown; sourceCwd?: unknown; worktreeBranch?: unknown; terminalId?: unknown; appPid?: unknown; idleSuspendedAt?: unknown }
      if (typeof r?.cwd !== 'string' || typeof r.sourceCwd !== 'string') continue
      if (typeof r.worktreeBranch !== 'string' || !r.worktreeBranch) continue
      // Suspended while idle, not ended: it resumes in this worktree.
      if (isIdleSuspended(r)) continue
      // A `terminalId` means the roster believes a lane is open in it. Kept only where main's pty
      // table backs it (`claimIsLive`, the same test the classifier uses); a claim from a previous
      // app run is an ended session like any other. This only QUEUES the removal; nothing drains
      // an ended-session record automatically.
      if (r.terminalId && claimIsLive(r.cwd, r.appPid)) continue
      if (!existsSync(r.cwd)) continue
      await queueRemoval({
        path: r.cwd,
        sourceRepo: r.sourceCwd,
        branch: r.worktreeBranch,
        requestedAt: Date.now(),
        reason: ENDED_SESSION_REASON,
      })
      queued++
    }
    return queued
  } catch {
    return 0
  }
}

/** Boot reconciliation — defect #5. Never throws; boot does not depend on it. */
export async function reconcileAtBoot(): Promise<void> {
  try {
    // Finishing removals the user already asked for: entries only reach the trash through one.
    void scheduleSweep()
    await backfillProvenanceAtBoot()
    const queued = await queueEndedSessions()
    // FOR REAL, whatever `AUTO_REAP_ON_TRIGGERS` says, but only for removals someone started and
    // an interruption stopped (G3). The live, unsaved-work and guard checks inside still apply to
    // each one; anything they hold stays in the file.
    const drained = await drainPending(false, userStartedRemoval)
    const result = await reap({ dryRun: !AUTO_REAP_ON_TRIGGERS })
    const gb = (n: number) => (n / 1024 ** 3).toFixed(2)
    console.error(
      `[reap] boot: ${result.plan.entries.length} worktrees, ${result.plan.auto.length} in the auto tier`
      + `${result.plan.sizesOmitted ? '' : ` (${gb(result.plan.autoBytes)} GB of ${gb(result.plan.totalBytes)} GB)`}`
      + `, ${result.plan.asks.length} need a decision; ${queued} ended session(s) queued; interrupted removals retried:`
      + ` ${drained.removed.length} removed, ${drained.held.length} held, ${drained.failed.length} failed; ${drained.pending} pending`
      + `${AUTO_REAP_ON_TRIGGERS ? `; auto tier removed ${result.removed.length}` : ' — auto tier DRY RUN'}`,
    )
  } catch (e) {
    console.error('[reap] boot reconciliation failed:', e)
  }
  await checkAutoRemoval('boot')
}

/** The quit trigger — defect #1. Called from `teardown()` and AWAITED there, in main, so a
 *  renderer respawn cannot lose it (which is the half of defect #2 that quit is responsible for).
 *
 *  Bounded by the caller's teardown deadline: an app that cannot be quit is worse than a
 *  worktree that survives one more launch, and boot will find it again anyway. */
export async function reapOnQuit(armed = AUTO_REAP_ON_TRIGGERS): Promise<void> {
  try {
    // Only removals someone started, as at boot: never the ended-session records boot queues for
    // every lane open at the last quit (Review finding 4). `armed` is the switch above; a parameter
    // only so the armed path can be tested.
    const drained = await drainPending(!armed, userStartedRemoval)
    const result = await reap({ dryRun: !armed })
    console.error(
      `[reap] quit: ${result.plan.auto.length} in the auto tier, ${drained.pending} pending`
      + `${armed ? `, removed ${result.removed.length}` : ' — DRY RUN, nothing removed'}`,
    )
  } catch (e) {
    console.error('[reap] quit reap failed:', e)
  }
}

/** THE CALL THE RENDERER SHOULD MAKE — `removeWorktree`, with the intent written down first.
 *
 *  Defect #2 in the audit: lane close removed the directory from an un-awaited promise chain in
 *  renderer JS, and the renderer is killed and respawned under memory pressure roughly hourly. A
 *  close interrupted anywhere in that chain left a directory scheduled for removal and orphaned
 *  forever, with nothing anywhere that could resume it.
 *
 *  Writing the record BEFORE attempting the removal is the whole fix, and the order is the
 *  point: a crash after the record and before the removal is recoverable (boot retries it); a
 *  crash after the removal and before the record is cleared is also recoverable (the retry finds
 *  the directory gone and drops the record). The only unrecoverable order is the one this
 *  replaces — no record at all.
 *
 *  Throws on failure exactly as `removeWorktree` does, so the existing caller's error handling is
 *  unchanged; the record stays behind precisely because it failed. */
export async function removeWorktreeDurably(
  path: string,
  sourceRepo: string,
  opts: { branch?: string; reason?: string; lossConfirmed?: boolean } = {},
): Promise<void> {
  await queueRemoval({
    path,
    sourceRepo,
    branch: opts.branch,
    requestedAt: Date.now(),
    reason: opts.reason ?? 'lane close',
  })
  try {
    await removeWorktree(path, sourceRepo, { lossConfirmed: opts.lossConfirmed, savedElsewhere: () => savedElsewhere(path, sourceRepo) })
  } catch (e) {
    // ALREADY GONE IS DONE. A lane released with `worktree_done` is removed by main when its pty
    // exits, and the renderer's close path asks for the same removal moments later; whichever
    // arrives second finds nothing to move. That is success, not a refusal to show the user.
    if (!existsSync(path)) { await clearPending(path); return }
    // A REFUSAL IS NOT AN INTERRUPTED REMOVAL. The record exists so a crash between intent and
    // removal is retried; a removal that was refused would only be refused again, or worse, match
    // a different lane later at the same path (Review L1).
    await clearPending(path)
    throw e
  }
  await clearPending(path)
}

// ── worktree_done: a lane releases its own worktree ──────────────────────────────────────────
//
// The lane calls `mcp__operator__worktree_done` when its work is on its branch. The MCP process
// checks the lane's own directory (never a path the agent names) and, if nothing unsaved is in
// it, records a RELEASE. Nothing is removed while the agent is still running in that directory:
// main removes it when the lane's pty exits, after checking again.

export type WorktreeDoneVerdict =
  | { ok: true; path: string; branch: string; sourceRepo: string }
  | { ok: false; message: string }

/** What is in the way, for the refusal message: the uncommitted files. */
export interface UnsavedDetails { files: string[] }

const LIST_MAX = 20
const listed = (items: readonly string[]) =>
  items.slice(0, LIST_MAX).map((i) => `  ${i}`).join('\n') + (items.length > LIST_MAX ? `\n  …and ${items.length - LIST_MAX} more` : '')

/** THE DECISION, pure. `f` is the facts for the lane's directory, `undefined` when that directory
 *  is not under the worktree root (the lane runs in the main checkout, or somewhere else). */
export function worktreeDoneVerdict(laneCwd: string | undefined, f: WorktreeFacts | undefined, details: UnsavedDetails): WorktreeDoneVerdict {
  const nothing = 'Nothing was changed.'
  if (!laneCwd) {
    return { ok: false, message: `This lane was not told its directory at launch (it was started by an older Operator build), so Operator cannot tell which worktree is yours. ${nothing}` }
  }
  if (!f) {
    return { ok: false, message: `This lane has no worktree of its own: it runs in ${laneCwd}, which is not an Operator worktree. There is nothing to remove. When your task is finished, call mcp__operator__report. ${nothing}` }
  }
  if (!f.provenance) {
    return { ok: false, message: `Operator has no record of creating ${laneCwd}, so it will not remove it. Call mcp__operator__report and leave the directory to the user. ${nothing}` }
  }
  if (f.guardReason) return { ok: false, message: `Operator refuses to remove ${laneCwd}: ${f.guardReason}. ${nothing}` }
  if (!f.gitValid) {
    return { ok: false, message: `git cannot read ${laneCwd}, so Operator cannot check it for unsaved work and will not remove it. Call mcp__operator__report and describe the state instead. ${nothing}` }
  }
  if (!f.branch || f.branch === 'HEAD') {
    return { ok: false, message: `HEAD is detached in ${laneCwd}, so no branch would keep your commits once the worktree is removed. Check out your branch (git switch <branch>) and call worktree_done again, or report instead. ${nothing}` }
  }
  if (f.uncommittedCount === undefined) {
    return { ok: false, message: `git could not say whether ${laneCwd} has uncommitted files, so it will not be removed. Call mcp__operator__report instead. ${nothing}` }
  }
  if (f.uncommittedCount > 0) {
    return {
      ok: false,
      message: [
        `Not released: ${laneCwd} (branch ${f.branch}) has uncommitted files, which removing the worktree would lose.`,
        `Uncommitted files (${f.uncommittedCount}):\n${listed(details.files)}`,
        'Commit them on your branch and call worktree_done again; or, if they should stay here for the user to '
          + 'review, call mcp__operator__report and do not call worktree_done. ' + nothing,
      ].join('\n'),
    }
  }
  if (!f.submoduleCommits?.length && f.submoduleCommits !== null) {
    return { ok: true, path: f.path, branch: f.branch, sourceRepo: f.provenance.sourceRepo }
  }
  return {
    ok: false,
    message: f.submoduleCommits
      ? `Not released: ${laneCwd} (branch ${f.branch}) has ${submoduleCommitsText(f.submoduleCommits)}. A submodule's repository is removed with the worktree, so ${submoduleCommitCount(f.submoduleCommits) === 1 ? 'it' : 'they'} would be lost. `
        + `Push only commits that you made in this session, and only if your task allows it; then call worktree_done again. Otherwise call mcp__operator__report, say so, and do not call worktree_done. ${nothing}`
      : `git could not say whether the submodules in ${laneCwd} have commits that are on no remote, so it will not be removed. Call mcp__operator__report instead. ${nothing}`,
  }
}

/** THE RULE FOR THIS TOOL, and for its exit re-check only (user decision, 2026-09-16). Removal is
 *  blocked by what the removal would LOSE: uncommitted files, a tree git cannot read, or a detached
 *  HEAD (its commits are on no branch), and commits in a submodule that no remote has. Commits that exist only on the lane's own branch do not
 *  block it, because the branch is kept. Settings and the reaper keep the stricter
 *  `unsavedWorkOf` rule, where such commits count as unsaved. `null` = nothing blocks. */
export function releaseBlocker(f: WorktreeFacts): string | null {
  if (!f.gitValid || f.uncommittedCount === undefined) return 'git could not say whether it has uncommitted files'
  if (!f.branch || f.branch === 'HEAD') return 'HEAD is detached, so no branch would keep its commits'
  if (f.uncommittedCount > 0) return `${f.uncommittedCount} uncommitted file(s) at exit`
  if (f.submoduleCommits === null) return 'git could not say whether its submodules have commits that are on no remote'
  if (f.submoduleCommits?.length) return submoduleCommitsText(f.submoduleCommits)
  return null
}

async function unsavedDetails(path: string): Promise<UnsavedDetails> {
  const status = await gitFiles(path, unsavedStatus())
  return { files: (status ?? '').split('\n').filter(Boolean) }
}

/** Gather and decide for one lane directory. Never throws. */
export async function evaluateWorktreeDone(laneCwd: string | undefined): Promise<WorktreeDoneVerdict> {
  try {
    if (!laneCwd) return worktreeDoneVerdict(undefined, undefined, { files: [] })
    const f = (await gatherFacts({ only: [laneCwd] }))[0]
    const details = f?.gitValid ? await unsavedDetails(f.path) : { files: [] }
    return worktreeDoneVerdict(laneCwd, f, details)
  } catch (e) {
    return { ok: false, message: `Operator could not check the worktree: ${e instanceof Error ? e.message : e}. Nothing was changed.` }
  }
}

/** The store calls `releaseWorktreeOnExit` needs. Structural, so tests can hand it a real store. */
export interface ReleaseStore {
  openReleases(terminalId: string, path: string, appPid: string): Array<{ id: number; branch: string; sourceRepo: string }>
  markReleaseHandled(id: number, at: string, outcome: string): void
}

export type ReleaseOutcome = 'none' | 'removed' | 'already-gone' | 'kept' | 'refused'

/** Main, on a lane's pty exit: remove the worktree it released, if it is still safe to.
 *
 *  Checked AGAIN here, because the agent kept running after it called the tool, with the tool's
 *  own rule (`releaseBlocker`): uncommitted files, an unreadable tree or a detached HEAD at exit
 *  keep the directory (it stays listed in Settings → Worktrees), and so does another terminal open
 *  in it. Commits on the kept branch do not. The branch is always kept. Never throws. */
export async function releaseWorktreeOnExit(terminalId: string, cwd: string | undefined, store: ReleaseStore, appPid = String(process.pid)): Promise<ReleaseOutcome> {
  if (!cwd) return 'none'
  let rows: Array<{ id: number; branch: string; sourceRepo: string }>
  try { rows = store.openReleases(terminalId, cwd, appPid) } catch { return 'none' }
  if (!rows.length) return 'none'
  const at = () => new Date().toISOString()
  const settle = (outcome: string) => { for (const r of rows) store.markReleaseHandled(r.id, at(), outcome) }
  try {
    if (!existsSync(cwd)) { settle('already-gone'); return 'already-gone' }
    const f = (await gatherFacts({ only: [cwd] }))[0]
    let why: string | undefined
    if (!f || !f.provenance) why = 'no longer an Operator worktree'
    else if (releaseBlocker(f)) why = releaseBlocker(f)!
    else {
      // The exiting pty is already marked exited, so only ANOTHER terminal open in it claims it.
      const pty = ptyClaimOn(cwd, ptyCwdsNow())
      if (pty) why = `a terminal is still open in ${pty}`
    }
    if (why) {
      console.error(`[reap] ${terminalId}: kept released worktree ${cwd}: ${why}`)
      settle(`kept: ${why}`)
      return 'kept'
    }
    await removeWorktreeDurably(cwd, f!.provenance!.sourceRepo, { branch: f!.branch, reason: 'released with worktree_done' })
    console.error(`[reap] ${terminalId}: removed released worktree ${cwd}; branch ${f!.branch} kept`)
    settle('removed')
    return 'removed'
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error(`[reap] ${terminalId}: released worktree ${cwd} not removed: ${msg}`)
    try { settle(`refused: ${msg}`) } catch { /* store gone at shutdown */ }
    return 'refused'
  }
}
