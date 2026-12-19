/**
 * Teams and Topics name each topic you can read, and open none of them
 * (ALO-14): the topics are read as their first records and current fields, not
 * with each one's last 200 comments, the files it lists and the files moved
 * into it. On QA-1's 25 topics those three filters a topic were the 128-filter
 * POSTs Teams' own read waited behind. Counted at the bridge, through the real
 * interop, since a test of the hook's calls would pass whatever went out.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import type { SignedEvent } from '@estiva-app/protocol'

const { queryRelay, readFrom } = vi.hoisted(() => ({ queryRelay: vi.fn(), readFrom: vi.fn() }))
vi.mock('@/nostr/bridge', () => ({ queryRelay, publishSigned: vi.fn(), signViaEstivaId: vi.fn() }))
vi.mock('@/nostr/readFrom', async (original) => ({ ...(await original<typeof import('@/nostr/readFrom')>()), readFrom }))
vi.mock('@/api/relayUrl', () => ({ RELAY_URL: 'https://relay.test', hasRelay: true }))
vi.mock('@/auth/heldSession', () => ({ heldToken: () => ({ accessToken: 't', pubkey: 'v'.repeat(64) }) }))

import { loadRootsAhead, seedRootsFromCopy, useResolvedReferences } from './foreign'
import { clearListingCaches } from '@/platform/listingCache'
import { relayAnswer } from '@/test/listRead'

const AUTHOR = 'a'.repeat(64)
const TOPIC = 30840
const FOLDER = 'f0f0f0f0-0000-4000-8000-000000000001'

let seq = 0
const event = (partial: Partial<SignedEvent>): SignedEvent => ({
  id: String(++seq).padStart(64, '0'),
  sig: '',
  pubkey: AUTHOR,
  created_at: 1_700_000_000 + seq,
  tags: [],
  content: '',
  kind: 1,
  ...partial,
})

const topics = ['t0', 't1', 't2'].map((d) => `${TOPIC}:${AUTHOR}:${d}`)
const GONE = `${TOPIC}:${AUTHOR}:gone`
const events = [
  ...topics.map((_, i) => event({ kind: TOPIC, tags: [['d', `t${i}`], ['title', `Topic ${i}`], ['h', FOLDER]] })),
  // A rename, and talk in each topic: the rename is drawn, the talk is not asked for.
  event({ kind: 1851, tags: [['a', topics[0]], ['h', FOLDER], ['field', 'title'], ['value', 'Renamed']] }),
  ...topics.map((address) => event({ kind: 1111, tags: [['A', address], ['a', address], ['h', FOLDER]], content: 'hello' })),
]

/** The relay: files by the list and open reads (SPEC §6.13), every other filter as buzz matches it. */
const answer = (filters: Record<string, unknown>[]): SignedEvent[] => relayAnswer(events, filters)

const sent = () => queryRelay.mock.calls.flatMap(([, filters]) => filters as Record<string, unknown>[])

beforeEach(() => {
  clearListingCaches()
  queryRelay.mockReset()
  queryRelay.mockImplementation(async (_url: string, filters: Record<string, unknown>[]) => ({ ok: true, events: answer(filters) }))
  readFrom.mockReset()
  readFrom.mockResolvedValue({ ok: false, events: [] })
})

describe('the topics Teams and Topics name', () => {
  it('are read without their comments, listed files or moved-in files, and drawn with their current title', async () => {
    const { result } = renderHook(() => useResolvedReferences([...topics, GONE], { archivedWith: true, roots: true }))
    await waitFor(() => expect(Object.keys(result.current)).toHaveLength(4))

    const asked = sent()
    const naming = (f: Record<string, unknown>) => [...((f['#a'] as string[]) ?? []), ...((f['#A'] as string[]) ?? [])].some((a) => topics.includes(a))
    expect(asked.filter((f) => naming(f) && (f.kinds as number[]).includes(1111))).toEqual([])
    expect(asked.filter((f) => naming(f) && (f.kinds as number[]).includes(TOPIC))).toEqual([])
    expect(asked.filter((f) => !!f['#A'] && naming(f))).toEqual([])

    expect(result.current[topics[0]]?.slots.title?.value).toBe('Renamed')
    expect(result.current[topics[2]]?.slots.title?.value).toBe('Topic 2')
    // Not handed back (deleted, or in a Folder you cannot read): no row, rather than a row with no title.
    expect(result.current[GONE]).toBeNull()
  })
})

describe('the topics’ titles, held before Teams or Initiatives is open (PEE-109)', () => {
  const at = { relayUrl: 'https://relay.test', token: { accessToken: 't', pubkey: 'v'.repeat(64) } } as Parameters<typeof loadRootsAhead>[1]
  const READ = { archivedWith: true, roots: true }
  const titles = (objects: ReturnType<typeof useResolvedReferences>) => topics.map((topic) => objects[topic]?.slots.title?.value ?? null)
  const loads = [
    ['from the relay', () => loadRootsAhead(topics, at, 'post')],
    [
      'from the copy on the device',
      () => {
        readFrom.mockImplementation(async (_source: string, _url: string, filters: Record<string, unknown>[]) => ({ ok: true, events: answer(filters) }))
        return seedRootsFromCopy(topics, at)
      },
    ],
  ] as const

  it.each(loads)('%s: a topic deleted since leaves the list once the relay has answered, and a renamed one has its new name', async (_from, load) => {
    await load()
    const now = [
      ...events.filter((e) => !e.tags.some((tag) => tag[0] === 'd' && tag[1] === 't1')),
      event({ kind: 1851, tags: [['a', topics[2]], ['h', FOLDER], ['field', 'title'], ['value', 'Renamed since']] }),
    ]
    queryRelay.mockImplementation(async (_url: string, filters: Record<string, unknown>[]) => ({ ok: true, events: relayAnswer(now, filters) }))
    const { result } = renderHook(() => useResolvedReferences(topics, READ))
    expect(titles(result.current)).toEqual(['Renamed', 'Topic 1', 'Topic 2'])
    await waitFor(() => expect(titles(result.current)).toEqual(['Renamed', null, 'Renamed since']))
  })

  it('what was held stays drawn when the relay refuses', async () => {
    await loadRootsAhead(topics, at, 'post')
    queryRelay.mockImplementation(async () => ({ ok: false, events: [], reason: 'unreachable' }))
    const asked = queryRelay.mock.calls.length
    const { result } = renderHook(() => useResolvedReferences(topics, READ))
    await waitFor(() => expect(queryRelay.mock.calls.length).toBeGreaterThan(asked))
    await waitFor(() => expect(titles(result.current)).toEqual(['Renamed', 'Topic 1', 'Topic 2']))
  })

  it('a second load ahead asks for no title the first one brought', async () => {
    await loadRootsAhead(topics, at, 'post')
    queryRelay.mockClear()
    await loadRootsAhead(topics, at, 'post')
    expect(queryRelay).not.toHaveBeenCalled()
  })
})
