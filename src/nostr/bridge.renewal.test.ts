// @vitest-environment jsdom
/**
 * A read signed with a token that ran out while the page was open (PEE-90, Sentry PEEK-H): a laptop asleep past the
 * ten-minute token wakes, and the page's reads reach Estiva ID's `/sign` before the renewal schedule has renewed.
 * `/sign` answers 401. The read renews the token and is asked once more, as Ship's signer does, instead of the page
 * drawing "Could not load — the sign-in had ended".
 *
 * Everything below `fetch` is real: Peek's Estiva ID client, the package's `/sign` call, the NIP-98 header. The fakes
 * are Estiva ID's `/sign` and `/token`, and the relay.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SignerTokenExpired } from '@estiva-app/identity'
import { failureReasonOf } from '@estiva-app/platform'

vi.mock('./deviceCopy', () => ({ keepRelayAnswer: vi.fn() }))

import { queryRelay, resetReadsOnTheWayForTests } from './bridge'
import { SESSION_KEY } from '@/auth/estivaId'

const ME = 'a'.repeat(64)
const RELAY = 'https://relay.test'

function holdToken(accessToken: string, { expiresInMs = -60_000, refreshToken = 'refresh-1', pubkey = ME } = {}) {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ accessToken, expiresAt: Date.now() + expiresInMs, pubkey, refreshToken }))
}

/** Estiva ID and the relay, as the wire sees them: which bearer each `/sign` carried, and what `/token` was sent. */
function serve({ live, renewTo }: { live: string[]; renewTo: string | null | 'unreachable' }) {
  const seen = { sign: [] as string[], token: [] as Record<string, string>[], relay: 0 }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { headers?: Record<string, string>; body?: string }) => {
      const path = new URL(url).pathname
      if (path === '/sign') {
        const bearer = (init.headers?.authorization ?? '').replace(/^Bearer /, '')
        seen.sign.push(bearer)
        if (!live.includes(bearer)) return new Response('{"error":{"message":"token expired"}}', { status: 401 })
        const event = JSON.parse(init.body ?? '{}').event
        return new Response(JSON.stringify({ event: { ...event, pubkey: ME, id: 'auth-id', sig: 'sig' } }), { status: 200 })
      }
      if (path === '/token') {
        seen.token.push(Object.fromEntries(new URLSearchParams(init.body ?? '')))
        if (renewTo === 'unreachable') return new Response('', { status: 503 })
        if (renewTo === null) return new Response('{"error":"invalid_grant"}', { status: 400 })
        return new Response(JSON.stringify({ access_token: renewTo, expires_in: 600, refresh_token: 'refresh-2', pubkey: ME }), {
          status: 200,
        })
      }
      seen.relay += 1
      return new Response(JSON.stringify({ ok: true, events: [] }), { status: 200 })
    }),
  )
  return seen
}

beforeEach(() => {
  localStorage.clear()
  resetReadsOnTheWayForTests()
})
afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('a read whose sign-in ran out while the page was open (PEE-90)', () => {
  it('renews the token and is asked once more, so the page draws instead of "Could not load"', async () => {
    holdToken('lapsed')
    const seen = serve({ live: ['renewed'], renewTo: 'renewed' })

    const answer = await queryRelay(RELAY, [{ kinds: [30851] }], 'lapsed', ME).catch((error: Error) => ({ ok: false, error: error.name }))

    expect(answer).toMatchObject({ ok: true })
    expect(seen.sign).toEqual(['lapsed', 'renewed'])
    expect(seen.token).toEqual([expect.objectContaining({ grant_type: 'refresh_token', refresh_token: 'refresh-1' })])
    expect(seen.relay).toBe(1)
  })

  it('takes a token renewed meanwhile (the schedule on waking, another tab) without spending a second grant', async () => {
    holdToken('renewed-elsewhere', { expiresInMs: 600_000 })
    const seen = serve({ live: ['renewed-elsewhere'], renewTo: 'never-asked' })

    const answer = await queryRelay(RELAY, [{ kinds: [30851] }], 'lapsed', ME).catch((error: Error) => ({ ok: false, error: error.name }))

    expect(answer).toMatchObject({ ok: true })
    expect(seen.sign).toEqual(['lapsed', 'renewed-elsewhere'])
    expect(seen.token).toEqual([])
  })

  it('never signs as somebody else who signed in in another tab meanwhile', async () => {
    holdToken('someone-else', { expiresInMs: 600_000, pubkey: 'b'.repeat(64) })
    const seen = serve({ live: ['someone-else'], renewTo: 'never-asked' })

    await expect(queryRelay(RELAY, [{ kinds: [30851] }], 'lapsed', ME)).rejects.toBeInstanceOf(SignerTokenExpired)

    expect(seen.sign).toEqual(['lapsed'])
    expect(seen.relay).toBe(0)
  })

  it('an Estiva ID that cannot be reached is a network failure, not an ended sign-in', async () => {
    holdToken('lapsed')
    const seen = serve({ live: [], renewTo: 'unreachable' })

    const failure = await queryRelay(RELAY, [{ kinds: [30851] }], 'lapsed', ME).catch((error: Error) => error)

    expect(failureReasonOf(failure)).toBe('not-reached')
    expect(seen.token).toHaveLength(1)
    // Kept for the schedule's retries: a flaky network signs nobody out.
    expect(localStorage.getItem(SESSION_KEY)).not.toBeNull()
  })

  it('a sign-in Estiva ID has ended stays ended: one renewal asked, refused, and the read fails as signed out', async () => {
    holdToken('lapsed')
    const seen = serve({ live: [], renewTo: null })

    await expect(queryRelay(RELAY, [{ kinds: [30851] }], 'lapsed', ME)).rejects.toBeInstanceOf(SignerTokenExpired)

    expect(seen.sign).toEqual(['lapsed'])
    expect(seen.token).toHaveLength(1)
    expect(seen.relay).toBe(0)
    // Cleared, so the page's sign-in ends with it (useEstivaIdAuth.test) and the passkey prompt shows on the page.
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
  })
})
