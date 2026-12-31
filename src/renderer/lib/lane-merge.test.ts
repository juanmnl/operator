import { describe, it, expect } from 'vitest'
import type { WorktreeStatus } from '../../shared/types'
import { discardConfirmText, discardLane, mergeLane, type LaneMergeCalls } from './lane-merge'

// The ORDER (refusals, then stop, then commit, then merge) lives in main and is tested in
// electron/src/main/worktree.test.ts. Here: the panel asks main to do it, in one call, and never
// stops the lane itself (Review N1).
function calls(ok = true) {
  const log: string[] = []
  const c: LaneMergeCalls = {
    merge: async (_p, _s, _b, _base, own, msg) => { log.push(`merge:${own ?? '-'}:${msg}`); return ok ? { ok: true } : { ok: false, message: 'Source repo has uncommitted changes' } },
    discard: async (_p, _s, _b, own) => { log.push(`discard:${own ?? '-'}`); return { ok } },
  }
  return { c, log }
}
const clean = { valid: true, changes: 0, inside: {} }
const lane = { worktreePath: '/wt', sourceRoot: '/repo', branch: 'operator/abc', terminalId: 't2', laneRunning: true }

describe('mergeLane', () => {
  it('hands the running lane and the commit message to main in one call, and nothing else', async () => {
    const { c, log } = calls()
    await mergeLane(c, lane, 'main', 'msg')
    expect(log).toEqual(['merge:t2:msg'])
  })

  it('reports main\'s refusal as the error; the panel has stopped nothing', async () => {
    const { c, log } = calls(false)
    expect(await mergeLane(c, lane, 'main', 'msg')).toEqual({ ok: false, error: 'Source repo has uncommitted changes' })
    expect(log).toEqual(['merge:t2:msg'])
  })

  it('does not name an ended lane for main to stop', async () => {
    const { c, log } = calls()
    await mergeLane(c, { ...lane, laneRunning: false }, 'main', 'msg')
    expect(log).toEqual(['merge:-:msg'])
  })
})

describe('discardLane', () => {
  it('hands the running lane to main, which stops it only once nothing refuses', async () => {
    const { c, log } = calls()
    await discardLane(c, lane)
    expect(log).toEqual(['discard:t2'])
    // What a discard left behind reaches the panel.
    expect(await discardLane({ ...c, discard: async () => ({ ok: true, message: 'left' }) }, lane)).toEqual({ ok: true, message: 'left' })
  })
  it('the confirmation names the branch and says the lane is still running', () => {
    expect(discardConfirmText('operator/abc', true, clean)).toMatch(/operator\/abc.*still running/)
    expect(discardConfirmText('operator/abc', false, clean)).not.toMatch(/running/)
  })
  // Review #6517 U5.
  it('the confirmation says what the worktree holds that no branch has', () => {
    const text = (status: Parameters<typeof discardConfirmText>[2]) =>
      discardConfirmText('b', false, status).replace(/\u00a0/g, ' ').replace('Delete branch b and its worktree? Commits only on that branch are lost.', '').trim()
    expect(text(clean)).toBe('')
    expect(text({ ...clean, changes: 1 })).toBe('Also lost: 1 uncommitted file.')
    expect(text({ ...clean, changes: 3, submoduleCommits: [{ name: 'vendor/lib', commits: 1 }] }))
      .toBe('Also lost: 3 uncommitted files, and 1 commit in the submodule vendor/lib that is on no remote.')
    expect(text({ ...clean, submoduleCommits: null })).toBe('Git could not say whether its submodules have commits that are on no remote.')
    expect(text(null)).toBe('Uncommitted files in it are lost too. Operator has not checked yet whether another checkout is inside it.')
    expect(text('unknown')).toBe('Uncommitted files in it are lost too; git could not say whether there are any. Operator could not check whether another checkout is inside it.')
  })
  // Review #6544 W3.
  it('the confirmation says what is known about another checkout inside the worktree', () => {
    const text = (inside: WorktreeStatus['inside']) =>
      discardConfirmText('b', false, { valid: true, changes: 0, inside }).replace(/\u00a0/g, ' ').replace('Delete branch b and its worktree? Commits only on that branch are lost.', '').trim()
    expect(text(undefined)).toBe('Operator has not checked yet whether another checkout is inside it.')
    expect(text({ unchecked: 'cannot read /w/x' })).toBe('Operator could not check whether another checkout is inside it (cannot read /w/x); one would be deleted with it.')
    expect(text({ checkouts: ['.build/checkouts/a'] })).toBe('Also deleted: another checkout (.build/checkouts/a), with no changes and no commits of its own.')
    expect(text({ changedCheckouts: ['node_modules/c'] })).toBe('Also deleted: another checkout with uncommitted changes (node_modules/c).')
    expect(text({ checkouts: ['out/a', 'out/b'], unchecked: 'cannot read /w/x' }))
      .toBe('Also deleted: 2 other checkouts (out/a, out/b), with no changes and no commits of their own. Operator could not check whether another checkout is inside it (cannot read /w/x); one would be deleted with it.')
    expect(text({ blocked: 'it contains a nested checkout (/w/x/.git)' })).toBe('Discard will refuse, because it contains a nested checkout (/w/x/.git).')
  })
})
