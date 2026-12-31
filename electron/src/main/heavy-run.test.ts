import { describe, expect, it } from 'vitest'
import { FILES_WITHOUT_SLOT, HEAVY_SCRIPT, HEAVY_TOOLS, heavyKind, isHeavyCommand, MATCH_MAX_MS, PREFILTER, type HeavyDeps, type PackageInfo } from './heavy-run'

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
/** Script files, in the shapes the lanes wrote on 2026-12-30. */
const SCRIPTS: Record<string, string> = {
  '/app/suite.sh': '#!/bin/bash\nset -e\ncd "$1" || exit 1\nnpm test 2>&1 | tail -20\necho "exit $?"\n',
  '/app/types.sh': 'cd /app\nnode_modules/.bin/tsc -p tsconfig.json --noEmit </dev/null; echo "app $?"\nnode_modules/.bin/eslint $(git diff --name-only | grep -E "\\.ts$") </dev/null; echo "lint $?"\n',
  // Several parts at once, through a function that passes its arguments on.
  '/app/parts.sh': `cd "$1" || exit 1
part() { local n=$1 w=$2; shift 2; local o; o=$(nice -n 5 node node_modules/vitest/vitest.mjs run --maxWorkers=$w "$@" 2>&1); local c=$?; echo "$o" | grep -aE "FAIL|Tests " | sort -u; echo "$n exit $c"; }
part rest 3 --exclude 'src/a/**' & part one 2 src/a/b.test.ts & wait
`,
  // Waits until no test runs (Review #6535, H3).
  '/app/patient.sh': `cd "$1" || exit 1
for _ in $(seq 1 90); do
  if pgrep -f 'vites[t]' >/dev/null; then quiet=0; else quiet=$((quiet+1)); fi
  [ $quiet -ge 2 ] && break
  sleep 10
done
npx vitest run
`,
  '/app/patient2.sh': 'until [ -z "$(pgrep -f vitest)" ]; do /bin/sleep 5; done\nnpm test\n',
  // Waits for its own server (Review #6546, L3).
  '/app/server-up.sh': 'for i in 1 2 3; do pgrep -f myserver >/dev/null && break; sleep 1; done\nnpx vitest run\n',
  '/app/one.sh': 'npx vitest run "$@" 2>&1 | tail -5\n',
  '/app/serve.sh': 'npm run build && npm run dev\n',
  '/app/server-in-function.sh': 'up() { node server.js & }\nup\nnpm test\n',
  '/app/outer.sh': 'bash /app/suite.sh /app\n',
  // In its own folder (Review #6535, H6).
  ...Object.fromEntries(Object.entries({
    plain: 'cd "$(dirname "$0")" && npm test', up: 'cd "$(dirname "$0")/.." && npm test', bare: 'cd $(dirname $0); npm test', source: 'cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1\nnpm test', cut: 'cd "${0%/*}" && npm test', zsh: 'cd ${0:a:h} && npm test',
    kept: 'DIR="$(cd "$(dirname "$0")/.." && pwd)"\ncd "$DIR/electron"\nnpm run build:main && npm test', serves: 'cd "$(dirname "$0")/.." && npm run dev', then: 'cd "$(dirname "$0")/.." && npm test && npm run dev',
  }).map(([n, body]) => [`/app/tools/one/${n}.sh`, `${body}\n`])),
  '/app/swap.sh': 'cp start.sh suite.sh\n',
  '/app/quick.sh': 'git status --short\ncat out.log\n',
  '/app/odd.sh': 'case "$1" in a) npm test ;; esac\n',
  '/app/run-checks': 'npx tsc -b\n',
}
const deps: HeavyDeps = {
  readPackage: (d) => PACKAGES[d] ?? null,
  readScript: (p) => SCRIPTS[p] ?? null,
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
    ['an unclosed quote', `npm test "`], ['backticks', 'npm test `date`'], ['an unclosed subshell', '(npm test'], ['a missing heredoc end', 'npm test <<EOF\nx'], ['a case', 'case x in x) npm test ;; esac'],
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

// Forms that took no slot on 2026-12-30 (dev/results/heavy-run-matcher-2026-12-31.md).
describe('a program started by its file', () => {
  it.each([
    'node node_modules/vitest/vitest.mjs run', 'node ./node_modules/vitest/vitest.mjs run --testTimeout=200000 --maxWorkers=2', 'node --max-old-space-size=8192 ../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit', 'node node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/lib/tsc.js -b',
    'node node_modules/vite/bin/vite.js build', 'node node_modules/@playwright/test/cli.js test'.replace('@playwright/test', 'playwright'), 'nice -n 10 node node_modules/vitest/vitest.mjs run --exclude "src/a/**"', '/usr/bin/time -l npx vitest run', 'nohup npx vitest run > a.log 2>&1', '/usr/bin/env CI=1 npm test',
    'node node_modules/eslint/bin/eslint.js . && npx tsc --noEmit', "npx vitest run 2>&1 | sed $'s/\\x1b\\\\[[0-9;]*m//g' | tail -5", 'npx vitest run 2>&1 | grep -E "Tests$"',
  ])('%s', (cmd) => { expect(heavy(cmd)).toBe(true) })
  it.each([
    'node node_modules/vite/bin/vite.js', 'node node_modules/vite/bin/vite.js --port 5173', 'node node_modules/vitest/vitest.mjs --watch', 'node node_modules/typescript/bin/tsc -w', 'node vite.js build', 'node tools/vitest.mjs run', 'node node_modules/vitest/vitest.mjs run src/a.test.ts',
    'node node_modules/some-server/index.js && npm test', 'nohup npm run dev & npm test', 'command -v vitest',
  ])('no slot: %s', (cmd) => { expect(heavy(cmd)).toBe(false) })
})

describe('a shell script file', () => {
  it.each([
    'bash suite.sh /app', '/bin/bash /app/suite.sh /app', 'zsh /app/types.sh 2>&1 | head -40', './types.sh', 'bash -e suite.sh /app', 'source ./types.sh', 'S=/app; zsh $S/types.sh; tail -3 out.log', 'bash parts.sh /app', 'bash run-checks', 'bash one.sh', `bash -c 'cd /app && npm test'`, `bash -lc "npx tsc --noEmit"`,
  ])('is read: %s', (cmd) => { expect(heavy(cmd)).toBe(true) })
  it('is read in the background too, with the stricter rules there', () => {
    const bg = (cmd: string) => isHeavyCommand(cmd, '/app', deps, true)
    expect([bg('bash suite.sh /app'), bg('bash serve.sh'), bg('bash quick.sh')]).toEqual([true, false, false])
  })
  it.each([
    ['one that starts a server', 'bash serve.sh'], ['a server in a function', 'bash server-in-function.sh'], ['one with syntax that is not read', 'bash odd.sh a && npm test'], ['one that is missing', 'bash none.sh && npm test'], ['a second level', 'bash outer.sh'],
    ['nothing heavy in it', 'bash quick.sh'], ['a run over the files it is given', 'bash one.sh src/a.test.ts'], ['a loop that waits for other runs', 'bash patient.sh /app'], ['the same with until', 'bash patient2.sh'], ['such a loop over what npm runs', 'while pgrep -f "npm test" >/dev/null; do sleep 5; done; bash suite.sh /app'], ['such a loop that picks from a list', 'for i in 1 2; do pgrep -fl node | grep -q "vites[t]" || break; sleep 5; done; npm test'], ['such a loop on the line', 'for i in 1 2 3; do pgrep -f vitest || break; sleep 5; done; npm test'], ['a server beside it', 'bash suite.sh /app; npm run dev'], ['a server in -c', `bash -c 'npm run dev'`], ['a script on stdin', 'cat x | bash -s && npm test'],
  ])('no slot: %s', (_n, cmd) => { expect(heavy(cmd)).toBe(false) })
  it('is judged by what the same line wrote into it, not by what was there before', () => {
    expect(heavy(`cat > new.sh <<'E'\ncd /app\nnpm test\nE\nbash new.sh`)).toBe(true)
    expect(heavy(`cat > suite.sh <<'E'\nnpm run dev\nE\nbash suite.sh /app`)).toBe(false)
    expect(heavy(`cat > quick.sh <<'E'\nnpm test\nE\nchmod +x quick.sh && ./quick.sh`)).toBe(true)
    // Text that is not known.
    expect(heavy(`printf 'npm run dev' > suite.sh; bash suite.sh /app`)).toBe(false)
    expect(heavy(`echo 'npm run dev' >> suite.sh; bash suite.sh /app`)).toBe(false)
  })
  // Review #6535, H1. The hook reads the file before the line runs.
  it.each([
    'cp start.sh suite.sh; bash suite.sh /app', 'mv start.sh suite.sh && bash suite.sh /app', `tee suite.sh <<'E'\nnpm run dev\nE\nbash suite.sh /app`, `cat start.sh | tee suite.sh; bash suite.sh /app`, `sed -i '' 's/test/run dev/' suite.sh && bash suite.sh /app`, `sed -i '' 's/test/run dev/' *.sh && bash suite.sh /app`,
    `python3 - <<'E'\nopen("suite.sh", "w").write("npm run dev")\nE\nbash suite.sh /app`, `python3 -c 'open("suite.sh","w")'; bash suite.sh /app`, `perl -pi -e 's/a/b/' suite.sh; bash suite.sh /app`, `node -e 'fs.writeFileSync("/app/suite.sh", x)'; bash suite.sh /app`,
    'git checkout other && bash suite.sh /app', 'git switch other; bash suite.sh /app', 'git pull -q && bash suite.sh /app', 'git stash; bash suite.sh /app', 'git -C /app reset --hard x && bash suite.sh /app', 'git restore . && bash suite.sh /app',
    'cp ../b/*.sh . && bash suite.sh /app', 'cp -R ../b/ /app && bash suite.sh /app', 'F=$(ls -t | head -1); cp x "$F"; bash suite.sh /app', 'for f in suite.sh; do cp start.sh $f; done; bash suite.sh /app', 'ls *.sh | xargs cp start.sh; bash suite.sh /app', 'tar xf a.tar; bash suite.sh /app', 'ln -sf start.sh suite.sh; ./suite.sh /app', 'env A=1 cp start.sh suite.sh; bash suite.sh /app',
    'f() { cp start.sh "$1"; }; f suite.sh; bash suite.sh /app', `bash -c 'cp start.sh suite.sh'; bash suite.sh /app`, 'bash swap.sh; bash suite.sh /app', './swap.sh; ./suite.sh /app',
  ])('is not known after a command that may have changed it: %s', (cmd) => { expect(heavy(cmd)).toBe(false) })
  it.each([
    'chmod +x suite.sh && ./suite.sh /app', 'cat suite.sh; bash suite.sh /app', `grep -n test suite.sh | head; sed -n '1,5p' suite.sh; ls -l suite.sh; bash suite.sh /app`, 'bash suite.sh /app; bash suite.sh /app', './suite.sh /app; ./suite.sh /app', './suite.sh /app && nice -n 5 /app/suite.sh /app', './quick.sh suite.sh; ./suite.sh /app', 'cp a.txt b.txt; bash suite.sh /app', 'cp suite.shx other-suite.sh; bash suite.sh /app',
    'cp a.txt out/ && bash suite.sh /app', 'rm -rf dist; bash suite.sh /app', 'bash suite.sh /app > suite.log; cp suite.log suite.sh.log', 'git status --short; git log -3 -- suite.sh; bash suite.sh /app', 'git add suite.sh && git commit -qm "Fix suite.sh" && bash suite.sh /app', 'git stash list; bash suite.sh /app', 'tar czf a.tgz src; bash suite.sh /app',
    `sed -i '' s/a/b/ suite.sh; cat > suite.sh <<'E'\ncd /app; npm test\nE\nbash suite.sh`, 'bash suite.sh /app; cp start.sh suite.sh', 'pgrep -f vitest; sleep 1; bash suite.sh /app', 'bash server-up.sh', 'for i in 1 2; do pgrep -f "$SERVER" && break; sleep 1; done; npx vitest run; echo vitest', 'for i in 1 2; do pgrep -f myserver; sleep 1; done | grep vitest; npm test', 'for i in 1 2; do sleep 1; done; bash suite.sh /app', 'npx vitest run && bash suite.sh /app',
  ])('is still read when the line only reads it, or changes something else: %s', (cmd) => { expect(heavy(cmd)).toBe(true) })
  it('keeps the rule for a script named in package.json when its file says nothing certain', () => {
    expect(heavy('npm run build:site')).toBe(true)
    const unsure = { ...deps, readScript: () => 'unknown-program\n' }
    expect(isHeavyCommand('npm run build:site', '/app', unsure)).toBe(true)
    expect(isHeavyCommand('npm run build:site', '/app', { ...deps, readScript: () => 'npm run dev\n' })).toBe(false)
  })
})

describe('a shell function', () => {
  it.each([
    'f() { npm test; }; f', 'run() { npx vitest run "$@" 2>&1 | tail -3; }\nrun', 'function t { npx tsc -p "$1" --noEmit; }; t tsconfig.json; t tsconfig.node.json', 'f() {\n  local d=$1\n  (cd "$d" && npm test)\n}\nf /app & f /app/electron & wait', 'f() { sed "s/a/b/"; }; npm test | f',
  ])('is judged where it is called: %s', (cmd) => { expect(heavy(cmd)).toBe(true) })
  it.each([
    'f() { npm test; }', 'f() { npm run dev; }; npm test; f', 'run() { npx vitest run "$@"; }; run src/a.test.ts; run src/b.test.ts', 'f() { f; }; f; npm test', 'a() { b; b; }; b() { c; c; }; c() { a; a; }; a', 'f() ( npm test ); f', 'f() { npm test',
  ])('no slot: %s', (cmd) => { expect(heavy(cmd)).toBe(false) })
})

describe('a script that changes to its own folder', () => {
  it.each(['bash tools/one/up.sh', 'bash /app/apps/../tools/one/up.sh', 'cd tools/one && ./plain.sh', 'cd tools && zsh one/bare.sh', 'bash /app/tools/one/source.sh', 'bash tools/one/plain.sh', 'zsh /app/tools/one/cut.sh', 'zsh /app/tools/one/zsh.sh', 'bash tools/one/kept.sh'])('takes a slot: %s', (cmd) => {
    const at: HeavyDeps = { ...deps, readPackage: (d) => (d.startsWith('/app/tools') ? PACKAGES['/app/electron'] : deps.readPackage(d)) }
    expect(isHeavyCommand(cmd, '/app', at)).toBe(true)
    // The folder counts: without a package.json there, nothing is known.
    expect(isHeavyCommand(cmd, '/app', { ...at, readPackage: () => null })).toBe(false)
  })
  it.each(['bash tools/one/serves.sh', 'bash tools/one/then.sh', 'source tools/one/plain.sh', 'cd "$(dirname "$0")" && npm test', `bash -c 'cd "$(dirname "$0")" && npm test'`])('no slot: %s', (cmd) => { expect(heavy(cmd)).toBe(false) })
})

// Review #6535, H5.
describe('forms that kept a slot too long', () => {
  it.each(['caffeinate -i & npm test', 'caffeinate; npm test', 'caffeinate -dims & npm test', 'caffeinate -t 3600 & npm test', 'caffeinate -w 123 & npm test', 'x=build; for x in dev; do npm run $x; done', 'x=build; for x in dev build; do npm run "$x"; done', 'x=build; echo dev | while read x; do npm run $x; done', 'x=build; read x; npm run $x'])('no slot: %s', (cmd) => { expect(heavy(cmd)).toBe(false) })
  it.each(['caffeinate -i npm test', 'caffeinate -t 600 npm test', 'caffeinate -t 5 & npm test', 'x=build; for y in dev; do npm run $x; done', 'for x in 1 2; do x=build; npm run $x; done'])('still a full run: %s', (cmd) => { expect(heavy(cmd)).toBe(true) })
})

// Review #6535, H4.
describe('small commands that start like a full run', () => {
  it.each([
    'bash -n suite.sh', 'zsh -n types.sh', 'bash -en suite.sh', 'bash -o noexec suite.sh', `bash -nc 'npm test'`, 'echo src/a.test.ts | xargs npx vitest run', 'ls src/*.test.ts | xargs -n 1 node node_modules/vitest/vitest.mjs run', 'echo src/a.test.ts | xargs npm test --', 'echo src/a.ts | xargs -I{} npx tsc --noEmit {}',
    'node --inspect-brk node_modules/vitest/vitest.mjs run', 'node --inspect node_modules/vitest/vitest.mjs run', 'node --inspect-brk=9230 node_modules/vitest/vitest.mjs run src/a.test.ts; npm test', 'node --max-old-space-size=99 --inspect-wait node_modules/typescript/bin/tsc',
  ])('no slot: %s', (cmd) => { expect(heavy(cmd)).toBe(false) })
  it.each(['bash -n suite.sh && bash suite.sh /app', 'bash -e suite.sh /app', 'echo a.txt | xargs rm; npm test', 'ls | xargs tail -3; npm test', 'echo src/a.test.ts | xargs npx vitest run; npm test'])('still a full run: %s', (cmd) => { expect(heavy(cmd)).toBe(true) })
})

describe('a run over named files', () => {
  const files = (n: number) => Array.from({ length: n }, (_, i) => `src/${i}.test.ts`).join(' ')
  it('takes a slot when it names more than a handful', () => {
    expect(FILES_WITHOUT_SLOT).toBe(5)
    for (const run of ['npx vitest run', 'npx jest', 'npm test --', 'node node_modules/vitest/vitest.mjs run --reporter=dot']) {
      expect([run, heavy(`${run} ${files(5)}`), heavy(`${run} ${files(6)}`)]).toEqual([run, false, true])
    }
    expect(heavy(`npx vitest --watch ${files(9)}`)).toBe(false)
    // One process, whatever it is given.
    expect(heavy(`npx tsc --noEmit ${files(9)}`)).toBe(false)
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

// Review #6546, L1. Claude Code drops the hook after 10 s.
describe('a line made of something unusual', () => {
  const long = `/app/${'suite'.repeat(6)}.sh`
  const read: HeavyDeps = { ...deps, readScript: () => 'npx vitest run\n' }
  it('compares a pattern with many wildcards without trying every split', () => {
    for (const [pattern, changed] of [['*'.repeat(40) + 'q', false], ['*s'.repeat(50_000) + 'q', false], ['*'.repeat(40) + '.sh', true], ['*u*t*s*t*e*.s?', true], ['s*suitesuite[a-z]*{.sh,.bash}', true], ['*suite.sh*x', false], [`suites*${'suite'.repeat(5)}.sh`, false], [`suite*${'suite'.repeat(5)}.sh`, true]] as const) {
      expect([pattern.slice(0, 50), isHeavyCommand(`node -e '${pattern}'; bash ${long}`, '/app', read)]).toEqual([pattern.slice(0, 50), !changed])
    }
  })
  it.each([
    ['functions that repeat their arguments', Array.from({ length: 5 }, (_, i) => `f${i}() { f${i + 1} ${'"$@" '.repeat(200)}; }; `).join('') + 'f5() { echo; }; f0 a b; npm test'],
    ['a value that doubles', `x=aaaaaaaaaaaaaaaa; ${'x=$x$x; '.repeat(40)}npm run $x`],
  ])('gives up on %s', (_n, cmd) => { expect(isHeavyCommand(cmd, '/app', read)).toBe(false) })
  it('stops in the middle of one long word', () => {
    for (const word of [`"${'\\\\'.repeat(200_000)}"`, `a${'\\\\'.repeat(200_000)}`, `$(echo "${'\\\\'.repeat(200_000)}")`]) {
      let n = 0
      isHeavyCommand(`echo ${word}; npm test`, '/app', { ...read, now: () => n++ })
      expect(n).toBeGreaterThan(100)
      expect(n).toBeLessThan(MATCH_MAX_MS + 10)
    }
    expect(isHeavyCommand(`npm test #${'x'.repeat(1024 * 1024)}`, '/app', read)).toBe(false)
  })
  it('takes no slot when the time is up, wherever that happens', () => {
    const cmd = `cd /app && node -e 'x'; bash -c 'npm test'; echo "$(ls "$(pwd)")"; f() { npx tsc -b; }; f; bash ${long}`
    let calls = 0
    expect(isHeavyCommand(cmd, '/app', { ...read, now: () => { calls++; return 0 } })).toBe(true)
    expect(calls).toBeGreaterThan(10)
    for (let late = 1; late < calls; late++) {
      let n = 0
      expect([late, isHeavyCommand(cmd, '/app', { ...read, now: () => (n++ < late ? 0 : MATCH_MAX_MS + 1) })]).toEqual([late, false])
    }
    // The next line starts with its own time.
    expect(isHeavyCommand(cmd, '/app', read)).toBe(true)
  })
})

it('names what runs with its own words only', () => {
  const kind = (cmd: string) => heavyKind(cmd, '/app', deps)
  expect(kind('npx vitest run')).toBe('vitest')
  expect(kind('npm run typecheck && npx vite build')).toBe('tsc+vite')
  expect(kind('bash suite.sh /app')).toBe('vitest')
  expect(kind('npm run test:node')).toBe('test')
  expect(kind('npm run check:types')).toBeNull() // no such script here
  expect(kind('npm test -- src/a.test.ts; npx tsc -b')).toBe('tsc')
  expect(kind('ls')).toBeNull()
  expect(kind('npm run e2e')).toBe('playwright')
  for (const w of [...Object.keys(HEAVY_TOOLS), ...['type-check', 'check-types']]) expect(w).toMatch(/^[a-z0-9-]+$/)
})
