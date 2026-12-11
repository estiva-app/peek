import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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

/** The signer on the device, as Estiva ID's `/signer` page answers it. */
const signer = vi.hoisted(() => ({
  sent: [] as Request[],
  deliver: (_reply: Reply) => {},
}))

vi.mock('@estiva-app/identity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@estiva-app/identity')>()),
  frameTransport: () => ({
    send: (request: Request) => signer.sent.push(request),
    listen: (onReply: (reply: Reply) => void) => {
      signer.deliver = onReply
      return () => {}
    },
    close: () => {},
  }),
}))
vi.mock('@/auth/estivaId', () => ({ ESTIVA_ID_ORIGIN: 'https://id.estiva.app' }))

import { KeyGate } from '@/auth/AuthGate'
import { decryptOnDevice, signOnDevice } from './deviceKeys'

const ME = 'a1'.repeat(32)
const unsigned = { kind: 1, pubkey: ME, created_at: 1765400000, tags: [], content: 'hi' }

beforeAll(() => {
  // The signer answers registered apps only: this page is Peek on its own address.
  vi.stubGlobal('location', new URL('https://peek.estiva.app/'))
})

afterEach(() => {
  signer.sent.length = 0
  vi.restoreAllMocks()
})

describe('Peek on a browser whose key is not open yet', () => {
  it('shows the sign-in screen, whose button opens the Continue card, and goes on when the key opens', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (X11; Linux x86_64) Chrome/161.0 Safari/537.36',
    )
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    render(
      <KeyGate>
        <p>Desk</p>
      </KeyGate>,
    )
    expect(screen.getByText('Desk')).toBeTruthy()

    const decrypting = decryptOnDevice('ciphertext', 'token')
    // Who is signed in is answered whether or not the key is open; the decrypt itself meets the lock.
    await vi.waitFor(() => expect(signer.sent.at(-1)?.method).toBe('get_public_key'))
    await act(async () => signer.deliver({ id: (signer.sent.at(-1) as Request).id, result: ME }))
    await vi.waitFor(() => expect(signer.sent.at(-1)?.method).toBe('nip44_decrypt'))
    const asked = signer.sent.at(-1) as Request
    await act(async () => {
      signer.deliver({ id: asked.id, result: 'auth_url', error: 'https://id.estiva.app/unlock?app=Peek' })
    })

    expect(screen.queryByText('Desk')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Continue with passkey' }))
    expect(open).toHaveBeenCalledWith('https://id.estiva.app/unlock?app=Peek', '_blank', 'noopener')

    // The Continue card opened the key in another tab: the same request is answered with its own id.
    await act(async () => {
      signer.deliver({ id: asked.id, result: 'the plaintext' })
    })
    expect(await decrypting).toBe('the plaintext')
    expect(await screen.findByText('Desk')).toBeTruthy()
  })
})

describe('Peek on Safari, whose frame keeps its own copy of the key', () => {
  it('shows the same sign-in screen with the passkey button from Estiva ID in a frame, not a trip to another tab', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    )
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    render(
      <KeyGate>
        <p>Desk</p>
      </KeyGate>,
    )
    void decryptOnDevice('ciphertext', 'token').catch(() => {})
    await vi.waitFor(() => expect(signer.sent.at(-1)?.method).toBe('get_public_key'))
    await act(async () => signer.deliver({ id: (signer.sent.at(-1) as Request).id, result: ME }))
    await vi.waitFor(() => expect(signer.sent.at(-1)?.method).toBe('nip44_decrypt'))
    await act(async () => {
      signer.deliver({
        id: (signer.sent.at(-1) as Request).id,
        result: 'auth_url',
        error: 'https://id.estiva.app/unlock?app=Peek',
      })
    })

    expect(screen.getByText('Continue with your passkey to enter.')).toBeTruthy()
    const frame = screen.getByLabelText('Continue with passkey') as HTMLIFrameElement
    expect(frame.getAttribute('src')).toBe('https://id.estiva.app/signer?tap=1')
    expect(frame.getAttribute('allow')).toBe('publickey-credentials-get')
    expect(open).not.toHaveBeenCalled()
  })
})

describe('Peek signing on the device', () => {
  it('sends the event to the signer in NIP-46 words and publishes what comes back, asking Estiva ID for nothing', async () => {
    const fetched = vi.fn()
    vi.stubGlobal('fetch', fetched)
    const signing = signOnDevice(unsigned, 'token', ME)
    // The signer is asked who is signed in, then to sign.
    await vi.waitFor(() => expect(signer.sent.at(-1)?.method).toBe('get_public_key'))
    await act(async () => signer.deliver({ id: (signer.sent.at(-1) as Request).id, result: ME }))
    await vi.waitFor(() => expect(signer.sent.at(-1)?.method).toBe('sign_event'))
    const request = signer.sent.at(-1) as Request
    expect(JSON.parse(request.params[0] ?? '{}')).toEqual({ kind: 1, created_at: 1765400000, tags: [], content: 'hi' })
    await act(async () =>
      signer.deliver({
        id: request.id,
        result: JSON.stringify({ ...unsigned, id: 'e'.repeat(64), sig: 'f'.repeat(128) }),
      }),
    )
    expect((await signing).pubkey).toBe(ME)
    expect(fetched).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
