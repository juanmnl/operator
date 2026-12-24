// Bundle main + preload with esbuild.
//
// Two outputs, both CJS: the main entry because `node-pty` is a native CJS addon and Electron's
// ESM loader would need a `createRequire` dance for no gain, and the preload because a sandboxed
// preload has no ESM loader at all. `electron` is external in both — it is provided by the
// runtime, not bundled.
import { build, context } from 'esbuild'
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const watch = process.argv.includes('--watch')

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outExtension: { '.js': '.cjs' },
  sourcemap: true,
  // `electron` is the runtime's own module. The others are NATIVE ADDONS and must stay real
  // requires: bundling one rewrites the require into the output directory, and its `.node`
  // binary is then looked for next to the BUNDLE instead of next to the package —
  // "Cannot find module out/build/Release/better_sqlite3.node".
  external: ['electron', 'node-pty', 'better-sqlite3'],
  logLevel: 'info',
}

// The preview inspector's script lives in the REPO (src/shared/preview-inspector.js) so the
// Rust `include_str!`s the same file. A packaged app has no repo above it, so it is copied in
// beside the bundles — one source, two shells, and it still ships.
mkdirSync(resolve(root, 'out'), { recursive: true })
copyFileSync(resolve(root, '..', 'src', 'shared', 'preview-inspector.js'), resolve(root, 'out', 'preview-inspector.js'))
// Its companion that draws redlines and the layout grid in the page (Electron only), same reason.
copyFileSync(resolve(root, '..', 'src', 'shared', 'preview-overlay.js'), resolve(root, 'out', 'preview-overlay.js'))
copyFileSync(resolve(root, '..', 'src', 'shared', 'preview-edit-page.js'), resolve(root, 'out', 'preview-edit-page.js'))

// The tray icon. NOTHING READS THIS ANY MORE: `tray.ts` now rasterizes its first frame from
// `tray-anim.ts` like every later frame, so the PNG and the animator can no longer disagree about
// the mark's size (they did — 40px vs the 36px a menu-bar template icon should be). The copy is
// kept because it costs nothing and the packaged bundle having its own icon beside it is cheap
// insurance, but if you are looking for what draws the menu bar, it is `tray-anim.ts`.
copyFileSync(resolve(root, '..', 'src-tauri', 'icons', 'tray.png'), resolve(root, 'out', 'tray.png'))

const targets = [
  { entryPoints: [resolve(root, 'src/main/index.ts')], outfile: resolve(root, 'out/main/index.cjs') },
  // The lane's MCP server, run as plain Node (see src/main/mcp-serve-entry.ts).
  { entryPoints: [resolve(root, 'src/main/mcp-serve-entry.ts')], outfile: resolve(root, 'out/main/mcp-serve.cjs') },
  // The lanes' Bash hook, run as plain Node too (see src/main/heavy-run-hook-entry.ts).
  { entryPoints: [resolve(root, 'src/main/heavy-run-hook-entry.ts')], outfile: resolve(root, 'out/main/heavy-run-hook.cjs') },
  { entryPoints: [resolve(root, 'src/preload/index.ts')], outfile: resolve(root, 'out/preload/index.cjs') },
  // Service workers' preload — the Badging API stub; see preload/service-worker.ts.
  { entryPoints: [resolve(root, 'src/preload/service-worker.ts')], outfile: resolve(root, 'out/preload/service-worker.cjs') },
]

if (watch) {
  for (const t of targets) {
    const ctx = await context({ ...common, ...t })
    await ctx.watch()
  }
} else {
  await Promise.all(targets.map((t) => build({ ...common, ...t })))
  // These run with ELECTRON_RUN_AS_NODE, where `electron` cannot be required. An import that
  // reaches it would start fine here and fail in every lane, with no tool and no error shown.
  for (const file of ['mcp-serve.cjs', 'heavy-run-hook.cjs']) {
    if (/require\(["']electron["']\)/.test(readFileSync(resolve(root, 'out/main', file), 'utf8'))) {
      console.error(`out/main/${file} requires "electron"; it runs as plain Node and cannot load it`)
      process.exit(1)
    }
  }
}
