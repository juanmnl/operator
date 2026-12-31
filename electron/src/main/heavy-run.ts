// Which Bash commands count as a heavy run: a full test suite, a typecheck, a build or a Playwright run.
//
// Used by the lanes' PreToolUse hook (heavy-run-hook-entry.ts), which makes a matched command take one of
// the machine's slots before it starts (heavy-slots.ts). Measurements that led to it:
// dev/results/efficiency-measurements-2026-12-23.md, section A.
//
// THE RULE FOR A WHOLE COMMAND LINE. The shell that runs the line holds the slot until the line ends, and
// a child it leaves behind can keep holding it. So a line matches only when it contains a heavy run AND
// every other command in it is known to end soon (`QUICK`). A dev server, a watcher, a loop that waits for
// other runs to end, or a program this file does not know makes the whole line unmatched. An unmatched heavy run only costs the limit one run; a
// matched server would take a slot for hours. A known run put in the background with `&` ends by itself,
// so it may match; it keeps the slot until it ends, which is right.
//
// A shell script file (`bash suite.sh`) is read and judged like the line itself, one level deep: a script that
// such a file starts is not read. A shell function is judged where it is called, with the call's arguments.
//
// Pure apart from `HeavyDeps`, which the caller supplies to look up package.json and script files.

// ---- The patterns. This is the only place they are listed. ------------------------------------

/** package.json script names that are a full test, typecheck, build or end-to-end run. The name alone is not
 *  enough: every program in the script's text has to be one that ends by itself. */
export const HEAVY_SCRIPT = /^(test|tests|typecheck|type-check|check-types|check:types|tsc|build|e2e)(:[\w:-]+)?$/

/** A script, or a task of a runner such as turbo (`web#build:watch`), with one of these words in its name keeps running, whatever its text looks like. */
const STAYING_NAME = /(^|[#:_-])(watch\w*|dev|serve|start|preview|ui|up)($|[:_-])/

/** A word that makes a program keep running, as a subcommand or a flag: `serve`, `up`, `--watch=x`. */
const STAYING_WORD = /^-{0,2}(watch[\w-]*|watchAll|dev|develop|serve|servedir|server|preview|start|up|ui|nodemon)([:=].*)?$/
/** `-w`, alone or anywhere among other short flags (`-cw`, `-wc`). It is taken for "watch" in every program
 *  this is asked about, although it means something else in some (`--write` in prettier, `--which-module` in
 *  electron-rebuild). Such a run takes no slot, and neither does one with a longer word with one dash that
 *  contains a `w`. */
const WATCH_FLAG = /^-[a-zA-Z]*w[a-zA-Z]*$/
const stays = (arg: string): boolean => STAYING_WORD.test(arg) || WATCH_FLAG.test(arg)

/** Build and test programs that end by themselves unless an argument `stays`. Accepted inside a script with a
 *  `HEAVY_SCRIPT` name; on a line of their own they are not taken for a full run. */
const ONE_SHOT = new Set(['webpack', 'rollup', 'esbuild', 'tsup', 'tailwindcss', 'postcss', 'sass', 'swc', 'babel', 'mocha', 'ava', 'jasmine', 'turbo', 'electron-rebuild'])
/** webpack's short names for `watch` and `serve` (or `server`). */
const WEBPACK_STAYS = /^(w|s)$/
/** File helpers from npm that end by themselves; `rm`, `cp` and the like are in `QUICK`. */
const FILE_HELPERS = new Set(['rimraf', 'mkdirp', 'copyfiles'])
/** Checks that end by themselves and are not heavy enough to wait for. */
const LINTERS = new Set(['eslint', 'prettier', 'biome', 'oxlint', 'stylelint'])
/** A script file named for one of these does that and ends (`run-tests.ts`, `build-main.mjs`). */
const ONE_SHOT_FILE = /^(tests?|spec|e2e|build|bundle|compile|check|typecheck|lint|generate|codegen)$/

interface Tool {
  /** Subcommands that are the heavy run. '' is the tool with no subcommand. */
  sub: readonly string[]
  /** Flags that make it something else: a watcher, a listing, a run over changed files only. */
  not: RegExp
  /** An argument that is not a flag narrows the run to some files, so it is not a full run. */
  filesNarrow: boolean
}

export const HEAVY_TOOLS: Readonly<Record<string, Tool>> = {
  // `-t` stays a full run: Vitest still loads every test file to find the names.
  vitest: { sub: ['', 'run'], not: /^(-[a-zA-Z]*w[a-zA-Z]*|--watch|--ui|--changed|--standalone|--inspect.*|--help|-h|--version|-v)$/, filesNarrow: true },
  jest: { sub: [''], not: /^(--watch|--watchAll|-o|--onlyChanged|--findRelatedTests|--listTests|--init|--help|-h|--version|-v)$/, filesNarrow: true },
  // TypeScript accepts its long options with one dash too: `-watch`.
  tsc: { sub: [''], not: /^(-[a-zA-Z]*w|--?watch|--init|--showConfig|--listFilesOnly|--help|-h|--all|--version|-v)$/, filesNarrow: true },
  'vue-tsc': { sub: [''], not: /^(-[a-zA-Z]*w|--?watch|--init|--showConfig|--help|-h|--version|-v)$/, filesNarrow: true },
  playwright: { sub: ['test'], not: /^(--ui|--ui-.*|--debug|--list|--help|-h)$/, filesNarrow: false },
  vite: { sub: ['build'], not: /^(-[a-zA-Z]*w[a-zA-Z]*|--watch|--help|-h)$/, filesNarrow: false },
  next: { sub: ['build'], not: /^(--help|-h)$/, filesNarrow: false },
  astro: { sub: ['build', 'check'], not: /^(--watch|--help|-h)$/, filesNarrow: false },
  'electron-vite': { sub: ['build'], not: /^(-[a-zA-Z]*w[a-zA-Z]*|--watch|--help|-h)$/, filesNarrow: false },
  'electron-builder': { sub: ['', 'build'], not: /^(--help|-h|--version)$/, filesNarrow: false },
}

/** The tools above started as a file with `node`: `node node_modules/vitest/vitest.mjs run`. Only from
 *  node_modules, because a project's own `vite.js` can be anything. */
const TOOL_FILE = /(?:^|\/)node_modules\/(?:.*\/)?(?:(vitest|jest|tsc|vue-tsc|vite|next|astro|electron-vite|playwright|eslint|prettier)(?:\.[cm]?js)?|(playwright|electron-builder)\/cli\.js)$/

/** A run over named test files takes no slot, up to this many. Vitest and Jest start a process for each file,
 *  up to their limit, so a longer list costs as much as a full run while it lasts. */
export const FILES_WITHOUT_SLOT = 5
const PER_FILE_PROCESS = new Set(['vitest', 'jest'])

/** Shell script files by name. `bash x` is read whatever its name is. */
const SHELL_FILE = /\.(sh|bash|zsh)$/

/** Flags of the tools above that take the next word as their value, so that word is not a file. */
const VALUE_FLAG = /^(-c|--config|--project|-p|-r|--root|--dir|--reporter|--pool|--environment|--outputFile|--maxWorkers|--minWorkers|--testTimeout|--hookTimeout|--retry|--bail|--shard|--mode|--exclude|-t|--testNamePattern|--outDir|--target|--module|--moduleResolution|--lib|--jsx|--types|--rootDir|--coverage\.[\w.]+|--poolOptions\.[\w.]+)$/

/** Commands that end by themselves in seconds and start nothing that stays. */
const QUICK = new Set((
  ': [ [[ awk basename break cat cd chmod cmp continue cp createdb cut date declare df diff dirname dropdb du echo egrep env exit export false fgrep ' +
  'file find grep head jq kill ln local ls lsof md5 md5sum mkdir mktemp mv nl paste pgrep pkill printf ps psql pwd read readlink readonly realpath return rev rg ' +
  'rm rmdir sed seq set shasum shift shopt setopt sort stat sysctl tail tee test tar touch tr trap true type typeset uname uniq unlink unset unsetopt uptime wait wc which'
).split(' '))

/** Commands that leave a file they name as it is, apart from its mode. Any other command that names a script
 *  file may have changed it. `sed` and `sort` are here without their flags that write. */
const READS_ONLY = new Set((
  '[ [[ basename bash cat cd chmod cmp cut date df diff dirname du echo egrep fgrep file grep head jq ls lsof md5 md5sum nl paste pgrep pkill printf ps pwd ' +
  'read readlink realpath rev rg sed set sh shasum sleep sort source . stat tail test touch tr type uniq wc which zsh'
).split(' '))
const WRITES_IN_PLACE: Readonly<Record<string, RegExp>> = { sed: /^(-[a-zA-Z]*i|--in-place)/, sort: /^(-[a-zA-Z]*o|--output)/ }
/** Commands that can change a file without naming it: by its directory, or from a list or an archive. */
const WRITES_FILES = new Set(['cp', 'mv', 'ln', 'rm', 'tar'])
/** Git commands that can change any file in the working tree. */
const GIT_CHANGES = new Set(['checkout', 'switch', 'pull', 'stash', 'reset', 'restore', 'merge', 'rebase', 'cherry-pick', 'revert', 'apply', 'am', 'mv', 'rm', 'clean', 'submodule'])

/** Programs that only run the one after them, and their flags that take a value where they differ. */
const WRAPPERS = new Set(['env', 'cross-env', 'nice', 'caffeinate', 'command', 'timeout', 'gtimeout', 'nohup', 'time', 'taskpolicy', 'xargs'])
const WRAPPER_VALUE: Readonly<Record<string, RegExp>> = { xargs: /^-[nPILEJRSs]$/, taskpolicy: /^-[cdgt]$/, caffeinate: /^-[a-z]*[tw]$/, time: /^-o$/, nohup: /^$/ }
const SYSTEM_BIN = /^\/(?:usr\/|usr\/local\/|opt\/homebrew\/)?s?bin\/(?=[^/]+$)/

/** Words the hook's shell looks for before it starts Node at all (heavy-slots.ts). Every pattern above has
 *  to contain one of them, which heavy-run.test.ts checks. The last three are for script files: `bash x` with
 *  another name is seen only when the line has one of the other words. */
export const PREFILTER = ['vitest', 'jest', 'tsc', 'playwright', 'vite', 'next', 'astro', 'electron-builder', 'test', 'build', 'typecheck', 'type-check', 'check-types', 'check:types', 'e2e', '.sh', '.bash', '.zsh'] as const

// ---- Reading a command line ---------------------------------------------------------------------

/** Text, a variable, a command substitution, or null for a part whose value is not known here. */
type Part = { lit: string } | { name: string } | { sub: string } | null
interface Word { parts: Part[] }
/** `heredoc` gets its text when the line that names it has ended. `writes`: a redirection of stdout to a file. */
type Token = { word: Word } | { op: string; writes?: 'over' | 'more' } | { heredoc: { text: string } }

class Unreadable extends Error {}

/** The longest that one decision may take. The slowest of 11,445 real commands took 0.13 s on a busy machine;
 *  the bound is for a line made of something unusual. Past it the line takes no slot. */
export const MATCH_MAX_MS = 500
/** Words after `"$@"` has been filled in, and the length of a value put together from variables. Functions that
 *  repeat their arguments, and `x=$x$x`, double with every step. */
const MAX_WORDS = 20_000
const MAX_VALUE = 64 * 1024
/** When the decision being made now has to end. One at a time, because nothing here waits. */
let deadline = Infinity
let clock: () => number = () => performance.now()
/** Called in every loop whose length comes from the input. */
function checkTime(): void {
  if (clock() > deadline) throw new Unreadable()
}
/** The same for loops over single characters, where reading the clock each time would cost more than the work. */
let steps = 0
function step(): void {
  if (++steps % 512 === 0) checkTime()
}
/** macOS starts no command with more than this (ARG_MAX), so a longer line is not worth reading. */
const MAX_COMMAND = 1024 * 1024

const OPS = ['&&', '||', ';;', '|&', ';', '|', '&', '(', ')', '\n']

/** Split shell text into words and operators. Throws `Unreadable` for syntax it does not handle, which the
 *  caller turns into "no match". */
function tokenize(src: string): Token[] {
  const out: Token[] = []
  const heredocs: Array<{ tag: string; strip: boolean; into: { text: string } }> = []
  let parts: Part[] | null = null
  let i = 0
  const lit = (s: string) => {
    parts ??= []
    const last = parts[parts.length - 1]
    if (last && 'lit' in last) last.lit += s
    else parts.push({ lit: s })
  }
  const end = () => { if (parts) { out.push({ word: { parts } }); parts = null } }

  /** `i` is at `$`. Reads one expansion, inside or outside double quotes. */
  const dollar = () => {
    const rest = src.slice(i)
    const plain = /^\$([A-Za-z_]\w*)/.exec(rest) ?? /^\$\{([A-Za-z_]\w*)\}/.exec(rest)
    if (plain) { (parts ??= []).push({ name: plain[1] }); i += plain[0].length; return }
    if (rest.startsWith('$((')) {
      const close = src.indexOf('))', i)
      if (close < 0) throw new Unreadable()
      i = close + 2; (parts ??= []).push(null); return
    }
    if (rest.startsWith('$(')) {
      const close = matchClose(src, i + 1, '(', ')')
      ;(parts ??= []).push({ sub: src.slice(i + 2, close) })
      i = close + 1; return
    }
    // The script's own path: `${BASH_SOURCE[0]}`, and zsh and bash forms of its folder.
    const self = /^\$\{(?:0|BASH_SOURCE(?:\[0\])?)(%\/\*|:[aA]?:?h)?\}/.exec(rest)
    if (self) { (parts ??= []).push(self[1] ? { sub: 'dirname "$0"' } : { name: '0' }); i += self[0].length; return }
    if (rest.startsWith('${')) {
      const close = matchClose(src, i + 1, '{', '}')
      if (/[`$]/.test(src.slice(i + 2, close))) throw new Unreadable()
      i = close + 1; (parts ??= []).push(null); return
    }
    if (/^\$[@*0-9]/.test(rest)) { (parts ??= []).push({ name: rest[1] === '*' ? '@' : rest[1] }); i += 2; return }
    if (/^\$[?!#$-]/.test(rest)) { (parts ??= []).push(null); i += 2; return }
    // `$'…'` with its escapes. What it spells is not worked out.
    const ansi = /^\$'(?:[^'\\]|\\[\s\S])*'/.exec(rest)
    if (ansi) { (parts ??= []).push(null); i += ansi[0].length; return }
    if (rest.startsWith("$'") || rest.startsWith('$"')) throw new Unreadable()
    lit('$'); i++
  }

  checkTime()
  while (i < src.length) {
    step()
    const c = src[i]
    if (c === '\\') {
      if (src[i + 1] === '\n') { i += 2; continue }
      lit(src[i + 1] ?? ''); i += 2; continue
    }
    if (c === "'") {
      const close = src.indexOf("'", i + 1)
      if (close < 0) throw new Unreadable()
      lit(src.slice(i + 1, close)); i = close + 1; continue
    }
    if (c === '"') {
      lit(''); i++
      while (src[i] !== '"') {
        if (i >= src.length || src[i] === '`') throw new Unreadable()
        step()
        if (src[i] === '\\') { lit(src[i + 1] ?? ''); i += 2 } else if (src[i] === '$' && !/['"]/.test(src[i + 1] ?? '')) dollar()
        else { lit(src[i]); i++ }
      }
      i++; continue
    }
    if (c === '$') { dollar(); continue }
    if (c === '`') throw new Unreadable()
    if (c === '#' && !parts) { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === ' ' || c === '\t') { end(); i++; continue }

    // Redirections. A digit just before one is its descriptor, not an argument.
    const redirect = /^(<<<|<<-?|&>>?|>>|>\||<>|>&|<&|>|<)/.exec(src.slice(i))
    if (redirect) {
      const fd = descriptorOf(parts)
      if (fd !== null) parts = null
      end()
      // Descriptor 9 holds the slot, so a line that uses it itself is left alone.
      if (fd === '9') throw new Unreadable()
      i += redirect[0].length
      if (src[i] === '(') throw new Unreadable() // process substitution
      if (redirect[0].startsWith('<<') && redirect[0] !== '<<<') {
        const tag = /^[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+))/.exec(src.slice(i))
        if (!tag) throw new Unreadable()
        const into = { text: '' }
        heredocs.push({ tag: tag[1] ?? tag[2] ?? tag[3], strip: redirect[0] === '<<-', into })
        out.push({ heredoc: into })
        i += tag[0].length
        continue
      }
      out.push({ op: 'redirect', writes: fd !== null && fd !== '1' ? undefined : /^(&?>|>\|)$/.test(redirect[0]) ? 'over' : /^&?>>$/.test(redirect[0]) ? 'more' : undefined })
      continue
    }

    const op = OPS.find((o) => src.startsWith(o, i))
    if (op) {
      end()
      out.push({ op })
      i += op.length
      // Heredoc bodies start after the line that named them.
      if (op === '\n') {
        for (const h of heredocs.splice(0)) {
          for (;;) {
            if (i >= src.length) throw new Unreadable()
            const nl = src.indexOf('\n', i)
            const line = src.slice(i, nl < 0 ? src.length : nl)
            i = nl < 0 ? src.length : nl + 1
            if ((h.strip ? line.replace(/^\t+/, '') : line) === h.tag) break
            h.into.text += `${line}\n`
          }
        }
      }
      continue
    }
    lit(c); i++
  }
  end()
  if (heredocs.length) throw new Unreadable()
  return out
}

/** The number just before a redirection (`2>`), or null when it is an ordinary word. */
function descriptorOf(parts: Part[] | null): string | null {
  const only = parts?.length === 1 ? parts[0] : null
  return only && 'lit' in only && /^\d+$/.test(only.lit) ? only.lit : null
}

/** Index of the bracket that closes the one at `open`, skipping quoted text. */
function matchClose(src: string, open: number, opening: string, closing: string): number {
  let depth = 0
  checkTime()
  for (let i = open; i < src.length; i++) {
    step()
    const c = src[i]
    if (c === '\\') { i++; continue }
    if (c === "'") { i = src.indexOf("'", i + 1); if (i < 0) break; continue }
    if (c === '"') {
      for (i++; i < src.length && src[i] !== '"'; i++) { step(); if (src[i] === '\\') i++ }
      continue
    }
    if (c === opening) depth++
    if (c === closing && --depth === 0) return i
  }
  throw new Unreadable()
}

// ---- Deciding -------------------------------------------------------------------------------------

/** What a package.json says, for `dir`. Null when it has none or it cannot be read. */
export interface PackageInfo { scripts: Readonly<Record<string, string>>; name?: string; workspaces?: readonly string[] }
export interface HeavyDeps {
  readPackage(dir: string): PackageInfo | null
  /** Directories directly under `dir`, for a workspace pattern such as `apps/*`. */
  listDirs(dir: string): readonly string[]
  /** The text of a script file. Null when it cannot be read or is too large to be one. */
  readScript?(path: string): string | null
  /** Milliseconds, for tests. */
  now?(): number
}

/** `heavy`: a full run. `quick`: ends soon. `other`: a program not known here. `stays`: keeps running, or
 *  a package script that could not be shown to end. */
type Verdict = 'heavy' | 'quick' | 'other' | 'stays'
const MAX_DEPTH = 6

interface Context {
  deps: HeavyDeps
  depth: number
  /** Inside a script with a `HEAVY_SCRIPT` name, or one that such a script calls. */
  named: boolean
  /** Started with `run_in_background`. Nobody waits for it, so one that never ends would keep its slot until
   *  the lane closes. Only programs known to end are accepted then: nothing on the strength of a script's or
   *  a file's name, and `vitest` only as `vitest run`. */
  background: boolean
  /** Inside a shell script file: a script that it starts is not read. */
  inFile: boolean
  /** Commands that may still be judged, so that functions calling functions cannot take long. */
  budget: { left: number }
  /** The heavy runs met so far, by the tool's name. */
  found: string[]
}

/** The shell a piece of text runs in, as far as it is known. Changes while the text is read. */
interface Shell {
  dir: string | null
  vars: Map<string, string>
  /** `$1`, `$2`, … Null when they are not known. */
  args: ReadonlyArray<string | null> | null
  functions: Map<string, Token[]>
  /** What the line has done to files so far, in order. Shared with the scripts and functions it runs. */
  changes: Change[]
}
/** A file that was written, with its text when that is known, or a test for the files a command may have changed. */
type Change = { path: string; text: string | null } | { mayChange: (path: string) => boolean }

/** Which full test, typecheck, build or Playwright run this Bash command contains (`vitest`, `tsc+vite`), or
 *  null when it has none or may keep running. The names are those in `HEAVY_TOOLS` and the first words in
 *  `HEAVY_SCRIPT`, never text from the command. Never throws. */
export function heavyKind(command: string, cwd: string, deps: HeavyDeps, background = false): string | null {
  if (command.length > MAX_COMMAND) return null
  const found: string[] = []
  clock = deps.now ?? (() => performance.now())
  deadline = clock() + MATCH_MAX_MS
  try {
    if (classify(command, cwd, new Map(), { deps, depth: 0, named: false, background, inFile: false, budget: { left: 2000 }, found }) !== 'heavy') return null
    return [...new Set(found)].sort().join('+') || 'other'
  } catch { return null }
}
export const isHeavyCommand = (command: string, cwd: string, deps: HeavyDeps, background = false): boolean => heavyKind(command, cwd, deps, background) !== null

function classify(src: string, cwd: string | null, outer: ReadonlyMap<string, string>, ctx: Context, args: Shell['args'] = null, changes: Change[] = [], file: string | null = null): Verdict {
  const tokens = tokenize(src)
  const vars = new Map(outer)
  // `$0` belongs to the script file, not to what it starts.
  if (file === null) vars.delete('0')
  else vars.set('0', file)
  if (waitsForOthers(tokens)) return 'stays'
  return judge(tokens, { dir: cwd, vars, args, functions: new Map(), changes }, ctx)
}

/** What a waiting command can have on its command line: a test tool, as a `pgrep` pattern names it. */
const TEST_RUN = /vitest|jest|playwright|\btsc\b|\b(npm|pnpm|yarn)( run)? (t|test|typecheck)\b/
/** A loop that sleeps until `pgrep` finds no test run. A command that waits for the slot has its own text on
 *  its command line, where `pgrep -f vitest` finds it, so the two would wait for each other. A `pgrep` for
 *  something else, such as the script's own server, is no such loop. */
function waitsForOthers(tokens: readonly Token[]): boolean {
  let asks = false
  let sleeps = false
  let loops = false
  const read = (some: readonly Token[]): void => {
    // From `pgrep` to the end of its pipeline, which can narrow the list: `pgrep -fl node | grep vitest`.
    let asked: string | null = null
    const ends = () => { if (asked !== null && TEST_RUN.test(asked)) asks = true; asked = null }
    for (const t of some) {
      if ('op' in t && t.op !== '|' && t.op !== 'redirect') ends()
      if (!('word' in t)) continue
      let word = ''
      for (const p of t.word.parts) {
        if (p && 'lit' in p) word += p.lit
        else if (p && 'sub' in p) read(tokenize(p.sub))
      }
      // `vites[t]` keeps a pattern from finding its own shell.
      if (asked !== null) asked += ` ${word.replace(/\[(.)\]/g, '$1')}`
      const name = word.replace(SYSTEM_BIN, '')
      if (name === 'pgrep') asked ??= ''
      else if (name === 'sleep') sleeps = true
      else if (name === 'for' || name === 'while' || name === 'until') loops = true
    }
    ends()
  }
  read(tokens)
  return asks && sleeps && loops
}

/** Can this shell pattern stand for `name`? Every wildcard counts as `*`, so the answer is yes too often rather
 *  than too rarely. By searching for the text between the wildcards, in order: a regular expression with many
 *  `.*` takes longer than the hook has (Review #6546, L1). */
function mayMatch(pattern: string, name: string): boolean {
  const between = pattern.split(/(?:\[[^\]]*\]?|\{[^}]*\}?|[*?])+/)
  const first = between[0]
  const last = between[between.length - 1]
  if (name.length < first.length + last.length || !name.startsWith(first) || !name.endsWith(last)) return false
  let at = first.length
  for (const part of between.slice(1, -1)) {
    const found = name.indexOf(part, at)
    if (found < 0) return false
    at = found + part.length
  }
  return at <= name.length - last.length
}

/** The files that a command may change, or null when it only reads. `texts` is all that it was given, with
 *  what is known of each word, and `dir` is where it runs. */
function changesOf(argv: ReadonlyArray<string | null>, texts: readonly string[], dir: string | null): ((path: string) => boolean) | null {
  // Behind `env`, `nice` or `xargs`: the first word that is a command known here.
  let k = 0
  if (WRAPPERS.has(argv[0] ?? '')) while (k < argv.length - 1 && (WRAPPERS.has(argv[k] ?? '') || /^-|=|^\d+$/.test(argv[k] ?? ''))) k++
  const name = argv[k]?.replace(SYSTEM_BIN, '') ?? ''
  const args = argv.slice(k + 1)
  if (name === 'git') {
    let sub = 0
    while (args[sub]?.startsWith('-')) sub += /^(-C|-c)$/.test(args[sub] ?? '') ? 2 : 1
    if (!GIT_CHANGES.has(args[sub] ?? '')) return null
    return args[sub] === 'stash' && /^(list|show)$/.test(args[sub + 1] ?? '') ? null : () => true
  }
  const inPlace = WRITES_IN_PLACE[name] && args.some((a) => a !== null && WRITES_IN_PLACE[name].test(a))
  if (READS_ONLY.has(name) && !inPlace) return null
  // `./suite.sh`, like `bash suite.sh`: what its commands change was noted when its text was judged.
  if (SHELL_FILE.test(name)) return null
  if (WRITES_FILES.has(name) || inPlace) {
    // A name that is not known, names from a pipe, and an archive's contents can be any file.
    if (args.includes(null) || argv.slice(0, k).includes('xargs') || (name === 'tar' && !args.some((a) => /^-?[a-zA-Z]*[ct]/.test(a ?? '')))) return () => true
  }
  return (path) => {
    const base = path.split('/').pop() ?? path
    // Its name anywhere in the words or in a heredoc: `python3 - <<E … open("suite.sh", "w")`.
    const named = new RegExp(`(^|[^\\w.-])${base.replace(/[^\w]/g, '\\$&')}($|[^\\w-])`)
    return texts.some((t) => { checkTime(); return named.test(t) }) || args.some((a) => {
      if (a === null || a.startsWith('-')) return false
      const last = a.split('/').pop() ?? ''
      if (/[*?[{]/.test(last)) return mayMatch(last, base)
      // A directory that holds it: `cp start.sh scripts/`.
      const full = WRITES_FILES.has(name) ? resolveDir(dir, a) : null
      return full !== null && (full === '/' || path.startsWith(`${full}/`))
    })
  }
}

const isWord = (t: Token | undefined, is: string): boolean => !!t && 'word' in t && t.word.parts.length === 1 && (t.word.parts[0] as { lit?: string } | null)?.lit === is
const isOp = (t: Token | undefined, is: string): boolean => !!t && 'op' in t && t.op === is

function judge(tokens: Token[], sh: Shell, ctx: Context): Verdict {
  const { deps, depth } = ctx
  if (depth > MAX_DEPTH) return 'stays'
  let heavy = false
  let unknown = false
  const dirs: Array<string | null> = []
  let words: Word[] = []
  /** The word after a redirection, and what that redirection does. */
  let skipNext = false
  let writes: 'over' | 'more' | undefined
  let target: { path: string; more: boolean } | null = null
  let heredoc: { text: string } | null = null

  const value = (p: Part): string | null => {
    if (p === null) return null
    if ('sub' in p) return folderOf(p.sub)
    if ('lit' in p) return p.lit
    if (/^[1-9]$/.test(p.name)) return sh.args ? sh.args[Number(p.name) - 1] ?? (sh.args.length < Number(p.name) ? '' : null) : null
    return sh.vars.get(p.name) ?? null
  }
  /** What `$(dirname "$0")` prints, also as `$(cd "$(dirname "$0")/.." && pwd)`. Null for anything else. */
  const folderOf = (src: string): string | null => {
    if (!src.includes('dirname') || --ctx.budget.left < 0) return null
    const words = tokenize(src).map((t) => ('word' in t ? text(t.word) : 'op' in t ? t.op : null))
    if (words.some((w) => w === null)) return null
    const [first, ...rest] = words.filter((w) => w !== '--') as string[]
    if (first === 'dirname' && rest.length === 1) return /^\/[^/]*$/.test(rest[0]) ? '/' : rest[0].includes('/') ? rest[0].replace(/\/[^/]*$/, '') : '.'
    if (first === 'cd' && rest[1] === '&&' && rest[2] === 'pwd' && (rest.length === 3 || (rest.length === 4 && /^-[LP]$/.test(rest[3])))) return resolveDir(sh.dir, rest[0])
    return null
  }
  const text = (w: Word): string | null => {
    let s = ''
    for (const p of w.parts) {
      const v = value(p)
      if (v === null || s.length + v.length > MAX_VALUE) return null
      s += v
    }
    return s
  }
  /** `"$@"` is as many words as there are arguments. */
  const expand = (w: Word): Array<string | null> => {
    const parts = w.parts.filter((p) => p === null || !('lit' in p) || p.lit !== '')
    const only = parts.length === 1 ? parts[0] : null
    return only && 'name' in only && only.name === '@' && sh.args ? [...sh.args] : [text(w)]
  }
  /** The commands in a word's `$(…)`. */
  const substitutions = (w: Word): boolean => w.parts.every((p) =>
    p === null || !('sub' in p) || note(judge(tokenize(p.sub), { ...sh, vars: new Map(sh.vars) }, { ...ctx, depth: depth + 1 })))
  /** False when the line cannot match any more, whatever follows. */
  const note = (v: Verdict): boolean => {
    if (v === 'heavy') heavy = true
    if (v === 'other') unknown = true
    return v !== 'stays'
  }
  const flush = (): boolean => {
    const cmd = words
    words = []
    const input = heredoc?.text
    if (target) sh.changes.push({ path: target.path, text: input !== undefined && !target.more && cmd.length === 1 && text(cmd[0]) === 'cat' ? input : null })
    target = heredoc = null
    return !cmd.length || (cmd.every(substitutions) && note(simple(cmd, input)))
  }
  const simple = (all: Word[], input = ''): Verdict => {
    if (--ctx.budget.left < 0) throw new Unreadable()
    checkTime()
    let cmd: Word[] = []
    let argv: Array<string | null> = []
    for (const w of all) {
      for (const a of expand(w)) { cmd.push(w); argv.push(a) }
      if (argv.length > MAX_WORDS) throw new Unreadable()
    }
    // Words that come before a command without being one.
    while (argv.length && ['do', 'then', 'else', 'elif', 'if', '!', '{', 'time'].includes(argv[0] ?? '')) { argv = argv.slice(1); cmd = cmd.slice(1) }
    // Leading assignments. A value that is known is kept, so `D=/x; cd $D` can be followed.
    while (cmd.length) {
      const first = cmd[0].parts[0]
      const m = first && 'lit' in first ? /^([A-Za-z_]\w*)\+?=/.exec(first.lit) : null
      if (!m) break
      const value = argv[0]
      if (cmd.length === 1 && value !== null && !m[0].endsWith('+=')) sh.vars.set(m[1], value.slice(m[0].length))
      else if (cmd.length === 1) sh.vars.delete(m[1])
      argv = argv.slice(1); cmd = cmd.slice(1)
    }
    if (!argv.length) return 'quick'
    const verdict = run(argv)
    // After it ran, so that a function's own commands come first and this one's name is no change to itself.
    const known = cmd.map((w) => w.parts.map((p) => (p && 'sub' in p ? p.sub : value(p) ?? ' ')).join(''))
    const mayChange = sh.functions.has(argv[0] ?? '') ? null : changesOf(argv, [...known, input], sh.dir)
    if (mayChange) sh.changes.push({ mayChange })
    return verdict
  }
  const run = (argv: Array<string | null>): Verdict => {
    // `/usr/bin/grep` is grep.
    const name = argv[0]?.replace(SYSTEM_BIN, '') ?? null
    if (name === null) return 'other'
    const args = argv.slice(1)
    const body = sh.functions.get(name)
    if (body) {
      const outer = sh.args
      sh.args = args
      try { return judge(body, sh, { ...ctx, depth: depth + 1 }) } finally { sh.args = outer }
    }
    if (['done', 'fi', '}'].includes(name)) return 'quick'
    // The variable has another value in every round, whatever it was before.
    if (name === 'for') { sh.vars.delete(args[0] ?? ''); return 'quick' }
    if (name === 'read' || name === 'unset') for (const a of args) sh.vars.delete(a ?? '')
    if (name === 'cd') {
      const to = args.find((a) => a !== '--')
      sh.dir = typeof to === 'string' && to !== '-' ? resolveDir(sh.dir, to) : null
      return 'quick'
    }
    if (['export', 'local', 'declare', 'typeset', 'readonly'].includes(name)) {
      for (const a of args) {
        const m = a === null ? null : /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(a)
        if (m) sh.vars.set(m[1], m[2])
      }
      return 'quick'
    }
    if (name === 'shift') { sh.args = sh.args && sh.args.slice(Number(args[0] ?? 1) || 0); return 'quick' }
    if (name === 'set' && args.includes('--')) { sh.args = null; return 'quick' }
    // Programs that only run another one.
    if (name === 'command' && /^-[vV]$/.test(args[0] ?? '')) return 'quick'
    if (WRAPPERS.has(name)) {
      const takesValue = WRAPPER_VALUE[name] ?? /^(-n|-k|-s|--signal|--kill-after|-u)$/
      let k = 0
      while (k < args.length) {
        const a = args[k]
        if (a === null) return 'other'
        if (takesValue.test(a)) k += 2
        else if (a.startsWith('-') || /^[A-Za-z_]\w*=/.test(a)) k++
        else break
      }
      if (name.endsWith('timeout')) k++
      const inner = args.slice(k)
      // What xargs adds comes from the pipe. It counts as one more file, however many there are.
      if (name === 'xargs' && inner.length && !QUICK.has(inner[0] ?? '')) inner.push(null)
      if (inner.length) return run(inner)
      // On its own it keeps the machine awake until it is killed, or for the seconds given.
      if (name === 'caffeinate') return Number(args[args.findIndex((a) => /^-[a-z]*t$/.test(a ?? '')) + 1]) <= 60 ? 'quick' : 'stays'
      return 'quick'
    }
    if (name === 'git') return args[0] === 'daemon' || args[0] === 'gui' || args[0] === 'instaweb' ? 'other' : 'quick'
    if (name === 'tail') return args.some((a) => a === null || /^(-\w*[fF]\w*|--follow.*|--retry)$/.test(a)) ? 'other' : 'quick'
    if (name === 'node' || name === 'tsx') return nodeRun(args)
    if (name === 'bash' || name === 'sh' || name === 'zsh') return shellRun(args)
    if (name === '.' || name === 'source') return shellScript(args, true) ?? 'other' // `$0` stays the shell's own name
    // Inline code and code on stdin. A script file could be a server (`-m http.server` is one).
    if (name === 'python3' || name === 'python') return ['-c', '-'].includes(args.find((a) => a !== '-I' && a !== '-u') ?? '') ? 'quick' : scriptFile(args)
    if (name === 'perl') return args.some((a) => a !== null && /^-\w*e$/.test(a)) ? 'quick' : 'other'
    if (name === 'curl') return args.some((a) => a !== null && /^(-\w*m|--max-time)$/.test(a)) ? 'quick' : 'other'
    if (name === 'sleep') return Number(args[0]) <= 60 ? 'quick' : 'other'
    if (name === 'gh') return ['view', 'list', 'diff', 'checks', 'status'].includes(args[1] ?? '') && !args.includes('--watch') ? 'quick' : 'other'
    if (QUICK.has(name)) return 'quick'

    if (name === 'npm' || name === 'pnpm' || name === 'yarn' || name === 'bun') return packageManager(name, args)
    if (name === 'npx' || name === 'bunx') {
      const k = args.findIndex((a) => a === null || !/^(--yes|-y|--no-install|--no|--quiet|-q|--)$/.test(a))
      return k < 0 ? 'other' : tool(args.slice(k))
    }
    return tool(argv)
  }
  /** Node or tsx: inline code, a syntax check, a `--test` run, which ends by itself, or a script file. */
  const nodeRun = (args: Array<string | null>): Verdict => {
    if (args.some((a) => a !== null && /^--watch/.test(a))) return 'other'
    if (/^(-e|-p|-pe|--eval|--print|--check|-c|-v|--version|-)$/.test(args[0] ?? '')) return 'quick'
    let k = 0
    while (k < args.length && args[k]?.startsWith('-')) {
      // Only before the file name: in `node app.js --test` the flag belongs to app.js.
      if (args[k] === '--test') return 'quick'
      // Can wait for a debugger. `HEAVY_TOOLS` has the same for a tool's own flags.
      if (args[k]?.startsWith('--inspect')) return 'stays'
      k += /^(-r|--require|--import|--loader|--env-file)$/.test(args[k] ?? '') ? 2 : 1
    }
    const found = TOOL_FILE.exec(args[k] ?? '')
    if (found) return tool([found[1] ?? found[2], ...args.slice(k + 1)])
    return scriptFile(args.slice(k))
  }
  /** bash, sh or zsh: `-c` with its text, or a script file. */
  const shellRun = (args: Array<string | null>): Verdict => {
    let k = 0
    while (k < args.length && /^[-+][A-Za-z-]/.test(args[k] ?? '')) {
      // Only checks the syntax.
      if (/^-[a-z]*n[a-z]*$/.test(args[k] ?? '') || (/^-[a-z]*o$/.test(args[k] ?? '') && args[k + 1] === 'noexec')) return 'quick'
      if (/^-[a-z]*c$/.test(args[k] ?? '')) {
        const src = args[k + 1]
        return typeof src === 'string' ? classify(src, sh.dir, sh.vars, { ...ctx, depth: depth + 1 }, args.slice(k + 3), sh.changes) : 'other'
      }
      k += /^[-+][a-z]*o$/.test(args[k] ?? '') ? 2 : 1
    }
    const read = shellScript(args.slice(k))
    // The name still counts where it did before the file was read: in a script named for a build or a test.
    return read === null || read === 'other' ? scriptFile(args.slice(k)) : read
  }
  /** A shell script file, judged by its text. Null when that is not known. */
  const shellScript = ([file, ...args]: Array<string | null>, sourced = false): Verdict | null => {
    const path = ctx.inFile || typeof file !== 'string' ? null : resolveDir(sh.dir, file)
    if (path === null) return null
    // The hook reads before the line runs, so a file that the line may have changed by now is not known.
    const last = sh.changes.findLast((c) => { checkTime(); return 'path' in c ? c.path === path : c.mayChange(path) })
    const body = last ? ('path' in last ? last.text : null) : deps.readScript?.(path) ?? null
    if (body === null) return null
    try { return classify(body, sh.dir, sh.vars, { ...ctx, depth: depth + 1, named: false, inFile: true }, args, sh.changes, sourced ? null : file as string) } catch { return 'other' }
  }
  /** A script file with its arguments. Its text is not read, so it counts only inside a script whose name says
   *  what it is for, and only when the file is a helper in `scripts/` or is named for a build, test or check.
   *  `node app.js` is neither, and could be a server. */
  const scriptFile = (argv: Array<string | null>): Verdict => {
    const [file, ...args] = argv
    if (!ctx.named || ctx.background || typeof file !== 'string' || file.startsWith('-')) return 'other'
    const words = (file.split('/').pop() ?? '').split(/[^A-Za-z0-9]+/).filter(Boolean)
    if (words.some(stays) || args.some((a) => a === null || stays(a))) return 'other'
    return /(^|\/)scripts?\//.test(file) || words.some((w) => ONE_SHOT_FILE.test(w)) ? 'quick' : 'other'
  }
  const tool = (argv: Array<string | null>): Verdict => {
    // The program may be given by path (`node_modules/.bin/vitest`, `$R/node_modules/.bin/vite`).
    const base = argv[0]?.split('/').pop() ?? ''
    if (base === 'tsx') return nodeRun(argv.slice(1))
    if (SHELL_FILE.test(base)) return shellRun(argv)
    if (LINTERS.has(base)) return argv.some((a) => a !== null && a.startsWith('-') && stays(a)) ? 'stays' : 'quick'
    if (FILE_HELPERS.has(base)) return 'quick'
    if (ONE_SHOT.has(base)) {
      const keepsRunning = (a: string | null): boolean => a === null || stays(a) || (!a.startsWith('-') && STAYING_NAME.test(a)) || (base === 'webpack' && WEBPACK_STAYS.test(a))
      return ctx.named && !ctx.background && !argv.slice(1).some(keepsRunning) ? 'quick' : 'other'
    }
    if (!Object.prototype.hasOwnProperty.call(HEAVY_TOOLS, base)) return scriptFile(argv)
    const t = HEAVY_TOOLS[base]
    const args = argv.slice(1)
    const first = args[0]
    const hasSub = typeof first === 'string' && first !== '' && !first.startsWith('-') && t.sub.includes(first)
    if (!hasSub && !t.sub.includes('')) return 'other'
    // Without `run`, a project's own configuration can make Vitest watch.
    if (ctx.background && base === 'vitest' && !hasSub) return 'other'
    const verdict = narrowed(hasSub ? args.slice(1) : args, t, PER_FILE_PROCESS.has(base))
    if (verdict === 'heavy') ctx.found.push(base)
    return verdict
  }
  /** The run's own arguments: is it still the full run? A run over some files ends soon, so it neither
   *  matches nor stops the rest of the line from matching. */
  const narrowed = (args: Array<string | null>, t: Pick<Tool, 'not' | 'filesNarrow'>, perFile: boolean): Verdict => {
    let files = 0
    for (let k = 0; k < args.length; k++) {
      const a = args[k]
      if (a === null) { files++; continue }
      if (t.not.test(a.split('=')[0]) && !/=false$/.test(a)) return /^(--changed|-o|--onlyChanged|--findRelatedTests|--list|--listTests|--listFilesOnly|--showConfig|--help|-h|--version|-v)$/.test(a.split('=')[0]) ? 'quick' : 'stays'
      if (VALUE_FLAG.test(a)) { k++; continue }
      // `.` is everything, and `--pretty false` is a flag's value.
      if (!a.startsWith('-') && !['.', './', 'true', 'false', ''].includes(a)) files++
    }
    if (!files || !t.filesNarrow) return 'heavy'
    // `vitest watch`, `vitest dev` and the like read as a file name here.
    return args.some((a) => a !== null && /^(watch|dev|bench|init|ui)$/.test(a)) ? 'stays' : perFile && files > FILES_WITHOUT_SLOT ? 'heavy' : 'quick'
  }
  const packageManager = (pm: string, args: Array<string | null>): Verdict => {
    let at = sh.dir
    let workspace: string | null = null
    const rest: Array<string | null> = []
    let script: string | null = null
    let passed = false
    for (let k = 0; k < args.length; k++) {
      const a = args[k]
      if (a === null) { if (script === null) return 'stays'; rest.push(a); continue }
      if (passed) { rest.push(a); continue }
      if (a === '--') { passed = true; continue }
      const eq = /^(--prefix|--dir|--cwd|--workspace)=(.+)$/.exec(a)
      const flag = eq ? eq[1] : a
      if (['--prefix', '-C', '--dir', '--cwd', '--workspace', '-w'].includes(flag) && !(pm !== 'npm' && flag === '-w')) {
        const value = eq ? eq[2] : args[++k]
        if (typeof value !== 'string') return 'stays'
        if (flag === '--workspace' || flag === '-w') workspace = value
        else at = resolveDir(at, value)
        continue
      }
      // Which packages these pick is not worked out here.
      if (/^(--filter|-F|--recursive|-r|--workspaces|-ws)(=|$)/.test(a)) return 'stays'
      if (a.startsWith('-') && script === null) continue
      if (script === null && (a === 'run' || a === 'run-script')) continue
      if (script === null) {
        // `npm t` is `npm test`. A package manager's own commands end by themselves.
        if (['ci', 'install', 'i', 'ls', 'list', 'view', 'why', 'outdated', 'config', 'root', 'bin', '--version'].includes(a)) return 'quick'
        if (a === 'exec' || a === 'dlx' || a === 'x') return tool(args.slice(k + 1).filter((x) => x !== '--'))
        script = a === 't' ? 'test' : a
        continue
      }
      rest.push(a)
    }
    if (script === null || at === null) return script === null ? 'quick' : 'stays'
    if (workspace !== null) at = workspaceDir(at, workspace, deps)
    const pkg = at === null ? null : deps.readPackage(at)
    const body = pkg && Object.prototype.hasOwnProperty.call(pkg.scripts, script) ? pkg.scripts[script] : null
    if (body === null) return pkg && pm !== 'npm' ? tool([script, ...rest]) : 'stays'
    if (STAYING_NAME.test(script)) return 'stays'
    const named = ctx.named || HEAVY_SCRIPT.test(script)
    const judge = (src: string): Verdict => { try { return classify(src, at, sh.vars, { ...ctx, depth: depth + 1, named }, null, sh.changes) } catch { return 'stays' } }
    // `pre<name>` and `post<name>` run with it, so they have to end too. They get none of its arguments.
    let around: Verdict = 'quick'
    for (const other of [`pre${script}`, `post${script}`]) {
      if (!pkg || !Object.prototype.hasOwnProperty.call(pkg.scripts, other)) continue
      const v = judge(pkg.scripts[other])
      if (v !== 'heavy' && v !== 'quick') return 'stays'
      if (v === 'heavy') around = 'heavy'
    }
    const before = ctx.found.length
    let inner = judge(body)
    // Everything in it ends by itself, and its name says that it is a full run (`build: node scripts/build.mjs`).
    if (inner === 'quick' && HEAVY_SCRIPT.test(script)) {
      inner = 'heavy'
      ctx.found.push(HEAVY_SCRIPT.exec(script)![1].replace(':', '-'))
    }
    if (inner !== 'heavy') return inner === 'quick' ? around : 'stays'
    if (rest.some((a) => a !== null && stays(a))) return 'stays'
    // Arguments passed on to it can narrow it, or turn it into a watcher.
    const own = narrowed(rest, { not: /^(--debug|--help|-h|--list|--changed)$/, filesNarrow: true }, true)
    if (own !== 'quick') return own
    ctx.found.length = before
    return around
  }

  /** `tokens[k]` is where the body of a function should start. Returns where it ends, or -1. */
  const define = (name: string | null, k: number): number => {
    while (isOp(tokens[k], '\n')) k++
    if (name === null || !isWord(tokens[k], '{')) return -1
    let open = 1
    let end = k + 1
    for (; end < tokens.length; end++) {
      step()
      if (isWord(tokens[end], '{')) open++
      if (isWord(tokens[end], '}') && --open === 0) break
    }
    if (open) return -1
    sh.functions.set(name, tokens.slice(k + 1, end))
    words = []
    return end
  }

  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]
    if ('heredoc' in t) { heredoc = t.heredoc; continue }
    if ('word' in t) {
      if (skipNext) {
        skipNext = false
        if (!substitutions(t.word)) return 'stays'
        const path = writes ? text(t.word) : null
        const full = path === null ? null : resolveDir(sh.dir, path)
        if (full !== null) target = { path: full, more: writes === 'more' }
        continue
      }
      // `function name {`
      if (words.length === 2 && text(words[0]) === 'function' && isWord(t, '{')) {
        k = define(text(words[1]), k)
        if (k < 0) return 'other'
        continue
      }
      words.push(t.word)
      continue
    }
    if (t.op === 'redirect') { skipNext = true; writes = t.writes; continue }
    skipNext = false
    if (t.op === ';;') return 'other'
    if (t.op === '(') {
      // `name() {`: judged where it is called.
      const named = words.length === 1 || (words.length === 2 && text(words[0]) === 'function')
      if (named && isOp(tokens[k + 1], ')')) {
        k = define(text(words[words.length - 1]), k + 2)
        if (k < 0) return 'other'
        continue
      }
      // `(` after a word is not a subshell either.
      if (words.some((w) => !['do', 'then', 'else', 'if', '!', 'time'].includes(text(w) ?? ''))) return 'other'
      words = []
      dirs.push(sh.dir)
      continue
    }
    if (!flush()) return 'stays'
    if (t.op === ')') {
      if (!dirs.length) return 'other'
      sh.dir = dirs.pop() ?? null
    }
  }
  if (!flush()) return 'stays'
  if (dirs.length) return 'other'
  if (unknown) return 'other'
  return heavy ? 'heavy' : 'quick'
}

function resolveDir(base: string | null, to: string): string | null {
  if (/^~/.test(to) || /[*?[]/.test(to)) return null
  const full = to.startsWith('/') ? to : base === null ? null : `${base}/${to}`
  if (full === null) return null
  const out: string[] = []
  for (const s of full.split('/')) {
    if (!s || s === '.') continue
    if (s === '..') out.pop()
    else out.push(s)
  }
  return `/${out.join('/')}`
}

/** The directory of an npm workspace, given by its path or its package name. */
function workspaceDir(root: string, id: string, deps: HeavyDeps): string | null {
  const direct = resolveDir(root, id)
  if (direct && deps.readPackage(direct)) return direct
  for (const pattern of deps.readPackage(root)?.workspaces ?? []) {
    const at = resolveDir(root, pattern.replace(/\/\*+$/, ''))
    if (at === null) continue
    const found = (pattern.endsWith('*') ? deps.listDirs(at).map((d) => `${at}/${d}`) : [at]).find((d) => deps.readPackage(d)?.name === id)
    if (found) return found
  }
  return null
}
