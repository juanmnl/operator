import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import type { ProjectDoc, ProjectMemory } from '../../../shared/types'
import { tildePath } from '../../lib/format'

// THE PROJECT'S STANDING INSTRUCTIONS: its CLAUDE.md and Claude Code's memory folder for it.
//
// Lanes save memory files on their own, and each one is a rule or a fact that later lanes follow.
// This panel lists them, shows the text, and lets the user edit or delete it, so how a project
// works is decided here and not left to what has accumulated.

const LABEL: CSSProperties = { fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--fg-muted)' }
const quiet: CSSProperties = {
  fontFamily: 'var(--font-body)', fontSize: 11, lineHeight: 1, color: 'var(--fg-muted)', cursor: 'pointer', outline: 'none',
  padding: '6px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', background: 'transparent', whiteSpace: 'nowrap',
}
const kb = (n: number): string => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`)

/** The list's groups, in reading order. Memory files are grouped by the type in their frontmatter. */
export const MEMORY_GROUPS: Array<{ id: string; title: string; hint: string }> = [
  { id: 'always', title: 'Read by every lane', hint: 'Loaded in full when a lane starts in this project.' },
  { id: 'feedback', title: 'How to work', hint: 'Rules lanes saved from what you told them.' },
  { id: 'project', title: 'Project facts', hint: 'Status, decisions and constraints.' },
  { id: 'reference', title: 'References', hint: 'Pointers to places and tools.' },
  { id: 'user', title: 'About you', hint: 'Your role and preferences.' },
  { id: 'other', title: 'Other', hint: 'Files with no type.' },
]

export function groupOf(d: ProjectDoc): string {
  if (d.kind !== 'memory') return 'always'
  return d.type && ['feedback', 'project', 'reference', 'user'].includes(d.type) ? d.type : 'other'
}

/** A memory file with no line in the index: lanes are not told it exists. */
export function unindexed(docs: ProjectDoc[], indexText: string | null): Set<string> {
  if (indexText === null) return new Set()
  return new Set(docs.filter((d) => d.kind === 'memory' && !indexText.includes(`(${d.name})`) && !indexText.includes(`[[${d.name.replace(/\.md$/, '')}]]`)).map((d) => d.path))
}

export function ProjectMemoryPanel({ projectPath }: { projectPath: string }) {
  const api = window.operator
  const [data, setData] = useState<ProjectMemory | null | 'failed'>(null)
  const [indexText, setIndexText] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [text, setText] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [armed, setArmed] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!api.projectMemory) { setData('failed'); return }
    try {
      const d = await api.projectMemory(projectPath)
      setData(d)
      const index = d.docs.find((x) => x.kind === 'index')
      setIndexText(index && api.projectDocRead ? await api.projectDocRead(projectPath, index.path) : null)
    } catch { setData('failed') }
  }, [api, projectPath])
  useEffect(() => { setSelected(null); void load() }, [load])

  const ok = data && data !== 'failed' ? data : null
  const docs = ok?.docs ?? []
  const current = docs.find((d) => d.path === selected) ?? null
  // CLAUDE.md can be written before it exists; the memory folder's files cannot be invented here.
  const creating = !!ok && selected === ok.instructionsPath && !current

  useEffect(() => {
    setArmed(false); setError(null)
    if (!selected) { setText(null); return }
    if (creating) { setText(''); setDraft(''); return }
    let stale = false
    setText(null)
    api.projectDocRead?.(projectPath, selected).then(
      (t) => { if (!stale) { setText(t); setDraft(t) } },
      () => { if (!stale) setError('This file could not be read.') },
    )
    return () => { stale = true }
  }, [api, projectPath, selected, creating])

  const missing = useMemo(() => unindexed(docs, indexText), [docs, indexText])
  const dirty = text !== null && draft !== text
  const save = async () => {
    if (!selected || !api.projectDocWrite) return
    try { await api.projectDocWrite(projectPath, selected, draft); setText(draft); setError(null); await load() } catch { setError('The file could not be saved.') }
  }
  const remove = async () => {
    if (!current || current.kind !== 'memory' || !api.projectMemoryDelete) return
    if (!armed) { setArmed(true); return }
    try { await api.projectMemoryDelete(projectPath, current.path); setSelected(null); await load() } catch { setError('The file could not be deleted.') }
  }

  if (data === null) return <p style={{ fontSize: 12, color: 'var(--fg-muted)' }}>Reading the project&rsquo;s instructions…</p>
  if (!ok) return <p style={{ fontSize: 12, color: 'var(--fg-muted)' }}>The project&rsquo;s instructions could not be read.</p>

  const always = docs.filter((d) => d.kind !== 'memory')
  const alwaysBytes = always.reduce((n, d) => n + d.bytes, 0)
  const memoryCount = docs.length - always.length
  const hasInstructions = docs.some((d) => d.kind === 'instructions')

  return (
    <div data-project-memory style={{ display: 'grid', gridTemplateColumns: '320px minmax(0, 1fr)', gap: 'var(--sp-7)', alignItems: 'start' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-6)' }}>
        <p style={{ margin: 0, fontSize: 12, lineHeight: 1.55, color: 'var(--fg-muted)' }}>
          {kb(alwaysBytes)} is read by every lane in this project. {memoryCount} memory {memoryCount === 1 ? 'file is' : 'files are'} listed
          in the index and read when a lane judges one&nbsp;relevant.
        </p>
        {MEMORY_GROUPS.map((g) => {
          const rows = docs.filter((d) => groupOf(d) === g.id)
          const addInstructions = g.id === 'always' && !hasInstructions
          if (!rows.length && !addInstructions) return null
          return (
            <div key={g.id} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-1)' }}>
              <span style={LABEL} title={g.hint}>{g.title}{g.id !== 'always' ? ` · ${rows.length}` : ''}</span>
              {addInstructions && (
                <button style={{ ...quiet, alignSelf: 'flex-start', marginTop: 4 }} onClick={() => setSelected(ok.instructionsPath)}>Write a CLAUDE.md for this project</button>
              )}
              {rows.map((d) => {
                const on = d.path === selected
                return (
                  <button key={d.path} data-memory-doc={d.kind} onClick={() => setSelected(d.path)} style={{
                    display: 'block', textAlign: 'left', padding: '7px 10px', cursor: 'pointer', outline: 'none', border: 'none',
                    borderRadius: 'var(--radius-sm)', background: on ? 'var(--overlay-subtle)' : 'transparent',
                  }}>
                    <span style={{ display: 'flex', alignItems: 'baseline', gap: 'var(--sp-3)' }}>
                      <span style={{ flex: 1, minWidth: 0, fontSize: 12, fontWeight: 600, color: 'var(--fg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {d.kind === 'instructions' ? 'Project instructions' : d.kind === 'index' ? 'Memory index' : d.name.replace(/\.md$/, '')}
                      </span>
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--fg-muted)' }}>{kb(d.bytes)}</span>
                    </span>
                    <span style={{ marginTop: 3, fontSize: 11, lineHeight: 1.45, color: 'var(--fg-muted)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' } as CSSProperties}>
                      {d.kind === 'instructions' ? 'CLAUDE.md in the repository' : d.kind === 'index' ? 'MEMORY.md, one line per memory file' : missing.has(d.path) ? 'Not in the index, so lanes are not told it exists.' : d.description ?? 'No description.'}
                    </span>
                  </button>
                )
              })}
            </div>
          )
        })}
        {!ok.memoryDirExists && <p style={{ margin: 0, fontSize: 11, lineHeight: 1.5, color: 'var(--fg-muted)' }}>No memory folder was found for this project. Claude Code creates it the first time a lane saves a&nbsp;memory.</p>}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-4)', padding: 'var(--sp-6)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)', background: 'var(--bg-surface)', minHeight: 320 }}>
        {!selected && <p style={{ margin: 0, fontSize: 12, lineHeight: 1.55, color: 'var(--fg-muted)' }}>Choose a file to read or change it. A change applies to lanes started after it is&nbsp;saved.</p>}
        {selected && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-4)' }}>
              <span title={selected} style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--fg-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', direction: 'rtl', textAlign: 'left' }}>
                <bdi>{tildePath(selected)}</bdi>
              </span>
              {current?.kind === 'memory' && (
                <button style={{ ...quiet, color: 'var(--color-error)' }} onClick={() => void remove()} onBlur={() => setArmed(false)} title="Delete this file and its line in the index">
                  {armed ? 'Delete it?' : 'Delete'}
                </button>
              )}
              {!creating && <button style={quiet} onClick={() => void api.revealPath(selected)}>Show in Finder</button>}
              <button style={quiet} disabled={!dirty} onClick={() => setDraft(text ?? '')}>Revert</button>
              <button style={{ ...quiet, color: dirty ? 'var(--accent)' : 'var(--fg-muted)', borderColor: dirty ? 'var(--accent)' : 'var(--border)' }} disabled={!dirty} onClick={() => void save()}>Save</button>
            </div>
            {error && <p style={{ margin: 0, fontSize: 11, color: 'var(--color-error)' }}>{error}</p>}
            {text === null && !error
              ? <p style={{ margin: 0, fontSize: 12, color: 'var(--fg-muted)' }}>Reading…</p>
              : text !== null && (
                <textarea
                  aria-label="File text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); if (dirty) void save() } }}
                  spellCheck={false}
                  placeholder={creating ? 'How lanes should work in this project.' : undefined}
                  style={{ width: '100%', minHeight: 440, boxSizing: 'border-box', resize: 'vertical', fontFamily: 'var(--font-mono)', fontSize: 12, lineHeight: 1.6, color: 'var(--fg)', background: 'var(--bg-terminal)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px 12px', outline: 'none' }}
                />
              )}
          </>
        )}
      </div>
    </div>
  )
}
