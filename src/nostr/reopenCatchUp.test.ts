import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  matchesSnapshotFilter,
  memorySnapshotStorage,
  type LiveClient,
  type SnapshotFilter,
} from '@estiva-app/platform'
import { currentObservation, recordReadFailure, resetFreshnessForTests } from './freshness'
import type { ReconcileOutcome, SignedEvent } from '@estiva-app/protocol'
import { LIST_RECONCILE_STANDS_MS, queryRelay, setSocketReader } from './bridge'
import { copyLeftHolding as leaveCopy } from '@/test/copyOnDevice'
import { copyToCatchUp, readFromCopy, resetDeviceCopyForTest } from './deviceCopy'
import { forgetRelayInfo } from './relayInfo'
import { createPeekSocketReader as createSocketReader } from './socketRead'
import { createFrameShaper, FRAMES_PER_WINDOW, resetSocketFrames } from './socketFrames'

vi.mock('@/api/relayUrl', () => ({ RELAY_URL: 'https://relay', hasRelay: true }))
// An HTTP read signs its auth event through Estiva ID; nothing here checks that signature.
vi.mock('@estiva-app/identity', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  signViaEstivaId: vi.fn(async (event: object) => ({ ...event, id: 'id', sig: 'sig' })),
}))

const ME = 'a'.repeat(64)
const ROOM = 'room-1'
const message = (i: number): SignedEvent => ({
  id: i.toString(16).padStart(64, '0'),
  pubkey: ME,
  created_at: 1_000 + i,
  kind: 9,
  tags: [['h', ROOM]],
  content: `m${i}`,
  sig: 'f'.repeat(128),
})

/** A live connection to a relay holding `events`: REQs are answered from them, a catch-up by comparing. */
function liveRelay(events: SignedEvent[]) {
  const reqs: Record<string, unknown>[][] = []
  const reconciled: Record<string, unknown>[] = []
  const client = {
    state: () => 'live',
    onState: () => () => {},
    relay: {
      subscribe(filters: Record<string, unknown>[], onEvent: (event: SignedEvent) => void, options?: { onEose?: () => void }) {
        reqs.push(filters)
        queueMicrotask(() => {
          for (const e of events) if (filters.some((f) => !Array.isArray(f.ids) || f.ids.includes(e.id))) onEvent(e)
          options?.onEose?.()
        })
        return { close: () => {} }
      },
      async reconcile(filter: Record<string, unknown>, held: readonly { id: string }[]): Promise<ReconcileOutcome> {
        reconciled.push(filter)
        const holds = new Set(held.map((h) => h.id))
        // A list (`fields`) is caught up by the versions it holds: each event here is its file's newest.
        const { fields: _list, ...matched } = filter
        const ids = new Set(events.filter((e) => matchesSnapshotFilter(matched as SnapshotFilter, e)).map((e) => e.id))
        return { ok: true, need: [...ids].filter((id) => !holds.has(id)), have: [...holds].filter((id) => !ids.has(id)) }
      },
    },
  } as unknown as LiveClient
  return { client, reqs, reconciled }
}

/** The copy an earlier visit left on the device, holding `events` as the answer to `filters`. */
const copyLeftHolding = (filters: Record<string, unknown>[], events: SignedEvent[]) => leaveCopy('https://relay', ME, filters, events)

function readOver(client: LiveClient) {
  setSocketReader(
    createSocketReader({
      getClient: () => client,
      currentPubkey: () => ME,
      budget: { noteRateLimited: vi.fn(() => 0), pausedForMs: () => 0 },
      httpBudget: { pausedForMs: () => 0 },
    }),
  )
}

afterEach(() => {
  setSocketReader(null)
  forgetRelayInfo()
  vi.unstubAllGlobals()
  resetSocketFrames()
})

describe('an answer that arrives late does not bring back a file a newer one left out (LEAFO-11)', () => {
  const list = (...files: string[]) => [{ kinds: [30850], '#d': files, fields: 'newest' }]
  const file = (i: number, d: string): SignedEvent => ({ ...message(i), kind: 30850, tags: [['d', d]] })

  it('the copy lists the file that is still there, and says nothing of the one that went', async () => {
    const [plan, gone] = [file(1, 'plan'), file(2, 'gone')]
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const both = JSON.stringify(['plan', 'gone'])
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { body?: string }) => {
      if (!init?.body) return new Response(JSON.stringify({ supported_nips: [1, 11] }))
      if (!init.body.includes(both)) return new Response('[]')
      await held
      return new Response(JSON.stringify([plan, gone]))
    }))
    await copyLeftHolding([{ kinds: [9], '#h': [ROOM] }], [message(1)])
    await copyToCatchUp('https://relay', ME)

    const late = queryRelay('https://relay', list('plan', 'gone'), 'token', ME)
    await queryRelay('https://relay', list('gone'), 'token', ME)
    release()
    expect((await late).events).toHaveLength(2)

    await vi.waitFor(async () => expect(await readFromCopy('https://relay', list('plan'), ME)).toEqual([plan]))
    expect((await readFromCopy('https://relay', list('gone'), ME)) ?? []).toEqual([])
  })
})

describe('reopening Peek asks the relay only for what changed (THE-6)', () => {
  it('fetches the one message that arrived while Peek was closed, not the room again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ supported_nips: [1, 11, 77] }))))
    const room = [{ kinds: [9], '#h': [ROOM] }]
    const before = Array.from({ length: 30 }, (_, i) => message(i))
    // The copy an earlier visit left on the device.
    await copyLeftHolding(room, before)
    const arrived = message(99)
    const { client, reqs } = liveRelay([...before, arrived])
    setSocketReader(
      createSocketReader({
        getClient: () => client,
        currentPubkey: () => ME,
        budget: { noteRateLimited: vi.fn(() => 0), pausedForMs: () => 0 },
        httpBudget: { pausedForMs: () => 0 },
      }),
    )

    const answer = await queryRelay('https://relay', room, 'token', ME)

    expect(reqs).toEqual([[{ ids: [arrived.id] }]])
    expect(answer.ok).toBe(true)
    expect(answer.events).toHaveLength(31)
    expect(answer.events[0].id).toBe(arrived.id)
  })

  it('asks another company’s relay plainly on a reopen, though Peek’s own relay speaks NIP-77, and gets the whole room', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ supported_nips: [1, 11, 77] }))))
    const OTHER = 'https://other-company-relay'
    const room = [{ kinds: [9], '#h': [ROOM] }]
    // Enough that a catch-up from the copy would be worth it on Peek's own relay.
    const before = Array.from({ length: 30 }, (_, i) => message(i))
    // The copy an earlier visit left of a shared team on the other relay.
    await leaveCopy(OTHER, ME, room, before)
    const arrived = message(99)
    const { client, reqs, reconciled } = liveRelay([...before, arrived])
    readOver(client)

    const answer = await queryRelay(OTHER, room, 'token', ME)

    expect(reconciled).toEqual([])
    expect(reqs).toEqual([room])
    expect(answer.events.map((e) => e.id).sort()).toEqual([...before, arrived].map((e) => e.id).sort())
  })

  it('ends a silent relay when it catches up with nothing new, so the rail stops saying the relay is not answering', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ supported_nips: [1, 11, 77] }))))
    resetFreshnessForTests()
    const room = [{ kinds: [9], '#h': [ROOM] }]
    const held = Array.from({ length: 30 }, (_, i) => message(i))
    await copyLeftHolding(room, held)
    const { client, reqs, reconciled } = liveRelay(held)
    readOver(client)
    recordReadFailure('silent', Date.now() - 1_000)

    const answer = await queryRelay('https://relay', room, 'token', ME)

    expect(reconciled).toEqual(room)
    expect(reqs).toEqual([])
    expect(answer.events).toHaveLength(30)
    expect(currentObservation().lastAnswerAt).toBeGreaterThan(currentObservation().lastReadFailure!.at)
  })

  it('asks as before, each file by its window, while the relay has said to back off', async () => {
    const files = Array.from({ length: 20 }, (_, i) => `30851:${ME}:issue-${i}`)
    const perFile = files.map((a) => ({ kinds: [1111], '#a': [a], limit: 200 }))
    const comments = files.map((a, i) => ({ ...message(i), kind: 1111, tags: [['a', a]] }))
    await copyLeftHolding(perFile, comments)
    const posted: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { body?: string }) => {
        if (!String(url).endsWith('/query')) return new Response(JSON.stringify({ supported_nips: [1, 11, 77] }))
        posted.push(JSON.parse(init!.body!))
        return new Response(JSON.stringify(comments))
      }),
    )
    const { client, reconciled } = liveRelay(comments)
    setSocketReader(
      createSocketReader({
        getClient: () => client,
        currentPubkey: () => ME,
        budget: { noteRateLimited: vi.fn(() => 0), pausedForMs: () => 30_000 },
        httpBudget: { pausedForMs: () => 0 },
      }),
    )

    const answer = await queryRelay('https://relay', perFile, 'token', ME)

    expect(reconciled).toEqual([])
    expect(posted).toEqual([perFile])
    expect(answer.events).toHaveLength(20)
  })

  it('catches up what a screen draws first (the Desk’s teams and rosters) when the copy holds it, not asking it again in full (10912967)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ supported_nips: [1, 11, 77] }))))
    const teams = Array.from({ length: 30 }, (_, i) => `team-${i}`)
    const rosters = [{ kinds: [39002], '#d': teams }]
    const held = teams.map((team, i) => ({ ...message(i), kind: 39002, tags: [['d', team]] }))
    await copyLeftHolding(rosters, held)
    const { client, reqs, reconciled } = liveRelay(held)
    readOver(client)

    const answer = await queryRelay('https://relay', rosters, 'token', ME, 'first')

    expect(reconciled).toEqual(rosters)
    expect(reqs).toEqual([])
    expect(answer.events).toHaveLength(30)
  })

  it('asks a first read in one REQ on the open that first fills the copy, though this page’s reads already hold it (10912967)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ supported_nips: [1, 11, 77] }))))
    resetDeviceCopyForTest(memorySnapshotStorage())
    const teams = Array.from({ length: 30 }, (_, i) => `team-${i}`)
    const rosters = [{ kinds: [39002], '#d': teams }]
    const held = teams.map((team, i) => ({ ...message(i), kind: 39002, tags: [['d', team]] }))
    // An empty copy this page fills itself: another read of the first open has kept these rosters.
    const copy = await copyToCatchUp('https://relay', ME, { firstOpen: true })
    copy!.absorb(rosters, held)
    const { client, reqs, reconciled } = liveRelay(held)
    readOver(client)

    const first = await queryRelay('https://relay', rosters, 'token', ME, 'first')

    expect(reconciled).toEqual([])
    expect(reqs).toEqual([rosters])
    expect(first.events).toHaveLength(30)
    // A read loaded the usual way still catches up from it.
    await queryRelay('https://relay', rosters, 'token', ME)
    expect(reconciled).toEqual(rosters)
  })

  it('asks a first read the copy has never answered in one REQ, as before (10912967)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ supported_nips: [1, 11, 77] }))))
    await copyLeftHolding([], [])
    const room = [{ kinds: [9], '#h': [ROOM] }]
    const { client, reqs, reconciled } = liveRelay([message(1)])
    readOver(client)

    const answer = await queryRelay('https://relay', room, 'token', ME, 'first')

    expect(reconciled).toEqual([])
    expect(reqs).toEqual([room])
    expect(answer.events).toHaveLength(1)
  })

  it('catches a project’s list up once for two reads that name it a moment apart, and again 5 s on (THE-19)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ supported_nips: [1, 11, 77] }))))
      const project = [{ kinds: [30850], authors: [ME], '#d': ['p1'], fields: 'newest' }]
      const held = [{ ...message(1), kind: 30850, tags: [['d', 'p1']] }]
      await copyLeftHolding(project, held)
      const { client, reconciled } = liveRelay(held)
      readOver(client)

      // The team's files, then a read that names the same project among others: as Miky's team opened on 29 Nov.
      await queryRelay('https://relay', project, 'token', ME)
      const again = await queryRelay('https://relay', [...project, { kinds: [9], '#h': [ROOM] }], 'token', ME)
      expect(reconciled).toEqual(project)
      expect(again.events.map((event) => event.id)).toContain(held[0].id)

      vi.setSystemTime(Date.now() + LIST_RECONCILE_STANDS_MS)
      await queryRelay('https://relay', project, 'token', ME)
      expect(reconciled).toEqual([...project, ...project])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the socket sends a catch-up as the relay meters it (THE-6)', () => {
  it('holds a NEG-OPEN for room like a REQ, but sends its rounds at once past REQs waiting for room', () => {
    vi.useFakeTimers()
    const sent: string[] = []
    const shaper = createFrameShaper((data) => sent.push(data), () => Date.now())
    for (let i = 0; i < FRAMES_PER_WINDOW; i++) shaper.send(`["REQ","r${i}",{}]`)
    shaper.send('["NEG-OPEN","n1",{},"61"]')
    shaper.send('["REQ","later",{}]')
    const before = sent.length
    shaper.send('["NEG-MSG","n0","62"]')
    shaper.send('["NEG-CLOSE","n1"]')
    shaper.send('["NEG-CLOSE","n0"]')

    // The rounds of a catch-up already open go now; a NEG-OPEN waits its turn, and so does the close behind it.
    expect(sent.slice(before)).toEqual(['["NEG-MSG","n0","62"]', '["NEG-CLOSE","n0"]'])
    expect(sent).not.toContain('["NEG-OPEN","n1",{},"61"]')
    vi.advanceTimersByTime(20_000)
    expect(sent.slice(-3)).toEqual(['["NEG-OPEN","n1",{},"61"]', '["REQ","later",{}]', '["NEG-CLOSE","n1"]'])
    vi.useRealTimers()
  })
})
