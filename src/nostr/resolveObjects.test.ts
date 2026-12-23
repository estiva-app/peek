/**
 * A set of files for the price of one request — PER-10.
 *
 * The Screener resolved each followed file on its own, every minute: 144 of an
 * idle Desk's 194 requests in five minutes, against a meter of 300 a minute that
 * every tab shares. These count what reaches the bridge, through the real
 * interop, because that is the unit the relay meters — a test of the hook's
 * calls would pass whatever the resolver underneath did.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { withAddedApps } from '@/test/addedApps'

const { queryRelay, readFrom } = vi.hoisted(() => ({ queryRelay: vi.fn(), readFrom: vi.fn() }))
vi.mock('./bridge', () => ({ queryRelay, publishSigned: vi.fn(), signViaEstivaId: vi.fn() }))
vi.mock('./readFrom', async (original) => ({ ...(await original<typeof import('./readFrom')>()), readFrom }))

import { encodeNevent, type SignedEvent } from '@estiva-app/protocol'
import { forgetUrlShapes, resolveObjectsAsViewer, routeWordsAsViewer } from './foreign'
import { RelayReadError } from './relayRead'
import { relayAnswer } from '@/test/listRead'

const AUTHOR = 'a'.repeat(64)
const VIEWER = 'b38fd2687b17bbde2e8079577cba601936acfe1b731d2d2ba7cdef29a063db46'
const ISSUE = 30851
const token = { accessToken: 't', pubkey: VIEWER } as never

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

const manifest = event({
  kind: 31990,
  tags: [['d', 'ship'], ['k', String(ISSUE)]],
  content: JSON.stringify({
    name: 'Ship',
    projections: { [ISSUE]: { widget: 'row', slots: { title: { tag: 'title' } } } },
    actions: [{ id: 'comment', label: 'Comment', appliesTo: String(ISSUE), emits: { kind: 1111, scope: 'address' } }],
  }),
})
const addresses = Array.from({ length: 12 }, (_, i) => `${ISSUE}:${AUTHOR}:f${i}`)
const events = [
  manifest,
  ...addresses.map((_, i) => event({ kind: ISSUE, tags: [['d', `f${i}`], ['title', `File ${i}`]] })),
  ...addresses.map((address, i) => event({ kind: 1111, tags: [['A', address], ['a', address]], content: `On ${i}` })),
]

/** The relay, matching each filter as buzz does, files by the list read. */
const answer = (filters: Record<string, unknown>[]): SignedEvent[] => relayAnswer(withAddedApps(events), filters)

beforeEach(() => {
  forgetUrlShapes()
  queryRelay.mockReset()
  queryRelay.mockImplementation(async (_url: string, filters: Record<string, unknown>[]) => ({ ok: true, events: answer(filters) }))
})

/** Requests made, each the open read of the set or the read of their conversations. */
const OPEN_AND_CONVERSATIONS = 2

describe('resolveObjectsAsViewer', () => {
  it('reads twelve files in two requests once the manifest is known, their open read and their conversations, where it took twelve', async () => {
    await resolveObjectsAsViewer(addresses, 'https://relay.test', token)
    queryRelay.mockClear()

    const objects = await resolveObjectsAsViewer(addresses, 'https://relay.test', token)
    expect(queryRelay).toHaveBeenCalledTimes(OPEN_AND_CONVERSATIONS)
    expect(queryRelay.mock.calls.flatMap(([, filters]) => filters as Record<string, unknown>[]).filter((f) => f.fields === 'newest')).toHaveLength(1)
    expect(addresses.map((a) => objects[a]?.slots.title?.value)).toEqual(addresses.map((_, i) => `File ${i}`))
    expect(addresses.map((a) => objects[a]?.comments.map((c) => c.body))).toEqual(addresses.map((_, i) => [`On ${i}`]))
  })

  it('still knows the manifest after five minutes, and asks again after an hour (PER-11)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      await resolveObjectsAsViewer(addresses, 'https://relay.test', token)
      queryRelay.mockClear()

      vi.setSystemTime(Date.now() + 6 * 60_000)
      await resolveObjectsAsViewer(addresses, 'https://relay.test', token)
      expect(queryRelay).toHaveBeenCalledTimes(OPEN_AND_CONVERSATIONS)
      queryRelay.mockClear()

      vi.setSystemTime(Date.now() + 60 * 60_000)
      await resolveObjectsAsViewer(addresses, 'https://relay.test', token)
      expect(queryRelay.mock.calls.length).toBeGreaterThan(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks the relay for the manifests once in an open, for the route words and every file resolved (THE-4)', async () => {
    // A reopen asked `kind:31990` five times and each author's claims again: the route words, then each resolve.
    await Promise.all([routeWordsAsViewer('https://relay.test', token), resolveObjectsAsViewer(addresses, 'https://relay.test', token)])
    await resolveObjectsAsViewer(addresses.slice(0, 3), 'https://relay.test', token)
    const manifestAsks = queryRelay.mock.calls.filter(([, filters]) =>
      (filters as Record<string, unknown>[]).some((f) => (f.kinds as number[] | undefined)?.includes(31990)),
    )
    expect(manifestAsks).toHaveLength(1)
    const objects = await resolveObjectsAsViewer(addresses, 'https://relay.test', token)
    expect(objects[addresses[0]]?.slots.title?.value).toBe('File 0')
  })

  it('throws a refused read rather than answering null, so a held row can stay', async () => {
    await resolveObjectsAsViewer(addresses, 'https://relay.test', token)
    queryRelay.mockResolvedValue({ ok: false, reason: 'rate_limited' })
    await expect(resolveObjectsAsViewer(addresses, 'https://relay.test', token)).rejects.toBeInstanceOf(RelayReadError)
  })

  it('an event reference keeps the single path, and its failure is its own', async () => {
    const message = `nostr:${encodeNevent({ id: 'c'.repeat(64), relays: [], kind: 9 })}`
    const objects = await resolveObjectsAsViewer([addresses[0], message], 'https://relay.test', token)
    expect(objects[message]).toBeNull()
    expect(objects[addresses[0]]?.slots.title?.value).toBe('File 0')
    expect(queryRelay).toHaveBeenCalledWith('https://relay.test', [{ ids: ['c'.repeat(64)], limit: 1 }], 't', VIEWER, 'click')
  })

  it('from the copy, a file it never fully saw waits for the relay without holding back the rest (PEE-2)', async () => {
    // The copy refuses any read naming f3, as it refused a project's children's changes asked
    // seconds into the visit a reload cut short (Miky's Screener, 13 Oct).
    const unseen = addresses[3]
    readFrom.mockImplementation(async (_source: string, _url: string, filters: Record<string, unknown>[]) =>
      JSON.stringify(filters).includes(unseen) ? { ok: false, events: [] } : { ok: true, events: answer(filters) },
    )
    const objects = await resolveObjectsAsViewer(addresses, 'https://relay.test', token, 'copy')
    expect(objects[unseen]).toBeUndefined()
    expect(addresses.filter((a) => a !== unseen).map((a) => objects[a]?.slots.title?.value)).toEqual(
      addresses.map((_, i) => `File ${i}`).filter((_, i) => i !== 3),
    )
    expect(queryRelay).not.toHaveBeenCalled()
  })

  it('from the copy, a set it holds none of answers nothing, and a lone file it lacks still rejects', async () => {
    readFrom.mockResolvedValue({ ok: false, events: [] })
    await expect(resolveObjectsAsViewer(addresses, 'https://relay.test', token, 'copy')).resolves.toEqual({})
    await expect(resolveObjectsAsViewer([addresses[0]], 'https://relay.test', token, 'copy')).rejects.toBeInstanceOf(
      RelayReadError,
    )
  })

  it('from the copy, a file offers its comment and its pickers, never its text, archive or delete (a78f1419)', async () => {
    // Ship's issue actions as interop resolves them: a status select, an archive select, a text edit, a delete.
    events[0] = event({
      kind: 31990,
      tags: [['d', 'ship'], ['k', String(ISSUE)]],
      content: JSON.stringify({
        name: 'Ship',
        records: { changeKind: 1851, targetTag: 'a', fieldTag: 'field', valueTag: 'value' },
        vocabularies: {
          issueStatuses: [{ value: 'todo', label: 'Todo' }],
          archived: [{ value: '', label: 'No' }, { value: 'true', label: 'Yes' }],
          deleted: [{ value: '', label: 'Restored' }, { value: 'true', label: 'Deleted' }],
        },
        projections: { [ISSUE]: { widget: 'row', slots: { title: { tag: 'title' } } } },
        actions: [
          { id: 'comment', label: 'Comment', appliesTo: String(ISSUE), emits: { kind: 1111, scope: 'address' } },
          { id: 'set-issue-status', label: 'Change status', appliesTo: String(ISSUE), emits: { kind: 1851, field: 'status' }, input: { type: 'string', enum: 'issueStatuses' } },
          { id: 'archive-issue', label: 'Archive', appliesTo: String(ISSUE), emits: { kind: 1851, field: 'archived' }, input: { type: 'string', enum: 'archived' } },
          { id: 'rename-issue', label: 'Rename', appliesTo: String(ISSUE), emits: { kind: 1851, field: 'title' }, input: { type: 'string' } },
          { id: 'delete-issue', label: 'Delete', appliesTo: String(ISSUE), emits: { kind: 5 } },
          // A delete declared as a change of `deleted`, as Ship's delete-project is since ALO-6: a select, like archive.
          { id: 'delete-by-field', label: 'Delete', appliesTo: String(ISSUE), emits: { kind: 1851, field: 'deleted' }, input: { type: 'string', enum: 'deleted' } },
        ],
      }),
    })
    try {
      readFrom.mockImplementation(async (_source: string, _url: string, filters: Record<string, unknown>[]) => ({ ok: true, events: answer(filters) }))
      const fromCopy = await resolveObjectsAsViewer([addresses[0]], 'https://relay.test', token, 'copy')
      const fromRelay = await resolveObjectsAsViewer([addresses[0]], 'https://relay.test', token)

      // The control: the relay's answer offers every action, so the copy's is a filter, not a missing manifest.
      expect(fromRelay[addresses[0]]?.actions.map((a) => a.id).sort()).toEqual(['archive-issue', 'comment', 'delete-by-field', 'delete-issue', 'rename-issue', 'set-issue-status'])
      expect(fromCopy[addresses[0]]?.actions.map((a) => a.id).sort()).toEqual(['comment', 'set-issue-status'])
    } finally {
      events[0] = manifest
    }
  })
})
