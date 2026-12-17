// @vitest-environment jsdom
/**
 * A browser that lost Estiva ID's own sign-in (77d13eb4, Sentry PEEK on 17 Dec): Edge dropped Estiva ID's cookie while
 * the laptop slept, the device's signer answered `not_signed_in` to every request, and Peek renewed its token about
 * 20 times a minute while each read still failed. A new token cannot help: the browser is signed out of Estiva ID.
 * Peek's sign-in ends at once and the passkey prompt shows (SPEC §4.3), asking Estiva ID for nothing.
 *
 * Real here: Peek's Estiva ID client and sign-in hook, the package's device signer. Fakes: the signer frame's
 * messages, and Estiva ID's `/token` and `/sign` behind `fetch`.
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

interface Request {
  id: string
  method: string
  params: string[]
}
interface Reply {
  id: string
  result?: string
  error?: string
}

const ME = 'a1'.repeat(32)

/** The signer on the device, as Estiva ID's `/signer` page answers it on a browser signed out of Estiva ID. */
const signer = vi.hoisted(() => ({ sent: [] as Request[], deliver: (_reply: Reply) => {} }))

vi.mock('@estiva-app/identity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@estiva-app/identity')>()),
  frameTransport: () => ({
    send: (request: Request) => {
      signer.sent.push(request)
      queueMicrotask(() =>
        signer.deliver(
          request.method === 'get_public_key'
            ? { id: request.id, result: ME }
            : { id: request.id, error: 'not_signed_in' },
        ),
      )
    },
    listen: (onReply: (reply: Reply) => void) => {
      signer.deliver = onReply
      return () => {}
    },
    close: () => {},
  }),
}))
vi.mock('./deviceCopy', () => ({ keepRelayAnswer: vi.fn() }))

/** Peek's sign-in as the page loads with it: a live token, before any module reads it. */
const held = vi.hoisted(() => {
  const token = () =>
    JSON.stringify({ accessToken: 'token', expiresAt: Date.now() + 600_000, pubkey: 'a1'.repeat(32), refreshToken: 'refresh-1' })
  localStorage.setItem('peek.estivaId.token', token())
  return { token }
})

import { SESSION_KEY } from '@/auth/estivaId'
import { useEstivaIdAuth } from '@/auth/useEstivaIdAuth'
import { useAuthShell } from '@/auth/shell/useAuthShell'
import { signViaEstivaId } from './bridge'

beforeAll(() => {
  // The signer answers registered apps only: this page is Peek on its own address.
  vi.stubGlobal('location', Object.assign(new URL('https://peek.estiva.app/#desk'), { assign: vi.fn(), reload: vi.fn() }))
})

afterEach(() => {
  signer.sent.length = 0
  localStorage.clear()
})

describe('Peek on a browser signed out of Estiva ID', () => {
  it('ends its own sign-in at once so the passkey prompt shows, and asks Estiva ID for no new token and no signature', async () => {
    localStorage.setItem(SESSION_KEY, held.token())
    const asked: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        asked.push(new URL(url).pathname)
        return new Response(JSON.stringify({ access_token: 'token-2', expires_in: 600, refresh_token: 'refresh-2', pubkey: ME }))
      }),
    )
    const { result } = renderHook(() => useEstivaIdAuth())
    expect(result.current.isAuthenticated).toBe(true)

    const unsigned = { kind: 1, pubkey: ME, created_at: 1765400000, tags: [], content: 'hi' }
    await act(async () => {
      await expect(signViaEstivaId(unsigned, 'token', ME)).rejects.toThrow()
    })

    expect(signer.sent.some((request) => request.method === 'sign_event')).toBe(true)
    expect(result.current.isAuthenticated).toBe(false)

    // The sign-in screen that takes the page's place asks for the passkey here, rather than renewing and entering
    // into the same refusal.
    const shell = renderHook(() => useAuthShell())
    await vi.waitFor(() => expect(shell.result.current.state).toMatchObject({ reason: 'session_expired' }))
    expect(asked).toEqual([])
    vi.unstubAllGlobals()
  })

  it('leaves alone a sign-in somebody else made in another tab meanwhile: this page ends only its own', async () => {
    const theirs = { accessToken: 'their-token', expiresAt: Date.now() + 600_000, pubkey: 'b2'.repeat(32), refreshToken: 'r' }
    localStorage.setItem(SESSION_KEY, JSON.stringify(theirs))
    vi.stubGlobal('fetch', vi.fn())
    const unsigned = { kind: 1, pubkey: ME, created_at: 1765400000, tags: [], content: 'hi' }
    await expect(signViaEstivaId(unsigned, 'token', ME)).rejects.toThrow()
    expect(JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null')).toMatchObject({ pubkey: 'b2'.repeat(32) })
    vi.unstubAllGlobals()
  })
})
