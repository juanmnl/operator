// Token usage and insights, aggregated from every Claude Code transcript on disk. Ported from
// `src-tauri/src/usage.rs`.
//
// The source is `~/.claude/projects/<slug>/*.jsonl` — the same files the tailer follows, read
// whole rather than followed — plus each session's subagent transcripts under
// `<slug>/<session>/subagents/**/*.jsonl`, which are the only record of what subagents spent.
// That is thousands of files, so each file's parse is kept until its size or mtime changes, the
// merged result is cached for 30s, and the aggregation is a single pass.
import { open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, join, basename } from 'node:path'
import { lineChunks, LINE_MAX_BYTES } from './line-chunks'
import type { UsageStats, UsageInsights, TuningData, EffortUsage } from '../../../src/shared/types'

/** $/1M tokens. Cache writes are not listed: they are 1.25x input (5 minutes) and 2x input (1 hour)
 *  on every row, fast and long-prompt tiers included. Cache reads are listed because their share of
 *  the input rate differs by model. */
interface Rates { input: number; output: number; cacheRead: number }
interface ModelRates extends Rates {
  /** Fast mode (`usage.speed === 'fast'`). Absent: the flag does not change the price. */
  fast?: Rates
  /** The whole request bills at these rates when its prompt (input + cache read + cache write)
   *  exceeds 100,000 tokens. */
  longPrompt?: Rates
}
const usd = (input: number, output: number, cacheRead: number): Rates => ({ input, output, cacheRead })

const FABLE_5_2: ModelRates = { ...usd(8, 40, 0.2), fast: usd(16, 80, 0.4) }
const OPUS_5_6: ModelRates = { ...usd(4, 20, 0.2), fast: usd(8, 40, 0.4) }
const OPUS_5: ModelRates = { ...usd(5, 25, 0.5), fast: usd(10, 50, 1) }
const OPUS_4_7: ModelRates = { ...usd(5, 25, 0.5), fast: usd(30, 150, 3) }
const SONNET_5_6: ModelRates = usd(2, 10, 0.1)
const SONNET_4: ModelRates = usd(3, 15, 0.3)
const HAIKU_5_5: ModelRates = { ...usd(0.1, 0.5, 0.01), longPrompt: usd(0.5, 2.5, 0.05) }

/** Rates by base model id (see `baseModelId`).
 *
 *  SOURCE: Claude Code 2.1.357, 2026-12-24. Its code is compiled and its price catalog cannot be read
 *  as text, so the binary was run against a local stand-in for the API that returned known token
 *  counts, and the rates are what it charged for them. How to repeat it, and each number's origin:
 *  `dev/results/usage-rates-2026-12-24.md`. The one exception is Opus 4.0 and 4.1 (15/75), read from
 *  the 2.1.300 catalog: 2.1.357 sends requests for them to Opus 5.6.
 *
 *  THE ID MUST MATCH A ROW. A new point release used to fall through to its family's oldest price,
 *  and that is how Opus 5.6 was charged as Opus 5 and Fable 5.2 as Fable 5. */
const RATES = new Map<string, ModelRates>(Object.entries({
  'claude-fable-5-2': FABLE_5_2, 'claude-mythos-5-2': FABLE_5_2,
  'claude-fable-5-1': usd(10, 50, 0.25), 'claude-mythos-5-1': usd(10, 50, 0.25),
  'claude-fable-5': usd(10, 50, 1), 'claude-mythos-5': usd(10, 50, 1),
  'claude-opus-5-6': OPUS_5_6, 'claude-opus-5-5': OPUS_5_6,
  'claude-opus-5': OPUS_5, 'claude-opus-4-8': OPUS_5,
  'claude-opus-4-7': OPUS_4_7, 'claude-opus-4-6': OPUS_4_7,
  'claude-opus-4-5': usd(5, 25, 0.5),
  'claude-opus-4-1': usd(15, 75, 1.5), 'claude-opus-4-0': usd(15, 75, 1.5), 'claude-opus-4': usd(15, 75, 1.5),
  'claude-sonnet-5-6': SONNET_5_6, 'claude-sonnet-5-5': SONNET_5_6,
  'claude-sonnet-5': usd(2, 10, 0.2),
  'claude-sonnet-4-6': SONNET_4, 'claude-sonnet-4-5': SONNET_4, 'claude-sonnet-4-0': SONNET_4, 'claude-sonnet-4': SONNET_4,
  'claude-3-7-sonnet': SONNET_4, 'claude-3-5-sonnet': SONNET_4,
  'claude-haiku-5-5': HAIKU_5_5,
  'claude-haiku-4-5': usd(1, 5, 0.1),
  'claude-3-5-haiku': usd(0.8, 4, 0.08),
  // The aliases, as 2.1.357 resolves them. Transcripts carry full ids.
  fable: FABLE_5_2, opus: OPUS_5_6, sonnet: SONNET_5_6, haiku: HAIKU_5_5,
}))

/** What an id with no row is charged: the standard rate of Opus 5.6, its fast mode ignored. Claude
 *  Code 2.1.357 does the same and marks the total as holding an unknown price. Not zero, which reads
 *  as free, and not a guess from the family name. `priceKnown` lets the page say it is an estimate. */
const UNKNOWN_MODEL: ModelRates = usd(4, 20, 0.2)

/** `us.anthropic.claude-opus-5-20260101-v1:0`, `claude-opus-5@20260101` and `claude-opus-5[1m]` are
 *  all `claude-opus-5`. The version is part of the id and stays: `claude-opus-5-6` is another model.
 *  So are Vertex's `-v2@20241022` and a version written with a dot (`anthropic/claude-opus-4.6`).
 *  No model has a separate price for the 1M context window. */
const baseModelId = (model: string) => model.toLowerCase()
  .replace(/\[1m\]$/, '')
  .replace(/^.*(?=claude-)/, '')
  .replace(/-v\d+(:\d+)?$/, '')
  .replace(/([-@]\d{8}|-latest)$/, '')
  .replace(/-v\d+$/, '')
  .replace(/(\d)\.(?=\d)/g, '$1-')

const priceKnown = (model: string) => RATES.has(baseModelId(model))

function rates(model: string, fast: boolean, promptTokens: number): Rates {
  const m = RATES.get(baseModelId(model)) ?? UNKNOWN_MODEL
  if (fast && m.fast) return m.fast
  if (promptTokens > 100_000 && m.longPrompt) return m.longPrompt
  return m
}

/** Claude Code 2.1.300 writes each API request's system prompt, tools and parameters into the
 *  transcript as `api-request`, `api-request-shape` and `api-request-blob` records — about half
 *  of a recent file's bytes, and nothing this app reads. Each starts with its own type, so a
 *  string test drops them before `JSON.parse` pays for them. The three types are matched exactly:
 *  a future `api-request-*` type may carry something worth reading, and must reach the parser.
 *  Shared with the tailer. */
const API_REQUEST_PREFIXES = ['{"type":"api-request"', '{"type":"api-request-shape"', '{"type":"api-request-blob"']
export const isApiRequestLine = (line: string) => API_REQUEST_PREFIXES.some((p) => line.startsWith(p))

/** Named `UsageRecord`, not `Record` — a local `Record` shadows TypeScript's built-in
 *  `Record<K, V>` utility type, and the errors it produces point at the USES, not the cause. */
interface UsageRecord {
  day: string; model: string; slug: string; session: string
  tsMs: number; durationMs: number
  /** `sidechain` is the record's own `isSidechain`: true on every record in a subagent transcript,
   *  and on the sidechain turns older Claude Code versions wrote into the parent file. */
  context: number; sidechain: boolean; skill?: string
  /** Effort as the TRANSCRIPT reports it — a top-level sibling of `timestamp`, present on 100%
   *  of assistant records (measured: 68,972 of 69,022 across 300 real transcripts, values
   *  `high` / `medium` / `low`). This is the RUNNING value, so it catches a mid-session
   *  `/effort` that the roster's launch pin cannot. */
  effort?: string
  /** `usage.speed === 'fast'`: fast mode, which has its own rates on some models. See `RATES`. */
  fast: boolean
  input: number; output: number; cacheRead: number; cache5m: number; cache1h: number
  /** `${message.id}:${requestId}`, the de-duplication key. Absent when the message has no id. */
  key?: string
}

/** Cache-write is billed ABOVE the input rate (1.25× for 5-minute, 2× for 1-hour); cache-read is
 *  its own rate from the table, not a multiplier applied here. Flattening any of it to one number
 *  would misreport this app's usage badly — a long agent session is mostly cache traffic.
 *  Nothing is rounded here; the page rounds what it prints. */
function cost(u: UsageRecord): number {
  const p = rates(u.model, u.fast, u.context)
  return (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead
    + u.cache5m * p.input * 1.25 + u.cache1h * p.input * 2) / 1e6
}
const tokensOf = (r: UsageRecord) => r.input + r.output + r.cacheRead + r.cache5m + r.cache1h

interface Loaded {
  recs: UsageRecord[]; compactions: CompactionRecord[]
  /** Transcript files, and folders of them, that exist and could not be read. Their usage is missing
   *  from `recs`, and the page says so. */
  unreadable: number
}
let cache: ({ at: number } & Loaded) | null = null
const CACHE_TTL_MS = 30_000

/** Each transcript's parse, kept for the life of the app and reused while the file's size and
 *  mtime are unchanged. A finished session or subagent file never changes again, so after the
 *  first scan only the files being written are read. */
interface ParsedFile { size: number; mtimeMs: number; recs: UsageRecord[]; compactions: CompactionRecord[] }
let parsed = new Map<string, ParsedFile>()
/** The scan in progress, if there is one. See `load`. */
let running: Promise<Loaded> | null = null

/** Drop the cache. For tests, which write transcripts into a sandbox between calls and would
 *  otherwise read the previous test's answer for 30 seconds. A scan in progress still answers the
 *  calls that are waiting for it, but the next call starts its own, and the older scan writes to
 *  neither cache. */
export function resetUsageCache(): void { cache = null; running = null; parsed = new Map() }

/** Add `r` to `list` unless a record with its key is already there.
 *
 *  A message is re-emitted as a turn streams, so the same (id, requestId) appears many times;
 *  without this the totals are several times the truth. The copies are not identical in subagent
 *  transcripts: `output_tokens` grows with each emission (first-seen sums to 13% of the final
 *  output), so the copy with the LARGER output keeps its usage. The stored record's identity
 *  (session, sidechain flag, timestamp) stays, so a fork's replay of a parent turn, which has the
 *  same usage, remains the parent's turn. Records are never mutated: they live in `parsed`. */
function keep(list: UsageRecord[], index: Map<string, number>, r: UsageRecord): void {
  if (!r.key) { list.push(r); return }
  const i = index.get(r.key)
  if (i === undefined) { index.set(r.key, list.length); list.push(r); return }
  const s = list[i]
  if (r.output > s.output) {
    list[i] = { ...s, input: r.input, output: r.output, cacheRead: r.cacheRead, cache5m: r.cache5m, cache1h: r.cache1h, context: r.context, fast: r.fast }
  }
}

/** A file or folder that is gone (a session deleted during the scan, a session with no subagents) is
 *  not one that could not be read. */
const isGone = (e: unknown) => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException)?.code ?? '')

interface TranscriptFile { path: string; slug: string; session: string; subagent: boolean }

/** Every `.jsonl` under a session's `subagents/` directory, at any depth: `agent-<id>.jsonl`
 *  directly, and workflow agents under `workflows/<id>/`. Returns how many folders could not be
 *  read. */
async function subagentFiles(dir: string, slug: string, session: string, out: TranscriptFile[]): Promise<number> {
  let entries
  try { entries = await readdir(dir, { withFileTypes: true }) } catch (e) { return isGone(e) ? 0 : 1 }
  let unreadable = 0
  for (const e of entries) {
    const path = join(dir, e.name)
    if (e.isDirectory()) unreadable += await subagentFiles(path, slug, session, out)
    else if (extname(e.name) === '.jsonl') out.push({ path, slug, session, subagent: true })
  }
  return unreadable
}

/** Every transcript's records, whatever range the caller wants: `computeUsage`, `computeInsights`
 *  and `computeTuning` each apply their own cutoff to the result.
 *
 *  ONE SCAN AT A TIME. A call made during a scan waits for that scan, so it gets complete data.
 *  What was written to a file after the scan read it is missing until the next scan, as it is for a
 *  call answered from the 30 s cache. No caller can ask for a newer scan than the one running. If
 *  the scan fails, every waiting call fails with it, and the next call starts a new one. */
async function load(): Promise<Loaded> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache
  if (running) return running
  const own = scan().finally(() => { if (running === own) running = null })
  running = own
  return own
}

async function scan(): Promise<Loaded> {
  // Replaced by `resetUsageCache`, so a scan that began before a reset can tell.
  const known = parsed
  const projectsDir = join(homedir(), '.claude', 'projects')

  let dirs
  try { dirs = await readdir(projectsDir, { withFileTypes: true }) } catch (e) { return { recs: [], compactions: [], unreadable: isGone(e) ? 0 : 1 } }
  let unreadable = 0
  const files: TranscriptFile[] = []
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue
    const slug = dir.name
    let entries
    try { entries = await readdir(join(projectsDir, slug), { withFileTypes: true }) } catch (e) { if (!isGone(e)) unreadable++; continue }
    // Parent transcripts first, so that on an equal-usage repeat (a fork replaying its parent's
    // turns) the parent's copy is the one kept.
    for (const e of entries) {
      if (extname(e.name) === '.jsonl') files.push({ path: join(projectsDir, slug, e.name), slug, session: basename(e.name, '.jsonl'), subagent: false })
    }
    // Only `<session>/subagents/` is walked; a session directory also holds tool-result folders
    // and other files that are not transcripts. Subagent records belong to the parent session.
    for (const e of entries) {
      if (e.isDirectory()) unreadable += await subagentFiles(join(projectsDir, slug, e.name, 'subagents'), slug, e.name, files)
    }
  }

  const out: UsageRecord[] = []
  const compactions: CompactionRecord[] = []
  // ONE index across parent and subagent files, so a turn that appears in both counts once.
  const index = new Map<string, number>()
  const live = new Set<string>()
  for (const f of files) {
    let st
    try { st = await stat(f.path) } catch (e) { if (!isGone(e)) unreadable++; continue }
    // A folder can have any name, and a link can lead to one.
    if (st.isDirectory()) continue
    live.add(f.path)
    let p = known.get(f.path)
    if (!p || p.size !== st.size || p.mtimeMs !== st.mtimeMs) {
      // One file that cannot be read costs only its own records, and is counted.
      try { p = await readTranscript(f) } catch (e) { if (!isGone(e)) unreadable++; continue }
      known.set(f.path, p)
    }
    for (const r of p.recs) keep(out, index, r)
    compactions.push(...p.compactions)
  }
  // A deleted transcript must not keep its parse alive for the rest of the run.
  for (const path of known.keys()) if (!live.has(path)) known.delete(path)

  const loaded = { at: Date.now(), recs: out, compactions, unreadable }
  if (parsed === known) cache = loaded
  return loaded
}

/** Only usage records and compaction boundaries are read. Every other line is skipped on its bytes,
 *  before it is decoded and parsed, which is most of the cost of a scan. */
const USAGE_BYTES = Buffer.from('"usage"'), COMPACT_BYTES = Buffer.from('compact_boundary')
const mayCount = (line: Buffer) => line.includes(USAGE_BYTES) || line.includes(COMPACT_BYTES)

/** One transcript, read in chunks (`lineChunks`). It used to be read into one string, which throws on
 *  a file over about 512 MB, and the error was dropped: four sessions were missing from the totals
 *  (dev/results/usage-large-transcripts-2026-12-24.md).
 *
 *  Each chunk is a separate read, so the main process can do other work between chunks.
 *
 *  Reads up to the size the file had when the read began. If the file changed in the meantime it is
 *  read once more, because it may have been rewritten and the records read may be half old and half
 *  new. A file that only grew is read again too: the two cannot be told apart by size and time. Once
 *  only, since a running lane may append during every read. What the second read misses changes the
 *  modification time, so the next load reads the file again. A file replaced by renaming another
 *  over it needs nothing here: the handle keeps reading the old one to its end. */
async function readTranscript(f: TranscriptFile): Promise<ParsedFile> {
  const fh = await open(f.path, 'r')
  try {
    for (let again = false; ; again = true) {
      const { size, mtimeMs } = await fh.stat()
      const p = transcriptParser(f)
      let offset = 0
      for await (const { buf, lastNl, end } of lineChunks(fh, 0, size)) {
        for (let start = 0; start <= lastNl;) {
          const nl = buf.indexOf(0x0a, start)
          if (mayCount(buf.subarray(start, nl))) p.line(buf.toString('utf8', start, nl))
          start = nl + 1
        }
        offset = end
      }
      // The last line may have no newline. A complete record counts; half of one does not parse, and
      // is read with the rest of it on a later load.
      const rest = size - offset
      if (rest > 0 && rest <= LINE_MAX_BYTES) {
        const { buffer, bytesRead } = await fh.read(Buffer.allocUnsafe(rest), 0, rest, offset)
        if (mayCount(buffer.subarray(0, bytesRead))) p.line(buffer.toString('utf8', 0, bytesRead))
      }
      const now = again ? null : await fh.stat()
      if (!now || (now.size === size && now.mtimeMs === mtimeMs)) return { size, mtimeMs, recs: p.recs, compactions: p.compactions }
    }
  } finally {
    await fh.close().catch(() => {})
  }
}

/** Collects one transcript's usage records (already de-duplicated within the file) and compaction
 *  boundaries, a line at a time. */
function transcriptParser(f: TranscriptFile): { line: (line: string) => void; recs: UsageRecord[]; compactions: CompactionRecord[] } {
  const { slug, session } = f
  const recs: UsageRecord[] = []
  const index = new Map<string, number>()
  const compactions: CompactionRecord[] = []
  const line = (line: string): void => {
    if (!line || isApiRequestLine(line)) return
    let obj: RawLine
    try { obj = JSON.parse(line) } catch { return }
    // COMPACTION BOUNDARIES ride the same pass. They carry no `usage`, so the guard below
    // would drop them — and a second walk over every transcript to find them would double
    // the cost of the most expensive thing this module does.
    if (obj.type === 'system' && obj.subtype === 'compact_boundary') {
      // A subagent compacting its own context is not the lane compacting. None of the subagent
      // transcripts on disk had one on 2026-10-14.
      if (f.subagent) return
      const cm = obj.compactMetadata
      const cts = typeof obj.timestamp === 'string' ? obj.timestamp : ''
      compactions.push({
        day: cts.slice(0, 10), slug, session,
        tsMs: cts ? Date.parse(cts) || 0 : 0,
        preTokens: typeof cm?.preTokens === 'number' ? cm.preTokens : 0,
        postTokens: typeof cm?.postTokens === 'number' ? cm.postTokens : 0,
      })
      return
    }
    const msg = obj.message
    const usage = msg?.usage
    if (!msg || !usage) return
    const model = typeof msg.model === 'string' ? msg.model : ''
    if (!model || model === '<synthetic>') return
    const g = (o: Record<string, unknown> | undefined, k: string) => (typeof o?.[k] === 'number' ? (o[k] as number) : 0)
    const ccTotal = g(usage, 'cache_creation_input_tokens')
    const cc = usage.cache_creation as Record<string, unknown> | undefined
    // The 5m/1h split only exists on newer records; older ones carry a single total, which
    // is billed at the 5-minute rate rather than dropped.
    const [cache5m, cache1h] = cc && (cc.ephemeral_5m_input_tokens !== undefined || cc.ephemeral_1h_input_tokens !== undefined)
      ? [g(cc, 'ephemeral_5m_input_tokens'), g(cc, 'ephemeral_1h_input_tokens')]
      : [ccTotal, 0]
    const ts = typeof obj.timestamp === 'string' ? obj.timestamp : ''
    const input = g(usage, 'input_tokens')
    const cacheRead = g(usage, 'cache_read_input_tokens')
    keep(recs, index, {
      day: ts.slice(0, 10),
      model, slug, session,
      tsMs: ts ? Date.parse(ts) || 0 : 0,
      durationMs: typeof obj.durationMs === 'number' ? obj.durationMs : 0,
      context: input + cacheRead + cache5m + cache1h,
      sidechain: obj.isSidechain === true,
      // Claude Code persists the API's own `usage.speed` verbatim; anything but the literal
      // 'fast' (including the `null` that `<synthetic>` rows carry) is the standard rate.
      fast: usage.speed === 'fast',
      skill: typeof obj.attributionSkill === 'string' && obj.attributionSkill ? obj.attributionSkill : undefined,
      effort: typeof obj.effort === 'string' && obj.effort ? obj.effort : undefined,
      input, output: g(usage, 'output_tokens'), cacheRead, cache5m, cache1h,
      key: typeof msg.id === 'string' ? `${msg.id}:${typeof obj.requestId === 'string' ? obj.requestId : ''}` : undefined,
    })
  }
  return { line, recs, compactions }
}

/** Back-compat for the two existing callers, which only ever wanted the usage records. */
async function loadRecords(): Promise<UsageRecord[]> {
  return (await load()).recs
}

interface RawLine {
  message?: { usage?: Record<string, unknown>; model?: unknown; id?: unknown }
  requestId?: unknown; timestamp?: unknown; durationMs?: unknown
  isSidechain?: unknown; attributionSkill?: unknown; effort?: unknown
  type?: unknown; subtype?: unknown
  compactMetadata?: { preTokens?: unknown; postTokens?: unknown }
}

/** One compaction, as the transcript records it.
 *
 *  The record is written when the compaction has FINISHED — it carries `durationMs`, `preTokens`
 *  and `postTokens` — so it closes a compaction rather than opening one. `postTokens` is the
 *  context the model must read again on the next turn, which is the cost this page reports;
 *  `preTokens - postTokens` is what was thrown away. */
interface CompactionRecord {
  day: string; slug: string; session: string; tsMs: number
  preTokens: number; postTokens: number
}

/** Claude Code slugifies a cwd into the directory name; turn it back into something readable. */
const projectName = (slug: string) => slug.replace(/^-/, '').split('-').pop() || slug

const cutoffFor = (days: number) => {
  if (days <= 0) return { cutoffDay: '', since: undefined as string | undefined }
  const iso = new Date(Date.now() - days * 86_400_000).toISOString()
  return { cutoffDay: iso.slice(0, 10), since: iso }
}

export async function computeUsage(days: number): Promise<UsageStats> {
  const generatedAt = new Date().toISOString()
  const { cutoffDay, since } = cutoffFor(days)
  const recs = await loadRecords()

  interface Acc { input: number; output: number; cacheWrite: number; cacheRead: number; cost: number; messages: number }
  const mk = (): Acc => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, cost: 0, messages: 0 })
  const byModel = new Map<string, Acc>()
  const byProject = new Map<string, Acc>()
  const byDay = new Map<string, { cost: number; tokens: number }>()
  let totalCost = 0, totalTokens = 0, apiMs = 0
  let minTs = Number.MAX_SAFE_INTEGER, maxTs = Number.MIN_SAFE_INTEGER

  for (const r of recs) {
    if (cutoffDay && r.day && r.day < cutoffDay) continue
    const c = cost(r), t = tokensOf(r), cacheWrite = r.cache5m + r.cache1h
    totalCost += c; totalTokens += t; apiMs += Math.max(0, r.durationMs)
    if (r.tsMs > 0) { minTs = Math.min(minTs, r.tsMs); maxTs = Math.max(maxTs, r.tsMs) }

    for (const [map, key] of [[byModel, r.model], [byProject, r.slug]] as const) {
      let a = map.get(key)
      if (!a) { a = mk(); map.set(key, a) }
      a.input += r.input; a.output += r.output; a.cacheWrite += cacheWrite; a.cacheRead += r.cacheRead; a.cost += c; a.messages += 1
    }
    const dayKey = r.day || generatedAt.slice(0, 10)
    const d = byDay.get(dayKey) ?? { cost: 0, tokens: 0 }
    d.cost += c; d.tokens += t
    byDay.set(dayKey, d)
  }

  return {
    totalCost, totalTokens, apiMs,
    // Wall time is the SPAN, not the sum: sessions overlap, and adding their durations would
    // report more hours than the day contains.
    wallMs: maxTs > minTs ? maxTs - minTs : 0,
    byModel: [...byModel].map(([model, a]) => ({
      model, inputTokens: a.input, outputTokens: a.output,
      cacheWriteTokens: a.cacheWrite, cacheReadTokens: a.cacheRead, cost: a.cost, messages: a.messages,
      priceKnown: priceKnown(model),
    })).sort((a, b) => b.cost - a.cost),
    byProject: [...byProject].map(([slug, a]) => ({
      slug, name: projectName(slug), cost: a.cost,
      tokens: a.input + a.output + a.cacheRead + a.cacheWrite, messages: a.messages,
    })).sort((a, b) => b.cost - a.cost),
    byDay: [...byDay].map(([date, v]) => ({ date, cost: v.cost, tokens: v.tokens })).sort((a, b) => a.date.localeCompare(b.date)),
    since, generatedAt,
  }
}

export async function computeInsights(days: number): Promise<UsageInsights> {
  const generatedAt = new Date().toISOString()
  const { cutoffDay, since } = cutoffFor(days)
  const recs = await loadRecords()

  let total = 0, highContext = 0
  const bySession = new Map<string, { tokens: number; sidechain: boolean; min: number; max: number }>()
  const bySkill = new Map<string, number>()

  for (const r of recs) {
    if (cutoffDay && r.day && r.day < cutoffDay) continue
    const t = tokensOf(r)
    total += t
    if (r.context > 150_000) highContext += t
    const e = bySession.get(r.session) ?? { tokens: 0, sidechain: false, min: Number.MAX_SAFE_INTEGER, max: Number.MIN_SAFE_INTEGER }
    e.tokens += t
    e.sidechain = e.sidechain || r.sidechain
    if (r.tsMs > 0) { e.min = Math.min(e.min, r.tsMs); e.max = Math.max(e.max, r.tsMs) }
    bySession.set(r.session, e)
    if (r.skill) bySkill.set(r.skill, (bySkill.get(r.skill) ?? 0) + t)
  }

  const pct = (x: number) => (total > 0 ? (x / total) * 100 : 0)
  const sessions = [...bySession.values()]
  return {
    totalTokens: total,
    highContextPct: pct(highContext),
    // Attributed per SESSION, not per record: a session that used a subagent has all of its
    // tokens counted, because the question is "how much of my work involves delegation".
    subagentPct: pct(sessions.filter((s) => s.sidechain).reduce((n, s) => n + s.tokens, 0)),
    longSessionPct: pct(sessions.filter((s) => s.min !== Number.MAX_SAFE_INTEGER && s.max - s.min >= 8 * 3_600_000).reduce((n, s) => n + s.tokens, 0)),
    skills: [...bySkill].map(([name, t]) => ({ name, pct: pct(t) })).sort((a, b) => b.pct - a.pct).slice(0, 8),
    since, generatedAt,
  }
}

// ── Tuning ───────────────────────────────────────────────────────────────────────────────────

/** The p-th percentile of a sorted array, nearest-rank. Returns 0 for an empty set rather than
 *  NaN — a lane with no tool calls has no p90, and NaN renders as a number that is not one. */
export function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[i]
}

/** Median of an UNSORTED array. Copies before sorting — the caller accumulates in record order
 *  and other stats still read that order. */
export function median(values: readonly number[]): number {
  if (!values.length) return 0
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2)
}

/** Everything the Tuning page reads, from one pass over the window.
 *
 *  ONE CALL rather than four, because the page renders as a whole: four round trips over a 30-day
 *  window would let the lane table, the project split and the tool stats each paint a different
 *  window as transcripts landed between them.
 *
 *  `toolOutput` is injected by the caller rather than read here — it comes from `chat.db`, which
 *  this module deliberately knows nothing about; it reads `~/.claude/projects` and nothing else.
 */
export async function computeTuning(days: number, sinceMs?: number): Promise<Omit<TuningData, 'toolOutput'>> {
  const generatedAt = new Date().toISOString()
  // `sinceMs` is passed by the IPC handler so BOTH halves of the payload share one window; see
  // `getTuning`. Absent (tests, direct callers) it falls back to deriving its own, as before.
  const cutoffDay = sinceMs !== undefined
    ? new Date(sinceMs).toISOString().slice(0, 10)
    : cutoffFor(days).cutoffDay
  const { recs, compactions, unreadable } = await load()

  interface SessAcc {
    slug: string; model: string; effort?: string
    tokens: number; cost: number; turns: number
    subagentTokens: number; subagentCost: number
    highContextTurns: number; contexts: number[]
    compactions: number; reReadTokens: number; droppedTokens: number
    firstTsMs: number; lastTsMs: number
    /** Timestamp of the lane's own record that set `model` and `effort`. */
    modelTsMs: number
  }
  const newSession = (slug: string): SessAcc => ({ slug, model: '', tokens: 0, cost: 0, turns: 0, subagentTokens: 0, subagentCost: 0,
    highContextTurns: 0, contexts: [], compactions: 0, reReadTokens: 0, droppedTokens: 0, firstTsMs: 0, lastTsMs: 0, modelTsMs: 0 })
  const bySession = new Map<string, SessAcc>()
  const byEffort = new Map<string, EffortUsage>()
  const byModel = new Map<string, { input: number; output: number; cacheWrite: number; cacheRead: number; cost: number; messages: number }>()
  const byProject = new Map<string, { cost: number; tokens: number; messages: number }>()
  let totalTokens = 0, totalCost = 0

  for (const r of recs) {
    if (cutoffDay && r.day && r.day < cutoffDay) continue
    const c = cost(r), t = tokensOf(r), cacheWrite = r.cache5m + r.cache1h
    totalTokens += t; totalCost += c

    let a = bySession.get(r.session)
    if (!a) { a = newSession(r.slug); bySession.set(r.session, a) }
    a.tokens += t; a.cost += c
    if (r.sidechain) {
      // A subagent's spend is the lane's spend, so it is in `tokens` and `cost`. It is not the
      // lane's turn: a 15k-token subagent context would drag the lane's median down, and a Sonnet
      // subagent would relabel an Opus lane. `transcript.ts` keeps them out of lane state too.
      a.subagentTokens += t; a.subagentCost += c
    } else {
      a.turns += 1
      // LATEST WINS for model and effort: a session that switched mid-window is described by what
      // it is running now, and the per-(model, effort) split below is where the change stays visible.
      if (r.tsMs >= a.modelTsMs) { a.model = r.model; if (r.effort) a.effort = r.effort; a.modelTsMs = r.tsMs }
      if (r.context > 150_000) a.highContextTurns += 1
      a.contexts.push(r.context)
    }
    if (r.tsMs > 0) {
      a.firstTsMs = a.firstTsMs ? Math.min(a.firstTsMs, r.tsMs) : r.tsMs
      a.lastTsMs = Math.max(a.lastTsMs, r.tsMs)
    }

    // The triple. A lane that ran half a window on High and half on Medium becomes two rows, not
    // one averaged row that describes neither half. Subagent records stay in at the effort they
    // ran at, so the rows still sum to `totalCost`.
    if (r.effort) {
      const key = r.session + ' ' + r.model + ' ' + r.effort
      const e = byEffort.get(key) ?? { session: r.session, model: r.model, effort: r.effort, tokens: 0, cost: 0, turns: 0 }
      e.tokens += t; e.cost += c; e.turns += 1
      byEffort.set(key, e)
    }

    const m = byModel.get(r.model) ?? { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, cost: 0, messages: 0 }
    m.input += r.input; m.output += r.output; m.cacheWrite += cacheWrite; m.cacheRead += r.cacheRead; m.cost += c; m.messages += 1
    byModel.set(r.model, m)

    const p = byProject.get(r.slug) ?? { cost: 0, tokens: 0, messages: 0 }
    p.cost += c; p.tokens += t; p.messages += 1
    byProject.set(r.slug, p)
  }

  // Compactions fold in after the usage records, against the same window. A session whose ONLY
  // record in the window is a boundary still gets a row: it compacted, which is exactly what this
  // page exists to show, and dropping it would make the column lie by omission.
  for (const cb of compactions) {
    if (cutoffDay && cb.day && cb.day < cutoffDay) continue
    let a = bySession.get(cb.session)
    if (!a) { a = newSession(cb.slug); bySession.set(cb.session, a) }
    a.compactions += 1
    a.reReadTokens += cb.postTokens
    a.droppedTokens += Math.max(0, cb.preTokens - cb.postTokens)
  }

  return {
    days, totalTokens, totalCost, unreadable, generatedAt,
    bySession: [...bySession].map(([session, a]) => ({
      session, slug: a.slug, model: a.model, effort: a.effort,
      tokens: a.tokens, cost: a.cost, turns: a.turns,
      subagentTokens: a.subagentTokens, subagentCost: a.subagentCost,
      highContextTurns: a.highContextTurns, medianContext: median(a.contexts),
      compactions: a.compactions, reReadTokens: a.reReadTokens, droppedTokens: a.droppedTokens,
      firstTsMs: a.firstTsMs, lastTsMs: a.lastTsMs,
    })).sort((x, y) => y.tokens - x.tokens),
    byEffort: [...byEffort.values()].sort((x, y) => y.tokens - x.tokens),
    byModel: [...byModel].map(([model, a]) => ({
      model, inputTokens: a.input, outputTokens: a.output,
      cacheWriteTokens: a.cacheWrite, cacheReadTokens: a.cacheRead, cost: a.cost, messages: a.messages,
      priceKnown: priceKnown(model),
    })).sort((x, y) => y.cost - x.cost),
    byProject: [...byProject].map(([slug, a]) => ({
      slug, name: projectName(slug), cost: a.cost, tokens: a.tokens, messages: a.messages,
    })).sort((x, y) => y.tokens - x.tokens),
  }
}
