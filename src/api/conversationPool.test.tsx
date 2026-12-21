/**
 * Conversation badges asked in the same tick go to the relay as one read
 * (2335526f): a conversation with 20 link cards mounted 20 badge reads, one
 * per card, each of them statements at the relay, and a file page waited on
 * them for seconds (Miky, 21 Dec). Each card still gets only its own file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import type { ForeignObject } from '@estiva-app/interop'

vi.mock('@/api/relayUrl', () => ({ RELAY_URL: 'https://relay.test', hasRelay: true }))
const relay = vi.hoisted(() => ({ reads: [] as string[][], readers: [] as string[], viewer: 'v', fail: false }))
vi.mock('@/auth/heldSession', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/auth/heldSession')),
  heldToken: () => ({ accessToken: `t-${relay.viewer}`, pubkey: relay.viewer.repeat(64) }),
}))
vi.mock('@/nostr/foreign', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/nostr/foreign')),
  conversationsAsViewer: async (files: ForeignObject[], _relayUrl: string, token: { pubkey: string }, source = 'relay') => {
    if (source !== 'relay') return {}
    relay.reads.push(files.map((file) => file.ref))
    relay.readers.push(token.pubkey)
    if (relay.fail) throw new Error('relay busy')
    return Object.fromEntries(files.map((file) => [file.ref, [{ id: `on-${file.ref}`, root: `on-${file.ref}`, at: 1, by: 'b'.repeat(64) }]]))
  },
}))

const fileAt = (n: number) => {
  const address = `30851:${'a'.repeat(64)}:card-${n}`
  return { ref: address, address } as unknown as ForeignObject
}

beforeEach(() => {
  vi.useFakeTimers()
  relay.reads = []
  relay.readers = []
  relay.viewer = 'v'
  relay.fail = false
})
afterEach(() => vi.useRealTimers())

async function conversationsOf() {
  const { useForeignObjects } = await import('./foreign')
  return renderHook(() => useForeignObjects()).result.current.conversations
}

describe('link cards’ conversation badges', () => {
  it('asks the relay once for 20 cards mounted together, and each card gets its own file back', async () => {
    const conversations = await conversationsOf()
    const cards = Array.from({ length: 20 }, (_, n) => fileAt(n))
    const answers = Promise.all(cards.map((card) => conversations([card])))
    await vi.runAllTimersAsync()

    expect(relay.reads).toHaveLength(1)
    expect(relay.reads[0]).toHaveLength(20)
    const answered = await answers
    answered.forEach((answer, n) => expect(Object.keys(answer)).toEqual([cards[n].ref]))
  })

  it('asks a file two cards share once', async () => {
    const conversations = await conversationsOf()
    const both = Promise.all([conversations([fileAt(1)]), conversations([fileAt(1)])])
    await vi.runAllTimersAsync()

    expect(relay.reads).toEqual([[fileAt(1).ref]])
    expect((await both).map((answer) => Object.keys(answer))).toEqual([[fileAt(1).ref], [fileAt(1).ref]])
  })

  it('reads with each person’s own sign-in when someone else signs in while cards are still asking', async () => {
    const conversations = await conversationsOf()
    const before = conversations([fileAt(1)])
    relay.viewer = 'w'
    const after = conversations([fileAt(2)])
    await vi.runAllTimersAsync()

    expect(relay.readers.sort()).toEqual(['v'.repeat(64), 'w'.repeat(64)])
    expect(Object.keys(await before)).toEqual([fileAt(1).ref])
    expect(Object.keys(await after)).toEqual([fileAt(2).ref])
  })

  it('tells every card of the read that the relay refused it', async () => {
    relay.fail = true
    const conversations = await conversationsOf()
    const asked = [conversations([fileAt(1)]), conversations([fileAt(2)])].map((p) => p.then(() => 'answered', () => 'refused'))
    await vi.runAllTimersAsync()

    expect(await Promise.all(asked)).toEqual(['refused', 'refused'])
  })
})
