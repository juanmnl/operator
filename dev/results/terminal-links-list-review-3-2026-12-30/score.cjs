// Pieces of typed or pasted addresses that the Artifacts list has after a captured Claude Code 2.1.358 session, 100 columns.
//   npx esbuild src/renderer/lib/lane-links.ts --bundle --platform=node --format=cjs --outfile=/tmp/lane-links.cjs
//   node score.cjs /tmp/lane-links.cjs
// .bin: the pty output. .json: [offset, ms] of each read. .truth: the addresses that were typed or pasted.
const fs = require('fs'), path = require('path'), { StringDecoder } = require('string_decoder')
const L = require(path.resolve(process.argv[2]))
for (const name of ['typed-2-5-30ms-busy', 'typed-100ms-busy', 'pasted-busy']) {
  const at = (x) => path.join(__dirname, `${name}.${x}`)
  const raw = fs.readFileSync(at('bin')), reads = JSON.parse(fs.readFileSync(at('json'))).filter((e) => e.length === 2)
  const all = Object.values(JSON.parse(fs.readFileSync(at('truth')))).flatMap((x) => x.us)
  const s = L.createOutputScanner(100), store = L.createLaneLinkStore(), d = new StringDecoder('utf8')
  reads.forEach(([from, ms], i) => {
    const next = reads[i + 1]
    store.add(s.feed(d.write(raw.subarray(from, next?.[0] ?? raw.length))), '/w', ms)
    if (!next || next[1] - ms >= 1500) store.add(s.flush(), '/w', ms + 1500) // the collector's QUIET_MS
  })
  const got = store.list().map((x) => x.target.url).filter((u) => u && !u.includes('claude.com'))
  const pieces = got.filter((u) => !all.includes(u))
  console.log(name, '| addresses', all.length, '| missing', all.filter((u) => !got.includes(u)).length, '| pieces', pieces.length, '\n  ', pieces.join(' '))
}
