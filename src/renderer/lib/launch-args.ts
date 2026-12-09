// Build the Claude Code CLI argument vector from launch options. Kept pure so it can be
// unit-tested; the Electron main process calls it (electron/src/main/ipc.ts).

/** THE CLIENT HALF of the artifact plane.
 *
 *  The server half has existed and worked the whole time — `mcp-serve.ts` is a complete MCP
 *  server and `index.ts` has a `--mcp-serve` branch that lets the packaged binary answer it
 *  headlessly. What never existed in the Electron port is the flag that points a lane AT it, so
 *  `operator__report` has not been in any lane's tool list since the shell changed on 2026-08-21.
 *  The audit measured the consequence exactly: 0 of 13 live lanes carried `--mcp-config`, 0
 *  `operator__report` calls appear in any of the day's transcripts, and `artifacts.db` has not
 *  been written to since the Tauri build stopped launching lanes.
 *
 *  `command` is the OPERATOR BINARY ITSELF — `process.execPath`. In the packaged app that is
 *  `Operator.app/Contents/MacOS/Operator`; in dev it is the `electron` binary, which needs the
 *  app path as its first argument or it opens an empty shell instead of running our main script.
 *  That asymmetry is why the caller passes both rather than this function guessing.
 *
 *  Passed as INLINE JSON rather than a file: it is one small object, it changes per lane only in
 *  ways this function already knows, and a temp file would be one more thing to write, clean up,
 *  and fail to find. */
export function mcpConfigArg(execPath: string, appPath?: string, nodeScript?: string): string {
  // AS PLAIN NODE when the caller has the server's own bundle: the same binary with
  // ELECTRON_RUN_AS_NODE, so it starts no GPU or network helper (about 38 MB per lane, measured
  // 2026-12-04). `--mcp-serve` stays in the arguments although the script ignores it: the port and
  // dev-server detectors recognise Operator's own helper by that text in the command line.
  if (nodeScript) {
    return JSON.stringify({ mcpServers: { operator: { command: execPath, args: [nodeScript, '--mcp-serve'], env: { ELECTRON_RUN_AS_NODE: '1' } } } })
  }
  const args = appPath ? [appPath, '--mcp-serve'] : ['--mcp-serve']
  return JSON.stringify({ mcpServers: { operator: { command: execPath, args } } })
}

/** The conversation a resume opens when it is not the lane's key (`resumeSessionId`): the one the
 *  lane's CLI moved to with `/clear` or `/resume` (AgentSession `resumeId`). Only for a resume, only a
 *  session-id-shaped value, and not the key itself. */
export function resumeIntoOf(o: Record<string, unknown>): string | undefined {
  const key = o.resumeSessionId ? String(o.resumeSessionId) : ''
  const into = o.resumeInto
  return key && typeof into === 'string' && /^[0-9a-f-]{8,64}$/i.test(into) && into !== key ? into : undefined
}

export function buildArgs(o: Record<string, unknown> = {}, sessionId?: string): string[] {
  const args: string[] = []
  // Resume keeps the prior session id; a new session is pinned to a known uuid
  // so the backend can read exactly that transcript file.
  if (o.resumeSessionId) args.push('--resume', resumeIntoOf(o) ?? String(o.resumeSessionId))
  else if (sessionId) args.push('--session-id', sessionId)
  if (o.permissionMode && o.permissionMode !== 'default') {
    if (o.permissionMode === 'bypassPermissions') args.push('--dangerously-skip-permissions')
    else args.push('--permission-mode', String(o.permissionMode))
  }
  if (o.model) args.push('--model', String(o.model))
  // A LANE'S EFFORT TRAVELS HERE, not in `~/.claude/settings.json`. The launch path used to write
  // the level into the GLOBAL settings file before spawning, which made six lanes at six efforts
  // last-write-wins across all of them — the global file is an app-wide default, not a per-lane
  // channel. The flag takes the full ladder, `max` included (see lib/effort).
  if (o.effort) args.push('--effort', String(o.effort))
  if (o.allowedTools) args.push('--allowedTools', ...String(o.allowedTools).split(/\s+/).filter(Boolean))
  // THE SESSION'S NAME ON THE MACHINE-WIDE SESSION BUS (lib/bus-name): `<project-slug>-<role>`, so
  // `ListAgents` shows which project and lane a session is, instead of `<cwd>-<2 hex>`. `--name`
  // takes a required value, so it cannot swallow the prompt the way `--remote-control` could.
  const busName = typeof o.sessionName === 'string' ? o.sessionName.trim() : ''
  if (busName) args.push('--name', busName)
  // REMOTE CONTROL'S NAME — what the Claude phone app lists this session as. Only for a lane
  // whose role has it on; the settings file is what actually turns the bridge on or off (see
  // `buildSessionSettings`), and this only decides what it is called.
  //
  // ORDER MATTERS, and this is the one place it does. `--remote-control [name]` takes an
  // OPTIONAL argument, and it IS the last flag before the positional prompt below — which is safe
  // for exactly one reason: a name is always supplied, so the prompt is never the token the flag
  // reaches for. Push it here without a name and the flag would swallow the prompt as its name,
  // leaving the lane with no instruction and the phone with an absurd label. That is what the
  // `rcName` guard above is protecting, not the position. Verified against the installed binary
  // (2.1.261): given a name, the flag binds it and leaves the following argument alone.
  const rcName = typeof o.remoteControlName === 'string' ? o.remoteControlName.trim() : ''
  if (rcName) args.push('--remote-control', rcName)
  // `--` BEFORE THE PROMPT. The prompt is often a dispatched task, which is text another lane wrote;
  // without the terminator a task such as `--dangerously-skip-permissions` or `--mcp-config=…` is
  // parsed as an option of the lane's own command line (security audit 2026-10-01, H3). Checked
  // against the installed binary (2.1.287) with a blocking UserPromptSubmit hook: after `--`, the
  // next token is the prompt verbatim, `--` itself is not part of it, `--remote-control <name>` still
  // binds its name, and a prompt that equals a subcommand name (`doctor`) stays a prompt.
  if (o.initialPrompt && String(o.initialPrompt).trim()) args.push('--', String(o.initialPrompt).trim())
  return args
}
