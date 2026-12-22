/**
 * A file's first read waits out a relay that gives no answer (PEE-99): a restart is 18–19 s of "Failed to fetch" at
 * every deploy, and a file opened in it said it could not be read.
 */
import { act, renderHook } from '@testing-library/react'
import type { ForeignObject } from '@estiva-app/interop'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const seam = vi.hoisted(() => ({
  resolveObject: vi.fn<(naddr: string) => Promise<ForeignObject | null>>(),
  resolveObjectFromDevice: async () => undefined,
  resolveFileAddress: vi.fn<(word: string, d: string) => Promise<string | null>>(),
}))
vi.mock('@/api', () => ({ useForeignObjects: () => seam }))
/** What a focus or the refresh timer runs, when the page asked for it. */
const refresh = vi.hoisted(() => ({ run: undefined as (() => void) | undefined }))
vi.mock('@/lib/useRefreshTriggers', () => ({
  useRefreshTriggers: (run: () => void, { enabled = true }: { enabled?: boolean } = {}) => {
    refresh.run = enabled ? run : undefined
  },
}))

import { clearListingCaches } from '@/platform/listingCache'
import { RelayReadError } from '@/nostr/relayRead'
import { forgetFileAddresses, useFileAddress, useForeignConversation } from './useForeignConversation'

const D = 'd68a8c78-5ec7-4652-b236-89ab57ac5b1e'
const ISSUE = `30851:${'b'.repeat(64)}:${D}`
const FILE = { ref: ISSUE, address: ISSUE, slots: {}, comments: [] } as unknown as ForeignObject
const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

/** The relay away from now for `ms`, as a browser sees it, unless another failure is given. */
function away(ms: number, failure: () => Error = () => new TypeError('Failed to fetch')) {
  const back = Date.now() + ms
  const answer =
    <T,>(value: T) =>
    async () => {
      if (Date.now() < back) throw failure()
      return value
    }
  seam.resolveObject.mockImplementation(answer(FILE))
  seam.resolveFileAddress.mockImplementation(answer(ISSUE))
}

beforeEach(() => {
  vi.useFakeTimers()
  // A browser's timer fires a little late, never on the dot: a read's last ask must not count as a new outage.
  const onTime = globalThis.setTimeout
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms = 0) => onTime(run, ms + 4)) as typeof setTimeout)
  seam.resolveObject.mockReset()
  seam.resolveFileAddress.mockReset()
  forgetFileAddresses()
  clearListingCaches()
})
afterEach(async () => {
  // An outage a case left open ends before the next case opens a file.
  await vi.advanceTimersByTimeAsync(120_000)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('a file opened while the relay gives no answer', () => {
  it.each([
    ['restarts', () => new TypeError('Failed to fetch')],
    ['is busy', () => new RelayReadError('error: relay busy')],
    ['takes the read and never answers', () => new RelayReadError('no answer: the relay took the read')],
  ])('keeps loading while the relay %s, then opens', async (_, failure) => {
    away(19_000, failure)
    const { result } = renderHook(() => useForeignConversation(ISSUE))
    await later(15_000)
    expect(result.current.state).toBe('loading')
    await later(15_000)
    expect(result.current.state).toBe(FILE)
  })

  it('opens from its short link too', async () => {
    away(19_000)
    const { result } = renderHook(() => useFileAddress('issue', D))
    await later(15_000)
    expect(result.current).toBe('loading')
    await later(15_000)
    expect(result.current).toEqual({ address: ISSUE })
  })

  it('says it could not be read after half a minute, and asking again waits afresh', async () => {
    away(50_000)
    const { result } = renderHook(() => useForeignConversation(ISSUE))
    await later(29_000)
    expect(result.current.state).toBe('loading')
    await later(2_000)
    expect(result.current.state).toEqual({ failed: 'unreachable' })

    await later(1_000)
    act(() => void result.current.reload())
    await later(28_000)
    expect(result.current.state).toBe(FILE)
  })

  it('a short link that could not be read opens when asked again', async () => {
    away(50_000)
    const { result } = renderHook(() => useFileAddress('issue', D))
    await later(32_000)
    expect(result.current).toMatchObject({ failed: 'unreachable' })
    await later(20_000)
    const failed = result.current as { again?: () => Promise<void> }
    await act(async () => failed.again?.())
    await later(100)
    expect(result.current).toEqual({ address: ISSUE })
  })

  it('a short link the relay was too busy to look up opens on the next refresh, with nothing pressed', async () => {
    away(50_000, () => new RelayReadError('error: relay busy'))
    const { result } = renderHook(() => useFileAddress('issue', D))
    await later(32_000)
    expect(result.current).toMatchObject({ failed: 'busy' })
    await later(20_000)
    act(() => refresh.run?.())
    await later(100)
    expect(result.current).toEqual({ address: ISSUE })
  })

  it('a file already on screen is not held back: its refresh ends at once', async () => {
    away(0)
    const { result } = renderHook(() => useForeignConversation(ISSUE))
    await later(0)
    away(19_000)
    let ended = false
    act(() => void result.current.reload().then(() => (ended = true)))
    await later(0)
    expect(ended).toBe(true)
    expect(result.current.state).toBe(FILE)
  })
})

describe('a file the relay will not give', () => {
  it.each([
    ['no access', () => new RelayReadError('restricted: not allowed'), 'refused'],
    ['not a member', () => new RelayReadError('relay_membership_required'), 'not_a_member'],
    ['a sign-in that ended', () => Object.assign(new Error('POST /sign failed: 401'), { name: 'SignerTokenExpired' }), 'unreachable'],
  ])('says so at once: %s', async (_, failure, failed) => {
    away(60_000, failure)
    const { result } = renderHook(() => useForeignConversation(ISSUE))
    await later(0)
    expect(result.current.state).toEqual({ failed })
  })
})
