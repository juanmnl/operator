import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PrefsView } from './PrefsView'
import { themes } from '../../themes'

let host: HTMLDivElement
let root: Root
const saved = (window as unknown as { operator?: unknown }).operator

const group = () => host.querySelector('[role="radiogroup"][aria-label="Tests and builds at once"]')!
const checked = () => [...group().querySelectorAll('[role="radio"]')].filter((b) => b.getAttribute('aria-checked') === 'true').map((b) => b.textContent)
const click = async (label: string) => {
  const b = [...group().querySelectorAll('button')].find((x) => x.textContent === label)!
  await act(async () => { b.click() })
}
const mount = async (api: Record<string, unknown>) => {
  ;(window as unknown as { operator: unknown }).operator = new Proxy(api, { get: (t, k) => (k in t ? t[k as string] : undefined) })
  await act(async () => { root.render(h(PrefsView, { currentTheme: Object.values(themes)[0], onSelectTheme: () => {}, onToggleTheme: () => {} })) })
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  ;(window as unknown as { operator?: unknown }).operator = saved
})

it('shows the stored limit, stores a new one, and turns it off', async () => {
  const set = vi.fn(async (n: number) => n)
  await mount({ getAppVersion: async () => '1', heavyRunLimit: async () => 2, heavyRunLimitSet: set })
  expect(checked()).toEqual(['2'])
  await click('3')
  expect(checked()).toEqual(['3'])
  await click('No limit')
  expect(set.mock.calls).toEqual([[3], [0]])
  expect(checked()).toEqual(['No limit'])
})

it('keeps showing the old value when it could not be stored', async () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  await mount({ getAppVersion: async () => '1', heavyRunLimit: async () => 2, heavyRunLimitSet: async () => { throw new Error('disk') } })
  await click('4')
  expect(checked()).toEqual(['2'])
  quiet.mockRestore()
})
