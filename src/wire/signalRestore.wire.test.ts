/**
 * Restoring a deleted signal from Peek, at the wire (HIGH-9, SPEC §6.1, §6.5). No app's manifest declares a Delete for
 * a signal, so Peek writes the signal's own `deleted` change set back to empty, as Leaf does: after the delete it
 * follows, in the signal's team, signed by whoever restores it. A restore names nobody and carries no `told` word.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { installWireRelay, ME, RELAY, signed, tagOf, tagsOf, TOKEN, type WireRelay } from '@/test/wireRelay'
import { restoreSignalAsViewer } from '@/nostr/foreign'

vi.mock('@/api/relayUrl', () => ({ RELAY_URL: 'https://relay.test', hasRelay: true }))

const QA2 = 'b38fd2687b17bbde2e8079577cba601936acfe1b731d2d2ba7cdef29a063db46'
const TEAM = '05bebd5b-1b6e-4f47-9d3e-6b7a1c2d3e4f'
const D = 'f4f93784-20e5-4e93-98f0-e35f5b42caa2'
const SIGNAL = `30852:${ME}:${D}`

const root = signed({ kind: 30852, created_at: 1_796_990_000, tags: [['d', D], ['k', 'osnova.highlight'], ['h', TEAM], ['set', 'title', 'One relay per company']] }, ME)
const deleting = signed(
  {
    kind: 1851,
    created_at: 1_796_990_887,
    tags: [['a', SIGNAL], ['O', D], ['K', 'osnova.highlight'], ['field', 'deleted'], ['value', 'true'], ['h', TEAM], ['prev', root.id], ['p', ME], ['t', 'told']],
  },
  QA2,
)

let relay: WireRelay
beforeEach(() => {
  relay = installWireRelay()
  relay.seed(root, deleting)
})
afterAll(() => vi.unstubAllGlobals())

describe('restoring a signal someone else deleted', () => {
  it('signs its deleted change back to empty, after that delete, in its team, telling nobody', async () => {
    const result = await restoreSignalAsViewer({ address: SIGNAL, team: TEAM, prev: deleting.id }, RELAY, { ...TOKEN, expiresAt: Number.MAX_SAFE_INTEGER })

    expect(result).toEqual({ ok: true })
    const [restored] = relay.sentOf(1851)
    expect(restored?.pubkey).toBe(ME)
    expect([tagOf(restored!, 'a'), tagOf(restored!, 'field'), tagOf(restored!, 'value'), tagOf(restored!, 'prev'), tagOf(restored!, 'h')]).toEqual([
      SIGNAL,
      'deleted',
      '',
      deleting.id,
      TEAM,
    ])
    expect(tagsOf(restored!, 'p')).toEqual([])
    expect(tagsOf(restored!, 't')).toEqual([])
  })
})
