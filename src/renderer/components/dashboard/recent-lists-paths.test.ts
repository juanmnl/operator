import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { RecentLists } from './RecentLists'

// The shelf shows a short path and works with the full one.
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(window as { operator?: unknown }).operator = { homeDir: () => '/Users/jane' }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  delete (window as { operator?: unknown }).operator
})

describe('paths on the recent shelf', () => {
  it('only the user\'s own home is shortened, and a click opens the full path', () => {
    const at = new Date().toISOString()
    const opened: string[] = []
    const paths = ['/Users/jane/app', '/Users/Shared/app', '/Users/janet/app']
    act(() => root.render(h(RecentLists, {
      sessions: [{ key: 's', cwd: '/Users/Shared/lane', projectName: 'S', lastActiveAt: at }],
      projects: paths.map((path) => ({ path, name: 'P', lastUsedAt: at })),
      onRestore() {}, onForget() {}, onOpenFolder: (p) => { opened.push(p) },
    })))
    expect(host.textContent).toContain('/Users/Shared/lane · ')
    const rows = [...host.querySelectorAll('button')].filter((b) => b.textContent!.startsWith('P'))
    expect(rows.map((b) => b.textContent)).toEqual(['P~/app', 'P/Users/Shared/app', 'P/Users/janet/app'])
    for (const b of rows) act(() => b.click())
    expect(opened).toEqual(paths)
  })
})
