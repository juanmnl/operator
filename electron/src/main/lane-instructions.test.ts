// The instruction sources listed for a lane, against a sandbox home folder.
import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'operator-lane-instructions-test-'))
process.env.OPERATOR_DIR = join(HOME, 'operator-home')
const { laneInstructions, ancestors } = await import('./lane-instructions')
const { writeSessionNote, writeSessionSettings, sessionNotePath } = await import('./session-settings')
afterAll(() => rmSync(HOME, { recursive: true, force: true }))

const SID = '479123b8-0000-4000-8000-000000000001'
const put = (path: string, text: string) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text) }
const repo = join(HOME, 'Developer', 'thing')
const cwd = join(repo, 'packages', 'app')
mkdirSync(cwd, { recursive: true })

describe('the instruction sources of a lane', () => {
  it('lists parents nearest first and stops below the home folder', () => {
    expect(ancestors(cwd, HOME)).toEqual([cwd, join(repo, 'packages'), repo, join(HOME, 'Developer')])
  })

  it('returns the recorded note and every file that exists, with its size', async () => {
    writeSessionSettings(SID, { tui: 'default' })
    writeSessionNote(SID, 'You are Code in the "thing" project.')
    put(join(HOME, '.claude', 'CLAUDE.md'), 'global rules')
    put(join(repo, 'CLAUDE.md'), 'repo rules!')
    put(join(cwd, 'CLAUDE.local.md'), 'mine')
    put(join(HOME, '.claude', 'projects', '-any-name', `${SID}.jsonl`), '{}\n')
    put(join(HOME, '.claude', 'projects', '-any-name', 'memory', 'MEMORY.md'), '# index')
    put(join(HOME, '.claude', 'projects', '-any-name', 'memory', 'feedback_style.md'), 'x')
    put(join(HOME, '.claude', 'skills', 'no-ai-slop', 'SKILL.md'), 'x')
    put(join(HOME, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'a@m': true, 'b@m': false } }))

    const got = await laneInstructions(SID, cwd, HOME)
    expect(got.note).toBe('You are Code in the "thing" project.\n')
    expect(got.files.map((f) => [f.source, f.label, f.bytes, f.inContext])).toEqual([
      ['operator', 'Lane note (added to the system prompt)', 37, true],
      ['operator', 'Lane settings', expect.any(Number), false],
      ['claude', 'Your instructions for every project', 12, true],
      ['claude', 'Project instructions', 11, true],
      ['claude', 'Project instructions, local', 4, true],
      ['claude', 'Memory index', 7, true],
      ['claude', 'Your settings', expect.any(Number), false],
    ])
    expect(got.folders).toEqual([
      { label: 'Your skills', path: join(HOME, '.claude', 'skills'), entries: ['no-ai-slop'] },
      { label: 'Memory files', path: join(HOME, '.claude', 'projects', '-any-name', 'memory'), entries: ['feedback_style'] },
    ])
    expect(got.plugins).toEqual(['a@m'])
  })

  it('has no note for a lane launched before a copy was kept, and still lists the files', async () => {
    const got = await laneInstructions(undefined, cwd, HOME)
    expect(got.note).toBeNull()
    expect(got.files.some((f) => f.source === 'operator')).toBe(false)
    expect(got.files.some((f) => f.label === 'Project instructions')).toBe(true)
  })

  it('removes a stale note when a launch sends none', () => {
    writeSessionNote(SID, 'x')
    writeSessionNote(SID, '  ')
    expect(existsSync(sessionNotePath(SID))).toBe(false)
  })
})
