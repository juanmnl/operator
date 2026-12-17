// How far each conversation's transcript had been read when its events were last sent.
//
// A resumed lane reads its transcript from the start, and the records before this point were sent
// by an earlier run of Operator: as events they must not fire again (`Track.isReplay`). The ones
// after it were read by no run, or read and never sent, so they fire once. Kept in main's own file so
// a quit or a crash does not lose it (review #4211 L-a).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface SentPosition {
  /** The transcript file the offset is in. */
  file: string
  /** The byte offset past the last record whose events were sent. */
  offset: number
}

/** Conversations kept. The oldest written is dropped first; one entry is about 150 bytes. */
const MAX_ENTRIES = 500

export class SentPositions {
  private readonly map = new Map<string, SentPosition>()
  private failed = false

  /** `path` null keeps the positions in memory only (tests, and any run without a file). */
  constructor(private readonly path: string | null) {
    if (!path) return
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
      for (const [id, v] of Object.entries(raw ?? {})) {
        const p = v as Partial<SentPosition> | null
        if (p && typeof p.file === 'string' && typeof p.offset === 'number' && p.offset >= 0) this.map.set(id, { file: p.file, offset: p.offset })
      }
    } catch { /* missing or unreadable: no positions, so every resume falls back to its spawn time */ }
  }

  get(sessionId: string): SentPosition | undefined {
    return this.map.get(sessionId)
  }

  /** Record a position and write the file at once. SYNCHRONOUS, and called before the events go
   *  out: a crash after the write and before the send loses those events, and a crash the other
   *  way round would send them a second time on the next run, which is the worse of the two. */
  set(sessionId: string, file: string, offset: number): void {
    const had = this.map.get(sessionId)
    // Never back: a track that lags behind another on the same conversation must not undo what the
    // other recorded as sent (review #4215 L1).
    if (had && had.file === file && had.offset >= offset) return
    this.map.delete(sessionId)
    this.map.set(sessionId, { file, offset })
    while (this.map.size > MAX_ENTRIES) this.map.delete(this.map.keys().next().value as string)
    this.write()
  }

  /** Forget a conversation's position in `file`: the file is shorter than it, so it was truncated or
   *  rewritten and the offset no longer names what was sent (review #4218 L2). */
  drop(sessionId: string, file: string): void {
    if (this.map.get(sessionId)?.file !== file) return
    this.map.delete(sessionId)
    this.write()
  }

  private write(): void {
    if (!this.path) return
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      const tmp = `${this.path}.tmp`
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.map)), 'utf8')
      renameSync(tmp, this.path)
      this.failed = false
    } catch (e) {
      if (!this.failed) console.error(`[transcript] could not write ${this.path}:`, e)
      this.failed = true
    }
  }
}
