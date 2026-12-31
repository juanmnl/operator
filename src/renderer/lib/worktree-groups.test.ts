import { describe, it, expect } from 'vitest'
import type { ReapEntry } from '../../shared/types'
import { canRescue, classLabel, groupWorktrees, isSelectable, onlyCheckouts, pruneSelection, toggleGroup, unsavedConsequence, unsavedLabel } from './worktree-groups'

const entry = (over: Partial<ReapEntry> = {}): ReapEntry => ({
  path: '/w/repo-1', cls: 'merged-clean', sizeBytes: 100, auto: true, reason: '',
  repo: '/dev/repo', live: false, uncommitted: 0, unsavedCommits: 0, unsavedKnown: true, needsUnsavedConfirm: false,
  removedWithoutGit: false, branch: 'operator/abc',
  ...over,
})

describe('groupWorktrees', () => {
  it('groups by source repo with count and size, largest group first, unknown repo last', () => {
    const groups = groupWorktrees([
      entry({ path: '/w/a-1', repo: '/dev/a', sizeBytes: 10 }),
      entry({ path: '/w/b-1', repo: '/dev/b', sizeBytes: 50 }),
      entry({ path: '/w/a-2', repo: '/dev/a', sizeBytes: 30 }),
      entry({ path: '/w/x', repo: undefined, sizeBytes: 999 }),
    ])
    expect(groups.map((g) => [g.label, g.rows.length, g.bytes])).toEqual([
      ['b', 1, 50], ['a', 2, 40], ['Unknown source repository', 1, 999],
    ])
    expect(groups[1].rows.map((r) => r.path)).toEqual(['/w/a-2', '/w/a-1'])
  })

  it('is empty for no entries', () => {
    expect(groupWorktrees([])).toEqual([])
  })
})

describe('selection', () => {
  const group = groupWorktrees([
    entry({ path: '/w/1' }), entry({ path: '/w/2' }), entry({ path: '/w/live', live: true }),
  ])[0]

  it('never selects a live-claimed row', () => {
    expect(isSelectable(entry({ live: true }))).toBe(false)
    expect(isSelectable(entry({ blocked: 'it contains a nested checkout (/w/x/.git)' }))).toBe(false)
    expect([...toggleGroup(new Set(), group)].sort()).toEqual(['/w/1', '/w/2'])
  })

  it('select-all clears when every selectable row is already selected, and leaves other groups alone', () => {
    const selected = new Set(['/w/1', '/w/2', '/other'])
    expect([...toggleGroup(selected, group)]).toEqual(['/other'])
    expect([...toggleGroup(new Set(['/w/1']), group)].sort()).toEqual(['/w/1', '/w/2'])
  })

  it('prunes selections that vanished or became live', () => {
    const entries = [entry({ path: '/w/1', live: true }), entry({ path: '/w/2' })]
    expect([...pruneSelection(new Set(['/w/1', '/w/2', '/gone']), entries)]).toEqual(['/w/2'])
  })
})

describe('unsavedLabel', () => {
  it('names uncommitted files and unsaved commits', () => {
    expect(unsavedLabel(entry({ uncommitted: 3, unsavedCommits: 1 }))).toBe('3 uncommitted files · 1 commit on no other branch or remote')
  })
  it('says so when there is nothing unsaved, and when git could not tell', () => {
    expect(unsavedLabel(entry())).toBe('No unsaved work')
    expect(unsavedLabel(entry({ unsavedKnown: false, uncommitted: undefined, unsavedCommits: undefined }))).toMatch(/unknown/)
  })
  it('says when every uncommitted file is a copy of one that exists elsewhere, and drops it from the loss sentence', () => {
    const copies = entry({ uncommitted: 4, uncommittedIsNonWork: true })
    expect(unsavedLabel(copies)).toBe('4 untracked, all copies of files that exist elsewhere')
    expect(unsavedConsequence([copies])).not.toMatch(/Uncommitted files will be lost/)
  })
})

describe('commits in a submodule that no remote has', () => {
  const one = entry({ submoduleCommits: [{ name: 'vendor/lib', commits: 1 }] })
  it('are named in the row and in the loss sentence', () => {
    expect(unsavedLabel(one)).toBe('1 commit in the submodule vendor/lib that is on no remote')
    expect(unsavedLabel(entry({ submoduleCommits: [{ name: 'a', commits: 1 }, { name: 'b', commits: 2 }] })))
      .toBe('3 commits in the submodules a, b that are on no remote')
    expect(unsavedConsequence([one])).toBe('Commits in a submodule that are on no remote will be lost.')
  })
  it('are not offered a rescue, which does not copy them', () => {
    expect(canRescue(one)).toBe(false)
  })
})

describe('unsavedConsequence — the sentence above the second confirmation', () => {
  it('says commits stay on their branches only for named branches', () => {
    expect(unsavedConsequence([entry({ uncommitted: 2, unsavedCommits: 1 })]))
      .toBe('Uncommitted files will be lost. Commits on a named branch stay on that branch.')
  })

  it('says detached-HEAD commits will be lost, and does not claim they stay on a branch', () => {
    const text = unsavedConsequence([entry({ branch: 'HEAD', unsavedCommits: 3 })])
    expect(text).toMatch(/detached HEAD, on no branch\. Those commits will be lost\./)
    expect(text).not.toMatch(/stay on/)
    expect(unsavedLabel(entry({ branch: 'HEAD', unsavedCommits: 3 }))).toBe('3 commits on a detached HEAD, on no branch')
  })

  it('says a folder git cannot read is deleted outright', () => {
    const text = unsavedConsequence([entry({ unsavedKnown: false, uncommitted: undefined, unsavedCommits: undefined, removedWithoutGit: true })])
    expect(text).toMatch(/deleted outright/)
    expect(text).not.toMatch(/stay on/)
  })
})

describe('canRescue — where the Rescue action is offered', () => {
  it('offers it for readable folders with real unsaved work', () => {
    expect(canRescue(entry({ uncommitted: 2 }))).toBe(true)
    expect(canRescue(entry({ unsavedCommits: 1 }))).toBe(true)
  })
  it('not for a live lane, an unreadable folder, a plain-directory removal, or one already rescued', () => {
    expect(canRescue(entry({ uncommitted: 2, live: true }))).toBe(false)
    expect(canRescue(entry({ uncommitted: 2, unsavedKnown: false }))).toBe(false)
    expect(canRescue(entry({ uncommitted: 2, removedWithoutGit: true }))).toBe(false)
    expect(canRescue(entry({ uncommitted: 2, rescuedTo: '/Users/x/.operator/rescued/w-2026-09-25' }))).toBe(false)
  })
  it('not when there is nothing to rescue, or only copies of files that exist elsewhere', () => {
    expect(canRescue(entry())).toBe(false)
    expect(canRescue(entry({ uncommitted: 3, uncommittedIsNonWork: true }))).toBe(false)
  })
  it('the row says where it was rescued to', () => {
    expect(unsavedLabel(entry({ uncommitted: 2, rescuedTo: '/Users/x/.operator/rescued/w-2026-09-25' })))
      .toBe('2 uncommitted files · rescued to ~/.operator/rescued/w-2026-09-25')
  })
})

describe('another checkout inside the folder (Review #6533 V2)', () => {
  it('says that it blocks the removal, and that a folder could not be checked', () => {
    expect(unsavedLabel(entry({ blocked: 'it contains a nested checkout (/w/x/.git)' }))).toBe('Cannot be removed here: it contains a nested checkout (/w/x/.git)')
    const unchecked = entry({ unchecked: 'cannot read /w/x', needsUnsavedConfirm: true })
    expect(unsavedLabel(unchecked)).toBe('not checked for another checkout inside it (cannot read /w/x)')
    expect(unsavedConsequence([unchecked]).replace(/\u00a0/g, ' ')).toBe('A checkout inside a folder that could not be checked is deleted with it.')
    expect(classLabel(unchecked)).toBe('Merged')
  })

  // Review #6544 W4.
  it('names the ones that a confirmed removal deletes too', () => {
    const paths = ['.build/checkouts/a', '.build/checkouts/b']
    const spare = entry({ checkouts: paths, needsUnsavedConfirm: true })
    expect(isSelectable(spare)).toBe(true)
    expect(unsavedLabel(spare)).toBe('contains 2 other checkouts (.build/checkouts/a, .build/checkouts/b)')
    expect(unsavedLabel(entry({ checkouts: ['out/a'], uncommitted: 1 }))).toBe('1 uncommitted file · contains another checkout (out/a)')
    expect(unsavedConsequence([spare]).replace(/\u00a0/g, ' ')).toBe('The other checkouts named below are deleted too. They have no changes and no commits of their own.')
    expect(classLabel(spare)).toBe('Merged')
    expect(onlyCheckouts([spare])).toBe(true)
    const changed = entry({ changedCheckouts: ['node_modules/c'], needsUnsavedConfirm: true })
    expect(unsavedLabel(changed)).toBe('contains another checkout with uncommitted changes (node_modules/c)')
    expect(unsavedLabel(entry({ checkouts: ['out/a'], changedCheckouts: ['node_modules/c'] }))).toBe('contains another checkout (out/a) and another checkout with uncommitted changes (node_modules/c)')
    expect(unsavedConsequence([changed]).replace(/\u00a0/g, ' ')).toBe('Uncommitted changes in the other checkouts named below will be lost.')
    expect([classLabel(changed), onlyCheckouts([changed])]).toEqual(['Merged', false])
    for (const other of [{ changedCheckouts: ['node_modules/c'] }, { uncommitted: 1 }, { unsavedKnown: false }, { unchecked: 'x' }, { submoduleCommits: [{ name: 'lib', commits: 1 }] }, { checkouts: undefined, uncommitted: 1 }]) {
      expect(onlyCheckouts([spare, entry({ ...spare, ...other })]), JSON.stringify(other)).toBe(false)
    }
  })
})

describe('classLabel', () => {
  it('calls debris creation debris only when it is in the automatic tier', () => {
    expect(classLabel(entry({ cls: 'debris', auto: true }))).toBe('Creation debris')
    expect(classLabel(entry({ cls: 'debris', auto: false }))).toBe('Small folder, not a worktree')
    expect(classLabel(entry({ cls: 'live-claimed' }))).toBe('A lane is open here')
  })
  it('says clean only when git answered and nothing is unsaved (Review #6517 U6)', () => {
    expect(classLabel(entry())).toBe('Merged and clean')
    expect(classLabel(entry({ unsavedKnown: false }))).toBe('Merged')
    expect(classLabel(entry({ submoduleCommits: [{ name: 'vendor/lib', commits: 1 }] }))).toBe('Merged')
  })
  it('adds "merged by squash or rebase" to the class, and replaces only "Not merged" (Review finding 8)', () => {
    expect(classLabel(entry({ cls: 'unmerged', mergedByPatch: true }))).toBe('Merged by squash or rebase')
    expect(classLabel(entry({ cls: 'live-claimed', mergedByPatch: true }))).toBe('A lane is open here · merged by squash or rebase')
    expect(classLabel(entry({ cls: 'unattributed', mergedByPatch: true }))).toBe('No provenance record · merged by squash or rebase')
  })
})
