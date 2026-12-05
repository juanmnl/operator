// A project's CLAUDE.md and memory folder: what is listed, and which paths may be touched.
import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { memoryDirFor, docKind, frontmatter, projectMemory, readProjectDoc, writeProjectDoc, deleteProjectMemory, withoutIndexLines } from './project-memory'

const HOME = mkdtempSync(join(tmpdir(), 'operator-project-memory-test-'))
afterAll(() => rmSync(HOME, { recursive: true, force: true }))
const project = join(HOME, 'Developer', 'my_app.v2')
const mem = memoryDirFor(project, HOME)
mkdirSync(project, { recursive: true }); mkdirSync(mem, { recursive: true })
const rule = '---\nname: feedback-present-in-html\ndescription: "Visual work goes out as an HTML page"\nmetadata:\n  type: feedback\n---\n\nPublish one page.\n'
writeFileSync(join(project, 'CLAUDE.md'), '# rules\n')
writeFileSync(join(mem, 'MEMORY.md'), '# Memory index\n\n- [Present in HTML](feedback-present-in-html.md) — pages\n- [Infra](project-infra.md) — hosts\n- see also [[feedback-present-in-html]]\n')
writeFileSync(join(mem, 'feedback-present-in-html.md'), rule)
writeFileSync(join(mem, 'project-infra.md'), 'no frontmatter\n')
writeFileSync(join(mem, 'notes.txt'), 'not markdown')

describe('a project\'s standing instructions', () => {
  it('names the memory folder the way Claude Code does', () => {
    expect(memoryDirFor('/Users/dev/Developer/my_app.v2', '/Users/dev')).toBe('/Users/dev/.claude/projects/-Users-dev-Developer-my-app-v2/memory')
  })

  it('reads the description and type from frontmatter', () => {
    expect(frontmatter(rule)).toEqual({ description: 'Visual work goes out as an HTML page', type: 'feedback' })
    expect(frontmatter('plain')).toEqual({})
  })

  it('lists CLAUDE.md, the index, then each memory file', async () => {
    const got = await projectMemory(project, HOME)
    expect(got.memoryDirExists).toBe(true)
    expect(got.docs.map((d) => [d.kind, d.name, d.type])).toEqual([
      ['instructions', 'CLAUDE.md', undefined],
      ['index', 'MEMORY.md', undefined],
      ['memory', 'feedback-present-in-html.md', 'feedback'],
      ['memory', 'project-infra.md', undefined],
    ])
  })

  it('reports a project with neither file', async () => {
    const empty = join(HOME, 'Developer', 'empty'); mkdirSync(empty)
    expect(await projectMemory(empty, HOME)).toMatchObject({ memoryDirExists: false, docs: [] })
  })

  it('touches only CLAUDE.md and markdown files directly in the memory folder', async () => {
    expect(docKind(project, join(project, 'CLAUDE.md'), HOME)).toBe('instructions')
    expect(docKind(project, join(mem, 'MEMORY.md'), HOME)).toBe('index')
    expect(docKind(project, join(mem, 'x.md'), HOME)).toBe('memory')
    for (const bad of [join(project, 'package.json'), join(mem, 'notes.txt'), join(mem, 'sub', 'x.md'), `${mem}/../../../settings.json`, join(HOME, '.claude', 'CLAUDE.md'), 'CLAUDE.md', join(memoryDirFor(join(HOME, 'other'), HOME), 'x.md')]) {
      expect(docKind(project, bad, HOME)).toBeNull()
      await expect(writeProjectDoc(project, bad, 'x', HOME)).rejects.toThrow()
      await expect(readProjectDoc(project, bad, HOME)).rejects.toThrow()
    }
  })

  it('saves an edit, and can write a CLAUDE.md that did not exist', async () => {
    await writeProjectDoc(project, join(mem, 'project-infra.md'), 'edited\n', HOME)
    expect(await readProjectDoc(project, join(mem, 'project-infra.md'), HOME)).toBe('edited\n')
    const fresh = join(HOME, 'Developer', 'fresh'); mkdirSync(fresh)
    await writeProjectDoc(fresh, join(fresh, 'CLAUDE.md'), 'new\n', HOME)
    expect(readFileSync(join(fresh, 'CLAUDE.md'), 'utf8')).toBe('new\n')
  })

  it('deletes a memory file with its index lines, and refuses the index and CLAUDE.md', async () => {
    expect(withoutIndexLines('- [A](a.md) — x\n- [B](b.md) — y\n- [[a]]\n', 'a.md')).toBe('- [B](b.md) — y\n')
    await deleteProjectMemory(project, join(mem, 'feedback-present-in-html.md'), HOME)
    expect(existsSync(join(mem, 'feedback-present-in-html.md'))).toBe(false)
    expect(readFileSync(join(mem, 'MEMORY.md'), 'utf8')).toBe('# Memory index\n\n- [Infra](project-infra.md) — hosts\n')
    await expect(deleteProjectMemory(project, join(mem, 'MEMORY.md'), HOME)).rejects.toThrow()
    await expect(deleteProjectMemory(project, join(project, 'CLAUDE.md'), HOME)).rejects.toThrow()
  })
})
