import { availableParallelism } from 'node:os'
import { defineConfig } from 'vitest/config'

// Node environment, not jsdom: what is tested here is main-process code — git, the filesystem,
// process spawning. The renderer half of this shell has no logic of its own to test; it composes
// the real renderer, whose tests live in the repo root.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    globals: false,
    testTimeout: 30_000,
    // Room for the two runs at once that Operator allows; the reasons are in the root vitest.config.ts.
    maxWorkers: process.env.CI ? undefined : Math.max(1, Math.floor(availableParallelism() / 2) - 1),
    // Points OPERATOR_DIR at a throwaway directory for the whole run — see the file. A test that
    // forgets must not be able to reach the user's real ~/.operator.
    setupFiles: ['./vitest.setup.ts'],
  },
})
