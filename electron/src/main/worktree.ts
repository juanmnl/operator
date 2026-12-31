// Git worktrees — the lane isolation model. Mirrors `src-tauri/src/worktree.rs`.
//
// Everything here shells out to `git`, exactly as the Rust does, so this is a port of argument
// marshalling and output parsing rather than of logic. What is NOT mechanical is the removal
// guard, and it is ported deliberately rather than trimmed: `remove` deletes a directory tree,
// and every rule in `dangerousRemovalReason` is there because some path shape would otherwise
// have taken something that was not a worktree with it.
import { execFile } from 'node:child_process'
import { lstat, mkdir, open, readFile, readdir, readlink, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve as resolvePath, sep } from 'node:path'
import { promisify } from 'node:util'
import { checkoutsText } from '../../../src/shared/checkouts'
import { submoduleCommitsText, type SubmoduleCommits } from '../../../src/shared/submodule-commits'
import { loadProjects, operatorDir } from './store'
import { moveToTrash, scheduleSweep } from './worktree-trash'

const execFileAsync = promisify(execFile)

const worktreeRoot = () => join(operatorDir(), 'worktrees')

/** The variables that point git at another repository, folder or index than the one it runs in. An
 *  Operator started from a git hook has them, and `git status` then answers for that repository. */
const GIT_ELSEWHERE = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE', 'GIT_PREFIX']
export function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra }
  for (const name of GIT_ELSEWHERE) delete env[name]
  return env
}

// GIT RUNS PROGRAMS THAT A REPOSITORY NAMES: a file monitor, a hook, the command of an `ext::` remote when an
// object is missing. `git clone` copies no settings, but an unpacked archive with a `.git` folder brings its
// own, and opening its project page was enough to run one (Review of worktree-loss-followups, 2026-12-31).
// So EVERY GIT COMMAND THAT ONLY READS is made here. A filter still runs: Git LFS is one.

/** The arguments and environment for a git command that only reads. It asks nothing on a terminal, takes no
 *  lock that could make a lane's own commit fail, and downloads nothing: an older git does not know
 *  `GIT_NO_LAZY_FETCH`, and `GIT_ALLOW_PROTOCOL` stops it there. The settings are given with `-c`, which also
 *  reaches the git that `git status` starts in a submodule. `fetch` allows the download, for the Diff tab
 *  (`blockedFetch`), by the ways that git has itself: any other name in an address starts a program
 *  `git-remote-<name>`. */
export function readOnly(args: readonly string[], opts: { env?: Record<string, string>; fetch?: boolean } = {}): { args: string[]; env: NodeJS.ProcessEnv } {
  return {
    args: ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.ext.allow=never', ...args],
    env: gitEnv({ GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', ...(opts.fetch ? { GIT_ALLOW_PROTOCOL: process.env.GIT_ALLOW_PROTOCOL ?? 'file:git:http:https:ssh' } : { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' }), ...opts.env }),
  }
}

/** Before a git command that must see every change: a file monitor that misses one hides it from git. */
export const SEE_EVERY_CHANGE = ['-c', 'core.fsmonitor=false']
/** `git status` for "is there unsaved work here?". The user's and the repository's settings can leave
 *  out new files (`status.showUntrackedFiles`), changes in submodules (`diff.ignoreSubmodules`) and
 *  what a file monitor or the untracked cache did not notice; a worktree was removed as clean with a
 *  new file in it. Ignored files are never listed. `normal` names a new folder once and does not walk
 *  it; `all` lists its files. The setting for new files is given with `-c` as well: only that reaches
 *  the status git runs inside each submodule. */
export const unsavedStatus = (untracked: 'normal' | 'all' = 'normal'): string[] =>
  [...SEE_EVERY_CHANGE, '-c', 'core.untrackedCache=false', '-c', 'status.showUntrackedFiles=normal', 'status', '--porcelain=v1', `--untracked-files=${untracked}`, '--ignore-submodules=none']

/** Run git in `cwd`, for a command that writes, and the questions in the middle of one. Resolves with trimmed
 *  stdout, rejects with trimmed stderr — the same Ok/Err split the Rust helper has, so the call sites read the
 *  same way. */
const git = (cwd: string, args: string[]): Promise<string> => runGit(cwd, { args, env: gitEnv() })
async function runGit(cwd: string, { args, env }: { args: string[]; env: NodeJS.ProcessEnv }): Promise<string> {
  try {
    // 16MB: a `git diff` of a large lane can be big, and the default 1MB truncates it into
    // something that looks like a smaller diff rather than an error.
    const { stdout } = await execFileAsync('git', args, { cwd, maxBuffer: 16 * 1024 * 1024, env })
    return stdout.trim()
  } catch (e) {
    const err = e as { stderr?: string; message?: string }
    throw new Error((err.stderr ?? err.message ?? String(e)).trim())
  }
}
/** `git(...)` but "did it work" — for the many probes where failure is a normal answer. */
const gitOk = async (cwd: string, args: string[]): Promise<string | null> =>
  git(cwd, args).then((s) => s, () => null)
/** The same two for a command that only reads. */
const readGit = (cwd: string, args: string[]): Promise<string> => runGit(cwd, readOnly(args))
const readGitOk = (cwd: string, args: string[]): Promise<string | null> => readGit(cwd, args).catch(() => null)

export interface RepoInfo { isRepo: boolean; root?: string; branch?: string }

export async function inspectRepo(cwd: string): Promise<RepoInfo> {
  const root = await readGitOk(cwd, ['rev-parse', '--show-toplevel'])
  if (root == null) return { isRepo: false }
  const branch = await readGitOk(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
  return { isRepo: true, root, branch: branch && branch !== 'HEAD' ? branch : undefined }
}

const shortId = () => (BigInt(Date.now()) * 1000000n & 0xffffffn).toString(16)

/** THE BRANCH A NEW LANE FORKS FROM — the repository's default branch, resolved, never the
 *  caller's HEAD.
 *
 *  `worktree add … HEAD` took the head of *the checkout that asked*, so a coordinator sitting in
 *  its own stale worktree handed that staleness to every lane it launched. Measured 2026-08-05:
 *  branches 30–137 commits behind main.
 *
 *  Two steps, two different questions. The NAME is a property of the repository and is derived,
 *  never hardcoded — `origin/HEAD` is what a clone records, with `main`/`master` only as the
 *  fallback for a repo that never had a remote. Then the COMMIT-ISH, and there the LOCAL branch
 *  wins: this project merges lane branches locally and pushes later, so `origin/main` can be
 *  behind by exactly the work just merged, and forking from the remote ref would drop it.
 *
 *  `null` when nothing resolves, and the caller falls back to HEAD: a lane on a stale base beats
 *  a launch that fails. */
async function defaultBase(root: string, run = readGitOk): Promise<string | null> {
  const named = (await run(root, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']))?.split('/').pop()
  for (const name of [named, 'main', 'master'].filter((n): n is string => !!n)) {
    if (await run(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]) != null) return name
    if (await run(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}`]) != null) return `origin/${name}`
  }
  return null
}

export interface WorktreeCreateResult {
  path: string
  branch: string
  baseBranch?: string
  /** What `cloneDependencies` did for this worktree. `note` is the one line for the lane when
   *  something was not cloned. */
  dependencies?: DependencyCloneResult & { note?: string }
  /** Said to the person and to the lane, when `branch` is not the branch that was asked for. */
  note?: string
}

// --- dependencies: clone node_modules into a new worktree --------------------------------------
//
// A fresh worktree has no `node_modules`, so a lane could not run the project's tests without
// installing or symlinking the main checkout's. Each ignored `node_modules` directory of the source
// checkout is CLONED into the same relative path: on APFS a clone shares every block with the
// original until one side writes, so a 666 MB pair of trees costs a few MB (measured, see the
// 2026-09-16 result). Never a symlink (a lane's install would write into the main checkout) and
// never a full copy (that is the disk cost worktrees are already criticised for).

/** How long the clones may hold up a lane's launch in total. Two trees (13,869 entries) took about
 *  2 s here; the cap is for a much larger monorepo or a slow disk, not the normal case. */
export const DEPENDENCY_CLONE_CAP_MS = 30_000

/** The ignored `node_modules` directories of `root`, relative, without a trailing slash.
 *
 *  `git ls-files --others --ignored --exclude-standard --directory` lists ignored directories and
 *  STOPS at each one, so it never descends into `node_modules`, `.git`, or ignored build output:
 *  a `node_modules` inside `src-tauri/target/…/app.asar.unpacked/` is not reported, because
 *  `target/` is reported instead. That is the bounded walk the task needs, done by git in 29 ms on
 *  this repo, and it answers "is it ignored" in the same pass. A directory is listed with a
 *  trailing slash; a symlink named `node_modules` is listed without one and is dropped here, and
 *  each result is lstat-checked as a real directory, so a symlink is never followed. */
export async function ignoredNodeModules(root: string): Promise<string[]> {
  let out: string
  try {
    const { args, env } = readOnly(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])
    const r = await execFileAsync('git', args, { cwd: root, maxBuffer: 16 * 1024 * 1024, env })
    out = r.stdout
  } catch {
    return []
  }
  const found: string[] = []
  for (const entry of out.split('\0')) {
    if (!entry.endsWith('node_modules/')) continue
    const rel = entry.slice(0, -1)
    if (rel !== 'node_modules' && !rel.endsWith('/node_modules')) continue
    if (rel.split('/').some((seg) => seg === '..' || seg === '')) continue
    try {
      const st = await lstat(join(root, rel))
      if (st.isDirectory() && !st.isSymbolicLink()) found.push(rel)
    } catch { /* gone since git listed it */ }
  }
  return found
}

export interface Mount { mountPoint: string; type: string; local: boolean }

/** The lines of macOS `mount`: `<device> on <mount point> (<type>, <option>, ...)`. The device is
 *  matched up to the first ` on ` and the mount point up to the last ` (`, so a mount point with
 *  spaces or ` on ` in it parses. A line that does not fit is dropped. */
export function parseMountTable(out: string): Mount[] {
  const mounts: Mount[] = []
  for (const line of out.split('\n')) {
    const m = /^.+? on (.+) \(([^()]*)\)$/.exec(line.trim())
    if (!m) continue
    const [type, ...options] = m[2].split(',').map((o) => o.trim())
    if (type) mounts.push({ mountPoint: m[1], type, local: options.includes('local') })
  }
  return mounts
}

/** The local mounts, from `/sbin/mount`. Network and autofs mounts are left out, so looking a path
 *  up never stats a mount point that could wait on a server. */
export async function localMounts(): Promise<Mount[]> {
  const { stdout } = await execFileAsync('/sbin/mount', [], { timeout: 5000, maxBuffer: 1024 * 1024 })
  return parseMountTable(stdout).filter((m) => m.local)
}

/** The file system type name ("apfs", "hfs", "devfs", ...) of the volume holding `path`, or `null`
 *  when it is on no local mount.
 *
 *  statfs(2)'s numeric `f_type` cannot answer this: macOS numbers file systems in the order they
 *  register at boot. APFS was 26 on the Mac this was written on and a different number on the
 *  GitHub macos-14 runner (run 37714505956), where a check against 26 refused every clone. Node
 *  does not expose the type NAME (`f_fstypename`), so it comes from the mount table: the volume is
 *  the mount whose mount point has the same device number as `path`. Matching by device and not by
 *  path prefix is what handles firmlinks: `/Users/...` is on the volume mounted at
 *  `/System/Volumes/Data`. Device numbers are compared as bigints because devfs's is near 2^64. */
export async function volumeType(path: string, mounts?: Mount[]): Promise<string | null> {
  const dev = (await stat(path, { bigint: true })).dev
  for (const m of mounts ?? await localMounts()) {
    try {
      if ((await stat(m.mountPoint, { bigint: true })).dev === dev) return m.type
    } catch { /* unmounted since the table was read, or not readable */ }
  }
  return null
}

/** Why a clone from `src` into `destParent` cannot be a real clone, or `null` when it can.
 *
 *  `cp -c` does NOT fail when cloning is impossible: its man page says it falls back to copyfile(2),
 *  a full copy. Node's `COPYFILE_FICLONE_FORCE` would fail properly but returns ENOSYS on macOS
 *  (tried on this machine, same volume). So the guarantee comes from this gate instead: clonefile(2)
 *  works between any two paths on the same APFS volume, which is exactly what is checked. */
export async function cloneBlockedReason(src: string, destParent: string): Promise<string | null> {
  if (process.platform !== 'darwin') return 'cloning needs APFS on macOS'
  try {
    const mounts = await localMounts()
    const [a, b] = await Promise.all([volumeType(src, mounts), volumeType(destParent, mounts)])
    if (a !== 'apfs' || b !== 'apfs') return 'the checkout is not on an APFS volume'
    const [sa, sb] = await Promise.all([stat(src), stat(destParent)])
    if (sa.dev !== sb.dev) return 'the worktree is on a different volume from the checkout'
  } catch (e) {
    return `cannot inspect the volume: ${e instanceof Error ? e.message : e}`
  }
  return null
}

/** Clone one directory. Killable, so the launch cap holds. */
export type DirCloner = (src: string, dst: string, timeoutMs: number) => Promise<void>

const cpClone: DirCloner = async (src, dst, timeoutMs) => {
  await execFileAsync('/bin/cp', ['-cR', src, dst], { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 })
}

export interface DependencyCloneResult {
  cloned: string[]
  /** Not cloned, and why. A directory already present in the worktree is not listed. */
  skipped: Array<{ rel: string; reason: string }>
  ms: number
}

/** Clone every ignored `node_modules` of `sourceRoot` into `worktreePath`. Never throws: a
 *  directory that cannot be cloned is skipped (and any partial clone removed), and the worktree is
 *  kept either way. */
export async function cloneDependencies(
  sourceRoot: string,
  worktreePath: string,
  opts: { capMs?: number; cloner?: DirCloner; blockedReason?: typeof cloneBlockedReason } = {},
): Promise<DependencyCloneResult> {
  const started = Date.now()
  const cap = opts.capMs ?? DEPENDENCY_CLONE_CAP_MS
  const cloner = opts.cloner ?? cpClone
  const blocked = opts.blockedReason ?? cloneBlockedReason
  const result: DependencyCloneResult = { cloned: [], skipped: [], ms: 0 }
  for (const rel of await ignoredNodeModules(sourceRoot)) {
    const src = join(sourceRoot, rel)
    const dst = join(worktreePath, rel)
    if (existsSync(dst)) continue
    const left = cap - (Date.now() - started)
    if (left <= 0) { result.skipped.push({ rel, reason: `the ${Math.round(cap / 1000)}s launch cap was reached` }); continue }
    if (!existsSync(dirname(dst))) { result.skipped.push({ rel, reason: 'its parent directory is not in the worktree' }); continue }
    const reason = await blocked(src, dirname(dst))
    if (reason) { result.skipped.push({ rel, reason }); continue }
    try {
      await cloner(src, dst, left)
      result.cloned.push(rel)
    } catch (e) {
      // A killed or failed `cp` can leave half a tree. Only the destination inside the NEW worktree
      // is removed; the source is never touched.
      await rm(dst, { recursive: true, force: true }).catch(() => {})
      const killed = (e as { killed?: boolean }).killed
      result.skipped.push({ rel, reason: killed ? `timed out after ${Math.round(left / 1000)}s` : `clone failed: ${e instanceof Error ? e.message.split('\n')[0] : e}` })
    }
  }
  result.ms = Date.now() - started
  return result
}

/** The one line a lane sees when a dependency directory was not cloned. `undefined` when there is
 *  nothing to say. */
export function dependencyNote(r: DependencyCloneResult): string | undefined {
  if (!r.skipped.length) return undefined
  const what = r.skipped.map((s) => `${s.rel} (${s.reason})`).join('; ')
  return `node_modules not cloned into this worktree: ${what}. Run npm install where you need it.`
}

/** Clone, log, and attach the result to a create result. */
async function withDependencies(sourceRoot: string, created: WorktreeCreateResult): Promise<WorktreeCreateResult> {
  const deps = await cloneDependencies(sourceRoot, created.path)
  const note = dependencyNote(deps)
  if (deps.cloned.length || deps.skipped.length) {
    console.error(
      `[worktree] ${created.path}: cloned ${deps.cloned.length ? deps.cloned.join(', ') : 'nothing'} in ${deps.ms} ms`
      + (deps.skipped.length ? `; not cloned: ${deps.skipped.map((s) => `${s.rel} (${s.reason})`).join('; ')}` : ''),
    )
  }
  return { ...created, dependencies: { ...deps, note } }
}

export interface Provenance { path: string; createdAt: number; createdBy: string; sourceRepo: string; branch: string; laneId?: string }

const provenanceFile = () => join(operatorDir(), 'worktree-provenance.json')

/** The reaper may only remove what Operator can PROVE it made. That proof is this file, so a
 *  failure to record it is logged rather than swallowed — an unrecorded worktree is one the
 *  cleanup will refuse to touch forever. */
async function recordProvenance(entry: Provenance): Promise<void> {
  await appendProvenance([entry])
}

/** Append records in one write. Also the boot backfill's writer (`worktree-reap.ts`). */
export async function appendProvenance(entries: Provenance[]): Promise<void> {
  if (!entries.length) return
  try {
    const existing = JSON.parse(await readFile(provenanceFile(), 'utf8').catch(() => '[]')) as Provenance[]
    existing.push(...entries)
    await mkdir(operatorDir(), { recursive: true })
    await writeFile(provenanceFile(), JSON.stringify(existing, null, 2), 'utf8')
  } catch (e) {
    console.error('[worktree] failed to record provenance:', e)
  }
}

/** REATTACHING A SUSPENDED LANE TO ITS OWN BRANCH.
 *
 *  Task-scoped lanes remove the worktree DIRECTORY on close and keep the branch, so resuming one
 *  has to put a directory back on the branch its transcript thinks it is working in. A fresh
 *  branch instead would hand the resumed conversation a tree without its own committed work —
 *  the transcript says "I edited X" and the file is back at base, which is worse than a cold
 *  start because it looks correct.
 *
 *  `worktree prune` first: a directory removed by anything other than `git worktree remove`
 *  leaves an admin record, and that record alone makes `worktree add` refuse the branch as
 *  already checked out. */
async function reattachWorktree(root: string, branch: string): Promise<WorktreeCreateResult | null> {
  if (await readGitOk(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]) == null) return null
  // NOT a bare `worktree prune`: that expires every missing worktree's record at once, including
  // one on a disk that is merely unmounted (see `dropStaleAdminEntry`). Only the record holding
  // THIS branch, and only if its directory is really gone, is dropped.
  const kept = await dropStaleRecordForBranch(root, branch)
  const project = basename(root) || 'project'
  const short = kept ? shortId() : branch.split('/').pop() || shortId()
  const path = join(worktreeRoot(), `${project}-${short}`)
  if (existsSync(path)) return null
  await mkdir(worktreeRoot(), { recursive: true })
  const baseBranch = (await defaultBase(root)) ?? undefined
  if (kept) {
    // The record holds the branch, so the lane goes on from the same commit under another name.
    const next = `operator/${short}`
    await git(root, ['worktree', 'add', '-b', next, path, branch])
    return { path, branch: next, baseBranch, note: `This lane continues on the new branch ${next}, made from ${branch}. ${kept.says}` }
  }
  if (await gitOk(root, ['worktree', 'add', path, branch]) == null) return null
  return { path, branch, baseBranch }
}

export async function createWorktree(sourceCwd: string, reuseBranch?: string | null, laneId?: string | null): Promise<WorktreeCreateResult> {
  const info = await inspectRepo(sourceCwd)
  if (!info.isRepo || !info.root) throw new Error('Not a git repository')
  const root = info.root
  if (await readGitOk(root, ['rev-parse', 'HEAD']) == null) {
    throw new Error('Repository has no commits yet — make an initial commit before using worktrees')
  }

  if (reuseBranch?.trim()) {
    const reattached = await reattachWorktree(root, reuseBranch.trim())
    if (reattached) {
      await recordProvenance({ path: reattached.path, createdAt: Date.now(), createdBy: 'operator', sourceRepo: root, branch: reattached.branch, laneId: laneId ?? undefined })
      return withDependencies(root, reattached)
    }
  }

  const project = basename(root) || 'project'
  const short = shortId()
  const branch = `operator/${short}`
  const path = join(worktreeRoot(), `${project}-${short}`)
  await mkdir(worktreeRoot(), { recursive: true })
  const base = await defaultBase(root)
  const baseRef = base ?? 'HEAD'
  await git(root, ['worktree', 'add', '-b', branch, path, baseRef])
  await recordProvenance({ path, createdAt: Date.now(), createdBy: 'operator', sourceRepo: root, branch, laneId: laneId ?? undefined })
  return withDependencies(root, { path, branch, baseBranch: baseRef })
}

/** `why`: the repository inside it that was not read, and the reason, when that is why it is not `valid`.
 *  `submoduleCommits`: see `unpushedInSubmodules`; null when git could not say. */
export interface WorktreeStatus { branch?: string; changes: number; valid: boolean; why?: string; submoduleCommits?: SubmoduleCommits[] | null; inside?: InsideWorktree }

/** Rejects when git does not answer in time (`diffLimits`), and is not `valid` when git answers with an
 *  error. Neither is "nothing to commit": closing a lane saves its unsaved work before it removes the
 *  worktree only when this counts any. `withInside` also looks for other checkouts in it, which reads
 *  every folder: for the confirmation of Discard. */
export async function worktreeStatus(path: string, withInside = false): Promise<WorktreeStatus> {
  let why: string | undefined
  const porcelain = await answerOrNull(plainInside(path).then(() => diffGit(path, unsavedStatus()), (e) => { if (e instanceof NotRead) why = e.message; throw e }))
  if (porcelain == null) return { valid: false, changes: 0, ...(why ? { why } : {}) }
  const branch = await diffGitOk(path, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const admin = await diffGitOk(path, ['rev-parse', '--absolute-git-dir'])
  const subs = admin ? await unpushedInSubmodules(admin).catch(() => null) : null
  return {
    valid: true, branch: branch || undefined, changes: porcelain.split('\n').filter(Boolean).length,
    ...(subs?.length === 0 ? {} : { submoduleCommits: subs }),
    ...(withInside ? { inside: insideWords(await checkoutInside(path, path)) } : {}),
  }
}

/** What the project page shows about a folder. It only informs, so it
 *  follows the user's settings for `git status`, and it reads nothing outside the folder: a project
 *  below a home folder that is kept in git would otherwise have all of it read, and macOS asks for
 *  access to Documents (Review #6517 U3). Rejects when git does not answer in time, and when it cannot read
 *  the status of a repository: that is not "no changes". */
export async function folderStatus(path: string): Promise<{ branch?: string; changes: number }> {
  const porcelain = await diffGitOk(path, ['status', '--porcelain=v1', '--', '.'])
  if (porcelain == null) {
    if (existsSync(join(path, '.git')) || await diffGitOk(path, ['rev-parse', '--is-inside-work-tree']) === 'true') throw new Error(`git could not read the status of ${path}`)
    return { changes: 0 }
  }
  const branch = await diffGitOk(path, ['rev-parse', '--abbrev-ref', 'HEAD'])
  return { branch: branch || undefined, changes: porcelain.split('\n').filter(Boolean).length }
}

/** `committed` and `uncommitted` say where a file's change is, and a file can have both. */
interface FileChange { path: string; status: string; added: number; removed: number; committed?: boolean; uncommitted?: boolean; folderFiles?: number }
export interface WorktreeDiff { branch?: string; files: FileChange[]; diff: string; baseMissing?: boolean; noRepo?: boolean; error?: string; moreFiles?: number; changedBack?: number; root?: string; newHidden?: 'setting' | 'home' }

// LIMITS OF A DIFF. The renderer gets it as one string and draws it, so without them one generated
// file, or a dependency folder nobody ignored, makes the window stop. A file past a limit stays in
// the list and its body says why it is not shown.
const FILE_DIFF_MAX = 1024 * 1024
const WHOLE_DIFF_MAX = 8 * 1024 * 1024
export const DIFF_MAX_FILES = 1000
const DIFF_BUFFER = 64 * 1024 * 1024
/** How long one git command, and reading the text of all the new files, may take. Without a limit on
 *  each step a read could never end (Review #6482 R1). An object, so a test can shorten it. */
export const diffLimits = { timeoutMs: 30_000 }

/** Git with a time limit, for a command that only reads. Output is not trimmed: a porcelain line starts
 *  with a space when the change is not staged. */
async function diffGit(cwd: string, asked: string[], fetch = false, timeout = diffLimits.timeoutMs): Promise<string> {
  try {
    const { args, env } = readOnly(asked, { fetch, env: { GIT_LITERAL_PATHSPECS: '1', LC_ALL: 'C' } })
    const { stdout } = await execFileAsync('git', args, { cwd, maxBuffer: DIFF_BUFFER, timeout, env })
    return stdout
  } catch (e) {
    const err = e as { stderr?: string; message?: string; killed?: boolean; code?: unknown }
    if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new DiffTooLarge()
    if (err.killed) throw new DiffTimedOut(`git took longer than ${diffLimits.timeoutMs / 1000} seconds`)
    throw new Error((err.stderr || err.message || String(e)).trim())
  }
}
class DiffTooLarge extends Error {}
class DiffTimedOut extends Error {}
/** For a question git may answer with a failure, given as null. Taking too long is no answer: read as
 *  one, it said that the base branch does not exist. */
const answerOrNull = (asked: Promise<string>): Promise<string | null> => asked.then((out) => out.trim(), (e) => {
  if (e instanceof DiffTimedOut) throw e
  return null
})
const diffGitOk = (cwd: string, args: string[], fetch = false): Promise<string | null> => answerOrNull(diffGit(cwd, args, fetch))

/** Settings that a download does not use, or that `readOnly` turns off. The files that an `include` names are
 *  listed with the rest, so they are looked at too. */
const NOT_FOR_FETCH = /^((filter|diff|merge|lfs|alias|include|includeif)\..*|core\.fsmonitor|extensions\.(partialclone|worktreeconfig)|remote\..*\.(promisor|partialclonefilter))$/s

/** Whether git may download the objects that a partial clone left out: only the Diff tab needs them, for the
 *  files as they were at the base. `false` when the repository is not a partial clone, `true` when it may, and
 *  otherwise the setting that forbids it. The download runs `ssh`, a credential helper and other programs that
 *  settings can name. The user's own settings may name them; the repository's may not, and neither may those
 *  of its submodules, because git goes into them with the same permission. */
async function blockedFetch(top: string, depth = 0): Promise<string | boolean> {
  const fields = (await diffGit(top, ['config', '--list', '--show-scope', '-z'])).split('\0')
  const own: Array<[string, string]> = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [name, ...value] = fields[i + 1].split('\n')
    if (fields[i] === 'local' || fields[i] === 'worktree') own.push([name, value.join('\n')])
  }
  if (!depth && !own.some(([name]) => /^(extensions\.partialclone|remote\..*\.promisor)$/s.test(name))) return false
  // `<helper>::<address>` runs the program `git-remote-<helper>`. Git takes a remote's name as an address too
  // (Review #6606 G3).
  const helper = (name: string, value: string) => /^remote\..*::/s.test(name)
    || (name === 'extensions.partialclone' || /^remote\..*\.(push)?url$/s.test(name)) && /^[^/]*::/.test(value)
  const other = own.find(([name, value]) => !(isPlain(name, value) || NOT_FOR_FETCH.test(name)) || helper(name, value))
  if (other) return other[0]
  if (depth > 10) return 'submodules'
  for (const sub of await gitlinks(top)) {
    const why = await blockedFetch(join(top, sub), depth + 1)
    if (why !== true) return why
  }
  return true
}

/** The submodules, and other repositories tracked as a link, that have a checkout in the one at `top`. */
async function gitlinks(top: string, where: string[] = [], timeout?: number): Promise<string[]> {
  return (await diffGit(top, [...where, 'ls-files', '--stage', '-z'], false, timeout)).split('\0').flatMap((entry) => {
    const sub = /^160000 [^\t]*\t(.+)$/s.exec(entry)?.[1]
    return sub && existsSync(join(top, sub, '.git')) ? [sub] : []
  })
}

/** Checkouts with a read of a new file that is past its limit and still running, for example on a
 *  network disk that is gone. Such a read cannot be stopped and holds one of the few threads that all
 *  file work in main shares, so no other new file is read there until it ends. */
const stuckReads = new Set<string>()
/** `work`, or null when it is not done in `ms`. */
async function doneIn<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([work, new Promise<null>((r) => { timer = setTimeout(() => r(null), ms) })])
  } finally {
    clearTimeout(timer)
  }
}

const PAST_LIMIT = `all the changes together are over ${WHOLE_DIFF_MAX / 1024 / 1024} MB.`
const megabytes = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`
/** A name as it is listed. The diff is read line by line, so a line break in a name is written out. */
const listed = (path: string) => path.replace(/\n/g, '\\n')
const ESCAPES: Record<string, string> = { '\x07': 'a', '\b': 'b', '\t': 't', '\n': 'n', '\v': 'v', '\f': 'f', '\r': 'r', '"': '"', '\\': '\\' }
/** A name as git writes it in a header: in quotes when it has a control character, a quote or a
 *  backslash (`core.quotePath=false`). */
function gitQuoted(name: string): string {
  // eslint-disable-next-line no-control-regex
  const inside = name.replace(/[\x00-\x1f\x7f"\\]/g, (c) => `\\${ESCAPES[c] ?? c.charCodeAt(0).toString(8).padStart(3, '0')}`)
  return inside === name ? name : `"${inside}"`
}
/** For `git diff`: nothing from the user's settings may change what is parsed here. */
const PLAIN_DIFF = ['--no-color', '--no-ext-diff', '--no-textconv', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/']

/** A file's block with no body, only a line that says why. */
const notShown = (path: string, why: string) => `diff --git a/${listed(path)} b/${listed(path)}\nNot shown: ${why}`

/** Git's own rule for a binary file: a zero byte near the start. Reads only that part. */
async function isBinary(path: string): Promise<boolean> {
  const file = await open(path)
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(8000), 0, 8000, 0)
    return buffer.subarray(0, bytesRead).includes(0)
  } finally {
    await file.close()
  }
}

/** The block of an untracked file, which `git diff` leaves out, and its line count. A file larger
 *  than `room`, what is left of the whole diff's limit, is not read. */
async function untrackedBlock(root: string, path: string, room: number): Promise<{ text: string; lines: number }> {
  const full = join(root, path)
  const name = listed(path)
  const head = `diff --git a/${name} b/${name}\nnew file\n--- /dev/null\n+++ b/${name}`
  try {
    const st = await lstat(full)
    if (st.isDirectory()) return { text: notShown(path, 'a git repository of its own.'), lines: 0 }
    if (!st.isFile() && !st.isSymbolicLink()) return { text: head, lines: 0 }
    if (st.size > FILE_DIFF_MAX) return { text: notShown(path, `the file is ${megabytes(st.size)}.`), lines: 0 }
    if (st.isFile() && st.size && await isBinary(full)) return { text: `${head}\nBinary files /dev/null and b/${name} differ`, lines: 0 }
    if (st.size > room) return { text: notShown(path, PAST_LIMIT), lines: 0 }
    const lines = (st.isSymbolicLink() ? await readlink(full) : await readFile(full, 'utf8')).split('\n')
    if (lines[lines.length - 1] === '') lines.pop()
    if (!lines.length) return { text: head, lines: 0 }
    return { text: `${head}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}`, lines: lines.length }
  } catch {
    return { text: head, lines: 0 } // deleted since `git status`
  }
}

/** The changes in the checkout at `path`. Against HEAD by default. With a `base`, from the
 *  MERGE-BASE instead, which spans the lane's committed work too: an agent that commits would
 *  otherwise read as "no changes". A base that git cannot resolve (renamed, deleted, unrelated
 *  history) falls back to HEAD and says so in `baseMissing`: silently, a fully committed lane read as
 *  "0 files" (Review M4). A failure comes back as `error`, never as an empty list. */
export async function worktreeDiff(path: string, base?: string): Promise<WorktreeDiff> {
  try {
    return await readDiff(path, base)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (/not a git repository/i.test(message)) return { files: [], diff: '', noRepo: true }
    if (/must be run in a work tree/i.test(message)) return { files: [], diff: '', error: 'this folder is a bare git repository, which has no working files' }
    if (e instanceof DiffTimedOut) return { files: [], diff: '', error: message }
    if (!(await pathExists(path))) return { files: [], diff: '', error: 'the folder no longer exists' }
    return { files: [], diff: '', error: message }
  }
}

/** A new folder. `rows` is how many rows its files take now, `total` how many files it holds. */
interface NewFolder { path: string; parent?: NewFolder; folders: Map<string, NewFolder>; rows: number; total: number; oneRow?: boolean }

/** The folder to make one row, from the largest new folder down. It goes into a folder while a few large
 *  ones (each a fifth of its files or more) hold most of it: a new `app` with `node_modules` inside gives
 *  `node_modules`, and the lane's own files in `app` stay listed (Review #6495 D1). `node_modules` itself
 *  is many small folders, so it is not taken apart. */
function folderToFold(top: NewFolder): NewFolder {
  for (let at = top; ;) {
    const large = [...at.folders.values()].filter((f) => !f.oneRow && f.rows > 1 && f.rows >= at.rows / 5)
    if (large.reduce((n, f) => n + f.rows, 0) <= at.rows / 2) return at
    at = large.reduce((x, f) => (f.rows > x.rows ? f : x))
  }
}

/** What is new and not added, file by file while that fits in `room` rows. Past that a large new folder
 *  is one row with its count, then the next, largest first, until it fits: an unignored `node_modules`
 *  took every row and left out the lane's own new files (Review #6475 M1), and a folder made one row
 *  when there is room hides work that cannot be read before a commit (Review #6482 M1b). `entries` is
 *  what `git status` lists, which names a new folder once, with a slash at the end. */
async function newFiles(path: string, entries: string[], room: number, only: string[]): Promise<Array<{ path: string; folderFiles?: number }>> {
  const tops = new Map<string, NewFolder>(entries.filter((e) => e.endsWith('/')).map((e) => [e, { path: e, folders: new Map(), rows: 0, total: 0 }]))
  if (!tops.size) return entries.map((e) => ({ path: e }))
  const filesIn = new Map<string, Array<{ path: string; folder: NewFolder }>>()
  for (const file of (await diffGit(path, ['ls-files', '--others', '--exclude-standard', '-z', ...only])).split('\0')) {
    let folder: NewFolder | undefined
    let top = ''
    for (let at = file.indexOf('/'); at >= 0; at = file.indexOf('/', at + 1)) {
      const name = file.slice(0, at + 1)
      if (!folder) {
        folder = tops.get(name)
        top = name
      } else if (at < file.length - 1) { // a repository inside is listed with a slash at the end: one entry
        let inner = folder.folders.get(name)
        if (!inner) folder.folders.set(name, inner = { path: name, parent: folder, folders: new Map(), rows: 0, total: 0 })
        folder = inner
      }
    }
    if (!folder) continue
    for (let f: NewFolder | undefined = folder; f; f = f.parent) { f.rows++; f.total++ }
    const list = filesIn.get(top)
    if (list) list.push({ path: file, folder })
    else filesIn.set(top, [{ path: file, folder }])
  }

  let rows = entries.length - tops.size
  for (const top of tops.values()) rows += top.rows
  while (rows > room) {
    let largest: NewFolder | undefined
    for (const top of tops.values()) if (top.rows > (largest?.rows ?? 1)) largest = top
    if (!largest) break
    const fold = folderToFold(largest)
    fold.oneRow = true
    const less = fold.rows - 1
    for (let f: NewFolder | undefined = fold; f; f = f.parent) f.rows -= less
    rows -= less
  }

  const listed = new Set<NewFolder>()
  return entries.flatMap((e) => {
    if (!tops.has(e)) return [{ path: e }]
    return (filesIn.get(e) ?? []).flatMap((file): Array<{ path: string; folderFiles?: number }> => {
      let row: NewFolder | undefined
      for (let f: NewFolder | undefined = file.folder; f; f = f.parent) if (f.oneRow) row = f
      if (!row) return [{ path: file.path }]
      if (listed.has(row)) return []
      listed.add(row)
      return [{ path: row.path, folderFiles: row.total }]
    })
  })
}

async function readDiff(folder: string, base?: string): Promise<WorktreeDiff> {
  const path = await topOf(folder)
  const fetch = await blockedFetch(path)
  try {
    return await diffAt(path, folder, fetch === true, base)
  } catch (e) {
    if (typeof fetch !== 'string' || e instanceof DiffTimedOut) throw e
    throw new Error(`${e instanceof Error ? e.message : e}. This is a partial clone, and Operator does not download what it left out, because its git settings have ${JSON.stringify(fetch)}`)
  }
}

const topOf = async (folder: string, timeout?: number): Promise<string> => (await diffGit(folder, ['rev-parse', '--show-toplevel'], false, timeout)).replace(/\n$/, '')

async function diffAt(path: string, folder: string, fetch: boolean, base?: string): Promise<WorktreeDiff> {
  await plainInside(path)
  const ask = (args: string[]) => diffGit(path, args, fetch)
  // From the top of the checkout: git names files from there, and some commands list only what is
  // under the folder they run in. A lane can work in a subfolder of its project.
  // A HOME FOLDER THAT IS A REPOSITORY, as some people keep their settings files. A project below it
  // without a repository of its own gets the changes in its own folder, not the user's documents
  // (Review #6482 N1). For the home folder itself the new files are not looked for: that goes through
  // all of it, on every read, and macOS asks the user before some of its folders are read.
  const home = homedir()
  const inHome = !!home.trim() && containsPath(path, home)
  const below = inHome && !containsPath(folder, home) ? relative(path, realOf(folder)) : ''
  const only = below ? ['--', below] : []
  // Without a base the list is what is not committed, as `git status` gives it, so it follows the
  // user's setting that hides new files. A lane's own branch is merged with them, so there they show.
  const newHidden = inHome && !below ? 'home' as const
    : !base && /^(no|false|off|0)$/i.test(await diffGitOk(path, ['config', '--get', 'status.showUntrackedFiles']) ?? '') ? 'setting' as const : undefined
  // `-z`: paths unquoted.
  const status = (await ask(['status', '--porcelain', '-z', `--untracked-files=${newHidden ? 'no' : 'normal'}`, ...only])).split('\0')
  const mergeBase = base ? await diffGitOk(path, ['merge-base', base, 'HEAD'], fetch) : null
  const baseMissing = !!base && mergeBase == null
  // Without a commit yet there is no HEAD, and every file is new against git's empty tree.
  const against = mergeBase ?? (await diffGitOk(path, ['rev-parse', '--verify', '--quiet', 'HEAD']) ? 'HEAD' : (await diffGit(path, ['hash-object', '-t', 'tree', '/dev/null'])).trim())
  const branch = await diffGitOk(path, ['rev-parse', '--abbrev-ref', 'HEAD'])

  const uncommitted = new Set<string>()
  const untracked: string[] = []
  for (let i = 0; i < status.length; i++) {
    if (!status[i]) continue
    const code = status[i].slice(0, 2)
    const file = status[i].slice(3)
    if (code === '??') untracked.push(file)
    else uncommitted.add(file)
    // A staged rename gives its new path, then the old one as a field of its own.
    if (/[RC]/.test(code)) i++
  }
  const committed = new Set(mergeBase ? (await ask(['diff', '--name-only', '--no-renames', '-z', mergeBase, 'HEAD', ...only])).split('\0') : [])

  // THE STATUS LETTER COMES FROM THE DIFF SHOWN, not from `git status`. Against a base the list
  // holds committed files too, which `git status` never sees: every one used to read `M`, even
  // one the lane created, deleted or renamed (Review L1). A rename is listed under its NEW path,
  // the path of its block in the diff, so DiffBody finds its body: `-z` gives a rename's two paths
  // as separate fields.
  const files = new Map<string, FileChange>()
  /** The first line of each file's block, and the file. The line alone does not say which: names with
   *  a quote or a tab are escaped in it, and one may contain ` b/` (Review #6475 L3). */
  const headers = new Map<string, { path: string; plain: boolean }>()
  const ns = (await ask(['diff', against, '--name-status', '-z', ...only])).split('\0')
  for (let i = 0; i < ns.length; i++) {
    const letter = ns[i]?.[0]
    if (!letter) continue
    const from = ns[(i += 1)]
    const file = /[RC]/.test(letter) ? ns[(i += 1)] : from
    if (!file) continue
    const [a, b] = [gitQuoted(`a/${from}`), gitQuoted(`b/${file}`)]
    headers.set(`diff --git ${a} ${b}`, { path: file, plain: !a.startsWith('"') && !b.startsWith('"') && (from === file || !`${from}${file}`.includes(' b/')) })
    files.set(file, { path: listed(file), status: `${letter} `, added: 0, removed: 0, committed: committed.has(file), uncommitted: uncommitted.has(file) })
  }

  const nums = (await ask(['diff', against, '--numstat', '-z', ...only])).split('\0')
  for (let i = 0; i < nums.length; i++) {
    const cols = /^(\d+|-)\t(\d+|-)\t([^]*)$/.exec(nums[i]) // the name may have tabs of its own
    if (!cols) continue
    // A rename leaves the path field empty and gives `old` and `new` as the next two fields.
    const entry = files.get(cols[3] || nums[(i += 2)])
    if (!entry) continue
    entry.added = Number.parseInt(cols[1], 10) || 0
    entry.removed = Number.parseInt(cols[2], 10) || 0
  }

  let blocks: string[]
  try {
    const text = await ask(['-c', 'core.quotePath=false', 'diff', against, ...PLAIN_DIFF, ...only])
    // Inside a file every line has its own first character, so this is only ever a new file.
    blocks = []
    let last = ''
    for (const block of text ? text.replace(/\n$/, '').split(/\n(?=diff --git )/) : []) {
      const end = block.indexOf('\n')
      const header = end < 0 ? block : block.slice(0, end)
      // A file that became a link, or the other way round, has two blocks: gone, then new.
      if (header === last) {
        const at = block.indexOf('\n@@')
        if (at >= 0) blocks[blocks.length - 1] += block.slice(at)
        continue
      }
      last = header
      const file = headers.get(header)
      blocks.push(!file || file.plain ? block : `diff --git a/${listed(file.path)} b/${listed(file.path)}${block.slice(header.length)}`)
    }
  } catch (e) {
    if (!(e instanceof DiffTooLarge)) throw e
    blocks = [...files.keys()].map((f) => notShown(f, `all the changes together are over ${megabytes(DIFF_BUFFER)}.`))
  }

  const room = Math.max(0, DIFF_MAX_FILES - files.size)
  const added = await newFiles(path, untracked, room, only)
  const moreFiles = Math.max(0, files.size - DIFF_MAX_FILES) + added.slice(room).reduce((n, f) => n + (f.folderFiles ?? 1), 0)
  blocks.length = Math.min(blocks.length, DIFF_MAX_FILES)
  // The limits apply as the text is collected, so a new file past them is never read: 600 files of
  // 1 MB took 745 MB of memory on every read (Review #6475 L2).
  let size = 0
  const limited = (block: string): string => {
    const why = block.length > FILE_DIFF_MAX ? `the changes of this file are ${megabytes(block.length)}.`
      : size + block.length > WHOLE_DIFF_MAX ? PAST_LIMIT : null
    if (!why) { size += block.length; return block }
    const at = block.indexOf('\n@@')
    return `${at < 0 ? block.slice(0, block.indexOf('\n')) : block.slice(0, at)}\nNot shown: ${why}`
  }
  blocks = blocks.map(limited)
  const readUntil = Date.now() + diffLimits.timeoutMs
  let tooSlow = stuckReads.has(path)
  for (const { path: file, folderFiles } of added.slice(0, room)) {
    if (folderFiles) {
      blocks.push(notShown(file, `a new folder with ${folderFiles.toLocaleString('en-US')} files.`))
      files.set(file, { path: listed(file), status: '??', added: 0, removed: 0, committed: false, uncommitted: true, folderFiles })
      continue
    }
    let read: { text: string; lines: number } | null = null
    if (!tooSlow) {
      const reading = untrackedBlock(path, file, WHOLE_DIFF_MAX - size)
      read = await doneIn(reading, readUntil - Date.now())
      if (!read) {
        tooSlow = true
        stuckReads.add(path)
        void reading.finally(() => stuckReads.delete(path))
      }
    }
    const { text, lines } = read ?? { text: notShown(file, 'reading the new files takes too long.'), lines: 0 }
    blocks.push(limited(text))
    // A file staged for deletion and written again is in both lists; its status stays the diff's.
    files.set(file, { path: listed(file), status: '??', added: lines, removed: 0, committed: committed.has(file), uncommitted: true })
  }

  // Committed by the lane, then put back as it was: no change to show, but something to commit.
  const changedBack = mergeBase ? [...uncommitted].filter((f) => committed.has(f) && !files.has(f)).length : 0
  return {
    root: join(path, below), branch: branch || undefined, files: [...files.values()].slice(0, DIFF_MAX_FILES), diff: blocks.join('\n'),
    ...(baseMissing ? { baseMissing: true } : {}),
    ...(changedBack ? { changedBack } : {}),
    ...(newHidden ? { newHidden } : {}),
    ...(moreFiles ? { moreFiles } : {}),
  }
}

// --- removal, and the guard that has to come with it ---------------------------------------

/** Resolve a path to its real form, INCLUDING paths that do not exist yet.
 *
 *  `realpathSync` throws on a missing path, and the obvious fallback — return the lexical path —
 *  is a trap: on macOS `/tmp` really is `/private/tmp`, so comparing a resolved `/tmp` against a
 *  lexical `/tmp/repo` finds no relationship and `containsPath` answers "no". That answer is a
 *  lie in the direction of DELETION, which is the one direction this file must never lie in.
 *  (Caught by a test: `dangerousRemovalReason('/tmp', '/tmp/repo')` returned null.)
 *
 *  So: resolve the deepest ancestor that does exist, then re-append the rest. Both paths then
 *  live in the same namespace whether or not they exist. */
function realOf(p: string): string {
  const abs = resolvePath(p)
  const tail: string[] = []
  let cur = abs
  for (;;) {
    try { return tail.length ? join(realpathSync(cur), ...tail) : realpathSync(cur) } catch { /* walk up */ }
    const parent = resolvePath(cur, '..')
    if (parent === cur) return abs // reached the root without finding anything real
    tail.unshift(cur.slice(parent.length).replace(/^[/\\]/, ''))
    cur = parent
  }
}
const samePath = (a: string, b: string) => realOf(a) === realOf(b)
export const containsPath = (parent: string, child: string) => {
  const p = realOf(parent), c = realOf(child)
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep)
}

/** WHY A REMOVAL MIGHT BE REFUSED. `null` = safe to proceed.
 *
 *  Every rule is a path shape that would otherwise have deleted something that is not a
 *  worktree. The home-shaped rules run on the LEXICAL path as well as the resolved one, because
 *  macOS firmlinks `/home` to `/System/Volumes/Data/home` and a resolved-only check waves
 *  `/home` straight through. */
export function dangerousRemovalReason(worktreePath: string, repo?: string): string | null {
  if (!worktreePath.trim()) return 'path is empty'
  if (repo && samePath(worktreePath, repo)) return 'path is the repository itself'
  const real = realOf(worktreePath)
  if (real === sep) return 'path is the filesystem root'
  if (repo && containsPath(worktreePath, repo)) return `path contains the repository (${realOf(repo)})`
  const home = homedir()
  if (home.trim() && containsPath(worktreePath, home)) return `path contains $HOME (${realOf(home)})`
  for (const form of [resolvePath(worktreePath), real]) {
    if (form === '/home' || form === '/root') return `path is ${form}`
    const c = form.split(sep).filter(Boolean)
    if (c.length === 2 && (c[0].toLowerCase() === 'home' || c[0].toLowerCase() === 'users')) {
      return `path is a user home directory (${form})`
    }
  }
  return null
}

/** A REGISTERED PROJECT IS NEVER A REMOVAL TARGET. Refuses a path that is, or contains, any project
 *  path in `projects.json`. Lanes without their own worktree run in the project's main checkout, so
 *  a close or cleanup that mistook that checkout for a worktree would delete the project itself.
 *  LIMIT: `loadProjects` reads a missing or corrupt file as `[]`, so then this guard has nothing to
 *  compare against. `dangerousRemovalReason` still refuses the source repo itself and `$HOME`. */
export async function projectPathReason(path: string): Promise<string | null> {
  const projects = await loadProjects()
  for (const p of Array.isArray(projects) ? projects : []) {
    const projectPath = (p as { path?: unknown })?.path
    if (typeof projectPath !== 'string' || !projectPath.trim()) continue
    if (containsPath(path, projectPath)) {
      return samePath(path, projectPath)
        ? `path is a registered project (${projectPath})`
        : `path contains a registered project (${projectPath})`
    }
  }
  return null
}

/** What is inside a worktree besides its own checkout. `nested`: another checkout that a removal must not
 *  take, whoever asks. `spare`: only checkouts that hold nothing of their own (`keepsCheckout`), such as the
 *  dependencies a build downloaded; a person can confirm that they go too, and no automatic removal takes
 *  them (Review #6544 W4). `changed` are the ones in `node_modules` with an uncommitted change, which a
 *  person can confirm as well: a build output there is enough for one (Review #6562 X3). `unknown`, with the spare ones that were found before it stopped.
 *
 *  The unknown is an answer of its own. `null` used to mean four different things — the walk finished, it hit
 *  a budget, it hit a depth limit, or it could not open a directory. Three of those are "I do
 *  not know" wearing the costume of "nothing is nested", and the lie is in the direction of
 *  deletion. */
export type Nesting = { kind: 'clean' } | { kind: 'nested'; what: string } | { kind: 'spare'; paths: string[]; changed?: string[] } | { kind: 'unknown'; why: string; paths?: string[]; changed?: string[] }

/** Registered worktrees of `repo`, straight from git. A THROW when git cannot answer, which is
 *  the point: an empty list would read as "nothing is nested" to every caller. */
async function registeredWorktrees(repo: string): Promise<string[]> {
  const out = await readGit(repo, ['worktree', 'list', '--porcelain'])
  return out.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length).trim())
}

/** Is another registered worktree of this repo living INSIDE the one we are about to remove? */
async function nestedRegisteredWorktree(worktreePath: string, repo: string): Promise<Nesting> {
  let list: string[]
  try { list = await registeredWorktrees(repo) } catch (e) { return { kind: 'unknown', why: `git could not list worktrees: ${e}` } }
  for (const other of list) {
    if (samePath(other, worktreePath)) continue
    if (containsPath(worktreePath, other)) return { kind: 'nested', what: `another registered worktree (${other})` }
  }
  return { kind: 'clean' }
}

/** A walk of every folder for a `.git` that is not ours, ignored folders too, because a clone can be in one.
 *  Only `target` is left out by name. A clone in `node_modules` is part of the installed dependencies, so it
 *  counts only when it holds something of its own: it went without a word (Review #6544 W7). There is no limit on how many
 *  entries it reads: with one, a worktree of more than 4,000 files could never be removed (Review #6533
 *  V2). It stops after the time a git command gets, and then the answer is unknown. */
async function nestedCheckout(root: string): Promise<Nesting> {
  // What a removal deletes: the folder, and git's record of it with the submodules' repositories.
  const gone = [root, gitdirFromGitFile(regularFile(join(root, '.git')) ?? '', root)].filter((p): p is string => !!p)
  const until = Date.now() + diffLimits.timeoutMs
  let unknown: string | undefined
  const checkouts: string[] = []
  let folders = [root]
  while (folders.length) {
    if (Date.now() > until) { unknown = `reading its folders took longer than ${diffLimits.timeoutMs / 1000} seconds`; break }
    const batch = folders.slice(0, 32)
    folders = folders.slice(32)
    const read = await Promise.all(batch.map((dir) => readdir(dir, { withFileTypes: true }).then((entries) => ({ dir, entries }), (e) => ({ dir, entries: null, e }))))
    for (const r of read) {
      if (!r.entries) { unknown ??= `cannot read ${r.dir}: ${r.e}`; continue }
      for (const e of r.entries) {
        if (!e.isDirectory()) continue
        if (e.name === '.git') { if (r.dir !== root) checkouts.push(r.dir) }
        else if (e.name !== 'target') folders.push(join(r.dir, e.name))
      }
    }
  }
  const installed = (path: string) => path.split(sep).includes('node_modules')
  const all = checkouts.map((dir) => relative(root, dir)).sort()
  const paths = all.filter((path) => !installed(path))
  // Fails when it ignores none of them, and when it cannot say. Not `diffGit`, whose literal paths it rejects.
  const ignored = paths.length ? (await readGitOk(root, ['-c', 'core.quotePath=false', 'check-ignore', '--', ...paths]) ?? '').split('\n') : []
  const changed: string[] = []
  for (let i = 0; i < all.length; i += 8) {
    const kept = await Promise.all(all.slice(i, i + 8).map(async (path) => {
      // A published package can contain a `.git` folder that is not a repository.
      if (installed(path) && !existsSync(join(root, path, '.git', 'HEAD'))) return null
      const why = installed(path) || ignored.includes(path)
        ? await keepsCheckout(join(root, path), gone, installed(path) ? () => { changed.push(path) } : undefined)
        : 'that git does not ignore'
      return why && `a nested checkout (${join(root, path, '.git')}) ${why}`
    }))
    const what = kept.find(Boolean)
    if (what) return { kind: 'nested', what }
  }
  const more = changed.length ? { changed: changed.sort() } : {}
  if (unknown) return { kind: 'unknown', why: unknown, ...(paths.length ? { paths } : {}), ...more }
  return paths.length || changed.length ? { kind: 'spare', paths, ...more } : { kind: 'clean' }
}

// A REPOSITORY FOUND IN A FOLDER CAN RUN PROGRAMS. Its own settings can name one: a filter for its files, or
// the command that fetches an object it does not have. `git clone` copies no settings, but an unpacked
// archive with a `.git` folder brings its own, and this check runs without a question (Review #6562 X1).
// So its settings are read first, which runs nothing, and git asks nothing more in one with a setting that
// is not in `PLAIN_SETTING`. That list has the ones known to be harmless, and not the dangerous ones: a
// setting that a later version of git adds is then refused, not run.

/** A question asked in the folder of a checkout. Named, or git answers for the worktree around it when
 *  this is not a repository. */
const IN_CHECKOUT = ['--git-dir=.git', '--work-tree=.']
/** A question asked in the folder of a submodule's repository. Its settings name the folder of the
 *  submodule, and git fails when that is gone; none of the questions is about the files in it. */
const IN_REPO = ['--git-dir=.', '--work-tree=.']
const askRepo = (repo: string, args: string[]): Promise<string> => diffGit(repo, [...IN_REPO, ...args])
const askRepoOk = (repo: string, args: string[]): Promise<string | null> => answerOrNull(askRepo(repo, args))

/** Settings that name no program and no other file with settings: what `git clone`, `git submodule`,
 *  SwiftPM and common editors write, and the ones that hold only a number, yes or no (Review of
 *  worktree-loss-followups, Y1). The part between the dots can be anything. */
const PLAIN_SETTING = new RegExp(`^(${[
  'core\\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol|longpaths|worktree)',
  'extensions\\.objectformat', 'user\\.(name|email|signingkey)', 'commit\\.gpgsign', 'pull\\.(rebase|ff)', 'push\\.(default|autosetupremote)',
  'advice\\..*', 'gc\\.(auto|autodetach|autopacklimit)', 'fetch\\.(prune|prunetags|parallel|recursesubmodules|writecommitgraph)', 'tag\\.gpgsign',
  'core\\.(abbrev|bigfilethreshold|commitgraph|compression|fscache|loosecompression|multipackindex|preloadindex|protecthfs|protectntfs|quotepath|sparsecheckout|sparsecheckoutcone|untrackedcache)',
  'index\\.(skiphash|sparse|threads|version)', 'pack\\.(compression|threads)', 'rebase\\.(autosquash|autostash)', 'submodule\\.(fetchjobs|recurse)',
  'lfs\\.(repositoryformatversion|.*\\.(access|locksverify))', 'maintenance\\.(auto|strategy)', 'http\\.(.*\\.)?(sslverify|postbuffer|lowspeedlimit|lowspeedtime|maxrequests)',
  'remote\\.(pushdefault|.*\\.(url|pushurl|fetch|tagopt|prune|mirror|gh-resolved))', 'branch\\..*', 'submodule\\.(active|.*\\.(url|active))',
].join('|')})$`, 's')
/** The same for a setting that is harmless only with some values: `submodule.<name>.update` can also be a command. */
const isPlain = (name: string, value: string): boolean => PLAIN_SETTING.test(name) || name === 'core.fsmonitor' && value === 'false'
  || /^submodule\..*\.update$/s.test(name) && /^(checkout|rebase|merge|none)$/.test(value)

/** The settings of a repository, as `name` and value. Throws when one is not harmless. An `include` is not
 *  followed, and is not harmless. */
async function plainSettings(cwd: string, where: string[]): Promise<Array<[string, string]>> {
  const all = (await diffGit(cwd, [...where, 'config', '--local', '--list', '-z'])).split('\0').filter(Boolean).map((s): [string, string] => {
    const end = s.indexOf('\n')
    return end < 0 ? [s, ''] : [s.slice(0, end), s.slice(end + 1)]
  })
  const other = all.find(([name, value]) => !isPlain(name, value))
  if (other) throw new Error(`its git settings have ${JSON.stringify(other[0].slice(0, 80))}, and Operator runs git only where every setting is known to be harmless`)
  return all
}

/** Throws unless git can be asked about the checkout in `dir` without running a program that it names.
 *  `git status` also asks in every submodule that has a checkout, so theirs are read too, through the
 *  `.git` that git itself would follow; and those of the repositories in its `.git/modules`. */
async function onlyPlainSettings(dir: string, depth = 0): Promise<void> {
  if (depth > 10) throw new Error('it has more than 10 levels of submodules')
  const settings = await plainSettings(dir, IN_CHECKOUT)
  // Git reads the files of a submodule where its settings say they are. `IN_CHECKOUT` decides that only for
  // the repository it is used in, so another place would be read here, a home folder too (the same review, Y2).
  if (depth && settings.some(([name, value]) => name === 'core.worktree' && !samePath(resolvePath(repositoryOf(dir), value), dir))) {
    throw new Error('its git settings have "core.worktree" for another folder than its own')
  }
  await plainLinks(dir, IN_CHECKOUT, depth)
  if (depth === 0) await plainModules(join(dir, '.git'))
}
/** The repository of the checkout in `dir`: its `.git`, or the folder that a `.git` file names. */
const repositoryOf = (dir: string): string => gitdirFromGitFile(regularFile(join(dir, '.git')) ?? '', dir) ?? join(dir, '.git')
async function plainLinks(top: string, where: string[], depth: number, timeout?: number): Promise<void> {
  for (const sub of await gitlinks(top, where, timeout)) await plainRepository(top, sub, 'submodule', depth)
}
const plainRepository = (top: string, at: string, what: string, depth: number): Promise<void> =>
  onlyPlainSettings(join(top, at), depth + 1).catch((e) => {
    throw e instanceof DiffTimedOut ? e : new NotRead(`the ${what} ${at} was not read: ${e instanceof Error ? e.message : e}`)
  })
/** A repository inside a lane's worktree that git was not asked about. The message names it and the reason. */
class NotRead extends Error {}

/** Throws when git, asked about the lane's worktree at `path`, would go into a submodule, or another
 *  repository tracked as a link, whose settings are not all harmless. Ask it before every command that looks at
 *  the files there; its answer is then "not known". `adding` is for `git add`, which makes a link of a
 *  repository it finds. `noLimit` is for the overview, which waits for git as long as it takes. Nothing is
 *  asked for the project's own folder: its settings are the user's. */
export async function plainInside(path: string, { adding = false, noLimit = false } = {}): Promise<void> {
  if (!containsPath(worktreeRoot(), path)) return
  const timeout = noLimit ? 0 : undefined
  const top = await topOf(path, timeout)
  await plainLinks(top, [], 0, timeout)
  if (!adding) return
  // A repository in it is listed with a slash at the end.
  for (const found of (await diffGit(top, ['ls-files', '--others', '--exclude-standard', '-z'])).split('\0')) {
    if (found.endsWith('/') && existsSync(join(top, found, '.git'))) await plainRepository(top, found.slice(0, -1), 'repository', 0)
  }
}
async function plainModules(holder: string): Promise<void> {
  for (const repo of await submoduleRepos(join(holder, 'modules'))) {
    await plainSettings(repo, IN_REPO)
    await plainModules(repo)
  }
}

/** The repository that git opens for the local path `at`, or undefined when there is none. For a worktree it
 *  is the one all of them share. */
function repositoryAt(at: string): string | undefined {
  for (const p of [join(at, '.git'), at, `${at}.git`, join(`${at}.git`, '.git')]) {
    const named = regularFile(p)
    const repo = named === null ? p : gitdirFromGitFile(named, dirname(p))
    if (!repo || !existsSync(join(repo, 'HEAD'))) continue
    const common = regularFile(join(repo, 'commondir'))?.trim()
    return common ? resolvePath(repo, common) : repo
  }
}

/** Where a remote's address leads: `null` for another place than the folders `gone`, else the repository in
 *  them, `''` when there is none. `from` is the folder that a relative path starts at. */
function deletedRemote(url: string, from: string, gone: readonly string[]): string | null {
  // A scheme, or `host:path`. `ext::<program>` and other helpers say nothing about a place.
  if (/^[^/]*::/.test(url)) throw new Error('a remote of it is not an address')
  const path = /^file:\/\//i.test(url) ? decodeURIComponent(url.replace(/^file:\/\/[^/]*/i, '')) : url
  if (path === url && /^[^/]*:/.test(url)) return null
  const at = resolvePath(from, path)
  const repo = repositoryAt(at)
  return gone.some((p) => containsPath(p, repo ?? at)) ? repo ?? '' : null
}

/** How many commits of the repository would exist nowhere once the folders `gone` are deleted, because the
 *  only remotes that have them are in there too (Review #6562 X2). Zero without such a remote. Such a remote
 *  still counts when it has the commits from a remote of its own outside: from its remote-tracking refs, so
 *  a mirror, whose refs say nothing about where a commit came from, does not.
 *
 *  `from` is the folder its relative addresses start at. */
async function onlyOnDeletedRemotes(repo: string, from: string, gone: readonly string[]): Promise<number> {
  const unborn = await noCommitYet(repo)
  const all = ['--ignore-missing', '--no-walk', ...(unborn ? [] : ['HEAD']), '--all', ...await leftWithoutBranch(repo, unborn)]
  // `tips` limits the question to these commits: the ones the checkout asks its remote about.
  const missing = async (at: string, base: string, tips: readonly string[] | null, depth: number): Promise<number> => {
    const settings = await plainSettings(at, IN_REPO)
    const remotes = settings.flatMap(([name, url]) => {
      const remote = /^remote\.(.+)\.(?:url|pushurl)$/s.exec(name)?.[1]
      return remote ? [{ remote, inside: deletedRemote(url, base, gone) }] : []
    })
    const inside = remotes.filter((r) => r.inside !== null)
    if (!inside.length && !tips) return 0
    // One name can stand for the branches of another here.
    if (remotes.some((r) => /[*?[\\/]/.test(r.remote))) throw new Error('the names of its remotes are not plain')
    const outside = remotes.filter((r) => !inside.some((i) => i.remote === r.remote)).map((r) => `--remotes=${r.remote}`)
    const asked = tips ?? (await askRepo(at, ['rev-list', ...all])).split('\n').filter(Boolean)
    if (!asked.length) return 0
    const left = Number((await askRepo(at, ['rev-list', '--count', ...asked, ...(outside.length ? ['--not', ...outside] : [])])).trim())
    if (!left) return 0
    for (const r of inside) {
      if (r.inside && depth < 3 && !await missing(r.inside, basename(r.inside) === '.git' ? dirname(r.inside) : r.inside, asked, depth + 1).catch(() => 1)) return 0
    }
    return left
  }
  return missing(repo, from, null, 0)
}

/** The same for every submodule repository in `holder`, and in those: the first number that is not zero. */
async function submodulesOnDeletedRemotes(holder: string, gone: readonly string[]): Promise<number> {
  for (const repo of await submoduleRepos(join(holder, 'modules'))) {
    const at = (await plainSettings(repo, IN_REPO)).find(([name]) => name === 'core.worktree')?.[1] ?? '.'
    const n = await onlyOnDeletedRemotes(repo, resolvePath(repo, at), gone) || await submodulesOnDeletedRemotes(repo, gone)
    if (n) return n
  }
  return 0
}

/** The checkout in `dir` never had a commit of its own, although its only remote is a mirror that is deleted
 *  with it. SwiftPM makes a checkout of every dependency like that, in `.build/checkouts`: it borrows all its
 *  objects from the mirror in `.build/repositories`, so a commit or a stash made there is an object of its own.
 *  Pushed to the mirror, that object can go away again, but HEAD's log still names the commit. Not seen: a
 *  commit that another clone, deleted since, pushed to the mirror. */
async function borrowedFromMirror(dir: string, gone: readonly string[]): Promise<boolean> {
  const repo = join(dir, '.git')
  const objects = join(repo, 'objects')
  for (const name of await readdir(objects)) {
    if (name !== 'info' && (await readdir(join(objects, name), { withFileTypes: true, recursive: true })).some((e) => !e.isDirectory())) return false
  }
  const moves = (await readFile(join(repo, 'logs', 'HEAD'), 'utf8').catch(() => '')).split('\n').filter(Boolean)
  if (!/\tclone: /.test(moves[0] ?? '') || !moves.every((line) => /^[^\t]*\t(clone|checkout): /.test(line))) return false
  const urls = async (at: string, where: string[]) => (await plainSettings(at, where)).filter(([name]) => /^remote\..*\.(push)?url$/s.test(name))
  const own = await urls(dir, IN_CHECKOUT)
  const mirror = own.length === 1 ? deletedRemote(own[0][1], dir, gone) : null
  if (!mirror) return false
  const borrowed = (await readFile(join(objects, 'info', 'alternates'), 'utf8').catch(() => '')).split('\n').filter(Boolean)
  if (borrowed.length !== 1 || !samePath(resolvePath(objects, borrowed[0]), join(mirror, 'objects'))) return false
  const itself = await plainSettings(mirror, IN_REPO)
  const outside = await urls(mirror, IN_REPO)
  return itself.some(([name, value]) => /^remote\..*\.mirror$/s.test(name) && value === 'true')
    && outside.length > 0 && outside.every(([, url]) => deletedRemote(url, mirror, gone) === null)
}

/** Why the checkout in `dir` must not go with the worktree around it, or null when it holds nothing that
 *  its remotes do not have: the rule for submodules, and no uncommitted change. In doubt it is kept. With
 *  `onChanges`, a change is told to it and is no reason. */
async function keepsCheckout(dir: string, gone: readonly string[], onChanges?: () => void): Promise<string | null> {
  const repo = join(dir, '.git')
  try {
    if ((await readdir(join(repo, 'worktrees')).catch(() => [])).length) return 'that has worktrees of its own'
    await onlyPlainSettings(dir)
    const changes = (await diffGit(dir, [...IN_CHECKOUT, ...unsavedStatus()])).split('\n').filter(Boolean).length
    if (changes && !onChanges) return `with ${changes} uncommitted change${changes === 1 ? '' : 's'}`
    const commits = await ownCommits(repo, (await cameFromRemote(repo, new Set())).tags)
    if (commits) return `with ${commits} commit${commits === 1 ? '' : 's'} that ${commits === 1 ? 'is' : 'are'} on no remote`
    const deleted = (changes || !await borrowedFromMirror(dir, gone) ? await onlyOnDeletedRemotes(repo, dir, gone) : 0) || await submodulesOnDeletedRemotes(repo, gone)
    if (deleted) return `with ${deleted} commit${deleted === 1 ? '' : 's'} that ${deleted === 1 ? 'is' : 'are'} on no remote outside the folder`
    const subs = await unpushedInSubmodules(repo)
    if (subs.length) return `with ${submoduleCommitsText(subs)}`
    if (changes) onChanges?.()
    return null
  } catch (e) {
    return `that git could not check: ${e instanceof Error ? e.message : e}`
  }
}

/** Another checkout inside a folder, for its removal and for the overview: `nested` is refused whoever asks,
 *  `spare` and `unknown` need a person's confirmation. */
export async function checkoutInside(path: string, repo?: string): Promise<Nesting> {
  const registered = repo ? await nestedRegisteredWorktree(path, repo) : undefined
  return registered && registered.kind !== 'clean' ? registered : nestedCheckout(path)
}

/** The same for the renderer: why no removal is possible, why it is not known, and which checkouts a
 *  confirmed removal deletes too. */
export interface InsideWorktree { blocked?: string; unchecked?: string; checkouts?: string[]; changedCheckouts?: string[] }
export const insideWords = (n: Nesting): InsideWorktree => ({
  ...(n.kind === 'nested' ? { blocked: `it contains ${n.what}` } : {}),
  ...(n.kind === 'unknown' ? { unchecked: n.why } : {}),
  ...('paths' in n && n.paths?.length ? { checkouts: n.paths } : {}),
  ...('changed' in n && n.changed ? { changedCheckouts: n.changed } : {}),
})

/** Throws unless the checkouts inside a folder, or the missing answer about them, let it be removed. */
async function refuseCheckouts(path: string, repo: string | undefined, confirmed: boolean): Promise<void> {
  const scan = await checkoutInside(path, repo)
  if (scan.kind === 'nested') throw new Error(`Refusing to remove worktree ${path}: it contains ${scan.what}`)
  if (confirmed) return
  if (scan.kind === 'spare') throw new UnsavedWorkError(path, `it contains ${checkoutsText(scan.paths, scan.changed)}`, false)
  if (scan.kind === 'unknown') throw new UnsavedWorkError(path, `Operator could not check it for another checkout: ${scan.why}`, true)
}

/** A removal refused because of what it would lose. `left` says what, as the end of a sentence;
 *  `unread` is set when that is not known. */
export class UnsavedWorkError extends Error {
  constructor(path: string, readonly left: string, readonly unread: boolean) {
    super(`Refusing to remove worktree ${path}: ${left}`)
  }
}

/** What removing the worktree would lose, or null. `admin` is git's record of it. */
async function unsavedLeft(path: string, admin: string, savedElsewhere?: () => Promise<boolean>): Promise<{ what: string; unread?: true } | null> {
  const subs = await unpushedInSubmodules(admin).catch(() => null)
  const changed = await plainInside(path).then(() => diffGit(path, [...unsavedStatus(), '-z'])).then(statusEntries, () => null)
  if (!changed) return { what: 'git could not say whether it has unsaved work', unread: true }
  if (changed.length && !await savedElsewhere?.()) {
    const names = changed.slice(0, 3).map((e) => listed(e.path)).join(', ')
    return { what: `it still has ${changed.length} uncommitted change${changed.length === 1 ? '' : 's'} (${names}${changed.length > 3 ? ', …' : ''})` }
  }
  if (!subs) return { what: 'git could not say whether its submodules have commits that are on no remote', unread: true }
  return subs.length ? { what: `it has ${submoduleCommitsText(subs)}` } : null
}

/** Every submodule repository in `modules`, not the ones inside those: a submodule keeps its own in a
 *  `modules` folder in its repository. A submodule's name can have slashes. One the worktree no longer
 *  checks out is still there. */
async function submoduleRepos(modules: string): Promise<string[]> {
  let entries
  try { entries = await readdir(modules, { withFileTypes: true }) } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw e
  }
  const found: string[] = []
  for (const e of entries) {
    if (!e.isDirectory()) continue
    const dir = join(modules, e.name)
    if (existsSync(join(dir, 'HEAD'))) found.push(dir)
    else found.push(...await submoduleRepos(dir))
  }
  return found
}

/** The first two lines of HEAD's log in a repository or in git's record of a worktree. */
const firstMoves = async (repo: string): Promise<string[]> =>
  (await readFile(join(repo, 'logs', 'HEAD'), 'utf8').catch(() => '')).split('\n', 2)

/** The commits that `commit` has its submodules at. */
async function pinnedIn(repo: string, commit: string | undefined): Promise<Set<string>> {
  const tree = commit && await askRepoOk(repo, ['ls-tree', '-r', commit])
  return new Set([...(tree || '').matchAll(/^160000 commit ([0-9a-f]+)/gm)].map((m) => m[1]))
}

/** What a submodule's repository has from its remote besides the remote's branches: the tags, and the
 *  commit the project points at. Both can be on no branch there (Review #6533 V1).
 *
 *  `pin`: `git submodule update` clones and then checks the commit out by its full id, which is the second
 *  line of HEAD's log. After `git submodule add` that line is the first checkout the lane makes, which can
 *  be a commit of its own, so the id must also be in `pinned`: what the project pointed at before the lane
 *  did anything (Review #6544 W1). The time between the lines says nothing, because git clones every
 *  submodule before it checks out the first. */
async function cameFromRemote(repo: string, pinned: ReadonlySet<string>): Promise<{ pin?: string; tags: string[] }> {
  const [cloned, moved] = await firstMoves(repo)
  if (!/^0+ .*\tclone: /.test(cloned)) return { tags: [] }
  const at = /^[0-9a-f]+ ([0-9a-f]+) .*\tcheckout: moving from .* to ([0-9a-f]+)$/.exec(moved ?? '')
  return { pin: at && at[1] === at[2] && pinned.has(at[1]) ? at[1] : undefined, tags: await tagsOfClone(repo) }
}

/** The commits of the tags the clone wrote to `packed-refs`. It does that before it makes the folder for
 *  the logs, which is never made again; a file written later can hold a tag made here. Compared by the
 *  file system's own times: in whole seconds, a tag packed right after the checkout was taken for the
 *  remote's (Review #6544 W5). */
async function tagsOfClone(repo: string): Promise<string[]> {
  const packed = join(repo, 'packed-refs')
  const [file, logs] = await Promise.all([packed, join(repo, 'logs')].map((p) => stat(p, { bigint: true }).catch(() => null)))
  if (!file || !logs || file.ctimeNs > logs.birthtimeNs) return []
  return [...(await readFile(packed, 'utf8')).matchAll(/^([0-9a-f]+) refs\/tags\//gm)].map((m) => m[1])
}

/** HEAD names a branch that does not exist yet, so there is no commit to ask about: a submodule whose
 *  download was interrupted. A branch git has a record of but cannot read is not that. */
async function noCommitYet(repo: string): Promise<boolean> {
  if (await askRepoOk(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']) != null) return false
  const branch = await askRepoOk(repo, ['symbolic-ref', '--quiet', 'HEAD'])
  if (!branch || existsSync(join(repo, branch))) return false
  return !(await readFile(join(repo, 'packed-refs'), 'utf8').catch(() => '')).includes(` ${branch}\n`)
}

/** The submodules of a worktree with commits that none of their remotes has. Removing the worktree
 *  deletes git's record of it, `admin`, and the submodules' repositories are in there: the branch
 *  would then name a submodule commit that no longer exists (Review #6517 U2). Decided without the
 *  network, from the remote-tracking refs and from what the clone brought (`cameFromRemote`), so a
 *  commit fetched later that is on no branch of the remote counts too. Rejects when git cannot say for
 *  one of them, and when one has a setting that is not harmless. */
export async function unpushedInSubmodules(admin: string): Promise<SubmoduleCommits[]> {
  await plainModules(admin)
  // The first line of a worktree's log is the commit it was made at.
  const made = /^0+ ([0-9a-f]+) /.exec((await firstMoves(admin))[0])?.[1]
  const found: SubmoduleCommits[] = []
  await collectUnpushed(admin, join(admin, 'modules'), made, found)
  return found
}

/** Add the submodules of `holder`, which had them as they are in its commit `at`, and theirs. */
async function collectUnpushed(holder: string, top: string, at: string | undefined, found: SubmoduleCommits[]): Promise<void> {
  const repos = await submoduleRepos(join(holder, 'modules'))
  if (!repos.length) return
  const pinned = await pinnedIn(holder, at)
  for (const repo of repos) {
    const { pin, tags } = await cameFromRemote(repo, pinned)
    const commits = await ownCommits(repo, pin ? [pin, ...tags] : tags)
    if (commits) found.push({ name: relative(top, repo), commits })
    await collectUnpushed(repo, top, pin, found)
  }
}

/** The commits HEAD was at when it was moved away without a branch: `git checkout <other>` on a detached
 *  HEAD, or a switch to a new branch without a commit (`unborn` when it still has none). Only HEAD's log
 *  names them, and the lane may have committed a pointer to one (Review #6544 W6). Commits that an amend,
 *  a rebase or a reset replaced are not listed: the lane replaced those on purpose. */
async function leftWithoutBranch(repo: string, unborn: boolean): Promise<string[]> {
  const log = await readFile(join(repo, 'logs', 'HEAD'), 'utf8').catch(() => '')
  const left = new Set<string>()
  let at: string | undefined
  for (const line of log.split('\n')) {
    const m = /^([0-9a-f]+) ([0-9a-f]+) .*?\t(.*)$/.exec(line)
    if (!m) continue
    if (at && (/^0+$/.test(m[1]) || m[3].startsWith(`checkout: moving from ${m[1]} to `))) left.add(at)
    at = m[2]
  }
  if (at && unborn) left.add(at)
  if (!left.size) return []
  // Git deletes such a commit after some time, and refuses a question that names one it does not have.
  return (await askRepo(repo, ['rev-list', '--ignore-missing', '--no-walk', ...left, '--'])).split('\n').filter(Boolean)
}

/** How many commits a repository has that no remote branch and none of `fromRemote` contains. */
async function ownCommits(repo: string, fromRemote: readonly string[]): Promise<number> {
  const unborn = await noCommitYet(repo)
  // `--all` includes the stash; HEAD is named because it is usually detached.
  const from = [...(unborn ? [] : ['HEAD']), '--all', ...await leftWithoutBranch(repo, unborn)]
  const count = (await askRepo(repo, ['rev-list', '--count', ...from, '--not', '--remotes', ...new Set(fromRemote)])).trim()
  if (!/^\d+$/.test(count)) throw new Error(`git gave no number of commits for ${repo}`)
  return Number(count)
}

/** Git's record of a worktree that can be removed. Throws when it is not one, or holds another checkout. */
async function removable(path: string, sourceRoot: string, confirmed: boolean): Promise<Extract<Vouch, { ok: true }>> {
  const reason = dangerousRemovalReason(path, sourceRoot) ?? await projectPathReason(path)
  if (reason) throw new Error(`Refusing to remove worktree ${path}: ${reason}`)
  const vouched = await gitVouches(path, sourceRoot)
  if (!vouched.ok) throw new Error(`Refusing to remove worktree ${path}: ${vouched.why}`)
  await refuseCheckouts(path, sourceRoot, confirmed)
  return vouched
}

/** Remove the DIRECTORY. The branch always survives — that is what lets a suspended lane's
 *  reattach path put a directory back on it later.
 *
 *  THROUGH THE TRASH, not `git worktree remove`. The directory is renamed into the trash root
 *  (`worktree-trash.ts`), `git worktree prune` drops the admin entry that now points nowhere, and
 *  the recursive delete runs in the background sweep. This replaces both `worktree remove` and
 *  its `--force` fallback. The fallback already discarded uncommitted changes whenever the plain
 *  form refused, so the non-force attempt protected nothing; callers that must keep uncommitted
 *  work run `commitAll` first (reap, merge) or ask the user (Settings).
 *
 *  A WORKTREE WITH UNSAVED WORK IS REFUSED (`UnsavedWorkError`), whoever asks, and so is one whose
 *  status git cannot read. The caller saved what it could before; a commit leaves out what changed
 *  inside a submodule, and a file can be written after it (Review #6517 U1). Commits in a submodule
 *  that no remote has are unsaved work too (`unpushedInSubmodules`). `lossConfirmed` is for a
 *  person who confirmed that loss: a removal in Settings, or Discard. `savedElsewhere` is asked only
 *  about a worktree that has changes, and says whether all of them exist somewhere else.
 *  `lossConfirmed` also passes a check for other checkouts that could not be finished, and checkouts with
 *  nothing of their own (`Nesting`). Any other one is refused whoever asks.
 *
 *  THE GUARD BELOW IS UNTOUCHED. Every rule in it exists because some path shape would otherwise
 *  have taken something that was not a worktree, and the lifecycle audit named it the one piece
 *  of this system that is already solid. The reaper reuses it rather than reimplementing it.
 *
 *  The durable half of a lane close lives in `worktree-reap.ts`, not here — see
 *  `removeWorktreeDurably` below for why this function is not the one the renderer should call. */
export async function removeWorktree(path: string, sourceRoot: string, opts: { lossConfirmed?: boolean; savedElsewhere?: () => Promise<boolean> } = {}): Promise<void> {
  const vouched = await removable(path, sourceRoot, !!opts.lossConfirmed)
  // Last, so nothing slow runs between this answer and the move.
  if (!opts.lossConfirmed) {
    const left = await unsavedLeft(path, vouched.admin, opts.savedElsewhere)
    if (left) throw new UnsavedWorkError(path, left.what, !!left.unread)
  }
  await moveToTrash(path)
  // Only THIS worktree's record. A bare `git worktree prune` expires every record whose directory
  // is missing right now, with no grace period (`gc` waits `gc.worktreePruneExpire`, 3 months), so
  // it would also delete the record of a worktree on an unmounted disk — its index, HEAD and
  // reflog — and a detached HEAD's commits there become unreachable.
  await dropStaleAdminEntry(vouched.admin, vouched.worktreesDir, vouched.gitFile)
    .catch((e) => console.error(`[worktree] ${path} is in the trash but its git record was kept:`, e))
  void scheduleSweep()
}

/** Reads a file only if it is a regular file (not a symlink, not a directory). */
export type FileReader = (path: string) => string | null

export const regularFile: FileReader = (path) => {
  try {
    return lstatSync(path).isFile() ? readFileSync(path, 'utf8') : null
  } catch {
    return null
  }
}

/** The admin entry a `.git` file names, resolved against the worktree directory. */
export function gitdirFromGitFile(contents: string, worktreePath: string): string | undefined {
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(contents)
  return m ? resolvePath(worktreePath, m[1]) : undefined
}

/** `<worktree>/.git` is a file naming an admin entry that is a DIRECT child of `worktreesDir`, and
 *  that entry's `gitdir` points back at `<worktree>/.git`. The back-reference is what a copied
 *  `.git` file cannot fake. Pure given `read`; pass real paths. */
export function provePairing(worktreePath: string, worktreesDir: string, read: FileReader): boolean {
  const marker = read(join(worktreePath, '.git'))
  if (marker == null) return false
  const admin = gitdirFromGitFile(marker, worktreePath)
  if (!admin || dirname(admin) !== resolvePath(worktreesDir)) return false
  const back = read(join(admin, 'gitdir'))?.split('\n')[0]?.trim()
  if (!back) return false
  return resolvePath(admin, back) === join(resolvePath(worktreePath), '.git')
}

type Vouch =
  | { ok: true; admin: string; worktreesDir: string; gitFile: string }
  | { ok: false; why: string }

/** GIT MUST VOUCH FOR THE PAIR before a directory is removed as a worktree of `sourceRoot`.
 *
 *  `git worktree remove` used to do this check, even with `--force`: it refused a directory that
 *  is not a worktree of the repo, a registered worktree whose `.git` file is broken, and a locked
 *  worktree. The trash rename does not ask git anything, so the same three checks are made here
 *  (Review H1, 2026-09-16). Without them a lane whose agent broke or re-`git init`ed its checkout
 *  was deleted on close with its uncommitted work, because the WIP commit is skipped when status is
 *  invalid. Anything refused here can still be removed from Settings, which treats it as a plain
 *  directory with the unknown-unsaved confirmation. */
export async function gitVouches(path: string, sourceRoot: string): Promise<Vouch> {
  const real = realOf(path)
  let listed: string[]
  try { listed = await registeredWorktrees(sourceRoot) } catch (e) { return { ok: false, why: `git could not list the worktrees of ${sourceRoot}: ${e}` } }
  if (!listed.some((p) => samePath(p, real))) return { ok: false, why: `git does not list it as a worktree of ${sourceRoot}` }
  const common = await readGitOk(sourceRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (!common) return { ok: false, why: `cannot resolve the git directory of ${sourceRoot}` }
  const worktreesDir = join(realOf(common), 'worktrees')
  if (!provePairing(real, worktreesDir, regularFile)) {
    return { ok: false, why: 'its .git file and git\'s worktree record do not point at each other' }
  }
  const gitFile = join(real, '.git')
  const admin = gitdirFromGitFile(regularFile(gitFile)!, real)!
  if (existsSync(join(admin, 'locked'))) return { ok: false, why: 'the worktree is locked (git worktree lock)' }
  return { ok: true, admin, worktreesDir, gitFile }
}

/** Delete ONE admin entry, and only when all of this still holds: it is a direct child of
 *  `worktreesDir`, its `gitdir` names `expectedGitFile`, that path no longer exists, and the entry
 *  is not locked. Throws otherwise; nothing is deleted. */
async function dropStaleAdminEntry(admin: string, worktreesDir: string, expectedGitFile: string): Promise<void> {
  if (dirname(admin) !== worktreesDir) throw new Error(`${admin} is not directly under ${worktreesDir}`)
  const back = regularFile(join(admin, 'gitdir'))?.split('\n')[0]?.trim()
  if (!back || resolvePath(admin, back) !== expectedGitFile) throw new Error(`${admin} does not point at ${expectedGitFile}`)
  if (existsSync(expectedGitFile) || existsSync(dirname(expectedGitFile))) throw new Error(`${dirname(expectedGitFile)} still exists`)
  if (existsSync(join(admin, 'locked'))) throw new Error(`${admin} is locked`)
  await rm(admin, { recursive: true, force: true })
}

/** Reattach and Discard: drop the stale record that still holds `branch`, so that git lets go of it. Only
 *  a record whose directory is gone; a present directory means the branch is really checked out.
 *
 *  A record that is the last place with commits of a submodule, or may be, is KEPT, and `says` tells a
 *  person so. Deleting it lost them without a word (Review #6533, point 6). */
async function dropStaleRecordForBranch(root: string, branch: string): Promise<{ admin: string; says: string } | undefined> {
  const out = await readGitOk(root, ['worktree', 'list', '--porcelain'])
  const common = await readGitOk(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (out == null || !common) return
  const worktreesDir = join(realOf(common), 'worktrees')
  for (const block of out.split(/\n\s*\n/)) {
    const wtPath = /^worktree (.+)$/m.exec(block)?.[1]?.trim()
    if (!wtPath || !block.includes(`\nbranch refs/heads/${branch}\n`) && !block.endsWith(`\nbranch refs/heads/${branch}`)) continue
    if (existsSync(wtPath)) return
    let entries: string[] = []
    try { entries = await readdir(worktreesDir) } catch { return }
    for (const name of entries) {
      const admin = join(worktreesDir, name)
      const back = regularFile(join(admin, 'gitdir'))?.split('\n')[0]?.trim()
      if (back && resolvePath(admin, back) === join(wtPath, '.git')) {
        const subs = await unpushedInSubmodules(admin).catch(() => null)
        if (!subs || subs.length) {
          return { admin, says: `The folder ${wtPath} is gone, and git's record of it ${subs ? `still has ${submoduleCommitsText(subs)}` : 'could not be read for commits in its submodules'}. That record was kept: ${admin}` }
        }
        await dropStaleAdminEntry(admin, worktreesDir, join(wtPath, '.git')).catch(() => {})
      }
    }
  }
}

/** Remove a directory under the worktree root WITHOUT git — for a directory whose source repo is
 *  gone, or that git cannot read. Same guard, same nested-checkout walk, same trash path. Refuses
 *  anything that is not a direct child of `~/.operator/worktrees`. */
export async function removePlainDirectory(path: string, opts: { lossConfirmed?: boolean } = {}): Promise<void> {
  const root = worktreeRoot()
  const real = realOf(path)
  if (realOf(resolvePath(real, '..')) !== realOf(root)) {
    throw new Error(`Refusing to remove ${path}: it is not directly under ${root}`)
  }
  const reason = dangerousRemovalReason(path) ?? await projectPathReason(path)
  if (reason) throw new Error(`Refusing to remove ${path}: ${reason}`)
  await refuseCheckouts(path, undefined, !!opts.lossConfirmed)
  await moveToTrash(path)
  void scheduleSweep()
}

/** Commit everything. A clean tree is NOT an error — it returns the existing HEAD, so a caller
 *  that commits before merging works whether or not there was anything to commit. Throws before it adds
 *  anything when a repository inside a lane's worktree is not to be read (`plainInside`). */
export async function commitAll(path: string, message: string): Promise<string> {
  await plainInside(path, { adding: true })
  await git(path, [...SEE_EVERY_CHANGE, 'add', '-A'])
  // Throws when git cannot say: a caller that removes the folder next must not take that for clean.
  const status = await git(path, unsavedStatus())
  if (!status) return git(path, ['rev-parse', 'HEAD'])
  await git(path, ['commit', '-m', message])
  return git(path, ['rev-parse', 'HEAD'])
}

/** A running terminal as main's pty table reports it (`TerminalManager.liveTerminals`). */
export interface LivePty { id: string; cwd: string; roleId?: string }

/** Who merge and discard must not pull a checkout out from under. `ptys` is main's pty table, never
 *  `sessions.json`. `exceptTerminalId` is the one lane the caller is merging or discarding ON
 *  PURPOSE and ends straight after (the session's own Diff panel); every other live lane blocks. */
export interface LiveGuard { ptys: readonly LivePty[]; exceptTerminalId?: string }

/** The first live terminal whose cwd is one of `paths` or inside it, other than the exempt one. Pure
 *  given the paths (`containsPath` resolves symlinks). */
export function liveLaneIn(paths: readonly string[], guard: LiveGuard): LivePty | undefined {
  return guard.ptys.find((p) => p.id !== guard.exceptTerminalId && paths.some((path) => path && containsPath(path, p.cwd)))
}

/** The refusal, naming the lane. */
export function liveLaneRefusal(verb: 'merge' | 'discard', lane: LivePty, branch: string): string {
  const who = `lane ${lane.id}${lane.roleId ? ` (${lane.roleId})` : ''}`
  return `Refused to ${verb} ${branch}: ${who} is running in ${lane.cwd}, which has ${branch} checked out, `
    + `and ${verb === 'merge' ? 'merging' : 'discarding'} would remove that checkout from under it. Close that lane first.`
}

/** Every worktree of `sourceRoot` that has `branch` checked out, from git's own list. */
async function checkoutsOf(sourceRoot: string, branch: string): Promise<string[]> {
  const out = await readGitOk(sourceRoot, ['worktree', 'list', '--porcelain'])
  if (out == null) return []
  return out.split(/\n\s*\n/)
    .filter((block) => block.split('\n').some((l) => l.trim() === `branch refs/heads/${branch}`))
    .map((block) => /^worktree (.+)$/m.exec(block)?.[1]?.trim())
    .filter((p): p is string => !!p)
}

/** THE LIVE-LANE REFUSAL for merge and discard (dev/results/mantel-55da80-gutted-2026-09-25.md).
 *  Both remove the worktree at `worktreePath`, and a branch can also be checked out in another
 *  worktree than the one the caller named. Either one with a running terminal in it refuses. */
async function liveLaneBlocking(worktreePath: string, sourceRoot: string, branch: string, guard: LiveGuard): Promise<LivePty | undefined> {
  if (!guard.ptys.length) return undefined
  return liveLaneIn([worktreePath, ...await checkoutsOf(sourceRoot, branch)], guard)
}

/** `readGitOk` without trimming: `-z` status output starts with a status column that may be a space. */
const gitRawOk = async (cwd: string, asked: string[]): Promise<string | null> => {
  const { args, env } = readOnly(asked)
  return execFileAsync('git', args, { cwd, maxBuffer: 16 * 1024 * 1024, env }).then((r) => r.stdout, () => null)
}

/** `status --porcelain=v1 -z`: each entry's XY and path; a rename's source path is skipped. */
function statusEntries(out: string): Array<{ xy: string; path: string }> {
  const fields = out.split('\0')
  const entries: Array<{ xy: string; path: string }> = []
  for (let i = 0; i < fields.length; i++) {
    if (fields[i].length < 4) continue
    const xy = fields[i].slice(0, 2)
    entries.push({ xy, path: fields[i].slice(3) })
    if (xy[0] === 'R' || xy[0] === 'C') i++
  }
  return entries
}

/** Every path a merge of `branch` would write into the source checkout, plus the worktree's
 *  uncommitted files when they are about to be committed into it. `null` when git cannot say. */
async function pathsTheMergeWrites(worktreePath: string, sourceRoot: string, branch: string, baseBranch: string, withPending: boolean): Promise<Set<string> | null> {
  const committed = await readGitOk(sourceRoot, ['diff', '--name-only', '--no-renames', `${baseBranch}...${branch}`])
  if (committed == null) return null
  const paths = new Set(committed.split('\n').filter(Boolean))
  if (withPending && worktreePath && existsSync(worktreePath)) {
    const pending = await plainInside(worktreePath).then(() => gitRawOk(worktreePath, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']), () => null)
    if (pending == null) return null
    for (const e of statusEntries(pending)) paths.add(e.path)
  }
  return paths
}

/** Why the source checkout is in no state to take this merge; `null` when it is.
 *
 *  A TRACKED change blocks, as before: `git merge` would mix it into the merge result. An UNTRACKED
 *  file blocks only when the merge would write that same path (Review, N1 "related"): the main
 *  checkout of this project always holds untracked `dev/results` files that no lane touches, and
 *  counting them refused nearly every merge. */
async function sourceBlocksMerge(worktreePath: string, sourceRoot: string, branch: string, baseBranch: string, withPending: boolean): Promise<string | null> {
  const status = await gitRawOk(sourceRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  if (status == null) return `git could not read the status of ${sourceRoot}.`
  const entries = statusEntries(status)
  const tracked = entries.filter((e) => e.xy !== '??')
  if (tracked.length) {
    return `Source repo has uncommitted changes (${tracked.slice(0, 3).map((e) => e.path).join(', ')}${tracked.length > 3 ? ', …' : ''}) — commit or stash before merging.`
  }
  const untracked = entries.filter((e) => e.xy === '??').map((e) => e.path)
  if (!untracked.length) return null
  const writes = await pathsTheMergeWrites(worktreePath, sourceRoot, branch, baseBranch, withPending)
  if (writes == null) return 'git could not list what the merge would write, so the untracked files in the source repo cannot be ruled out.'
  const clash = untracked.filter((p) => writes.has(p))
  return clash.length
    ? `The merge would overwrite untracked file${clash.length === 1 ? '' : 's'} in the source repo: ${clash.slice(0, 3).join(', ')}${clash.length > 3 ? ', …' : ''}. Move or commit ${clash.length === 1 ? 'it' : 'them'} first.`
    : null
}

/** What a merge or discard does to the lane being merged on purpose, AFTER every refusal has passed
 *  (Review N1): stop it, so nothing more is written into the worktree. Absent = no lane to stop.
 *  `commitMessage` asks for the worktree's uncommitted files to be committed after the stop and
 *  before the merge; without it nothing is committed (the caller did its own). */
export interface LaneStop { stopLane?: () => Promise<void>; commitMessage?: string }

export async function mergeBranch(worktreePath: string, sourceRoot: string, branch: string, baseBranch: string, guard: LiveGuard, lane: LaneStop = {}): Promise<{ ok: boolean; message?: string }> {
  // EVERY REFUSAL FIRST (Review N1). A refused merge leaves the repo exactly as it was, and leaves
  // the lane being merged running and untouched: it is stopped only once nothing can refuse.
  const blocking = await liveLaneBlocking(worktreePath, sourceRoot, branch, guard)
  if (blocking) return { ok: false, message: liveLaneRefusal('merge', blocking, branch) }
  for (const ref of [branch, baseBranch]) {
    if (await readGitOk(sourceRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${ref}`]) == null) {
      return { ok: false, message: `Branch ${ref} does not exist in ${sourceRoot}.` }
    }
  }
  // A repository inside the worktree that must not be read makes the commit below impossible. Found only
  // there, the lane was stopped for a merge that then failed, also with nothing to commit (Review #6606 G1).
  // `dirty`: git compares the commit of a submodule and does not go into it.
  let commits = lane.commitMessage !== undefined && !!worktreePath && existsSync(worktreePath)
  const unread = commits ? await plainInside(worktreePath, { adding: true }).then(() => null, (e: Error) => e.message) : null
  if (unread) {
    const left = await diffGitOk(worktreePath, unsavedStatus().map((a) => (a === '--ignore-submodules=none' ? '--ignore-submodules=dirty' : a))).catch(() => null)
    if (left !== '') {
      const n = left?.split('\n').length
      return { ok: false, message: `Nothing was merged, because the worktree ${n === undefined ? 'could not be checked for uncommitted work' : `has ${n} uncommitted change${n === 1 ? '' : 's'} that Operator cannot commit`}: ${unread}. Commit in the lane, then merge\u00a0again.` }
    }
    commits = false
  }
  const blocked = await sourceBlocksMerge(worktreePath, sourceRoot, branch, baseBranch, commits)
  if (blocked) return { ok: false, message: blocked }
  const current = await readGitOk(sourceRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (current && current !== baseBranch) {
    try { await git(sourceRoot, ['checkout', baseBranch]) } catch (e) { return { ok: false, message: `Could not switch to ${baseBranch}: ${e}` } }
  }

  // Nothing refuses from here on. Stop the lane, then commit what the worktree holds NOW — anything it
  // wrote up to the moment it stopped — so the merge takes all of it (Review finding 1).
  if (lane.stopLane) await lane.stopLane()
  if (commits) {
    try { await commitAll(worktreePath, lane.commitMessage!) } catch (e) {
      // Such a repository appeared since the check: what is committed is merged, and the worktree stays.
      if (!(e instanceof NotRead)) return { ok: false, message: `Commit failed: ${e}` }
    }
  }
  try {
    await git(sourceRoot, ['merge', '--no-ff', '-m', `Merge ${branch}`, branch])
  } catch (e) {
    // Leave the repo as we found it rather than mid-conflict.
    await gitOk(sourceRoot, ['merge', '--abort'])
    return { ok: false, message: `Merge failed: ${e}` }
  }
  // KEEP A WORKTREE THAT STILL HOLDS UNCOMMITTED WORK (Review finding 1). The merge took only what
  // was committed; removing the directory now would send anything written since into the trash. A
  // status git cannot read counts as uncommitted.
  if (worktreePath && existsSync(worktreePath)) {
    let why = 'git could not read its status'
    const left = await plainInside(worktreePath, { adding: true }).then(() => readGitOk(worktreePath, unsavedStatus()), (e) => { if (e instanceof NotRead) why = e.message; return null })
    if (left == null || left) {
      const n = left ? left.split('\n').filter(Boolean).length : undefined
      return {
        ok: true,
        message: `Merged ${branch} into ${baseBranch}. The worktree was kept, because ${n === undefined ? why : `it has ${n} uncommitted file${n === 1 ? '' : 's'}`}: ${worktreePath}`,
      }
    }
  }
  // Best-effort: the merge is what the caller asked for and it succeeded; a worktree that
  // refuses to be removed (the guard above) must not turn that into a failure. Work left in it is said.
  const left = await removeWorktree(worktreePath, sourceRoot).then(() => null, (e) => (e instanceof UnsavedWorkError ? e.left : null))
  return left
    ? { ok: true, message: `Merged ${branch} into ${baseBranch}. The worktree was kept, because ${left}: ${worktreePath}` }
    : { ok: true }
}

/** Throws when the worktree or the branch is still there afterwards, and says which: both used to be
 *  reported as discarded (Review #6533 V2). A folder that is already gone is not a refusal. When git's
 *  record of it is the last place with commits of a submodule, the record stays, and the answer says what
 *  is left and where (Review #6562 X5). */
export async function discardBranch(worktreePath: string, sourceRoot: string, branch: string, guard: LiveGuard, lane: LaneStop = {}): Promise<string | undefined> {
  // Refusal first; the lane being discarded is stopped only once nothing can refuse (Review N1).
  const blocking = await liveLaneBlocking(worktreePath, sourceRoot, branch, guard)
  if (blocking) throw new Error(liveLaneRefusal('discard', blocking, branch))
  if (existsSync(worktreePath)) await removable(worktreePath, sourceRoot, true)
  const kept = existsSync(worktreePath) ? undefined : await dropStaleRecordForBranch(sourceRoot, branch)
  if (lane.stopLane) await lane.stopLane()
  if (kept) {
    // Git does not delete a branch that a record holds, so the record holds the commit instead: that one
    // names the submodule's commits.
    const at = await readGitOk(sourceRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
    if (at) await git(kept.admin, ['--git-dir=.', 'update-ref', '--no-deref', 'HEAD', at])
  }
  if (existsSync(worktreePath)) await removeWorktree(worktreePath, sourceRoot, { lossConfirmed: true })
  const why = await git(sourceRoot, ['branch', '-D', branch]).then(() => null, (e: Error) => e.message)
  if (why && await readGitOk(sourceRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]) != null) {
    throw new Error(`The worktree was removed, but the branch ${branch} was kept: ${why}`)
  }
  return kept && `The branch ${branch} was deleted. ${kept.says}. Delete that folder when you no longer need the commits; git deletes it by itself after about three months.`
}

/** Which of these commits the project's local main branch contains: what `git merge-base --is-ancestor` says of
 *  each, asked for all of them at once. A commit the repository does not have, and anything that is not a
 *  full commit id, is left out: unknown, not unmerged. `error` when git did not answer.
 *
 *  The local branch is asked, as `defaultBase` picks it; `origin/` only when there is no local one. Work
 *  merged on GitHub and not pulled yet is not in it.
 *
 *  It says "contained", which is not always "this work was merged": a branch without commits of its own is
 *  contained from the start, and one merged by squash or rebase never is. */
export interface MergedHeads { base?: string; merged: Record<string, boolean>; error?: string }
export const MERGED_MAX_HEADS = 1000
export async function mergedHeads(root: string, heads: readonly unknown[]): Promise<MergedHeads> {
  const ids = [...new Set(heads.filter((h): h is string => typeof h === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(h)))].slice(0, MERGED_MAX_HEADS)
  if (!ids.length) return { merged: {} }
  try {
    const base = await defaultBase(root, diffGitOk)
    if (!base) return { merged: {} }
    const ref = `refs/${base.startsWith('origin/') ? 'remotes' : 'heads'}/${base}`
    const lines = async (args: string[]) => new Set((await diffGit(root, ['rev-list', '--ignore-missing', ...args, '--'])).split('\n').filter(Boolean))
    const [known, outside] = await Promise.all([lines(['--no-walk', ...ids]), lines([...ids, `^${ref}`])])
    return { base, merged: Object.fromEntries(ids.filter((id) => known.has(id)).map((id) => [id, !outside.has(id)])) }
  } catch (e) {
    return { merged: {}, error: e instanceof Error ? e.message : String(e) }
  }
}

/** Does this path still exist AS A DIRECTORY? Deliberately not `worktreeStatus`, which conflates
 *  "deleted" with "not a git repo". */
export async function pathExists(path: string): Promise<boolean> {
  return stat(path).then((s) => s.isDirectory(), () => false)
}
