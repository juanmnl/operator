// `wait.sh` in real shells with real locks, shared by one test file per shell so that the two run side by
// side. The scripts here poll faster than the shipped one and are otherwise the same text.
//
// The real locks need a `lockf` that takes a descriptor, which not every macOS has. Where it is missing those
// tests are skipped and the title says why; the app then runs every command without a limit. The tests with
// a stand-in for `lockf` need no lock and always run.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { heavyRunLog, MAX_SLOTS, prepareHeavySlots, readHeavyRunLimit, WAIT_MAX_SECONDS, waitScript, writeHeavyRunLimit } from './heavy-slots'
import { shellQuote } from './shell-quote'

/** Why the real locks cannot be tested here, or null. */
const noLock = ((): string | null => {
  if (!existsSync('/usr/bin/lockf')) return 'no /usr/bin/lockf'
  const r = spawnSync('/bin/sh', ['-c', 'exec 9< /dev/null && /usr/bin/lockf -s -t 0 9'], { encoding: 'utf8' })
  // `/dev/null` cannot be locked everywhere, so only the usage error (64) counts as "no such form".
  return r.status === 64 ? 'this lockf does not take a descriptor' : null
})()

const suite = (shell: string) => describe.runIf(existsSync(shell))(`wait.sh in ${shell}`, () => {
  const wait = (waitMax: number, lockf?: string) => writeFileSync(join(dir, 'wait.sh'), waitScript(dir, { waitMax, pollSeconds: 0.1, lockf }))
  const prefix = () => `. ${shellQuote(join(dir, 'wait.sh'))} tsc+vite\n`
  const logged = () => readFileSync(heavyRunLog(dir), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
  let root: string
  let dir: string
  const children: ChildProcess[] = []
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "op slots' ")))
    dir = join(root, 'heavy-slots')
    prepareHeavySlots('/x', '/y', dir)
    wait(WAIT_MAX_SECONDS)
  })
  afterEach(() => {
    for (const c of children.splice(0)) { try { process.kill(-c.pid!, 'SIGKILL') } catch { /* ended */ } }
    rmSync(root, { recursive: true, force: true })
  })
  /** As Claude Code runs a command: one string handed to `eval` in a fresh shell. */
  const argv = (command: string) => ['-c', `eval ${shellQuote(prefix() + command)}`]
  const runSync = (command: string, opts = {}) => spawnSync(shell, argv(command), { encoding: 'utf8', cwd: root, ...opts })
  /** A run that holds a slot until it is killed. Resolves once it has the slot. */
  const start = (command: string): Promise<ChildProcess & { text: () => string }> => new Promise((resolve) => {
    const c = spawn(shell, argv(command), { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    children.push(c)
    let text = ''
    const on = (d: Buffer) => { text += d; if (text.includes('HELD')) resolve(Object.assign(c, { text: () => text })) }
    c.stdout!.on('data', on); c.stderr!.on('data', on)
  })
  const hold = () => start('echo HELD; while :; do /bin/sleep 0.2; done')
  const free = () => [1, 2, 3].slice(0, readHeavyRunLimit(dir)).filter((i) => spawnSync('/usr/bin/lockf', ['-k', '-s', '-t', '0', join(dir, `slot-${i}`), '/usr/bin/true']).status === 0).length
  const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)); expect(ok()).toBe(true) }

  /** A stand-in for `lockf`. 75 is "locked by someone else". */
  const stub = (body: string, max = WAIT_MAX_SECONDS) => {
    const path = join(root, 'lockf')
    writeFileSync(path, `#!/bin/sh\n${body}\n`)
    chmodSync(path, 0o755)
    wait(max, path)
  }

  it('leaves the command as it was: output, exit code, cwd, variables and quoting', () => {
    const cases = [
      `echo "a  b" 'c $HOME' \\"d\\" | tr a-z A-Z; (exit 7)`,
      `X='1 2' /usr/bin/env | grep ^X=; pwd; echo err >&2; false`,
      `(cd / && pwd) && cat <<'EOF' | head -2\nit's $x "q"\n  two\nthree\nEOF`,
      `echo "$# [$1] $0"; set -- a b; echo $#`,
      `true && { echo x; } || echo y; exit 3`,
      `echo "\${__op_dir-unset} \${__op_n-unset} \${__op_state-unset} \${__op_i-unset} \${__op_start-unset} \${__op_parent-unset} \${__op_waited-unset} \${__op_log-unset} \${__op_kind-unset} \${__op_bg-unset} \${__op_asked-unset}"`,
    ]
    for (const command of cases) {
      const plain = spawnSync(shell, ['-c', `eval ${shellQuote(command)}`], { encoding: 'utf8', cwd: root })
      const got = runSync(command)
      expect([got.status, got.stdout, got.stderr], command).toEqual([plain.status, plain.stdout, plain.stderr])
    }
  })

  it('logs a run that did not wait, and nothing of its command', () => {
    stub('exit 0')
    const before = Math.floor(Date.now() / 1000)
    runSync('echo secret')
    expect(logged()).toEqual([{ start: expect.any(Number), end: expect.any(Number), kind: 'tsc+vite', bg: 0, limit: 2, got: 'slot' }])
    const [l] = logged()
    expect(l.end).toBe(l.start)
    expect(l.start).toBeGreaterThanOrEqual(before)
    // Not one of the hook's words, and no word at all, which an older hook sends.
    const at = shellQuote(join(dir, 'wait.sh'))
    for (const args of [`'a"b' bg`, '']) spawnSync(shell, ['-c', `eval ${shellQuote(`. ${at} ${args}\necho ran`)}`], { cwd: root })
    expect(logged().slice(1).map((x) => [x.kind, x.bg])).toEqual([['other', 1], ['other', 0]])
    spawnSync(shell, ['-c', `eval ${shellQuote(`. ${at} e2e\necho ran`)}`], { cwd: root })
    expect(logged().at(-1)!.kind).toBe('e2e')
  })
  it('runs the command when the log is missing or cannot be written, and does not make it', () => {
    stub('exit 0')
    chmodSync(heavyRunLog(dir), 0o400)
    expect(runSync('echo ran; exit 5')).toMatchObject({ status: 5, stdout: 'ran\n', stderr: '' })
    rmSync(join(root, 'logs'), { recursive: true, force: true })
    expect(runSync('echo ran; exit 5')).toMatchObject({ status: 5, stdout: 'ran\n', stderr: '' })
    expect(existsSync(join(root, 'logs'))).toBe(false)
  })

  it('does not claim a wait when only the clock moved', () => {
    // A slow machine: the first attempt itself takes over a second.
    stub('/bin/sleep 1.1; exit 0')
    const r = runSync('echo ran')
    expect([r.stdout, r.stderr]).toEqual(['ran\n', ''])
  })

  it.each([
    ['is missing', () => wait(WAIT_MAX_SECONDS, '/nonexistent/lockf')],
    ['does not take a descriptor', () => stub('echo "usage: lockf" >&2; exit 64')],
    ['is killed', () => stub('kill -9 $$')],
  ])('runs the command at once when lockf %s', (_n, prepare) => {
    prepare()
    const t = Date.now()
    const r = runSync('echo ran; exit 5')
    expect([r.status, r.stdout]).toEqual([5, 'ran\n'])
    expect(r.stderr).not.toContain('[Operator]')
    expect(Date.now() - t).toBeLessThan(10_000)
  })

  // Review #5122, L2. `~/.zshenv` is read by every zsh, so Claude Code's shell has whatever it sets.
  describe('with unusual startup files', () => {
    /** The environment that makes this shell read `text` at its start, from a directory of the test's own. */
    const startup = (text: string) => {
      writeFileSync(join(root, '.zshenv'), `${text}\n`)
      return { env: { ...process.env, ZDOTDIR: root, BASH_ENV: join(root, '.zshenv') } }
    }
    const options = shell.endsWith('zsh')
      ? ['setopt err_exit', 'setopt err_return', 'typeset -F SECONDS', 'setopt err_exit no_unset; typeset -F SECONDS', 'setopt force_float', 'setopt no_clobber ksh_arrays sh_word_split']
      : ['set -e', 'set -eu', 'set -o pipefail; set -eu', 'set -o noclobber']
    it.each(options)('%s: a free slot, no lock, and the longest wait', (text) => {
      const opts = startup(text)
      const plain = spawnSync(shell, ['-c', 'echo ran; exit 4'], { encoding: 'utf8', cwd: root, ...opts })
      expect([plain.status, plain.stdout]).toEqual([4, 'ran\n'])
      for (const code of [0, 64]) {
        stub(`exit ${code}`)
        const r = runSync('echo ran; exit 4', opts)
        expect([r.status, r.stdout, r.stderr]).toEqual([4, 'ran\n', ''])
      }
      rmSync(join(dir, 'slot-1'))
      expect(runSync('echo ran; exit 4', opts)).toMatchObject({ status: 4, stdout: 'ran\n', stderr: '' })
      // Always locked, with one slot file left, so one attempt per round. The limit of one second has to end
      // the wait, after more than one round.
      stub(`echo x >> ${shellQuote(join(root, 'attempts'))}; exit 75`, 1)
      const r = runSync('echo ran; exit 4', { ...opts, timeout: 30_000 })
      expect([r.status, r.stdout]).toEqual([4, 'ran\n'])
      expect(r.stderr).toMatch(/^\[Operator\] Waiting for a test\/build slot \(limit \d at once\), up to \d+s\.\n\[Operator\] No test\/build slot was free after \S+ \(limit 2 at once\); running anyway\.\n$/)
      const attempts = readFileSync(join(root, 'attempts'), 'utf8').length / 2
      // `force_float` makes the comparison fail, which ends the wait at once instead of never.
      expect(logged().at(-1)).toMatchObject({ got: 'late', limit: 2 })
      if (text.includes('force_float')) expect(attempts).toBe(1)
      else expect(attempts).toBeGreaterThan(1)
    }, 60_000)
    // Review #5128, F1. In these shells an error in a special builtin (`exec`, `.`) ends the shell.
    const posix = shell.endsWith('zsh')
      ? ['setopt posix_builtins', 'emulate sh', 'emulate ksh', 'setopt posix_builtins err_exit no_unset', 'emulate sh; set -eu']
      : ['set -o posix', 'set -o posix; set -eu']
    const broken: Array<[string, () => void]> = [
      ['as they should be', () => {}],
      ['deleted slot files', () => slots((p) => rmSync(p))],
      ['unreadable slot files', () => slots((p) => chmodSync(p, 0))],
      ['the first slot file deleted', () => rmSync(join(dir, 'slot-1'))],
      ['a deleted limit file', () => rmSync(join(dir, 'limit'))],
      ['an unreadable limit file', () => chmodSync(join(dir, 'limit'), 0)],
      ['an empty limit file', () => writeFileSync(join(dir, 'limit'), '')],
      ['no log', () => rmSync(join(root, 'logs'), { recursive: true, force: true })],
      ['a log that cannot be written', () => chmodSync(heavyRunLog(dir), 0o400)],
      ['an odd limit file', () => writeFileSync(join(dir, 'limit'), 'x y\n')],
    ]
    const slots = (f: (path: string) => void) => { for (let i = 1; i <= MAX_SLOTS; i++) f(join(dir, `slot-${i}`)) }
    it.each([...posix, ...options])('%s: the command runs whatever is wrong with the files', (text) => {
      const opts = startup(text)
      for (const [what, damage] of broken) {
        rmSync(dir, { recursive: true, force: true })
        prepareHeavySlots('/x', '/y', dir)
        stub('exit 0')
        damage()
        const r = runSync('echo ran; exit 4', opts)
        expect([r.status, r.stdout, r.stderr], what).toEqual([4, 'ran\n', ''])
      }
    }, 60_000)
    it.each(posix)('%s: the longest wait ends and the command runs', (text) => {
      stub('exit 75', 1)
      const r = runSync('echo ran; exit 4', { ...startup(text), timeout: 30_000 })
      expect([r.status, r.stdout]).toEqual([4, 'ran\n'])
      expect(r.stderr).toMatch(/^\[Operator\] Waiting for a test\/build slot \(limit \d at once\), up to \d+s\.\n\[Operator\] No test\/build slot was free after \d+s .*running anyway\.\n$/)
    }, 60_000)
    it('really makes a failed special builtin end the shell', () => {
      for (const text of posix) {
        const r = spawnSync(shell, ['-c', '. ./none || :; echo survived'], { encoding: 'utf8', cwd: root, ...startup(text) })
        expect([text, r.stdout]).toEqual([text, ''])
      }
    })
    it('really applies them', () => {
      const r = runSync('false; echo no', startup(shell.endsWith('zsh') ? 'setopt err_exit' : 'set -e'))
      expect([r.status, r.stdout]).toEqual([1, ''])
    })
  })

  describe.skipIf(noLock)(`with real locks${noLock ? ` (skipped: ${noLock})` : ''}`, () => {
    it('takes both slots, makes the third wait, and says for how long', async () => {
      const [a] = [await hold(), await hold()]
      expect(free()).toBe(0)
      const third = start('echo HELD third')
      await new Promise((r) => setTimeout(r, 1300))
      process.kill(-a.pid!, 'SIGKILL')
      expect((await third).text()).toMatch(/^\[Operator\] Waiting for a test\/build slot \(limit 2 at once\), up to 300s\.\n\[Operator\] Waited \d+s for a test\/build slot \(limit 2 at once\)\.\nHELD third/)
      const last = logged().at(-1)!
      expect(last).toMatchObject({ got: 'slot', limit: 2 })
      expect(Number(last.end) - Number(last.start)).toBeGreaterThan(0)
    })

    it('says that it waits as soon as it does, and only once', async () => {
      writeHeavyRunLimit(1, dir)
      await hold()
      const c = spawn(shell, argv('echo RAN'), { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      children.push(c)
      let said = ''
      c.stdout!.on('data', (d: Buffer) => { said += d }); c.stderr!.on('data', (d: Buffer) => { said += d })
      await until(() => said.includes('\n'))
      await new Promise((r) => setTimeout(r, 600)) // several more rounds
      expect(said).toBe('[Operator] Waiting for a test/build slot (limit 1 at once), up to 300s.\n')
    })

    it('gives one slot to one of several that start together', async () => {
      writeHeavyRunLimit(1, dir)
      const log = join(root, 'log')
      // Each writes its start and end. Overlapping runs would write two starts in a row.
      const all = Array.from({ length: 4 }, () => start(`echo S >> log; /bin/sleep 0.15; echo E >> log; echo HELD`))
      await Promise.all(all)
      expect(readFileSync(log, 'utf8')).toBe('S\nE\n'.repeat(4))
    }, 30_000)

    it('frees the slot when the holder is killed, and a killed waiter takes nothing', async () => {
      writeHeavyRunLimit(1, dir)
      const holder = await hold()
      const waiter = spawn(shell, argv('echo RAN > ran'), { cwd: root, detached: true, stdio: 'ignore' })
      children.push(waiter)
      await new Promise((r) => setTimeout(r, 500))
      process.kill(-waiter.pid!, 'SIGKILL')
      process.kill(-holder.pid!, 'SIGKILL')
      await until(() => free() === 1)
      expect(existsSync(join(root, 'ran'))).toBe(false)
    })

    it('does not start the run when the lane that asked for it was killed while it waited', async () => {
      writeHeavyRunLimit(1, dir)
      const holder = await hold()
      const waits = `${shell} -c ${shellQuote(argv('echo RAN > ran')[1])} & echo $!; wait`
      const lane = spawn('/bin/sh', ['-c', waits], { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
      children.push(lane)
      const waiter = Number(await new Promise<Buffer>((r) => lane.stdout!.once('data', r)))
      await new Promise((r) => setTimeout(r, 400))
      lane.kill('SIGKILL') // the lane's process only; its shell is left behind
      await until(() => { try { process.kill(waiter, 0); return false } catch { return true } })
      process.kill(-holder.pid!, 'SIGKILL')
      await until(() => free() === 1)
      expect(existsSync(join(root, 'ran'))).toBe(false)
    })

    it('keeps the slot while a child it left behind still runs', async () => {
      writeHeavyRunLimit(1, dir)
      const c = await start('/bin/sleep 1 & echo HELD')
      await new Promise((r) => { if (c.exitCode !== null) r(null); else c.on('exit', r) })
      expect(free()).toBe(0)
      await until(() => free() === 1)
    })

    it('runs anyway after the longest wait', async () => {
      wait(1)
      writeHeavyRunLimit(1, dir)
      await hold()
      const r = runSync('echo ran; exit 4')
      expect([r.status, r.stdout]).toEqual([4, 'ran\n'])
      expect(r.stderr).toMatch(/^\[Operator\] Waiting for a test\/build slot \(limit \d at once\), up to \d+s\.\n\[Operator\] No test\/build slot was free after \d+s \(limit 1 at once\); running anyway\.\n$/)
    })

    it.each([[0, /\n\[Operator\] Waited \d+s for a test\/build slot; the limit is now off\.\nHELD/], [2, /\n\[Operator\] Waited \d+s for a test\/build slot \(limit 2 at once\)\.\nHELD/]])('lets a waiting command go when the setting changes to %d', async (next, said) => {
      writeHeavyRunLimit(1, dir)
      await hold()
      let done = false
      const waiting = start('echo HELD').then((c) => { done = true; return c })
      await new Promise((r) => setTimeout(r, 600))
      expect(done).toBe(false)
      writeHeavyRunLimit(next, dir)
      expect((await waiting).text()).toMatch(said)
    })

    it('runs the command at once when the limit is off, the files are gone or cannot be read', async () => {
      writeHeavyRunLimit(1, dir)
      await hold()
      const quick = () => { const r = runSync('echo ran; exit 5'); expect([r.status, r.stdout]).toEqual([5, 'ran\n']); return r.stderr }
      writeHeavyRunLimit(0, dir)
      expect(quick()).toBe('')
      writeFileSync(join(dir, 'limit'), 'x\n')
      expect(quick()).toBe('')
      writeHeavyRunLimit(2, dir)
      chmodSync(join(dir, 'slot-1'), 0); chmodSync(join(dir, 'slot-2'), 0)
      expect(quick()).toBe('')
      rmSync(join(dir, 'limit'))
      expect(quick()).toBe('')
      rmSync(join(dir, 'wait.sh'))
      quick()
    })
  })
})

export { suite as waitScriptSuite }
