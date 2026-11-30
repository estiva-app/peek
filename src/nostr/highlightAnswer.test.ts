/**
 * The person a Journal decision names answers it where Peek tells them (THE-26): Decided by and Status, offered from
 * the highlight's shared reading as an issue's Assign is from Ship's. Asserted on the signed change that reaches the
 * relay: it says the highlight's type, so the relay and every reader file it as one, and Decided by names the person
 * in a `p`, which makes them a member.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-journal-entrys-decider-becomes-a-member-of-it-as-an-assignee-does.md
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { queryRelay, queryRelayTimes, publishSigned, signViaEstivaId } = vi.hoisted(() => ({
  queryRelay: vi.fn(),
  queryRelayTimes: vi.fn(async () => ({ ok: true as const, events: [] })),
  publishSigned: vi.fn<(...args: unknown[]) => Promise<{ ok: boolean; reason?: string }>>(async () => ({ ok: true })),
  signViaEstivaId: vi.fn(async (event: unknown) => event),
}))

vi.mock('./bridge', () => ({ queryRelay, queryRelayTimes, publishSigned, signViaEstivaId }))

import { applyActionAsViewer, forgetUrlShapes } from './foreign'

const CLAUDE = 'b38fd2687b17bbde2e8079577cba601936acfe1b731d2d2ba7cdef29a063db46'
const QA1 = 'a'.repeat(64)
const QA2 = 'c'.repeat(64)
const TEAM = 'a78e60b1-a41f-48c9-bcb0-6ceacdee8c69'
const D = '46ca57e5-83f1-439a-8d4b-8d57414860a0'
const ADDRESS = `30852:${CLAUDE}:${D}`
const token = { accessToken: 't', pubkey: QA2 } as never

type TestEvent = { id: string; sig: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string }
let seq = 0
const event = (partial: Partial<TestEvent> & { kind: number }): TestEvent => ({ id: String(++seq).padStart(64, '0'), sig: '', pubkey: CLAUDE, created_at: 1_700_000_000 + seq, tags: [], content: '', ...partial })

const root = event({ kind: 30852, tags: [['d', D], ['k', 'osnova.highlight'], ['h', TEAM], ['set', 'title', 'Keep the box on top'], ['set', 'word', 'decision']] })
const recorded = event({
  kind: 1851,
  tags: [['a', ADDRESS], ['O', D], ['K', 'osnova.highlight'], ['h', TEAM], ['set', 'decider', QA2, root.id], ['set', 'status', 'accepted', root.id], ['p', QA2], ['stage', 'status', 'accepted']],
})
const world = [root, recorded]

/** The relay: kinds, authors, ids and `#`-tags, and the open read (`fields: 'newest'`) answering the record with its changes. */
const matches = (e: TestEvent, f: Record<string, unknown>) => {
  if (f.kinds && !(f.kinds as number[]).includes(e.kind)) return false
  if (f.authors && !(f.authors as string[]).includes(e.pubkey)) return false
  if (f.ids && !(f.ids as string[]).includes(e.id)) return false
  return Object.entries(f).every(([key, want]) => !key.startsWith('#') || e.tags.some((t) => t[0] === key.slice(1) && (want as string[]).includes(t[1]!)))
}
const relay = async (_url: string, filters: Record<string, unknown>[]) => ({
  ok: true as const,
  events: filters.flatMap((f) => (f.fields === 'newest' ? world.filter((e) => matches(e, { kinds: f.kinds, '#d': f['#d'] }) || (e.kind === 1851 && e.tags.some((t) => t[0] === 'a' && t[1] === ADDRESS))) : world.filter((e) => matches(e, f)))),
})

const tag = (e: { tags: string[][] }, name: string) => e.tags.find((t) => t[0] === name)?.[1]
const sent = () => signViaEstivaId.mock.calls.map(([e]) => e as { kind: number; tags: string[][] })

beforeEach(() => {
  publishSigned.mockClear()
  signViaEstivaId.mockClear()
  forgetUrlShapes()
  queryRelay.mockImplementation(relay)
})

describe('answering a Journal decision from Peek', () => {
  it('Decided by writes the decider, names them in p, and says it is a highlight', async () => {
    const result = await applyActionAsViewer({ naddr: ADDRESS, actionId: 'set-decider', value: QA1 }, 'https://relay.test', token)
    expect(result.ok).toBe(true)
    const [change] = sent()
    expect([change!.kind, tag(change!, 'K'), tag(change!, 'field'), tag(change!, 'value'), tag(change!, 'h'), tag(change!, 'p')]).toEqual([1851, 'osnova.highlight', 'decider', QA1, TEAM, QA1])
  })

  it('turning it down writes Rejected at the dropped stage, after the status it replaces', async () => {
    const result = await applyActionAsViewer({ naddr: ADDRESS, actionId: 'set-highlight-status', value: 'rejected' }, 'https://relay.test', token)
    expect(result.ok).toBe(true)
    const [change] = sent()
    expect([tag(change!, 'K'), tag(change!, 'field'), tag(change!, 'value'), tag(change!, 'prev')]).toEqual(['osnova.highlight', 'status', 'rejected', recorded.id])
    expect(change!.tags).toContainEqual(['stage', 'status', 'dropped'])
  })
})
