import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { WorktreesSection } from './WorktreesSection'
import type { ReapEntry, ReapPlan } from '../../../shared/types'

let host: HTMLDivElement
let root: Root
const saved: Record<string, unknown> = {}
let removals: Array<{ paths: string[]; confirmed: string[] }>

const clean: ReapEntry = {
  path: '/w/repo-1', cls: 'merged-clean', sizeBytes: 100, auto: false, reason: '', repo: '/src/repo', live: false,
  uncommitted: 0, unsavedCommits: 0, unsavedKnown: true, needsUnsavedConfirm: false, removedWithoutGit: false,
}
const plan: ReapPlan = { entries: [clean], auto: [], asks: [clean], totalBytes: 100, autoBytes: 0, sizesOmitted: false, wouldRemove: [] }

beforeEach(() => {
  const g = globalThis as Record<string, unknown>
  saved.IS_REACT_ACT_ENVIRONMENT = g.IS_REACT_ACT_ENVIRONMENT
  saved.operator = (window as unknown as { operator?: unknown }).operator
  g.IS_REACT_ACT_ENVIRONMENT = true
  removals = []
  ;(window as unknown as { operator: unknown }).operator = {
    worktreeReapPlan: async () => plan,
    devServerList: async () => [],
    worktreeRemoveSelected: async (paths: string[], confirmed: string[]) => {
      removals.push({ paths, confirmed })
      return confirmed.length
        ? { removed: paths, failed: [] }
        : { removed: [], failed: [{ path: clean.path, error: 'git could not say whether it has unsaved work', unread: true }] }
    },
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT
  ;(window as unknown as { operator: unknown }).operator = saved.operator
})
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent!.startsWith(text))!
const click = (el: HTMLElement) => act(async () => { el.click() })

describe('a clean folder that git could not check when it was removed (Review #6517 U4)', () => {
  it('gets the unsaved-work confirmation, which removes it', async () => {
    await act(async () => { root.render(h(WorktreesSection)) })
    await click(host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1])
    await click(button('Remove selected'))
    await click(button('Remove them'))
    expect(removals).toEqual([{ paths: [clean.path], confirmed: [] }])
    expect(host.textContent).toContain('Git cannot say what one folder holds')
    await click(button('Remove all 1, including unsaved work'))
    expect(removals[1]).toEqual({ paths: [clean.path], confirmed: [clean.path] })
  })

  it('is no longer marked once the overview was read again (Review #6533 V6)', async () => {
    await act(async () => { root.render(h(WorktreesSection)) })
    await click(host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1])
    await click(button('Remove selected'))
    await click(button('Remove them'))
    await click(button('Cancel'))
    expect(host.textContent).toContain('Unsaved work unknown')
    await click(button('Refresh sizes'))
    expect(host.textContent).not.toContain('Unsaved work unknown')
    await click(button('Remove selected'))
    expect(button('Remove them')).toBeTruthy()
  })
})
