// @vitest-environment jsdom
/**
 * PEEKS-26 — the workspace's people are read again after a refusal.
 *
 * They were read once, and again only when the tab came back, so one refusal left the DMs page under its loading shape.
 * The relay's answers are stood in for at `queryRelay`; a person is the profile it returns.
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/relayUrl', () => ({ RELAY_URL: 'https://relay.test', hasRelay: true }))
/** The sign-in renewed after a stretch expired: what `useSessionResumed` counts, tested beside it. */
const session = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const held = { times: 0, resume: () => {} }
  held.resume = () => {
    held.times += 1
    for (const listener of [...listeners]) listener()
  }
  return Object.assign(held, { listeners })
})
vi.mock('@/auth/heldSession', async (importOriginal) => {
  const { useSyncExternalStore } = await import('react')
  return {
    ...(await importOriginal<typeof import('@/auth/heldSession')>()),
    useSessionResumed: () =>
      useSyncExternalStore(
        (listener) => {
          session.listeners.add(listener)
          return () => void session.listeners.delete(listener)
        },
        () => session.times,
      ),
  }
})
const GREG = 'b'.repeat(64)
const answers: boolean[] = []
let reads = 0
/** Until then the relay gives no answer at all, as in a restart. */
let awayUntil = 0
vi.mock('@/nostr/bridge', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  queryRelay: async () => {
    reads += 1
    if (Date.now() < awayUntil) throw new TypeError('Failed to fetch')
    return answers.shift()
      ? { ok: true, events: [{ id: 'e1', pubkey: GREG, kind: 0, created_at: 1, tags: [], content: JSON.stringify({ name: 'Greg' }), sig: 's' }] }
      : { ok: false, events: [], reason: 'Estiva ID did not answer. Try again.' }
  },
}))

const signIn = () =>
  localStorage.setItem(
    'peek.estivaId.token',
    JSON.stringify({ accessToken: 'live.token.sig', expiresAt: Date.now() + 3_600_000, pubkey: 'a'.repeat(64), refreshToken: 'r1' }),
  )
const pass = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

beforeEach(() => {
  // The read is the module's, shared by every caller on screen: each test starts with none.
  vi.resetModules()
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  signIn()
  answers.length = 0
  reads = 0
  awayUntil = 0
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
})

async function page() {
  const { usePeopleRetry, useWorkspaceProfiles } = await import('./people')
  const { REFRESH_INTERVAL_MS } = await import('@/lib/useRefreshTriggers')
  // Two callers, as a page and its sidebar are: one read between them.
  const first = renderHook(() => ({ names: useWorkspaceProfiles()?.map((p) => p.name), retry: usePeopleRetry() }))
  const second = renderHook(() => useWorkspaceProfiles()?.map((p) => p.name))
  await pass()
  return { first: first.result, second: second.result, REFRESH_INTERVAL_MS }
}

describe('the people of the workspace, refused by the relay (PEEKS-26)', () => {
  it('are asked for again on the tab’s refresh, one read for every caller, until they come', async () => {
    const { first, second, REFRESH_INTERVAL_MS } = await page()
    expect(first.current.names).toBeUndefined()
    expect(first.current.retry).toBeDefined()
    expect(reads).toBe(1)

    answers.push(true)
    await pass(REFRESH_INTERVAL_MS)
    expect(reads).toBe(2)
    expect(first.current.names).toEqual(['Greg'])
    expect(second.current).toEqual(['Greg'])
    expect(first.current.retry).toBeUndefined()

    await pass(REFRESH_INTERVAL_MS * 3)
    expect(reads).toBe(2)
  })

  it('a relay restart is waited out: the people come, and nothing says they could not be read (PEE-89)', async () => {
    awayUntil = Date.now() + 19_000
    answers.push(true)
    const { first, second } = await page()
    await pass(18_000)
    expect(first.current).toEqual({ names: undefined, retry: undefined })
    await pass(10_000)
    expect(first.current).toEqual({ names: ['Greg'], retry: undefined })
    expect(second.current).toEqual(['Greg'])
  })

  it('a relay still away after half a minute is said, and asked again (PEE-89)', async () => {
    awayUntil = Date.now() + 40_000
    answers.push(true)
    const { first, REFRESH_INTERVAL_MS } = await page()
    await pass(32_000)
    expect(first.current.retry).toBeDefined()
    await pass(REFRESH_INTERVAL_MS + 10_000)
    expect(first.current).toEqual({ names: ['Greg'], retry: undefined })
  })

  it('are asked for when the sign-in is renewed, on a page opened with it expired', async () => {
    localStorage.setItem(
      'peek.estivaId.token',
      JSON.stringify({ accessToken: 'old.token.sig', expiresAt: Date.now() - 1, pubkey: 'a'.repeat(64), refreshToken: 'r1' }),
    )
    const { first } = await page()
    expect(reads).toBe(0)

    answers.push(true)
    signIn()
    act(() => session.resume())
    await pass()
    expect(reads).toBe(1)
    expect(first.current.names).toEqual(['Greg'])
  })

  it('“Try again” asks at once, and the answer reaches every caller', async () => {
    const { first, second } = await page()
    answers.push(true)
    act(() => first.current.retry?.())
    expect(first.current.retry).toBeUndefined()
    await pass()
    expect(reads).toBe(2)
    expect(first.current.names).toEqual(['Greg'])
    expect(second.current).toEqual(['Greg'])
  })
})
