import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LiveClient } from '@estiva-app/platform'
import type { RelayState, SignedEvent } from '@estiva-app/protocol'

vi.mock('@/auth/estivaId', () => ({ validToken: () => null, storedToken: () => null }))
vi.mock('./liveTopics', () => ({ getLiveClient: () => null }))

import { EOSE_TIMEOUT_MS, LIVE_WAIT_MS, MAX_REQS_IN_FLIGHT, SPILL_AFTER_MS } from '@estiva-app/platform'
// The shared reader as Peek installs it: Peek's share of the allowance, its frame shaper and its relay meter.
import { AHEAD_HTTP_PER_MINUTE, createPeekSocketReader as createSocketReader, REQS_PER_WINDOW } from './socketRead'
import {
  createFrameShaper,
  FIRST_GRACE_MS,
  FIRST_HOLD_MS,
  FIRST_RESERVE,
  FRAMES_PER_SECOND,
  FRAMES_PER_WINDOW,
  otherFramesSince,
  readingFirst,
  SHAPED_WINDOW_MS,
  resetSocketFrames,
  sendingAsRead,
  sendingFirst,
} from './socketFrames'
import { queryRelay, setSocketReader } from './bridge'
import { relayReads, resetRelayMeter } from './relayMeter'

const ME = 'a'.repeat(64)

interface FakeSub {
  filters: Record<string, unknown>[]
  onEvent: (event: SignedEvent) => void
  onEose?: () => void
  onClosed?: (reason: string) => void
  retryRateLimited?: boolean
  closed: boolean
}

/**
 * The relay closes `sub` with `reason`, as `@estiva-app/protocol`'s live client
 * passes it on: since 0.56.0 it keeps a `rate-limited:` close to itself and asks
 * again later, unless the read said `retryRateLimited: false`.
 */
function refuse(sub: FakeSub, reason: string) {
  if (reason.startsWith('rate-limited:') && sub.retryRateLimited !== false) return
  sub.onClosed?.(reason)
}

function fakeClient(initial: RelayState = 'live') {
  let state = initial
  const listeners = new Set<(state: RelayState) => void>()
  const subs: FakeSub[] = []
  const client = {
    state: () => state,
    onState: (listener: (state: RelayState) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    relay: {
      subscribe(filters: Record<string, unknown>[], onEvent: (event: SignedEvent) => void, options?: { onEose?: () => void; onClosed?: (reason: string) => void; retryRateLimited?: boolean }) {
        const sub: FakeSub = { filters, onEvent, ...options, closed: false }
        subs.push(sub)
        return { close: () => void (sub.closed = true) }
      },
    },
  } as unknown as LiveClient
  return {
    client,
    subs,
    setState(next: RelayState) {
      state = next
      for (const listener of [...listeners]) listener(next)
    },
  }
}

const event = (id: string) => ({ id, kind: 9, pubkey: ME, created_at: 1, tags: [], content: '', sig: '' }) as SignedEvent

function reader(client: LiveClient, budget = { noteRateLimited: vi.fn(() => 0), pausedForMs: vi.fn(() => 0) }, pubkey: string | null = ME) {
  return {
    read: createSocketReader({ getClient: () => client, currentPubkey: () => pubkey, budget, httpBudget: { pausedForMs: () => 0 } }),
    budget,
  }
}

afterEach(() => {
  vi.useRealTimers()
  setSocketReader(null)
  vi.unstubAllGlobals()
})

describe('socket reads', () => {
  it('sends at most ten filters per REQ, merges the answers without duplicates, and closes each at EOSE', async () => {
    const { client, subs } = fakeClient()
    const { read } = reader(client)
    const filters = Array.from({ length: 23 }, (_, i) => ({ kinds: [9], '#h': [`f${i}`] }))
    const answer = read('https://relay', filters, ME)
    await vi.waitFor(() => expect(subs).toHaveLength(3))
    expect(subs.map((s) => s.filters.length)).toEqual([10, 10, 3])
    subs[0].onEvent(event('x'))
    subs[1].onEvent(event('x'))
    subs[1].onEvent(event('y'))
    for (const sub of subs) sub.onEose?.()
    expect(await answer).toEqual({ ok: true, events: [event('x'), event('y')] })
    expect(subs.every((s) => s.closed)).toBe(true)
  })

  it(`keeps at most ${MAX_REQS_IN_FLIGHT} REQs waiting on the relay at once`, async () => {
    const { client, subs } = fakeClient()
    const { read } = reader(client)
    const filters = Array.from({ length: (MAX_REQS_IN_FLIGHT + 2) * 10 }, (_, i) => ({ kinds: [9], '#h': [`f${i}`] }))
    const answer = read('https://relay', filters, ME)
    await vi.waitFor(() => expect(subs).toHaveLength(MAX_REQS_IN_FLIGHT))
    subs[0].onEose?.()
    subs[1].onEose?.()
    await vi.waitFor(() => expect(subs).toHaveLength(MAX_REQS_IN_FLIGHT + 2))
    expect(subs.filter((s) => !s.closed)).toHaveLength(MAX_REQS_IN_FLIGHT)
    for (const sub of subs) sub.onEose?.()
    expect(await answer).toEqual({ ok: true, events: [] })
  })

  it(`sends a first page's REQ while ${MAX_REQS_IN_FLIGHT} others wait on the relay, and answers it first (PEE-7)`, async () => {
    const { client, subs } = fakeClient()
    const { read } = reader(client)
    const wide = Array.from({ length: (MAX_REQS_IN_FLIGHT + 1) * 10 }, (_, i) => ({ kinds: [9], '#h': [`f${i}`] }))
    const others = read('https://relay', wide, ME)
    await vi.waitFor(() => expect(subs).toHaveLength(MAX_REQS_IN_FLIGHT))
    const page = read('https://relay', [{ ids: ['newest'] }], ME, { lane: 'first' })
    await vi.waitFor(() => expect(subs).toHaveLength(MAX_REQS_IN_FLIGHT + 1))
    const sub = subs.at(-1)!
    expect(sub.filters).toEqual([{ ids: ['newest'] }])
    sub.onEvent(event('newest'))
    sub.onEose?.()
    expect(await page).toEqual({ ok: true, events: [event('newest')] })
    for (const s of subs) s.onEose?.()
    await vi.waitFor(() => expect(subs).toHaveLength(MAX_REQS_IN_FLIGHT + 2))
    subs.at(-1)!.onEose?.()
    expect(await others).toEqual({ ok: true, events: [] })
  })

  it('sends a first page over HTTP when the socket has no room for it within a click’s wait, and on the socket once it has (PEE-7)', async () => {
    vi.useFakeTimers()
    resetSocketFrames()
    const shaper = createFrameShaper(() => {})
    for (let i = 0; i < FRAMES_PER_WINDOW; i++) shaper.send(`["REQ","peek-${i}",{}]`)
    await vi.advanceTimersByTimeAsync(4_000)
    const { client, subs } = fakeClient()
    const { read } = reader(client)
    const full = read('https://relay', [{ ids: ['newest'] }], ME, { lane: 'first' })
    await vi.advanceTimersByTimeAsync(10)
    expect(subs).toHaveLength(0)
    expect(await full).toBeNull()
    await vi.advanceTimersByTimeAsync(SHAPED_WINDOW_MS)
    const page = read('https://relay', [{ ids: ['newest'] }], ME, { lane: 'first' })
    await vi.waitFor(() => expect(subs).toHaveLength(1))
    subs[0].onEose?.()
    expect(await page).toEqual({ ok: true, events: [] })
    resetSocketFrames()
  })

  it('sends a read for a relay the tab is not connected to over HTTP', async () => {
    const read = createSocketReader({ getClient: () => null, currentPubkey: () => ME, budget: { noteRateLimited: vi.fn(() => 0), pausedForMs: () => 0 }, httpBudget: { pausedForMs: () => 0 } })
    expect(await read('https://elsewhere', [{ kinds: [9] }], ME)).toBeNull()
  })

  it('sends the list read and the open read over HTTP: a REQ would ignore `fields` and answer every first record (ALO-6)', async () => {
    const { client, subs } = fakeClient()
    const { read } = reader(client)
    for (const filter of [{ fields: 'newest', kinds: [30850] }, { fields: 'newest', kinds: [30850], '#d': ['x'], text: true }]) {
      let answered = false
      const answer = read('https://relay', [filter], ME).then((result) => ((answered = true), result))
      // Either it is handed to HTTP, or a REQ goes out on the socket: whichever comes first is the answer.
      await vi.waitFor(() => expect(answered || subs.length > 0).toBe(true))
      expect(subs).toHaveLength(0)
      expect(await answer).toBeNull()
    }
  })

  it('sends a list read loaded ahead over HTTP within the ahead allowance, so a team preloads with the switch on (ALO-6)', async () => {
    const { client, subs } = fakeClient()
    const { read } = reader(client)
    const list = [{ fields: 'newest', kinds: [30850], '#h': ['team'] }]
    for (let i = 0; i < AHEAD_HTTP_PER_MINUTE; i++) expect(await read('https://relay', list, ME, { lane: 'ahead' })).toBeNull()
    // Past it, refused: the loader stops, and a later open reads for itself.
    expect(await read('https://relay', list, ME, { lane: 'ahead' })).toMatchObject({ ok: false })
    expect(subs).toHaveLength(0)
  })

  it('answers a Folder the reader is not in with nothing, as /query does, not with an error', async () => {
    const { client, subs } = fakeClient()
    const answer = reader(client).read('https://relay', [{ '#h': ['other'] }], ME)
    await vi.waitFor(() => expect(subs).toHaveLength(1))
    subs[0].onClosed?.('restricted: not a channel member')
    expect(await answer).toEqual({ ok: true, events: [] })
  })

  it("a person's one-filter reads asked in the same moment share one REQ, and each gets what its own filter matches (THE-22)", async () => {
    const { client, subs } = fakeClient()
    const { read } = reader(client)
    const profile = { ...event('p'), kind: 0, created_at: 5 }
    const settings = { ...event('s'), kind: 30078, created_at: 3, tags: [['d', 'peek']] }
    const a = read('https://relay', [{ kinds: [0], authors: [ME], limit: 1 }], ME)
    const b = read('https://relay', [{ kinds: [30078], authors: [ME], '#d': ['peek'], limit: 1 }], ME)
    await vi.waitFor(() => expect(subs.length).toBeGreaterThan(0))
    expect(subs.map((sub) => sub.filters)).toEqual([[{ kinds: [0], authors: [ME], limit: 1 }, { kinds: [30078], authors: [ME], '#d': ['peek'], limit: 1 }]])
    for (const e of [profile, settings]) subs[0].onEvent(e as SignedEvent)
    subs[0].onEose?.()
    expect(await a).toEqual({ ok: true, events: [profile] })
    expect(await b).toEqual({ ok: true, events: [settings] })
  })

  it('a shared REQ closed for a Folder the reader is not in asks each read again alone: the others still get their events (THE-22)', async () => {
    const { client, subs } = fakeClient()
    const { read } = reader(client)
    const message = { ...event('m'), kind: 9, created_at: 4, tags: [['h', 'mine']] }
    const other = read('https://relay', [{ kinds: [9], '#h': ['other'] }], ME)
    const mine = read('https://relay', [{ kinds: [9], '#h': ['mine'] }], ME)
    await vi.waitFor(() => expect(subs.length).toBeGreaterThan(0))
    expect(subs[0].filters).toEqual([{ kinds: [9], '#h': ['other'] }, { kinds: [9], '#h': ['mine'] }])
    subs[0].onClosed?.('restricted: not a channel member')
    await vi.waitFor(() => expect(subs).toHaveLength(3))
    expect(subs.slice(1).map((sub) => sub.filters)).toEqual([[{ kinds: [9], '#h': ['other'] }], [{ kinds: [9], '#h': ['mine'] }]])
    subs[1].onClosed?.('restricted: not a channel member')
    subs[2].onEvent(message as SignedEvent)
    subs[2].onEose?.()
    expect(await other).toEqual({ ok: true, events: [] })
    expect(await mine).toEqual({ ok: true, events: [message] })
  })

  it("passes the relay's other refusals through as the answer", async () => {
    const { client, subs } = fakeClient()
    const answer = reader(client).read('https://relay', [{ kinds: [1059] }], ME)
    await vi.waitFor(() => expect(subs).toHaveLength(1))
    subs[0].onClosed?.('restricted: p-gated events require #p matching your pubkey')
    expect(await answer).toEqual({ ok: false, events: [], reason: 'restricted: p-gated events require #p matching your pubkey' })
    expect(subs[0].closed).toBe(true)
  })

  it('sends a read over HTTP when the socket refuses it for quota, and pauses the socket', async () => {
    resetRelayMeter()
    const { client, subs } = fakeClient()
    const { read, budget } = reader(client)
    const answer = read('https://relay', [{ kinds: [9] }], ME)
    await vi.waitFor(() => expect(subs).toHaveLength(1))
    refuse(subs[0], 'rate-limited: quota exceeded; retry in 3s')
    expect(await answer).toBeNull()
    expect(budget.noteRateLimited).toHaveBeenCalledWith('rate-limited: quota exceeded; retry in 3s')
    expect(relayReads(1).rateLimited).toBe(1)
    expect(relayReads(1).byShape[0].shape).toBe('socket 9')
  })

  it('does not pause the socket for the relay being busy', async () => {
    const { client, subs } = fakeClient()
    const { read, budget } = reader(client)
    const answer = read('https://relay', [{ kinds: [9] }], ME)
    await vi.waitFor(() => expect(subs).toHaveLength(1))
    refuse(subs[0], 'rate-limited: too many concurrent requests')
    expect(await answer).toBeNull()
    expect(budget.noteRateLimited).not.toHaveBeenCalled()
  })

  it('a catch-up met by a short quota pause waits it out and compares on the socket, instead of asking whole (THE-15)', async () => {
    vi.useFakeTimers()
    const { client } = fakeClient()
    const compared: Record<string, unknown>[] = []
    ;(client.relay as unknown as { reconcile: unknown }).reconcile = async (filter: Record<string, unknown>) => {
      compared.push(filter)
      return { ok: true, need: ['new'], have: ['gone'] }
    }
    // Another of the person's apps spent the quota: the relay said "retry in 2s".
    const until = Date.now() + 2_000
    const pause = { noteRateLimited: vi.fn(() => 0), pausedForMs: vi.fn(() => Math.max(0, until - Date.now())) }
    const { read } = reader(client, pause)
    expect(read.canReconcile!('https://relay', ME)).toBe(true)

    let outcome: unknown
    void read.reconcile!('https://relay', { kinds: [9] }, [], ME).then((o) => (outcome = o))
    await vi.advanceTimersByTimeAsync(1_900)
    expect(compared).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(200)
    expect(compared).toEqual([{ kinds: [9] }])
    expect(outcome).toEqual({ ok: true, need: ['new'], have: ['gone'] })
  })

  it('while the relay’s window is full of the person’s other apps’ frames, a click’s plain question goes over HTTP at once (THE-15)', async () => {
    const { client, subs } = fakeClient()
    let fullFor = 3_000
    const read = createSocketReader({
      getClient: () => client,
      currentPubkey: () => ME,
      budget: { noteRateLimited: vi.fn(() => 0), pausedForMs: () => 0 },
      httpBudget: { pausedForMs: () => 0 },
      relayFullForMs: () => fullFor,
    })
    expect(await read('https://relay', [{ kinds: [30078], '#d': ['open-work'] }], ME)).toBeNull()
    expect(subs).toHaveLength(0)
    fullFor = 0
    void read('https://relay', [{ kinds: [30078], '#d': ['open-work'] }], ME)
    await vi.waitFor(() => expect(subs).toHaveLength(1))
  })

  it('a quota pause longer than the relay’s window is not waited out: the catch-up is asked plainly', async () => {
    const { client } = fakeClient()
    const reconcile = vi.fn()
    ;(client.relay as unknown as { reconcile: unknown }).reconcile = reconcile
    const pause = { noteRateLimited: vi.fn(() => 0), pausedForMs: vi.fn(() => 30_000) }
    const { read } = reader(client, pause)
    expect(read.canReconcile!('https://relay', ME)).toBe(false)
    expect(await read.reconcile!('https://relay', { kinds: [9] }, [], ME)).toMatchObject({ ok: false, reason: 'unsupported', message: 'socket paused' })
    expect(reconcile).not.toHaveBeenCalled()
  })

  it('leaves the socket alone while its quota is paused, or for another pubkey, or with no credential', async () => {
    const { client, subs } = fakeClient()
    const paused = { noteRateLimited: vi.fn(() => 0), pausedForMs: vi.fn(() => 2_000) }
    expect(await reader(client, paused).read('https://relay', [{ kinds: [9] }], ME)).toBeNull()
    expect(await reader(client).read('https://relay', [{ kinds: [9] }], 'b'.repeat(64))).toBeNull()
    expect(await reader(client, undefined, null).read('https://relay', [{ kinds: [9] }])).toBeNull()
    expect(subs).toHaveLength(0)
  })

  it('waits for a socket that is still connecting, and gives up on one that does not arrive', async () => {
    vi.useFakeTimers()
    const arriving = fakeClient('authenticating')
    const answer = reader(arriving.client).read('https://relay', [{ kinds: [9] }], ME)
    await vi.advanceTimersByTimeAsync(500)
    arriving.setState('live')
    await vi.waitFor(() => expect(arriving.subs).toHaveLength(1))
    arriving.subs[0].onEose?.()
    expect(await answer).toEqual({ ok: true, events: [] })

    const stuck = fakeClient('connecting')
    const gaveUp = reader(stuck.client).read('https://relay', [{ kinds: [9] }], ME)
    await vi.advanceTimersByTimeAsync(LIVE_WAIT_MS)
    expect(await gaveUp).toBeNull()
    expect(stuck.subs).toHaveLength(0)
  })

  it('closes a REQ and goes over HTTP when the socket drops mid-read or never sends EOSE', async () => {
    vi.useFakeTimers()
    const dropping = fakeClient()
    const dropped = reader(dropping.client).read('https://relay', [{ kinds: [9] }], ME)
    await vi.waitFor(() => expect(dropping.subs).toHaveLength(1))
    dropping.setState('reconnecting')
    expect(await dropped).toBeNull()
    expect(dropping.subs[0].closed).toBe(true)

    const silent = fakeClient()
    const timedOut = reader(silent.client).read('https://relay', [{ kinds: [9] }], ME)
    await vi.waitFor(() => expect(silent.subs).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(EOSE_TIMEOUT_MS)
    expect(await timedOut).toBeNull()
    expect(silent.subs[0].closed).toBe(true)
  })
})

// The pacer itself — newest click first, the starved rule, spilling, the live
// watches' frames, and the `ahead` lane — is `@estiva-app/platform`'s
// `createPacer` now, and tested there (PEE-5).
describe('reads loaded ahead (PEE-5)', () => {
  it('go over HTTP only after waiting: anything else that would send one there fails it instead', async () => {
    const paused = { noteRateLimited: vi.fn(() => 0), pausedForMs: vi.fn(() => 1_000) }
    const { client } = fakeClient()
    const { read } = reader(client, paused)
    expect(await read('https://relay', [{ kinds: [9] }], ME, { lane: 'ahead' })).toEqual({
      ok: false,
      events: [],
      reason: 'ahead: socket paused',
    })
    const elsewhere = createSocketReader({ getClient: () => null, currentPubkey: () => ME, budget: paused, httpBudget: { pausedForMs: () => 0 } })
    expect(await elsewhere('https://elsewhere', [{ kinds: [9] }], ME, { lane: 'ahead' })).toMatchObject({ ok: false })
  })

  it('share a REQ, and each is handed what its own filters match, at most their limit', async () => {
    const { client, subs } = fakeClient()
    const { read } = reader(client)
    const old = { ...event('old'), kind: 0, created_at: 1 }
    const profile = { ...event('p'), kind: 0, created_at: 5 }
    const manifest = { ...event('m'), kind: 31990, created_at: 2 }
    const a = read('https://relay', [{ kinds: [0], authors: [ME], limit: 1 }], ME, { lane: 'ahead' })
    const b = read('https://relay', [{ kinds: [31990], limit: 20 }], ME, { lane: 'ahead' })
    const c = read('https://relay', [{ kinds: [31990], limit: 20 }], ME, { lane: 'ahead' })
    // Asked in the same moment: one REQ, the filter two of them share sent once.
    await vi.waitFor(() => expect(subs).toHaveLength(1))
    expect(subs[0].filters).toEqual([{ kinds: [0], authors: [ME], limit: 1 }, { kinds: [31990], limit: 20 }])
    for (const e of [old, profile, manifest]) subs[0].onEvent(e as SignedEvent)
    subs[0].onEose?.()
    expect(await a).toEqual({ ok: true, events: [profile] })
    expect(await b).toEqual({ ok: true, events: [manifest] })
    expect(await c).toEqual({ ok: true, events: [manifest] })
  })

  it('asked together, share one REQ; a refusal of the REQ asks each again alone', async () => {
    const { client, subs } = fakeClient()
    const { read } = reader(client)
    // A read of eleven filters is two REQs of its own, and holds both ahead slots on the wire.
    const held = read('https://relay', Array.from({ length: 11 }, (_, i) => ({ kinds: [9], '#h': [`held${i}`] })), ME, { lane: 'ahead' })
    await vi.waitFor(() => expect(subs).toHaveLength(2))
    const one = read('https://relay', [{ kinds: [9], '#h': ['one'] }], ME, { lane: 'ahead' })
    const two = read('https://relay', [{ kinds: [9], '#h': ['two'] }], ME, { lane: 'ahead' })
    await new Promise((resolve) => setTimeout(resolve, 10))
    subs[0].onEose?.()
    subs[1].onEose?.()
    await held
    await vi.waitFor(() => expect(subs).toHaveLength(3))
    expect(subs[2].filters).toEqual([{ kinds: [9], '#h': ['one'] }, { kinds: [9], '#h': ['two'] }])
    subs[2].onClosed?.('blocked: one of these')
    await vi.waitFor(() => expect(subs).toHaveLength(5))
    expect(subs.slice(3).map((s) => s.filters)).toEqual([[{ kinds: [9], '#h': ['one'] }], [{ kinds: [9], '#h': ['two'] }]])
    subs[3].onClosed?.('blocked: one of these')
    subs[4].onEose?.()
    expect(await one).toMatchObject({ ok: false, reason: 'blocked: one of these' })
    expect(await two).toEqual({ ok: true, events: [] })
  })

  it(`take only what a window leaves over: a click still finds room at once`, async () => {
    vi.useFakeTimers()
    const { client, subs } = fakeClient()
    const { read } = reader(client)
    const wide = (n: number, tag: string) => Array.from({ length: n * 10 }, (_, i) => ({ kinds: [9], '#h': [`${tag}${i}`] }))
    // Ends every REQ sent, as they come (four at a time), until `read` has its answer.
    const answerAll = async (answer: Promise<unknown>) => {
      let done = false
      void answer.then(() => (done = true))
      while (!done) {
        for (const sub of subs) if (!sub.closed) sub.onEose?.()
        await vi.advanceTimersByTimeAsync(10)
      }
      return answer
    }
    // Boot asked most of the window.
    await answerAll(read('https://relay', wide(REQS_PER_WINDOW - 20, 'boot'), ME))
    const before = subs.length
    // Twenty left: an ahead read of ten would reach into the reserve, so it waits (and, after a second, goes over HTTP).
    const ahead = read('https://relay', wide(10, 'ahead'), ME, { lane: 'ahead' })
    await vi.advanceTimersByTimeAsync(100)
    expect(subs.length).toBe(before)
    // A click of ten is sent at once.
    const click = read('https://relay', wide(10, 'click'), ME)
    await vi.advanceTimersByTimeAsync(0)
    expect(subs.length).toBeGreaterThan(before)
    expect(subs.slice(before).every((sub) => String(sub.filters[0]['#h']).startsWith('click'))).toBe(true)
    expect(await answerAll(click)).toMatchObject({ ok: true })
    expect(await answerAll(ahead)).toBeNull()
    expect(subs.slice(before).some((sub) => String(sub.filters[0]['#h']).startsWith('ahead'))).toBe(false)
  })

  it('a one-filter click is not held behind one-filter reads loaded ahead that wait for room, nor sent in their REQ (THE-22)', async () => {
    vi.useFakeTimers()
    const { client, subs } = fakeClient()
    const { read } = reader(client)
    const answerAll = async (answer: Promise<unknown>) => {
      let done = false
      void answer.then(() => (done = true))
      while (!done) {
        for (const sub of subs) if (!sub.closed) sub.onEose?.()
        await vi.advanceTimersByTimeAsync(10)
      }
      return answer
    }
    // Boot asked all but the reserve the window keeps for clicks.
    await answerAll(read('https://relay', Array.from({ length: (REQS_PER_WINDOW - 5) * 10 }, (_, i) => ({ kinds: [9], '#h': [`boot${i}`] })), ME))
    const before = subs.length
    const team = read('https://relay', [{ kinds: [9], '#h': ['team'], limit: 500 }], ME, { lane: 'ahead' })
    const profile = read('https://relay', [{ kinds: [0], authors: ['other'] }], ME, { lane: 'ahead' })
    await vi.advanceTimersByTimeAsync(100)
    expect(subs.length).toBe(before)
    const click = read('https://relay', [{ kinds: [9], '#h': ['room'] }], ME)
    await vi.advanceTimersByTimeAsync(0)
    expect(subs.slice(before).map((sub) => sub.filters)).toEqual([[{ kinds: [9], '#h': ['room'] }]])
    const message = { ...event('m'), kind: 9, created_at: 4, tags: [['h', 'room']] }
    subs[before].onEvent(message as SignedEvent)
    subs[before].onEose?.()
    expect(await click).toEqual({ ok: true, events: [message] })
    await answerAll(Promise.all([team, profile]))
  })

  it(`wait ${SPILL_AFTER_MS} ms for the socket, then go over HTTP, at most ${AHEAD_HTTP_PER_MINUTE} a minute`, async () => {
    vi.useFakeTimers()
    const { client, subs } = fakeClient()
    const { read } = reader(client)
    // The window is full: every read asked now waits.
    const boot = read('https://relay', Array.from({ length: REQS_PER_WINDOW * 10 }, (_, i) => ({ kinds: [9], '#h': [`boot${i}`] })), ME)
    await vi.waitFor(() => expect(subs.length).toBeGreaterThan(0))
    for (let i = 0; i < REQS_PER_WINDOW; i++) {
      for (const sub of subs) if (!sub.closed) sub.onEose?.()
      await vi.advanceTimersByTimeAsync(0)
    }
    await boot
    const before = subs.length
    // Packed reads spill together, each counted; a read of its own once.
    const packed = Array.from({ length: AHEAD_HTTP_PER_MINUTE - 1 }, (_, i) => read('https://relay', [{ kinds: [9], '#h': [`p${i}`] }], ME, { lane: 'ahead' }))
    const alone = read('https://relay', Array.from({ length: 11 }, (_, i) => ({ kinds: [9], '#h': [`a${i}`] })), ME, { lane: 'ahead' })
    let early = false
    void alone.then(() => (early = true))
    await vi.advanceTimersByTimeAsync(SPILL_AFTER_MS - 1)
    expect(early).toBe(false)
    // Packs of ten, ten and nine, a second apart: 29 POSTs, and the read of its own the 30th.
    await vi.advanceTimersByTimeAsync(3 * SPILL_AFTER_MS)
    expect(await Promise.all(packed)).toEqual(packed.map(() => null))
    expect(await alone).toBeNull()
    expect(subs.length).toBe(before)
    // The thirty-first waits for the socket.
    const over = read('https://relay', Array.from({ length: 11 }, (_, i) => ({ kinds: [9], '#h': [`o${i}`] })), ME, { lane: 'ahead' })
    let settled = false
    void over.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(SPILL_AFTER_MS)
    expect(settled).toBe(false)
  })
})

describe('socket frames', () => {
  const shaper = () => {
    vi.useFakeTimers()
    resetSocketFrames()
    const out: string[] = []
    return { out, shaper: createFrameShaper((data) => out.push(data)) }
  }

  it('records the metered frames the socket sends, except the reader’s own', () => {
    const { out, shaper: s } = shaper()
    const at = Date.now()
    s.send('["REQ","peek-1",{"kinds":[9]}]')
    s.send('["EVENT",{"id":"x"}]')
    s.send('["CLOSE","peek-1"]')
    s.send('["AUTH",{"id":"y"}]')
    sendingAsRead(() => s.send('["REQ","peek-2",{"kinds":[9]}]'))
    expect(out).toHaveLength(5)
    expect(otherFramesSince(at - 1)).toHaveLength(2)
    expect(otherFramesSince(at)).toHaveLength(0)
  })

  it(`sends at most ${FRAMES_PER_SECOND} metered frames a second and ${FRAMES_PER_WINDOW} a window, the rest in order`, async () => {
    const { out, shaper: s } = shaper()
    const n = FRAMES_PER_WINDOW + 2
    for (let i = 0; i < n; i++) s.send(`["REQ","peek-${i}",{}]`)
    s.send(`["CLOSE","peek-${FRAMES_PER_WINDOW}"]`)
    expect(out).toHaveLength(FRAMES_PER_SECOND)
    await vi.advanceTimersByTimeAsync(1_001)
    expect(out).toHaveLength(2 * FRAMES_PER_SECOND)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(out).toHaveLength(FRAMES_PER_WINDOW)
    expect(s.waiting()).toBe(3)
    await vi.advanceTimersByTimeAsync(SHAPED_WINDOW_MS)
    expect(out.slice(FRAMES_PER_WINDOW)).toEqual([
      `["REQ","peek-${FRAMES_PER_WINDOW}",{}]`,
      `["REQ","peek-${FRAMES_PER_WINDOW + 1}",{}]`,
      `["CLOSE","peek-${FRAMES_PER_WINDOW}"]`,
    ])
  })

  it(`leaves a second's room to REQs after a catch-up's NEG-OPENs, but counts them in the window (0efe7c39)`, async () => {
    const { out, shaper: s } = shaper()
    // As the socket comes up on a reopen: a NEG-OPEN for each question the copy holds, then the Desk's next read.
    for (let i = 0; i < FRAMES_PER_SECOND; i++) s.send(`["NEG-OPEN","peek--neg-${i}",{},"61"]`)
    s.send('["REQ","peek-cards",{"ids":["a"]}]')
    expect(out.at(-1)).toBe('["REQ","peek-cards",{"ids":["a"]}]')
    expect(s.waiting()).toBe(0)
    // The relay meters each NEG-OPEN as a REQ: past the window's room, a REQ still waits for it.
    for (let i = FRAMES_PER_SECOND; i < FRAMES_PER_WINDOW - 1; i++) s.send(`["NEG-OPEN","peek--neg-${i}",{},"61"]`)
    expect(out).toHaveLength(FRAMES_PER_WINDOW)
    s.send('["REQ","peek-later",{}]')
    expect(s.waiting()).toBe(1)
    await vi.advanceTimersByTimeAsync(SHAPED_WINDOW_MS + 1)
    expect(out.at(-1)).toBe('["REQ","peek-later",{}]')
  })

  it('counts what the last Peek load sent: a reload during a catch-up waits for room instead of being refused (cbad5360)', async () => {
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    })
    try {
      const { shaper: before } = shaper()
      // The last load's catch-up: a NEG-OPEN for each question the copy holds, as the socket came up.
      const caughtUp = FRAMES_PER_WINDOW - 7
      for (let i = 0; i < caughtUp; i++) before.send(`["NEG-OPEN","peek--neg-${i}",{},"61"]`)
      await vi.advanceTimersByTimeAsync(1_000)

      // The page reloads: a new load, its memory empty, the relay's window still holding the last one's frames.
      resetSocketFrames()
      const out: string[] = []
      const after = createFrameShaper((data) => out.push(data))
      for (let i = 0; i < 10; i++) after.send(`["REQ","peek--${i}",{}]`)
      expect(out).toHaveLength(7)
      expect(after.waiting()).toBe(3)
      expect(otherFramesSince(Date.now() - SHAPED_WINDOW_MS)).toHaveLength(caughtUp + 7)

      // Once the last load's frames leave the window, the rest go, in order.
      await vi.advanceTimersByTimeAsync(SHAPED_WINDOW_MS)
      expect(out).toEqual(Array.from({ length: 10 }, (_, i) => `["REQ","peek--${i}",{}]`))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('does not wait on frames a load stored before the clock moved back (cbad5360)', async () => {
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    })
    try {
      const { shaper: before } = shaper()
      for (let i = 0; i < FRAMES_PER_WINDOW; i++) before.send(`["NEG-OPEN","peek--neg-${i}",{},"61"]`)
      // The clock is set back ten minutes, and the page reloads.
      vi.setSystemTime(Date.now() - 10 * 60_000)
      resetSocketFrames()
      const out: string[] = []
      const after = createFrameShaper((data) => out.push(data))
      for (let i = 0; i < 5; i++) after.send(`["REQ","peek--${i}",{}]`)
      expect(out).toHaveLength(5)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('sends AUTH at once, ahead of the frames waiting for room', () => {
    const { out, shaper: s } = shaper()
    for (let i = 0; i < FRAMES_PER_SECOND + 1; i++) s.send(`["REQ","peek-${i}",{}]`)
    s.send('["AUTH",{"id":"y"}]')
    expect(out.at(-1)).toBe('["AUTH",{"id":"y"}]')
    expect(s.waiting()).toBe(1)
  })

  it('keeps a first page room while it is read: its REQ goes at once, the others wait, and take the room once it answers (PEE-7)', async () => {
    const { out, shaper: s } = shaper()
    const answered = readingFirst()
    for (let i = 0; i < FRAMES_PER_SECOND; i++) s.send(`["REQ","peek-${i}",{}]`)
    expect(out).toHaveLength(FRAMES_PER_SECOND - FIRST_RESERVE)
    sendingFirst(() => s.send('["REQ","first",{}]'))
    expect(out.at(-1)).toBe('["REQ","first",{}]')
    await vi.advanceTimersByTimeAsync(500)
    expect(out).toHaveLength(FRAMES_PER_SECOND - FIRST_RESERVE + 1)
    answered()
    await vi.advanceTimersByTimeAsync(FIRST_GRACE_MS + 1)
    expect(out).toHaveLength(FRAMES_PER_SECOND)
    expect(s.waiting()).toBe(1)
  })

  it(`keeps a first page the relay never answers its room for ${FIRST_HOLD_MS} ms, not until the read times out (PEE-7)`, async () => {
    const { out, shaper: s } = shaper()
    readingFirst()
    await vi.advanceTimersByTimeAsync(FIRST_HOLD_MS)
    for (let i = 0; i < FRAMES_PER_SECOND; i++) s.send(`["REQ","peek-${i}",{}]`)
    expect(out).toHaveLength(FRAMES_PER_SECOND)
  })

  it('sends a first page’s REQ that must wait for room before the frames that were waiting already (PEE-7)', async () => {
    const { out, shaper: s } = shaper()
    for (let i = 0; i < FRAMES_PER_SECOND + 2; i++) s.send(`["REQ","peek-${i}",{}]`)
    sendingFirst(() => s.send('["REQ","first",{}]'))
    expect(out).not.toContain('["REQ","first",{}]')
    await vi.advanceTimersByTimeAsync(1_001)
    expect(out.slice(FRAMES_PER_SECOND, FRAMES_PER_SECOND + 3)).toEqual([
      '["REQ","first",{}]',
      `["REQ","peek-${FRAMES_PER_SECOND}",{}]`,
      `["REQ","peek-${FRAMES_PER_SECOND + 1}",{}]`,
    ])
  })
})

describe('queryRelay', () => {
  it('takes the socket’s answer and sends nothing over HTTP', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    setSocketReader(async () => ({ ok: true, events: [event('z')] }))
    expect(await queryRelay('https://relay', [{ kinds: [9] }], 'token', ME)).toEqual({ ok: true, events: [event('z')] })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('answers a read loaded ahead with a failure, not over HTTP, while no socket reader is installed (PEE-5)', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    setSocketReader(null)
    expect(await queryRelay('https://relay', [{ kinds: [9] }], 'token', ME, 'ahead')).toMatchObject({ ok: false })
    expect(fetch).not.toHaveBeenCalled()
  })
})
