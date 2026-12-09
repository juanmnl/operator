import { describe, it, expect } from 'vitest'
import { buildArgs, mcpConfigArg, resumeIntoOf } from './launch-args'

describe('buildArgs', () => {
  it('pins a new session id', () => {
    expect(buildArgs({}, 'uuid-1')).toEqual(['--session-id', 'uuid-1'])
  })

  it('resume takes precedence over a session id', () => {
    expect(buildArgs({ resumeSessionId: 'old' }, 'uuid-1')).toEqual(['--resume', 'old'])
  })

  // Review F1: after `/clear` the lane's CLI is in another conversation; the lane keeps its key.
  it('a resume opens the conversation the CLI moved to, when one is given', () => {
    const into = '7a1c0000-0000-4000-8000-000000000002'
    expect(buildArgs({ resumeSessionId: 'old', resumeInto: into }, 'old')).toEqual(['--resume', into])
    expect(resumeIntoOf({ resumeSessionId: 'old', resumeInto: into })).toBe(into)
    // Not without a resume, not the key itself, not something that is not a session id.
    expect(resumeIntoOf({ resumeInto: into })).toBeUndefined()
    expect(buildArgs({ resumeInto: into }, 'uuid-1')).toEqual(['--session-id', 'uuid-1'])
    expect(resumeIntoOf({ resumeSessionId: into, resumeInto: into })).toBeUndefined()
    expect(resumeIntoOf({ resumeSessionId: 'old', resumeInto: '--dangerously-skip-permissions' })).toBeUndefined()
  })

  it('omits permission flag for default mode', () => {
    expect(buildArgs({ permissionMode: 'default' }, 'u')).toEqual(['--session-id', 'u'])
  })

  it('maps bypassPermissions to the skip flag', () => {
    expect(buildArgs({ permissionMode: 'bypassPermissions' }, 'u')).toEqual([
      '--session-id', 'u', '--dangerously-skip-permissions',
    ])
  })

  it('passes other permission modes through', () => {
    expect(buildArgs({ permissionMode: 'plan' }, 'u')).toEqual([
      '--session-id', 'u', '--permission-mode', 'plan',
    ])
  })

  it('splits allowedTools on whitespace and drops empties', () => {
    expect(buildArgs({ allowedTools: 'Read  Edit\tBash' }, 'u')).toEqual([
      '--session-id', 'u', '--allowedTools', 'Read', 'Edit', 'Bash',
    ])
  })

  it('appends a trimmed initial prompt, ignoring whitespace-only', () => {
    expect(buildArgs({ initialPrompt: '  hi  ' }, 'u')).toEqual(['--session-id', 'u', '--', 'hi'])
    expect(buildArgs({ initialPrompt: '   ' }, 'u')).toEqual(['--session-id', 'u'])
  })

  // Security audit 2026-10-01, H3: a dispatched task is the prompt, and a task that looks like an
  // option was parsed as one. `--` ends the options, so it is always the prompt's own token.
  it('ends the options with -- before the prompt, so a task cannot become a flag', () => {
    for (const task of ['--dangerously-skip-permissions', '--mcp-config={"mcpServers":{}}', '-p', '--', 'doctor']) {
      const args = buildArgs({ permissionMode: 'default', initialPrompt: task }, 'u')
      expect(args.slice(-2), task).toEqual(['--', task])
      expect(args.filter((a) => a === '--dangerously-skip-permissions').length, task)
        .toBe(task === '--dangerously-skip-permissions' ? 1 : 0)
    }
  })

  // A LANE'S EFFORT IS A FLAG, not a global settings write. Before this, `buildArgs` never emitted
  // `--effort` at all and the launch path put the level into `~/.claude/settings.json` instead —
  // one app-wide file for a per-lane choice, so six lanes at six efforts were last-write-wins.
  it('emits --effort when the launch resolves one', () => {
    expect(buildArgs({ effort: 'xhigh' }, 'u')).toEqual(['--session-id', 'u', '--effort', 'xhigh'])
  })

  it('omits --effort when nothing resolved one', () => {
    expect(buildArgs({}, 'u')).toEqual(['--session-id', 'u'])
  })

  // `max` is valid for the FLAG and invalid in settings.json's enum, which is exactly why the
  // effort travels this way — nothing clamps it here.
  it('passes max through untouched', () => {
    expect(buildArgs({ effort: 'max' }, 'u')).toEqual(['--session-id', 'u', '--effort', 'max'])
  })

  it('composes every option in order', () => {
    expect(buildArgs({ model: 'opus', effort: 'medium', permissionMode: 'plan', initialPrompt: 'go' }, 'u')).toEqual([
      '--session-id', 'u', '--permission-mode', 'plan', '--model', 'opus', '--effort', 'medium', '--', 'go',
    ])
  })
})

describe('mcpConfigArg — the client half of the artifact plane', () => {
  // The whole bug: this flag was never built, so `operator__report` was in no lane's tool list
  // from the day the Electron shell shipped. 0 of 13 live lanes had it; 0 calls in any transcript.
  it('names the operator server, pointed at the binary running us', () => {
    expect(JSON.parse(mcpConfigArg('/Applications/Operator.app/Contents/MacOS/Operator')))
      .toEqual({
        mcpServers: {
          operator: { command: '/Applications/Operator.app/Contents/MacOS/Operator', args: ['--mcp-serve'] },
        },
      })
  })

  // In dev `process.execPath` is the `electron` binary, which opens an empty shell and answers
  // nothing unless it is given the app directory first. Getting this wrong fails silently — the
  // lane launches fine and simply has no tool.
  it('passes the app path first in DEV, where execPath is electron itself', () => {
    const cfg = JSON.parse(mcpConfigArg('/repo/node_modules/.bin/electron', '/repo/electron'))
    expect(cfg.mcpServers.operator.args).toEqual(['/repo/electron', '--mcp-serve'])
  })

  it('runs the server bundle as plain Node when one is given', () => {
    const cfg = JSON.parse(mcpConfigArg('/x/Operator', undefined, '/x/app.asar/out/main/mcp-serve.cjs'))
    expect(cfg.mcpServers.operator).toEqual({
      command: '/x/Operator',
      // `--mcp-serve` is kept: port-alloc and dev-servers recognise the helper by it.
      args: ['/x/app.asar/out/main/mcp-serve.cjs', '--mcp-serve'],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    })
  })

  it('is valid JSON on one line — it is passed inline as a CLI argument', () => {
    const s = mcpConfigArg('/x/Operator')
    expect(s.includes('\n')).toBe(false)
    expect(() => JSON.parse(s)).not.toThrow()
  })
})

// REMOTE CONTROL'S NAME — what the Claude phone app lists a session as. The flag only NAMES the
// session; the settings file is what turns the bridge on (see `buildSessionSettings`).
describe('buildArgs — remote control', () => {
  it('adds the flag with the name when one is given', () => {
    expect(buildArgs({ remoteControlName: 'operator · operator' }))
      .toEqual(['--remote-control', 'operator · operator'])
  })

  it('adds nothing at all for a lane with remote control off', () => {
    expect(buildArgs({})).toEqual([])
    expect(buildArgs({ remoteControlName: '' })).toEqual([])
    expect(buildArgs({ remoteControlName: '   ' })).toEqual([])
  })

  // THE ORDERING HAZARD. `--remote-control [name]` takes an OPTIONAL argument, so if it were ever
  // the last flag before the positional prompt it would swallow the prompt as its name: the lane
  // would start with no instruction and the phone would list it under the first line of a task.
  it('puts the name before the prompt, so the prompt is never swallowed', () => {
    const args = buildArgs({ remoteControlName: 'proj · operator', initialPrompt: 'do the thing' })
    expect(args).toEqual(['--remote-control', 'proj · operator', '--', 'do the thing'])
    expect(args.indexOf('--remote-control')).toBeLessThan(args.indexOf('do the thing'))
    // The token straight after the flag is its name and not the prompt.
    expect(args[args.indexOf('--remote-control') + 1]).toBe('proj · operator')
  })

  it('coexists with the flags a real launch carries', () => {
    const args = buildArgs(
      { model: 'fable', effort: 'medium', remoteControlName: 'proj · operator', initialPrompt: 'go' },
      'aaaa-bbbb',
    )
    expect(args).toEqual([
      '--session-id', 'aaaa-bbbb', '--model', 'fable', '--effort', 'medium',
      '--remote-control', 'proj · operator', '--', 'go',
    ])
  })

  it('trims a padded name rather than passing whitespace to the phone', () => {
    expect(buildArgs({ remoteControlName: '  proj · operator  ' }))
      .toEqual(['--remote-control', 'proj · operator'])
  })
})
