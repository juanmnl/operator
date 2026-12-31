import { availableParallelism } from 'node:os'
import { defineConfig } from 'vitest/config'

// Tests that mount the whole app (src/renderer/*.test.ts) or a real panel (components/). A new test that
// mounts something belongs in one of these places; one for plain logic belongs in lib/.
const MOUNTED = ['src/renderer/*.test.ts', 'src/renderer/components/**/*.test.ts']

// Standalone from vite.config.ts: that config is the harness dev server (fixed dev
// port, strictPort), which the test runner should not inherit.
// jsdom gives the logic tests the few browser globals some helpers touch (localStorage, atob,
// TextDecoder), and the mounted ones a document to render into. It lays nothing out.
//
// `setupFiles` repairs one of those globals on Node 26+, which ships an inert
// `localStorage` that shadows jsdom's — see src/test-setup.ts for the whole story.
export default defineConfig({
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    globals: false,
    // Vitest's own default is one worker per core less one, for EACH run, and Operator lets two runs go at
    // once. This leaves room for two: per run, half the cores less one for Vitest's main process, which
    // transforms the files. CI does one run at a time. `--maxWorkers` overrides it. electron/vitest.config.ts
    // has the same rule. Measurements: dev/results/test-time-limits-2026-12-30.md.
    maxWorkers: process.env.CI ? undefined : Math.max(1, Math.floor(availableParallelism() / 2) - 1),
    // Without it Vitest 3 starts every worker at once, also for a run of one file.
    minWorkers: 1,
    // Two groups that differ only in their time limits. In `logic` a test over Vitest's 5 s is a real
    // slowdown. A mounted test renders the real interface in jsdom and takes seconds when the machine is busy.
    projects: [
      { extends: true, test: { name: 'logic', include: ['src/**/*.test.ts'], exclude: MOUNTED } },
      { extends: true, test: { name: 'mounted', include: MOUNTED, testTimeout: 30_000, hookTimeout: 30_000 } },
    ],
  },
})
