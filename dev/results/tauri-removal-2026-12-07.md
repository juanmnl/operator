# Tauri-era code removal (2026-12-07)

Branch `operator/c77080`, based on main @ f2409a4. Not merged, not pushed.

## Result

| Commit | What | Files | Lines |
|---|---|---|---|
| 6373310 | Renderer bridge, Tauri entry, grid terminal path | 24 | +30 −1,482 |
| ba20eda | `src-tauri/` Rust backend (38 of 42 files) | 39 | +15 −17,785 |
| 7f672ea | Root packages, scripts, configs, README | 7 | +24 −321 |
| dc25317 | CI: Tauri pipeline out of `build.yml` | 1 | +4 −188 |
| **Total** | | **70 changed, 46 deleted** | **+73 −19,776** |

## Checks

Run after each commit, on Node v26.13.1. The baseline at f2409a4 was the same apart from the
root test count.

| Check | f2409a4 | after 6373310 | after ba20eda | after 7f672ea |
|---|---|---|---|---|
| root `npx tsc -p tsconfig.json --noEmit` | exit 0 | exit 0 | exit 0 | exit 0 |
| root `npx vitest run` | 140 files, 2237 tests | 140 / 2230 | 140 / 2230 | 140 / 2230 |
| electron `npm run typecheck` | exit 0 | exit 0 | exit 0 | exit 0 |
| electron `npx vitest run` | 64 files, 1053 tests | 64 / 1053 | 64 / 1053 | 64 / 1053 |
| electron `npm run build:main` | exit 0 | exit 0 | exit 0 | exit 0 |

- The 7 fewer root tests are the `getRendererMode` (4) and `spawnTerminalMode` (3) tests,
  deleted along with the functions they tested.
- dc25317 changes only `build.yml`, so the source tree it checks is the one checked after 7f672ea.
- The root tsconfig stays. Root `npm run build` is now `tsc`, and it exits 0.
  `npx tsc -p tsconfig.node.json --noEmit` (it covers `vite.config.ts`) exits 0.
- Lockfile: `npm ls --package-lock-only --depth=0` exits 0, and `npm ci --dry-run --ignore-scripts`
  exits 0. `node_modules` was not changed.
- Root dev server: `OPERATOR_DEV_PORT=1430 npx vite` served `/dev/mock.html` (200),
  `/dev/mock-main.tsx` (200) and transformed `/src/renderer/App.tsx`. The server was then stopped.
- Updater pubkey: `node scripts/verify-updater-signature.mjs package.json <dummy.sig>` got past the
  pubkey checks (it read 42 bytes from `src-tauri/tauri.conf.json`) and stopped at the dummy
  signature (`signature payload is 3 bytes, expected 74`). The four kept files have the same
  sha256 before and after.
- Packaging dry run: `cd electron && SKIP_SIGN=1 SKIP_NOTARIZE=1 node scripts/release.mjs`.
  Electron 43.4.1 was already in `~/Library/Caches/electron`, so nothing was downloaded.
  - Passed: build, package, the icon check (`icon: 352KB, matches src-tauri/icons/icon.icns`),
    the pty smoke test, and both `--mcp-serve` assertions (7/7 each).
  - Stopped at the DMG stage on `codesign --verify --deep --strict` of the unsigned app.
    `release.mjs` runs that check whether or not `SKIP_SIGN` is set, and this branch does not
    change `release.mjs`. An unsigned run cannot get past that stage.
  - `electron/release/` was deleted afterwards.

## What depended on the Rust/Tauri tree in CI and release (read before deleting)

**`build.yml`** (push to main, `v*` tags, workflow_dispatch). Every Tauri dependency in it:

- `test` job: `dtolnay/rust-toolchain`, `Swatinem/rust-cache` (workspace `src-tauri`), and
  `cargo test --locked --lib` in `src-tauri`. Its other steps (`npm ci`, `npm run build`,
  `npm test`) are not Tauri.
- `macos` job: Tauri only, every step.
  - Rust toolchain and cache.
  - `tauri-apps/tauri-action`, which built, Developer-ID signed and notarized
    `src-tauri/target/.../bundle`.
  - Staple, then rebuild `Operator.app.tar.gz` and re-sign it with `npx tauri signer sign`.
  - Upload the bundle as an artifact.
  - On a `v*` tag, `gh release create` on juanmnl/operator-releases with a `latest.json`.

**`electron.yml`** (`electron-v*` tags, workflow_dispatch). Three things in it still depend on
Tauri-era files:

- The `release` job's "Build the swap payload" step runs `npx tauri signer sign` from the repo
  root, so it needs root `@tauri-apps/cli` after `npm ci`.
- The same step runs `node scripts/verify-updater-signature.mjs`, which reads the pubkey from
  `src-tauri/tauri.conf.json` by default.
- `electron/scripts/release.mjs` (the "Build, sign, notarize, package" step) packs
  `src-tauri/icons/icon.icns` as the app icon and asserts that the shipped icon matches it.

The `test` job runs root `npm run build` and `npm test`. There is no cargo in `electron.yml`.

That swap payload (a minisign-signed `Operator.app.tar.gz` plus a `latest.json`) is what copies
still running the Tauri build (≤ 0.16.x) poll. Its signing key and secrets
(`TAURI_SIGNING_PRIVATE_KEY*`) were not touched.

**Electron build imports from the root:**

- `electron/vite.config.ts` uses root `@vitejs/plugin-react` and `@tailwindcss/vite`.
- `release.mjs` runs root `node_modules/.bin/vite`.
- `electron/src/renderer/*` imports `src/renderer/*` and `dev/mock-bridge.ts`.
- `build-main.mjs` copies `src/shared/preview-*.js` and `src-tauri/icons/tray.png`.
- `ipc.ts` `setDockIcon` reads `src-tauri/icons/icon.png`.
- `operator-api.ts` references `src/renderer/env.d.ts`.

None of these use the root `vite.config.ts`, `vitest.config.ts` or `tsconfig.json`.

## What changed in CI, and why it is safe

`build.yml`:

- `macos` job deleted.
- In `test`: the Rust toolchain, cache and `cargo test` steps are deleted. `npm ci`,
  `npm run build` and `npm test` are kept, same Node 20 and same macos-15 runner.
- The `v*` tag trigger is removed.

Why this is safe:

- `macos` built and published only the Tauri app, from a tree that no longer exists.
- The `v*` trigger existed only to run `macos`. `electron-v*` tags do not match `v*`: GitHub's
  glob is anchored at the start of the tag name.
- Push-to-main CI still runs the root typecheck and renderer tests, as before.

`electron.yml` is byte-identical to f2409a4. Its jobs depend on root `npm run build` and the root
`package-lock.json`, which this branch changes:

- `npm run build` is now `tsc` instead of `tsc && vite build`. The Vite output was `dist/`
  (the Tauri entry and splash), and nothing in the Electron job reads it.
- The lockfile lost only the five `@tauri-apps/{api,plugin-*}` entries. `@tauri-apps/cli` and
  everything else resolve as before.

## Kept, and why

| Kept | Used by |
|---|---|
| `src-tauri/tauri.conf.json` | Updater pubkey for the swap payload check (`scripts/verify-updater-signature.mjs` default path, run by `electron.yml`). |
| `src-tauri/icons/icon.icns` | `electron/scripts/release.mjs` app icon and icon assertion. |
| `src-tauri/icons/icon.png` | `electron/src/main/ipc.ts` `setDockIcon`. |
| `src-tauri/icons/tray.png` | `electron/scripts/build-main.mjs` copies it to `out/` (nothing reads the copy). |
| `src-tauri/README.md` (new) | Says why the four files above are there. |
| root `@tauri-apps/cli` | `npx tauri signer sign` in `electron.yml`'s swap payload step. |
| `scripts/verify-updater-signature.mjs` | `electron.yml` swap payload step. |
| root `vite.config.ts` (trimmed), `npm run dev`, `tsconfig.node.json` | Dev server for `dev/*.html` (mock harness, `dev/drive-*.mjs`) and `scripts/*/` harnesses (`npm run verify:*` spawn `npm run dev`). |
| root `tsconfig.json`, `vitest.config.ts`, `src/test-setup.ts`, `src/vite-env.d.ts` | Root typecheck and the 140 renderer test files. |
| `scripts/*` harnesses (visual, input, ghostty-resize, resize-guard, width-audit, qa-soak) | Browser harnesses on the root dev server, not Tauri. |
| Bundle id `com.operator.app.tauri` in `release.mjs` | TCC and LaunchServices identity of installed copies. Not Tauri code. |

Left alone, though stale or dead:

- **Comments in `electron.yml`.** They mention build.yml's Tauri jobs (header, "Import signing
  certificate", step 5 of the swap payload). I left them so the release workflow stays
  byte-identical.
- **Comments in about 30 Electron files.** They name the `src-tauri/src/*.rs` module each file
  was ported from, and `operator-api.ts` has a `rust:` field per method. These now point at
  deleted files (they remain in git history). Nothing reads the field.
- **Two dev drivers with dead grid branches.** `dev/drive-sidebar-collapse-vspace.mjs` and
  `dev/drive-panel-collapse-shift.mjs` have grid-mode branches that can no longer be reached.
  The xterm path in both is unchanged.
- **`src/renderer/index.html` and `src/renderer/main.tsx`.** An entry from 2026-03 that nothing
  references. It predates Tauri, so I left it out of scope.
- **History docs.** `docs/tauri-migration.md`, `dev/briefs/*`, `dev/results/*`.
- **Root `package.json` `"version": "0.16.0"`.** Nothing reads it now.

## Only a pushed CI run or a release can prove

1. **`build.yml` `test` on a push to main.** `npm ci` on the hand-edited lockfile under Node 20,
   then `tsc` and the renderer tests. `npm ci --dry-run` passed locally on npm 11.
2. **`electron.yml` `test` job.** Same lockfile, and the new `npm run build`.
3. **The swap payload step.** Does `npx tauri signer sign` still resolve after `npm ci`, and does
   the signature verify against the kept `tauri.conf.json`? This step runs only in the `release`
   job.
   - A prerelease tag such as `electron-v<next>-rc.1` runs the whole job and publishes nothing to
     operator-releases. It does create a prerelease on this repo.
   - `workflow_dispatch` also creates a release on this repo, named `electron-v<package version>`.
     That would collide with an existing tag, so it is not a free rehearsal.
4. **Signed packaging, DMG, notarization and staple.** The local dry run stops at the unsigned DMG
   check, as described above.

## Decision for the user (not taken here)

Each stable Electron release still publishes the Tauri feed (`latest.json` and the signed
tarball) for copies still on ≤ 0.16.x. Stopping it would make these removable too:

- `src-tauri/tauri.conf.json`
- `@tauri-apps/cli`
- `scripts/verify-updater-signature.mjs`
- the swap payload step in `electron.yml`

The cost is that any remaining Tauri install would never be offered an update again. Moving the
three icons into `electron/build/` needs path changes in `release.mjs`, `ipc.ts` and
`build-main.mjs`, and only a signed release run would confirm it.
