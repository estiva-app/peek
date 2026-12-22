import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@estiva-app/identity', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // A fresh signature per call, as Estiva ID gives, so a test can tell one ask's auth from the next.
  signViaEstivaId: vi.fn(async (event: object) => ({ ...event, id: 'id', sig: `sig-${(signatures.count += 1)}` })),
}))
vi.mock('./deviceCopy', () => ({ keepRelayAnswer: vi.fn() }))
// What the error reports hear of a refused write (PROD-5); `throws` makes the listener break.
const heard = vi.hoisted(() => ({ codes: [] as string[], throws: false }))
vi.mock('@/lib/failureReports', () => ({
  heardRefusal: (code: string) => {
    if (heard.throws) throw new Error('reporter broke')
    heard.codes.push(code)
  },
}))
const signatures = vi.hoisted(() => ({ count: 0 }))

import { publishSigned, queryRelay, queryRelayTimes, resetReadsOnTheWayForTests, setSocketReader, type SocketReader } from './bridge'
import { describeRelayFailure, RelayReadError } from './relayRead'

const ME = 'a'.repeat(64)
type Answer = { ok: boolean; events: never[] }

beforeEach(() => resetReadsOnTheWayForTests())

/*
  What a request over the web tells the page's open tally about itself, should it be the open's slowest (EVE-9;
  record a-page-open-timing-also-carries-its-slowest-relay-request): a read says it is one over the web and the
  event kinds its filters name, and nothing else of them; a publish says nothing of itself.
*/
describe('what a request over the web tells the open tally', () => {
  const KEY = Symbol.for('estiva.open-tally')
  let told: { kind: string; ask: unknown }[]

  beforeEach(() => {
    setSocketReader(null)
    told = []
    ;(globalThis as Record<symbol, unknown>)[KEY] = {
      waiting: (kind: string, ask: unknown) => {
        told.push({ kind, ask })
        return () => {}
      },
    }
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })))
  })

  afterEach(() => {
    delete (globalThis as Record<symbol, unknown>)[KEY]
    vi.unstubAllGlobals()
  })

  it('a read says it is a web read and names its event kinds, never its teams, people or ids', async () => {
    await queryRelay(
      'https://relay',
      [
        { kinds: [1059, 9], '#h': ['plantedteam'] },
        { kinds: [9], authors: ['plantedauthor'], ids: ['plantedid'] },
      ],
      'token',
      ME,
    )
    expect(told.filter((t) => t.kind === 'relay')).toEqual([{ kind: 'relay', ask: { lane: 'web', kinds: [9, 1059] } }])
    expect(JSON.stringify(told)).not.toContain('planted')
  })

  it('a publish says nothing of itself', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })))
    await publishSigned('https://relay', { id: 'e1', kind: 9, content: 'plantedtitle', tags: [] } as never, 'token', ME).catch(() => {})
    const relay = told.filter((t) => t.kind === 'relay')
    expect(relay.length).toBeGreaterThan(0)
    for (const t of relay) expect(t.ask).toBeUndefined()
  })
})

/*
  A team opened from the Desk asked one file list five times within a second, and its times read twice 2 ms apart,
  162 KB each (THE-19): the screens that each draw a part of it ask the same question at once.
*/
describe('the same read asked again while its answer is on the way (THE-19)', () => {
  const EVENT = { id: 'e1', kind: 9 }
  let posts: string[]
  let answer: (() => void)[]

  beforeEach(() => {
    setSocketReader(null)
    posts = []
    answer = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        posts.push(init.body)
        await new Promise<void>((resolve) => answer.push(resolve))
        return new Response(JSON.stringify(init.body.includes('times') ? { times: [] } : [EVENT]), { status: 200 })
      }),
    )
  })

  afterEach(() => vi.unstubAllGlobals())

  const settle = async () => {
    for (let i = 0; i < 20 && answer.length === 0; i++) await Promise.resolve()
    answer.splice(0).forEach((resolve) => resolve())
  }

  it('is sent once, and both readers get the whole answer', async () => {
    const first = queryRelay('https://relay', [{ kinds: [9], '#h': ['team'] }], 'token', ME)
    const second = queryRelay('https://relay', [{ kinds: [9], '#h': ['team'] }], 'token', ME)
    await settle()
    await expect(first).resolves.toMatchObject({ ok: true, events: [EVENT] })
    await expect(second).resolves.toMatchObject({ ok: true, events: [EVENT] })
    expect(posts).toHaveLength(1)
  })

  const reads = () => posts.filter((body) => body.includes('"kinds":[9]}]')).length

  it('is sent again once its answer came: a read before a write must see what is there now', async () => {
    const first = queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    await settle()
    await first
    const again = queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    await settle()
    await again
    expect(reads()).toBe(2)
  })

  it('a fetch by id is answered by its answer for 15 s after it came, and sent again after that', async () => {
    const fetches = () => posts.filter((body) => body.includes('"ids"')).length
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const first = queryRelay('https://relay', [{ ids: ['e1'] }], 'token', ME)
      await settle()
      await first
      vi.setSystemTime(Date.now() + 14_000)
      await expect(queryRelay('https://relay', [{ ids: ['e1'] }], 'token', ME)).resolves.toMatchObject({ events: [EVENT] })
      expect(fetches()).toBe(1)
      vi.setSystemTime(Date.now() + 2_000)
      const later = queryRelay('https://relay', [{ ids: ['e1'] }], 'token', ME)
      await settle()
      await later
      expect(fetches()).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('is sent again when asked after a write from this tab, which it must be able to see', async () => {
    const before = queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    await settle()
    await before
    const write = publishSigned('https://relay', { id: 'w', kind: 9 } as never, 'token', ME)
    const afterWrite = queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    await settle()
    await settle()
    await Promise.all([write, afterWrite])
    expect(reads()).toBe(2)
  })

  it('a read made after a write is sent again, never joined to one sent while the write was on the way', async () => {
    const write = publishSigned('https://relay', { id: 'w', kind: 9 } as never, 'token', ME)
    const during = queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    for (let i = 0; i < 40 && answer.length < 2; i++) await Promise.resolve()
    const theWrite = posts.findIndex((body) => body.includes('"id":"w"'))
    answer.splice(theWrite, 1)[0]()
    await write
    const after = queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    await settle()
    await settle()
    await Promise.all([during, after])
    expect(reads()).toBe(2)
  })

  it('a refused answer does not stand: the next ask reads again', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
      posts.push(init.body)
      return new Response(JSON.stringify({ error: 'restricted: not a member' }), { status: 403 })
    }))
    await queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    await queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    expect(reads()).toBe(2)
  })

  it('a times read naming the same files in another order is sent once for both', async () => {
    const first = queryRelayTimes('https://relay', [{ fields: 'times', kinds: [30842], '#d': ['a', 'b'] }], 'token', ME)
    const second = queryRelayTimes('https://relay', [{ '#d': ['b', 'a'], kinds: [30842], fields: 'times' }], 'token', ME)
    await settle()
    await Promise.all([first, second])
    expect(posts).toHaveLength(1)
  })
})

/*
  Every reopen asked the times read in full: six reads, about 170 KB as Miky (THE-21, 30 Nov). A times answer only grows
  (SPEC §6.13), so a page load after one that asked it sends only plain reads of what is newer.
*/
describe('a times read asked on an earlier page load (THE-21)', () => {
  const TEAM = 'team-1'
  const PARENT = `30850:${ME}:p1`
  const FILTER = { fields: 'times', kinds: [30851], '#a': [PARENT], limit: 1000 }
  const ROW = { a: `30851:${ME}:i1`, created_at: 1_790_000_000, h: TEAM, under: PARENT, changes: [] }
  let posts: string[]
  const kept = new Map<string, string>()

  beforeEach(() => {
    posts = []
    kept.clear()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        posts.push(init.body)
        if (init.body.includes('"times"')) return new Response(JSON.stringify({ times: [ROW] }), { status: 200 })
        const roster = { id: 'r1', pubkey: 'f'.repeat(64), created_at: 1, kind: 39002, tags: [['d', TEAM], ['p', ME]], content: '', sig: 's' }
        return new Response(JSON.stringify(init.body.includes('39002') ? [roster] : []), { status: 200 })
      }),
    )
  })

  afterEach(() => vi.unstubAllGlobals())

  /** A page load: the modules start again, the device's storage stays. */
  async function pageLoad() {
    vi.resetModules()
    const bridge = await import('./bridge')
    bridge.setSocketReader(null)
    return bridge
  }

  it('is answered on the next page load without asking the times read again, and says the same rows', async () => {
    const first = await pageLoad()
    await expect(first.queryRelayTimes('https://relay', [FILTER], 'token', ME)).resolves.toEqual([ROW])
    posts = []
    const next = await pageLoad()
    await expect(next.queryRelayTimes('https://relay', [FILTER], 'token', ME)).resolves.toEqual([ROW])
    expect(posts.filter((body) => body.includes('"times"'))).toEqual([])
    expect(posts.some((body) => body.includes('"since"'))).toBe(true)
  })
})

/*
  A read the loader sends over HTTP cannot be taken back once it is on the wire,
  and a click 1 s after Desk that found one there drew 200–300 ms later (PEE-5).
  So it waits until the person's own reads have been quiet for 2 s, at most 8 s.
*/
describe("the loader's HTTP reads (PEE-5)", () => {
  let posts: number[]

  beforeEach(() => {
    vi.useFakeTimers()
    posts = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        posts.push(Date.now())
        return new Response('[]', { status: 200 })
      }),
    )
  })

  afterEach(() => {
    setSocketReader(null)
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  /** The socket answers a click when the test says so, and hands every `ahead` read to HTTP. */
  function socketHoldingClicks() {
    const open: ((answer: Answer) => void)[] = []
    const reader: SocketReader = async (_relay, _filters, _pubkey, { lane } = {}) =>
      lane === 'ahead' ? null : new Promise<Answer>((resolve) => open.push(resolve))
    setSocketReader(reader)
    return { answerClicks: () => open.splice(0).forEach((resolve) => resolve({ ok: true, events: [] })) }
  }

  it('a `post` read asks for many files’ newest in one filter; the person’s own read asks as it came (PEE-109)', async () => {
    const filters = Array.from({ length: 150 }, (_, i) => ({ kinds: [1111], '#A': [`file-${i}`], limit: 1 }))
    const asked: number[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string }) => {
      if (!String(url).endsWith('/query')) return new Response(JSON.stringify({ event: {} }))
      asked.push(JSON.parse(init.body).length)
      return new Response(JSON.stringify([{ id: 'x', kind: 1111, pubkey: ME, created_at: 1, tags: [['A', 'file-3']], content: '', sig: '' }]))
    }))
    expect((await queryRelay('https://relay', filters, 'token', ME, 'post')).events.map((event) => event.id)).toEqual(['x'])
    await queryRelay('https://relay', filters, 'token', ME)
    expect(asked).toEqual([2, 150])
  })

  it('a `post` read goes over HTTP at once, while the person’s reads hold the connection, and asks it nothing (PEE-109)', async () => {
    const socket = socketHoldingClicks()
    const click = queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    const early = queryRelay('https://relay', [{ kinds: [1851] }], 'token', ME, 'post')
    const times = queryRelayTimes('https://relay', [{ fields: 'times', kinds: [30851] }], 'token', ME, 'post').catch(() => [])
    await vi.advanceTimersByTimeAsync(0)
    await expect(early).resolves.toMatchObject({ ok: true })
    expect(posts).toHaveLength(2)
    socket.answerClicks()
    await vi.advanceTimersByTimeAsync(3_000)
    await Promise.all([click, times])
    expect(posts).toHaveLength(2)
  })

  it('waits while a click read is open, then for 2 s of quiet', async () => {
    const socket = socketHoldingClicks()
    const click = queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    const ahead = queryRelay('https://relay', [{ kinds: [1] }], 'token', ME, 'ahead')

    await vi.advanceTimersByTimeAsync(1_500)
    expect(posts).toHaveLength(0)
    socket.answerClicks()
    await vi.advanceTimersByTimeAsync(1_800)
    expect(posts).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(400)
    expect(posts).toHaveLength(1)
    await expect(ahead).resolves.toMatchObject({ ok: true })
    await click
  })

  it('goes after 8 s however busy the click lane stays', async () => {
    const socket = socketHoldingClicks()
    const click = queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    const ahead = queryRelay('https://relay', [{ kinds: [1] }], 'token', ME, 'ahead')

    await vi.advanceTimersByTimeAsync(7_800)
    expect(posts).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(400)
    expect(posts).toHaveLength(1)
    await expect(ahead).resolves.toMatchObject({ ok: true })
    socket.answerClicks()
    await click
  })

  it('goes at once when the person joins it while it waits', async () => {
    const socket = socketHoldingClicks()
    const click = queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    let lane: 'ahead' | 'click' = 'ahead'
    const ahead = queryRelay('https://relay', [{ kinds: [1] }], 'token', ME, () => lane)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(posts).toHaveLength(0)
    lane = 'click'
    await vi.advanceTimersByTimeAsync(200)
    expect(posts).toHaveLength(1)
    await expect(ahead).resolves.toMatchObject({ ok: true })
    socket.answerClicks()
    await click
  })

  it("never holds a click's own HTTP read", async () => {
    socketHoldingClicks()
    const busy = queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    await vi.advanceTimersByTimeAsync(0) // on the socket, held there
    setSocketReader(async () => null)
    const click = queryRelay('https://relay', [{ kinds: [7] }], 'token', ME)

    await vi.advanceTimersByTimeAsync(0)
    expect(posts).toHaveLength(1)
    await expect(click).resolves.toMatchObject({ ok: true })
    void busy
  })
})

/*
  A relay too busy to answer says so with a 503 (a 502 from the proxy while it
  restarts). Peek asks again quietly, as the protocol's client does, and only a
  relay that stays busy reaches the person, in the same words as every app.
  why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-busy-relay-says-it-is-busy.md
*/
describe('a busy relay (APP-9)', () => {
  type Answer = () => Response
  const json = (status: number, body: unknown, headers: Record<string, string> = {}): Answer => () =>
    new Response(JSON.stringify(body), { status, headers })
  const BUSY = json(503, { error: 'relay busy, retry shortly' })
  const EVENT = { id: 'e1', kind: 9 }

  /** The relay answers each ask in turn, the last answer for every ask after; what each ask sent is kept. */
  function relayAnswering(...answers: Answer[]) {
    const asks: { path: string; auth: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { headers: Record<string, string> }) => {
        asks.push({ path: new URL(url).pathname, auth: init.headers.authorization })
        return answers[Math.min(asks.length - 1, answers.length - 1)]()
      }),
    )
    return asks
  }

  /** What the person reads when a read fails for `reason`. */
  const lineFor = (reason: string) => describeRelayFailure(new RelayReadError(reason).kind)

  beforeEach(() => {
    vi.useFakeTimers()
    setSocketReader(null)
  })

  afterEach(() => {
    setSocketReader(null)
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('is asked again quietly over HTTP, each time with fresh auth, and the read draws what it then sends', async () => {
    const asks = relayAnswering(BUSY, () => new Response('Bad Gateway', { status: 502 }), json(200, [EVENT]))
    const read = queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(read).resolves.toMatchObject({ ok: true, events: [EVENT] })
    expect(asks).toHaveLength(3)
    expect(new Set(asks.map((ask) => ask.auth)).size).toBe(3)
  })

  it('a read the relay stays busy for is asked four times, then shows what was already saved', async () => {
    const asks = relayAnswering(BUSY)
    const read = queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    await vi.advanceTimersByTimeAsync(10_000)
    const answer = await read
    expect(answer).toMatchObject({ ok: false, events: [] })
    expect(lineFor(answer.reason ?? '')).toBe('Wait a moment…')
    expect(asks).toHaveLength(4)
    expect(new Set(asks.map((ask) => ask.auth)).size).toBe(4)
  })

  it('a busy relay that names a wait (Retry-After) is not asked again before it', async () => {
    const asks = relayAnswering(json(503, { error: 'relay busy, retry shortly' }, { 'retry-after': '5' }), json(200, [EVENT]))
    const read = queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    await vi.advanceTimersByTimeAsync(4_900)
    expect(asks).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(read).resolves.toMatchObject({ ok: true, events: [EVENT] })
    expect(asks).toHaveLength(2)
  })

  it('a quota refusal sent as a 503 is asked once, not as busy, and reads as the relay being busy', async () => {
    const asks = relayAnswering(json(503, { error: 'rate-limited: quota exceeded; retry in 8s' }))
    const read = queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)
    await vi.advanceTimersByTimeAsync(10_000)
    const answer = await read
    expect(asks).toHaveLength(1)
    expect(answer.ok).toBe(false)
    expect(lineFor(answer.reason ?? '')).toBe('Wait a moment…')
  })

  it("a loader's read ahead asks a busy relay once and leaves it alone", async () => {
    setSocketReader(async () => null)
    const asks = relayAnswering(BUSY)
    const ahead = queryRelay('https://relay', [{ kinds: [1] }], 'token', ME, 'ahead')
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(ahead).resolves.toMatchObject({ ok: false, events: [] })
    expect(asks).toHaveLength(1)
  })

  it('a write the relay stays busy for is posted four times with fresh auth, and fails in words the person can read', async () => {
    const asks = relayAnswering(BUSY)
    const result = publishSigned('https://relay', { id: 'e2', kind: 9 } as never, 'token', ME)
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(result).resolves.toEqual({ ok: false, reason: 'the relay is busy, try again in a moment', httpStatus: 503 })
    expect(asks.map((ask) => ask.path)).toEqual(['/events', '/events', '/events', '/events'])
    expect(new Set(asks.map((ask) => ask.auth)).size).toBe(4)
  })
})

/*
  ALO-22: the times read (`"fields": "times"`) fails as every other read does: a refusal, or an answer that is not
  times, is a RelayReadError saying what the relay said, so the topics show the usual couldn't-read state.
*/
describe('the times read, refused or answered wrongly', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is a relay read error carrying the relay’s reason when the relay refuses it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'restricted: not a member' }), { status: 403 })))
    const read = queryRelayTimes('https://relay', [{ fields: 'times', kinds: [30851], '#d': ['d'] }], 'token', ME)
    const error = await read.catch((e: unknown) => e)
    expect(error).toBeInstanceOf(RelayReadError)
    expect((error as RelayReadError).reason).toContain('restricted: not a member')
    expect((error as RelayReadError).reason).not.toMatch(/^query failed/)
  })

  it('is a relay read error when the relay answers events instead of times', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })))
    const error = await queryRelayTimes('https://relay', [{ fields: 'times', kinds: [30851], '#d': ['d'] }], 'token', ME).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(RelayReadError)
  })
})

/*
  PROD-5: every write the relay refuses is heard by its reason code alone, never the relay's sentence or the event,
  so a report can say "refused: archived" without carrying what was written.
*/
describe('a write the relay refuses, as the error reports hear it', () => {
  beforeEach(() => {
    heard.codes.length = 0
    heard.throws = false
  })
  afterEach(() => vi.unstubAllGlobals())
  const answering = (status: number, body: unknown) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })))

  it('is heard as the coded refusal’s code, without the relay’s sentence', async () => {
    answering(200, { accepted: false, message: 'restricted: archived: Anna’s secret plan is archived' })
    const result = await publishSigned('https://relay', { id: 'e3', kind: 1111 } as never, 'token', ME)
    expect(result.ok).toBe(false)
    expect(heard.codes).toEqual(['archived'])
  })

  it('a busy relay is heard as busy', async () => {
    answering(503, { error: 'error: relay busy' })
    await publishSigned('https://relay', { id: 'e6', kind: 1111 } as never, 'token', ME)
    expect(heard.codes).toEqual(['busy'])
  })

  it('is not heard when the relay takes the write', async () => {
    answering(200, { accepted: true, message: '' })
    await expect(publishSigned('https://relay', { id: 'e4', kind: 1111 } as never, 'token', ME)).resolves.toMatchObject({ ok: true })
    expect(heard.codes).toEqual([])
  })

  it('a listener that throws never changes the answer the person is shown', async () => {
    heard.throws = true
    answering(200, { accepted: false, message: 'blocked: not a member' })
    await expect(publishSigned('https://relay', { id: 'e5', kind: 1111 } as never, 'token', ME)).resolves.toMatchObject({
      ok: false,
      reason: 'blocked: not a member',
    })
  })
})
