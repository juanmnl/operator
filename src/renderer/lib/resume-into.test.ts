// Review F1 (2026-12-08): after `/clear` or `/resume` the lane's CLI is in another conversation.
// Every path that resumes a lane must open that one, and keep the launch id as the lane's key.
// The view's wiring is checked at the source, as held-visible.test.ts does.
import { describe, it, expect } from 'vitest'

const view = (import.meta.glob('../views/DashboardView.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)['../views/DashboardView.tsx']
const body = (name: string, len = 4000) => {
  const at = view.indexOf(`const ${name} = `)
  expect(at, name).toBeGreaterThan(-1)
  return view.slice(at, at + len)
}

describe('every resume opens the conversation the CLI was in', () => {
  it('suspend records it on the tab, beside the key', () => {
    const s = body('suspendLane')
    expect(s).toMatch(/const resumeInto = resumeIntoOf\(terminalId\)/)
    expect(s).toMatch(/resumeSessionId: claudeSessionId,\s*resumeInto,/)
  })

  it('wake checks and opens it', () => {
    const s = body('resumeSuspended', 6000)
    expect(s).toMatch(/hasConversation\(tab\.resumeInto \?\? tab\.resumeSessionId/)
    expect(s).toMatch(/spawnInPlace\(tab, tab\.resumeSessionId, \{[^}]*resumeInto: tab\.resumeInto/)
  })

  it('restart opens it, from the live session or the saved row', () => {
    const s = body('handleRestartLane')
    expect(s).toMatch(/resumeIntoOf\(terminalId\) : savedRow\?\.resumeInto/)
    expect(s).toMatch(/spawnInPlace\(tab, claudeSessionId, \{ effort, resumeInto \}\)/)
  })

  it('spawnInPlace sends it to main, which keeps the key', () => {
    expect(body('spawnInPlace')).toMatch(/laneKey: tab\.key, \.\.\.\(opts\.resumeInto \? \{ resumeInto: opts\.resumeInto \} : \{\}\)/)
  })

  it('the saved row carries it, and the row resume and a re-dispatch of a suspended lane open it', () => {
    expect(view).toMatch(/resumeInto: hook \? hook\.resumeId : /)
    expect(view).toMatch(/hasConversation\(saved\.resumeInto \?\? saved\.claudeSessionId/)
    expect(view).toMatch(/launchOptions\.resumeInto = saved\.resumeInto/)
    expect(view).toMatch(/launchOptions\.resumeInto = opts\.resume\.resumeInto/)
    expect(view).toMatch(/claudeSessionId: suspended\.claudeSessionId!, resumeInto: suspended\.resumeInto/)
  })
})

describe('a woken or restarted lane keeps its session id in its saved row', () => {
  // 2026-12-17: mantel Code's row was written with `claudeSessionId: null` the moment it was woken,
  // since the tab's resume id is cleared at the respawn and its session arrives with the tailer's
  // first update. Both in-place respawns resume the same conversation under the same key.
  it('falls back to the row it had', () => {
    expect(view).toMatch(/claudeSessionId: hook\?\.id \?\? t\.resumeSessionId \?\? prev\.find\(\(sv\) => sv\.key === t\.key\)\?\.claudeSessionId,/)
  })
  it('both in-place respawns resume the key\'s conversation', () => {
    expect(view.match(/spawnInPlace\(tab, [^)]*\)/g)?.map((m) => m.split(',')[1].trim())).toEqual(['claudeSessionId', 'tab.resumeSessionId'])
  })
})
