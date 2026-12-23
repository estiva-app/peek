/**
 * Peek's Topics screen as its hook reads it (TOP-4): your topics A–Z with the
 * files their lists hold, the other topics apart, every list in one request,
 * and a topic's rows changed in the same tab when Add file or Remove writes
 * to it.
 *
 * The relay is faked at the bridge, so the reads asserted are the filters that
 * would reach it; titles and archive state come from a faked resolve, as the
 * Folder tree's tests have them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { planListInTopic, planRemoveFromTopic } from '@estiva-app/interop'
import { buildLevelChange, buildMembershipChange } from '@estiva-app/conversation'
import { RelayReadError } from '@/nostr/relayRead'

const VIEWER = 'b38fd2687b17bbde2e8079577cba601936acfe1b731d2d2ba7cdef29a063db46'
const FOLDER = '05bebd5b-b699-4bd4-af50-f5377df0fd67'
const OTHER_FOLDER = 'a1c3e3e0-6f0b-4d55-9a57-3b1d6f2f9e10'

type Event = { id: string; kind: number; pubkey: string; created_at: number; tags: string[][]; content: string; sig: string }
const relay = vi.hoisted(() => ({
  topics: [] as Event[],
  entries: [] as Event[],
  files: [] as Event[],
  /** Membership changes and comments, answered to the filters that name a person. */
  changes: [] as Event[],
  /** Messages, changes and comments on topics and their files: what the order of topics is read from (TOPI-10). */
  activity: [] as Event[],
  /** What the times read answers (SPEC §6.13): each file's current changes by field name, never the changes. */
  times: [] as Array<{ a: string; created_at: number; h: string | null; under?: string; changes: Array<{ id: string; created_at: number; fields: string[] }> }>,
  queryRelay: vi.fn(),
  queryRelayTimes: vi.fn(),
}))
vi.mock('@/nostr/bridge', () => ({ publishSigned: vi.fn(), signViaEstivaId: vi.fn(), queryRelay: relay.queryRelay, queryRelayTimes: relay.queryRelayTimes }))
/** The tab's socket: each live subscription the hook opens, to deliver an event to as the relay would. */
const socket = vi.hoisted(() => ({
  subs: [] as Array<{ filters: Record<string, unknown>[]; onEvent: (event: unknown) => void; closed: boolean }>,
}))
vi.mock('@/nostr/liveTopics', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/nostr/liveTopics')),
  getLiveClient: () => ({
    relay: {
      subscribe: (filters: Record<string, unknown>[], onEvent: (event: unknown) => void) => {
        const sub = { filters, onEvent, closed: false }
        socket.subs.push(sub)
        return { close: () => (sub.closed = true) }
      },
    },
  }),
}))
vi.mock('@/api/relayUrl', () => ({ RELAY_URL: 'https://relay.test', hasRelay: true }))
vi.mock('@/auth/heldSession', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/auth/heldSession')),
  heldToken: () => ({ accessToken: 't', pubkey: VIEWER }),
}))
const seen = vi.hoisted(() => ({
  objects: {} as Record<string, unknown>,
  /** Archived with a file above it: marked only when read `archivedWith`, as interop marks it. */
  withParent: {} as Record<string, unknown>,
  /** The changes naming the viewer inside the membership read's 90-day horizon. */
  horizon: [] as Event[],
  /** Files the viewer muted (`estiva:muted:v1`). */
  muted: new Set<string>(),
  /** Every reference a hook asked to resolve. */
  resolved: [] as string[],
  /** What the column asked its titles' read to do (PEE-89): the test says whether it failed. */
  first: undefined as { waits: () => boolean; settled: (failed: boolean) => void; round: number } | undefined,
  /** References still being read: answered with no entry at all, as the real resolve answers one not back yet. */
  pending: new Set<string>(),
  /** The comments the membership read holds that the viewer wrote or that tag them (ACT-2). */
  named: [] as Event[],
}))
const resolveSeen = vi.hoisted(() => (ref: string, archivedWith = false) => {
  const object = seen.objects[ref] as Record<string, unknown> | undefined
  if (!object) return null
  return archivedWith && seen.withParent[ref] && !object.archived ? { ...object, archived: seen.withParent[ref] } : object
})
vi.mock('./foreign', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('./foreign')),
  useResolvedReferences: (refs: readonly string[], options?: { archivedWith?: boolean; first?: typeof seen.first }) => {
    seen.first = options?.first
    seen.resolved.push(...refs)
    return Object.fromEntries(refs.filter((ref) => !seen.pending.has(ref)).map((ref) => [ref, resolveSeen(ref, options?.archivedWith)]))
  },
}))
vi.mock('@/nostr/foreign', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/nostr/foreign')),
  // Titles and archives as Desk loads them ahead (PEE-109), answered as `useResolvedReferences` is above.
  resolveRootsAsViewer: async (refs: readonly string[], _relay: string, _token: unknown, source?: string, _options?: unknown, lane?: Lane) => {
    if (source !== 'copy') ahead.titleLanes.push(laneNow(lane))
    return Object.fromEntries(refs.map((ref) => [ref, resolveSeen(ref, true)]))
  },
  resolveObjectAsViewer: async (ref: string, _relay: string, _token: unknown, options?: { archivedWith?: boolean }) => resolveSeen(ref, options?.archivedWith),
  // The places' conversations, as the copy on the device answers them (PEE-73): each place one comment.
  conversationsAsViewer: copyRead.fn,
}))
/** What the copy on the device answers to a question, or `null` for one it never held. */
const deviceCopy = vi.hoisted(() => ({ answer: (() => null) as (filters: Array<Record<string, unknown>>) => Event[] | null }))
vi.mock('@/nostr/deviceCopy', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/nostr/deviceCopy')),
  readFromCopy: async (_relay: string, filters: Array<Record<string, unknown>>) => deviceCopy.answer(filters),
}))
type Lane = string | (() => string)
const laneNow = (lane: Lane | undefined) => (typeof lane === 'function' ? lane() : (lane ?? 'click'))
const ahead = vi.hoisted(() => ({ titleLanes: [] as string[] }))
const copyRead = vi.hoisted(() => ({
  // (files, relayUrl, token, source)
  fn: vi.fn(async (...args: [files: Array<{ ref: string }>, relayUrl: string, token: unknown, source?: string]) =>
    Object.fromEntries(args[0].map((file) => [file.ref, [{ id: `c-${file.ref}`, root: `c-${file.ref}`, at: 100, by: 'someone' }]])),
  ),
}))
// The membership read as the shared fold takes it: who you are, its horizon, the changes naming you inside it, your mutes.
vi.mock('@/api/internal/membership', () => ({
  useMembership: () => ({
    state: 'known',
    me: VIEWER,
    floor: Math.floor(Date.now() / 1000) - 90 * 24 * 60 * 60,
    changesOf: (key: string) => seen.horizon.filter((e) => e.tags.some((t) => t[0] === 'a' && t[1] === key)),
    termsOf: (key: string) => ({ member: false, muted: seen.muted.has(key) }),
    namedComments: seen.named,
  }),
}))

import { fileArchiveChanged, holdInitiativesFromCopy, loadInitiativesAhead, readTopicsAgain, resetTopicsColumn, retryTopics, topicListChanged, useListedNews, useReadableTopics, useTopicsColumn } from './useTopicsColumn'
import { forgetSearchedKinds } from '@/nostr/projectFields'
import { TOPIC_ORDER_KEY } from '@/lib/topicOrder'
import { useMembership } from '@/api/internal/membership'
import { useTeamTopics } from './useTeams'
import { recalledBadges, resetBadgeMemoryForTest } from './badgeMemory'
import type { ForeignObject } from '@estiva-app/interop'

/** The relay's NIP-11 document, as the tab reads it once per page. */
let nip11: Record<string, unknown> = {}

const d = (address: string) => address.split(':')[2]!
const event = (kind: number, tags: string[][], at = 100): Event => ({ id: `${kind}-${tags[0]?.[1]}-${at}`, kind, pubkey: VIEWER, created_at: at, tags, content: '', sig: '' })
const topicAt = (dd: string) => `30840:${VIEWER}:${dd}`

const WIDGETS = topicAt('7a384136-31a6-4d91-80ac-1d599464d2f2')
const ALPHA = topicAt('1e2f3a4b-0000-4000-8000-000000000001')
const SOMEBODY = 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00'
// Somebody else's: a topic whose address is the viewer's is theirs from creation, on its page as here.
const STRANGER = `30840:${SOMEBODY}:1e2f3a4b-0000-4000-8000-000000000002`
const ARCHIVED = topicAt('1e2f3a4b-0000-4000-8000-000000000003')
const BUILD_1 = `30850:${VIEWER}:0ebd5fdd-c58a-416e-b8a7-cbdcec77b77f`
const TESTING = `30851:${VIEWER}:c579e675-6365-4b62-9cc1-d14495c22ca2`

/** A topic somebody else started, as the topics re-published on 15 Sep are. */
const OLD = `30840:${SOMEBODY}:1e2f3a4b-0000-4000-8000-000000000004`
const DAY = 24 * 60 * 60

function addOldTopic() {
  relay.topics.push({ ...event(30840, [['d', d(OLD)], ['h', FOLDER]]), pubkey: SOMEBODY })
  seen.objects[OLD] = object(OLD, 'Pitch')
}

const signedAs = (signer: string, id: string, at: number, unsigned: unknown): Event => ({
  id,
  pubkey: signer,
  content: '',
  sig: '',
  ...(unsigned as Omit<Event, 'id' | 'pubkey' | 'content' | 'sig'>),
  created_at: at,
})

/** The viewer's Join of `OLD` 100 days ago, before the membership read's 90-day horizon — or an Add of them by `signer`. */
function oldJoin(signer = VIEWER): Event {
  const at = Math.floor(Date.now() / 1000) - 100 * DAY
  return signedAs(signer, 'join-old', at, buildMembershipChange(signer, at * 1000, { file: OLD, folder: FOLDER, person: VIEWER, member: true }))
}

/** A join (or leave) of the viewer's on `topic` a day ago, inside the horizon. */
function recentMembership(topic: string, member: boolean, daysAgo = 1): Event {
  const at = Math.floor(Date.now() / 1000) - daysAgo * DAY
  return signedAs(VIEWER, `${member ? 'join' : 'leave'}-${topic}-${at}`, at, buildMembershipChange(VIEWER, at * 1000, { file: topic, folder: FOLDER, person: VIEWER, member }))
}

/** A level the viewer chose on `topic` with the switch, `daysAgo` days ago. */
function level(topic: string, value: 'all' | 'important', daysAgo = 1): Event {
  const at = Math.floor(Date.now() / 1000) - daysAgo * DAY
  return signedAs(VIEWER, `level-${topic}-${at}`, at, buildLevelChange(VIEWER, at * 1000, { place: topic, folder: FOLDER, level: value }))
}

const object = (address: string, title: string, extra: Record<string, unknown> = {}) => ({
  ref: address,
  address,
  kind: Number(address.split(':')[0]),
  folder: FOLDER,
  slots: { title: { value: title } },
  ...extra,
})

function list(topic: string, file: string, listed = true, at = 200) {
  const plan = listed ? planListInTopic : planRemoveFromTopic
  for (const unsigned of plan(VIEWER, at * 1000, { topic: { address: topic, folder: FOLDER }, file: d(file) })) {
    relay.entries.push({ id: `e${relay.entries.length}`, pubkey: VIEWER, content: '', sig: '', ...(unsigned as Omit<Event, 'id' | 'pubkey' | 'content' | 'sig'>), created_at: at })
  }
}

/** A filter for the changes and comments that can make one person a member, not a topic's list or root. */
const namesAPerson = (f: Record<string, unknown>) =>
  !f['#O'] && ((f.kinds as number[] | undefined) ?? []).some((kind) => kind === 1851 || kind === 1111) && !!(f['#p'] || f.authors)

/** A list read: the topics' open read (SPEC §6.13), their first records by `d` with each field's current change. */
// The lists' read, not the topics' own roots: since interop 0.144 those are read by the list read too (§6.13), by author.
const isListRead = (f: Record<string, unknown>) => f.fields === 'newest' && !f.authors && ((f.kinds as number[] | undefined) ?? []).includes(30840)
/** Every list request the hook sent: each is the topics whose lists it read. */
const listReads = () =>
  relay.queryRelay.mock.calls
    .map(([, filters]) => filters as Array<Record<string, unknown>>)
    .filter((filters) => filters.some(isListRead))
    .map((filters) => filters.filter(isListRead).flatMap((f) => f['#d'] as string[]))
/** Every request of the order's read: a topic's conversation by its `A` is its first filter. */
const activityReads = () =>
  relay.queryRelay.mock.calls
    .map(([, filters]) => filters as Array<Record<string, unknown>>)
    .filter((filters) => filters.some((f) => ((f.kinds as number[] | undefined) ?? []).includes(9)))

/** As the relay answers one filter: by kind, author, every `#x` tag, `until`, newest first, cut at `limit`. */
function answer(f: Record<string, unknown>, pool: readonly Event[]): Event[] {
  const found = pool.filter(
    (e) =>
      (f.kinds as number[]).includes(e.kind) &&
      (!f.authors || (f.authors as string[]).includes(e.pubkey)) &&
      (f.until === undefined || e.created_at <= (f.until as number)) &&
      Object.entries(f).every(([key, values]) => !key.startsWith('#') || e.tags.some((t) => t[0] === key.slice(1) && (values as string[]).includes(t[1]!))),
  )
  found.sort((a, b) => b.created_at - a.created_at)
  return typeof f.limit === 'number' ? found.slice(0, f.limit) : found
}

/** Each topic's own row in the times read, from its list entries: every field's current change, by id and name. */
function topicTimes() {
  return relay.topics.map((root) => {
    const own = root.tags.find((t) => t[0] === 'd')![1]!
    const current = new Map<string, Event>()
    for (const entry of relay.entries.filter((e) => e.tags.some((t) => t[0] === 'O' && t[1] === own))) {
      const field = entry.tags.find((t) => t[0] === 'field')![1]!
      if ((current.get(field)?.created_at ?? -1) <= entry.created_at) current.set(field, entry)
    }
    const changes = [...current].map(([field, e]) => ({ id: e.id, created_at: e.created_at, fields: [field] }))
    return { a: `30840:${root.pubkey}:${own}`, created_at: root.created_at, h: FOLDER, changes } as (typeof relay.times)[number]
  })
}

/** A message in `topic` by somebody, `at` Unix seconds. */
const message = (topic: string, at: number, id = `m-${topic}-${at}`): Event => ({ ...event(9, [['A', topic], ['h', FOLDER]], at), id, pubkey: SOMEBODY })

const titlesOf = (state: ReturnType<typeof useTopicsColumn>['state']) => {
  if (typeof state !== 'object' || 'failed' in state) return state
  return {
    mine: state.mine.map((topic) => topic.slots.title?.value),
    others: state.others.map((topic) => topic.slots.title?.value),
    // `?? []`: on code from before Archived, the archived-with tests fail on what is listed, not on a missing field.
    archived: (state.archived ?? []).map((topic) => topic.slots.title?.value),
  }
}

beforeEach(() => {
  resetTopicsColumn()
  forgetSearchedKinds()
  nip11 = { supported_extensions: ['nip-er'] }
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => nip11 })))
  relay.entries = []
  relay.topics = [WIDGETS, ALPHA, STRANGER, ARCHIVED].map((address) => ({ ...event(30840, [['d', d(address)], ['h', FOLDER]]), pubkey: address.split(':')[1]! }))
  relay.files = [event(30850, [['d', d(BUILD_1)], ['h', OTHER_FOLDER]]), event(30851, [['d', d(TESTING)], ['h', OTHER_FOLDER]])]
  seen.objects = {
    [WIDGETS]: object(WIDGETS, 'Widgets'),
    [ALPHA]: object(ALPHA, 'alpha'),
    [STRANGER]: object(STRANGER, 'Somebody else’s'),
    [ARCHIVED]: object(ARCHIVED, 'Old', { archived: { by: VIEWER, at: 1 } }),
    [BUILD_1]: object(BUILD_1, 'Widgets 2: build 1'),
    [TESTING]: object(TESTING, 'Testing Widgets'),
  }
  seen.withParent = {}
  // WIDGETS, ALPHA and ARCHIVED are the viewer's own: theirs from creation.
  seen.horizon = []
  seen.muted = new Set()
  seen.resolved = []
  seen.pending = new Set()
  seen.named = []
  relay.changes = []
  relay.activity = []
  socket.subs = []
  window.localStorage.clear()
  relay.queryRelay.mockReset().mockImplementation(async (_url: string, filters: Array<Record<string, unknown>>) => {
    const events = filters.flatMap((f) => {
      // The list read of a topic (ALL-5): its first record and its list entries, as the relay answers `fields: newest`.
      if (f.fields === 'newest') {
        const roots = relay.topics.filter((t) => (f.kinds as number[]).includes(t.kind) && (f['#d'] as string[]).includes(t.tags.find((tag) => tag[0] === 'd')?.[1] ?? ''))
        return roots.flatMap((root) => [root, ...relay.entries.filter((e) => e.tags.some((tag) => tag[0] === 'O' && tag[1] === root.tags.find((t) => t[0] === 'd')?.[1]))])
      }
      // A read by id: the `lists:` changes the times read named.
      if (f.ids) return [...relay.entries, ...relay.activity].filter((e) => (f.ids as string[]).includes(e.id))
      // The membership read's changes naming a person; every other filter over all the relay holds.
      return namesAPerson(f) ? answer(f, relay.changes) : answer(f, [...relay.topics, ...relay.files, ...relay.entries, ...relay.activity])
    })
    return { ok: true, events }
  })
  relay.times = []
  // As the relay answers the times read: by kind and `#d`, or by the file above (`#a`).
  relay.queryRelayTimes.mockReset().mockImplementation(async (_url: string, filters: Array<Record<string, unknown>>) =>
    filters.flatMap((f) =>
      [...topicTimes(), ...relay.times].filter((entry) => {
        const [kind, , dd] = entry.a.split(':')
        if (!(f.kinds as number[]).includes(Number(kind))) return false
        if (f['#d']) return (f['#d'] as string[]).includes(dd!)
        return !!entry.under && (f['#a'] as string[]).includes(entry.under)
      }),
    ),
  )
})

describe('the Topics screen’s topics (TOP-4, TOPI-10)', () => {
  it('lists your topics flat, the one where something last happened first, not A–Z; other topics apart; an archived topic only under Archived', async () => {
    relay.activity = [message(ALPHA, 400), message(WIDGETS, 500)]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(titlesOf(result.current.state)).toEqual({ mine: ['Widgets', 'alpha'], others: ['Somebody else’s'], archived: ['Old'] })
  })

  it('a change to a file a topic lists, in that file’s own team, moves the topic up (TOPI-10)', async () => {
    list(ALPHA, TESTING, true, 200)
    relay.activity = [message(WIDGETS, 400)]
    relay.times = [{ a: TESTING, created_at: 100, h: OTHER_FOLDER, changes: [{ id: 'status', created_at: 500, fields: ['status'] }] }]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'] }))
  })

  it('a rename of a topic does not move it up (TOPI-10, Miky 9 Nov)', async () => {
    relay.activity = [message(ALPHA, 400), { ...event(1851, [['a', WIDGETS], ['h', FOLDER], ['field', 'title'], ['value', 'Widgets!']], 900), id: 'rename' }]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'] })
  })

  it('reads the order of all your topics together, every topic’s conversation in one request', async () => {
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(activityReads()).toHaveLength(1)
    const conversations = activityReads()[0]!.filter((f) => ((f.kinds as number[] | undefined) ?? []).includes(9)).flatMap((f) => f['#A'] as string[])
    expect(conversations.sort()).toEqual([ALPHA, WIDGETS].sort())
  })

  it('a message heard live moves its topic to the top without a reload, and the order is kept for the next visit (TOPI-10)', async () => {
    relay.activity = [message(ALPHA, 400)]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'] }))
    const now = Math.floor(Date.now() / 1000)
    const live = socket.subs.filter((sub) => !sub.closed)
    expect(live).toHaveLength(1)
    act(() => live[0]!.onEvent(message(WIDGETS, now)))
    expect(titlesOf(result.current.state)).toMatchObject({ mine: ['Widgets', 'alpha'] })
    expect(JSON.parse(window.localStorage.getItem(`${TOPIC_ORDER_KEY}.${VIEWER}`)!)).toMatchObject({ [WIDGETS]: now, [ALPHA]: 400 })
  })

  it('a rename heard live does not move its topic (TOPI-10)', async () => {
    relay.activity = [message(ALPHA, 400)]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'] }))
    const rename = { ...event(1851, [['a', WIDGETS], ['h', FOLDER], ['field', 'title'], ['value', 'Widgets!']], Math.floor(Date.now() / 1000)), id: 'rename-live' }
    act(() => socket.subs[0]!.onEvent(rename))
    expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'] })
  })

  it('draws the order this browser last saw at once, while the order is read again (TOPI-10)', async () => {
    window.localStorage.setItem(`${TOPIC_ORDER_KEY}.${VIEWER}`, JSON.stringify({ [WIDGETS]: 900, [ALPHA]: 300 }))
    const answered = relay.queryRelay.getMockImplementation()!
    // The order's read never answers.
    relay.queryRelay.mockImplementation((url: string, filters: Array<Record<string, unknown>>) =>
      filters.some((f) => ((f.kinds as number[] | undefined) ?? []).includes(9)) ? new Promise(() => {}) : answered(url, filters),
    )
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['Widgets', 'alpha'] }))
  })

  it('the first time on this browser, a skeleton until the order is read, never a list that then jumps (TOPI-10)', async () => {
    let answerOrder: () => void = () => {}
    const answered = relay.queryRelay.getMockImplementation()!
    relay.queryRelay.mockImplementation((url: string, filters: Array<Record<string, unknown>>) =>
      filters.some((f) => ((f.kinds as number[] | undefined) ?? []).includes(9))
        ? new Promise((done) => (answerOrder = () => done(answered(url, filters))))
        : answered(url, filters),
    )
    relay.activity = [message(WIDGETS, 500)]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(activityReads()).toHaveLength(1))
    expect(result.current.state).toBe('loading')
    await act(async () => answerOrder())
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['Widgets', 'alpha'] }))
  })

  it('a failed order read still draws your topics, by what this browser last saw (TOPI-10)', async () => {
    window.localStorage.setItem(`${TOPIC_ORDER_KEY}.${VIEWER}`, JSON.stringify({ [WIDGETS]: 900 }))
    const answered = relay.queryRelay.getMockImplementation()!
    relay.queryRelay.mockImplementation(async (url: string, filters: Array<Record<string, unknown>>) =>
      filters.some((f) => ((f.kinds as number[] | undefined) ?? []).includes(9)) ? { ok: false, reason: 'rate-limited' } : answered(url, filters),
    )
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['Widgets', 'alpha'] }))
  })

  it('closes its live watch when nothing draws the order any more (TOPI-10)', async () => {
    const { result, unmount } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    await waitFor(() => expect(socket.subs).toHaveLength(1))
    unmount()
    expect(socket.subs[0]!.closed).toBe(true)
  })

  it('on a relay that says a kept-open request hears what asking again would return, the live watch names no team, so a comment in a team no topic names still moves its topic (TOPI-12)', async () => {
    nip11 = { supported_extensions: ['nip-er', 'buzz-live-as-stored'] }
    list(ALPHA, TESTING, true, 200)
    relay.activity = [message(WIDGETS, 400)]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['Widgets', 'alpha'] }))
    await waitFor(() => expect(socket.subs).toHaveLength(1))
    const filters = socket.subs[0]!.filters
    expect(filters.some((f) => (f['#A'] as string[] | undefined)?.includes(TESTING))).toBe(true)
    for (const f of filters) expect(f['#h']).toBeUndefined()
    const comment = { ...event(1111, [['A', TESTING], ['h', 'a-team-no-topic-names']], Math.floor(Date.now() / 1000)), id: 'comment-live' }
    act(() => socket.subs[0]!.onEvent(comment))
    expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'] })
  })

  it('on a relay that does not say so, the live watch names the teams of the topics and their files (TOPI-12)', async () => {
    list(ALPHA, TESTING, true, 200)
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    await waitFor(() => expect(socket.subs).toHaveLength(1))
    for (const f of socket.subs[0]!.filters) expect(new Set(f['#h'] as string[])).toEqual(new Set([FOLDER, OTHER_FOLDER]))
  })

  /** Every filter of the order's read that asks for a file's changes whole: `kind:1851` by the file's `#a`. */
  const changeReadsOf = (file: string) =>
    relay.queryRelay.mock.calls
      .flatMap(([, filters]) => filters as Array<Record<string, unknown>>)
      .filter((f) => ((f.kinds as number[] | undefined) ?? []).includes(1851) && ((f['#a'] as string[] | undefined) ?? []).includes(file))
  const timesFilters = () => relay.queryRelayTimes.mock.calls.flatMap(([, filters]) => filters as Array<Record<string, unknown>>)

  it('a listed file’s change is read as its time, never whole, and still moves its topic up (ALO-22)', async () => {
    list(WIDGETS, TESTING, true, 200)
    relay.activity = [message(ALPHA, 400)]
    relay.times = [{ a: TESTING, created_at: 100, h: OTHER_FOLDER, changes: [{ id: 'status-600', created_at: 600, fields: ['status'] }] }]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(timesFilters()).toContainEqual({ fields: 'times', kinds: [30851], '#d': [d(TESTING)] })
    expect(changeReadsOf(TESTING)).toEqual([])
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['Widgets', 'alpha'] }))
  })

  it('back on Topics within a minute, a message heard there still moves its topic to the top (TOPI-10)', async () => {
    relay.activity = [message(ALPHA, 400)]
    const first = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(titlesOf(first.result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'] }))
    first.unmount()
    // Back at once: nothing kept the order current while away, so it is read again and heard again.
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(socket.subs.filter((sub) => !sub.closed)).toHaveLength(1))
    const now = Math.floor(Date.now() / 1000)
    act(() => socket.subs.find((sub) => !sub.closed)!.onEvent(message(WIDGETS, now)))
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['Widgets', 'alpha'] }))
  })

  it('a topic archived with the project above it is under Archived, not among yours or the other topics (b1ace226)', async () => {
    const PROJECT = `30850:${VIEWER}:archived-project`
    seen.withParent[ALPHA] = { by: VIEWER, at: 1, with: PROJECT }
    seen.withParent[STRANGER] = { by: VIEWER, at: 1, with: PROJECT }
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(titlesOf(result.current.state)).toEqual({ mine: ['Widgets'], others: [], archived: ['alpha', 'Old', 'Somebody else’s'] })
  })

  it('a topic archived in this tab moves to Archived without a reload, and unarchived moves back (b1ace226)', async () => {
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    seen.objects[WIDGETS] = object(WIDGETS, 'Widgets', { archived: { by: VIEWER, at: 2 } })
    await act(() => fileArchiveChanged(WIDGETS))
    expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha'], archived: ['Old', 'Widgets'] })
    seen.objects[WIDGETS] = object(WIDGETS, 'Widgets')
    await act(() => fileArchiveChanged(WIDGETS))
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'], archived: ['Old'] }))
  })

  it('Archive then Undo at once: the later re-read is drawn even when the earlier one answers last (b1ace226)', async () => {
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    const nostr = await import('@/nostr/foreign')
    let answerArchive: (value: unknown) => void = () => {}
    const resolve = vi.spyOn(nostr, 'resolveObjectAsViewer')
    resolve.mockImplementationOnce(() => new Promise((done) => (answerArchive = done)) as never)
    resolve.mockImplementationOnce(async () => object(WIDGETS, 'Widgets') as never)
    const archiving = fileArchiveChanged(WIDGETS)
    await act(() => fileArchiveChanged(WIDGETS))
    await act(async () => {
      answerArchive(object(WIDGETS, 'Widgets', { archived: { by: VIEWER, at: 2 } }))
      await archiving
    })
    expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'], archived: ['Old'] })
    resolve.mockRestore()
  })

  it("a listed file's newest comment, from the order's read, and one heard live are what its topic's dot judges, with no request added (TOPI-3)", async () => {
    list(ALPHA, TESTING, true, 200)
    const onTesting = (id: string, at: number): Event => ({ ...event(1111, [['A', TESTING], ['K', '30851'], ['a', TESTING], ['k', '30851'], ['h', OTHER_FOLDER]], at), id, pubkey: SOMEBODY })
    relay.activity = [message(WIDGETS, 400), onTesting('said-before', 500)]

    // The column alone, for how many requests its read takes.
    const alone = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(titlesOf(alone.result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'] }))
    alone.unmount()
    const requests = relay.queryRelay.mock.calls.length
    resetTopicsColumn()
    relay.queryRelay.mockClear()
    socket.subs = []

    const { result } = renderHook(() => ({ column: useTopicsColumn(), news: useListedNews() }))
    await waitFor(() => expect(result.current.news.get(ALPHA)?.map((one) => one.file)).toEqual([TESTING]))
    expect(result.current.news.get(ALPHA)![0]!.events.map((e) => e.id)).toEqual(['said-before'])
    expect(relay.queryRelay.mock.calls.length).toBe(requests)

    // Heard live, older than the topic's time or not: it reaches the topic's news with no read.
    await waitFor(() => expect(socket.subs.filter((sub) => !sub.closed)).toHaveLength(1))
    act(() => socket.subs.find((sub) => !sub.closed)!.onEvent(onTesting('said-live', Math.floor(Date.now() / 1000))))
    expect(result.current.news.get(ALPHA)![0]!.events.map((e) => e.id)).toEqual(['said-before', 'said-live'])
    expect(relay.queryRelay.mock.calls.length).toBe(requests)
  })

  it('a topic’s news holds the comments naming the viewer on a listed file and one level under it, not two levels down (ACT-2)', async () => {
    const DOC = `30842:${VIEWER}:5b0c7e1a-1111-4111-8111-000000000001`
    const PAGE = `30842:${SOMEBODY}:5b0c7e1a-2222-4222-8222-000000000002`
    const SUBPAGE = `30842:${SOMEBODY}:5b0c7e1a-3333-4333-8333-000000000003`
    seen.objects[DOC] = object(DOC, 'Handbook')
    list(ALPHA, DOC, true, 200)
    // A page under the listed document, and a page under that one.
    relay.files.push(
      event(30842, [['d', d(DOC)], ['h', OTHER_FOLDER]], 100),
      { ...event(30842, [['d', d(PAGE)], ['a', DOC], ['h', OTHER_FOLDER]], 150), pubkey: SOMEBODY },
      { ...event(30842, [['d', d(SUBPAGE)], ['a', PAGE], ['h', OTHER_FOLDER]], 160), pubkey: SOMEBODY },
    )
    const on = (file: string, id: string, at: number, by = SOMEBODY, tag: 'A' | 'O' = 'A'): Event => ({
      ...event(1111, [[tag, tag === 'A' ? file : d(file)], ['K', '30842'], ['k', '30842'], ['p', VIEWER], ['h', OTHER_FOLDER]], at),
      id,
      pubkey: by,
    })
    // The order's read holds the page's newest comment; the membership read holds it too, and the rest naming the viewer.
    relay.times = [
      { a: PAGE, created_at: 150, h: OTHER_FOLDER, under: DOC, changes: [] },
      { a: SUBPAGE, created_at: 160, h: OTHER_FOLDER, under: PAGE, changes: [] },
    ]
    const onPage = on(PAGE, 'page-held', 500)
    relay.activity = [onPage]
    seen.named = [on(DOC, 'doc-mine', 300, VIEWER), onPage, on(PAGE, 'page-by-id', 400, SOMEBODY, 'O'), on(SUBPAGE, 'subpage', 600)]

    const { result } = renderHook(() => ({ column: useTopicsColumn(), news: useListedNews() }))
    await waitFor(() => expect(result.current.news.get(ALPHA)?.map((one) => one.file)).toEqual([DOC, PAGE]))
    expect(result.current.news.get(ALPHA)!.map(({ file, events, under }) => ({ file, ids: events.map((e) => e.id), under: !!under }))).toEqual([
      { file: DOC, ids: ['doc-mine'], under: false },
      { file: PAGE, ids: ['page-by-id', 'page-held'], under: true },
    ])
  })

  it('reads none of the listed files’ fields: the column draws no file under a topic (TOPI-10)', async () => {
    list(WIDGETS, TESTING)
    list(WIDGETS, BUILD_1)
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(seen.resolved).toContain(WIDGETS)
    expect(seen.resolved).not.toContain(TESTING)
    expect(seen.resolved).not.toContain(BUILD_1)
  })

  it('reads every one of your topics’ lists in one request, not one per topic', async () => {
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(listReads()).toHaveLength(1)
    expect(listReads()[0]!.sort()).toEqual([d(ALPHA), d(WIDGETS)].sort())
  })

  it('a file added on a topic’s page reads only that topic’s list again, and the order with it, so the file’s activity counts (TOPI-10)', async () => {
    relay.activity = [message(ALPHA, 400)]
    relay.times = [{ a: TESTING, created_at: 100, h: OTHER_FOLDER, changes: [{ id: 'status', created_at: 300, fields: ['status'] }] }]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'] }))
    // Added at 600: its entry is news on the topic, and the file's own change is now read for it.
    list(WIDGETS, TESTING, true, 600)
    act(() => topicListChanged(WIDGETS))
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['Widgets', 'alpha'] }))
    expect(listReads().at(-1)).toEqual([d(WIDGETS)])
    expect(activityReads()).toHaveLength(2)
  })

  it('a topic joined from Other topics moves up among yours, in its place by activity', async () => {
    relay.activity = [message(ALPHA, 400), message(STRANGER, 500)]
    const { result, rerender } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ others: ['Somebody else’s'] }))
    seen.horizon = [recentMembership(STRANGER, true)]
    rerender()
    await waitFor(() => expect(titlesOf(result.current.state)).toEqual({ mine: ['Somebody else’s', 'alpha', 'Widgets'], others: [], archived: ['Old'] }))
  })

  it('a topic joined 100 days ago, with nothing naming you since, is among yours, as its page counts you (7525c414)', async () => {
    addOldTopic()
    relay.changes = [oldJoin()]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(titlesOf(result.current.state)).toEqual({
      mine: ['alpha', 'Widgets', 'Pitch'],
      others: ['Somebody else’s'],
      archived: ['Old'],
    })
  })

  it('a topic somebody else added you to 100 days ago, with nothing naming you since, is among yours (7525c414)', async () => {
    addOldTopic()
    relay.changes = [oldJoin(SOMEBODY)]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets', 'Pitch'] })
  })

  it('a topic yours by an old join moves to Other topics when you leave it in this tab (7525c414)', async () => {
    addOldTopic()
    relay.changes = [oldJoin()]
    const { result, rerender } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets', 'Pitch'] }))
    // The Leave reaches the membership read: it now has a word on the topic, and it is not yours.
    seen.horizon = [recentMembership(OLD, false)]
    rerender()
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ others: ['Pitch', 'Somebody else’s'] }))
  })

  it('asks about every topic the membership read has no word on in one request, and about none it has (7525c414)', async () => {
    addOldTopic()
    relay.changes = [oldJoin()]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    const pastReads = relay.queryRelay.mock.calls
      .map(([, filters]) => filters as Array<Record<string, unknown>>)
      .filter((filters) => filters.some(namesAPerson))
    expect(pastReads).toHaveLength(1)
    expect(new Set(pastReads[0]!.flatMap((f) => (f['#a'] ?? f['#A']) as string[]))).toEqual(new Set([OLD, STRANGER]))
  })

  it('a topic the membership read has a word on — you left it — stays under Other topics, whatever an older join says (7525c414)', async () => {
    addOldTopic()
    relay.changes = [oldJoin()]
    seen.horizon = [recentMembership(OLD, false)]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(titlesOf(result.current.state)).toMatchObject({ others: ['Pitch', 'Somebody else’s'] })
  })

  /*
    TEA-6, decided by Miky 6 Nov: Your topics follows the shared rule Ship's
    Topics reads — any level or Add puts a topic there, Not following takes it
    out, writing in it does not, and a muted topic is not yours.
  */
  it('a topic you only chose a level on with the switch is among yours', async () => {
    seen.horizon = [level(STRANGER, 'all')]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets', 'Somebody else’s'], others: [] })
  })

  it('a topic you chose a level on, then set to Not following, is under Other topics', async () => {
    seen.horizon = [level(STRANGER, 'important', 2), recentMembership(STRANGER, false, 1)]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'], others: ['Somebody else’s'] })
  })

  it('a topic you chose a level on 100 days ago, with nothing naming you since, is among yours', async () => {
    relay.changes = [{ ...level(STRANGER, 'important', 100), id: 'level-old' }]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets', 'Somebody else’s'] })
  })

  it('a topic you only wrote in is not yours, and its past read asks for no comment', async () => {
    const at = Math.floor(Date.now() / 1000) - 100 * DAY
    relay.changes = [{ ...event(1111, [['A', STRANGER], ['a', STRANGER], ['h', FOLDER]], at), id: 'wrote' }]
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(titlesOf(result.current.state)).toMatchObject({ others: ['Somebody else’s'] })
    const pastReads = relay.queryRelay.mock.calls.flatMap(([, filters]) => (filters as Array<Record<string, unknown>>).filter(namesAPerson))
    expect(pastReads.flatMap((f) => f.kinds as number[])).not.toContain(1111)
  })

  it('a topic you joined and then muted is under Other topics', async () => {
    seen.horizon = [recentMembership(STRANGER, true)]
    seen.muted = new Set([STRANGER])
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(titlesOf(result.current.state)).toMatchObject({ others: ['Somebody else’s'] })
  })

  it('a file opened by link belongs under Topics when a topic of yours is it or lists it, else under Folders', async () => {
    list(WIDGETS, TESTING)
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    expect(result.current.column(TESTING)).toBe('topics')
    expect(result.current.column(WIDGETS)).toBe('topics')
    expect(result.current.column(BUILD_1)).toBe('folders')
    expect(result.current.column(STRANGER)).toBe('folders')
  })
})

/*
  A relay restart is 18–19 s of "Failed to fetch" at every deploy. Initiatives opened in one said "Couldn’t load your
  initiatives. Reload to try again." after five seconds and stayed so with the relay back; one read unanswered beside an
  open file flashed the same words (Sentry PEEK-G).
*/
describe('Initiatives while the relay gives no answer (PEE-89)', () => {
  const pass = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
  /** Every state drawn, in order, each said once. */
  const open = () => {
    const drawn: string[] = []
    const hook = renderHook(() => {
      const { state } = useTopicsColumn()
      const says = typeof state === 'string' ? state : 'failed' in state ? 'failed' : 'drawn'
      if (drawn.at(-1) !== says) drawn.push(says)
      return state
    })
    return { drawn, hook }
  }
  type Filters = Array<Record<string, unknown>>
  /** Reads matching `which` fail while `fails()`; the rest are answered. */
  const failing = (fails: () => boolean, which: (filters: Filters) => boolean = () => true, failure: () => Error = () => new TypeError('Failed to fetch')) => {
    const answered = relay.queryRelay.getMockImplementation()!
    relay.queryRelay.mockImplementation(async (...args: unknown[]) => {
      if (which(args[1] as Filters) && fails()) throw failure()
      return answered(...args)
    })
  }
  const lists = (filters: Filters) => filters.some(isListRead)

  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    cleanup()
    // An outage a case left open ends before the next one.
    await vi.advanceTimersByTimeAsync(120_000)
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('a restart is waited out: loading, then your initiatives, and never that they could not load', async () => {
    const back = Date.now() + 19_000
    failing(() => Date.now() < back)
    const { drawn } = open()
    await pass(18_000)
    expect(drawn).toEqual(['loading'])
    await pass(12_000)
    expect(drawn).toEqual(['loading', 'drawn'])
  })

  it('one unanswered read of the lists is asked again, and nothing says it failed', async () => {
    let left = 1
    failing(() => left-- > 0, lists)
    const { drawn } = open()
    await pass(5_000)
    expect(drawn).toEqual(['loading', 'drawn'])
  })

  it('still away after half a minute it says so, stays said while it is asked again, and an answer ends it', async () => {
    let gone = true
    failing(() => gone)
    const { drawn } = open()
    await pass(35_000)
    expect(drawn).toEqual(['loading', 'failed'])
    await pass(40_000)
    expect(drawn).toEqual(['loading', 'failed'])
    gone = false
    await pass(60_000)
    // The loading shape while the rest of it is read, then the list.
    expect(drawn).toEqual(['loading', 'failed', 'loading', 'drawn'])
    // Answered: nothing more is asked on the timer.
    const asked = relay.queryRelay.mock.calls.length
    await pass(120_000)
    expect(relay.queryRelay.mock.calls.length).toBe(asked)
  })

  it('a refusal is said at once, and the lists’ stays said while the topics answer', async () => {
    let refused = true
    failing(() => refused, lists, () => new RelayReadError('query failed: restricted: not a member'))
    const { drawn } = open()
    await pass(1_000)
    expect(drawn).toEqual(['loading', 'failed'])
    await pass(65_000)
    expect(drawn).toEqual(['loading', 'failed'])
    refused = false
    await pass(35_000)
    // The loading shape while the rest of it is read, then the list.
    expect(drawn).toEqual(['loading', 'failed', 'loading', 'drawn'])
  })

  it('titles that could not be read are said, never “no initiatives”, and asked again until they answer', async () => {
    const topics = Object.keys(seen.objects)
    topics.forEach((ref) => seen.pending.add(ref))
    const { drawn } = open()
    await pass(1_000)
    expect(seen.first!.waits()).toBe(true)
    act(() => seen.first!.settled(true))
    expect(drawn).toEqual(['loading', 'failed'])
    // The next one is the tab's refresh: it does not wait on top of it.
    expect(seen.first!.waits()).toBe(false)
    const round = seen.first!.round
    await pass(65_000)
    expect(seen.first!.round).toBeGreaterThan(round)
    expect(drawn).toEqual(['loading', 'failed'])
    seen.pending.clear()
    act(() => seen.first!.settled(false))
    await pass(1_000)
    expect(drawn.at(-1)).toBe('drawn')
  })

  it('“Try again” while the lists are still unanswered ends in an answer, never on the loading shape for good', async () => {
    let gone = true
    failing(() => gone, lists)
    const { drawn } = open()
    await pass(35_000)
    expect(drawn).toEqual(['loading', 'failed'])
    // The topics do not answer the press either.
    failing(() => gone)
    act(() => retryTopics())
    await pass(35_000)
    expect(drawn).toEqual(['loading', 'failed', 'loading', 'failed'])
    gone = false
    await pass(35_000)
    expect(drawn.at(-1)).toBe('drawn')
  })

  it('a title missing after the wait is said, not left out of the list', async () => {
    const [one] = Object.keys(seen.objects)
    seen.pending.add(one)
    const { drawn } = open()
    const { result: teams } = renderHook(() => useTeamTopics())
    await pass(1_000)
    act(() => seen.first!.settled(true))
    expect(drawn).toEqual(['loading', 'failed'])
    expect(teams.current).toMatchObject({ loading: false, failed: false, missing: [one] })
    expect(teams.current.topics.size).toBeGreaterThan(0)
  })

  it('whether you joined a topic long ago is waited for too, and asked again: the topic is never left out unsaid', async () => {
    list(WIDGETS, BUILD_1)
    seen.horizon = []
    let gone = true
    const pastRead = (filters: Filters) => filters.some((filter) => '#p' in filter && '#a' in filter)
    failing(() => gone, pastRead)
    const { drawn } = open()
    await pass(20_000)
    expect(drawn).toEqual(['loading'])
    await pass(15_000)
    expect(drawn).toEqual(['loading', 'failed'])
    gone = false
    await pass(35_000)
    expect(drawn.at(-1)).toBe('drawn')
  })

  it('Teams hears that its topics could not be read, rather than drawing teams without them', async () => {
    let gone = true
    failing(() => gone)
    const { result } = renderHook(() => useTeamTopics())
    await pass(20_000)
    expect(result.current).toMatchObject({ loading: true, failed: false })
    await pass(15_000)
    expect(result.current).toMatchObject({ loading: false, failed: true })
    gone = false
    await pass(35_000)
    expect(result.current).toMatchObject({ loading: false, failed: false })
    expect(result.current.topics.size).toBeGreaterThan(0)
  })

  it('“Try again” is loading, not failed, until the answer', async () => {
    let gone = true
    failing(() => gone)
    const { drawn } = open()
    await pass(35_000)
    gone = false
    act(() => retryTopics())
    await pass()
    expect(drawn).toEqual(['loading', 'failed', 'loading', 'drawn'])
  })
})

describe('the Teams column’s topics (TEA-5)', () => {
  it('draws every active topic you can read while the topics’ lists are still unanswered, and asks for no list', async () => {
    list(WIDGETS, BUILD_1)
    const answer = relay.queryRelay.getMockImplementation()!
    // A topic's list never answers: the Topics screen's heaviest read, which no team row draws.
    relay.queryRelay.mockImplementation((url: string, filters: Array<Record<string, unknown>>) =>
      filters.some((f) => f['#O']) ? new Promise(() => {}) : answer(url, filters),
    )
    const { result } = renderHook(() => useTeamTopics())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect([...result.current.topics.values()].map((topic) => topic.slots.title?.value)).toEqual(['alpha', 'Somebody else’s', 'Widgets'])
    expect(listReads()).toEqual([])
  })

  /*
    A topic just started (Katerina, 17 November: after starting one "the left column is like it's reloaded"): the read
    after its writes names it before its object is read. The columns keep their rows and add it once it resolves.
  */
  it('a read naming a topic not resolved yet keeps the topics drawn, never loading again; it is added once it resolves', async () => {
    const { result, rerender } = renderHook(() => useTeamTopics())
    await waitFor(() => expect(result.current.loading).toBe(false))
    const NEW = topicAt('1e2f3a4b-0000-4000-8000-0000000000aa')
    relay.topics.push({ ...event(30840, [['d', d(NEW)], ['h', FOLDER]]), pubkey: VIEWER })
    seen.pending.add(NEW)
    act(() => readTopicsAgain())
    await waitFor(() => expect(seen.resolved).toContain(NEW))
    expect(result.current.loading).toBe(false)
    expect(result.current.topics.has(WIDGETS)).toBe(true)
    expect(result.current.topics.has(NEW)).toBe(false)
    seen.pending.delete(NEW)
    seen.objects[NEW] = object(NEW, 'Just started')
    rerender()
    await waitFor(() => expect(result.current.topics.has(NEW)).toBe(true))
  })

  it('drawn once, Initiatives keeps drawing while a later read’s topic waits for the history read that places it (17 November)', async () => {
    // Only the viewer's own topics at first: the membership read has a word on every one.
    relay.topics = [WIDGETS, ALPHA].map((address) => ({ ...event(30840, [['d', d(address)], ['h', FOLDER]]), pubkey: VIEWER }))
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    // Somebody else starts a topic; the read that places it for the viewer (their history) is slow.
    const answerNow = relay.queryRelay.getMockImplementation()!
    relay.queryRelay.mockImplementation((url: string, filters: Array<Record<string, unknown>>) =>
      filters.some(namesAPerson) ? new Promise(() => {}) : answerNow(url, filters),
    )
    relay.topics.push({ ...event(30840, [['d', d(STRANGER)], ['h', FOLDER]]), pubkey: SOMEBODY })
    act(() => readTopicsAgain())
    await waitFor(() => expect(seen.resolved).toContain(STRANGER))
    // Never back to the skeleton: the rows stay, and the new topic is drawn once it is placed.
    expect(typeof result.current.state).toBe('object')
  })

  it('the first time, nothing is drawn until every topic is resolved', async () => {
    seen.pending.add(ALPHA)
    const { result } = renderHook(() => useTeamTopics())
    await waitFor(() => expect(seen.resolved).toContain(ALPHA))
    expect(result.current.loading).toBe(true)
  })
})

describe('the places’ dots, ready before a team is opened (PEE-73)', () => {
  const placeOf = (address: string) => ({ ref: address, address }) as unknown as ForeignObject

  beforeEach(() => {
    copyRead.fn.mockClear()
    resetBadgeMemoryForTest()
    // The tab is idle at once: no real wait for the warm.
    vi.stubGlobal('requestIdleCallback', (run: () => void) => {
      queueMicrotask(run)
      return 1
    })
    vi.stubGlobal('cancelIdleCallback', () => {})
  })
  afterEach(() => {
    // Unmount first: the warm's cleanup cancels through the stub.
    cleanup()
    vi.unstubAllGlobals()
  })

  it('a tab on Initiatives answers every readable place’s conversation from the copy, as the Teams column asks it, and asks the relay nothing for it', async () => {
    const { result } = renderHook(() => useTeamTopics())
    await waitFor(() => expect(result.current.topics.size).toBeGreaterThan(0))
    await waitFor(() => expect(Object.keys(recalledBadges(VIEWER, [placeOf(WIDGETS), placeOf(ALPHA)]))).toHaveLength(2))
    const [files, , , source] = copyRead.fn.mock.calls.at(-1)!
    expect(source).toBe('copy')
    // The same places, in the same order, as the Teams column's own read: the copy answers only a read it has seen.
    expect(files.map((file) => file.ref)).toEqual([...result.current.topics.values()].map((topic) => topic.ref))
    expect(copyRead.fn.mock.calls.every((call) => call[3] === 'copy')).toBe(true)
  })

  it('does not ask the copy again once every place is answered', async () => {
    const first = renderHook(() => useTeamTopics())
    await waitFor(() => expect(copyRead.fn).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(Object.keys(recalledBadges(VIEWER, [placeOf(WIDGETS)]))).toHaveLength(1))
    first.unmount()
    renderHook(() => useTeamTopics())
    await waitFor(() => expect(seen.resolved).toContain(ALPHA))
    expect(copyRead.fn).toHaveBeenCalledTimes(1)
  })
})

/*
  PEE-109: Desk loads what Initiatives and Teams draw their rows from before either is opened. Miky, 18 December: "I open
  Initiative or Team, and only then the Initiative and Team starts loading. But that should be preload."
*/
describe('Initiatives loaded ahead from the Desk (PEE-109)', () => {
  const viewer = { relayUrl: 'https://relay.test', token: { accessToken: 't', pubkey: VIEWER } } as Parameters<typeof loadInitiativesAhead>[0]
  const membership = () => renderHook(() => useMembership()).result.current as ReturnType<Parameters<typeof loadInitiativesAhead>[1]>
  const load = () => loadInitiativesAhead(viewer, membership)
  /** The lane each relay read went in, as it stood when it was sent. */
  let lanes: string[]

  beforeEach(() => {
    ahead.titleLanes.length = 0
    lanes = []
    const answered = relay.queryRelay.getMockImplementation()!
    relay.queryRelay.mockImplementation((...args: unknown[]) => {
      lanes.push(laneNow(args[4] as Lane | undefined))
      return answered(...args)
    })
  })

  it('draws its rows on the first render, in an order it does not ask for again', async () => {
    relay.activity = [message(WIDGETS, 500)]
    addOldTopic()
    relay.changes = [oldJoin()]
    await load()
    const { result } = renderHook(() => useTopicsColumn())
    expect(titlesOf(result.current.state)).toMatchObject({ mine: ['Widgets', 'alpha', 'Pitch'], archived: ['Old'] })
    const orders = relay.queryRelayTimes.mock.calls.length
    await act(async () => {})
    expect(relay.queryRelayTimes.mock.calls.length).toBe(orders)
  })

  it("still draws its rows on the first render when `[`'s list was opened first (PEE-118)", async () => {
    relay.activity = [message(WIDGETS, 500)]
    addOldTopic()
    relay.changes = [oldJoin()]
    renderHook(() => useReadableTopics({ screen: false }))
    await load()
    const { result } = renderHook(() => useTopicsColumn())
    expect(titlesOf(result.current.state)).toMatchObject({ mine: ['Widgets', 'alpha', 'Pitch'] })
  })

  it('a topic started elsewhere between the load and the click shows on the open screen', async () => {
    await load()
    const NEW = topicAt('1e2f3a4b-0000-4000-8000-000000000008')
    relay.topics.push({ ...event(30840, [['d', d(NEW)], ['h', FOLDER]]), pubkey: VIEWER })
    seen.objects[NEW] = object(NEW, 'Started meanwhile')
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect((titlesOf(result.current.state) as { mine: string[] }).mine).toContain('Started meanwhile'))
  })

  it('a topic started while the load was out shows on a screen opened meanwhile', async () => {
    const answered = relay.queryRelay.getMockImplementation()!
    let answerOld: () => void = () => {}
    relay.queryRelay.mockImplementationOnce(async (...args: unknown[]) => {
      const before = await answered(...args)
      return new Promise((done) => (answerOld = () => done(before)))
    })
    const loading = load()
    await act(async () => {})
    const NEW = topicAt('1e2f3a4b-0000-4000-8000-000000000007')
    relay.topics.push({ ...event(30840, [['d', d(NEW)], ['h', FOLDER]]), pubkey: VIEWER })
    seen.objects[NEW] = object(NEW, 'Started meanwhile')
    const { result } = renderHook(() => useTopicsColumn())
    await act(async () => answerOld())
    await loading
    await waitFor(() => expect((titlesOf(result.current.state) as { mine: string[] }).mine).toContain('Started meanwhile'))
  })

  it('asks for everything beside the connection the Desk reads on, and opens no live watch', async () => {
    await load()
    expect(lanes.length).toBeGreaterThan(0)
    expect(new Set(lanes)).toEqual(new Set(['post']))
    expect(ahead.titleLanes).toEqual(['post'])
    expect(socket.subs.filter((sub) => !sub.closed)).toEqual([])
  })

  it('a failed load holds nothing and says why, and the screen opened after it asks for itself', async () => {
    const answered = relay.queryRelay.getMockImplementation()!
    relay.queryRelay.mockImplementation(async () => ({ ok: false, events: [], reason: 'ahead: no EOSE' }))
    await expect(load()).rejects.toThrow()
    relay.queryRelay.mockImplementation(answered)
    const { result } = renderHook(() => useTopicsColumn())
    expect(result.current.state).toBe('loading')
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'] }))
  })

  it('a screen opened while a load ahead is out draws, even when that load then fails', async () => {
    const answered = relay.queryRelay.getMockImplementation()!
    let fail: () => void = () => {}
    relay.queryRelay.mockImplementationOnce(() => new Promise((done) => (fail = () => done({ ok: false, events: [], reason: 'ahead: no EOSE' }))))
    const loading = load().catch(() => 'failed')
    const { result } = renderHook(() => useTopicsColumn())
    expect(result.current.state).toBe('loading')
    relay.queryRelay.mockImplementation(answered)
    await act(async () => fail())
    await expect(loading).resolves.toBe('failed')
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'] }))
  })

  it('a second try asks only for what the first did not get', async () => {
    const answered = relay.queryRelay.getMockImplementation()!
    relay.queryRelay.mockImplementation(async (...args: unknown[]) =>
      (args[1] as Array<Record<string, unknown>>).some(isListRead) ? { ok: false, events: [], reason: 'ahead: no EOSE' } : answered(...args),
    )
    await expect(load()).rejects.toThrow()
    const roots = () => relay.queryRelay.mock.calls.filter(([, filters]) => (filters as Array<Record<string, unknown>>).some((f) => f.limit === 500 && (f.kinds as number[])?.includes(30840) && !f['#d'])).length
    const before = roots()
    relay.queryRelay.mockImplementation(answered)
    await load()
    expect(roots()).toBe(before)
    const { result } = renderHook(() => useTopicsColumn())
    expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'] })
  })

  it('asks nothing once Initiatives or Teams is open: the screen reads for itself', async () => {
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(typeof result.current.state).toBe('object'))
    const asked = relay.queryRelay.mock.calls.length
    await load()
    expect(relay.queryRelay.mock.calls.length).toBe(asked)
  })
})

/*
  On a reopen the copy on the device holds what both screens drew last time, while the relay is busy with the Desk for its
  first 30 s: the rows come from the copy, and opening the screen asks the relay for all of it again.
*/
describe('Initiatives taken from the copy on a reopen (PEE-109)', () => {
  const viewer = { relayUrl: 'https://relay.test', token: { accessToken: 't', pubkey: VIEWER } } as Parameters<typeof holdInitiativesFromCopy>[0]
  const hold = () => holdInitiativesFromCopy(viewer, () => renderHook(() => useMembership()).result.current as ReturnType<Parameters<typeof holdInitiativesFromCopy>[1]>)
  /** The copy holds what the relay answers now; what the relay says later is not in it. */
  async function copyOfNow() {
    const answered = relay.queryRelay.getMockImplementation()!
    const [topics, entries, files, changes] = [relay.topics, relay.entries, relay.files, relay.changes].map((events) => [...events])
    const kept = new Map<string, Event[]>()
    const before = { topics: relay.topics, entries: relay.entries, files: relay.files, changes: relay.changes }
    // Asked as the copy would have been: the same filters, answered over the events of now.
    const ask = async (filters: Array<Record<string, unknown>>) => {
      Object.assign(relay, { topics, entries, files, changes })
      const { events } = (await answered('https://relay.test', filters)) as { events: Event[] }
      return events
    }
    const asked: Array<Array<Record<string, unknown>>> = []
    deviceCopy.answer = (filters) => {
      const held = kept.get(JSON.stringify(filters))
      if (!held) asked.push(filters)
      return held ?? null
    }
    // Each question found missing is answered and the load tried again, until the copy holds them all.
    for (let i = 0; i < 12; i++) {
      asked.length = 0
      await hold()
      if (!asked.length) break
      for (const filters of asked) kept.set(JSON.stringify(filters), await ask(filters))
      resetTopicsColumn()
    }
    Object.assign(relay, before)
    resetTopicsColumn()
    relay.queryRelay.mockClear()
  }

  beforeEach(() => {
    window.localStorage.setItem(`${TOPIC_ORDER_KEY}.${VIEWER}`, JSON.stringify({ [WIDGETS]: 900, [ALPHA]: 300 }))
  })
  afterEach(() => {
    deviceCopy.answer = () => null
  })

  it('draws its rows on the first render, with the relay asked nothing before the screen opens', async () => {
    await copyOfNow()
    await expect(hold()).resolves.toBe(true)
    expect(relay.queryRelay).not.toHaveBeenCalled()
    const { result } = renderHook(() => useTopicsColumn())
    expect(titlesOf(result.current.state)).toMatchObject({ mine: ['Widgets', 'alpha'], archived: ['Old'] })
  })

  it('a topic left long ago on another device goes once the screen has asked the relay', async () => {
    addOldTopic()
    relay.changes = [oldJoin()]
    await copyOfNow()
    await expect(hold()).resolves.toBe(true)
    // Left 95 days ago, on another device: outside the membership read, so only the history read can say it.
    const at = Math.floor(Date.now() / 1000) - 95 * DAY
    relay.changes = [oldJoin(), signedAs(VIEWER, 'left-old', at, buildMembershipChange(VIEWER, at * 1000, { file: OLD, folder: FOLDER, person: VIEWER, member: false }))]
    const { result } = renderHook(() => useTopicsColumn())
    expect(titlesOf(result.current.state)).toMatchObject({ mine: ['Widgets', 'alpha', 'Pitch'] })
    // In the relay's order now: nothing has happened in either.
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'] }))
  })

  it('a topic started since is added once the screen has asked the relay', async () => {
    await copyOfNow()
    await hold()
    const NEW = topicAt('1e2f3a4b-0000-4000-8000-000000000009')
    relay.topics.push({ ...event(30840, [['d', d(NEW)], ['h', FOLDER]]), pubkey: VIEWER })
    seen.objects[NEW] = object(NEW, 'Started elsewhere')
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect((titlesOf(result.current.state) as { mine: string[] }).mine).toContain('Started elsewhere'))
  })

  it('someone removed from the workspace sees no topic the copy still had, and is told the read failed', async () => {
    await copyOfNow()
    await expect(hold()).resolves.toBe(true)
    relay.queryRelay.mockImplementation(async () => ({ ok: false, events: [], reason: 'relay_membership_required: not a member' }))
    const { result } = renderHook(() => useTopicsColumn())
    await waitFor(() => expect(result.current.state).toEqual({ failed: true }))
  })

  it('a copy that never held the topics draws nothing and says so', async () => {
    await expect(hold()).resolves.toBe(false)
    const { result } = renderHook(() => useTopicsColumn())
    expect(result.current.state).toBe('loading')
    await waitFor(() => expect(titlesOf(result.current.state)).toMatchObject({ mine: ['alpha', 'Widgets'] }))
  })

  it('with no order kept on this browser, says the rows still wait for the relay', async () => {
    window.localStorage.clear()
    await copyOfNow()
    await expect(hold()).resolves.toBe(false)
  })
})
