/**
 * Peek on its sign-in screen goes back by itself after one tap in another app (PEEKS-32). Peek's sign-in screen and the
 * shared package are the real ones; Estiva ID's signer page is stood in for.
 */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const ANA = 'a1'.repeat(32)
const BEN = 'b2'.repeat(32)

interface Reply {
  id?: string
  result?: string
  error?: string
}

const signer = vi.hoisted(() => ({
  signedIn: null as string | null,
  /** Whom it said is signed in, in order. */
  said: [] as string[],
  pages: new Set<(reply: Reply) => void>(),
}))

vi.mock('@estiva-app/identity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@estiva-app/identity')>()),
  frameTransport: () => {
    let deliver: (reply: Reply) => void = () => {}
    return {
      send: ({ id, method }: { id: string; method: string }) =>
        queueMicrotask(() => {
          if (!signer.signedIn) return deliver({ id, error: 'not_signed_in' })
          if (method === 'connect') return deliver({ id, result: 'ack' })
          signer.said.push(signer.signedIn)
          deliver({ id, result: signer.signedIn })
        }),
      listen: (on: (reply: Reply) => void) => {
        deliver = on
        signer.pages.add(on)
        return () => void signer.pages.delete(on)
      },
      reload: async () => {},
      close: () => {},
    }
  },
}))
vi.mock('@/api', () => ({ hasRelay: true, RELAY_URL: 'wss://relay.test' }))
vi.mock('./useEstivaIdSession', () => ({ useEstivaIdSession: () => ({ isAuthenticated: false, renewing: false }) }))

import { AuthGate } from './AuthGate'
import { stashShellReason } from './estivaId'
import { forgetKept } from './forgetKept'
import { endSignInSignedOutOfEstivaId } from './heldSession'

const assign = vi.fn<(url: string) => void>()

beforeAll(() => {
  // The signer answers registered apps only: this page is Peek on its own address, in a topic.
  vi.stubGlobal('location', Object.assign(new URL('https://peek.estiva.app/topics/plan?message=2'), { assign }))
})

beforeEach(() => {
  signer.signedIn = null
  signer.said = []
  assign.mockClear()
  sessionStorage.clear()
  localStorage.clear()
  localStorage.setItem(
    'peek.estivaId.token',
    JSON.stringify({ accessToken: 'at', pubkey: ANA, expiresAt: Date.now() + 3_600_000, refreshToken: 'rt' }),
  )
})
afterEach(cleanup)

const signInScreen = () =>
  render(
    <AuthGate>
      <p>app</p>
    </AuthGate>,
  )

/** Long enough for the app to leave once it was answered: leaving takes one digest, made off this thread. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setImmediate(resolve))
    await crypto.subtle.digest('SHA-256', new Uint8Array(1024))
    await new Promise((resolve) => setImmediate(resolve))
  })

/** Somebody taps in another app: Estiva ID's signer says so, unasked. */
const signsIn = async (person: string) => {
  signer.signedIn = person
  act(() => {
    for (const deliver of [...signer.pages]) deliver({ result: 'signed_in' })
  })
  await settle()
}

it('goes back to the topic it was on, asking nothing, once its own person signs in; not for somebody else', async () => {
  endSignInSignedOutOfEstivaId()
  signInScreen()

  await signsIn(BEN)
  await vi.waitFor(() => expect(signer.said).toContain(BEN))
  await settle()
  expect(assign).not.toHaveBeenCalled()

  await signsIn(ANA)
  await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(1))
  const url = new URL(assign.mock.calls[0]![0])
  expect(url.origin + url.pathname).toBe('https://id.estiva.app/authorize')
  expect(url.searchParams.get('prompt')).toBe('none')
  expect(sessionStorage.getItem('peek.estivaId.returnTo')).toBe('/topics/plan?message=2')
})

it('waits for a click after a sign-out in another app, though the same person signs in again', async () => {
  endSignInSignedOutOfEstivaId()
  forgetKept()
  stashShellReason('no_session')
  signInScreen()
  await signsIn(ANA)
  expect(assign).not.toHaveBeenCalled()
})

it('waits when a sign-in cannot help', async () => {
  endSignInSignedOutOfEstivaId()
  stashShellReason('identity_inactive')
  signInScreen()
  await signsIn(ANA)
  expect(assign).not.toHaveBeenCalled()
})
