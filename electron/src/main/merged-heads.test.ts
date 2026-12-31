import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { diffLimits, mergedHeads } from './worktree'

// WHICH LANE COMMITS ARE IN THE MAIN BRANCH, for the Work tab. One repository, only read by the tests.

let dir: string
let repo: string
const at: Record<string, string> = {}
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: repo, encoding: 'utf8' }).trim()
const commit = (name: string) => {
  writeFileSync(join(repo, `${name}.txt`), name)
  git('add', '-A')
  git('commit', '-q', '-m', name)
  return git('rev-parse', 'HEAD')
}

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'operator-merged-')))
  repo = join(dir, 'repo')
  mkdirSync(repo)
  git('init', '-q', '-b', 'main')
  at.first = commit('first')
  for (const name of ['merged', 'squashed', 'open']) {
    git('checkout', '-q', '-b', name, at.first)
    at[`${name}Early`] = commit(`${name}-1`)
    at[name] = commit(`${name}-2`)
  }
  git('checkout', '-q', 'main')
  git('merge', '-q', '--no-ff', '-m', 'merge', 'merged')
  git('merge', '-q', '--squash', 'squashed')
  at.main = commit('squash')
  // The lane's checkout is not on main, and its branch is not the answer.
  git('checkout', '-q', 'open')
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('mergedHeads', () => {
  it('says of each commit what merge-base --is-ancestor says', async () => {
    const { base, merged } = await mergedHeads(repo, Object.values(at))
    expect(base).toBe('main')
    expect(merged).toEqual(Object.fromEntries(Object.values(at).map((id) => [id, spawnSync('git', ['merge-base', '--is-ancestor', id, 'main'], { cwd: repo }).status === 0])))
    expect([at.first, at.merged, at.mergedEarly, at.main].map((id) => merged[id])).toEqual([true, true, true, true])
    expect([at.open, at.openEarly, at.squashed].map((id) => merged[id])).toEqual([false, false, false])
  })

  it('leaves out a commit the repository does not have, and what is not a commit id', async () => {
    const blob = git('rev-parse', `${at.first}:first.txt`)
    expect(await mergedHeads(repo, ['0'.repeat(39) + '1', blob, 'main', '--all', at.first.slice(0, 12), '', null, 7, at.open]))
      .toEqual({ base: 'main', merged: { [at.open]: false } })
    expect(await mergedHeads(repo, ['--all'])).toEqual({ merged: {} })
  })

  it('knows nothing without a repository, and says so', async () => {
    const plain = join(dir, 'plain')
    mkdirSync(plain)
    expect(await mergedHeads(plain, [at.first])).toEqual({ merged: {} })
    expect((await mergedHeads(join(dir, 'gone'), [at.first])).merged).toEqual({})
  })

  it('gives up on a git that does not answer, and does not call the commits unmerged', async () => {
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nexec sleep 20\n')
    chmodSync(join(bin, 'git'), 0o755)
    const [path, limit] = [process.env.PATH, diffLimits.timeoutMs]
    process.env.PATH = `${bin}:${path}`
    diffLimits.timeoutMs = 200
    try {
      expect(await mergedHeads(repo, [at.first])).toEqual({ merged: {}, error: expect.stringContaining('git took longer than') })
    } finally {
      process.env.PATH = path
      diffLimits.timeoutMs = limit
    }
  })
})
