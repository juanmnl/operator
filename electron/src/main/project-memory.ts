// A PROJECT'S STANDING INSTRUCTIONS, readable and editable from the app.
//
// Two things decide how lanes behave in a project beyond what Operator sends: the project's
// CLAUDE.md, and Claude Code's memory folder for that directory. The memory folder holds an index
// (MEMORY.md, loaded into every session there) and one file per remembered fact or rule. Lanes
// write those files themselves, so rules accumulate where the user never sees them. One such rule
// made every lane in one project publish an artifact page; nothing in the app showed why.
//
// THE FOLDER NAME is the project path with every character outside A-Z, a-z, 0-9 replaced by `-`.
// Checked on 2026-12-04 against the folders Claude Code 2.1.x created for two real projects. If a
// later version changes the rule the folder is simply not found, and the panel says so.
//
// EVERY PATH IS CHECKED against the two places this module may touch: `<project>/CLAUDE.md` and
// `*.md` directly inside the project's memory folder. The renderer sends paths back, and a path
// from the renderer is not trusted to be one this module handed out.
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { ProjectDoc, ProjectMemory } from '../../../src/shared/types'

export const memoryDirFor = (projectPath: string, home: string = homedir()): string =>
  join(home, '.claude', 'projects', projectPath.replace(/[^A-Za-z0-9]/g, '-'), 'memory')

const INDEX = 'MEMORY.md'

/** What a path is, or null when this module may not touch it. */
export function docKind(projectPath: string, path: string, home: string = homedir()): ProjectDoc['kind'] | null {
  if (!isAbsolute(projectPath) || !isAbsolute(path) || resolve(path) !== path) return null
  if (path === join(projectPath, 'CLAUDE.md')) return 'instructions'
  if (dirname(path) !== memoryDirFor(projectPath, home) || !/^[\w.-]+\.md$/.test(basename(path))) return null
  return basename(path) === INDEX ? 'index' : 'memory'
}

/** `description:` and the memory `type:` out of a file's frontmatter. */
export function frontmatter(text: string): { description?: string; type?: string } {
  const m = /^---\n([\s\S]*?)\n---/.exec(text)
  if (!m) return {}
  const pick = (key: string) => {
    const line = new RegExp(`^\\s*${key}:\\s*(.+)$`, 'm').exec(m[1])
    return line ? line[1].trim().replace(/^(["'])(.*)\1$/, '$2') : undefined
  }
  return { description: pick('description'), type: pick('type') }
}

async function doc(kind: ProjectDoc['kind'], path: string, withMeta: boolean): Promise<ProjectDoc | null> {
  try {
    const s = await stat(path)
    if (!s.isFile()) return null
    const meta = withMeta ? frontmatter(await readFile(path, 'utf8')) : {}
    return { kind, name: basename(path), path, bytes: s.size, modified: s.mtime.toISOString(), ...meta }
  } catch { return null }
}

export async function projectMemory(projectPath: string, home: string = homedir()): Promise<ProjectMemory> {
  const memoryDir = memoryDirFor(projectPath, home)
  const instructionsPath = join(projectPath, 'CLAUDE.md')
  const docs: ProjectDoc[] = []
  const instructions = await doc('instructions', instructionsPath, false)
  if (instructions) docs.push(instructions)
  let names: string[] = []
  let memoryDirExists = true
  try { names = (await readdir(memoryDir)).filter((n) => /^[\w.-]+\.md$/.test(n)).sort() } catch { memoryDirExists = false }
  const index = names.includes(INDEX) ? await doc('index', join(memoryDir, INDEX), false) : null
  if (index) docs.push(index)
  for (const n of names) {
    if (n === INDEX) continue
    const d = await doc('memory', join(memoryDir, n), true)
    if (d) docs.push(d)
  }
  return { instructionsPath, memoryDir, memoryDirExists, docs }
}

export async function readProjectDoc(projectPath: string, path: string, home: string = homedir()): Promise<string> {
  if (!docKind(projectPath, path, home)) throw new Error('not a project instruction file')
  return readFile(path, 'utf8')
}

/** Write through a temporary file, so a lane reading the file never sees half of it. */
export async function writeProjectDoc(projectPath: string, path: string, text: string, home: string = homedir()): Promise<void> {
  if (!docKind(projectPath, path, home)) throw new Error('not a project instruction file')
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.operator-tmp`
  await writeFile(tmp, text, 'utf8')
  await rename(tmp, path)
}

/** The index without the lines that link to `name`. */
export function withoutIndexLines(index: string, name: string): string {
  const stem = name.replace(/\.md$/, '')
  return index.split('\n').filter((line) => !line.includes(`(${name})`) && !new RegExp(`^\\s*-.*\\[\\[${stem}\\]\\]\\s*$`).test(line)).join('\n')
}

/** Delete one memory file and its line in the index. Only a memory file: never the index or
 *  CLAUDE.md. */
export async function deleteProjectMemory(projectPath: string, path: string, home: string = homedir()): Promise<void> {
  if (docKind(projectPath, path, home) !== 'memory') throw new Error('not a memory file')
  await rm(path)
  const indexPath = join(dirname(path), INDEX)
  try {
    const before = await readFile(indexPath, 'utf8')
    const after = withoutIndexLines(before, basename(path))
    if (after !== before) await writeProjectDoc(projectPath, indexPath, after, home)
  } catch { /* no index to update */ }
}
