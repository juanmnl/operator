// Which Bash commands count as a heavy run: a full test suite, a typecheck, a build or a Playwright run.
//
// Used by the lanes' PreToolUse hook (heavy-run-hook-entry.ts), which makes a matched command take one of
// the machine's slots before it starts (heavy-slots.ts). Measurements that led to it:
// dev/results/efficiency-measurements-2026-12-23.md, section A.
//
// THE RULE FOR A WHOLE COMMAND LINE. The shell that runs the line holds the slot until the line ends, and
// a child it leaves behind can keep holding it. So a line matches only when it contains a heavy run AND
// every other command in it is known to end soon (`QUICK`). A dev server, a watcher or a program this file
// does not know makes the whole line unmatched. An unmatched heavy run only costs the limit one run; a
// matched server would take a slot for hours. A known run put in the background with `&` ends by itself,
// so it may match; it keeps the slot until it ends, which is right.
//
// Pure apart from `readScripts`, which the caller supplies to look up package.json scripts.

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

/** Flags of the tools above that take the next word as their value, so that word is not a file. */
const VALUE_FLAG = /^(-c|--config|--project|-p|-r|--root|--dir|--reporter|--pool|--environment|--outputFile|--maxWorkers|--minWorkers|--testTimeout|--hookTimeout|--retry|--bail|--shard|--mode|-t|--testNamePattern|--outDir|--target|--module|--moduleResolution|--lib|--jsx|--types|--rootDir|--coverage\.[\w.]+|--poolOptions\.[\w.]+)$/

/** Commands that end by themselves in seconds and start nothing that stays. */
const QUICK = new Set((
  ': [ [[ awk basename break cat cd chmod cmp continue cp createdb cut date df diff dirname dropdb du echo egrep env exit export false fgrep ' +
  'file find grep head jq kill ln local ls md5 md5sum mkdir mktemp mv nl paste pgrep printf ps psql pwd read readlink realpath rev rg ' +
  'rm rmdir sed seq set shasum shopt setopt sort stat sysctl tail tee test tar touch tr true type uname uniq unlink unset unsetopt uptime wait wc which'
).split(' '))

/** Words the hook's shell looks for before it starts Node at all (heavy-slots.ts). Every pattern above has
 *  to contain one of them, which heavy-run.test.ts checks. */
export const PREFILTER = ['vitest', 'jest', 'tsc', 'playwright', 'vite', 'next', 'astro', 'electron-builder', 'test', 'build', 'typecheck', 'type-check', 'check-types', 'check:types', 'e2e'] as const

// ---- Reading a command line ---------------------------------------------------------------------

/** Text, or null for a part whose value is not known here (an unset variable, a command's output). */
type Part = { lit: string } | { name: string } | null
interface Word { parts: Part[] }
type Token = { word: Word } | { op: string }

class Unreadable extends Error {}

const OPS = ['&&', '||', ';;', '|&', ';', '|', '&', '(', ')', '\n']

/** Split shell text into words and operators. Throws `Unreadable` for syntax it does not handle, which the
 *  caller turns into "no match". Command substitutions are pushed to `nested` as text. */
function tokenize(src: string, nested: string[]): Token[] {
  const out: Token[] = []
  const heredocs: Array<{ tag: string; strip: boolean }> = []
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
      nested.push(src.slice(i + 2, close))
      i = close + 1; (parts ??= []).push(null); return
    }
    if (rest.startsWith('${')) {
      const close = matchClose(src, i + 1, '{', '}')
      if (/[`$]/.test(src.slice(i + 2, close))) throw new Unreadable()
      i = close + 1; (parts ??= []).push(null); return
    }
    if (/^\$[?!#@*$\-0-9]/.test(rest)) { (parts ??= []).push(null); i += 2; return }
    if (rest.startsWith("$'") || rest.startsWith('$"')) throw new Unreadable()
    lit('$'); i++
  }

  while (i < src.length) {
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
        if (src[i] === '\\') { lit(src[i + 1] ?? ''); i += 2 } else if (src[i] === '$') dollar()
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
        heredocs.push({ tag: tag[1] ?? tag[2] ?? tag[3], strip: redirect[0] === '<<-' })
        i += tag[0].length
        continue
      }
      out.push({ op: 'redirect' })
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
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === '\\') { i++; continue }
    if (c === "'") { i = src.indexOf("'", i + 1); if (i < 0) break; continue }
    if (c === '"') {
      for (i++; i < src.length && src[i] !== '"'; i++) if (src[i] === '\\') i++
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
}

/** Does this Bash command contain a full test, typecheck, build or Playwright run, and nothing that may
 *  keep running? Never throws. */
export function isHeavyCommand(command: string, cwd: string, deps: HeavyDeps, background = false): boolean {
  try { return classify(command, cwd, new Map(), { deps, depth: 0, named: false, background }) === 'heavy' } catch { return false }
}

function classify(src: string, cwd: string | null, outer: ReadonlyMap<string, string>, ctx: Context): Verdict {
  const { deps, depth } = ctx
  if (depth > MAX_DEPTH) return 'stays'
  const nested: string[] = []
  const tokens = tokenize(src, nested)
  const vars = new Map(outer)
  let dir = cwd
  let heavy = false
  let unknown = false
  const dirs: Array<string | null> = []
  let words: Word[] = []
  let skipNext = false

  const text = (w: Word): string | null => {
    let s = ''
    for (const p of w.parts) {
      const v = p === null ? null : 'lit' in p ? p.lit : vars.get(p.name) ?? null
      if (v === null) return null
      s += v
    }
    return s
  }
  /** False when the line cannot match any more, whatever follows. */
  const note = (v: Verdict): boolean => {
    if (v === 'heavy') heavy = true
    if (v === 'other') unknown = true
    return v !== 'stays'
  }
  const flush = (): boolean => {
    const cmd = words
    words = []
    return !cmd.length || note(simple(cmd))
  }
  const simple = (cmd: Word[]): Verdict => {
    let argv: Array<string | null> = cmd.map(text)
    // Words that come before a command without being one.
    while (argv.length && ['do', 'then', 'else', 'elif', 'if', '!', '{', 'time'].includes(argv[0] ?? '')) { argv = argv.slice(1); cmd = cmd.slice(1) }
    // Leading assignments. A value that is known is kept, so `D=/x; cd $D` can be followed.
    while (cmd.length) {
      const first = cmd[0].parts[0]
      const m = first && 'lit' in first ? /^([A-Za-z_]\w*)\+?=/.exec(first.lit) : null
      if (!m) break
      const value = argv[0]
      if (cmd.length === 1 && value !== null && !m[0].endsWith('+=')) vars.set(m[1], value.slice(m[0].length))
      else if (cmd.length === 1) vars.delete(m[1])
      argv = argv.slice(1); cmd = cmd.slice(1)
    }
    if (!argv.length) return 'quick'
    return run(argv)
  }
  const run = (argv: Array<string | null>): Verdict => {
    const name = argv[0]
    if (name === null) return 'other'
    const args = argv.slice(1)
    if (['done', 'fi', '}', 'for'].includes(name)) return 'quick'
    if (name === 'cd') {
      const to = args.find((a) => a !== '--')
      dir = typeof to === 'string' && to !== '-' ? resolveDir(dir, to) : null
      return 'quick'
    }
    if (name === 'export') {
      for (const a of args) {
        const m = a === null ? null : /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(a)
        if (m) vars.set(m[1], m[2])
      }
      return 'quick'
    }
    // Programs that only run another one.
    if (name === 'env' || name === 'cross-env' || name === 'nice' || name === 'caffeinate' || name === 'command' || name === 'timeout' || name === 'gtimeout') {
      let k = 0
      while (k < args.length) {
        const a = args[k]
        if (a === null) return 'other'
        if (/^(-n|-k|-s|--signal|--kill-after|-u)$/.test(a)) k += 2
        else if (a.startsWith('-') || /^[A-Za-z_]\w*=/.test(a)) k++
        else break
      }
      if (name.endsWith('timeout')) k++
      return k < args.length ? run(args.slice(k)) : 'quick'
    }
    if (name === 'git') return args[0] === 'daemon' || args[0] === 'gui' || args[0] === 'instaweb' ? 'other' : 'quick'
    if (name === 'tail') return args.some((a) => a === null || /^(-\w*[fF]\w*|--follow.*|--retry)$/.test(a)) ? 'other' : 'quick'
    if (name === 'node' || name === 'tsx') return nodeRun(args)
    if (name === 'bash' || name === 'sh' || name === 'zsh') return scriptFile(args)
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
      k += /^(-r|--require|--import|--loader|--env-file)$/.test(args[k] ?? '') ? 2 : 1
    }
    return scriptFile(args.slice(k))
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
    if (argv[0] === 'tsx') return nodeRun(argv.slice(1))
    // The program may be given by path (`node_modules/.bin/vitest`, `$R/node_modules/.bin/vite`).
    const base = argv[0]?.split('/').pop() ?? ''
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
    return narrowed(hasSub ? args.slice(1) : args, t)
  }
  /** The run's own arguments: is it still the full run? A run over some files ends soon, so it neither
   *  matches nor stops the rest of the line from matching. */
  const narrowed = (args: Array<string | null>, t: Pick<Tool, 'not' | 'filesNarrow'>): Verdict => {
    let files = false
    for (let k = 0; k < args.length; k++) {
      const a = args[k]
      if (a === null) { files = true; continue }
      if (t.not.test(a.split('=')[0]) && !/=false$/.test(a)) return /^(--changed|-o|--onlyChanged|--findRelatedTests|--list|--listTests|--listFilesOnly|--showConfig|--help|-h|--version|-v)$/.test(a.split('=')[0]) ? 'quick' : 'stays'
      if (VALUE_FLAG.test(a)) { k++; continue }
      // `.` is everything, and `--pretty false` is a flag's value.
      if (!a.startsWith('-') && !['.', './', 'true', 'false'].includes(a)) files = true
    }
    if (!files || !t.filesNarrow) return 'heavy'
    // `vitest watch`, `vitest dev` and the like read as a file name here.
    return args.some((a) => a !== null && /^(watch|dev|bench|init|ui)$/.test(a)) ? 'stays' : 'quick'
  }
  const packageManager = (pm: string, args: Array<string | null>): Verdict => {
    let at = dir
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
    const judge = (src: string): Verdict => { try { return classify(src, at, vars, { ...ctx, depth: depth + 1, named }) } catch { return 'stays' } }
    // `pre<name>` and `post<name>` run with it, so they have to end too. They get none of its arguments.
    let around: Verdict = 'quick'
    for (const other of [`pre${script}`, `post${script}`]) {
      if (!pkg || !Object.prototype.hasOwnProperty.call(pkg.scripts, other)) continue
      const v = judge(pkg.scripts[other])
      if (v !== 'heavy' && v !== 'quick') return 'stays'
      if (v === 'heavy') around = 'heavy'
    }
    let inner = judge(body)
    // Everything in it ends by itself, and its name says that it is a full run (`build: node scripts/build.mjs`).
    if (inner === 'quick' && HEAVY_SCRIPT.test(script)) inner = 'heavy'
    if (inner !== 'heavy') return inner === 'quick' ? around : 'stays'
    if (rest.some((a) => a !== null && stays(a))) return 'stays'
    // Arguments passed on to it can narrow it, or turn it into a watcher.
    const own = narrowed(rest, { not: /^(--debug|--help|-h|--list|--changed)$/, filesNarrow: true })
    return own === 'quick' ? around : own
  }

  for (const t of tokens) {
    if ('word' in t) {
      if (skipNext) { skipNext = false; continue }
      words.push(t.word)
      continue
    }
    if (t.op === 'redirect') { skipNext = true; continue }
    skipNext = false
    if (t.op === ';;') return 'other'
    if (t.op === '(') {
      // `name()` defines a function; `(` after a word is not a subshell either.
      if (words.some((w) => !['do', 'then', 'else', 'if', '!', 'time'].includes(text(w) ?? ''))) return 'other'
      words = []
      dirs.push(dir)
      continue
    }
    if (!flush()) return 'stays'
    if (t.op === ')') {
      if (!dirs.length) return 'other'
      dir = dirs.pop() ?? null
    }
  }
  if (!flush()) return 'stays'
  if (dirs.length) return 'other'
  for (const n of nested) {
    if (!note(classify(n, dir, vars, { ...ctx, depth: depth + 1 }))) return 'stays'
  }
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
