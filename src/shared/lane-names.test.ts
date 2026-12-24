import { describe, it, expect } from 'vitest'
import { PHASE_WORD, bindLastWords, phaseWord, projectLabels, sourceLabel, worktreeProjectName } from './lane-names'

describe('projectLabels', () => {
  it('a project is shown by its display name', () => {
    expect([...projectLabels([{ id: 'a', name: 'mantel', path: '/Users/x/Developer/mantel' }])]).toEqual([['a', 'mantel']])
  })

  it('two projects with the same display name are told apart by their parent folder', () => {
    const labels = projectLabels([
      { id: 'a', name: 'mantel', path: '/Users/x/Developer/mantel' },
      { id: 'b', name: 'mantel', path: '/Users/x/clients/mantel' },
      { id: 'c', name: 'operator', path: '/Users/x/Developer/operator' },
    ])
    expect(labels.get('a')).toBe('mantel (Developer)')
    expect(labels.get('b')).toBe('mantel (clients)')
    expect(labels.get('c')).toBe('operator')
  })

  it('when the parent folders have the same name too, the nearest folder above that differs is used', () => {
    const labels = projectLabels([
      { id: 'a', name: 'api', path: '/Users/x/one/src/api' },
      { id: 'b', name: 'api', path: '/Users/x/two/src/api' },
    ])
    expect(labels.get('a')).toBe('api (one)')
    expect(labels.get('b')).toBe('api (two)')
  })

  it('the difference is never lost to a long path: the hint is one folder name', () => {
    const labels = projectLabels([
      { id: 'a', name: 'mantel', path: '/Users/someone/Developer/clients/acme-corporation/apps/mantel' },
      { id: 'b', name: 'mantel', path: '/Users/someone/Developer/clients/beta-industries/apps/mantel' },
    ])
    expect(labels.get('a')).toBe('mantel (acme-corporation)')
    expect(labels.get('b')).toBe('mantel (beta-industries)')
  })

  it('three projects that no single folder tells apart get the shortest run of folders that does', () => {
    const labels = projectLabels([
      { id: 'a', name: 'api', path: '/w/one/src/api' },
      { id: 'b', name: 'api', path: '/w/one/lib/api' },
      { id: 'c', name: 'api', path: '/w/two/src/api' },
    ])
    expect([labels.get('a'), labels.get('b'), labels.get('c')]).toEqual(['api (one/src)', 'api (one/lib)', 'api (two/src)'])
  })

  it('paths of different depth still differ, and every label in a group is different', () => {
    const labels = projectLabels([
      { id: 'a', name: 'api', path: '/api' },
      { id: 'b', name: 'api', path: '/w/api' },
      { id: 'c', name: 'api', path: '/w/api/' },
      { id: 'd', name: 'api' },
    ])
    expect(new Set(labels.values()).size).toBe(4)
  })

  it('projects with the same path, or none, get the first six characters of their id, not the whole id', () => {
    const labels = projectLabels([
      { id: 'f3a9c2d17b6e4a0c9d2e', name: 'mantel', path: '/w/mantel' },
      { id: '7b1e0d44c2a94f6e8a31', name: 'mantel', path: '/w/mantel' },
      { id: 'c0ffee1234567890abcd', name: 'mantel' },
    ])
    expect([...labels.values()]).toEqual(['mantel (f3a9c2)', 'mantel (7b1e0d)', 'mantel (c0ffee)'])
  })

  it('ids that share their first six characters use their last six; ids that share both are shown whole', () => {
    expect([...projectLabels([{ id: 'mantel-250c18f0', name: 'mantel' }, { id: 'mantel-59c0e07e', name: 'mantel' }]).values()])
      .toEqual(['mantel (0c18f0)', 'mantel (c0e07e)'])
    expect([...projectLabels([{ id: 'mantel-a-000001', name: 'mantel' }, { id: 'mantel-b-000001', name: 'mantel' }]).values()])
      .toEqual(['mantel (mantel-a-000001)', 'mantel (mantel-b-000001)'])
  })

  it('a name that is not text does not throw: the folder or the id is used', () => {
    const labels = projectLabels([{ id: 'a', name: 42, path: '/w/tools' }, { id: 'b', name: null }] as never)
    expect(labels.get('a')).toBe('tools')
    expect(labels.get('b')).toBe('b')
  })

  it('a renamed project keeps its new name, and one with no name falls back to its folder', () => {
    const labels = projectLabels([{ id: 'a', name: 'Storefront', path: '/w/shop-web' }, { id: 'b', name: '', path: '/w/tools' }])
    expect(labels.get('a')).toBe('Storefront')
    expect(labels.get('b')).toBe('tools')
  })
})

describe('worktreeProjectName', () => {
  it("reads the project part of one of Operator's worktree folders", () => {
    expect(worktreeProjectName('/Users/x/.operator/worktrees/mantel-7f5340')).toBe('mantel')
    expect(worktreeProjectName('/Users/x/.operator/worktrees/enfant-terrible-e2b1c0/src')).toBe('enfant-terrible')
    // The suffix is not padded, and another OPERATOR_DIR has the same layout.
    expect(worktreeProjectName('/tmp/od/worktrees/mantel-66fc0')).toBe('mantel')
  })

  it('is undefined for any other folder, including one that only looks like a slug', () => {
    expect(worktreeProjectName('/Users/x/Developer/mantel-7f5340')).toBeUndefined()
    expect(worktreeProjectName('/Users/x/.operator/worktrees/mantel')).toBeUndefined()
    expect(worktreeProjectName(undefined)).toBeUndefined()
  })
})

describe('sourceLabel', () => {
  it('names the project first and the role second', () => {
    expect(sourceLabel({ project: 'mantel', role: 'Review' })).toBe('mantel · Review')
    expect(sourceLabel({ project: 'mantel' })).toBe('mantel')
  })
})

describe('phaseWord', () => {
  it("gives the rail's words", () => {
    expect(PHASE_WORD).toEqual({
      running: 'running', compacting: 'compacting', waiting: 'your turn', asking: 'asking you',
      approval: 'waiting for approval', idle: 'idle', ended: 'ended', error: 'error',
    })
    expect(phaseWord('waiting')).toBe('your turn')
    expect(phaseWord('something-new')).toBe('something-new')
  })
})

describe('bindLastWords', () => {
  it('joins the last two words with a non-breaking space', () => {
    expect(bindLastWords('mantel · Review needs an answer')).toBe('mantel · Review needs an\u00a0answer')
  })

  it('leaves one or two words alone', () => {
    expect(bindLastWords('Review')).toBe('Review')
    expect(bindLastWords('your turn')).toBe('your turn')
  })
})
