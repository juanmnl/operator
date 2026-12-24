// Measures the rates an installed Claude Code applies, for the table in electron/src/main/usage.ts.
// A local stand-in for /v1/messages returns the token counts named in the prompt, and the CLI reports
// what it charges for them. Dummy key, temporary home and config: no account and no real usage.
//
//   V=2.1.357 node dev/measure-claude-rates.mjs claude-opus-5-6 'claude-opus-5-6[1m]' claude-unknown-1
//
// V: the version under ~/.local/share/claude/versions (required). PORT: default 1433. TURNS: a
// comma-separated subset of the names below (`edge` and `long` are 100,000 and 100,001 input tokens,
// either side of Haiku 5.5's long-prompt price). Prints $ per million tokens, except `longout`, which is
// the total for 150k cache reads plus 10k output. "Prompt is too long" on a 200k model: use a subset.
import http from 'node:http'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
const VERSION = process.env.V
if (!VERSION) throw new Error('Set V to an installed version, e.g. V=2.1.357')
const PORT = Number(process.env.PORT || 1433)
const BIN = join(homedir(), '.local/share/claude/versions', VERSION)
const models = process.argv.slice(2)
const N = 10_000
// name -> usage. Each is one request.
const TURNS = {
  in: { input_tokens: N }, out: { output_tokens: N }, read: { cache_read_input_tokens: N },
  w5: { cc: [N, 0] }, w1: { cc: [0, N] },
  edge: { input_tokens: 100_000 }, long: { input_tokens: 100_001 }, longread: { cache_read_input_tokens: 150_000 }, read300: { cache_read_input_tokens: 300_000 },
  longw5: { cc: [150_000, 0] }, longw1: { cc: [0, 150_000] }, longout: { cache_read_input_tokens: 150_000, output_tokens: N },
  Fin: { input_tokens: N, speed: 'fast' }, Fout: { output_tokens: N, speed: 'fast' }, Fread: { cache_read_input_tokens: N, speed: 'fast' },
  Fw5: { cc: [N, 0], speed: 'fast' }, Fw1: { cc: [0, N], speed: 'fast' },
  geo: { input_tokens: N, inference_geo: 'us' },
  oldcc: { ccOnly: N },
}
const ask = process.env.TURNS ? process.env.TURNS.split(',') : Object.keys(TURNS)
let seq = 0
const server = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => { b += c }); req.on('end', () => {
    if (!req.url.startsWith('/v1/messages')) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{}') }
    const body = JSON.parse(b || '{}')
    const users = (body.messages ?? []).filter((m) => m.role === 'user')
    const text = JSON.stringify(users.at(-1)?.content ?? '')
    const t = TURNS[/RATE:(\w+)/.exec(text)?.[1]]
    const u = t ?? {}
    const usage = {
      input_tokens: u.input_tokens ?? 0, output_tokens: u.output_tokens ?? 0, cache_read_input_tokens: u.cache_read_input_tokens ?? 0,
      cache_creation_input_tokens: u.ccOnly ?? (u.cc ? u.cc[0] + u.cc[1] : 0),
      ...(u.ccOnly ? {} : { cache_creation: { ephemeral_5m_input_tokens: u.cc?.[0] ?? 0, ephemeral_1h_input_tokens: u.cc?.[1] ?? 0 } }),
      service_tier: 'standard', speed: u.speed ?? 'standard', inference_geo: u.inference_geo ?? 'global',
    }
    const id = `msg_${++seq}`
    // The API answers with the bare model id, without the CLI's own [1m] marker.
    const model = process.env.ECHO ?? String(body.model).replace(/\[1m\]$/i, '')
    const ev = (type, d) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`)
    res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': `req_${seq}` })
    ev('message_start', { message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 0 } } })
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } })
    ev('content_block_stop', { index: 0 })
    ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage })
    ev('message_stop', {}); res.end()
  })
})
await new Promise((r) => server.listen(PORT, '127.0.0.1', r))
async function run(model) {
  const dir = mkdtempSync(join(tmpdir(), 'claude-rates-')); const cwd = join(dir, 'cwd'); mkdirSync(cwd)
  writeFileSync(join(dir, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark' }))
  const env = { HOME: dir, PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, USER: process.env.USER, SHELL: '/bin/zsh',
    CLAUDE_CONFIG_DIR: dir, ANTHROPIC_API_KEY: 'sk-ant-dummy-000000000000000000000000', ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}`,
    DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_COMPACT: '1', DISABLE_TELEMETRY: '1' }
  const args = ['--bare', '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--tools', '', '--system-prompt', 'x', ...(model === 'default' ? [] : ['--model', model])]
  const c = spawn(BIN, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const timer = setTimeout(() => c.kill('SIGKILL'), 60_000)
  const out = {}; let prev = {}, prevTotal = 0, i = 0, buf = '', err = '', init
  const send = () => { if (i < ask.length) c.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: `RATE:${ask[i]}` } }) + '\n'); else c.stdin.end() }
  c.stderr.on('data', (d) => { err += d })
  c.stdout.on('data', (d) => {
    buf += d; let k
    while ((k = buf.indexOf('\n')) >= 0) {
      const l = JSON.parse(buf.slice(0, k)); buf = buf.slice(k + 1)
      if (l.type === 'system' && l.subtype === 'init') init = l.model
      if (l.type !== 'result') continue
      const mu = l.modelUsage ?? {}; const delta = {}
      for (const [m, v] of Object.entries(mu)) { const x = v.costUSD - (prev[m]?.costUSD ?? 0); if (x) delta[m] = x }
      out[ask[i]] = { total: l.total_cost_usd - prevTotal, delta, err: l.is_error ? String(l.result).slice(0, 120) : undefined }
      prev = mu; prevTotal = l.total_cost_usd; out.keys = Object.keys(mu); i++; send()
    }
  })
  send()
  await new Promise((r) => c.on('close', r)); clearTimeout(timer)
  rmSync(dir, { recursive: true, force: true })
  return { model, init, out, err: err.slice(0, 300) }
}
const per = (o, n) => (o === undefined ? '-' : o.err ? 'ERR' : +(o.total / n * 1e6).toFixed(6))
const results = []
const q = [...models]
await Promise.all([0, 1, 2].map(async () => { while (q.length) results.push(await run(q.shift())) }))
results.sort((a, b) => models.indexOf(a.model) - models.indexOf(b.model))
const size = { edge: 100_000, long: 100_001, longread: 150_000, read300: 300_000, longw5: 150_000, longw1: 150_000 }
for (const r of results) {
  console.log(`\n${r.model}  init=${r.init} keys=${r.out.keys}${r.err ? ' stderr=' + r.err : ''}`)
  console.log('  ' + ask.map((a) => `${a}=${a === 'longout' ? r.out[a]?.total.toFixed(6) : per(r.out[a], size[a] ?? N)}`).join(' '))
  const e = Object.values(r.out).find((x) => x?.err); if (e) console.log('  first error:', e.err)
}
server.close()
