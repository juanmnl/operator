// The lanes' PreToolUse hook, second stage, started as plain Node by `hook.sh` (heavy-slots.ts):
// `ELECTRON_RUN_AS_NODE=1 <Operator binary> heavy-run-hook.cjs <slots dir>`, with the event on stdin.
// Prints the rewritten input or nothing. Any error prints nothing, and the command runs as it was.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PackageInfo } from './heavy-run'
import { hookOutput } from './heavy-slots'

function readPackage(dir: string): PackageInfo | null {
  try {
    const p = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>
    const scripts = Object.fromEntries(Object.entries((p.scripts ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'))
    const ws = Array.isArray(p.workspaces) ? p.workspaces : (p.workspaces as { packages?: unknown } | undefined)?.packages
    return { scripts, name: typeof p.name === 'string' ? p.name : undefined, workspaces: Array.isArray(ws) ? ws.filter((w): w is string => typeof w === 'string') : undefined }
  } catch { return null }
}

function listDirs(dir: string): string[] {
  try { return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) } catch { return [] }
}

try {
  const out = hookOutput(JSON.parse(readFileSync(0, 'utf8')), process.argv[2], { readPackage, listDirs }, process.env)
  if (out) process.stdout.write(out)
} catch { /* the command runs unchanged */ }
