// Which addresses the Artifacts list has after a captured Claude Code 2.1.358 session, against those it printed.
//   npx esbuild src/renderer/lib/lane-links.ts --bundle --platform=node --format=cjs --outfile=/tmp/lane-links.cjs
//   node score.cjs /tmp/lane-links.cjs d100 100
//   node score.cjs /tmp/lane-links.cjs e89 89
// The captures come from gen.cjs (the replies), mock.cjs (a local stand-in for the API) and run.py (Claude Code in a
// pty with a config folder of its own). To make new ones, copy those three to an empty scratch folder with folders cfg/
// and proj/ in it, run gen.cjs, start mock.cjs, then: python3 run.py <columns> 20 <output name>.
const fs = require('fs'), path = require('path'), { StringDecoder } = require('string_decoder')
const [, , bundle, name, cols] = process.argv
const L = require(path.resolve(bundle))
const at = (f) => path.join(__dirname, f)
const truth = JSON.parse(fs.readFileSync(at('truth.json'))).flat()
const raw = fs.readFileSync(at(name + '.bin'))
const reads = JSON.parse(fs.readFileSync(at(name + '.json'))).filter((e) => e.length === 2)
const s = L.createOutputScanner(+cols), store = L.createLaneLinkStore(), d = new StringDecoder('utf8')
reads.forEach(([from, ms], i) => store.add(s.feed(d.write(raw.subarray(from, reads[i + 1]?.[0] ?? raw.length))), '/w', ms))
store.add(s.flush(), '/w', reads.at(-1)[1])
const got = store.list().map((x) => x.target.url).filter((u) => u && !u.includes('code.claude.com'))
console.log('printed', truth.length)
console.log('missing', truth.filter((u) => !got.includes(u)))
console.log('not printed as such', got.filter((u) => !truth.includes(u)))
