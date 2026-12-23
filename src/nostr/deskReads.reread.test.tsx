// @vitest-environment jsdom
/**
 * PEEKS-26 — the Desk's two lists are read again after a refusal.
 *
 * Open work and Starred were read once a load, so one refusal held the Desk
 * under its loading shape for good. Now the refusal is told, and the read is
 * asked again on the tab's refresh, on its focus, and on "Try again".
 *
 * The two fetches are stood in for; their own reads are tested beside them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { RelaySeam } from './openWork'

type Answer = { state: 'unreachable'; reason?: string } | { state: 'absent' } | Error
const relayAnswers: Answer[] = []
let relayReads = 0
const answer = async (_seam: RelaySeam, source: 'copy' | 'relay' = 'relay') => {
  if (source === 'copy') return { state: 'absent' as const }
  relayReads += 1
  const next = relayAnswers.shift() ?? { state: 'unreachable' as const }
  if (next instanceof Error) throw next
  return next
}
vi.mock('./openWork', async (importOriginal) => ({ ...(await importOriginal<typeof import('./openWork')>()), fetchOpenWork: answer }))
vi.mock('./stars', async (importOriginal) => ({ ...(await importOriginal<typeof import('./stars')>()), fetchStars: answer }))

const { useOpenWorkSync } = await import('./useOpenWorkSync')
const { useStarsSync } = await import('./useStarsSync')
const { REFRESH_INTERVAL_MS } = await import('@/lib/useRefreshTriggers')

/** Lets the hook's awaited reads settle, and moves the clock by `ms`. */
const pass = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  localStorage.setItem(
    'peek.estivaId.token',
    JSON.stringify({ accessToken: 'live.token.sig', expiresAt: Date.now() + 3_600_000, pubkey: 'a'.repeat(64), refreshToken: 'r1' }),
  )
  relayAnswers.length = 0
  relayReads = 0
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
})

describe.each([
  ['Open work', useOpenWorkSync],
  ['Starred', useStarsSync],
])('%s, refused by the relay (PEEKS-26)', (_name, useSync) => {
  it.each([
    ['a refusal', { state: 'unreachable' } as Answer],
    ['a signer that does not answer', new Error('Estiva ID did not answer. Try again.')],
  ])('says %s, stays said while it is asked again, and an answer ends it', async (_case, refusal) => {
    relayAnswers.push(refusal, refusal, { state: 'absent' })
    const { result } = renderHook(() => useSync('wss://relay.test'))
    await pass()
    expect(result.current).toMatchObject({ state: 'unknown', failed: true })

    await pass(REFRESH_INTERVAL_MS)
    expect(relayReads).toBe(2)
    expect(result.current.failed).toBe(true)

    await pass(REFRESH_INTERVAL_MS)
    expect(result.current).toMatchObject({ state: 'absent', failed: false })

    // Answered: nothing more is asked, on a timer or on focus.
    await pass(REFRESH_INTERVAL_MS * 2)
    await act(async () => void window.dispatchEvent(new Event('focus')))
    await pass()
    expect(relayReads).toBe(3)
  })

  it.each([
    ['gives no answer', new TypeError('Failed to fetch') as Answer],
    ['says it is busy', { state: 'unreachable', reason: 'error: relay busy' } as Answer],
  ])('a relay that %s is waited out on the first read, and never said (PEE-89)', async (_case, away) => {
    relayAnswers.push(away, away, { state: 'absent' })
    const { result } = renderHook(() => useSync('wss://relay.test'))
    await pass()
    expect(result.current).toMatchObject({ state: 'unknown', failed: false })
    await pass(12_000)
    expect(relayReads).toBe(3)
    expect(result.current).toMatchObject({ state: 'absent', failed: false })
  })

  it('still away after half a minute it says so, and then asks once each refresh (PEE-89)', async () => {
    for (let n = 0; n < 40; n++) relayAnswers.push(new TypeError('Failed to fetch'))
    const { result } = renderHook(() => useSync('wss://relay.test'))
    await pass(31_000)
    expect(result.current.failed).toBe(true)
    const asked = relayReads
    await pass(REFRESH_INTERVAL_MS)
    expect(relayReads).toBe(asked + 1)
    await pass(REFRESH_INTERVAL_MS)
    expect(relayReads).toBe(asked + 2)
    expect(result.current.failed).toBe(true)
  })

  it('“Try again” asks at once, and is waiting rather than failed until the answer', async () => {
    const { result } = renderHook(() => useSync('wss://relay.test'))
    await pass()
    expect(result.current.failed).toBe(true)

    relayAnswers.push({ state: 'absent' })
    act(() => result.current.retry())
    expect(result.current.failed).toBe(false)
    await pass()
    expect(relayReads).toBe(2)
    expect(result.current.state).toBe('absent')
  })
})
