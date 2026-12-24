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

  it('the whole path is used when the parent folders have the same name too', () => {
    const labels = projectLabels([
      { id: 'a', name: 'api', path: '/Users/x/one/src/api' },
      { id: 'b', name: 'api', path: '/Users/x/two/src/api' },
    ])
    expect(labels.get('a')).toBe('api (/Users/x/one/src/api)')
    expect(labels.get('b')).toBe('api (/Users/x/two/src/api)')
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
