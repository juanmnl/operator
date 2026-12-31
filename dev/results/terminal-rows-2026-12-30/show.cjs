// node show.cjs long      rows lost by a repaint in place (real Claude Code 2.1.358 bytes, mock API)
// node show.cjs narrow    what a width change does to the rows already on screen
// Feeds the captured pty bytes, frame by frame, into the xterm version the app ships.
const path = require('path'), fs = require('fs')
globalThis.self = globalThis; globalThis.window = globalThis
const lib = path.resolve(__dirname, '../../../node_modules/@xterm')
const { Terminal } = require(lib + '/xterm/lib/xterm.js')
const { UnicodeGraphemesAddon } = require(lib + '/addon-unicode-graphemes/lib/addon-unicode-graphemes.js')

const name = process.argv[2] || 'long'
const raw = fs.readFileSync(path.join(__dirname, name + '.bin'))
const events = JSON.parse(fs.readFileSync(path.join(__dirname, name + '.events.json')))
const [cols, rows] = events[0].resize
const term = new Terminal({ cols, rows, scrollback: 10000, allowProposedApi: true })
term.loadAddon(new UnicodeGraphemesAddon()); term.unicode.activeVersion = '15-graphemes'
const write = (d) => new Promise((r) => term.write(d, r))
const lines = () => {
  const b = term.buffer.active, out = []
  for (let i = 0; i < b.length; i++) out.push(b.getLine(i).translateToString(true))
  while (out.length && !out[out.length - 1]) out.pop()
  return out
}
const MARK = /T\d\d-P\d\d|echo T\d\dQ\d\d|❯ PROBE \d+/g
const END = Buffer.from('\x1b[?2026l') // end of one synchronized frame

;(async () => {
  let off = 0, seen = new Set(), frame = 0, before = 0
  for (const e of [...events.slice(1), { off: raw.length }]) {
    while (off < e.off) {
      let end = raw.indexOf(END, off)
      end = end < 0 || end + END.length > e.off ? e.off : end + END.length
      const bytes = raw.subarray(off, end)
      await write(bytes); off = end; frame++
      const now = new Set(lines().join('\n').match(MARK) || [])
      const gone = [...seen].filter((k) => !now.has(k))
      if (gone.length) {
        const up = [...bytes.toString().matchAll(/\x1b\[(\d+)A/g)].map((m) => +m[1])
        console.log(`frame ${frame} (byte ${off}): ${gone.length} rows removed [${gone[0]} .. ${gone.at(-1)}], cursor up ${Math.max(0, ...up)} of ${rows} rows`)
      }
      seen = now
    }
    if (e.mark) { const n = lines().length; console.log(`${e.mark.padEnd(12)} buffer ${n} lines (+${n - before})`); before = n }
    if (e.resize) term.resize(...e.resize)
  }
  if (process.argv[3] === 'dump') lines().forEach((l, i) => console.log(String(i).padStart(4), l))
})()
