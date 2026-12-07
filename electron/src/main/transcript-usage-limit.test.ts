// A LANE STOPPED AT A CLAUDE.AI USAGE LIMIT. From 2.1.234 Claude Code waits for the reset and
// continues by itself, and ending the process cancels the wait, so the session carries
// `usageLimitAt` for idle suspend and auto-restart to read (renderer lib/idle-suspend).
//
// NO REAL LIMIT RECORD EXISTS ON THIS MACHINE (5,638 transcripts searched 2026-12-07). The fixture
// below is built from the 2.1.337 binary: `Pi` passes `isApiErrorMessage: true` to `Orr`, which
// builds `{type:"assistant", uuid, timestamp, message:{model:"<synthetic>", role:"assistant",
// stop_reason:"stop_sequence", stop_sequence:"", type:"message", usage, content:[{type:"text",
// text}]}, apiError, apiErrorIsTransient, quotaLimits, error, isApiErrorMessage}`, and the 429 path
// calls it with `error: "rate_limit"`, `apiError: "usage_limit_reached"` and
// `quotaLimits: {status:"rejected", …}`. Check it against the first real record.
import { describe, it, expect } from 'vitest'
import { Track } from './transcript'

const T0 = Date.parse('2026-12-07T10:00:00.000Z')
const at = (s: number) => new Date(T0 + s * 1000).toISOString()
const track = () => new Track('t0', { claudeSessionId: 's', cwd: '/x', projectId: 'p' }, T0)

const prompt = (text: string, s: number) => ({ type: 'user', timestamp: at(s), message: { role: 'user', content: text } })
const answer = (s: number, side = false) => ({
  type: 'assistant', timestamp: at(s), ...(side ? { isSidechain: true } : {}),
  message: { id: `m${s}`, model: 'claude-opus-5-5', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] },
})
const limitRecord = (s: number, over: Record<string, unknown> = {}) => ({
  type: 'assistant',
  uuid: `u${s}`,
  timestamp: at(s),
  isSidechain: false,
  message: {
    id: `m${s}`, container: null, model: '<synthetic>', role: 'assistant', stop_details: null,
    stop_reason: 'stop_sequence', stop_sequence: '', type: 'message',
    usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    content: [{ type: 'text', text: 'Usage limit reached · resets 3:45pm' }],
    context_management: null,
  },
  apiError: 'usage_limit_reached',
  apiErrorIsTransient: undefined,
  quotaLimits: { status: 'rejected' },
  error: 'rate_limit',
  isApiErrorMessage: true,
  ...over,
})

describe('usage limit flag', () => {
  it('is set by a main-thread limit record and reads waiting', () => {
    const t = track()
    t.apply(prompt('do the thing', 0))
    t.apply(limitRecord(5))
    expect(t.usageLimitAt).toBe(at(5))
    expect(t.phase()).toBe('waiting')
    expect(t.toSession(t.phase()).usageLimitAt).toBe(at(5))
  })

  it('is cleared by the next answer', () => {
    const t = track()
    t.apply(prompt('do the thing', 0))
    t.apply(limitRecord(5))
    t.apply(answer(10))
    expect(t.usageLimitAt).toBe('')
    expect(t.toSession(t.phase()).usageLimitAt).toBeUndefined()
  })

  it('is cleared by the next prompt, including the one Claude Code sends at the reset', () => {
    const t = track()
    t.apply(limitRecord(5))
    t.apply(prompt('Your claude.ai usage limit has reset. Continue the task you were working on.', 10))
    expect(t.usageLimitAt).toBe('')
  })

  it('is set again when the prompt hits the limit too', () => {
    const t = track()
    t.apply(limitRecord(5))
    t.apply(prompt('go on', 10))
    t.apply(limitRecord(11))
    expect(t.usageLimitAt).toBe(at(11))
  })

  it("ignores a subagent's records both ways", () => {
    const t = track()
    t.apply(limitRecord(5, { isSidechain: true }))
    expect(t.usageLimitAt).toBe('')
    t.apply(limitRecord(6))
    t.apply(answer(7, true))
    expect(t.usageLimitAt).toBe(at(6))
  })

  it('needs both markers', () => {
    const t = track()
    t.apply(limitRecord(5, { error: 'overloaded' }))
    expect(t.usageLimitAt).toBe('')
    t.apply(limitRecord(6, { isApiErrorMessage: undefined }))
    expect(t.usageLimitAt).toBe('')
    t.apply(limitRecord(7, { isApiErrorMessage: 'true' }))
    expect(t.usageLimitAt).toBe('')
  })

  it('tolerates missing fields: no message, no timestamp, no quotaLimits', () => {
    const t = track()
    const { message: _m, ...bare } = limitRecord(5)
    expect(() => t.apply(bare)).not.toThrow()
    expect(t.usageLimitAt).toBe(at(5))
    const { timestamp: _ts, ...noTime } = limitRecord(6)
    expect(() => t.apply(noTime)).not.toThrow()
    expect(t.usageLimitAt).toBe('')
    expect(() => t.apply(limitRecord(7, { quotaLimits: undefined, apiError: undefined, message: null }))).not.toThrow()
    expect(t.usageLimitAt).toBe(at(7))
  })
})
