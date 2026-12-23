# Tests for the two GIF scan limits

Date: 2026-12-23. Branch `operator/gif-scan-limit-tests`, from main @ `8200559`.
Test file only, no production change. Not merged, not pushed.
Follow-up from Review #4842.

## What was missing

`electron/src/main/image-dimensions.ts` stops reading a GIF after `HEADER_MAX_BLOCKS` (4096)
blocks before the first frame. The count is checked in two places: where the scan meets a block
(line 64) and where it steps over an extension's data sub-blocks (line 79). Since the 20 ms
assertion was removed, the existing GIF test passed with either check removed, because its
fixture trips both.

## What was added

Two tests in `electron/src/main/image-dimensions.test.ts`, with no clock:

| Test | Input | Result |
|---|---|---|
| 4097 empty extensions (`21 fe 00`) before the frame | 4095 extensions | read, 4 x 4: the frame is the 4096th block |
| | 4096 and 4097 extensions | no size |
| One extension holding 4097 one-byte sub-blocks | 4094 sub-blocks | read, 4 x 4: 1 + 4094 + the frame is 4096 |
| | 4096 and 4097 sub-blocks | no size |

## Each test is decided by its own limit

Each check was removed in turn in a scratch edit (the count kept, the `return null` gone), the
file's tests run, and the edit reverted.

| Production code | Failing tests |
|---|---|
| As committed | none (19 passed) |
| Block limit (line 64) removed | "4097 empty extensions" only |
| Sub-block limit (line 79) removed | "4097 one-byte sub-blocks" only |
| Both removed | both new tests, and the earlier "more blocks than the limit" test |

## Checks

| Check | Result |
|---|---|
| `cd electron && npm run typecheck` | exit 0 |
| `cd electron && npx vitest run`, two runs | 77 files, 1305 tests passed, both runs |

The count is 1303 on main plus these 2. The machine's load average was about 35 during the runs.

## Not verified

- The root suite and `build:main` were not run: nothing outside one electron test file changed.
- The branch was made in a temporary worktree in the session's scratch folder, with
  `node_modules` linked from the lane's worktree. The worktree is removed after the commit; the
  branch stays in the repository.
