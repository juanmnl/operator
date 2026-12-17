import { describe, it, expect } from 'vitest'
import type { Project } from '../../shared/types'
import { emptyDeliveryState, HOP_LIMIT, LANE_SEND_LIMIT, type DeliveryState } from './agent-delivery'
import { dispatchSender } from './dispatch-bus'
import { noteFinishing, type WatchBook } from './retire-watch'
import { laneBusName } from './bus-name'
import {
  resolveDispatch, readDeliveryResult, trackSend, takeSend, SEND_CONFIRM_TTL_MS,
  type BusLane, type DispatchContext, type SendBook,
} from './dispatch-bus'

const ROSTER = [
  { id: 'operator', name: 'Operator' },
  { id: 'code', name: 'Code' },
  { id: 'review', name: 'Review' },
]
const project = (): Project => ({ id: 'p1', name: 'operator', path: '/p', createdAt: '', roster: ROSTER } as Project)

const lane = (roleId: string, o: Partial<BusLane> = {}): BusLane => ({
  id: `t-${roleId}`, projectId: 'p1', roleId, ended: false, claudeSessionId: `uuid-${roleId}`, ...o,
} as BusLane)

const ADDRESSES = new Map([
  ['uuid-code', 'uds:/tmp/cc-socks/2001.sock'],
  ['uuid-review', 'uds:/tmp/cc-socks/2002.sock'],
])

const ctx = (o: Partial<DispatchContext> = {}): DispatchContext => ({
  project: project(),
  lanes: [lane('code'), lane('review')],
  addresses: ADDRESSES,
  brakes: emptyDeliveryState(),
  chatterPaused: false,
  now: 1_000_000,
  ...o,
})

const req = (lane: string, o: Partial<Parameters<typeof resolveDispatch>[0]> = {}) => ({
  lane, task: 'do the thing', fromRoleId: 'operator', fromLabel: 'Operator', projectId: 'p1', ...o,
})

describe('resolveDispatch — an IDLE (running) lane', () => {
  it('answers `send` with the bus address and the wrapped text', () => {
    const { verdict } = resolveDispatch(req('code'), ctx())
    expect(verdict.outcome).toBe('send')
    expect(verdict.to).toBe('uds:/tmp/cc-socks/2001.sock')
    expect(verdict.text).toContain('do the thing')
  })

  it('wraps with the SAME header the pty path types, so the two transports read alike', () => {
    const { verdict } = resolveDispatch(req('code'), ctx())
    // The receiving lane must not be able to tell which transport carried it — that is what lets
    // the sentinel path and the bus path run side by side for a release.
    expect(verdict.text).toMatch(/Operator/)
    expect(verdict.text!.endsWith('do the thing')).toBe(true)
  })

  it('resolves a lane by NAME as well as by id, like the sentinel', () => {
    expect(resolveDispatch(req('Review'), ctx()).verdict.to).toBe('uds:/tmp/cc-socks/2002.sock')
  })
})

describe('resolveDispatch — a lane that is not running', () => {
  it('answers `launching`, and the caller sends NOTHING', () => {
    // A second message to a lane that is still starting is the one that gets silently dropped
    // (project_dispatch_lost_on_lane_launch); Operator delivers the opening brief itself.
    const { verdict } = resolveDispatch(req('code'), ctx({ lanes: [lane('review')] }))
    expect(verdict.outcome).toBe('launching')
    expect(verdict.to).toBeUndefined()
    expect(verdict.text).toBeUndefined()
    expect(verdict.reason).toMatch(/launching/i)
  })

  it('also `launching` for a preset the roster has not got yet — the dispatch is the demand', () => {
    const bare = { ...project(), roster: [{ id: 'operator', name: 'Operator' }] } as Project
    const { verdict } = resolveDispatch(req('qa'), ctx({ project: bare, lanes: [] }))
    expect(verdict.outcome).toBe('launching')
    expect(verdict.reason).toMatch(/preset/i)
  })
})

describe('resolveDispatch — an UNKNOWN lane', () => {
  it('refuses a token that matches no lane and no preset, and names what there is', () => {
    // A typo like `[cod]` must not invent a junk lane.
    const { verdict } = resolveDispatch(req('cod'), ctx())
    expect(verdict.outcome).toBe('refused')
    expect(verdict.reason).toContain('cod')
    expect(verdict.reason).toMatch(/operator, code, review/)
  })

  it('refuses a lane that is running but not yet on the bus, rather than guessing an address', () => {
    // An address assembled from a pid would look valid and refuse to connect.
    const { verdict } = resolveDispatch(req('code'), ctx({ addresses: new Map() }))
    expect(verdict.outcome).toBe('refused')
    expect(verdict.reason).toMatch(/not reachable on the session bus/)
  })

  it('refuses a lane in ANOTHER project — a lane cannot reach outside its own fleet', () => {
    const foreign = [lane('code', { projectId: 'p2' })]
    const { verdict } = resolveDispatch(req('code'), ctx({ lanes: foreign }))
    // It is on the roster, so this is `launching` rather than `unknown` — but it is emphatically
    // not a `send` to the other project's live lane.
    expect(verdict.outcome).not.toBe('send')
    expect(verdict.to).toBeUndefined()
  })
})

describe('resolveDispatch — the routed target comes back with the verdict', () => {
  // Open finding 8: the caller used to re-derive the target by matching `to` back against the
  // address map — a second, weaker resolution of what the router had already decided, which
  // produced nothing on a miss and silently skipped the board entry. Once delivery confirmation
  // existed the same miss skipped the tracking too, so one lookup gated both.
  it('names the lane and its terminal, so nothing has to be reverse-engineered', () => {
    const { verdict } = resolveDispatch(req('code'), ctx())
    expect(verdict.target).toEqual({ roleId: 'code', terminalId: 't-code' })
  })

  it('resolves the target of a NAME-matched dispatch to the same lane the address points at', () => {
    const { verdict } = resolveDispatch(req('Review'), ctx())
    expect(verdict.target?.roleId).toBe('review')
    expect(verdict.target?.terminalId).toBe('t-review')
    expect(verdict.to).toBe(ADDRESSES.get('uuid-review'))
  })

  it('names no target on any outcome that is not a send', () => {
    // A target on a refusal or a launch would invite the caller to file a board row for work
    // that is not going anywhere.
    expect(resolveDispatch(req('cod'), ctx()).verdict.target).toBeUndefined()
    expect(resolveDispatch(req('code'), ctx({ lanes: [lane('review')] })).verdict.target).toBeUndefined()
    expect(resolveDispatch(req('code', { fromRoleId: 'code' }), ctx()).verdict.target).toBeUndefined()
  })
})

describe('resolveDispatch — the AUTHORITY GATE', () => {
  // The hole this closes: `mcp__operator__dispatch` is offered to every lane regardless of role,
  // and the gate had exactly one call site — the sentinel subscription. So the bus path let any
  // lane commission work with no pending-approval record and no toast, which is the one guardrail
  // that decides whether a lane may put work into another lane at all.
  it('HOLDS a non-coordinator lane\'s dispatch instead of sending it', () => {
    const { verdict } = resolveDispatch(req('review', { fromRoleId: 'code', fromLabel: 'Code' }), ctx())
    expect(verdict.outcome).toBe('refused')
    expect(verdict.to).toBeUndefined()
    expect(verdict.text).toBeUndefined()
    expect(verdict.held?.toRoleId).toBe('review')
    expect(verdict.held?.toLabel).toBe('Review')
  })

  it('tells the caller not to retry — a held dispatch is not a transient failure', () => {
    // `refused` also covers a brake and a typo, and a model that reads them alike will retry.
    const { verdict } = resolveDispatch(req('review', { fromRoleId: 'code', fromLabel: 'Code' }), ctx())
    expect(verdict.reason).toMatch(/approval/i)
    expect(verdict.reason).toMatch(/not been delivered/i)
    expect(verdict.reason).toMatch(/do not retry/i)
  })

  it('holds a LAUNCH too — filing work into a project is commissioning it', () => {
    // The most consequential route, so the gate sits before the launch branch rather than after.
    const { verdict } = resolveDispatch(
      req('code', { fromRoleId: 'review', fromLabel: 'Review' }),
      ctx({ lanes: [lane('review')] }),
    )
    expect(verdict.outcome).toBe('refused')
    expect(verdict.held).toBeDefined()
  })

  it('holds an UNKNOWN sender, because an unidentified agent is not a trusted one', () => {
    const { verdict } = resolveDispatch(req('code', { fromRoleId: undefined as unknown as string }), ctx())
    expect(verdict.held).toBeDefined()
  })

  it('lets the COORDINATOR through, which is the whole point of the exception', () => {
    const { verdict } = resolveDispatch(req('code', { fromRoleId: 'operator' }), ctx())
    expect(verdict.outcome).toBe('send')
    expect(verdict.held).toBeUndefined()
  })

  it('charges the hop budget NOTHING for a held dispatch — nothing was delivered', () => {
    const before = ctx()
    const { brakes } = resolveDispatch(req('code', { fromRoleId: 'code' }), before)
    expect(brakes).toBe(before.brakes)
  })

  it('still refuses an unknown lane by NAME rather than holding it, since nothing is commissioned', () => {
    // The sentinel holds `unassigned` because its path files a backlog task; this path files
    // nothing, so naming the roster is the more useful answer to what is usually a typo.
    const { verdict } = resolveDispatch(req('cod', { fromRoleId: 'code' }), ctx())
    expect(verdict.outcome).toBe('refused')
    expect(verdict.held).toBeUndefined()
    expect(verdict.reason).toMatch(/operator, code, review/)
  })
})

describe('resolveDispatch — the brakes', () => {
  it('refuses when the human has paused agent chatter, and creates nothing', () => {
    const { verdict } = resolveDispatch(req('code'), ctx({ chatterPaused: true }))
    expect(verdict.outcome).toBe('refused')
    expect(verdict.reason).toMatch(/brake/i)
    expect(verdict.taskId).toBeUndefined()
  })

  it('refuses once the hop chain is exhausted', () => {
    // The brake exists to stop a runaway, and it is the one rule a server process re-deriving
    // state from disk could not have applied — which is why the app answers, not the server.
    let brakes: DeliveryState = emptyDeliveryState()
    let last = resolveDispatch(req('code'), ctx({ brakes }))
    for (let i = 0; i < HOP_LIMIT + 2; i++) {
      brakes = last.brakes
      last = resolveDispatch(req('code'), ctx({ brakes }))
    }
    expect(last.verdict.outcome).toBe('refused')
    expect(last.verdict.reason).toMatch(/brake/i)
  })

  it('returns the ADVANCED brake state on a send, so the next call sees this one', () => {
    const before = ctx()
    const { brakes } = resolveDispatch(req('code'), before)
    expect(brakes).not.toBe(before.brakes)
  })

  it('leaves the brake state untouched when the lane does not exist at all', () => {
    // Nothing was attempted, so nothing should be counted against the sender.
    const before = ctx()
    const { brakes } = resolveDispatch(req('cod'), before)
    expect(brakes).toBe(before.brakes)
  })
})

describe('resolveDispatch — brakes are per project, and count only what could be sent', () => {
  // Audit 2026-09-14: every project's coordinator is `operator`, and keyed by role alone they
  // shared one budget — three projects' ordinary traffic braked all three coordinators.
  it('does not let one project\'s coordinator spend another project\'s budget', () => {
    const p2 = { ...project(), id: 'p2' } as Project
    // Ten minutes apart, so the pair brake never trips first and this measures the send budget.
    const p2ctx = (brakes: DeliveryState, i: number) =>
      ctx({ project: p2, lanes: [lane('code', { projectId: 'p2' })], brakes, now: 1_000_000 + i * 600_000 })
    let brakes: DeliveryState = emptyDeliveryState()
    for (let i = 0; i < LANE_SEND_LIMIT; i++) {
      const r = resolveDispatch(req('code', { projectId: 'p2' }), p2ctx(brakes, i))
      expect(r.verdict.outcome).toBe('send')
      brakes = r.brakes
    }
    const p2next = resolveDispatch(req('code', { projectId: 'p2' }), p2ctx(brakes, LANE_SEND_LIMIT))
    expect(p2next.verdict.outcome).toBe('refused')
    expect(p2next.verdict.brake).toBe('hop-limit')
    // Named for a person, not by its internal key.
    expect(p2next.verdict.reason).toContain('"Operator" has sent')
    expect(p2next.verdict.reason).not.toContain('p2/')

    const p1 = resolveDispatch(req('code'), ctx({ brakes, now: 1_000_000 + (LANE_SEND_LIMIT + 1) * 600_000 }))
    expect(p1.verdict.outcome).toBe('send')
  })

  it('names the brake on a brake refusal', () => {
    expect(resolveDispatch(req('code'), ctx({ chatterPaused: true })).verdict.brake).toBe('paused')
    expect(resolveDispatch(req('cod'), ctx()).verdict.brake).toBeUndefined()
  })

  it('charges nothing for a lane that is running but not on the bus yet', () => {
    const before = ctx({ addresses: new Map() })
    expect(resolveDispatch(req('code'), before).brakes).toBe(before.brakes)
  })

  it('sends a long task whole: SendMessage types nothing, so the pty cap does not apply', () => {
    const long = 'x'.repeat(5000)
    const { verdict } = resolveDispatch(req('code', { task: long }), ctx())
    expect(verdict.text!.endsWith(long)).toBe(true)
    expect(verdict.text).not.toMatch(/truncated/)
  })
})

// The tailer records the lane's own `SendMessage` result as the dispatch's delivery outcome.
// This replaces the pty watchdog, which had no confirmation at all — it typed bytes and inferred
// delivery from whether a turn started.
describe('readDeliveryResult — the tool_result → task outcome mapping', () => {
  it('reads a success and keeps the CLI\'s message id', () => {
    const r = readDeliveryResult('{"success":true,"msg_id":"f0bfaf7d-b871-44fa-aad3-82f61e43dabe"}')
    expect(r.outcome).toBe('delivered')
    expect(r.detail).toBe('f0bfaf7d-b871-44fa-aad3-82f61e43dabe')
  })

  it('reads a structured failure and keeps the CLI\'s own sentence, unparaphrased', () => {
    const r = readDeliveryResult('{"success":false,"message":"no such agent: review"}')
    expect(r.outcome).toBe('failed')
    expect(r.detail).toBe('no such agent: review')
  })

  it('treats anything unrecognised as FAILED, never as delivered', () => {
    // A dispatch wrongly marked delivered is the exact failure this change exists to end, so the
    // ambiguous cases fall to the safe side.
    for (const raw of ['', '   ', 'null', '{"weird":1}', 'some prose about nothing']) {
      expect(readDeliveryResult(raw).outcome).toBe('failed')
    }
    expect(readDeliveryResult(undefined).outcome).toBe('failed')
  })

  it('still reads a non-JSON success line, and carries the text', () => {
    const r = readDeliveryResult('Message queued for delivery to code at its next tool round.')
    expect(r.outcome).toBe('delivered')
    expect(r.detail).toContain('queued')
  })

  it('caps the detail it keeps, so a huge result cannot ride into the task row', () => {
    const r = readDeliveryResult('x'.repeat(5000))
    expect(r.detail!.length).toBeLessThanOrEqual(200)
  })
})

// Review found both halves of this in the first version, which kept ONE entry per address.
// These are the two failures it named, plus the expiry that keeps a stale entry from being
// claimed by an unrelated send much later.
describe('the send book — which SendMessage result belongs to which dispatch', () => {
  const book = (): SendBook => new Map()
  const entry = (taskId: string, at = 1_000) => ({ taskId, projectId: 'p1', at })

  it('keeps TWO dispatches to the same lane apart, oldest first', () => {
    // The first bug: the second `set` overwrote the first, so that task never got a verdict.
    const b = book()
    trackSend(b, 't-code', 'uds:/a.sock', entry('task-1'))
    trackSend(b, 't-code', 'uds:/a.sock', entry('task-2'))
    expect(takeSend(b, 't-code', 'uds:/a.sock', 1_000)?.taskId).toBe('task-1')
    expect(takeSend(b, 't-code', 'uds:/a.sock', 1_000)?.taskId).toBe('task-2')
    expect(takeSend(b, 't-code', 'uds:/a.sock', 1_000)).toBeUndefined()
  })

  it('will not let ANOTHER lane\'s send to the same address claim the dispatch', () => {
    // The second bug: a send made for a lane's own reasons consumed the entry and could mark a
    // delivered dispatch abandoned.
    const b = book()
    trackSend(b, 't-operator', 'uds:/a.sock', entry('task-1'))
    expect(takeSend(b, 't-review', 'uds:/a.sock', 1_000)).toBeUndefined()
    expect(takeSend(b, 't-operator', 'uds:/a.sock', 1_000)?.taskId).toBe('task-1')
  })

  it('does not confuse two addresses from the same sender', () => {
    const b = book()
    trackSend(b, 't-op', 'uds:/a.sock', entry('task-a'))
    trackSend(b, 't-op', 'uds:/b.sock', entry('task-b'))
    expect(takeSend(b, 't-op', 'uds:/b.sock', 1_000)?.taskId).toBe('task-b')
    expect(takeSend(b, 't-op', 'uds:/a.sock', 1_000)?.taskId).toBe('task-a')
  })

  it('consumes an entry ONCE, so a replayed result cannot re-judge a decided task', () => {
    // A transcript re-read replays every SendMessage in the file.
    const b = book()
    trackSend(b, 't-op', 'uds:/a.sock', entry('task-1'))
    expect(takeSend(b, 't-op', 'uds:/a.sock', 1_000)).toBeDefined()
    expect(takeSend(b, 't-op', 'uds:/a.sock', 1_000)).toBeUndefined()
  })

  it('expires an entry rather than letting a much later send claim it', () => {
    // Failing toward "never judged" — the task keeps whatever status it has — beats judging it
    // on the result of something unrelated.
    const b = book()
    trackSend(b, 't-op', 'uds:/a.sock', entry('task-1', 0))
    expect(takeSend(b, 't-op', 'uds:/a.sock', SEND_CONFIRM_TTL_MS + 1)).toBeUndefined()
  })

  it('a stale entry does not shield the live one behind it', () => {
    const b = book()
    trackSend(b, 't-op', 'uds:/a.sock', entry('stale', 0))
    trackSend(b, 't-op', 'uds:/a.sock', entry('live', SEND_CONFIRM_TTL_MS))
    expect(takeSend(b, 't-op', 'uds:/a.sock', SEND_CONFIRM_TTL_MS + 1)?.taskId).toBe('live')
  })

  it('leaves no empty queues behind, so the book cannot grow without bound', () => {
    const b = book()
    trackSend(b, 't-op', 'uds:/a.sock', entry('task-1'))
    takeSend(b, 't-op', 'uds:/a.sock', 1_000)
    expect(b.size).toBe(0)
  })
})

// X5 (dev/results/lane-instances-and-message-mixing-2026-09-25.md): the sender's project came from
// the request and its role from whatever tab now has that terminal id.
describe('dispatchSender — the request speaks for itself', () => {
  const tabs = [{ id: 't3', projectId: 'mantel', roleId: 'code' }]

  it('takes project and role from the request, not from a tab of another project with the same id', () => {
    // A request left from a previous run: t3 was uwazi's design then, and is mantel's code now.
    const s = dispatchSender({ terminalId: 't3', projectId: 'uwazi', roleId: 'design' }, tabs)
    expect(s).toEqual({ projectId: 'uwazi', fromRoleId: 'design', srcTab: undefined })
  })

  it('never borrows the role of a tab stamped with another project', () => {
    const s = dispatchSender({ terminalId: 't3', projectId: 'uwazi' }, tabs)
    expect(s.fromRoleId).toBe('unknown')
    expect(s.srcTab).toBeUndefined()
  })

  it('fills a gap from the tab only when the tab agrees with the request', () => {
    expect(dispatchSender({ terminalId: 't3', projectId: 'mantel' }, tabs)).toMatchObject({ projectId: 'mantel', fromRoleId: 'code' })
    expect(dispatchSender({ terminalId: 't3' }, tabs)).toMatchObject({ projectId: 'mantel', fromRoleId: 'code' })
  })
})

describe('resolveDispatch — a lane that released its worktree', () => {
  const releasedCode = (phase: string | undefined, o: Partial<BusLane> = {}) => lane('code', { released: true, phase, ...o })

  it('answers `launching` for an idle released lane: Operator retires it and starts a fresh one', () => {
    const { verdict, brakes } = resolveDispatch(req('code'), ctx({ lanes: [releasedCode('waiting'), lane('review')] }))
    expect(verdict.outcome).toBe('launching')
    expect(verdict.reason).toMatch(/released its worktree and is idle/)
    expect(verdict.to).toBeUndefined()
    // A launch is not a message: nothing charged.
    expect(brakes).toEqual(emptyDeliveryState())
  })

  it('refuses a busy released lane, promises one idle message, charges nothing, and names the lane to watch', () => {
    for (const phase of ['running', 'compacting', 'asking']) {
      const { verdict, brakes } = resolveDispatch(req('code'), ctx({ lanes: [releasedCode(phase)] }))
      expect(verdict.outcome, phase).toBe('refused')
      expect(verdict.reason).toMatch(/still finishing its turn.*Operator will message you once when it is idle/)
      expect(verdict.reason).toMatch(/do not ask the user to close it/)
      expect(verdict.finishing).toEqual({ roleId: 'code', roleName: 'Code', laneTerminalId: 't-code', unseen: false })
      expect(verdict.brake).toBeUndefined()
      expect(verdict.held).toBeUndefined()
      expect(brakes).toEqual(emptyDeliveryState())
    }
  })

  // M1: the second call while the watch is open is told it was already refused, not invited back.
  it('a REPEAT while the watch is open says the message is already promised', () => {
    const book: WatchBook = new Map()
    noteFinishing(book, { projectId: 'p1', roleId: 'code', roleName: 'Code', laneTerminalId: 't-code', notify: 't-operator', now: 1 })
    const { verdict } = resolveDispatch(req('code'), ctx({ lanes: [releasedCode('running')], finishing: book }))
    expect(verdict.outcome).toBe('refused')
    expect(verdict.reason).toMatch(/already refused \(2 times\).*Do not dispatch to it again before then/)
  })

  it('a lane settling after activity is not retired yet: it is `finishing`', () => {
    const { verdict } = resolveDispatch(req('code'), ctx({ lanes: [releasedCode('waiting', { settling: true })] }))
    expect(verdict.outcome).toBe('refused')
    expect(verdict.finishing?.unseen).toBe(false)
  })

  it('an UNSEEN released lane (no phase) is never ended, and the reason promises one message instead', () => {
    const { verdict } = resolveDispatch(req('code'), ctx({ lanes: [releasedCode(undefined)] }))
    expect(verdict.outcome).toBe('refused')
    expect(verdict.finishing?.unseen).toBe(true)
    expect(verdict.reason).toMatch(/cannot read its state, so it will not end it/)
  })

  it('still HOLDS a non-coordinator\'s dispatch to a released lane, and says approving it would end that lane', () => {
    const { verdict } = resolveDispatch(req('code', { fromRoleId: 'review' }), ctx({ lanes: [releasedCode('waiting')] }))
    expect(verdict.outcome).toBe('refused')
    expect(verdict.held).toMatchObject({ toRoleId: 'code', retires: true })
    const busy = resolveDispatch(req('code', { fromRoleId: 'review' }), ctx({ lanes: [releasedCode('running')] })).verdict
    expect(busy.held?.retires).toBe(false)
  })

  it('sends as before to a lane with no release', () => {
    const { verdict } = resolveDispatch(req('code'), ctx({ lanes: [lane('code', { phase: 'waiting' })] }))
    expect(verdict.outcome).toBe('send')
  })
})

// R2-1: `mcp__operator__reply` shares the request table with dispatch. A reply is a message: it
// never launches, retires or opens a finishing watch, and it is marked as a reply.
describe('resolveDispatch — a REPLY', () => {
  const reply = (laneTok: string, o: Partial<Parameters<typeof resolveDispatch>[0]> = {}) => req(laneTok, { kind: 'reply', task: 'merged, thanks', ...o })

  it('to an idle RELEASED lane is sent to it as a reply, not a retire', () => {
    const { verdict } = resolveDispatch(reply('code'), ctx({ lanes: [lane('code', { released: true, phase: 'waiting' })] }))
    expect(verdict.outcome).toBe('send')
    expect(verdict.to).toBe('uds:/tmp/cc-socks/2001.sock')
    expect(verdict.text).toBe('[Operator · reply from Operator] merged, thanks')
  })

  it('to a BUSY released lane is sent too, with no finishing watch', () => {
    const { verdict } = resolveDispatch(reply('code'), ctx({ lanes: [lane('code', { released: true, phase: 'running' })] }))
    expect(verdict.outcome).toBe('send')
    expect(verdict.finishing).toBeUndefined()
  })

  it('to a lane that is not running is refused: a reply never starts a lane', () => {
    const { verdict } = resolveDispatch(reply('code'), ctx({ lanes: [lane('review')] }))
    expect(verdict.outcome).toBe('refused')
    expect(verdict.reason).toMatch(/A reply never starts a lane/)
    // Nor for a preset the roster lacks.
    expect(resolveDispatch(reply('design'), ctx()).verdict.outcome).toBe('refused')
  })

  it('from a non-coordinator is delivered under the brakes, not held: a reply commissions nothing', () => {
    const { verdict } = resolveDispatch(reply('code', { fromRoleId: 'review', fromLabel: 'Review' }), ctx())
    expect(verdict.outcome).toBe('send')
    expect(verdict.held).toBeUndefined()
    expect(verdict.text).toBe('[Operator · reply from Review] merged, thanks')
  })

  it('is still subject to the brakes', () => {
    const { verdict } = resolveDispatch(reply('code'), ctx({ chatterPaused: true }))
    expect(verdict.outcome).toBe('refused')
    expect(verdict.brake).toBe('paused')
  })

  it('a DISPATCH keeps the message prefix', () => {
    expect(resolveDispatch(req('code'), ctx()).verdict.text).toBe('[Operator · message from Operator] do the thing')
  })
})

// R3-1: a reply is labelled with its sender's name. A caller with no roster role must not reach a
// lane labelled "reply from Operator".
describe('resolveDispatch — a REPLY from a caller with no roster role', () => {
  const reply = (o: Partial<Parameters<typeof resolveDispatch>[0]>) => req('code', { kind: 'reply', task: 'hi', ...o })

  it('is refused, for an unknown role and for a role no longer on the roster', () => {
    for (const fromRoleId of ['unknown', 'design']) {
      const { verdict, brakes } = resolveDispatch(reply({ fromRoleId, fromLabel: 'Operator' }), ctx())
      expect(verdict.outcome, fromRoleId).toBe('refused')
      expect(verdict.reason).toMatch(/cannot tell which lane of this project you are/)
      expect(verdict.text).toBeUndefined()
      expect(brakes).toEqual(emptyDeliveryState())
    }
  })

  it('a roster lane still replies', () => {
    expect(resolveDispatch(reply({ fromRoleId: 'review', fromLabel: 'Review' }), ctx()).verdict.outcome).toBe('send')
  })
})

// Idle-lane suspension (lib/idle-suspend): the lane exists, its CLI was ended to free memory, and
// it has no bus address until it is resumed.
describe('resolveDispatch — a lane SUSPENDED while idle', () => {
  const asleep = lane('code', { id: 'suspended:k-code', ended: true, suspended: true, claudeSessionId: undefined })

  it('a dispatch launches, and says it is resuming the lane', () => {
    const { verdict } = resolveDispatch(req('code'), ctx({ lanes: [asleep, lane('review')] }))
    expect(verdict.outcome).toBe('launching')
    expect(verdict.to).toBeUndefined()
    expect(verdict.reason).toMatch(/suspended while idle; Operator is resuming it/)
  })

  it('a reply resumes the lane with the message, so the caller sends nothing', () => {
    const { verdict } = resolveDispatch(req('code', { kind: 'reply', task: 'merged, thanks' }), ctx({ lanes: [asleep, lane('review')] }))
    expect(verdict.outcome).toBe('launching')
    expect(verdict.to).toBeUndefined()
    expect(verdict.wake).toEqual({ terminalId: 'suspended:k-code', text: '[Operator · reply from Operator] merged, thanks' })
  })

  it('a reply to it is still subject to the brakes', () => {
    const { verdict } = resolveDispatch(req('code', { kind: 'reply' }), ctx({ lanes: [asleep], chatterPaused: true }))
    expect(verdict.outcome).toBe('refused')
    expect(verdict.brake).toBe('paused')
    expect(verdict.wake).toBeUndefined()
  })
})

describe('resolveDispatch — a running lane whose tab has no Claude session id (2026-12-17)', () => {
  // mantel Code, woken by a dispatch: its tab never got its session id, and two dispatches 26 minutes
  // later were refused while its pty's descriptor named the right session, name and socket.
  const woken = lane('code', { claudeSessionId: undefined })

  it('is reached by its own process\'s address', () => {
    const byTerminal = new Map([['t-code', { address: 'uds:/tmp/cc-socks/95555.sock' }]])
    const { verdict } = resolveDispatch(req('code'), ctx({ lanes: [woken], byTerminal }))
    expect(verdict.outcome).toBe('send')
    expect(verdict.to).toBe('uds:/tmp/cc-socks/95555.sock')
  })

  it('a refusal names the bus name the lane was started with', () => {
    const byTerminal = new Map([['t-review', { address: 'uds:/tmp/cc-socks/1.sock' }]])
    const { verdict } = resolveDispatch(req('code'), ctx({ lanes: [woken], byTerminal, addresses: new Map() }))
    expect(verdict.outcome).toBe('refused')
    expect(verdict.reason).toMatch(/not reachable on the session bus/)
    expect(verdict.reason).toContain(`"${laneBusName(project(), 'code')}"`)
    expect(verdict.reason).toMatch(/SendMessage/)
  })

  it('names the second lane of a role by its instance', () => {
    const { verdict } = resolveDispatch(req('code'), ctx({ lanes: [lane('code', { claudeSessionId: undefined, fanIndex: 2 })], addresses: new Map() }))
    expect(verdict.reason).toContain(`"${laneBusName(project(), 'code', 2)}"`)
  })

  it('the tab\'s own id still comes first', () => {
    const byTerminal = new Map([['t-code', { address: 'uds:/tmp/cc-socks/9.sock' }]])
    expect(resolveDispatch(req('code'), ctx({ byTerminal })).verdict.to).toBe('uds:/tmp/cc-socks/2001.sock')
  })
})
