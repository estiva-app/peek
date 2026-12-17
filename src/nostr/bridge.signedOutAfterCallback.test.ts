// @vitest-environment jsdom
/**
 * 77d13eb4, after a sign-in made inside the page: `/auth/callback` writes the token and moves on without a reload, so
 * the page loaded signed out. When the browser then loses Estiva ID's sign-in, Peek still ends its own sign-in and
 * asks for the passkey, rather than trusting the held token, renewing, entering, and meeting the same answer again.
 * Its own file: the package's device signer keeps state across the tests of one file.
 */
import { act, renderHook } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'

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
const signer = vi.hoisted(() => ({ deliver: (_reply: Reply) => {} }))

vi.mock('@estiva-app/identity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@estiva-app/identity')>()),
  frameTransport: () => ({
    send: (request: Request) =>
      queueMicrotask(() =>
        signer.deliver(
          request.method === 'get_public_key'
            ? { id: request.id, result: ME }
            : { id: request.id, error: 'not_signed_in' },
        ),
      ),
    listen: (onReply: (reply: Reply) => void) => {
      signer.deliver = onReply
      return () => {}
    },
    close: () => {},
  }),
}))
vi.mock('./deviceCopy', () => ({ keepRelayAnswer: vi.fn() }))

// The page loads signed out: nothing is stored before these modules load.
import { SESSION_KEY } from '@/auth/estivaId'
import { useEstivaIdAuth } from '@/auth/useEstivaIdAuth'
import { useAuthShell } from '@/auth/shell/useAuthShell'
import { signViaEstivaId } from './bridge'

beforeAll(() => {
  vi.stubGlobal('location', Object.assign(new URL('https://peek.estiva.app/#desk'), { assign: vi.fn(), reload: vi.fn() }))
})

describe('Peek signed in through the callback, on a browser that then loses Estiva ID’s sign-in', () => {
  it('ends its own sign-in so the passkey prompt shows, asking Estiva ID for no new token and no signature', async () => {
    // What the callback writes before it moves on inside the page.
    localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({ accessToken: 'token', expiresAt: Date.now() + 600_000, pubkey: ME, refreshToken: 'refresh-1' }),
    )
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
    expect(result.current.isAuthenticated).toBe(false)

    const shell = renderHook(() => useAuthShell())
    await vi.waitFor(() => expect(shell.result.current.state).toMatchObject({ reason: 'session_expired' }))
    expect(asked).toEqual([])
  })
})
