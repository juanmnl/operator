// WHAT A LANE WAS GIVEN: the instruction sources for one lane, as paths and sizes.
//
// A lane's instructions come from two places. Operator sends a note on the command line
// (`--append-system-prompt`) and a settings file. Claude Code then loads its own files: CLAUDE.md
// in the home folder and in the lane's directory and its parents, the project's memory index,
// settings, skills and agent definitions. None of that was visible from the app, and the note was
// not stored anywhere. `terminals.ts` now writes the note beside the lane's settings file, and
// this module lists everything that can be read from disk.
//
// Not listed, because no file holds it: connectors attached to the Claude account and the skills
// built into Claude Code. `/context` inside the lane shows those.
import { readFile, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { sessionDir, sessionNotePath, sessionSettingsPath } from './session-settings'

import type { InstructionFile, LaneInstructions } from '../../../src/shared/types'

export type { InstructionFile, LaneInstructions }
type InstructionFolder = LaneInstructions['folders'][number]

const size = async (p: string): Promise<number | null> => {
  try { const s = await stat(p); return s.isFile() ? s.size : null } catch { return null }
}

const names = async (p: string): Promise<string[]> => {
  try { return (await readdir(p, { withFileTypes: true })).filter((e) => !e.name.startsWith('.')).map((e) => e.name.replace(/\.md$/, '')).sort() } catch { return [] }
}

/** The lane's directory and each parent, nearest first, stopping at the home folder or the root. */
export function ancestors(cwd: string, home: string): string[] {
  const out: string[] = []
  let dir = cwd
  for (let i = 0; i < 40; i++) {
    if (dir === home) break
    out.push(dir)
    const up = dirname(dir)
    if (up === dir) break
    dir = up
  }
  return out
}

/** The folder under `~/.claude/projects` that holds this session's transcript. Found by the
 *  session's file, not by rebuilding Claude Code's folder name (see transcript.ts). */
async function projectFolder(sessionId: string, home: string): Promise<string | null> {
  const projects = join(home, '.claude', 'projects')
  let entries
  try { entries = await readdir(projects, { withFileTypes: true }) } catch { return null }
  for (const e of entries) {
    if (!e.isDirectory()) continue
    if ((await size(join(projects, e.name, `${sessionId}.jsonl`))) !== null) return join(projects, e.name)
  }
  return null
}

export async function laneInstructions(sessionId: string | undefined, cwd: string, home: string = homedir()): Promise<LaneInstructions> {
  const files: InstructionFile[] = []
  const add = async (source: InstructionFile['source'], label: string, path: string, inContext: boolean) => {
    const bytes = await size(path)
    if (bytes !== null) files.push({ source, label, path, bytes, inContext })
  }

  let note: string | null = null
  if (sessionId) {
    try { note = await readFile(sessionNotePath(sessionId), 'utf8') } catch { note = null }
    await add('operator', 'Lane note (added to the system prompt)', sessionNotePath(sessionId), true)
    await add('operator', 'Lane settings', sessionSettingsPath(sessionId), false)
  }

  await add('claude', 'Your instructions for every project', join(home, '.claude', 'CLAUDE.md'), true)
  for (const dir of ancestors(cwd, home).reverse()) {
    await add('claude', 'Project instructions', join(dir, 'CLAUDE.md'), true)
    await add('claude', 'Project instructions', join(dir, '.claude', 'CLAUDE.md'), true)
    await add('claude', 'Project instructions, local', join(dir, 'CLAUDE.local.md'), true)
  }
  const folder = sessionId ? await projectFolder(sessionId, home) : null
  if (folder) await add('claude', 'Memory index', join(folder, 'memory', 'MEMORY.md'), true)
  await add('claude', 'Your settings', join(home, '.claude', 'settings.json'), false)
  await add('claude', 'Project settings', join(cwd, '.claude', 'settings.json'), false)
  await add('claude', 'Project settings, local', join(cwd, '.claude', 'settings.local.json'), false)
  await add('claude', 'Project MCP servers', join(cwd, '.mcp.json'), false)

  const folders: InstructionFolder[] = []
  for (const [label, path] of [
    ['Your skills', join(home, '.claude', 'skills')],
    ['Project skills', join(cwd, '.claude', 'skills')],
    ['Your agent definitions', join(home, '.claude', 'agents')],
    ['Project agent definitions', join(cwd, '.claude', 'agents')],
    ...(folder ? [['Memory files', join(folder, 'memory')]] : []),
  ] as Array<[string, string]>) {
    const entries = (await names(path)).filter((n) => !(label === 'Memory files' && n === 'MEMORY'))
    if (entries.length) folders.push({ label, path, entries })
  }

  let plugins: string[] = []
  try {
    const s = JSON.parse(await readFile(join(home, '.claude', 'settings.json'), 'utf8')) as { enabledPlugins?: Record<string, unknown> }
    plugins = Object.entries(s.enabledPlugins ?? {}).filter(([, on]) => on !== false).map(([k]) => k).sort()
  } catch { /* no settings, or not JSON */ }

  return { note, files, folders, plugins }
}

/** Kept so a caller can name the folder without importing two modules. */
export const laneFolder = sessionDir
