import { describe, it, expect } from 'vitest'
import type { AgentSession } from '../../shared/types'
import { mergeSessionUpdate, mergeSnapshot } from './session-merge'

const s = (terminalId: string, phase = 'waiting', id = `c-${terminalId}`) => ({ id, terminalId, phase } as unknown as AgentSession)

describe('merging session updates', () => {
  it('replaces the changed session in place and keeps the others as the same objects', () => {
    const a = s('t1'), b = s('t2'), c = s('t3')
    const b2 = s('t2', 'running')
    const out = mergeSessionUpdate([a, b, c], [b2])
    expect(out).toEqual([a, b2, c])
    expect(out[0]).toBe(a)
    expect(out[2]).toBe(c)
  })

  it('appends a session it has not seen', () => {
    const a = s('t1'), n = s('t9')
    expect(mergeSessionUpdate([a], [n])).toEqual([a, n])
  })

  it('never removes: an ended lane stays until main says otherwise', () => {
    const a = s('t1'), b = s('t2')
    expect(mergeSessionUpdate([a, b], [s('t1', 'running')])).toHaveLength(2)
  })

  it('gives a full list the same result as replacing it', () => {
    const next = [s('t1', 'running'), s('t2', 'running')]
    expect(mergeSessionUpdate([s('t1'), s('t2')], next)).toEqual(next)
  })

  it('returns the same array for an empty update', () => {
    const prev = [s('t1')]
    expect(mergeSessionUpdate(prev, [])).toBe(prev)
  })

  it('keys a session with no terminal by its id', () => {
    const a = { id: 'x', phase: 'waiting' } as unknown as AgentSession
    const a2 = { id: 'x', phase: 'running' } as unknown as AgentSession
    expect(mergeSessionUpdate([a], [a2])).toEqual([a2])
  })

  it('keeps an update that arrived before the first full list', () => {
    const early = s('t1', 'running')
    expect(mergeSnapshot([s('t1'), s('t2')], [early])).toEqual([early, s('t2')])
  })
})
