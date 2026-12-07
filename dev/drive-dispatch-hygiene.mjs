// TWO DISPATCH-HYGIENE FIXES (2026-08-03).
//
// 1. A dispatch naming a lane this project does not have must NOT become a `ProjectTask`. Eight
//    rows filed that way in July were lane STATUS REPORTS ("code done: …"); twelve days later
//    they were assigned and dispatched back into a live session as if they were work, and six of
//    the eight described work that was already finished. A delivery failure belongs in the
//    Comms log on Team (the Board's Waiting column until 2026-12-07), with route and dismiss.
// The second fix (a stale queued task held on the Board's Send →) went with the Board; the
// palette's "Start N queued tasks" keeps the same gate (lib/task-staleness).
//
// Assertions are on what was SUBMITTED and what the durable store holds, never on appearance: a
// task that was created and then filtered out of a column looks identical to one never created.
//
// Run against a vite dev server: `npx vite --port 1440` then `node dev/drive-dispatch-hygiene.mjs`.
import { webkit } from 'playwright'

const PORT = process.env.MOCK_PORT || 1440
let failed = 0
const ok = (label, pass, detail) => {
  if (!pass) failed++
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`)
}

const b = await webkit.launch()
const p = await b.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' })
p.on('pageerror', (e) => console.log('ERR', String(e).slice(0, 250)))
await p.goto(`http://localhost:${PORT}/dev/mock.html`, { waitUntil: 'load' })
await p.waitForTimeout(3200)

const openTeam = async () => {
  await p.locator('button[aria-label="Add an agent on the roster"]').click()
  await p.waitForTimeout(800)
  await p.locator('[data-project-tab="team"]').click()
  await p.waitForTimeout(700)
}
/** The Comms log's dispatch rows that carry `text`, by their row id. */
const rowsWith = (text) => p.evaluate((t) => [...document.querySelectorAll('[data-dispatch-row]')]
  .filter((el) => el.textContent?.includes(t)).map((el) => el.getAttribute('data-dispatch-row')), text)
const tasks = () => p.evaluate(() => {
  const ps = JSON.parse(localStorage.getItem('operator.projects') || '[]')
  return (ps.find((x) => x.name === 'operator')?.tasks ?? []).map((t) => t.text)
})
const submits = () => p.evaluate(() => window.__calls.filter((c) => c.fn === 'terminalWrite' && c.data.startsWith('[200~')).length)

// ── 1. A dispatch to a lane that does not exist creates NO task ────────────────────────
await openTeam()
const tasksBefore = await tasks()
await p.evaluate(() => window.__mockDispatch({
  id: 'ghost-1', terminalId: 't0', role: 'archaeology', task: 'code done: shipped the thing',
}))
await p.waitForTimeout(1200)
const tasksAfter = await tasks()
ok('a dispatch naming no lane mints NO durable task',
  tasksAfter.length === tasksBefore.length, { before: tasksBefore.length, after: tasksAfter.length })
ok('…and specifically not one carrying its text',
  !tasksAfter.includes('code done: shipped the thing'))

// It has to be somewhere, though — a delivery failure that vanishes is worse than one filed wrong.
const ghostRows = await rowsWith('code done: shipped the thing')
console.log('1 comms rows:', JSON.stringify(ghostRows))
ok('it surfaces as a row in the Comms log instead', ghostRows.length === 1, ghostRows)
await p.screenshot({ path: '/tmp/hygiene-1-waiting.png' })

// ── 2. The recovery path the backlog row used to provide ───────────────────────────────
// Removing a control must not strand the need behind it: the row could be assigned and sent, so
// the log row has to offer the same. Route it to a real lane and assert a SUBMISSION happened.
const before2 = await submits()
const picker = p.locator(`[data-dispatch-route="${ghostRows[0]}"]`)
const hasPicker = (await picker.count()) > 0
ok('the row carries a lane picker (not a dead row)', hasPicker)
// Guarded: if the card regressed away, every check below is about a control that isn't there —
// that must read as FAILs on their own lines, not as one throw that hides them.
if (hasPicker) {
  await picker.selectOption('code')
  await p.waitForTimeout(1500)
}
const after2 = await submits()
ok('routing it to a real lane actually dispatches', after2 > before2, { before: before2, after: after2 })
// Routing it DOES create a record — that is the point: it is real work on a real lane now, and
// `addRunning` tracks it as running. What must never happen is the unrouted dispatch minting a
// QUEUED row nobody asked for, which step 1 already asserted at the only moment it could.
ok('routing tracks it as running work, not as a queued row',
  (await p.evaluate(() => {
    const ps = JSON.parse(localStorage.getItem('operator.projects') || '[]')
    const t = (ps.find((x) => x.name === 'operator')?.tasks ?? []).find((t) => t.text === 'code done: shipped the thing')
    return t?.status ?? null
  })) !== 'queued')

// ── 3. Dismiss closes the other one ────────────────────────────────────────────────────
await p.evaluate(() => window.__mockDispatch({
  id: 'ghost-2', terminalId: 't0', role: 'nobody', task: 'qa done: nothing to do',
}))
await p.waitForTimeout(1200)
const [ghost2] = await rowsWith('qa done: nothing to do')
const dismiss = p.locator(`[data-dispatch-dismiss="${ghost2}"]`)
ok('an unrouted row can be dismissed', (await dismiss.count()) > 0, { ghost2 })
if (await dismiss.count()) await dismiss.click()
await p.waitForTimeout(900)
// Read the ROW, not the page text: the toast that announced the dispatch also carries the
// task's text. Dismissed, the row stays in the log as declined, with no action left on it.
ok('dismissing leaves it declined, with nothing left to press',
  (await p.locator(`[data-dispatch-row="${ghost2}"] button, [data-dispatch-row="${ghost2}"] select`).count()) === 0)

await b.close()
console.log(failed ? `\n${failed} FAILED` : '\nall checks passed')
process.exit(failed ? 1 : 0)
