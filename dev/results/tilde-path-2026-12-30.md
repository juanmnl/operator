# Only the user's own home folder is shown as ~

Date: 2026-12-30. Branch `operator/tilde-path` from main `d1f8b73`, code commit `61a671d`. Not merged, not pushed. The Electron app was not run.

## What changed
- `tildePath` (`src/renderer/lib/format.ts`) compares a path with the real home folder, at a folder boundary. `/Users/Shared/artifacts-test`
  is shown in full. While the home is not known, every path is shown in full.
- **Where the home comes from:** no bridge value had it (`operatorHome` is `~/.operator`, or `OPERATOR_DIR`). I added one read-only method, `homeDir()`.
  Main passes `os.homedir()` to the preload as an argument of the window, and the preload answers from it. The answer is immediate, so a path is right on
  its first render. The Preview's frames do not get it.
- **Five copies of the old pattern** had the same bug and now use the helper: the recent shelf (two), Instructions settings, the project
  memory panel, and the "Instructions given to" dialog. A test fails if a new copy appears in the renderer.
- The project rail, project gallery, worktree overview, Environment settings and Image tab already used the helper, so they needed no edit.
- **Artifacts tab** (`operator/terminal-links-list`): it calls the helper with the path only, so it gets the fix when both are merged. No edit is needed there.

## Is the short form ever used as a path?
No. I read every use, the five copies and the Artifacts tab. The short form is only text on screen or in a tooltip. Opening, revealing, copying and comparing
use the full path. A new test clicks the rows of the recent shelf and checks that the full paths are opened.

## Tests
All cases of the task are in `format.test.ts`: the home itself, a path under it, `/Users/Shared`, another user, a name that only starts with the user's name,
`/private/tmp`, outside `/Users`, a trailing slash, an empty or missing home, and a home that is not in `/Users`. With the old pattern put back, 6 tests fail. With the
folder boundary removed, `/Users/janet/app` fails.

- Root and electron typechecks: pass.
- Renderer: 13 related test files, 133 tests, pass. Preload: 9 tests, pass. No full suite was run, as asked.
- Main and the preload were built, and the built files contain the argument on both sides. That Electron passes it to the preload was not tried in the app.

## Merging
Clean with main `e3d536c`. `operator/terminal-links-list` conflicts in `dev/mock-bridge.ts`, and does so with main too. After that merge, the test against
copies also covers the Artifacts code.

## To try by hand
Open the project gallery: a project in your home folder must start with `~/`. If it shows the full path, the home did not reach the preload.

## Not changed
`short()` in `electron/src/main/lane-memory.ts` replaces the home folder in a process command without checking the folder boundary, so `/Users/juanita` would become `~ita` for a
user `juan`. It is another function, for text only. A small fix for Code if wanted.
