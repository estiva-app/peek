/**
 * The membership and mutes reads of a tab's first load, over a relay that says it is busy (PEE-89). The reads
 * themselves are real here, as `useMembershipSync.test.tsx` mocks them: what they make of the relay's words is the
 * question.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'

const VIEWER = 'a'.repeat(64)
/** Each question is refused as busy the first time it is asked, and then answered with nothing found. */
const asked = new Set<string>()
vi.mock('./bridge', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  queryRelay: async (_relay: string, filters: unknown[]) => {
    // Without its times, which move between two asks of one question.
    const question = JSON.stringify(filters, (key, value: unknown) => (key === 'since' ? undefined : value))
    if (asked.has(question)) return { ok: true, events: [] }
    asked.add(question)
    return { ok: false, events: [], reason: 'error: relay busy' }
  },
}))
vi.mock('@/auth/heldSession', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  heldToken: () => ({ accessToken: 't', pubkey: VIEWER }),
}))

import { useMembershipSync } from './useMembershipSync'

beforeEach(() => {
  asked.clear()
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('what you are in and what you muted are known once a busy relay answers, before the tab’s next refresh', async () => {
  const { result } = renderHook(() => useMembershipSync('https://relay.test'))
  await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)))
  expect(result.current.state).toBe('unknown')
  await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)))
  expect(result.current.state).toBe('known')
})
