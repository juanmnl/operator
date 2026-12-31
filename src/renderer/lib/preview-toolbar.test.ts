import { describe, it, expect } from 'vitest'
import { toolbarTier, originChipLabel, addressText, scaleReadout, pointerMode, ONE_ROW_MIN_W, TWO_ROW_MIN_W, BAR_W, CHIP_MIN_W, PATH_MIN_W, WINDOW_CHIP_MIN_W, fitBar, oneRowMinW, type BarControl, type BarInput } from './preview-toolbar'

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
  const every = (i: BarInput): BarControl[] => [
    ...(i.source === 'web'
      ? ['reload', 'chip', 'path', 'back', 'forward', ...(i.electronProject ? ['source' as const] : []), 'shot', 'open', ...(i.root ? ['root' as const] : [])] as BarControl[]
      : ['reload', 'window', 'shot', 'source'] as BarControl[]),
    ...(i.modes ? ['modes' as const] : []), 'view', ...(i.overlays ? ['overlays' as const] : []),
  ]
  /** A pinned address on another host: the chip's label is at its widest. */
  const LONG_HOST = 'https://a-long-preview-name.example-host.com'
  const cases: BarInput[] = [
    input(), input({ electronProject: true }), input({ electronProject: true, source: 'electron' }), input({ root: false }),
    input({ readout: '1280 · 28%' }), input({ modes: null }), input({ overlays: null }), input({ modes: null, overlays: null }),
    input({ chip: { short: 'staging.example.com', long: 'staging.example.com' } }), input({ modes: { notes: ' 12 +104' }, overlays: { grid: true, redlines: true, paused: true } }),
    input({ electronProject: true, source: 'electron', retry: true }),
    input({ chip: { short: LONG_HOST, long: LONG_HOST } }), input({ electronProject: true, chip: { short: LONG_HOST, long: LONG_HOST } }),
  ]
  const at = (width: number, over: Partial<BarInput> = {}) => { const f = fitBar(input({ width, ...over })); return [f.rows, f.address.join(' '), f.tools.join(' '), f.more.join(' '), f.band.join(' ')] }

  it('what is on the bar, in More and only in the View band at 360, 426, 603 and 903', () => {
    expect(at(360)).toEqual([2, 'reload chip path back forward shot', 'modes view', 'open root', 'overlays'])
    expect(at(426)).toEqual([2, 'reload chip path back forward shot open root', 'modes view overlays', '', ''])
    expect(at(603)).toEqual([2, 'reload chip path back forward shot open root', 'modes view overlays', '', ''])
    expect(at(903)).toEqual([1, 'reload chip path back forward shot open root', 'modes view overlays', '', ''])
    // An Electron project has the source control as well: at 360 it is in More, with the two source items first.
    const e = { electronProject: true }
    expect(at(360, e)).toEqual([2, 'reload chip path back forward', 'modes view', 'source shot open root', 'overlays'])
    expect(at(426, e)).toEqual([2, 'reload chip path back forward source', 'modes view overlays', 'shot open root', ''])
    expect(at(603, e)).toEqual([2, 'reload chip path back forward source shot open root', 'modes view overlays', '', ''])
    expect(at(903, e)[0]).toBe(2)
    // The Electron source's own row fits whole from the panel's minimum.
    expect(at(360, { ...e, source: 'electron' })).toEqual([2, 'reload window shot source', 'modes view', '', 'overlays'])
    for (const width of [426, 603]) expect(at(width, { ...e, source: 'electron' })).toEqual([2, 'reload window shot source', 'modes view overlays', '', ''])
  })

  // These two walk every width for every case, about 13 000 fits each. The checks are plain
  // comparisons that collect what is wrong, with one assertion a case: an assertion for every width
  // took 2.7 s alone and 7.3 s under load, over the 5 s limit (Review #6494 P7).
  it('every control is in exactly one place, at every width', () => {
    const IN_MORE = ['source', 'back', 'forward', 'shot', 'open', 'root']
    for (const c of cases) {
      const want = every(c).slice().sort().join(' ')
      const problems: string[] = []
      for (let width = 300; width <= 1300; width++) {
        const f = fitBar({ ...c, width })
        const placed = [...f.address, ...f.tools, ...f.more, ...f.band]
        if (new Set(placed).size !== placed.length) problems.push(`${width}: twice`)
        // The readout is text about the chosen width: when it does not fit it is nowhere else.
        if (placed.filter((k) => k !== 'readout').sort().join(' ') !== want) problems.push(`${width}: ${placed.join(' ')}`)
        // Only address controls are in More, and only Grid and Redlines are left to the band.
        for (const k of f.more) if (!IN_MORE.includes(k)) problems.push(`${width}: ${k} in More`)
        for (const k of f.band) if (k !== 'overlays') problems.push(`${width}: ${k} left to the band`)
      }
      expect(problems).toEqual([])
    }
  })

  it('the pointer modes and View never move, and the path or the window chip never gets less than its minimum', () => {
    for (const c of cases) {
      const min = c.source === 'web' ? PATH_MIN_W : WINDOW_CHIP_MIN_W
      const first = c.source === 'web' ? 'reload chip path' : 'reload window'
      const tools = c.modes ? 'modes view' : 'view'
      const problems: string[] = []
      for (let width = 360; width <= 1300; width++) {
        const f = fitBar({ ...c, width })
        if (!(f.flexW >= min)) problems.push(`${width}: ${f.flexW} px`)
        if (f.address.slice(0, c.source === 'web' ? 3 : 2).join(' ') !== first) problems.push(`${width}: ${f.address.join(' ')}`)
        if (f.tools.slice(0, c.modes ? 2 : 1).join(' ') !== tools) problems.push(`${width}: ${f.tools.join(' ')}`)
      }
      expect(problems).toEqual([])
    }
  })

  // Review #6494 P3: with a pinned address on another host the chip was 190 px and the row needed
  // 388, so from 360 px More was past the panel's edge.
  it('the address row is never wider than the bar, from the panel\'s minimum', () => {
    for (const c of cases) {
      const problems: string[] = []
      for (let width = 360; width <= 1300; width++) {
        const f = fitBar({ ...c, width })
        if (f.addressW > width) problems.push(`${width}: needs ${f.addressW}`)
        if (f.chipW < CHIP_MIN_W || f.chipW > BAR_W.chipMax) problems.push(`${width}: chip ${f.chipW}`)
      }
      expect(problems).toEqual([])
    }
  })

  it('a chip with a long host gives way under 388 px, and is whole from there', () => {
    const long = { chip: { short: LONG_HOST, long: LONG_HOST } }
    const f = (width: number, over: Partial<BarInput> = {}) => fitBar(input({ width, ...long, ...over }))
    // At the minimum: Reload, the chip, the path and More, and everything else in More.
    expect([f(360).address.join(' '), f(360).more.join(' '), f(360).chipW, f(360).flexW, f(360).addressW]).toEqual(['reload chip path', 'back forward shot open root', 162, PATH_MIN_W, 360])
    expect(f(360, { electronProject: true }).more.join(' ')).toBe('source back forward shot open root')
    // The chip grows a pixel a pixel until it is whole, and only then does the path.
    expect([359, 360, 361, 387, 388, 389].map((w) => [f(w).chipW, f(w).flexW])).toEqual([[161, 120], [162, 120], [163, 120], [189, 120], [190, 120], [190, 121]])
    // Each control comes back at its own width, with the chip whole: one pixel either side.
    const out = (w: number) => f(w).more.join(' ')
    const thresholds: number[] = []
    for (let w = 361; w <= 700; w++) if (out(w) !== out(w - 1)) thresholds.push(w)
    expect(thresholds.map((t) => [t, out(t - 1), out(t)])).toEqual([
      [408, 'back forward shot open root', 'forward shot open root'],
      [428, 'forward shot open root', 'shot open root'],
      [456, 'shot open root', 'open root'],
      [480, 'open root', ''],
    ])
    for (const t of thresholds) expect([f(t - 1).addressW <= t - 1, f(t).addressW <= t, f(t + 1).addressW <= t + 1, f(t).chipW]).toEqual([true, true, true, 190])
    // A short label is not affected at any width.
    expect([360, 388, 603].map((w) => fitBar(input({ width: w })).chipW)).toEqual([162, 190, 190])
  })

  it('never more than two rows, and one row exactly from the width where everything fits', () => {
    for (const c of cases) {
      const min = oneRowMinW(c)
      for (const [width, rows] of [[min - 1, 2], [min, 1], [min + 1, 1]] as const) {
        const f = fitBar({ ...c, width })
        expect(f.rows, `${width}`).toBe(rows)
        if (rows === 1) expect([f.more, f.band, f.sourceLong || !c.electronProject, f.flexW >= (c.source === 'web' ? 160 : WINDOW_CHIP_MIN_W)]).toEqual([[], [], true, true])
      }
    }
    expect(oneRowMinW(input())).toBe(854)
    expect(oneRowMinW(input({ electronProject: true }))).toBe(984)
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
    const out = (width: number, over: Partial<BarInput> = {}) => { const f = fitBar(input({ width, ...over })); return `${f.more.join(' ')}|${f.band.join(' ')}` }
    const around = (t: number, over: Partial<BarInput> = {}) => [out(t - 1, over), out(t, over), out(t + 1, over)]
    // Screenshot; Open in browser and Back to / (with them on the bar there is no More button to pay for); Grid and Redlines.
    expect(around(346)).toEqual(['shot open root|overlays', 'open root|overlays', 'open root|overlays'])
    expect(around(370)).toEqual(['open root|overlays', '|overlays', '|overlays'])
    expect(around(396)).toEqual(['|overlays', '|', '|'])
    // An Electron project: the source control, then Screenshot, then the last two.
    const e = { electronProject: true }
    expect(around(404, e)).toEqual(['source shot open root|', 'shot open root|', 'shot open root|'])
    expect(around(432, e)).toEqual(['shot open root|', 'open root|', 'open root|'])
    expect(around(456, e)).toEqual(['open root|', '|', '|'])
    // The long labels.
    const labels = (width: number, over: Partial<BarInput> = {}) => { const f = fitBar(input({ width, ...over })); return `${f.sourceLong ? 'S' : ''}${f.chipLong ? 'C' : ''}` }
    expect([labels(429), labels(430), labels(431)]).toEqual(['', 'C', 'C'])
    expect([labels(499, e), labels(500, e), labels(559, e), labels(560, e)]).toEqual(['', 'S', 'S', 'SC'])
  })

  it('Retry beside the window chip takes room: at 360 the source control goes to More, and the chip keeps its minimum', () => {
    const e = { electronProject: true, source: 'electron' as const }
    expect(at(360, { ...e, retry: true })).toEqual([2, 'reload window shot', 'modes view', 'source', 'overlays'])
    expect(fitBar(input({ width: 360, ...e, retry: true })).flexW).toBeGreaterThanOrEqual(WINDOW_CHIP_MIN_W)
    expect(at(426, { ...e, retry: true })[3]).toBe('')
  })

  it('a chip that names another host has one form', () => {
    expect(fitBar(input({ width: 603, chip: { short: 'example.com', long: 'example.com' } })).chipLong).toBe(false)
  })

  it('more notes make the pointer modes wider, and Grid and Redlines leave the row sooner', () => {
    expect(fitBar(input({ width: 400 })).tools).toEqual(['modes', 'view', 'overlays'])
    const many = fitBar(input({ width: 400, modes: { notes: ' 12 +104' } }))
    expect([many.tools, many.band]).toEqual([['modes', 'view'], ['overlays']])
  })

  it('the readout is the last thing on the tools row', () => {
    expect(fitBar(input({ width: 603, readout: '1280 · 28%' })).tools).toEqual(['modes', 'view', 'overlays', 'readout'])
    const narrow = fitBar(input({ width: 400, readout: '1280 · 28%' }))
    expect(narrow.tools).not.toContain('readout')
  })

  it('the widths in the table are positive numbers', () => {
    for (const [k, v] of Object.entries(BAR_W)) expect(v, k).toBeGreaterThan(0)
  })
})
