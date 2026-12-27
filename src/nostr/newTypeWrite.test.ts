/**
 * A file of a type Peek was not built for is changed from its card (ANE-2): the type in its first record picks the app
 * whose manifest offers the change, and the change says that type. Asserted on the signed event that reaches the relay.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-files-type-is-a-shared-meaning-any-app-extends.md
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { queryRelay, queryRelayTimes, publishSigned, signViaEstivaId } = vi.hoisted(() => ({
  queryRelay: vi.fn(),
  queryRelayTimes: vi.fn(async () => ({ ok: true as const, events: [] })),
  publishSigned: vi.fn<(...args: unknown[]) => Promise<{ ok: boolean; reason?: string }>>(async () => ({ ok: true })),
  signViaEstivaId: vi.fn(async (event: unknown) => event),
}))

vi.mock('./bridge', () => ({ queryRelay, queryRelayTimes, publishSigned, signViaEstivaId }))

import { applyActionAsViewer, cardActionAsViewer, deleteFileAsViewer, forgetUrlShapes, replyToCommentAsViewer } from './foreign'

const APP = '7'.repeat(64)
const AUTHOR = 'b'.repeat(64)
const QA1 = 'a'.repeat(64)
const QA2 = 'c'.repeat(64)
const TEAM = 'a78e60b1-a41f-48c9-bcb0-6ceacdee8c69'
const D = '0b7f3c1e-2a4d-4e6f-8a90-1b2c3d4e5f60'
const ADDRESS = `30852:${AUTHOR}:${D}`
const token = { accessToken: 't', pubkey: QA2 } as never

type TestEvent = { id: string; sig: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string }
let seq = 0
const event = (partial: Partial<TestEvent> & { kind: number }): TestEvent => ({ id: String(++seq).padStart(64, '0'), sig: '', pubkey: AUTHOR, created_at: 1_700_000_000 + seq, tags: [], content: '', ...partial })

const change = (id: string, field: string, input: object) => ({ id, label: id, description: `${id}.`, effect: 'writes', appliesTo: 'acme.customer', emits: { kind: 1851, field }, input })
const added = event({ kind: 13534, pubkey: 'f'.repeat(64), tags: [['member', APP, 'app', 'service']] })
const manifest = event({
  kind: 31990,
  pubkey: APP,
  tags: [['d', 'crm'], ['k', 'acme.customer']],
  content: JSON.stringify({
    name: 'CRM',
    records: { changeKind: 1851, targetTag: 'a', fieldTag: 'field', valueTag: 'value', order: ['created_at', 'id'], rule: 'last-write-wins-per-field' },
    vocabularies: { stages: [{ value: 'lead', label: 'Lead', stage: 'open' }, { value: 'won', label: 'Won', stage: 'done' }] },
    projections: { 'acme.customer': { widget: ['card'], noun: 'customer', slots: { title: { fold: 'title' }, status: { fold: 'stage', map: 'stages' } } } },
    actions: [change('set-stage', 'stage', { type: 'string', enum: 'stages' }), change('set-owner', 'owner', { type: 'pubkey' })],
  }),
})
const root = event({ kind: 30852, tags: [['d', D], ['k', 'acme.customer'], ['h', TEAM], ['set', 'title', 'Northwind']] })
const staged = event({ kind: 1851, tags: [['a', ADDRESS], ['O', D], ['K', 'acme.customer'], ['field', 'stage'], ['value', 'lead'], ['h', TEAM], ['prev', root.id]] })
const world = [added, manifest, root, staged]

/** The relay: kinds, authors, ids and `#`-tags, and the open read (`fields: 'newest'`) answering the record with its changes. */
const matches = (e: TestEvent, f: Record<string, unknown>) => {
  if (f.kinds && !(f.kinds as number[]).includes(e.kind)) return false
  if (f.authors && !(f.authors as string[]).includes(e.pubkey)) return false
  if (f.ids && !(f.ids as string[]).includes(e.id)) return false
  return Object.entries(f).every(([key, want]) => !key.startsWith('#') || e.tags.some((t) => t[0] === key.slice(1) && (want as string[]).includes(t[1]!)))
}
const relay = async (_url: string, filters: Record<string, unknown>[]) => ({
  ok: true as const,
  events: filters.flatMap((f) => (f.fields === 'newest' ? [root, staged] : world.filter((e) => matches(e, f)))),
})
const sent = () => signViaEstivaId.mock.calls.map(([e]) => e as { kind: number; tags: string[][] })

beforeEach(() => {
  publishSigned.mockClear()
  signViaEstivaId.mockClear()
  forgetUrlShapes()
  queryRelay.mockImplementation(relay)
})

describe('changing a file of a type Peek was not built for', () => {
  it('from its card writes the status after the one it replaces, saying the file’s type and what the status means', async () => {
    expect(await cardActionAsViewer({ naddr: ADDRESS, actionId: 'set-stage', value: 'won' }, 'https://relay.test', token)).toMatchObject({ ok: true })
    expect(sent()).toHaveLength(1)
    expect(sent()[0]!.tags.filter((t) => t[0] !== 'ts')).toEqual([
      ['a', ADDRESS],
      ['O', D],
      ['K', 'acme.customer'],
      ['field', 'stage'],
      ['value', 'won'],
      ['h', TEAM],
      ['prev', staged.id],
      ['stage', 'stage', 'done'],
    ])
  })

  it('names the person picked, so they become a member and are told', async () => {
    expect(await cardActionAsViewer({ naddr: ADDRESS, actionId: 'set-owner', value: QA1 }, 'https://relay.test', token)).toMatchObject({ ok: true })
    expect(sent()[0]!.tags.filter((t) => ['K', 'field', 'value', 'p'].includes(t[0]!))).toEqual([['K', 'acme.customer'], ['field', 'owner'], ['value', QA1], ['p', QA1]])
  })

  /** The CRM also offers these, and the customer already has `more`. */
  const with_ = (actions: object[], more: TestEvent[] = []) => {
    const crm = { ...manifest, content: JSON.stringify({ ...JSON.parse(manifest.content), vocabularies: { deleted: [{ value: 'true', label: 'Deleted' }, { value: '', label: 'Not deleted' }] }, actions }) }
    const all = [added, crm, root, staged, ...more]
    queryRelay.mockImplementation(async (_url: string, filters: Record<string, unknown>[]) => ({
      ok: true as const,
      events: filters.flatMap((f) => (f.fields === 'newest' ? [root, staged, ...more] : all.filter((e) => matches(e, f)))),
    }))
  }

  it('is deleted as its app offers it, saying the file’s type', async () => {
    with_([change('delete', 'deleted', { type: 'string', enum: 'deleted' })])
    expect(await deleteFileAsViewer({ naddr: ADDRESS, actionId: 'delete' } as never, 'https://relay.test', token)).toMatchObject({ ok: true })
    expect(sent()).toHaveLength(1)
    expect(sent()[0]!.tags).toEqual(expect.arrayContaining([['K', 'acme.customer'], ['field', 'deleted'], ['value', 'true'], ['prev', root.id]]))
  })

  it('has its text changed after the text it holds, not after its first record', async () => {
    const text = event({ kind: 1851, tags: [['a', ADDRESS], ['O', D], ['K', 'acme.customer'], ['field', 'description'], ['value', 'Old'], ['h', TEAM], ['prev', root.id]] })
    with_([change('describe', 'description', { type: 'string' })], [text])
    expect(await applyActionAsViewer({ naddr: ADDRESS, actionId: 'describe', value: 'New' }, 'https://relay.test', token)).toMatchObject({ ok: true })
    expect(sent()[0]!.tags).toEqual(expect.arrayContaining([['value', 'New'], ['prev', text.id]]))
  })

  it('takes a comment, though its app offers none', async () => {
    expect(await applyActionAsViewer({ naddr: ADDRESS, actionId: 'comment', value: 'Called them' }, 'https://relay.test', token)).toMatchObject({ ok: true })
    const [comment] = sent()
    expect(comment!.kind).toBe(1111)
    expect(comment!.tags).toEqual(expect.arrayContaining([['A', ADDRESS], ['a', ADDRESS], ['h', TEAM]]))
  })

  // SPEC §7.3: a comment is the protocol's own, so an app that gives its id to something else does not take it away.
  it.each([
    ['a field change', { kind: 1851, field: 'note' }],
    ['a delete', { kind: 5 }],
  ])('sends a reply on an issue whose app calls %s "comment"', async (_what, emits) => {
    const at = `30851:${AUTHOR}:${D}`
    const issue = event({ kind: 30851, tags: [['d', D], ['h', TEAM], ['title', 'Fix the door']] })
    const tracker = event({
      kind: 31990,
      pubkey: APP,
      tags: [['d', 'tracker'], ['k', '30851']],
      content: JSON.stringify({ ...JSON.parse(manifest.content), projections: { 30851: { widget: ['card'], noun: 'issue', slots: { title: { fold: 'title' } } } }, actions: [{ ...change('comment', 'note', { type: 'string' }), appliesTo: '30851', emits }] }),
    })
    queryRelay.mockImplementation(async (_url: string, filters: Record<string, unknown>[]) => ({
      ok: true as const,
      events: filters.flatMap((f) => (f.fields === 'newest' ? [issue] : [added, tracker, issue].filter((e) => matches(e, f)))),
    }))
    const parent = { id: 'e'.repeat(64), kind: 1111, author: QA1 } as never
    expect(await replyToCommentAsViewer({ reference: at, parent, body: 'On my way' }, 'https://relay.test', token)).toMatchObject({ ok: true })
    expect(sent()).toHaveLength(1)
    expect(sent()[0]).toMatchObject({ kind: 1111, content: 'On my way' })
    expect(sent()[0]!.tags).toEqual(expect.arrayContaining([['A', at], ['e', 'e'.repeat(64)]].map((t) => expect.arrayContaining(t))))
  })

  it('writes nothing where its first record cannot be read', async () => {
    queryRelay.mockImplementation(async (_url: string, filters: Record<string, unknown>[]) => ({
      ok: true as const,
      events: filters.flatMap((f) => (f.fields === 'newest' ? [] : [added, manifest].filter((e) => matches(e, f)))),
    }))
    expect((await applyActionAsViewer({ naddr: ADDRESS, actionId: 'set-stage', value: 'won' }, 'https://relay.test', token)).ok).toBe(false)
    expect(sent()).toEqual([])
  })
})
