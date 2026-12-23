/**
 * A conversation's references are asked once per open (EVE-8). Its list of references grows while the first read is
 * still out — the copy's messages first, then the relay's — and each new list asked the relay again for every file it
 * had already asked for: on Miky's workspace one open downloaded its cards' files twice (1.38 + 3.03 MB, 17 Dec).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { ForeignObject } from '@estiva-app/interop'

vi.mock('@/api/relayUrl', () => ({ RELAY_URL: 'https://relay.test', hasRelay: true }))
vi.mock('@/auth/estivaId', () => ({ validToken: () => ({ accessToken: 't', pubkey: 'v'.repeat(64) }), storedToken: () => ({ accessToken: 't', pubkey: 'v'.repeat(64) }) }))

/** The relay's reads, each answered only when the test says so; the copy answers nothing. */
const relay = vi.hoisted(() => ({
  asked: [] as string[][],
  open: [] as { references: string[]; answer: () => void; fail: (error?: Error) => void }[],
}))
vi.mock('@/nostr/foreign', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/nostr/foreign')),
  resolveObjectsAsViewer: (references: string[], _url: string, _token: unknown, source = 'relay') => {
    if (source === 'copy') return Promise.resolve({})
    relay.asked.push([...references])
    return new Promise((resolve, reject) => {
      relay.open.push({
        references: [...references],
        answer: () => resolve(Object.fromEntries(references.map((reference) => [reference, objectFor(reference)]))),
        fail: (error = new Error('relay busy')) => reject(error),
      })
    })
  },
}))

import { clearListingCaches } from '@/platform/listingCache'
import { useResolvedReferences } from './foreign'

const OWNER = 'a'.repeat(64)
const A = `30851:${OWNER}:issue-a`
const B = `30851:${OWNER}:issue-b`
const C = `30851:${OWNER}:issue-c`

function objectFor(reference: string): ForeignObject {
  return { ref: reference, address: reference, eventId: 'e'.repeat(64), kind: 30851, widget: 'card', slots: { title: { value: reference } }, meta: [], comments: [], actions: [] } as unknown as ForeignObject
}

async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function answerAll() {
  await act(async () => {
    for (const read of relay.open.splice(0)) read.answer()
    await vi.advanceTimersByTimeAsync(0)
  })
}

const askedTimes = (reference: string) => relay.asked.filter((references) => references.includes(reference)).length

beforeEach(() => {
  vi.useFakeTimers()
  relay.asked = []
  relay.open = []
  clearListingCaches()
})
afterEach(() => {
  vi.useRealTimers()
})

describe("a conversation's references, as more messages arrive", () => {
  it('asks a file already being read only once, and draws it when that read answers', async () => {
    const { result, rerender } = renderHook(({ refs }) => useResolvedReferences(refs), { initialProps: { refs: [A, B] } })
    await settle()
    rerender({ refs: [A, B, C] })
    await settle()
    await answerAll()
    await answerAll()

    expect(askedTimes(A)).toBe(1)
    expect(askedTimes(B)).toBe(1)
    expect(askedTimes(C)).toBe(1)
    expect(Object.keys(result.current).sort()).toEqual([A, B, C])
  })

  it('keeps an answer that came after the list changed: the same list asked again reads nothing', async () => {
    const { rerender } = renderHook(({ refs }) => useResolvedReferences(refs), { initialProps: { refs: [A] } })
    await settle()
    rerender({ refs: [A, B] })
    await settle()
    await answerAll()
    await answerAll()
    rerender({ refs: [A] })
    await settle()

    expect(relay.open).toEqual([])
    expect(askedTimes(A)).toBe(1)
  })

  it('asks again a file whose read failed', async () => {
    const { result, rerender } = renderHook(({ refs }) => useResolvedReferences(refs), { initialProps: { refs: [A] } })
    await settle()
    await act(async () => {
      relay.open.splice(0).forEach((read) => read.fail())
      await vi.advanceTimersByTimeAsync(0)
    })
    rerender({ refs: [A, B] })
    await settle()
    await answerAll()

    expect(askedTimes(A)).toBe(2)
    expect(result.current[A]).toBeTruthy()
  })
})

describe('a screen’s first read of its list (PEE-89)', () => {
  const away = () => new TypeError('Failed to fetch')
  const failAll = (error?: Error) =>
    act(async () => {
      for (const read of relay.open.splice(0)) read.fail(error)
      await vi.advanceTimersByTimeAsync(0)
    })
  /** What the hook drew, and what it told its screen. */
  const open = (waits: boolean) => {
    const settled = vi.fn()
    const hook = renderHook(({ round }) => useResolvedReferences([A, B], { first: { waits: waitsOf(waits), settled, round } }), { initialProps: { round: 0 } })
    return { settled, hook }
  }
  const yes = () => true
  const no = () => false
  const waitsOf = (waits: boolean) => (waits ? yes : no)

  it('waits out a relay that gives no answer, and draws the files once it does', async () => {
    const { settled, hook } = open(true)
    await settle()
    await failAll(away())
    expect(hook.result.current).toEqual({})
    expect(settled).not.toHaveBeenCalled()
    await settle(5_000)
    await answerAll()
    expect(Object.keys(hook.result.current)).toEqual([A, B])
    expect(settled.mock.calls).toEqual([[false]])
  })

  it('a read that failed leaves its files out, never “resolved to nothing”, and a new round asks again', async () => {
    const { settled, hook } = open(false)
    await settle()
    await failAll(away())
    expect(settled.mock.calls).toEqual([[true]])
    expect(hook.result.current).toEqual({})
    hook.rerender({ round: 1 })
    await settle()
    await answerAll()
    expect(settled.mock.calls).toEqual([[true], [false]])
    expect(Object.keys(hook.result.current)).toEqual([A, B])
  })

  it('a card’s read is as it was: it fails at once, and its file is null', async () => {
    const { result } = renderHook(() => useResolvedReferences([A]))
    await settle()
    await failAll(away())
    expect(result.current).toEqual({ [A]: null })
    await settle(20_000)
    expect(askedTimes(A)).toBe(1)
  })
})
