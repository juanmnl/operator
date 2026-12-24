import { describe, expect, it } from 'vitest'
import { HEAVY_SCRIPT, HEAVY_TOOLS, isHeavyCommand, PREFILTER, type HeavyDeps, type PackageInfo } from './heavy-run'

// Scripts copied from the projects the lanes work in, plus the shapes that must never match.
const PACKAGES: Record<string, PackageInfo> = {
  '/app': {
    name: 'app',
    workspaces: ['apps/*', 'tools/one'],
    scripts: {
      test: 'vitest run', 'test:watch': 'vitest', build: 'pnpm typecheck && vite build', typecheck: 'tsc --noEmit && tsc -p server/tsconfig.json',
      dev: 'node scripts/dev.ts', start: 'node scripts/start.ts', preview: 'vite preview', lint: 'eslint .', 'lint:watch': 'eslint . --watch',
      'build:site': 'bash scripts/build-site.sh', 'build:watch': 'tsc -w', 'build:all': 'npm run build && npm run preview', 'test:ui': 'vitest --ui',
      'test:scripts': 'node --experimental-strip-types --test scripts/*.test.ts', e2e: 'playwright test', 'test:loop': 'npm run test:loop', companion: 'node server/main.ts',
      'build:chain': 'npm run companion', 'build:mixed': 'node gen.mjs && npm run companion',
      'build:bg': 'node a.mjs & node b.mjs', 'build:log': 'node scripts/a.mjs > out.log 2>&1',
      // Review #5122, L1: long-running text behind a test or build name.
      'build:css': 'tailwindcss -i a.css -o b.css -w', 'build:lib': 'rollup -c -w', 'build:libcw': 'rollup -cw', 'build:w': 'webpack -w', 'test:mocha': 'mocha -w', 'build:tsc': 'tsc -bw',
      'test:stack': 'docker compose up', 'test:local': 'node app.js', 'test:flag': 'node app.js --test', 'build:serve2': 'webpack serve', 'test:index': 'node index.js', 'build:devserver': 'node scripts/dev-server.mjs', 'test:py': 'python3 -m http.server',
      'build:then': 'vite build && node app.js', 'build:calls': 'npm run companion', 'build:json': "CFG=${CFG:-'{\"a\":[]}'} node server.js", 'build:unread': 'node scripts/a.mjs `date`',
      // The same programs, ending by themselves.
      'build:css1': 'tailwindcss -i a.css -o b.css --minify', 'build:lib1': 'rollup -c', 'build:w1': 'cross-env NODE_ENV=production webpack --config webpack.dev.js', 'test:mocha1': 'mocha',
      'build:tscwatch': 'tsc -watch -p ./', 'build:vuewatch': 'vue-tsc -watch -p ./',
      // Review #5128, F2. `pre` and `post` scripts run with the one between them.
      'build:wc': 'rollup -wc', 'build:wp': 'webpack w', 'build:wps': 'webpack s', 'build:turbo': 'turbo run build:watch', 'build:turbo2': 'turbo run web#dev', 'build:turbo3': 'turbo run build-watch lint',
      'test:srv': 'vitest run', 'posttest:srv': 'node server.js', 'build:pre': 'vite build', 'prebuild:pre': 'npm run dev', 'test:prew': 'vitest run', 'pretest:prew': 'webpack -w',
      'build:around': 'vite build', 'prebuild:around': 'rimraf dist', 'postbuild:around': 'node -e "1"', 'docs': 'node -e "1"', predocs: 'tsc -b', 'build:silent': 'rollup -s -c', 'build:turbo1': 'turbo run build --filter=web',
      // F4. Helpers that only touch files.
      'build:clean': 'rimraf dist && tsc', 'build:helpers': 'rm -rf dist && mkdirp dist && npx copyfiles src/a.css dist && cp a dist && echo done && cross-env CI=1 vite build', 'build:clean2': 'rimraf dist && npm run companion',
      // Shapes of real scripts on this machine.
      'build:record': 'vite build && node scripts/minify-record.mjs && node scripts/park-dist.mjs', 'build:font': 'node scripts/build-hand-font.mjs && python3 scripts/hand-font-features.py',
      'build:pages': 'npm run pieces && astro build', pieces: 'node scripts/og-pieces.mjs', 'test:node': 'node --experimental-strip-types --test test/server.test.ts test/venues.test.ts',
      'test:env': `DB=\${DB:-postgres://a:b@localhost:5432/x} M=\${M:-'{"tenants":[]}'} tsx --test test/*.test.ts`, 'test:run': 'node run-tests.mjs', 'test:wrapped': 'vitest run', 'pretest:wrapped': 'tsc -b',
    },
  },
  '/app/electron': { name: 'shell', scripts: { test: 'vitest run', build: 'npm run build:main && npm run build:renderer', 'build:main': 'node scripts/build-main.mjs', 'build:renderer': '../node_modules/.bin/vite build --config vite.config.ts', dev: 'node scripts/dev.mjs' } },
  '/app/apps/web': { name: '@x/web', scripts: { test: 'tsx scripts/run-tests.ts', build: 'vite build --watch' } },
}
const deps: HeavyDeps = {
  readPackage: (d) => PACKAGES[d] ?? null,
  listDirs: (d) => (d === '/app/apps' ? ['web', 'empty'] : []),
}
const heavy = (cmd: string, cwd = '/app') => isHeavyCommand(cmd, cwd, deps)

describe('heavy runs', () => {
  it.each([
    'npm test', 'npm t', 'npm run test', 'npm run -s typecheck', 'pnpm test', 'pnpm build', 'yarn build', 'npm run build', 'npm run build:site', 'npm run e2e', 'npm run test:scripts', 'npm run build:log',
    'npm run build:css1', 'npm run build:lib1', 'npm run build:w1', 'npm run test:mocha1', 'npm run build:record', 'npm run build:font', 'npm run build:pages', 'npm run test:node', 'npm run test:env', 'npm run test:run',
    'npm run build:around', 'npm run docs', 'npm run build:silent', 'npm run build:turbo1', 'npm run build:clean', 'npm run build:helpers', 'npm test && npx rimraf out', 'npm run test:wrapped -- src/a.test.ts',
    'npx vitest run', 'npx vitest', 'npx --no-install vitest run --reporter=dot', 'npx vitest run --reporter dot', 'npx vitest run -t "a name"', './node_modules/.bin/vitest run', 'pnpm exec vitest run', 'pnpm vitest run',
    'npx tsc --noEmit --pretty false', 'npx vitest run .', 'npm run lint && npm test', 'npx eslint . && npx tsc --noEmit', 'npx eslint src/server.ts && npm test',
    'npx tsc --noEmit', 'npx tsc --noEmit -p .', 'npx tsc -b', 'npx jest', 'npx playwright test', 'npx playwright test tests/a.spec.ts', 'npx vite build --outDir /tmp/x', 'npx electron-builder --mac',
  ])('%s', (cmd) => { expect(heavy(cmd)).toBe(true) })

  it.each([
    ['quotes and a pipe', `npx vitest run 2>&1 | grep -E "Test Files|Tests |×|FAIL" | head`],
    ['a leading assignment', `FOO='a b' NO_COLOR=1 npx vitest run`],
    ['several commands', `cd electron && npm test 2>&1 | tail -8; echo "exit=\${pipestatus[1]}"; git status --short`],
    ['subshells', `(npx tsc --noEmit -p . ; echo "root $?") 2>&1 | tail -3; (cd electron && npm run typecheck || true); (cd electron && npx vitest run 2>&1 | tail -6)`.replace('npm run typecheck || true', 'npm test')],
    ['a subshell that changes directory', `(cd electron && npm run build:main) && npm run e2e`],
    ['a heredoc', `cat > /tmp/f <<'EOF'\nnpm run dev & $(x) "unclosed\nEOF\nnpm test`],
    ['a command substitution', `out=$(npm test 2>&1); echo "$out" | tail -3`],
    ['a loop', `for i in 1 2 3; do npx vitest run > /tmp/$i.log 2>&1; echo "run $i exit $?"; done`],
    ['a followed variable', `D=/app/electron; cd $D && npm test`],
    ['a program path in a variable', `R=/app; $R/node_modules/.bin/vite build`],
    ['wrappers', `env CI=1 nice -n 5 timeout -k 5 400 npx vitest run`],
    ['known runs in the background', `(npx vitest run > a.log 2>&1) & (cd electron && npx vitest run > b.log 2>&1) & wait`],
    ['inline scripts around it', `python3 - <<'E'\nprint(1)\nE\nnpm test && node -e "console.log(1)"`],
    ['a workspace by name', `npm test -w @x/web`],
    ['a prefix', `npm --prefix electron run build`],
    ['a commit after it', `npm test && git commit -qm "Fix the dev server (npm run dev)"`],
  ])('matches with %s', (_n, cmd) => { expect(heavy(cmd)).toBe(true) })
})

describe('never matched', () => {
  it.each([
    'npm run dev', 'npm start', 'npm run preview', 'npx vite', 'npx vite preview', 'npx vite dev', 'npm run companion', 'node scripts/dev.mjs', 'python3 -m http.server 8000', 'npx next dev', 'npx next start',
    'npm run test:watch -- --watch', 'npx vitest --watch', 'npx vitest watch', 'npx vitest dev', 'npx vitest run --ui', 'npm run test:ui', 'npx jest --watchAll', 'npx tsc -w', 'npx tsc --noEmit --watch', 'npm run build:watch', 'npm run build -- --watch', 'npm run build -w @x/web', 'npx playwright test --ui', 'npx playwright show-report', 'npx vite build --watch',
    'npm run build:css', 'npm run build:lib', 'npm run build:libcw', 'npm run build:w', 'npm run test:mocha', 'npm run build:tsc', 'npm run test:stack', 'npm run test:local', 'npm run test:flag', 'npm run build:serve2', 'npm run test:index', 'npm run build:devserver', 'npm run test:py', 'npm run build:then', 'npm run build:calls', 'npm run build:json', 'npm run build:unread',
    'npm run build:wc', 'npm run build:wp', 'npm run build:wps', 'npm run build:turbo', 'npm run build:turbo2', 'npm run build:turbo3', 'npm run test:srv', 'npm run build:pre', 'npm run test:prew', 'npm run build:clean2', 'npm run build:lib1 -- -wc', 'npx vite build -wm x',
    'npx tsc -bw', 'npm run build:lib1 -- -w', 'npm run build:lib1 -- -cw', 'npm run lint:watch && npm test', 'docker compose up & npm test',
    'npm run build && npm run dev', 'npm run build:all', 'npm run build:chain', 'npm run build:mixed', 'npm test; tail -f out.log', 'npm test && npx electron .', 'npm run build & npm run preview &', 'npm run build:bg', 'while true; do npm test; sleep 5; done', 'until npm test; do :; done', 'npm test; $(npm run dev)', 'npm run build && node server.js', 'npm test && sleep 3600', 'npm test && ./serve.sh', 'npm run build && curl -N http://localhost:1/events',
  ])('a server, a watcher or an unknown program: %s', (cmd) => { expect(heavy(cmd)).toBe(false) })

  it.each([
    'npx vitest run src/a.test.ts', 'npx vitest run src/main/ --reporter=dot', 'npm test -- src/a.test.ts', 'npx jest src/a.test.ts', 'npx tsc --noEmit src/a.ts', 'npx vitest run "$F"', 'npx vitest run --changed', 'npx playwright test --list', 'npx vitest list', 'npx playwright install webkit',
  ])('only part of the suite, or no run: %s', (cmd) => { expect(heavy(cmd)).toBe(false) })

  it.each([
    'git commit -m "npm test passes"', 'echo npm test', 'grep -rn "vitest run" .', 'npm ci', 'npm run lint', 'cat <<EOF\nnpm test\nEOF', '# npm test', 'ls', '',
  ])('text that only mentions one: %s', (cmd) => { expect(heavy(cmd)).toBe(false) })

  it.each([
    ['an unclosed quote', `npm test "`], ['backticks', 'npm test `date`'], ['an unclosed subshell', '(npm test'], ['a missing heredoc end', 'npm test <<EOF\nx'], ['a function', 'f() { npm test; }; f'], ['a case', 'case x in x) npm test ;; esac'],
    ['its own use of descriptor 9', 'npm test 9> x'], ['an unknown directory', 'cd "$NOPE" && npm test'], ['no package.json', 'cd /none && npm test'], ['a script that calls itself', 'npm run test:loop'], ['a filter', 'pnpm --filter web test'],
  ])('text it does not read: %s', (_n, cmd) => { expect(heavy(cmd)).toBe(false) })

  it.each([
    'node src/a.test.ts', 'cat src/a.test.ts', 'npx eslint src/a.test.ts', 'npm run lint -- src/a.test.ts', 'node --test src/a.test.ts', 'npx vitest run src/a.test.ts --pretty false', 'git diff -- src/build.test.ts',
  ])('a file name with .test. is not a full run: %s', (cmd) => { expect(heavy(cmd)).toBe(false) })

  // Review #5140, G1. TypeScript accepts its long options with one dash.
  it.each([false, true])('tsc and vue-tsc with -watch never match, and full runs still do (background: %s)', (background) => {
    const match = (cmd: string) => isHeavyCommand(cmd, '/app', deps, background)
    for (const t of ['tsc', 'vue-tsc']) {
      for (const args of ['-watch', '--watch', '-b -watch', '-watch -p ./']) expect([t, args, match(`npx ${t} ${args}`)]).toEqual([t, args, false])
      for (const args of ['--noEmit', '-b']) expect([t, args, match(`npx ${t} ${args}`)]).toEqual([t, args, true])
    }
    for (const script of ['build:tscwatch', 'build:vuewatch']) expect([script, match(`npm run ${script}`)]).toEqual([script, false])
  })

  it('in the background, matches only what is known to end', () => {
    const bg = (cmd: string) => isHeavyCommand(cmd, '/app', deps, true)
    for (const cmd of ['npx vitest run', 'npm test', 'npm run typecheck', 'npx tsc --noEmit', 'npx playwright test', 'npx vite build', 'npm run build', 'npm run test:node', 'npm run build:clean', 'npm run build:around']) expect([cmd, bg(cmd)]).toEqual([cmd, true])
    // Accepted in the foreground on the strength of a name, or able to watch by configuration.
    for (const cmd of ['npm run build:site', 'npm run build:font', 'npm run build:lib1', 'npm run test:mocha1', 'npm run test:run', 'npx vitest']) expect([cmd, heavy(cmd), bg(cmd)]).toEqual([cmd, true, false])
    for (const cmd of ['npm run dev', 'npm run test:local', 'npm run build:w', 'npx vitest --watch', 'npm run build:wc', 'npm run build:wp', 'npm run build:wps', 'npm run build:turbo', 'npm run test:srv', 'npm run build:pre', 'npm run test:prew']) expect([cmd, bg(cmd)]).toEqual([cmd, false])
  })

  it('keeps a directory change inside its subshell', () => {
    expect(heavy('(cd /none) && npm test')).toBe(true)
    expect(heavy('cd /none; npm test')).toBe(false)
  })
})

it('has a prefilter word in every pattern, so the shell stage never drops a match', () => {
  const has = (s: string) => PREFILTER.some((w) => s.includes(w))
  for (const tool of Object.keys(HEAVY_TOOLS)) expect(has(tool), tool).toBe(true)
  const names = /\^\((.+?)\)\(/.exec(HEAVY_SCRIPT.source)![1].split('|')
  expect(names).toContain('build')
  for (const n of names) expect(has(n), n).toBe(true)
  // `npm t` is the one spelling without a word of its own.
  expect(has('npm t')).toBe(false)
})
