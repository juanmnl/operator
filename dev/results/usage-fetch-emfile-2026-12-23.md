# Usage fetch with no file descriptors left (2026-12-23)

Code lane. Branch `operator/usage-fetch-emfile`, from main @ 8291e25. Fix and tests: e9915e4. Not merged and not pushed. Not checked in the running app.

## Result

Review #4940 L1 is fixed. When the main process has no file descriptors left, the usage fetch returns its "failed: …" note again. It no longer rejects or causes uncaught exceptions, and the next fetch can start.

## What changed

- `electron/src/main/plan-limits.ts`, `askClaude`: the `error` listener is attached before the streams are touched, and `stdout` and `stderr` are treated as optional in the data handlers and in `stop()`. The child is typed as `ChildProcess`, so the compiler rejects unguarded use of the streams.
- `electron/src/main/plan-limits-refresh.test.ts`: two tests with a child that has no streams. In one it emits `error`: the fetch gives the note, does not reject, leaves no timer, and a later fetch returns figures. In the other no error arrives, and the fetch settles at the limit.
- `dev/results/usage-fetch-timeout-2026-12-23.md`, Limits: at the limit, a background program that the user's shell startup file started in the shell's process group is ended too (Review #4940 L2).

L3 (quitting during a fetch) is unchanged, as asked.

## Checks

| Check | Result |
|---|---|
| Root tsc | exit 0 |
| Electron typecheck | exit 0 |
| Root vitest suite | 164 files, 2781 passed, 0 failed |
| Electron vitest suite | 79 files, 1321 passed, 0 failed |
| `worktree.test.ts` timeouts | 0, in one run |

Both versions were also run in a Node process that had really used up its file descriptors:

| Version | Fetch | Uncaught exceptions | Fetch after freeing them |
|---|---|---|---|
| Before | rejected: "Cannot read properties of undefined (reading 'setEncoding')" | 2 | works |
| After | note: "failed: spawn … EMFILE" | 0 | works |

Both new tests fail against the old code. `build:main` was not run.
