// A limit on how many heavy runs (full tests, typechecks, builds, Playwright) the lanes start at once.
// Why, with measurements: dev/results/efficiency-measurements-2026-12-23.md.
// What was verified and what was not: dev/results/heavy-run-slots-2026-12-24.md.
//
// HOW IT WORKS. Each lane's settings file (session-settings.ts) carries a PreToolUse hook for Bash. For a
// command that heavy-run.ts matches, the hook puts one line in front of it:
//
//     . '<OPERATOR_DIR>/heavy-slots/wait.sh'
//     <the original command, unchanged>
//
// `wait.sh` runs in the shell that then runs the command. It opens `slot-1`, `slot-2`, … on descriptor 9
// and takes a lock on the first free one with `lockf`. The lock belongs to the open descriptor, so the
// kernel drops it when the last process holding that descriptor ends, however it ends. There is no pid
// file and nothing to clean up.
//
// ONLY IN `auto` AND `bypassPermissions` MODE. Claude Code checks permissions again on the rewritten
// command, and in the other modes it refuses to judge a line that contains `.`: a command the user had
// already allowed would start asking (measured on 2.1.357 and 2.1.358). There the hook does nothing.
//
// EVERY FAILURE LETS THE COMMAND RUN. The hook prints nothing and exits 0; `wait.sh` gives up on any error
// and after WAIT_MAX_SECONDS. The one case where it ends the shell instead is a lane that was killed while
// its command waited: Claude Code leaves that shell running, and the run would start for nobody.
//
// The files live under this instance's OPERATOR_DIR. A development instance therefore has its own slots
// and its own setting, and cannot hold up lanes of the installed app.
import { accessSync, chmodSync, closeSync, constants, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { shellQuote } from './shell-quote'
import { isHeavyCommand, PREFILTER, type HeavyDeps } from './heavy-run'
import { operatorDir } from './store'

export const DEFAULT_SLOTS = 2
/** The most the setting offers (Preferences, "Tests and builds at once"). */
export const MAX_SLOTS = 4
/** After this long a waiting command runs anyway. */
export const WAIT_MAX_SECONDS = 300
/** Seconds Claude Code gives the hook. A hook that takes longer is dropped and the command runs. */
export const HOOK_TIMEOUT_SECONDS = 10

/** Claude Code's Bash limits when the environment does not set them. */
const BASH_DEFAULT_TIMEOUT_MS = 120_000
const BASH_MAX_TIMEOUT_MS = 600_000

export const heavySlotsDir = (): string => join(operatorDir(), 'heavy-slots')
const limitPath = (dir: string) => join(dir, 'limit')
const waitPath = (dir: string) => join(dir, 'wait.sh')
const hookPath = (dir: string) => join(dir, 'hook.sh')

/** Slots the setting allows; 0 is off. A missing or unreadable file is the default. */
export function readHeavyRunLimit(dir = heavySlotsDir()): number {
  try {
    const text = readFileSync(limitPath(dir), 'utf8').trim()
    return /^\d+$/.test(text) ? Math.min(MAX_SLOTS, Number(text)) : DEFAULT_SLOTS
  } catch { return DEFAULT_SLOTS }
}

/** Store the setting. The hook and `wait.sh` read the file on every command, so running lanes follow it. */
export function writeHeavyRunLimit(slots: number, dir = heavySlotsDir()): number {
  const n = Number.isFinite(slots) ? Math.max(0, Math.min(MAX_SLOTS, Math.trunc(slots))) : DEFAULT_SLOTS
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeWhole(limitPath(dir), `${n}\n`)
  return n
}

/** By rename, because a lane may be reading the file at this moment. Skipped when nothing changed. */
function writeWhole(path: string, text: string, mode = 0o600): void {
  try { if (readFileSync(path, 'utf8') === text) return } catch { /* not there yet */ }
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, text, { encoding: 'utf8', mode })
  chmodSync(tmp, mode)
  renameSync(tmp, path)
}

/** The script a matched command sources first. It has to work in zsh and in bash 3.2, whichever Claude
 *  Code runs Bash commands with, and with whatever `~/.zshenv` sets: every command that may fail is part of
 *  an `&&`/`||` list, because `err_exit` would end the shell and the command would never run, and the time
 *  comes from `date`, because `SECONDS` can be a decimal number. With zsh's `posix_builtins` (also set by
 *  `emulate sh`) and in bash's POSIX mode an error in a special builtin ends the shell even inside such a
 *  list, so `exec` opens a file only after a subshell has opened it. Its variables are unset at the end;
 *  descriptor 9 is what it leaves. `opts` is for tests. */
export function waitScript(dir: string, opts: { waitMax?: number; pollSeconds?: number; lockf?: string } = {}): string {
  const { waitMax = WAIT_MAX_SECONDS, pollSeconds = 1, lockf = '/usr/bin/lockf' } = opts
  return `# Written by Operator (electron/src/main/heavy-slots.ts); changes are overwritten.
# Waits for one of the test/build slots, then lets the command that follows run.
__op_dir=${shellQuote(dir)}
__op_lockf=${shellQuote(lockf)}
__op_start=
__op_now=
__op_waited=
__op_parent=$PPID
kill -0 "$__op_parent" 2>/dev/null || __op_parent=
while :; do
  # Read every time, so that a change of the setting reaches a command that is already waiting.
  __op_n=0
  if [ -x "$__op_lockf" ] && [ -r "$__op_dir/limit" ]; then IFS= read -r __op_n < "$__op_dir/limit" || :; fi
  case "$__op_n" in
    ''|0|*[!0-9]*) __op_state=off; break ;;
    [1-${MAX_SLOTS}]) ;;
    *) __op_n=${MAX_SLOTS} ;;
  esac
  __op_state=error
  for __op_i in ${Array.from({ length: MAX_SLOTS }, (_, i) => i + 1).join(' ')}; do
    [ "$__op_i" -le "$__op_n" ] || break
    # The subshell first: a failed \`exec\` can end the shell, and then the command would never run.
    [ -r "$__op_dir/slot-$__op_i" ] && ( exec 9< "$__op_dir/slot-$__op_i" ) 2>/dev/null || continue
    { exec 9< "$__op_dir/slot-$__op_i"; } 2>/dev/null && "$__op_lockf" -s -t 0 9 2>/dev/null && __op_rc=0 || __op_rc=$?
    case "$__op_rc" in
      0) __op_state=held; break ;;
      75) __op_state=busy ;;
    esac
    { exec 9<&-; } 2>/dev/null || :
  done
  [ "$__op_state" = busy ] || break
  # Whole seconds. A clock that cannot be read or went backwards ends the wait.
  __op_now=$(/bin/date +%s) || __op_now=
  case "$__op_now" in ''|*[!0-9]*) __op_state=late; break ;; esac
  if [ -z "$__op_start" ]; then
    __op_start=$__op_now
    # Said once, for a person who looks at the lane: until the slot is free the command prints nothing.
    echo "[Operator] Waiting for a test/build slot (limit $__op_n at once), up to ${waitMax}s." >&2 || :
  fi
  __op_waited=$((__op_now - __op_start))
  { [ "$__op_waited" -ge 0 ] && [ "$__op_waited" -lt ${waitMax} ]; } 2>/dev/null || { __op_state=late; break; }
  /bin/sleep ${pollSeconds} || { __op_state=late; break; }
  # The lane was killed while this waited: nothing is left to read the result, so do not start the run.
  if [ -n "$__op_parent" ] && ! kill -0 "$__op_parent" 2>/dev/null; then exit 1; fi
done
if [ -n "$__op_waited" ]; then
  __op_now=$(/bin/date +%s) || __op_now=
  case "$__op_now" in ''|*[!0-9]*) ;; *) __op_waited=$((__op_now - __op_start)) ;; esac
  case "$__op_state" in
    held) echo "[Operator] Waited \${__op_waited}s for a test/build slot (limit $__op_n at once)." >&2 ;;
    off) echo "[Operator] Waited \${__op_waited}s for a test/build slot; the limit is now off." >&2 ;;
    *) echo "[Operator] No test/build slot was free after \${__op_waited}s (limit $__op_n at once); running anyway." >&2 ;;
  esac
fi
unset __op_dir __op_lockf __op_n __op_start __op_now __op_state __op_i __op_rc __op_parent __op_waited
:
`
}

/** The hook's first stage. It runs for EVERY Bash call of every lane, so it only looks for the words a heavy
 *  run has to contain, and starts Node when it finds one. Always exits 0: exit 2 would block the command. */
export function hookScript(dir: string, execPath: string, entry: string): string {
  return `#!/bin/sh
# Written by Operator (electron/src/main/heavy-slots.ts); changes are overwritten.
# PreToolUse hook for Bash: a full test, typecheck or build run waits for a slot. Prints nothing otherwise.
dir=${shellQuote(dir)}
limit=0
[ -r "$dir/limit" ] && IFS= read -r limit < "$dir/limit"
[ "$limit" = 0 ] && exit 0
input=$(/bin/cat)
case "$input" in
  ${PREFILTER.map((w) => `*${w}*`).join('|')}) ;;
  *) exit 0 ;;
esac
printf '%s' "$input" | ELECTRON_RUN_AS_NODE=1 ${shellQuote(execPath)} ${shellQuote(entry)} "$dir" 2>/dev/null
exit 0
`
}

/** The `hooks` block of a lane's settings file. */
export interface LaneHooks {
  PreToolUse: Array<{ matcher: string; hooks: Array<{ type: 'command'; command: string; timeout: number }> }>
}

/** Write the scripts and lock files, and return the hook for the lane's settings. Null when any of it could
 *  not be written: the lane then launches without the limit. Installed even while the setting is off, so
 *  turning it on reaches lanes that are already running. */
export function prepareHeavySlots(execPath: string, entry: string, dir = heavySlotsDir()): LaneHooks | null {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeWhole(limitPath(dir), `${readHeavyRunLimit(dir)}\n`)
    // The waiting shell opens these read-only. Creating them here keeps a failed create out of that shell.
    for (let i = 1; i <= MAX_SLOTS; i++) closeSync(openSync(join(dir, `slot-${i}`), 'a', 0o600))
    writeWhole(waitPath(dir), waitScript(dir))
    writeWhole(hookPath(dir), hookScript(dir, execPath, entry), 0o700)
    return { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `/bin/sh ${shellQuote(hookPath(dir))}`, timeout: HOOK_TIMEOUT_SECONDS }] }] }
  } catch (e) {
    console.error('[heavy-slots] could not prepare the slot files; the lane runs without the limit:', e)
    return null
  }
}

/** The hook's answer for one PreToolUse event: its JSON output, or null to leave the command alone. */
export function hookOutput(event: unknown, dir: string, deps: HeavyDeps, env: NodeJS.ProcessEnv = {}): string | null {
  if (!event || typeof event !== 'object') return null
  const e = event as { tool_name?: unknown; tool_input?: unknown; cwd?: unknown; permission_mode?: unknown }
  if (e.tool_name !== 'Bash' || !e.tool_input || typeof e.tool_input !== 'object') return null
  if (e.permission_mode !== 'auto' && e.permission_mode !== 'bypassPermissions') return null
  const input = e.tool_input as { command?: unknown; timeout?: unknown; run_in_background?: unknown }
  if (typeof input.command !== 'string' || typeof e.cwd !== 'string') return null
  const prefix = `. ${shellQuote(waitPath(dir))}\n`
  if (input.command.startsWith(prefix) || !isHeavyCommand(input.command, e.cwd, deps, input.run_in_background === true)) return null
  // `.` is a special builtin too: in those shells a missing file would end the shell before the command.
  try { accessSync(waitPath(dir), constants.R_OK) } catch { return null }

  // `updatedInput` replaces the whole input, so everything else in it is carried over.
  const updatedInput: Record<string, unknown> = { ...input, command: prefix + input.command }
  // The wait counts against the Bash timeout, so a foreground command gets the longest wait on top of its
  // own time, up to Claude Code's maximum.
  if (input.run_in_background !== true) {
    const ms = (v: unknown, fallback: number) => (Number(v) > 0 ? Number(v) : fallback)
    const own = ms(input.timeout, ms(env.BASH_DEFAULT_TIMEOUT_MS, BASH_DEFAULT_TIMEOUT_MS))
    updatedInput.timeout = Math.max(own, Math.min(own + WAIT_MAX_SECONDS * 1000, ms(env.BASH_MAX_TIMEOUT_MS, BASH_MAX_TIMEOUT_MS)))
  }
  // No `permissionDecision`: the user's own rules and mode decide, on the rewritten command.
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput } })
}
