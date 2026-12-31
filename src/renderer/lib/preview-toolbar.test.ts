import { describe, it, expect } from 'vitest'
import { toolbarTier, originChipLabel, addressText, scaleReadout, pointerMode, ONE_ROW_MIN_W, TWO_ROW_MIN_W, BAR_W, PATH_MIN_W, WINDOW_CHIP_MIN_W, fitBar, oneRowMinW, type BarControl, type BarInput } from './preview-toolbar'

describe('toolbarTier', () => {
  it('one row from 880, two rows from 520, narrow below', () => {
    expect(toolbarTier(1400)).toBe('one')
    expect(toolbarTier(ONE_ROW_MIN_W)).toBe('one')
    expect(toolbarTier(ONE_ROW_MIN_W - 1)).toBe('two')
    expect(toolbarTier(TWO_ROW_MIN_W)).toBe('two')
    expect(toolbarTier(TWO_ROW_MIN_W - 1)).toBe('narrow')
    expect(toolbarTier(360)).toBe('narrow')
  })
})

describe('originChipLabel', () => {
  it('keeps localhost at one and two rows', () => {
    expect(originChipLabel(null, 5173, 'one')).toBe('localhost:5173')
    expect(originChipLabel(undefined, 5173, 'two')).toBe('localhost:5173')
  })

  it('drops localhost but never the port when narrow', () => {
    expect(originChipLabel(null, 5173, 'narrow')).toBe(':5173')
  })

  it('shows an external target\'s host at every tier', () => {
    expect(originChipLabel('https://example.com/pricing', 5173, 'narrow')).toBe('example.com')
    expect(originChipLabel('not a url', null, 'one')).toBe('not a url')
  })

  // Review #4814 M1: an https link on localhost keeps its scheme, and the chip has to show it.
  it('shows https on this machine, where the port alone reads as the http address', () => {
    expect(originChipLabel('https://localhost:8443/app?x=1', null, 'one')).toBe('https://localhost:8443')
    expect(originChipLabel('https://127.0.0.1:8443/', null, 'narrow')).toBe('https://127.0.0.1:8443')
    expect(originChipLabel('http://localhost:8443/app', null, 'one')).toBe('localhost:8443')
  })

  it('says so when there is no server', () => {
    expect(originChipLabel(null, null, 'narrow')).toBe('no server')
  })
})

describe('scaleReadout', () => {
  it('reads preset and scale when the preset is wider than the stage', () => {
    expect(scaleReadout(768, 476)).toBe('768 · 62%')
    expect(scaleReadout(1280, 640)).toBe('1280 · 50%')
  })

  it('is absent for Fit, a preset that fits, and an unmeasured stage', () => {
    expect(scaleReadout('fit', 400)).toBeNull()
    expect(scaleReadout(375, 400)).toBeNull()
    expect(scaleReadout(375, 375)).toBeNull()
    expect(scaleReadout(1280, 0)).toBeNull()
  })
})

describe('pointerMode', () => {
  it('spells exactly one mode', () => {
    expect(pointerMode(false, false)).toBe('interact')
    expect(pointerMode(true, false)).toBe('annotate')
    expect(pointerMode(false, true)).toBe('inspect')
  })

  it('Annotate wins if both flags are briefly on', () => {
    expect(pointerMode(true, true)).toBe('annotate')
  })
})

describe('addressText', () => {
  it('leaves http:// out and keeps https://', () => {
    expect(addressText('http://localhost:5173/admin')).toBe('localhost:5173/admin')
    expect(addressText('https://localhost:8443/app?x=1')).toBe('https://localhost:8443/app?x=1')
  })
})

// WHAT FITS ON THE BAR (step 2 of the Preview tools). The widths here are the side panel's minimum
// (360), its default (426) and the two wider ones the audit measured (603, 903).
describe('fitBar', () => {
  const input = (over: Partial<BarInput> = {}): BarInput => ({
    width: 426, source: 'web', electronProject: false, chip: { short: ':1431', long: 'localhost:1431' }, root: true,
    modes: { notes: ' 2 +1' }, overlays: { grid: true, redlines: true, paused: false }, readout: null, ...over,
  })
  const every = (i: BarInput): BarControl[] => i.source === 'web'
    ? ['reload', 'chip', 'path', 'back', 'forward', ...(i.electronProject ? ['source' as const] : []), 'shot', 'open', ...(i.root ? ['root' as const] : []),
       ...(i.modes ? ['modes' as const] : []), ...(i.overlays ? ['overlays' as const] : []), 'widths']
    : ['reload', 'window', 'shot', 'source', ...(i.modes ? ['modes' as const] : []), ...(i.overlays ? ['overlays' as const] : [])]
  const cases: BarInput[] = [
    input(), input({ electronProject: true }), input({ electronProject: true, source: 'electron' }), input({ root: false }),
    input({ readout: '1280 · 28%' }), input({ modes: null }), input({ overlays: null }), input({ modes: null, overlays: null }),
    input({ chip: { short: 'staging.example.com', long: 'staging.example.com' } }), input({ modes: { notes: ' 12 +104' }, overlays: { grid: true, redlines: true, paused: true } }),
    input({ electronProject: true, source: 'electron', retry: true }),
  ]

  it('what is on the bar and what is in More at 360, 426, 603 and 903', () => {
    const at = (width: number, over: Partial<BarInput> = {}) => { const f = fitBar(input({ width, ...over })); return [f.rows, f.address.join(' '), f.tools.join(' '), f.more.join(' ')] }
    expect(at(360)).toEqual([2, 'reload chip path back forward shot', 'modes overlays', 'open root widths'])
    expect(at(426)).toEqual([2, 'reload chip path back forward shot open root', 'modes overlays', 'widths'])
    expect(at(603)).toEqual([2, 'reload chip path back forward shot open root', 'modes overlays widths', ''])
    expect(at(903)).toEqual([2, 'reload chip path back forward shot open root', 'modes overlays widths', ''])
    // An Electron project has the source control as well: at 360 it is in More, with the two source items first.
    expect(at(360, { electronProject: true })).toEqual([2, 'reload chip path back forward', 'modes overlays', 'source shot open root widths'])
    expect(at(426, { electronProject: true })).toEqual([2, 'reload chip path back forward source', 'modes overlays', 'shot open root widths'])
    expect(at(603, { electronProject: true })).toEqual([2, 'reload chip path back forward source shot open root', 'modes overlays widths', ''])
    // The Electron source's own row fits whole from the panel's minimum.
    for (const width of [360, 426, 603]) expect(at(width, { electronProject: true, source: 'electron' })).toEqual([2, 'reload window shot source', 'modes overlays', ''])
  })

  it('every control is in exactly one place, at every width', () => {
    for (const c of cases) {
      for (let width = 300; width <= 1300; width++) {
        const f = fitBar({ ...c, width })
        const placed = [...f.address, ...f.tools, ...f.more]
        expect(new Set(placed).size, `${width}: twice`).toBe(placed.length)
        // The readout is text about the chosen width: when it does not fit it is not in More.
        expect([...placed].sort(), `${width}`).toEqual([...every(c), ...(f.tools.includes('readout') ? ['readout' as const] : [])].sort())
      }
    }
  })

  it('the path field, or the window chip, never gets less than its minimum, and the row is never wider than the bar', () => {
    for (const c of cases) {
      const min = c.source === 'web' ? PATH_MIN_W : WINDOW_CHIP_MIN_W
      for (let width = 360; width <= 1300; width++) {
        const f = fitBar({ ...c, width })
        expect(f.flexW, `${width}`).toBeGreaterThanOrEqual(min)
        // At the panel's minimum the three controls that never move still fit.
        expect(f.address.slice(0, c.source === 'web' ? 3 : 2), `${width}`).toEqual(c.source === 'web' ? ['reload', 'chip', 'path'] : ['reload', 'window'])
      }
    }
  })

  it('never more than two rows, and one row exactly from the width where everything fits', () => {
    for (const c of cases) {
      const min = oneRowMinW(c)
      for (const [width, rows] of [[min - 1, 2], [min, 1], [min + 1, 1]] as const) {
        const f = fitBar({ ...c, width })
        expect(f.rows, `${width}`).toBe(rows)
        if (rows === 1) expect([f.more, f.sourceLong || !c.electronProject, f.flexW >= (c.source === 'web' ? 160 : WINDOW_CHIP_MIN_W)]).toEqual([[], true, true])
      }
    }
    expect(oneRowMinW(input())).toBe(954)
    expect(oneRowMinW(input({ electronProject: true }))).toBe(1084)
  })

  it('a wider bar never shows less: one threshold a control, and the labels never shrink again', () => {
    for (const c of cases) {
      let before = fitBar({ ...c, width: 300 })
      const problems: string[] = []
      for (let width = 301; width <= 1300; width++) {
        const f = fitBar({ ...c, width })
        for (const k of [...before.address, ...before.tools]) if (!f.address.includes(k) && !f.tools.includes(k)) problems.push(`${width}: ${k} left`)
        if (before.sourceLong && !f.sourceLong) problems.push(`${width}: source label shrank`)
        if (before.chipLong && !f.chipLong) problems.push(`${width}: chip label shrank`)
        before = f
      }
      expect(problems).toEqual([])
    }
  })

  it('the thresholds of the default bar, one pixel either side', () => {
    const more = (width: number, over: Partial<BarInput> = {}) => fitBar(input({ width, ...over })).more.join(' ')
    const around = (t: number, over: Partial<BarInput> = {}) => [more(t - 1, over), more(t, over), more(t + 1, over)]
    // Grid and Redlines, Open in browser, Back to /, the four widths.
    expect(around(359)).toEqual(['open root widths overlays', 'open root widths', 'open root widths'])
    expect(around(374)).toEqual(['open root widths', 'root widths', 'root widths'])
    expect(around(398)).toEqual(['root widths', 'widths', 'widths'])
    expect(around(496)).toEqual(['widths', '', ''])
    // An Electron project: the source control, then Screenshot.
    const e = { electronProject: true }
    expect(around(404, e)).toEqual(['source shot open root widths', 'shot open root widths', 'shot open root widths'])
    expect(around(432, e)).toEqual(['shot open root widths', 'open root widths', 'open root widths'])
    // The long labels.
    const labels = (width: number, over: Partial<BarInput> = {}) => { const f = fitBar(input({ width, ...over })); return `${f.sourceLong ? 'S' : ''}${f.chipLong ? 'C' : ''}` }
    const chipAt = (() => { for (let w = 300; w < 1300; w++) if (labels(w) === 'C') return w; return -1 })()
    expect([labels(chipAt - 1), labels(chipAt), labels(chipAt + 1)]).toEqual(['', 'C', 'C'])
    expect(fitBar(input({ width: chipAt })).more).not.toContain('root')
  })

  it('the long labels come only with room to spare: the source first, then the chip', () => {
    const f = (width: number) => { const r = fitBar(input({ width, electronProject: true })); return [r.sourceLong, r.chipLong] }
    expect(f(426)).toEqual([false, false])
    expect(f(603)).toEqual([true, true])
    expect(f(500)).toEqual([true, false])
    // A chip that names another host has one form.
    expect(fitBar(input({ width: 603, chip: { short: 'example.com', long: 'example.com' } })).chipLong).toBe(false)
  })

  it('more notes make the pointer modes wider, and the next unit leaves sooner', () => {
    expect(fitBar(input({ width: 360 })).tools).toEqual(['modes', 'overlays'])
    const many = fitBar(input({ width: 360, modes: { notes: ' 12 +104' } }))
    expect([many.tools, many.more]).toEqual([['modes'], ['open', 'root', 'widths', 'overlays']])
  })

  it('the widths in the table are positive numbers', () => {
    for (const [k, v] of Object.entries(BAR_W)) expect(v, k).toBeGreaterThan(0)
  })
})
